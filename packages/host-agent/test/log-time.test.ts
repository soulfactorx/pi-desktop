import { describe, expect, it } from "vitest";
import { logTime } from "../src/log-time";

describe("기록 파일의 시각", () => {
  it("PC의 시간대로 적고 UTC와의 차이를 붙인다", () => {
    const date = new Date(2026, 11, 4, 9, 5, 7, 42);
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const hh = String(Math.trunc(Math.abs(offset) / 60)).padStart(2, "0");
    const mm = String(Math.abs(offset) % 60).padStart(2, "0");
    expect(logTime(date)).toBe(`2026-12-04 09:05:07.042 ${sign}${hh}:${mm}`);
  });
});
