import { readFile, stat } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Methods, type SessionOpenResult, type SessionPruneRemove, type SessionPruneResult, type SessionSummary, type TrashItem } from "@pi-desktop/host-protocol";
import { isolatedEnv, TestClient } from "./helpers/agent-client";
import { MOCK_MODEL_ARGS, PI_CLI, setupRealPi, type RealPiFixture } from "./helpers/real-pi";

/** 대화의 일부 지우기 (이슈 #278, #279): 실제 Pi가 새 파일로 옮겨 이어 쓰는지 */
describe("대화의 일부 지우기 (실제 Pi)", () => {
  let fixture: RealPiFixture;
  let client: TestClient;
  let session: SessionSummary;

  type Entry = { id: string; parentId: string | null; type: string; message?: { role: string; content: unknown } };
  const send = <T = Record<string, unknown>>(command: Record<string, unknown>) =>
    client.request<{ success: boolean; data: T }>(Methods.sessionSend, { sessionId: session.sessionId, command });
  const text = (content: unknown) => (typeof content === "string" ? content : (content as Array<{ text?: string }>).map((c) => c.text ?? "").join(""));
  const talk = async () =>
    (await send<{ messages: Array<{ role: string; content: unknown }> }>({ type: "get_messages" })).data.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => text(m.content));
  const entries = async () => (await send<{ entries: Entry[] }>({ type: "get_entries" })).data.entries;
  const question = async (value: string) => (await entries()).find((e) => e.message?.role === "user" && text(e.message.content) === value)!.id;
  const settled = () => client.events.filter((n) => n.sessionId === session.sessionId && (n.event as { type?: string }).type === "agent_settled").length;
  const prompt = async (message: string) => {
    const before = settled();
    await send({ type: "prompt", message });
    await client.waitForEvent(() => settled() > before);
  };
  const prune = (remove: SessionPruneRemove) => client.request<SessionPruneResult>(Methods.sessionPrune, { sessionId: session.sessionId, remove });
  const summary = async () => (await client.request<SessionSummary[]>(Methods.sessionList)).find((s) => s.sessionId === session.sessionId)!;

  beforeAll(async () => {
    fixture = await setupRealPi();
    client = new TestClient(await isolatedEnv({ PI_DESKTOP_PI_CLI: PI_CLI }));
  });

  beforeEach(async () => {
    ({ session } = await client.request<SessionOpenResult>(Methods.sessionOpen, { cwd: fixture.projectDir, piArgs: MOCK_MODEL_ARGS, env: fixture.piEnv }));
    await client.request(Methods.sessionAttach, { sessionId: session.sessionId, lastSeq: 0 });
    for (const message of ["하나", "둘", "셋"]) await prompt(message);
  });

  afterAll(async () => {
    await client?.shutdownDaemon();
    await fixture?.llm.close();
  });

  it("가운데 질문과 답을 지우고 이어서 대화하며, 원래 파일은 휴지통에 그대로 있다", async () => {
    await send({ type: "set_session_name", name: "정리할 대화" });
    const original = (await summary()).sessionFile!;
    const raw = await readFile(original, "utf8");
    const model = (await send<{ model: { id: string } }>({ type: "get_state" })).data.model.id;

    const result = await prune({ kind: "turn", entryId: await question("둘") });
    expect(result).toMatchObject({ questions: 1, text: "둘" });
    expect(await talk()).toEqual(["하나", "echo: 하나", "셋", "echo: 셋"]);
    await prompt("넷");
    expect((await talk()).slice(-2)).toEqual(["넷", "echo: 넷"]);

    const after = await summary();
    expect(after.title).toBe("정리할 대화");
    expect(after.externalWriteAt).toBeUndefined();
    expect(after.sessionFile).not.toBe(original);
    expect(await readFile(after.sessionFile!, "utf8")).not.toContain("echo: 둘");
    expect((await send<{ model: { id: string } }>({ type: "get_state" })).data.model.id).toBe(model);

    expect(await stat(original).catch(() => undefined)).toBeUndefined();
    const trashed = (await client.request<TrashItem[]>(Methods.trashList)).find((t) => t.id === result.trashId)!;
    expect(trashed.originalPath).toBe(original);
    await client.request(Methods.trashRestore, { id: trashed.id });
    expect(await readFile(original, "utf8")).toBe(raw);
  });

  it("질문부터 뒤를 지우고 다시 물으면 분기가 생기지 않는다", async () => {
    expect((await prune({ kind: "from", entryId: await question("둘") })).text).toBe("둘");
    expect(await talk()).toEqual(["하나", "echo: 하나"]);
    await prompt("둘 다시");
    expect(await talk()).toEqual(["하나", "echo: 하나", "둘 다시", "echo: 둘 다시"]);
    const parents = (await entries()).map((e) => e.parentId);
    expect(new Set(parents).size).toBe(parents.length); // 한 부모에 자식 하나씩
  });

  it("첫 질문을 지워도 이어서 대화한다", async () => {
    await prune({ kind: "from", entryId: await question("하나") });
    expect(await talk()).toEqual([]);
    await prompt("새로");
    expect(await talk()).toEqual(["새로", "echo: 새로"]);
  });

  it("다른 분기를 모두 지우면 지금 대화만 남고, 더 지울 것이 없으면 그대로 둔다", async () => {
    await send({ type: "prompt", message: `/desktop:tree ${JSON.stringify({ target: await question("둘") })}` });
    await prompt("다른 길");
    expect((await prune({ kind: "others" })).questions).toBe(2);
    expect(await talk()).toEqual(["하나", "echo: 하나", "다른 길", "echo: 다른 길"]);
    const file = (await summary()).sessionFile;
    await expect(prune({ kind: "others" })).rejects.toThrow(/지울 것이 없습니다/);
    expect((await summary()).sessionFile).toBe(file);
  });
});
