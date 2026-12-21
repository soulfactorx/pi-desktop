import { rm, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { socketPath } from "../../host-agent/src/paths";
import { isAlive, readPid } from "./daemon";
import type { MatePaths } from "./paths";
import { socketEnv } from "./rpc-server";

/** 막 뜬 실행기가 소켓을 열기 전까지 pid 파일만으로 실행기로 보는 시간 */
export const RUNNER_START_GRACE_MS = 60_000;

/** 실행기 소켓이 연결을 받는지 (Windows는 named pipe) */
export function runnerSocketAnswers(paths: MatePaths, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath(socketEnv(paths)));
    const done = (ok: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

export interface RunnerCheck {
  answers?: (paths: MatePaths) => Promise<boolean>;
  now?: () => number;
}

/**
 * pid 파일의 번호가 Mate 실행기인지 (#271).
 * PC를 끄면 실행기가 pid 파일을 지우지 못하고, 재부팅 뒤 Windows는 같은 번호를 다른 프로그램에 다시 준다.
 * 그래서 그 번호의 프로세스가 살아 있는 것만으로는 모른다. 실행기 소켓이 받거나,
 * pid 파일을 막 써서(소켓을 열기 전, 시작하는 중) 아직 소켓이 없을 때만 실행기로 본다.
 */
export async function isRunner(paths: MatePaths, pid: number | undefined, check: RunnerCheck = {}): Promise<boolean> {
  if (!isAlive(pid)) return false;
  if (await (check.answers ?? runnerSocketAnswers)(paths)) return true;
  const written = await stat(paths.pid).then(
    (s) => s.mtimeMs,
    () => 0,
  );
  return (check.now ?? Date.now)() - written < RUNNER_START_GRACE_MS;
}

/** 실행기가 아닌 pid가 적힌 pid 파일을 지운다 (그사이 새 실행기가 자기 pid를 썼으면 그대로 둔다) */
export async function clearStalePid(paths: MatePaths, pid: number): Promise<void> {
  if ((await readPid(paths)) === pid) await rm(paths.pid, { force: true });
}
