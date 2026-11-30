import { describe, expect, it } from "vitest";
import { applyEvent, initialChatState } from "../../src/renderer/chat-state";

describe("확장 오류", () => {
  it("Pi의 extension_error를 오류 안내로 보인다 (경로는 끝 두 부분만)", () => {
    const state = applyEvent(initialChatState, 1, { type: "extension_error", extensionPath: "/home/me/.pi/agent/extensions/peers/index.ts", event: "session_start", error: "boom" });
    expect(state.items.at(-1)).toMatchObject({ kind: "notice", level: "error", text: "확장 오류: peers/index.ts (session_start)", detail: "boom" });
  });
});

describe("Pi 시작 진단 (Pi 1.7.0~)", () => {
  it("첫 줄은 안내로, 나머지 줄은 펼쳐 보는 내용으로 보인다", () => {
    const state = applyEvent(initialChatState, 1, {
      type: "pi_diagnostic",
      level: "warning",
      message: "models.json error: Invalid models.json schema:\n  - providers.x.models.0.contextWindow: must be number\n\nFile: /a/models.json",
    });
    expect(state.items.at(-1)).toMatchObject({
      kind: "notice",
      level: "info",
      text: "Pi 경고: models.json error: Invalid models.json schema:",
      detail: "- providers.x.models.0.contextWindow: must be number\n\nFile: /a/models.json",
    });
    expect(applyEvent(initialChatState, 2, { type: "pi_diagnostic", level: "error", message: "boom" }).items.at(-1)).toMatchObject({ level: "error", text: "Pi 오류: boom" });
  });
});

describe("! 명령의 잘린 출력 (Pi 1.6.1~)", () => {
  it("전체 출력을 저장하지 못했으면 그 이유를 덧붙인다", () => {
    let state = applyEvent(initialChatState, 1, { type: "pi_desktop_bash_start", id: "d-1", command: "cat big" });
    state = applyEvent(state, 2, { type: "pi_desktop_bash_end", id: "d-1", exitCode: 0, cancelled: false, truncated: true, fullOutputError: "ENOSPC: no space left on device" });
    expect(state.items.at(-1)).toMatchObject({ kind: "tool", output: "[전체 출력을 저장하지 못함] ENOSPC: no space left on device" });
  });
});
