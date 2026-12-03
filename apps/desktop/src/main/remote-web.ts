import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_REMOTE_WEB,
  normalizeRemoteWebConfig,
  remoteWebAddresses,
  type RemoteWebConfig,
  type RemoteWebState,
} from "../shared/remote-web";

/**
 * 원격 웹 접속 (설계 DESIGN.md §5.12). 휴대폰 웹 묶음(pi-web)의 서버를 이 앱의 실행 파일로 띄운다
 * (Electron을 Node로: ELECTRON_RUN_AS_NODE). 서버는 이 앱과 같은 데몬·Mate 실행기에 붙으므로 PC에서 보던 세션을
 * 브라우저에서 그대로 이어 쓴다.
 *
 * - 서버 파일은 설치본의 resources/pi-web (빌드할 때 scripts/build-web.mjs가 만든 out/pi-web)
 * - Host Agent·Agent·Mate 번들 파일은 앱의 resources 것을 쓰게 한다 (PI_WEB_APP_RESOURCES). 웹 묶음의 사본을 쓰면
 *   같은 PC에서 데몬·실행기의 빌드가 달라 서로 바꿔 띄울 수 있다
 * - 데이터(토큰·알림 키·접속 주소)는 userData/remote-web. SSH 호스트 목록은 앱 것을 함께 읽는다
 * - 앱을 끝내면 서버도 끈다. 창을 닫아 트레이에 있을 때는 계속 돈다
 */

export interface RemoteWebOptions {
  userData: string;
  /** 웹 묶음 폴더 (server.mjs가 있는 곳) */
  bundleDir: string;
  /** 설치본의 resources (개발 중에는 undefined: 웹 묶음 안의 사본을 쓴다) */
  appResources?: string;
  agentScript: string;
  /** 서버를 띄울 실행 파일 (Electron) */
  execPath: string;
  changed: (state: RemoteWebState) => void;
}

const LOG_LINES = 40;

