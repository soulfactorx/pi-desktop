import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildExport,
  cleanRemote,
  decodeBundle,
  encodeBundle,
  exportPlan,
  importBundle,
  isSecretFile,
  rewritePaths,
  sessionDirName,
  TransferStore,
  type BundleManifest,
} from "../src/session-transfer";

// CI에 git 사용자 설정이 없어도 커밋할 수 있게 한다
Object.assign(process.env, {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  // Windows git의 줄 끝 바꾸기(CRLF)를 끈다 (파일 내용을 그대로 비교한다)
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.autocrlf",
  GIT_CONFIG_VALUE_0: "false",
});

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let base: string;
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pi-transfer-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function sessionFile(dir: string, cwd: string, extra: object[] = []): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "s.jsonl");
  const lines = [
    { type: "session", version: 3, id: "old-id", timestamp: "2026-12-01T00:00:00.000Z", cwd, parentSession: "/old/parent.jsonl" },
    { type: "session_info", id: "a1", parentId: null, timestamp: "2026-12-01T00:00:01.000Z", name: "로그인 고치기" },
    { type: "message", id: "a2", parentId: "a1", timestamp: "2026-12-01T00:00:02.000Z", message: { role: "user", content: `${cwd}/src/a.ts 를 고쳐 줘` } },
    ...extra,
  ];
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  return file;
}

