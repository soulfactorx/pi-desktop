import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Methods, type FolderEnv, type SessionOpenResult } from "@pi-desktop/host-protocol";
import { gitInfo, redactRemote } from "../src/git-info";
import { ancestorsOf, loadInheritStore, planInheritance, resourceName, setInheritMode, type InheritSdk } from "../src/inherit";
import { isolatedEnv, TestClient } from "./helpers/agent-client";
import { MOCK_MODEL_ARGS, PI_CLI, PI_PACKAGE_DIR, setupRealPi, type RealPiFixture } from "./helpers/real-pi";

const loadSdk = async () => (await import(pathToFileURL(join(PI_PACKAGE_DIR, "dist", "index.js")).href)) as InheritSdk;

/**
 * home/proj/.pi: 스킬 shared, 프롬프트 team·dup
 * home/proj/sub/.pi: 프롬프트 dup (상위 dup을 가린다)
 * home/proj/sub/deep: .pi 없음
 * home/other/.pi: 신뢰하지 않은 폴더, home/other/child
 */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "pi-inherit-"));
  const home = join(base, "home");
  const agentDir = join(base, "agent");
  const proj = join(home, "proj");
  const sub = join(proj, "sub");
  const deep = join(sub, "deep");
  const other = join(home, "other");
  for (const d of [agentDir, join(proj, ".pi", "skills", "shared"), join(proj, ".pi", "prompts"), join(sub, ".pi", "prompts"), deep, join(other, ".pi", "prompts"), join(other, "child")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(proj, ".pi", "skills", "shared", "SKILL.md"), "---\nname: shared\ndescription: 공용 스킬\n---\n# shared\n");
  writeFileSync(join(proj, ".pi", "prompts", "team.md"), "---\ndescription: 팀 프롬프트\n---\nhi\n");
  writeFileSync(join(proj, ".pi", "prompts", "dup.md"), "---\ndescription: 위 dup\n---\nup\n");
  writeFileSync(join(sub, ".pi", "prompts", "dup.md"), "---\ndescription: 아래 dup\n---\ndown\n");
  writeFileSync(join(other, ".pi", "prompts", "secret.md"), "---\ndescription: 신뢰 안 함\n---\nno\n");
  return { base, home, agentDir, proj, sub, deep, other, store: join(base, "store") };
}

describe("ancestorsOf·resourceName", () => {
  it("홈 아래면 홈 직전까지, 홈 자신은 상위를 보지 않는다", () => {
    const home = join(tmpdir(), "h");
    expect(ancestorsOf(join(home, "a", "b", "c"), home)).toEqual([join(home, "a", "b"), join(home, "a")]);
    expect(ancestorsOf(home, home)).toEqual([]);
  });

  it("스킬은 폴더 이름, 확장 index는 폴더 이름, 나머지는 파일 이름", () => {
    expect(resourceName("skills", join("x", "shared", "SKILL.md"))).toBe("shared");
    expect(resourceName("prompts", join("x", "team.md"))).toBe("team");
    expect(resourceName("extensions", join("x", "tool", "index.ts"))).toBe("tool");
  });
});

describe("planInheritance (실제 Pi SDK)", () => {
  it("상위 폴더 .pi 리소스를 물려주고, 이름이 같으면 가까운 폴더 것이 이기며, 신뢰하지 않은 폴더는 건너뛴다", async () => {
    const f = fixture();
    const sdk = await loadSdk();
    new sdk.ProjectTrustStore(f.agentDir).set(f.proj, true);

    const plan = await planInheritance(sdk, f.deep, f.agentDir, {}, f.home);
    expect(plan.info).toMatchObject({ mode: "inherit", explicit: false, ownConfig: false });
    expect(plan.info.sources.map((s) => [s.dir, s.status])).toEqual([
      [f.sub, "used"],
      [f.proj, "used"],
    ]);
    const proj = plan.info.sources[1]!;
    expect(proj.prompts.map((p) => resourceName("prompts", p))).toEqual(["team"]); // dup은 sub 것에 가려진다
    expect(proj.skills.map((p) => resourceName("skills", p))).toEqual(["shared"]);
    expect(plan.args).toContain("--prompt-template");
    expect(plan.args).toContain(join(f.sub, ".pi", "prompts", "dup.md"));
    expect(plan.args).not.toContain(join(f.proj, ".pi", "prompts", "dup.md"));

    // 자기 .pi가 있는 폴더(상속+하위): 자기 dup이 이긴다
    const fromSub = await planInheritance(sdk, f.sub, f.agentDir, {}, f.home);
    expect(fromSub.info.ownConfig).toBe(true);
    expect(fromSub.args).not.toContain(join(f.proj, ".pi", "prompts", "dup.md"));
    expect(fromSub.args).toContain(join(f.proj, ".pi", "prompts", "team.md"));

    const untrusted = await planInheritance(sdk, join(f.other, "child"), f.agentDir, {}, f.home);
    expect(untrusted.info.sources).toMatchObject([{ dir: f.other, status: "untrusted", prompts: [] }]);
    expect(untrusted.args).toEqual([]);
  });

  it("하위 전용으로 정한 폴더는 물려받지 않고, 그 아래 폴더의 상속도 거기서 멈춘다", async () => {
    const f = fixture();
    const sdk = await loadSdk();
    new sdk.ProjectTrustStore(f.agentDir).set(f.proj, true);
    await setInheritMode(f.store, f.sub, "own");
    const store = await loadInheritStore(f.store);

    const own = await planInheritance(sdk, f.sub, f.agentDir, store, f.home);
    expect(own.info).toMatchObject({ mode: "own", explicit: true, sources: [] });
    expect(own.args).toEqual([]);

    const deep = await planInheritance(sdk, f.deep, f.agentDir, store, f.home);
    expect(deep.info.stoppedAt).toBe(f.sub);
    expect(deep.info.sources.map((s) => s.dir)).toEqual([f.sub]);
    expect(deep.args).not.toContain(join(f.proj, ".pi", "prompts", "team.md"));

    await setInheritMode(f.store, f.sub, null);
    expect(await loadInheritStore(f.store)).toEqual({});
  });
});

