import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureSpawnHelper, terminalSpawnError } from "../../src/main/terminal";

describe("macOS 터미널 보조 프로그램 (이슈 #242)", () => {
  it.skipIf(process.platform === "win32")("실행 권한이 없는 spawn-helper에 권한을 주고, 이미 있으면 두고, 없는 파일은 넘어간다", () => {
    const dir = mkdtempSync(join(tmpdir(), "pty-helper-"));
    const bad = join(dir, "spawn-helper");
    const good = join(dir, "ok-helper");
    writeFileSync(bad, "x");
    writeFileSync(good, "x");
    chmodSync(bad, 0o644);
    chmodSync(good, 0o755);
    expect(ensureSpawnHelper("darwin", "x64", [bad, good, join(dir, "missing")])).toEqual([bad]);
    expect(statSync(bad).mode & 0o777).toBe(0o755);
  });

  it("macOS가 아니면 아무것도 하지 않는다", () => {
    expect(ensureSpawnHelper("win32", "x64", ["/nope"])).toEqual([]);
  });

  it("macOS의 posix_spawnp 실패에는 고치는 방법을 붙인다", () => {
    expect(terminalSpawnError(new Error("posix_spawnp failed."), "darwin").message).toMatch(/chmod \+x .*spawn-helper/);
    expect(terminalSpawnError(new Error("posix_spawnp failed."), "linux").message).toBe("posix_spawnp failed.");
  });
});
