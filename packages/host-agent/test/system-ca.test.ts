import { describe, expect, it } from "vitest";
import { exportSystemCa, supportsSystemCa, systemCaArgs } from "../src/system-ca";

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

describe("OS 인증서 내보내기 (exportSystemCa)", () => {
  const tls = (system: string[]) => {
    const set: string[][] = [];
    return {
      set,
      getCACertificates: (type?: string) => (type === "system" ? system : ["BUNDLED"]),
      setDefaultCACertificates: (certs: string[]) => void set.push(certs),
    };
  };

  it("OS 인증서를 파일로 내보내 NODE_EXTRA_CA_CERTS로 두고, 데몬 자신도 믿게 한다", () => {
    const env: NodeJS.ProcessEnv = {};
    const t = tls(["CORP1", "CORP2"]);
    let written = "";
    const file = exportSystemCa(env, t, (pem) => {
      written = pem;
      return "/home/me/.pi-desktop/system-ca.pem";
    });
    expect(file).toBe("/home/me/.pi-desktop/system-ca.pem");
    expect(env.NODE_EXTRA_CA_CERTS).toBe(file);
    expect(written).toBe("CORP1\nCORP2\n");
    expect(t.set).toEqual([["BUNDLED", "CORP1", "CORP2"]]);
  });

  it("사용자가 정했거나 끈 경우, 옛 node, OS 인증서가 없거나 쓰지 못하면 아무것도 하지 않는다", () => {
    const never = () => {
      throw new Error("쓰면 안 됨");
    };
    expect(exportSystemCa({ NODE_EXTRA_CA_CERTS: "/mine.pem" }, tls(["A"]), never)).toBeUndefined();
    expect(exportSystemCa({ PI_DESKTOP_NO_SYSTEM_CA: "1" }, tls(["A"]), never)).toBeUndefined();
    expect(exportSystemCa({}, {}, never)).toBeUndefined();
    expect(exportSystemCa({}, tls([]), never)).toBeUndefined();
    const env: NodeJS.ProcessEnv = {};
    expect(exportSystemCa(env, tls(["A"]), never)).toBeUndefined();
    expect(env.NODE_EXTRA_CA_CERTS).toBeUndefined();
  });
});
