import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSupportedNodeVersion, probeNode } from "../../src/main/runner-process";

describe("시스템 node 고르기", () => {
  it("Pi가 도는 버전(22.19 이상)만 받는다", () => {
    expect(isSupportedNodeVersion("v22.19.0\n")).toBe(true);
    expect(isSupportedNodeVersion("v24.3.1")).toBe(true);
    expect(isSupportedNodeVersion("v26.0.0")).toBe(true);
    expect(isSupportedNodeVersion("v22.18.9")).toBe(false);
    expect(isSupportedNodeVersion("v20.11.0")).toBe(false);
    expect(isSupportedNodeVersion("")).toBe(false);
  });

  it("실행되는 node는 쓴다", async () => {
    expect(await probeNode(process.execPath)).toBe(true);
  });

  it("없는 경로는 쓰지 않는다", async () => {
    expect(await probeNode(join(tmpdir(), "pi-no-such-node", "node"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("라이브러리가 깨져 실행되지 않는 node·낮은 버전은 쓰지 않는다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-node-probe-"));
    // Homebrew에서 llhttp만 올라가 dyld가 node를 띄우지 못할 때처럼 실패한다 (macOS 맥북, 2026-12-04)
    const broken = join(dir, "broken-node");
    writeFileSync(broken, "#!/bin/sh\necho 'dyld[1]: Library not loaded: /usr/local/opt/llhttp/lib/libllhttp.9.4.dylib' >&2\nexit 134\n");
    chmodSync(broken, 0o755);
    const old = join(dir, "old-node");
    writeFileSync(old, "#!/bin/sh\necho v18.20.0\n");
    chmodSync(old, 0o755);
    expect(await probeNode(broken)).toBe(false);
    expect(await probeNode(old)).toBe(false);
  });
});
