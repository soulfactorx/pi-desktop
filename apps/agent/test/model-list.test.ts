import { describe, expect, it } from "vitest";
import { modelOptionText, orderModels } from "../src/renderer/model-list";

describe("Agent 모델 목록 (Pi 1.9.0 label·rank)", () => {
  const models = [
    { provider: "llama-cpp", id: "qwen-draft", label: "draft for qwen", rank: 20 },
    { provider: "anthropic", id: "claude", name: "Claude" },
    { provider: "llama-cpp", id: "qwen-cache", label: "hf cache", rank: 10 },
    { provider: "llama-cpp", id: "qwen", label: "preset" },
  ];

  it("프로바이더는 받은 순서로 묶고, 그 안에서 rank 순으로 둔다", () => {
    expect(orderModels(models).map((m) => m.id)).toEqual(["qwen", "qwen-cache", "qwen-draft", "claude"]);
  });

  it("라벨을 이름 옆에 붙인다", () => {
    expect(modelOptionText(models[3]!)).toBe("llama-cpp/qwen · preset");
    expect(modelOptionText(models[1]!)).toBe("anthropic/Claude");
  });
});
