import { describe, expect, it } from "vitest";
import { breakdownContext, compactionTrigger, estimateTokens, resolveCompaction } from "../../src/renderer/context-breakdown";

describe("컨텍스트 자세히", () => {
  it("글 길이로 토큰을 어림한다 (한글은 영어보다 많이)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcdefgh")).toBe(2);
    expect(estimateTokens("가나다라")).toBe(3);
  });

  it("대화를 종류별로 나누고, Pi가 알려 준 전체와의 차이를 시스템 몫으로 둔다", () => {
    const messages = [
      { role: "user", content: "a".repeat(400) },
      { role: "assistant", content: [{ type: "thinking", thinking: "b".repeat(200) }, { type: "text", text: "c".repeat(400) }, { type: "toolCall", name: "bash", arguments: { command: "ls" } }] },
      { role: "toolResult", content: [{ type: "text", text: "d".repeat(800) }] },
      { role: "bashExecution", command: "pwd", output: "/x" },
      { role: "compactionSummary", summary: "e".repeat(400) },
      { role: "user", content: [{ type: "image", data: "…" }] },
    ];
    const parts = breakdownContext(messages, 5000);
    const by = Object.fromEntries(parts.map((p) => [p.key, p.tokens]));
    expect(by).toMatchObject({ user: 100 + 1200, thinking: 50, assistant: 100, toolResult: 200, summary: 100 });
    expect(by.toolCall).toBeGreaterThan(0);
    expect(by.bash).toBeGreaterThan(0);
    expect(parts.reduce((n, p) => n + p.tokens, 0)).toBe(5000);
    expect(parts[0]!.key).toBe("system");
  });

  it("어림이 전체보다 크면 비율대로 줄이고, 전체를 모르면 어림만 보인다", () => {
    const messages = [{ role: "user", content: "a".repeat(4000) }];
    expect(breakdownContext(messages, 500)).toEqual([{ key: "user", label: "질문", tokens: 500 }]);
    expect(breakdownContext(messages, null)).toEqual([{ key: "user", label: "질문", tokens: 1000 }]);
  });

  it("압축 설정은 모델별 덮어쓰기 → 프로젝트 → 사용자 → 기본값 순으로 정한다", () => {
    expect(resolveCompaction(undefined, undefined, "a/b")).toEqual({ reserveTokens: 16384, keepRecentTokens: 20000, source: "default" });
    const user = { compaction: { enabled: true, reserveTokens: 30000, modelOverrides: { "anthropic/opus": { reserveTokens: 400000 } } } };
    const project = { compaction: { keepRecentTokens: 10000 } };
    expect(resolveCompaction(user, project, "x/y")).toEqual({ enabled: true, reserveTokens: 30000, keepRecentTokens: 10000, source: "settings" });
    expect(resolveCompaction(user, project, "anthropic/opus")).toMatchObject({ reserveTokens: 400000, keepRecentTokens: 10000, source: "model" });
    // 올바르지 않은 값은 무시한다
    expect(resolveCompaction({ compaction: { reserveTokens: -1 } }, undefined, undefined).reserveTokens).toBe(16384);
  });

  it("자동 압축은 전체 - reserveTokens에서 시작한다", () => {
    expect(compactionTrigger(200000, 16384)).toEqual({ tokens: 183616, percent: 91.8 });
    expect(compactionTrigger(1000000, 400000)).toEqual({ tokens: 600000, percent: 60 });
    expect(compactionTrigger(undefined, 16384)).toBeUndefined();
  });
});
