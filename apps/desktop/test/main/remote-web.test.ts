import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RemoteWebService } from "../../src/main/remote-web";
import { addressKind, normalizeRemoteWebConfig, remoteWebAddresses, type RemoteWebState } from "../../src/shared/remote-web";

describe("원격 웹 접속 주소", () => {
  it("주소를 망 종류로 나눈다", () => {
    expect(addressKind("100.101.102.103")).toBe("tailscale");
    expect(addressKind("my-pc.tail1234.ts.net")).toBe("tailscale");
    expect(addressKind("100.63.0.1")).toBe("other");
    expect(addressKind("192.168.0.10")).toBe("lan");
    expect(addressKind("10.1.2.3")).toBe("lan");
    expect(addressKind("172.20.0.5")).toBe("lan");
    expect(addressKind("172.32.0.5")).toBe("other");
    expect(addressKind("127.0.0.1")).toBe("local");
    expect(addressKind("[::1]")).toBe("local");
    expect(addressKind("localhost")).toBe("local");
  });

  it("다른 기기에서 쓸 주소를 앞에 두고, 같은 주소는 한 번만 둔다", () => {
    const list = remoteWebAddresses([
      "http://127.0.0.1:8787/#token=abc",
      "http://192.168.0.10:8787/#token=abc",
      "http://100.100.1.2:8787/#token=abc",
      "http://192.168.0.10:8787/#token=abc",
      "잘못된 주소",
    ]);
    expect(list.map((a) => [a.kind, a.display])).toEqual([
      ["tailscale", "http://100.100.1.2:8787/"],
      ["lan", "http://192.168.0.10:8787/"],
      ["local", "http://127.0.0.1:8787/"],
    ]);
    expect(list[0]!.url).toBe("http://100.100.1.2:8787/#token=abc");
  });

  it("설정 파일이 이상하면 기본값으로 읽는다", () => {
    expect(normalizeRemoteWebConfig(undefined)).toEqual({ enabled: false, scope: "network", port: 8787 });
    expect(normalizeRemoteWebConfig({ enabled: true, scope: "local", port: 9000 })).toEqual({ enabled: true, scope: "local", port: 9000 });
    expect(normalizeRemoteWebConfig({ enabled: "yes", scope: "x", port: 80 })).toEqual({ enabled: false, scope: "network", port: 8787 });
  });
});

/** 웹 서버 흉내: 받은 인자를 적고, 데이터 폴더에 접속 주소를 쓴 뒤 시작 줄을 찍고 기다린다 */
const FAKE_SERVER = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const home = args[args.indexOf("--home") + 1];
const port = args[args.indexOf("--port") + 1];
writeFileSync(join(home, "args.json"), JSON.stringify({ args, env: { runAsNode: process.env.ELECTRON_RUN_AS_NODE, resources: process.env.PI_WEB_APP_RESOURCES, port: process.env.PI_WEB_PORT } }));
if (process.env.FAKE_FAIL) { console.error("포트 " + port + "를 이미 쓰고 있습니다."); process.exit(1); }
writeFileSync(join(home, "url"), "http://127.0.0.1:" + port + "/#token=secret\\n");
writeFileSync(join(home, "urls"), "http://192.168.0.10:" + port + "/#token=secret\\n");
console.log("브라우저로 여세요: http://127.0.0.1:" + port + "/#token=secret");
setInterval(() => {}, 1000);
`;

describe("RemoteWebService", () => {
  const dirs: string[] = [];
  const services: RemoteWebService[] = [];
  afterEach(() => {
    for (const s of services.splice(0)) s.dispose();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    delete process.env.FAKE_FAIL;
    delete process.env.PI_WEB_PORT;
  });

  function setup() {
    const root = mkdtempSync(join(tmpdir(), "remote-web-"));
    dirs.push(root);
    const bundleDir = join(root, "bundle");
    const userData = join(root, "user");
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, "server.mjs"), FAKE_SERVER);
    const states: RemoteWebState[] = [];
    const service = new RemoteWebService({
      userData,
      bundleDir,
      appResources: join(root, "resources"),
      agentScript: join(root, "host-agent.mjs"),
      execPath: process.execPath,
      changed: (s) => states.push(s),
    });
    services.push(service);
    const until = async (check: (s: RemoteWebState) => boolean) => {
      for (let i = 0; i < 100; i++) {
        if (check(service.state())) return service.state();
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`기다린 상태가 오지 않았습니다: ${JSON.stringify(service.state())}`);
    };
    return { root, userData, service, states, until };
  }

  it("묶음이 없으면 쓸 수 없다고 알린다", () => {
    const root = mkdtempSync(join(tmpdir(), "remote-web-"));
    dirs.push(root);
    const service = new RemoteWebService({ userData: root, bundleDir: join(root, "none"), agentScript: "", execPath: process.execPath, changed: () => undefined });
    expect(service.state()).toMatchObject({ available: false, status: "off" });
  });

  it("켜면 서버를 띄우고 주소를 읽으며, 설정을 기억한다", async () => {
    const { root, userData, service, until } = setup();
    process.env.PI_WEB_PORT = "1";
    expect(service.state()).toMatchObject({ available: true, status: "off", config: { enabled: false } });
    service.update({ enabled: true, port: 9123 });
    const on = await until((s) => s.status === "on");
    expect(on.addresses.map((a) => [a.kind, a.display])).toEqual([
      ["lan", "http://192.168.0.10:9123/"],
      ["local", "http://127.0.0.1:9123/"],
    ]);
    // 기록에는 토큰을 가린다
    expect(on.log.join("\n")).not.toContain("secret");
    const seen = JSON.parse(readFileSync(join(userData, "remote-web", "data", "args.json"), "utf8"));
    expect(seen.args).toEqual(["--workspaces", "--port", "9123", "--host", "0.0.0.0", "--home", join(userData, "remote-web", "data")]);
    expect(seen.env).toEqual({ runAsNode: "1", resources: join(root, "resources") });
    expect(JSON.parse(readFileSync(join(userData, "remote-web.json"), "utf8"))).toEqual({ enabled: true, scope: "network", port: 9123 });

    // 범위를 바꾸면 다시 띄운다
    service.update({ scope: "local" });
    await until((s) => s.status === "on" && s.config.scope === "local");
    await until(() => JSON.parse(readFileSync(join(userData, "remote-web", "data", "args.json"), "utf8")).args.includes("127.0.0.1"));

    service.update({ enabled: false });
    expect(service.state()).toMatchObject({ status: "off", addresses: [] });
  });

  it("서버가 뜨자마자 끝나면 까닭을 오류로 보인다", async () => {
    const { service, until } = setup();
    process.env.FAKE_FAIL = "1";
    service.update({ enabled: true });
    const failed = await until((s) => s.status === "error");
    expect(failed.error).toContain("이미 쓰고 있습니다");
  });

  it("토큰을 새로 만들면 토큰 파일을 지우고 다시 띄운다", async () => {
    const { userData, service, until } = setup();
    service.update({ enabled: true });
    await until((s) => s.status === "on");
    const tokenFile = join(userData, "remote-web", "data", "token");
    writeFileSync(tokenFile, "old");
    service.rotateToken();
    expect(() => readFileSync(tokenFile)).toThrow();
    await until((s) => s.status === "on");
  });
});
