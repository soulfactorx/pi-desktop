import { describe, expect, it } from "vitest";
import { pruneEntries, questionText, type SessionEntry } from "../src/session-prune";

const entry = (id: string, parentId: string | null, fields: Record<string, unknown>): SessionEntry => ({ id, parentId, timestamp: "2026-12-30T00:00:00.000Z", ...fields }) as unknown as SessionEntry;
const q = (id: string, parent: string | null) => entry(id, parent, { type: "message", message: { role: "user", content: `질문 ${id}` } });
const a = (id: string, parent: string) => entry(id, parent, { type: "message", message: { role: "assistant", content: [{ type: "text", text: `답 ${id}` }] } });
const tool = (id: string, parent: string) => entry(id, parent, { type: "message", message: { role: "toolResult", content: [] } });

const links = (entries: SessionEntry[]) => entries.map((e) => [e.id, e.parentId]);

/** sys → q1 → a1 → q2 → t2 → a2 → q3 → a3 */
const line = () => [
  entry("sys", null, { type: "message", message: { role: "system", content: "s" } }),
  q("q1", "sys"),
  a("a1", "q1"),
  q("q2", "a1"),
  tool("t2", "q2"),
  a("a2", "t2"),
  q("q3", "a2"),
  a("a3", "q3"),
];

describe("대화의 일부 지우기", () => {
  it("가운데 질문과 답만 빼고 뒤의 대화를 앞에 잇는다 (#279)", () => {
    const all = line();
    const { entries, questions } = pruneEntries(all, "a3", { kind: "turn", entryId: "q2" });
    expect(links(entries)).toEqual([["sys", null], ["q1", "sys"], ["a1", "q1"], ["q3", "a1"], ["a3", "q3"]]);
    expect(questions).toBe(1);
    expect(links(all)).toEqual(links(line())); // 받은 것은 고치지 않는다
  });

  it("답 사이의 모델·시스템 프롬프트 바뀜은 남기고, 지운 것에 붙은 라벨은 뺀다", () => {
    const all = [
      ...line().slice(0, 4),
      entry("m", "q2", { type: "model_change", provider: "p", modelId: "x" }),
      a("a2", "m"),
      entry("sys2", "a2", { type: "message", message: { role: "system", content: "s2" } }),
      entry("l1", "sys2", { type: "label", targetId: "a2", label: "지울 답" }),
      entry("l2", "l1", { type: "label", targetId: "q1", label: "남는 질문" }),
      q("q3", "l2"),
    ];
    const { entries } = pruneEntries(all, "q3", { kind: "turn", entryId: "q2" });
    expect(links(entries)).toEqual([["sys", null], ["q1", "sys"], ["a1", "q1"], ["m", "a1"], ["sys2", "m"], ["l2", "sys2"], ["q3", "l2"]]);
  });

  it("질문부터 뒤를 모두 지우면 질문 직전이 지금 위치(마지막 항목)가 된다. 다른 분기는 남는다 (#278)", () => {
    const all = [...line(), q("b1", "a1"), a("b2", "b1")];
    const { entries } = pruneEntries(all, "a3", { kind: "from", entryId: "q3" });
    expect(entries.map((e) => e.id)).toEqual(["b1", "b2", "sys", "q1", "a1", "q2", "t2", "a2"]);
    // 다른 분기를 지우면 지금 위치는 그대로다
    expect(pruneEntries(all, "a3", { kind: "from", entryId: "b1" }).entries.at(-1)?.id).toBe("a3");
  });

  it("다른 분기를 지우면 지금 이어지는 한 줄만 남는다", () => {
    const all = [...line(), q("b1", "a1"), a("b2", "b1"), q("c1", "a2")];
    const { entries, questions } = pruneEntries(all, "b2", { kind: "others" });
    expect(links(entries)).toEqual([["sys", null], ["q1", "sys"], ["a1", "q1"], ["b1", "a1"], ["b2", "b1"]]);
    expect(questions).toBe(3);
  });

  it("지운 분기에서 붙인 세션 이름도 남긴다", () => {
    const all = [entry("n1", null, { type: "session_info", name: "옛 이름" }), q("q1", "n1"), a("a1", "q1"), entry("n2", "a1", { type: "session_info", name: "새 이름" })];
    const { entries } = pruneEntries(all, "n2", { kind: "from", entryId: "q1" });
    expect(entries.at(-1)).toMatchObject({ type: "session_info", name: "새 이름", parentId: "n1" });
  });

  it("첫 질문 앞으로 돌아가면 남은 분기의 끝이 아니라 처음이 지금 위치가 된다", () => {
    const { entries } = pruneEntries([q("q1", null), a("a1", "q1"), q("r1", null)], "a1", { kind: "from", entryId: "q1" });
    expect(entries).toHaveLength(2);
    expect(entries.at(-1)).toMatchObject({ type: "custom", parentId: null });
    expect(pruneEntries([q("q1", null), a("a1", "q1")], "a1", { kind: "from", entryId: "q1" }).entries).toEqual([]);
  });

  it("요약 뒤에 남긴 첫 항목을 지우면 다음으로 남은 항목부터 남긴다", () => {
    const all = [...line(), entry("c", "a3", { type: "compaction", summary: "s", firstKeptEntryId: "q2" }), q("q4", "c")];
    const { entries } = pruneEntries(all, "q4", { kind: "turn", entryId: "q2" });
    expect(entries.find((e) => e.id === "c")).toMatchObject({ firstKeptEntryId: "q3", parentId: "a3" });
  });

  it("질문이 아니거나 없는 항목은 거절하고, 아주 긴 대화도 다룬다", () => {
    expect(() => pruneEntries(line(), "a3", { kind: "turn", entryId: "a1" })).toThrow(/질문만/);
    expect(() => pruneEntries(line(), "a3", { kind: "from", entryId: "x" })).toThrow(/찾지 못했/);
    const long = [q("e0", null), ...Array.from({ length: 30_000 }, (_, i) => a(`e${i + 1}`, `e${i}`)), q("last", "e30000")];
    expect(links(pruneEntries(long, "last", { kind: "turn", entryId: "e0" }).entries)).toEqual([["last", null]]);
  });

  it("질문의 글을 꺼낸다", () => {
    expect(questionText(q("q1", null))).toBe("질문 q1");
    expect(questionText(entry("x", null, { type: "message", message: { role: "user", content: [{ type: "text", text: "글" }, { type: "image" }] } }))).toBe("글");
    expect(questionText(a("a1", "x"))).toBeUndefined();
  });
});
