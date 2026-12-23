import { appendFileSync, chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkNode, findNode, isSupportedNodeVersion, probeNode } from "../../src/main/node-runtime";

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

  it("확인한 node는 다음 실행에도 기억하고, 파일이 바뀌면 다시 띄워 확인한다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-node-cache-"));
    const node = join(dir, "node.exe");
    writeFileSync(node, "x");
    let runs = 0;
    let version = "v24.1.0";
    const options = { cacheFile: join(dir, "home", "node-check.json"), run: async () => (runs++, version) };
    expect(await checkNode(node, options)).toBe(true);
    expect(await checkNode(node, options)).toBe(true);
    expect(runs).toBe(1);
    appendFileSync(node, "y");
    version = "v20.0.0";
    expect(await checkNode(node, options)).toBe(false);
    expect(await checkNode(node, options)).toBe(false); // 쓸 수 없다는 결과는 기억하지 않는다
    expect(runs).toBe(3);
  });

  it("Windows에서는 PATH의 폴더에서 node.exe를 직접 찾는다", async () => {
    const empty = mkdtempSync(join(tmpdir(), "pi-path-a-"));
    const dir = mkdtempSync(join(tmpdir(), "pi-path-b-"));
    writeFileSync(join(dir, "node.exe"), "x");
    expect(await findNode(`${empty};"${dir}";`, "win32")).toBe(join(dir, "node.exe"));
    expect(await findNode(empty, "win32")).toBeUndefined();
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
