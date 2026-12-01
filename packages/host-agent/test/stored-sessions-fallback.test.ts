import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listStoredSessions, listStoredSessionsFromFiles, loadPiSdk } from "../src/pi-sdk";
import { PI_PACKAGE_DIR } from "./helpers/real-pi";

/** Pi SDK를 못 불러올 때 세션 파일을 직접 읽는 목록이 SDK(설치된 Pi)와 같은 결과를 내는지 */
describe("세션 목록: SDK 없이 읽기 (설치본에서 파일이 빠졌을 때)", () => {
  let base: string;
  let project: string;
  let sessions: string;
  const line = (o: unknown) => JSON.stringify(o);

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "pi-fallback-"));
    project = join(base, "proj");
    await mkdir(project);
    sessions = join(base, "agent", "sessions");
    const dir = join(sessions, `--${resolve(project).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "2026-12-01T00-00-00-000Z_s1.jsonl"),
      [
        line({ type: "session", version: 3, id: "s1", timestamp: "2026-12-01T00:00:00.000Z", cwd: project }),
        line({ type: "message", id: "m1", parentId: null, timestamp: "2026-12-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "안녕" }], timestamp: 1796083201000 } }),
        line({ type: "message", id: "m2", parentId: "m1", timestamp: "2026-12-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "네" }], timestamp: 1796083202000 } }),
        line({ type: "session_info", id: "i1", parentId: "m2", timestamp: "2026-12-01T00:00:03.000Z", name: "인사" }),
        "",
      ].join("\n"),
    );
    await writeFile(join(dir, "broken.jsonl"), "not json\n");
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("폴더 기록과 전체 기록이 SDK와 같다", async () => {
    const env = { PI_CODING_AGENT_DIR: join(base, "agent") };
    const sdk = await loadPiSdk({ cliPath: "", packageDir: PI_PACKAGE_DIR, version: "test", source: "env" });
    const old = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = env.PI_CODING_AGENT_DIR;
    try {
      for (const params of [{ cwd: project }, {}, { sessionDir: join(sessions, (await import("node:fs")).readdirSync(sessions)[0]!) }]) {
        const expected = await listStoredSessions(sdk, params);
        const actual = await listStoredSessionsFromFiles(params, env);
        expect(actual).toEqual(expected);
      }
    } finally {
      if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = old;
    }
    expect((await listStoredSessionsFromFiles({}, env))[0]).toMatchObject({ id: "s1", name: "인사", firstMessage: "안녕", messageCount: 2 });
  });
});
