import { describe, expect, it } from "vitest";
import { describeFetchError, maskProxy, parseResolvedProxy, resolveProxy, retryDelayMs } from "../src/remote/proxy";
import { loadConfig, saveConfig } from "../src/store";
import { matePaths } from "../src/paths";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("텔레그램 프록시·재시도 (회사망)", () => {
  it("자동은 환경 변수 → PC 프록시 설정 순, NO_PROXY면 바로 접속", () => {
    const auto = { proxyMode: "auto" as const };
    expect(resolveProxy(auto, {}, undefined)).toBeUndefined();
    expect(resolveProxy(auto, {}, "http://sys:3128")).toBe("http://sys:3128");
    expect(resolveProxy(auto, { HTTPS_PROXY: "http://env:8080" }, "http://sys:3128")).toBe("http://env:8080");
    expect(resolveProxy(auto, { https_proxy: "http://env:8080", NO_PROXY: ".telegram.org" }, "http://sys:3128")).toBeUndefined();
    expect(resolveProxy({ proxyMode: "none" }, { HTTPS_PROXY: "http://env:8080" }, "http://sys:3128")).toBeUndefined();
    expect(resolveProxy({ proxyMode: "manual", proxy: "http://me:1" }, { HTTPS_PROXY: "http://env:8080" })).toBe("http://me:1");
  });

  it("Electron의 프록시 결과를 읽고, 계정은 가린다", () => {
    expect(parseResolvedProxy("DIRECT")).toBeUndefined();
    expect(parseResolvedProxy("PROXY proxy.corp:8080; DIRECT")).toBe("http://proxy.corp:8080");
    expect(parseResolvedProxy("SOCKS5 s:1080; HTTPS secure.corp:443")).toBe("https://secure.corp:443");
    expect(maskProxy("http://user:pass@proxy:8080")).toBe("http://***@proxy:8080");
    expect(maskProxy("http://proxy:8080")).toBe("http://proxy:8080");
  });

  it("잇달아 실패하면 5초부터 두 배씩 2분까지, 다섯 번이 넘으면 15분, 열 번이 넘으면 30분", () => {
    expect([1, 2, 3, 4, 5].map(retryDelayMs)).toEqual([5_000, 10_000, 20_000, 40_000, 80_000]);
    expect(retryDelayMs(6)).toBe(15 * 60_000);
    expect(retryDelayMs(10)).toBe(15 * 60_000);
    expect(retryDelayMs(11)).toBe(30 * 60_000);
    expect(retryDelayMs(100)).toBe(30 * 60_000);
  });

  it("fetch failed에 실제 원인을 붙인다", () => {
    const err = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    expect(describeFetchError(err)).toBe("fetch failed (ECONNRESET: 연결이 끊김 (방화벽 차단일 수 있음))");
    expect(describeFetchError(new Error("x"))).toBe("x");
  });

  it("설정: 기본은 자동, 프록시 주소는 http(s)://호스트:포트만 받는다", async () => {
    const paths = matePaths(await mkdtemp(join(tmpdir(), "mate-proxy-")));
    expect((await loadConfig(paths)).telegram.proxyMode).toBe("auto");
    expect((await saveConfig(paths, { telegram: { proxyMode: "manual", proxy: "http://proxy.corp:8080" } })).telegram).toMatchObject({ proxyMode: "manual", proxy: "http://proxy.corp:8080" });
    expect((await saveConfig(paths, { telegram: { proxy: "javascript:alert(1)" } })).telegram.proxy).toBeUndefined();
  });
});
