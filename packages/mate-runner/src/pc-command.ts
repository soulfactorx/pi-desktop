import { spawn } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import type { MatePaths } from "./paths";
import { readLock } from "./emergency";
import { loadConfig } from "./store";

/**
 * PC 조작 (docs/MATE-REMOTE-CONTROL.md 3단계). 대화·휴대폰이 제안한 명령을, 사용자가 명령 전체를 보고 [실행]을 누른 뒤에만
 * 실행기가 실행한다. 실행 직전에 다시 확인한다: PC 조작이 켜져 있고 잠기지 않았는지.
 * 모든 요청·실행·거절을 pc-commands.jsonl에 남긴다 (앱의 휴대폰 탭에서 본다).
 */

import type { PcCommandRecord, PcShell } from "./power-types";

export type { PcCommandRecord, PcShell };

/** 승인 질문이 유효한 시간: 이보다 오래된 [실행]은 받지 않는다 */
export const PC_APPROVAL_MS = 10 * 60_000;
/** 명령 하나의 실행 시간 상한 */
export const PC_TIMEOUT_MS = 2 * 60_000;
const OUTPUT_LIMIT = 6000;

export function defaultShell(platform: NodeJS.Platform = process.platform): PcShell {
  return platform === "win32" ? "powershell" : "bash";
}

export function normalizeShell(value: unknown, platform: NodeJS.Platform = process.platform): PcShell {
  if (value === "powershell" || value === "cmd" || value === "bash") {
    if (value === "cmd" && platform !== "win32") return "bash";
    return value;
  }
  return defaultShell(platform);
}

/** 셸 실행 파일과 인자 */
export function shellArgs(shell: PcShell, command: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (shell === "powershell") {
    const file = platform === "win32" ? "powershell.exe" : "pwsh";
    // 출력은 UTF-8로 (한글이 깨지지 않게)
    return { file, args: ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`] };
  }
  if (shell === "cmd") return { file: "cmd.exe", args: ["/d", "/s", "/c", `chcp 65001 >nul & ${command}`] };
  return { file: platform === "win32" ? "bash.exe" : "/bin/bash", args: ["-lc", command] };
}

export async function logPcCommand(paths: MatePaths, record: PcCommandRecord): Promise<void> {
  await appendFile(paths.pcLog, `${JSON.stringify(record)}\n`).catch(() => undefined);
}

export async function readPcLog(paths: MatePaths, limit = 30): Promise<PcCommandRecord[]> {
  try {
    const lines = (await readFile(paths.pcLog, "utf8")).split("\n").filter(Boolean);
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l) as PcCommandRecord;
        } catch {
          return undefined;
        }
      })
      .filter((r): r is PcCommandRecord => !!r)
      .reverse();
  } catch {
    return [];
  }
}

function cap(text: string): string {
  return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT / 2)}\n… (${text.length - OUTPUT_LIMIT}자 줄임) …\n${text.slice(-OUTPUT_LIMIT / 2)}` : text;
}

/** 승인한 명령을 실행한다. 꺼져 있거나 잠겼으면 실행하지 않는다 */
export async function runPcCommand(
  paths: MatePaths,
  input: { command: string; shell: PcShell; source: string; reason?: string },
  options: { now?: () => number; timeoutMs?: number; spawnImpl?: typeof spawn } = {},
): Promise<PcCommandRecord> {
  const now = options.now ?? Date.now;
  const base = { at: now(), command: input.command, shell: input.shell, source: input.source, ...(input.reason ? { reason: input.reason } : {}) };
  const [config, lock] = await Promise.all([loadConfig(paths), readLock(paths)]);
  if (lock || !config.power.pcControl) {
    const record: PcCommandRecord = { ...base, status: "blocked", output: lock ? "비상 정지로 잠겨 있어 실행하지 않았습니다" : "PC 조작이 꺼져 있어 실행하지 않았습니다" };
    await logPcCommand(paths, record);
    return record;
  }
  const { file, args } = shellArgs(input.shell, input.command);
  const started = now();
  const record = await new Promise<PcCommandRecord>((resolve) => {
    let out = "";
    let done = false;
    const finish = (exitCode: number | null, extra = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...base, status: "ran", exitCode, durationMs: now() - started, output: cap(`${out}${extra}`.trim()) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = (options.spawnImpl ?? spawn)(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ ...base, status: "ran", exitCode: null, durationMs: 0, output: `실행하지 못했습니다: ${(error as Error).message}` });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(null, `\n(${Math.round((options.timeoutMs ?? PC_TIMEOUT_MS) / 1000)}초가 지나 멈췄습니다)`);
    }, options.timeoutMs ?? PC_TIMEOUT_MS);
    child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.on("error", (error) => finish(null, `\n실행하지 못했습니다: ${error.message}`));
    child.on("close", (code) => finish(code));
  });
  await logPcCommand(paths, record);
  return record;
}
