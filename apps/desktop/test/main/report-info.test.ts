import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { ErrorRing, reportSystemInfo } from "../../src/main/report-info";

describe("문제 알리기: main·서버 정보", () => {
  it("console.error·warn을 그대로 내면서 최근 것만 남긴다", () => {
    const printed: unknown[][] = [];
    const target = { error: (...a: unknown[]) => void printed.push(a), warn: (...a: unknown[]) => void printed.push(a) };
    const proc = Object.assign(new EventEmitter(), { versions: { node: "24.0.0" } }) as unknown as NodeJS.Process;
    const ring = new ErrorRing("server");
    ring.capture(proc, target);
    target.error("실패", new Error("boom"));
    target.warn({ a: 1 });
    for (let i = 0; i < 50; i++) target.warn(`w${i}`);
    expect(printed.length).toBe(52);
    const list = ring.list();
    expect(list.length).toBe(40);
    expect(list.at(-1)).toMatchObject({ source: "server", level: "warn", message: "w49" });
    // Electron이 아니면 처리되지 않은 거부 처리기를 달지 않는다 (Node가 원래대로 끝나게)
    expect(proc.listenerCount("unhandledRejection")).toBe(0);
    expect(proc.listenerCount("uncaughtExceptionMonitor")).toBe(1);
  });

  it("환경과 최근 작업 기록을 돌려준다", () => {
    const ring = new ErrorRing("main");
    ring.add("error", "x");
    const actionLog = { list: () => [{ time: 5, hostId: "local", summary: "Pi 업데이트", ok: false, error: "e".repeat(900) }] };
    const info = reportSystemInfo({ app: "1.2.3", shell: "electron", packaged: true, errors: ring, actionLog: actionLog as never });
    expect(info).toMatchObject({ app: "1.2.3", shell: "electron", packaged: true, errors: [{ message: "x" }] });
    expect(info.versions.node).toBe(process.versions.node);
    expect(info.actions[0]!.error!.length).toBe(500);
  });
});
