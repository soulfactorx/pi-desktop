import { mkdir, mkdtemp, rm, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeScopeError } from "../src/write-scope";

let base: string;
let root: string;
let outside: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "mate-scope-"));
  root = join(base, "wt");
  outside = join(base, "outside");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(root, "src", "a.ts"), "x");
});

afterAll(async () => {
  // 링크(Windows junction)는 재귀 삭제가 따라 들어갈 수 있어 링크만 먼저 끊는다. 대상도 base 안이라 밖은 건드리지 않는다
  const link = join(root, "escape");
  await unlink(link).catch(() => rmdir(link).catch(() => {}));
  await rm(base, { recursive: true, force: true });
});

describe("writeScopeError", () => {
  it("작업 공간 안의 새 파일·기존 파일은 허용한다 (상대·절대·@ 경로)", () => {
    expect(writeScopeError("src/a.ts", root, root)).toBeUndefined();
    expect(writeScopeError("@src/new/b.ts", join(root, "src"), root)).toBeUndefined();
    expect(writeScopeError(join(root, "c.ts"), root, root)).toBeUndefined();
  });

  it("밖·홈·.git은 막는다", () => {
    expect(writeScopeError("../outside/x.ts", root, root)).toMatch(/밖/);
    expect(writeScopeError(join(outside, "x.ts"), root, root)).toMatch(/밖/);
    expect(writeScopeError("~/.bashrc", root, root)).toMatch(/홈/);
    expect(writeScopeError(".git/config", root, root)).toMatch(/\.git/);
    expect(writeScopeError("sub/.GIT/hooks/x", root, root)).toMatch(/\.git/);
    expect(writeScopeError("  ", root, root)).toMatch(/비었/);
  });

  it("밖을 가리키는 링크를 통해서는 쓸 수 없다", async () => {
    try {
      // Windows는 디렉터리 링크로 junction을 쓴다 (관리자 권한 없이 만들 수 있음). 테스트 폴더 안에서만 만들고 지운다
      await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // 링크를 만들 수 없는 환경
    }
    expect(writeScopeError("escape/x.ts", root, root)).toMatch(/링크/);
  });

  it("file:// 주소는 푼 경로로 검사한다", () => {
    expect(writeScopeError(pathToFileURL(join(outside, "x.ts")).href, root, root)).toMatch(/밖/);
    expect(writeScopeError(`@${pathToFileURL(join(outside, "x.ts")).href}`, root, root)).toMatch(/밖/);
    expect(writeScopeError(pathToFileURL(join(root, ".git", "config")).href, root, root)).toMatch(/\.git/);
    expect(writeScopeError(pathToFileURL(join(root, "src", "a.ts")).href, root, root)).toBeUndefined();
    expect(writeScopeError("file:///%zz", root, root)).toMatch(/file:/);
  });

  it("이름이 @로 시작하는 링크로도 밖에 쓸 수 없고, 보통의 @폴더에는 쓸 수 있다", async () => {
    expect(writeScopeError("@types/global.d.ts", root, root)).toBeUndefined();
    const link = join(root, "@ln");
    try {
      await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // 링크를 만들 수 없는 환경
    }
    try {
      expect(writeScopeError("@ln/x.ts", root, root)).toMatch(/링크/);
    } finally {
      await unlink(link).catch(() => rmdir(link));
    }
  });

  it.skipIf(process.platform === "win32")("밖을 가리키는 끊어진 링크로도 쓸 수 없다", async () => {
    await symlink(join(outside, "not-yet.ts"), join(root, "dangling.ts"));
    expect(writeScopeError("dangling.ts", root, root)).toMatch(/링크/);
  });
});
