import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveNodeRuntime } from "../../../desktop/src/main/node-runtime";

const execFileAsync = promisify(execFile);

// 실행기(와 그 아래 Pi)를 실행할 Node. Pi Desktop과 한 프로세스에서 도므로 같은 확인 결과를 나눠 쓴다
// (node를 띄우는 데 1초씩 걸리는 사내 PC에서 두 번 확인하지 않게)
export { isSupportedNodeVersion, probeNode, resolveNodeRuntime } from "../../../desktop/src/main/node-runtime";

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
