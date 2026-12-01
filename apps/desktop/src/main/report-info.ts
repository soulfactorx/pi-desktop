import { arch, platform, release } from "node:os";
import type { ReportErrorEntry, ReportSystemInfo } from "../shared/report";
import type { ActionLog } from "./action-log";

/**
 * 문제 알리기(shared/report.ts)에 담을 main·웹 서버 쪽 정보.
 * Electron을 쓰지 않아 데스크톱 main과 웹 서버(server/index.ts)가 함께 쓴다.
 */

const KEEP = 40;

/**
 * main·서버에서 난 최근 오류를 모아 둔다. console.error·warn과 처리되지 않은 오류를 그대로 흘려보내면서 사본만 남긴다.
 * 내용은 문제 알리기 화면에서 사용자가 보고 고른 뒤에만 밖으로 나간다 (그 전에 비밀로 보이는 값을 가린다).
 */
export class ErrorRing {
  private entries: ReportErrorEntry[] = [];

  constructor(private readonly source: string) {}

  add(level: ReportErrorEntry["level"], message: string): void {
    this.entries.push({ at: Date.now(), source: this.source, level, message: message.slice(0, 2000) });
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
  }

  list(): ReportErrorEntry[] {
    return [...this.entries];
  }

  /** console.error·warn과 처리되지 않은 오류를 함께 남긴다. 한 프로세스에서 한 번만 부른다 */
  capture(proc: NodeJS.Process = process, target: Pick<Console, "error" | "warn"> = console): void {
    for (const level of ["error", "warn"] as const) {
      const original = target[level].bind(target);
      target[level] = (...args: unknown[]) => {
        try {
          this.add(level, args.map(describe).join(" "));
        } catch {
          // 모으지 못해도 로그는 그대로 낸다
        }
        original(...args);
      };
    }
    proc.on("uncaughtExceptionMonitor", (error) => this.add("error", `처리되지 않은 오류: ${describe(error)}`));
    // 처리기를 달면 Node는 처리되지 않은 거부로 끝나지 않는다. 원래 끝나지 않는 Electron main에서만 단다
    if (proc.versions.electron) proc.on("unhandledRejection", (reason) => this.add("error", `처리되지 않은 Promise 거부: ${describe(reason)}`));
  }
}

export function describe(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function reportSystemInfo(input: {
  app: string;
  shell: ReportSystemInfo["shell"];
  packaged: boolean;
  locale?: string;
  errors: ErrorRing;
  actionLog?: ActionLog;
}): ReportSystemInfo {
  const versions: Record<string, string> = { node: process.versions.node };
  if (process.versions.electron) versions.electron = process.versions.electron;
  if (process.versions.chrome) versions.chrome = process.versions.chrome;
  return {
    app: input.app,
    shell: input.shell,
    packaged: input.packaged,
    platform: platform(),
    osRelease: release(),
    arch: arch(),
    versions,
    ...(input.locale ? { locale: input.locale } : {}),
    uptimeSec: Math.round(process.uptime()),
    errors: input.errors.list(),
    actions: (input.actionLog?.list(15) ?? []).map((e) => ({
      at: e.time,
      summary: e.summary,
      ok: e.ok,
      ...(e.error ? { error: e.error.slice(0, 500) } : {}),
    })),
  };
}