describe("gitInfo", () => {
  it("원격 주소의 계정·토큰을 지운다", () => {
    expect(redactRemote("https://user:tok@github.com/a/b.git")).toBe("https://github.com/a/b.git");
    expect(redactRemote("git@github.com:a/b.git")).toBe("git@github.com:a/b.git");
  });

  it("저장소의 맨 위·브랜치·바뀐 파일 수를 읽고, 저장소 밖이면 없다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-git-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "처음");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.txt"), "a");
    const info = await gitInfo(join(dir, "src"));
    expect(info).toMatchObject({ branch: "main", subject: "처음", changed: 1 });
    expect(info?.worktree).toBeUndefined(); // 하위 폴더에서 물어도 worktree가 아니다
    expect(info?.root.replace(/\\/g, "/").toLowerCase()).toContain(dir.replace(/\\/g, "/").split("/").pop()!.toLowerCase());
    expect(await gitInfo(mkdtempSync(join(tmpdir(), "pi-nogit-")))).toBeUndefined();
  });
});

/** 하위 폴더에서 연 실제 Pi 세션이 상위 폴더 .pi의 프롬프트를 쓰는지 */
describe("상위 리소스 상속 (실제 Pi)", () => {
  let fixtureRef: RealPiFixture;
  let client: TestClient;
  let parent: string;
  let child: string;

  const commandsIn = async (cwd: string) => {
    const { session } = await client.request<SessionOpenResult>(Methods.sessionOpen, { cwd, piArgs: MOCK_MODEL_ARGS, env: fixtureRef.piEnv });
    const listed = await client.request<{ data: { commands: Array<{ name: string }> } }>(Methods.sessionSend, {
      sessionId: session.sessionId,
      command: { type: "get_commands" },
    });
    await client.request(Methods.sessionClose, { sessionId: session.sessionId });
    return listed.data.commands.map((c) => c.name);
  };

  beforeAll(async () => {
    fixtureRef = await setupRealPi();
    parent = mkdtempSync(join(tmpdir(), "pi-inherit-parent-"));
    child = join(parent, "child");
    mkdirSync(join(parent, ".pi", "prompts"), { recursive: true });
    mkdirSync(child);
    writeFileSync(join(parent, ".pi", "prompts", "team.md"), "---\ndescription: 팀 프롬프트\n---\nhi\n");
    client = new TestClient(await isolatedEnv({ PI_DESKTOP_PI_CLI: PI_CLI, PI_CODING_AGENT_DIR: fixtureRef.piEnv.PI_CODING_AGENT_DIR! }));
    // 상위 폴더를 신뢰해야 물려준다
    await client.request(Methods.trustSet, { cwd: parent, decision: true });
  });

  afterAll(async () => {
    await client?.shutdownDaemon();
    await fixtureRef?.llm.close();
  });

  it("하위 폴더 세션에 상위 폴더의 프롬프트가 들어오고, 하위 전용으로 정하면 빠진다", async () => {
    const env = await client.request<FolderEnv>(Methods.folderEnv, { cwd: child });
    expect(env.inherit.sources.map((s) => s.dir)).toEqual([parent]);
    expect(await commandsIn(child)).toContain("team");

    const own = await client.request<FolderEnv>(Methods.folderInheritSet, { cwd: child, mode: "own" });
    expect(own.inherit).toMatchObject({ mode: "own", sources: [] });
    expect(await commandsIn(child)).not.toContain("team");
  });
});
