import { describe, expect, it } from "vitest";
import { startupDiagnostics } from "../src/session";

describe("Pi 시작 진단 읽기 (startupDiagnostics)", () => {
  it("Warning·Error로 시작하는 진단과 이어지는 줄을 모으고 색 코드를 뗀다", () => {
    // Pi 1.7.0 RPC 모드가 잘못된 models.json에 실제로 쓴 stderr (경로만 바꿈)
    const stderr = [
      "\u001b[33mWarning: models.json error: Invalid models.json schema:",
      "  - providers.x.models.0.contextWindow: must be number",
      "",
      "File: /a/models.json\u001b[39m",
      "Error: second",
      "",
    ].join("\n");
    expect(startupDiagnostics(stderr)).toEqual([
      { level: "warning", message: "models.json error: Invalid models.json schema:\n  - providers.x.models.0.contextWindow: must be number\n\nFile: /a/models.json" },
      { level: "error", message: "second" },
    ]);
    expect(startupDiagnostics("debug noise\n")).toEqual([]);
  });
});
