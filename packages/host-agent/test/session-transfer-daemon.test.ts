import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Methods, type SessionExportPlan, type SessionExportResult, type SessionImportInspectResult, type SessionImportResult } from "@pi-desktop/host-protocol";
import { isolatedEnv, TestClient } from "./helpers/agent-client";

const gitEnv = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  // Windows git의 줄 끝 바꾸기(CRLF)를 끈다
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.autocrlf",
  GIT_CONFIG_VALUE_0: "false",
};
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: { ...process.env, ...gitEnv }, stdio: ["ignore", "pipe", "pipe"] });

/** 앱(session-move.ts)이 하는 순서대로 데몬과 주고받는다: 계획 → 내보내기 → 조각 받기 → 조각 보내기 → 요약 → 풀기 */
describe("세션 옮기기: 데몬 RPC", () => {
  let client: TestClient;
  let base: string;
  let agentDir: string;

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "pi-transfer-rpc-"));
    agentDir = join(base, "pi-agent");
    client = new TestClient(await isolatedEnv({ ...gitEnv, PI_CODING_AGENT_DIR: agentDir }));
  });
  afterAll(async () => {
    await client?.shutdownDaemon();
  });

  it("세션과 git 작업 폴더를 묶어 조각으로 받고, 다시 보내 다른 폴더에 풀고 세션을 넣는다", async () => {
    const work = join(base, "proj");
    mkdirSync(work, { recursive: true });
    run(work, "init", "-b", "main");
    writeFileSync(join(work, "a.txt"), "1\n");
    run(work, "add", ".");
    run(work, "commit", "-m", "init");
    writeFileSync(join(work, "a.txt"), "1\n2\n");
    const sessions = join(base, "s");
    mkdirSync(sessions);
    const file = join(sessions, "x.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: "x", timestamp: "2026-12-01T00:00:00Z", cwd: work })}\n`);

    const plan = await client.request<SessionExportPlan>(Methods.sessionExportPlan, { path: file });
    expect(plan.project).toMatchObject({ kind: "git", hasRemotes: false, changed: 1 });

    const built = await client.request<SessionExportResult>(Methods.sessionExport, { sessionFile: file, content: "all", password: "pw" });
    expect(built.summary.encrypted).toBe(true);
    const parts: Buffer[] = [];
    for (let offset = 0; offset < built.size; ) {
      const chunk = await client.request<{ data: string; done: boolean }>(Methods.transferRead, { id: built.id, offset, length: 100 });
      const data = Buffer.from(chunk.data, "base64");
      parts.push(data);
      offset += data.length;
    }
    await client.request(Methods.transferDiscard, { id: built.id });
    const bundle = Buffer.concat(parts);
    expect(bundle.length).toBe(built.size);

    const { id } = await client.request<{ id: string }>(Methods.transferBegin, { size: bundle.length });
    for (let offset = 0; offset < bundle.length; offset += 50) {
      await client.request(Methods.transferWrite, { id, offset, data: bundle.subarray(offset, offset + 50).toString("base64") });
    }
    const locked = await client.request<SessionImportInspectResult>(Methods.sessionImportInspect, { id });
    expect(locked).toEqual({ needsPassword: true });
    const wrong = await client.request<SessionImportInspectResult>(Methods.sessionImportInspect, { id, password: "no" });
    expect(wrong.needsPassword && wrong.error).toBeTruthy();
    const inspect = await client.request<SessionImportInspectResult>(Methods.sessionImportInspect, { id, password: "pw" });
    expect(inspect.summary).toMatchObject({ folderName: "proj", project: { kind: "git", full: true, patch: true } });

    const target = join(base, "other", "proj");
    const result = await client.request<SessionImportResult>(Methods.sessionImport, { id, password: "pw", targetDir: target });
    expect(result.cwd).toBe(target);
    expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("1\n2\n");
    expect(result.sessionFile.startsWith(join(agentDir, "sessions"))).toBe(true);
    expect(JSON.parse(readFileSync(result.sessionFile, "utf8").split("\n")[0]!).cwd).toBe(target);
    // 푼 뒤에는 데몬이 들고 있던 묶음을 버린다
    await expect(client.request(Methods.sessionImportInspect, { id })).rejects.toThrow(/찾지 못했습니다/);
  });
});
