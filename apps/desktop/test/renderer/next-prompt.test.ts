import { describe, expect, it } from "vitest";
import type { ChatItem } from "../../src/renderer/chat-state";
import { nextPromptTranscript, predictionModels, shouldPredict } from "../../src/renderer/next-prompt";

const user = (key: string, text: string): ChatItem => ({ kind: "user", key, text });
const agent = (key: string, text: string, extra: Partial<Extract<ChatItem, { kind: "assistant" }>> = {}): ChatItem => ({
  kind: "assistant",
  key,
  blocks: [{ type: "thinking", text: "생각" }, { type: "text", text }],
  done: true,
  ...extra,
});
const tool = (key: string, toolName: string, args: unknown, status: "done" | "error" = "done"): ChatItem => ({
  kind: "tool",
  key,
  toolCallId: key,
  toolName,
  args,
  status,
  output: "긴 출력",
});

describe("다음 입력 예측: 대화 요약", () => {
  it("최근 세 번의 질문부터, 생각과 툴 출력은 빼고 툴은 한 줄로", () => {
    const items = [
      user("u1", "처음 질문"),
      agent("a1", "처음 답"),
      user("u2", "Agent 모델 목록도 맞춰줘"),
      tool("t1", "edit", { path: "apps/agent/ChatPage.tsx" }),
      tool("t2", "bash", { command: "npm test" }, "error"),
      agent("a2", "맞췄습니다."),
      user("u3", "검색도 넣어줘"),
      agent("a3", "넣었습니다."),
      user("u4", "Mate도 맞춰줘"),
      agent("a4", "Mate도 맞췄습니다."),
    ];
    const text = nextPromptTranscript(items);
    expect(text).not.toContain("처음 질문");
    expect(text.split("\n\n")).toEqual([
      "User: Agent 모델 목록도 맞춰줘",
      "Agent used tools: [edit apps/agent/ChatPage.tsx] [bash npm test (실패)]",
      "Agent: 맞췄습니다.",
      "User: 검색도 넣어줘",
      "Agent: 넣었습니다.",
      "User: Mate도 맞춰줘",
      "Agent: Mate도 맞췄습니다.",
    ]);
    expect(text).not.toContain("생각");
    expect(text).not.toContain("긴 출력");
  });

  it("긴 답은 앞뒤만 남긴다", () => {
    const text = nextPromptTranscript([user("u", "q"), agent("a", `앞${"x".repeat(3000)}뒤`)]);
    expect(text.length).toBeLessThan(1000);
    expect(text).toContain("앞");
    expect(text).toContain("뒤");
    expect(text).toContain("[…]");
  });
});

describe("다음 입력 예측: 언제 부르나", () => {
  const now = 1_000_000;
  it("방금 정상으로 끝난 답이면 부른다", () => {
    expect(shouldPredict([user("u", "q"), agent("a", "답", { at: now - 1000 })], now)).toBe(true);
  });

  it("중단·오류·오래된 답(다시 연 세션)·질문만 있으면 부르지 않는다", () => {
    expect(shouldPredict([user("u", "q"), agent("a", "답", { stopReason: "aborted" })], now)).toBe(false);
    expect(shouldPredict([user("u", "q"), agent("a", "답", { errorMessage: "429" })], now)).toBe(false);
    expect(shouldPredict([user("u", "q"), agent("a", "답", { at: now - 10 * 60_000 })], now)).toBe(false);
    expect(shouldPredict([user("u", "q")], now)).toBe(false);
    expect(shouldPredict([user("u", "q"), agent("a", "답", { done: false })], now)).toBe(false);
    expect(shouldPredict([], now)).toBe(false);
  });
});

describe("다음 입력 예측: 쓸 모델", () => {
  it("자동이면 지금 대화의 모델(없으면 Pi 기본)만 쓴다", () => {
    expect(predictionModels("", "anthropic/claude-opus-5-5")).toEqual(["anthropic/claude-opus-5-5", undefined]);
    expect(predictionModels("", undefined)).toEqual([undefined, undefined]);
  });

  it("고른 모델을 먼저 쓰고, 실패하면 지금 대화의 모델로 다시 묻는다", () => {
    expect(predictionModels("anthropic/claude-haiku-5-5", "anthropic/claude-opus-5-5")).toEqual([
      "anthropic/claude-haiku-5-5",
      { model: "anthropic/claude-opus-5-5" },
    ]);
    expect(predictionModels("anthropic/claude-haiku-5-5", undefined)).toEqual(["anthropic/claude-haiku-5-5", { model: undefined }]);
    expect(predictionModels("anthropic/claude-haiku-5-5", "anthropic/claude-haiku-5-5")).toEqual(["anthropic/claude-haiku-5-5", undefined]);
  });
});