describe("세션 옮기기: 묶음 형식", () => {
  const manifest = (): BundleManifest => ({
    format: "pi-desktop-session",
    v: 1,
    createdAt: 1,
    source: { platform: "win32", cwd: "C:\\a", root: "C:\\a" },
    session: { entries: 1 },
    project: { kind: "none" },
    skipped: [],
    entries: [
      { name: "session.jsonl", size: 3 },
      { name: "files/x", size: 2 },
    ],
  });

  it("묶고 풀면 같은 내용이고, 비밀번호를 주면 그 비밀번호로만 풀린다", () => {
    const plain = decodeBundle(encodeBundle(manifest(), [Buffer.from("abc"), Buffer.from("xy")]));
    expect(plain.files.get("files/x")!.toString()).toBe("xy");
    const locked = encodeBundle(manifest(), [Buffer.from("abc"), Buffer.from("xy")], "비밀");
    expect(locked.includes(Buffer.from("abc"))).toBe(false);
    expect(() => decodeBundle(locked)).toThrow(/비밀번호가 필요/);
    expect(() => decodeBundle(locked, "틀림")).toThrow(/맞지 않거나/);
    expect(decodeBundle(locked, "비밀").files.get("session.jsonl")!.toString()).toBe("abc");
    expect(() => decodeBundle(Buffer.from("zip"))).toThrow(/세션 파일\(.pisession\)이 아닙니다/);
  });

  it("비밀일 수 있는 파일과 원격 주소의 계정을 거른다", () => {
    for (const f of [".env", ".env.local", "a/server.key", "id_rsa", "cert.pfx", ".npmrc", "auth.json", "secrets.yaml"]) expect(isSecretFile(f), f).toBe(true);
    for (const f of [".env.example", "id_rsa.pub", "src/env.ts", "keys.md"]) expect(isSecretFile(f), f).toBe(false);
    expect(cleanRemote("https://me:ghp_x@github.com/o/r.git")).toBe("https://github.com/o/r.git");
    expect(cleanRemote("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
  });

  it("세션 기록의 경로를 모양마다 바꾸고, 이름이 이어지는 옆 폴더는 두다", () => {
    const line = JSON.stringify({ t: "C:\\Users\\a\\proj\\src C:/Users/a/proj/x /c/Users/a/proj/y C:\\Users\\a\\proj2" });
    const out = JSON.parse(rewritePaths(line, "C:\\Users\\a\\proj", "D:\\work\\proj")).t as string;
    expect(out).toBe("D:\\work\\proj\\src D:/work/proj/x /d/work/proj/y C:\\Users\\a\\proj2");
    expect(rewritePaths('"/home/a/p/x"', "/home/a/p", "/Users/b/p")).toBe('"/Users/b/p/x"');
    if (process.platform === "win32") expect(sessionDirName("C:\\a\\p")).toBe("--C--a-p--");
    else expect(sessionDirName("/home/a/p")).toBe("--home-a-p--");
  });

  it("조각으로 주고받는다", () => {
    const store = new TransferStore();
    const id = store.put(Buffer.from("hello world"));
    expect(store.read(id, 0, 5)).toEqual({ data: Buffer.from("hello").toString("base64"), done: false });
    expect(store.read(id, 5, 100).done).toBe(true);
    const up = store.begin(4);
    store.write(up, 0, Buffer.from("ab").toString("base64"));
    store.write(up, 2, Buffer.from("cd").toString("base64"));
    expect(store.get(up).data.toString()).toBe("abcd");
    expect(() => store.write(up, 3, Buffer.from("xy").toString("base64"))).toThrow();
    store.discard(up);
    expect(() => store.get(up)).toThrow(/찾지 못했습니다/);
  });
});

describe("세션 옮기기: git 저장소", () => {
  let remote: string;
  let work: string;
  let file: string;

  beforeAll(() => {
    remote = join(base, "remote.git");
    work = join(base, "pc-a", "proj");
    mkdirSync(work, { recursive: true });
    run(base, "init", "--bare", "-b", "main", remote);
    run(work, "init", "-b", "main");
    writeFileSync(join(work, "a.txt"), "one\n");
    writeFileSync(join(work, ".gitignore"), "ignored/\n");
    run(work, "add", ".");
    run(work, "commit", "-m", "first");
    run(work, "remote", "add", "origin", remote);
    run(work, "push", "-u", "origin", "main");
    // push하지 않은 커밋, 커밋하지 않은 변경, 새 파일, 비밀 파일, 무시하는 파일
    writeFileSync(join(work, "b.txt"), "two\n");
    run(work, "add", "b.txt");
    run(work, "commit", "-m", "second (not pushed)");
    writeFileSync(join(work, "a.txt"), "one\nchanged\n");
    writeFileSync(join(work, "new.md"), "새 파일\n");
    writeFileSync(join(work, ".env"), "TOKEN=secret\n");
    mkdirSync(join(work, "ignored"));
    writeFileSync(join(work, "ignored", "big.bin"), "x");
    file = sessionFile(join(base, "pc-a", "sessions"), work);
  });

  it("계획: 브랜치·push하지 않은 커밋·변경·새 파일·비밀 파일을 알려 준다", async () => {
    const plan = await exportPlan(file);
    expect(plan.name).toBe("로그인 고치기");
    expect(plan.project).toMatchObject({ kind: "git", branch: "main", unpushed: 1, changed: 1, hasRemotes: true, subdir: "" });
    if (plan.project.kind !== "git") throw new Error("git");
    expect(plan.project.untracked.count).toBe(1);
    expect(plan.project.skipped).toEqual([".env (비밀일 수 있는 파일)"]);
  });

  it("원격에 닿는 PC: 원격을 받고 push하지 않은 커밋·변경·새 파일을 붙여 같은 상태로 연다", async () => {
    const built = await buildExport({ sessionFile: file, content: "all", password: "pw" });
    expect(built.name).toBe("로그인 고치기.pisession");
    expect(built.summary.project).toMatchObject({ kind: "git", bundle: true, full: false, patch: true, untracked: 1 });
    const agentDir = join(base, "pc-b", "agent");
    const target = join(base, "pc-b", "work", "proj");
    const result = await importBundle(built.data, { password: "pw", targetDir: target, agentDir });
    expect(result.cwd).toBe(target);
    expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("one\nchanged\n");
    expect(readFileSync(join(target, "b.txt"), "utf8")).toBe("two\n");
    expect(readFileSync(join(target, "new.md"), "utf8")).toBe("새 파일\n");
    expect(existsSync(join(target, ".env"))).toBe(false);
    expect(existsSync(join(target, "ignored"))).toBe(false);
    expect(run(target, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(run(target, "log", "-1", "--format=%s")).toBe("second (not pushed)");
    // 세션: 새 ID, 새 경로, 같은 Pi 세션 폴더 규칙
    expect(result.sessionFile.startsWith(join(agentDir, "sessions", sessionDirName(target)))).toBe(true);
    const lines = readFileSync(result.sessionFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ type: "session", cwd: target });
    expect(lines[0].id).not.toBe("old-id");
    expect(lines[0].parentSession).toBeUndefined();
    expect(lines[2].message.content).toBe(`${target}/src/a.ts 를 고쳐 줘`);
    expect(result.notes.join(" ")).toMatch(/담지 않은 파일 1개/);
  });

  it("원격에 닿지 않는 PC: 전체 기록을 담으면 원격 없이도 열고, origin 주소는 원래대로 둔다", async () => {
    const built = await buildExport({ sessionFile: file, content: "all", fullHistory: true });
    const target = join(base, "pc-c", "proj");
    // 원격을 지운 것처럼: 묶음만으로 만든다
    const result = await importBundle(built.data, { targetDir: target, agentDir: join(base, "pc-c", "agent") });
    expect(run(target, "log", "--format=%s").split("\n")).toEqual(["second (not pushed)", "first"]);
    expect(run(target, "remote", "get-url", "origin")).toBe(remote);
    expect(readFileSync(join(target, "a.txt"), "utf8")).toBe("one\nchanged\n");
    expect(result.notes[0]).toMatch(/전체 기록/);
  });

  it("비어 있지 않은 다른 폴더에는 풀지 않는다", async () => {
    const built = await buildExport({ sessionFile: file, content: "all" });
    const target = join(base, "pc-d");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "x"), "x");
    await expect(importBundle(built.data, { targetDir: target, agentDir: join(base, "pc-d-agent") })).rejects.toThrow(/비어 있지 않습니다/);
  });
});

describe("세션 옮기기: git이 아닌 폴더", () => {
  it("글 파일만 고르면 바이너리와 다시 만들 수 있는 폴더·비밀 파일은 빼고 푼다", async () => {
    const work = join(base, "plain");
    mkdirSync(join(work, "src"), { recursive: true });
    mkdirSync(join(work, "node_modules", "x"), { recursive: true });
    writeFileSync(join(work, "src", "main.py"), "print('안녕')\n");
    writeFileSync(join(work, "image.png"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    writeFileSync(join(work, "node_modules", "x", "i.js"), "x");
    writeFileSync(join(work, ".env"), "A=1");
    const file = sessionFile(join(base, "plain-sessions"), work);
    const plan = await exportPlan(file);
    expect(plan.project).toMatchObject({ kind: "files", count: 2, textCount: 1, binaryCount: 1 });
    const built = await buildExport({ sessionFile: file, content: "text" });
    const target = join(base, "plain-b");
    const result = await importBundle(built.data, { targetDir: target, agentDir: join(base, "plain-agent") });
    expect(readdirSync(target).sort()).toEqual(["src"]);
    expect(readFileSync(join(target, "src", "main.py"), "utf8")).toBe("print('안녕')\n");
    expect(result.cwd).toBe(target);
  });

  it("세션만 내보내면 폴더 내용 없이 세션만 옮긴다", async () => {
    const work = join(base, "only");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "a.txt"), "a");
    const file = sessionFile(join(base, "only-sessions"), work);
    const built = await buildExport({ sessionFile: file, content: "none" });
    expect(decodeBundle(built.data).manifest.entries.map((e) => e.name)).toEqual(["session.jsonl"]);
  });
});
