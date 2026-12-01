import { describe, expect, it } from "vitest";
import { supportsSystemCa, systemCaArgs } from "../src/system-ca";

describe("사내망 인증서 (system-ca)", () => {
  const self = (node: string, electron?: string) => ({ execPath: "/usr/bin/node", versions: { node, ...(electron ? { electron } : {}) } as NodeJS.ProcessVersions });

  it("--use-system-ca가 있는 Node만 (22.15·23.8 이상, 24~)", () => {
    expect(supportsSystemCa("22.14.0")).toBe(false);
    expect(supportsSystemCa("22.15.0")).toBe(true);
    expect(supportsSystemCa("23.7.0")).toBe(false);
    expect(supportsSystemCa("23.8.0")).toBe(true);
    expect(supportsSystemCa("24.19.0")).toBe(true);
    expect(supportsSystemCa("20.18.0")).toBe(false);
  });

  it("데몬의 node로 띄우면 그 버전을 보고, Electron이면 주지 않는다. 다른 node(관리형 pi-node)면 준다", () => {
    expect(systemCaArgs(undefined, {}, self("24.19.0"))).toEqual(["--use-system-ca"]);
    expect(systemCaArgs("/usr/bin/node", {}, self("20.18.0"))).toEqual([]);
    expect(systemCaArgs(undefined, {}, self("22.20.0", "39.0.0"))).toEqual([]);
    expect(systemCaArgs("/home/me/.pi/pi-node/bin/node", {}, self("20.18.0"))).toEqual(["--use-system-ca"]);
  });

  it("사용자가 CA 옵션을 정했거나 끄라고 했으면 주지 않는다", () => {
    expect(systemCaArgs(undefined, { NODE_OPTIONS: "--use-openssl-ca" }, self("24.0.0"))).toEqual([]);
    expect(systemCaArgs(undefined, { PI_DESKTOP_NO_SYSTEM_CA: "1" }, self("24.0.0"))).toEqual([]);
  });
});
