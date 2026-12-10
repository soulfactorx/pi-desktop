import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PiLocation } from "@pi-desktop/host-protocol";
import { cleanNextPrompt, NEXT_PROMPT_MAX_TEXT, NEXT_PROMPT_MAX_TRANSCRIPT, NEXT_PROMPT_SYSTEM, nextPromptArgs, predictNextPrompt } from "../src/next-prompt";
import { PI_CLI, PI_PACKAGE_DIR, setupRealPi, type RealPiFixture } from "./helpers/real-pi";

describe("다음 입력 예측 출력 정리", () => {
  it("첫 줄만 쓰고 따옴표·머리말을 벗긴다", () => {
    expect(cleanNextPrompt("Mate 모델 목록도 같은 선택기로 맞춰줘\n")).toBe("Mate 모델 목록도 같은 선택기로 맞춰줘");
    expect(cleanNextPrompt('"좋아, 머지해줘"')).toBe("좋아, 머지해줘");
    expect(cleanNextPrompt("User: run the tests\nsecond line")).toBe("run the tests");
    expect(cleanNextPrompt("```\n릴리스해줘\n```")).toBe("릴리스해줘");
  });

  it("NONE이나 빈 출력은 빈 글", () => {
    expect(cleanNextPrompt("NONE")).toBe("");
    expect(cleanNextPrompt("none.\n")).toBe("");
    expect(cleanNextPrompt("  \n")).toBe("");
  });

  it("너무 길면 자른다", () => {
    const text = cleanNextPrompt("가".repeat(NEXT_PROMPT_MAX_TEXT + 50));
    expect(text.length).toBe(NEXT_PROMPT_MAX_TEXT);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("다음 입력 예측 인자", () => {
  it("도구·확장·문맥 파일을 끄고, 모델이 있으면 넘기고, 대화는 뒤쪽만 남긴다", () => {
    const args = nextPromptArgs({ transcript: `${"앞".repeat(100)}${"x".repeat(NEXT_PROMPT_MAX_TRANSCRIPT)}`, model: "anthropic/claude-haiku-5-5" });
    for (const flag of ["-p", "--no-session", "--no-tools", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--offline"]) {
      expect(args).toContain(flag);
    }
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 2)).toEqual(["--model", "anthropic/claude-haiku-5-5"]);
    expect(args.at(-2)).toBe("--");
    expect(args.at(-1)).not.toContain("앞");
    expect(nextPromptArgs({ transcript: "hi" })).not.toContain("--model");
  });
});

describe("다음 입력 예측: 실제 Pi", () => {
  let fixture: RealPiFixture;
  const pi: PiLocation = { cliPath: PI_CLI, packageDir: PI_PACKAGE_DIR, version: "test", source: "env" } as PiLocation;

  beforeAll(async () => {
    fixture = await setupRealPi();
  });
  afterAll(async () => {
    await fixture?.llm.close();
  });

  it("도구 없이 예측용 시스템 프롬프트로 한 번 부르고 첫 줄을 돌려준다", async () => {
    const before = fixture.llm.requests.length;
    const result = await predictNextPrompt(pi, { transcript: "User: 모델 선택기 고쳐줘\nAgent: 고쳤습니다.", model: "mock/mock-model" }, { ...process.env, ...fixture.piEnv });
    expect(result.error).toBeUndefined();
    // mock LLM은 "echo: <사용자 메시지>"를 돌려준다. 첫 줄만 남는다
    expect(result.text).toBe("echo: Recent conversation:");
    const request = fixture.llm.requests.at(before) as { messages: Array<{ role: string; content: unknown }>; tools?: unknown[] };
    expect(request.tools ?? []).toHaveLength(0);
    expect(JSON.stringify(request.messages[0])).toContain("You predict the next message");
    expect(JSON.stringify(request.messages)).toContain("모델 선택기 고쳐줘");
    expect(NEXT_PROMPT_SYSTEM).toContain("NONE");
  }, 60_000);

  it("없는 모델이면 빈 글과 오류", async () => {
    const result = await predictNextPrompt(pi, { transcript: "hi", model: "nope/missing" }, { ...process.env, ...fixture.piEnv });
    expect(result.text).toBe("");
    expect(result.error).toBeTruthy();
  }, 60_000);
});