export class RemoteWebService {
  private config: RemoteWebConfig;
  private child: ChildProcess | undefined;
  private status: RemoteWebState["status"] = "off";
  private error: string | undefined;
  private since: number | undefined;
  private log: string[] = [];
  private addresses: RemoteWebState["addresses"] = [];
  /** 사람이 끄는 중 (끝난 것을 오류로 보지 않는다) */
  private stopping = false;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: RemoteWebOptions) {
    this.config = this.readConfig();
  }

  private get configFile(): string {
    return join(this.options.userData, "remote-web.json");
  }

  private get dataDir(): string {
    return join(this.options.userData, "remote-web", "data");
  }

  private get serverScript(): string {
    return join(this.options.bundleDir, "server.mjs");
  }

  get available(): boolean {
    return existsSync(this.serverScript);
  }

  state(): RemoteWebState {
    return {
      available: this.available,
      ...(this.available ? {} : { reason: "이 빌드에는 웹 서버 묶음이 없습니다 (개발 중이면 npm run build:web)" }),
      config: { ...this.config },
      status: this.status,
      ...(this.error ? { error: this.error } : {}),
      addresses: this.addresses,
      ...(this.since ? { since: this.since } : {}),
      log: [...this.log],
    };
  }

  /** 앱이 뜰 때: 켜 두었으면 띄운다 */
  start(): void {
    if (this.config.enabled && this.available) this.launch();
  }

  /** 설정을 바꾼다. 켜져 있고 범위·포트가 바뀌면 다시 띄운다 */
  update(patch: Partial<RemoteWebConfig>): RemoteWebState {
    const before = this.config;
    this.config = normalizeRemoteWebConfig({ ...before, ...patch });
    this.writeConfig();
    if (!this.config.enabled) this.stop();
    else if (!this.child) this.launch();
    else if (before.scope !== this.config.scope || before.port !== this.config.port) this.restart();
    this.emit();
    return this.state();
  }

  /** 토큰을 새로 만든다 (옛 주소·열린 브라우저는 더 이상 붙지 못한다) */
  rotateToken(): RemoteWebState {
    rmSync(join(this.dataDir, "token"), { force: true });
    if (this.child) this.restart();
    return this.state();
  }

  dispose(): void {
    this.stop();
  }

  private restart(): void {
    const child = this.child;
    if (!child) return this.launch();
    this.stopping = true;
    this.status = "starting";
    this.addresses = [];
    this.emit();
    child.once("exit", () => {
      this.stopping = false;
      if (this.config.enabled) this.launch();
    });
    child.kill();
  }

  private stop(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    if (this.child) {
      this.stopping = true;
      this.child.kill();
    }
    this.status = "off";
    this.error = undefined;
    this.addresses = [];
    this.since = undefined;
  }

  private launch(): void {
    if (this.child || !this.available) return;
    mkdirSync(this.dataDir, { recursive: true });
    const host = this.config.scope === "local" ? "127.0.0.1" : "0.0.0.0";
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      PI_DESKTOP_AGENT_SCRIPT: this.options.agentScript,
      PI_WEB_SSH_HOSTS: join(this.options.userData, "ssh-hosts.json"),
      ...(this.options.appResources ? { PI_WEB_APP_RESOURCES: this.options.appResources } : {}),
    };
    // 휴대폰 웹 묶음용 설정이 셸에 남아 있으면 이 서버가 따라가지 않게 한다
    for (const key of ["PI_WEB_PUBLIC", "PI_WEB_PORT", "PI_WEB_HOST", "PI_WEB_DATA", "PI_WEB_RESOURCES"]) delete env[key];
    this.status = "starting";
    this.error = undefined;
    this.log = [];
    this.emit();
    const child = spawn(
      this.options.execPath,
      [this.serverScript, "--workspaces", "--port", String(this.config.port), "--host", host, "--home", this.dataDir],
      { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    this.child = child;
    const startedAt = Date.now();
    const onLine = (line: string) => {
      this.remember(line);
      if (this.status === "starting" && line.includes("브라우저로 여세요")) {
        this.status = "on";
        this.since = Date.now();
        this.addresses = this.readAddresses();
        this.emit();
      }
    };
    lines(child.stdout, onLine);
    lines(child.stderr, (line) => this.remember(line));
    child.once("error", (error) => {
      this.remember(error.message);
      this.fail(error.message);
    });
    child.once("exit", (code, signal) => {
      if (this.child === child) this.child = undefined;
      if (this.stopping) {
        this.stopping = false;
        this.emit();
        return;
      }
      const message = this.log.findLast((l) => l.trim()) ?? `서버가 끝났습니다 (${signal ?? code})`;
      this.fail(message);
      // 한참 돌다가 끝났으면 한 번 다시 띄운다 (뜨자마자 끝나면 포트가 겹친 것 등이라 다시 해도 같다)
      if (this.config.enabled && Date.now() - startedAt > 30_000) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = undefined;
          if (this.config.enabled && !this.child) this.launch();
        }, 5_000);
      }
    });
  }

  private fail(message: string): void {
    this.status = "error";
    this.error = message;
    this.addresses = [];
    this.since = undefined;
    this.emit();
  }

  private remember(line: string): void {
    // 서버 로그에 토큰이 든 주소가 찍힌다. 화면에 남길 때는 가린다
    this.log.push(line.replace(/#token=[\w-]+/g, "#token=…"));
    if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
  }

  /** 서버가 데이터 폴더에 쓴 접속 주소 (url: 이 PC 안, urls: 다른 기기에서) */
  private readAddresses(): RemoteWebState["addresses"] {
    const read = (name: string) => {
      try {
        return readFileSync(join(this.dataDir, name), "utf8").split(/\r?\n/).filter(Boolean);
      } catch {
        return [];
      }
    };
    return remoteWebAddresses([...read("urls"), ...read("url")]);
  }

  private readConfig(): RemoteWebConfig {
    try {
      return normalizeRemoteWebConfig(JSON.parse(readFileSync(this.configFile, "utf8")));
    } catch {
      return { ...DEFAULT_REMOTE_WEB };
    }
  }

  private writeConfig(): void {
    mkdirSync(this.options.userData, { recursive: true });
    writeFileSync(this.configFile, `${JSON.stringify(this.config, null, 2)}\n`);
  }

  private emit(): void {
    this.options.changed(this.state());
  }
}

function lines(stream: NodeJS.ReadableStream | null, onLine: (line: string) => void): void {
  if (!stream) return;
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    rest += chunk;
    const parts = rest.split(/\r?\n/);
    rest = parts.pop() ?? "";
    for (const part of parts) onLine(part);
  });
}
