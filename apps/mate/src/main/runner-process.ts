import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Pi가 요구하는 가장 낮은 Node 버전 (22.19) */
const MIN_NODE: [number, number] = [22, 19];

/** `node --version` 출력이 Pi가 도는 버전인지 본다 */
export function isSupportedNodeVersion(output: string): boolean {
  const match = /^v?(\d+)\.(\d+)\./.exec(output.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

const usableNodes = new Map<string, Promise<boolean>>();

/**
 * 찾은 node가 실제로 실행되는지 본다. Homebrew로 라이브러리만 올라가 깨진 node(dyld "Library not loaded")나
 * 너무 낮은 버전을 고르면 Host Agent·실행기가 뜨지 못하므로, 그때는 Electron의 Node를 쓴다.
 * 성공한 경로만 기억한다 (실패는 사용자가 고칠 수 있으므로 다음에 다시 본다).
 */
export function probeNode(command: string): Promise<boolean> {
  const known = usableNodes.get(command);
  if (known) return known;
  const probe = execFileAsync(command, ["--version"], { timeout: 10_000, windowsHide: true }).then(
    ({ stdout }) => isSupportedNodeVersion(stdout),
    () => false,
  );
  usableNodes.set(command, probe);
  void probe.then((ok) => {
    if (!ok) usableNodes.delete(command);
  });
  return probe;
}

export interface NodeRuntime {
  command: string;
  env: Record<string, string>;
}

/**
 * 실행기(와 그 아래 Pi)를 실행할 Node를 고른다. Pi Desktop의 node-runtime과 같은 규칙이다.
 * 시스템 node를 우선하고, 없거나 실행되지 않으면 Electron 실행 파일을 Node 모드로 쓴다.
 * (앱끼리 소스를 import하지 않도록 따로 둔다. 설계 DESIGN-MATE.md §7)
 */
export async function resolveNodeRuntime(): Promise<NodeRuntime> {
  // Pi Desktop이 로그인 셸의 PATH를 읽는 중이면 기다린다 (Finder로 띄운 macOS 앱의 짧은 PATH, 이슈 #256)
  await (globalThis as Record<symbol, Promise<void> | undefined>)[Symbol.for("pi-desktop.login-path")]?.catch(() => undefined);
  const finder = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execFileAsync(finder, ["node"], { timeout: 5_000, windowsHide: true });
    const first = stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim();
    if (first && (await probeNode(first))) return { command: first, env: {} };
  } catch {
    // 아래 대체 경로로 진행
  }
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/**
 * 실행기 명령(start·stop·status)을 부른다. status는 Pi 준비 상태를 읽기만 한다. start는 실행기가 없거나 번들이 바뀌었으면 분리된 프로세스로 새로 띄우고 끝난다.
 * 실행기는 앱을 닫아도 남아 시간표를 지킨다.
 */
export async function runnerCommand(
  script: string,
  command: "start" | "stop" | "status" | "mcp-check",
  env: Record<string, string>,
): Promise<Record<string, unknown>> {
  const runtime = await resolveNodeRuntime();
  const { stdout } = await execFileAsync(runtime.command, [script, command], {
    env: { ...process.env, ...runtime.env, ...env },
    // status는 pi --list-models, mcp-check는 서버마다 연결을 해 보므로 길게 기다린다
    timeout: command === "status" ? 90_000 : command === "mcp-check" ? 150_000 : 30_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(stdout.trim().split(/\r?\n/).at(-1) ?? "{}") as Record<string, unknown>;
}
