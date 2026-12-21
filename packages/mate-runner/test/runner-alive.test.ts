import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, utimes, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { socketPath } from "../../host-agent/src/paths";
import { acquirePid, readPid } from "../src/daemon";
import { matePaths } from "../src/paths";
import { socketEnv } from "../src/rpc-server";
import { clearStalePid, isRunner, RUNNER_START_GRACE_MS, runnerSocketAnswers } from "../src/runner-alive";

/** 실행기가 아닌 살아 있는 프로세스 (재부팅 뒤 같은 번호를 받은 다른 프로그램 대신) */
let other: ChildProcess;
let paths: ReturnType<typeof matePaths>;

beforeEach(async () => {
  other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  await new Promise((r) => other.once("spawn", r));
  // 소켓 경로 길이 제한(유닉스 104자)에 걸리지 않게 짧은 임시 폴더를 쓴다
  paths = matePaths(await mkdtemp(join(tmpdir(), "mra-")));
  await mkdir(paths.runDir, { recursive: true });
});

afterEach(() => {
  other.kill();
});

/** pid 파일에 번호를 적고, 쓴 시각을 ageMs 전으로 둔다 */
async function writePid(pid: number, ageMs: number): Promise<void> {
  await writeFile(paths.pid, String(pid), "utf8");
  const at = (Date.now() - ageMs) / 1000;
  await utimes(paths.pid, at, at);
}

describe("실행기인지 확인 (#271)", () => {
  it("남은 pid 파일의 번호를 다른 프로세스가 쓰면 실행기가 아니다", async () => {
    await writePid(other.pid!, 4 * 24 * 3600_000);
    expect(await isRunner(paths, other.pid)).toBe(false);
  });

  it("막 쓴 pid 파일은 소켓을 열기 전이라도 시작하는 실행기로 본다", async () => {
    await writePid(other.pid!, 1_000);
    expect(await isRunner(paths, other.pid)).toBe(true);
    // 시작 시간이 지나도 소켓이 없으면 실행기가 아니다
    expect(await isRunner(paths, other.pid, { now: () => Date.now() + RUNNER_START_GRACE_MS })).toBe(false);
  });

  it("실행기 소켓이 받으면 오래된 pid 파일이어도 실행기다", async () => {
    await writePid(other.pid!, 4 * 24 * 3600_000);
    const server: Server = createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(socketPath(socketEnv(paths)), r));
    try {
      expect(await runnerSocketAnswers(paths)).toBe(true);
      expect(await isRunner(paths, other.pid)).toBe(true);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("끝난 프로세스의 번호는 소켓과 관계없이 실행기가 아니다", async () => {
    other.kill();
    await new Promise((r) => other.once("exit", r));
    await writePid(other.pid!, 1_000);
    expect(await isRunner(paths, other.pid, { answers: async () => true })).toBe(false);
  });

  it("acquirePid는 다른 프로세스 번호가 남은 pid 파일을 넘어서 자기 번호를 적는다", async () => {
    await writePid(other.pid!, 4 * 24 * 3600_000);
    expect(await acquirePid(paths, (pid) => isRunner(paths, pid))).toBe(true);
    expect(await readPid(paths)).toBe(process.pid);
  });

  it("acquirePid는 시작 중인 다른 실행기가 있으면 물러난다", async () => {
    await writePid(other.pid!, 1_000);
    expect(await acquirePid(paths, (pid) => isRunner(paths, pid))).toBe(false);
    expect(await readPid(paths)).toBe(other.pid);
  });

  it("clearStalePid는 그사이 다른 번호로 바뀐 pid 파일을 지우지 않는다", async () => {
    await writePid(12345, 0);
    await clearStalePid(paths, other.pid!);
    expect(await readPid(paths)).toBe(12345);
    await clearStalePid(paths, 12345);
    expect(await readPid(paths)).toBeUndefined();
  });
});
