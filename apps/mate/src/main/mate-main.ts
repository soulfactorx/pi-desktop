import { app, dialog, ipcMain, Notification, session, shell, type BrowserWindow } from "electron";
import { addTrayAlert, showAppNotification } from "../../../desktop/src/main/app-notification";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readInbox } from "@pi-desktop/mate-kit";
import {
  isRunner,
  loadConfig,
  loadInboxState,
  loadRemoteState,
  loadState,
  readPid,
  mateHome,
  matePaths,
  saveConfig,
  TELEGRAM_TOKEN_ENV,
  type ConfigPatch,
  type InboxStatus,
  type MateConfig,
  readLock,
  writeLock,
  parseResolvedProxy,
} from "@pi-desktop/mate-runner";
import {
  IpcChannels,
  type CurrentHost,
  type HostView,
  type DutyDraft,
  type McpCheckResult,
  type Overview,
  type PiReadiness,
  type PiSetupView,
  type RunnerView,
  type SkillInput,
} from "../shared/api";
import { RunnerConnection, type RunnerConnectionState } from "./runner-connection";
import {
  listWslDistros,
  LOCAL_HOST_ID,
  readHostChoice,
  SSH_PREFIX,
  SshHostStore,
  WSL_PREFIX,
  writeHostChoice,
} from "@pi-desktop/host-deploy";
import { prepareMateSsh, prepareMateWsl, type RemoteMate } from "./hosts";
import { placeRunnerFiles } from "./stable-runtime";
import type { AutostartState } from "./autostart";
import { resolveNodeRuntime, runnerCommand } from "./runner-process";
import type { TelegramStore } from "./telegram-setup";
import { createPairingCode, removeTelegram, saveTelegramToken, sendTelegramTest, telegramEnv, telegramView, unpairTelegram } from "./telegram-setup";
import { newNotes, type NoteState } from "./notifier";
import { appTunableStore, initAppTunables } from "./app-tunables";

/**
 * Mate의 main 쪽 본체 (설계 DESIGN-ONE-APP.md §5): 실행기 연결·IPC 처리기·PC 알림·휴대폰 연결 토큰.
 * 창을 직접 갖지 않고 컨텍스트로 받아, 단독 Mate 앱(index.ts)과 Pi Desktop의 Mate 작업 공간이 같은 코드를 쓴다.
 * IPC 채널은 모두 "mate:"로 시작해 한 프로세스에서 Pi Desktop·Agent 채널과 부딪히지 않는다.
 */
/** SSH 호스트 목록에서 읽는 것 (host-deploy의 SshHostStore, Pi Desktop의 SshHostStore가 같은 모양). 고치기는 Pi 작업 공간이 한다 */
export type SshHostList = Pick<SshHostStore, "list" | "get">;

export interface MateMainContext {
  /** 대화상자의 부모 창 */
  window(): BrowserWindow | undefined;
  /** Mate 화면에 알린다 (단독 앱은 창, 합친 앱은 Mate 작업 공간 프레임) */
  send(channel: string, ...args: unknown[]): void;
  /** Mate 화면을 사용자가 지금 보고 있는가 (보고 있으면 PC 알림을 띄우지 않는다) */
  isViewing(): boolean;
  /** 사용자에게 알릴 것이 생겼다 (합친 앱은 작업 공간 막대에 표시한다). 단독 앱은 생략 */
  onNotify?(): void;
  /** 창을 앞으로 가져오고 Mate 화면을 보인다 (알림을 누를 때). then은 화면이 준비된 뒤에 부른다 */
  reveal(then?: () => void): void;
  /** Mate 화면을 다시 불러온다 (호스트를 바꿀 때) */
  reload(): void;
  /** 이 앱의 상태 파일 폴더 (지금 호스트·SSH 호스트·앱 수치) */
  userData: string;
  /** SSH 호스트 목록. Pi 작업 공간 것을 함께 쓴다 (DESIGN-ONE-APP.md §6). 생략하면 userData의 ssh-hosts.json */
  sshHosts?: SshHostList;
  /**
   * Pi 관리(설치·로그인·모델)를 연다. Pi 관리는 Pi 작업 공간에만 있다 (Mate는 Pi를 관리하지 않는다).
   * 합친 앱은 Pi 작업 공간의 Pi 관리를, 휴대폰 웹은 Pi Web을 연다
   */
  openPiManager?(): unknown;
  /** SSH 호스트 관리를 연다. 목록은 Pi 작업 공간 것을 함께 쓰고, 더하기·고치기도 거기서 한다 */
  openSshHosts?(): unknown;
  /** 로그인할 때 실행기 시작 (단독 앱만 지원, 합친 앱은 0.7.0에서) */
  autostart: {
    get(): AutostartState;
    set(enabled: boolean): AutostartState | Promise<AutostartState>;
  };
}

export interface MateMain {
  /** 지금 호스트의 실행기에 붙는다 (IPC 처리기는 처음 한 번만 단다) */
  start(): void;
  /** 연결기를 끝낸다. 실행기는 앱을 닫아도 남는다 */
  dispose(): void;
  /** 이 PC의 실행기를 멈춘다 (업데이트 설치 직전: 실행기가 앱 실행 파일을 Node로 쓰면 그 파일을 놓게 한다) */
  stopLocalRunner(): Promise<void>;
  /** 로그인할 때 실행: 창 없이 실행기만 확인한다 */
  ensureRunner(): Promise<void>;
  /** 이 PC 실행기의 상태 (트레이 아이콘). 지금 고른 호스트와 상관없이 이 PC의 Mate 홈을 읽는다 */
  localStatus(): Promise<MateLocalStatus>;
  /** 비상 정지 (트레이). 이 PC의 Mate를 잠그고 도는 실행을 끝낸다. 실행기에 붙어 있지 않으면 잠금 파일을 쓴다 (실행기가 곧 멈춘다) */
  emergencyStop(by: "tray" | "app"): Promise<void>;
}

export interface MateLocalStatus {
  alive: boolean;
  heartbeatAt?: number;
  /** 지금 실행 중인 임무 id */
  current?: string;
  todayRuns: number;
  /** 아직 확인하지 않은 제안 수 */
  newInbox: number;
  /** 비상 정지로 잠겨 있다 */
  locked?: boolean;
}

export function createMateMain(ctx: MateMainContext): MateMain {
  const paths = matePaths(mateHome());

  /** 번들된 실행기. 설치본은 앱 리소스(M3), 개발 중에는 워크스페이스의 빌드 결과 */
  function runnerScript(): string {
    if (process.env.PI_DESKTOP_MATE_RUNNER) return process.env.PI_DESKTOP_MATE_RUNNER;
    if (app.isPackaged) return join(process.resourcesPath, "mate-runner", "mate-runner.mjs");
    return resolve(app.getAppPath(), "../../packages/mate-runner/dist/mate-runner.mjs");
  }

  /** mate-kit 폴더. 실행기가 띄우는 Pi가 이 경로의 확장을 -e로 불러온다 */
  function kitDir(): string {
    if (process.env.PI_DESKTOP_MATE_KIT) return process.env.PI_DESKTOP_MATE_KIT;
    if (app.isPackaged) return join(process.resourcesPath, "mate-kit");
    return resolve(app.getAppPath(), "../../packages/mate-kit");
  }

  function runnerEnv(): Record<string, string> {
    return { MATE_HOME: paths.home, PI_DESKTOP_MATE_KIT: kitDir() };
  }

  /**
   * 로컬 실행기를 띄울 때 쓰는 실행기 번들과 mate-kit. AppImage는 앱이 끝나면 리소스(`/tmp/.mount_…`)가 사라지는데
   * 실행기는 남아 임무를 돌리므로, Mate 홈에 복사한 것을 쓴다 (stable-runtime.ts).
   */
  let placedFiles: Promise<{ runnerScript: string; kitDir: string }> | undefined;
  function localRunnerFiles(): Promise<{ runnerScript: string; kitDir: string }> {
    if (!app.isPackaged || !process.env.APPIMAGE) return Promise.resolve({ runnerScript: runnerScript(), kitDir: kitDir() });
    placedFiles ??= placeRunnerFiles(paths.home, { runnerScript: runnerScript(), kitDir: kitDir(), version: app.getVersion() }).catch((error: unknown) => {
      placedFiles = undefined;
      throw error;
    });
    return placedFiles;
  }

  const sendToWindow = (channel: string, ...args: unknown[]): void => ctx.send(channel, ...args);
  let runnerError: string | undefined;

  /**
   * 실행기 연결 (설계 DESIGN-MATE-REMOTE.md §2). 화면이 쓰는 데이터는 모두 실행기의 mate.call로 오간다.
   * 연결은 `mate-runner connect`가 실행기를 띄우고(없으면) 소켓에 이어 준다.
   */
  let connection: RunnerConnection | undefined;
  const call = <T = unknown>(name: string, ...args: unknown[]): Promise<T> => {
    if (!connection) return Promise.reject(new Error("실행기에 아직 연결하지 않았습니다"));
    return connection.call<T>(name, ...args);
  };
  /** 오래 걸리는 실행기 함수 (패키지 설치). 15분까지 기다린다 */
  const callLong = <T = unknown>(name: string, ...args: unknown[]): Promise<T> => {
    if (!connection) return Promise.reject(new Error("실행기에 아직 연결하지 않았습니다"));
    return connection.callLong<T>(15 * 60_000, name, ...args);
  };

  /** 실행기에 붙기 전에도 쓰는 로컬 저장소 (연결 명령에 넘길 휴대폰 토큰을 읽는다) */
  const localStore: TelegramStore = {
    config: () => loadConfig(paths),
    saveConfig: (patch: ConfigPatch) => saveConfig(paths, patch),
    remoteState: () => loadRemoteState(paths),
  };

  /**
   * 설정 바꾸기를 실행기에 보낸다. JSON(RPC)은 값이 undefined인 키를 빼 버리므로, 지우려는 값(토큰·연결 코드·조용한 시간)은
   * null로 바꿔 보낸다. 실행기의 설정 정리(loadConfig)가 null을 지운다.
   */
  const saveConfigOnRunner = (patch: ConfigPatch) =>
    call<MateConfig>("saveConfig", JSON.parse(JSON.stringify(patch, (_key, value: unknown) => (value === undefined ? null : value))));

  /** 실행기 RPC로 설정과 휴대폰 연결 상태를 읽고 쓰는 저장소 */
  const runnerStore: TelegramStore = {
    config: () => call("config"),
    saveConfig: saveConfigOnRunner,
    remoteState: () => call("remoteState"),
  };

  /**
   * 지금 호스트 (설계 DESIGN-MATE-REMOTE.md §3.1). 한 번에 한 호스트(로컬·WSL·SSH)의 실행기에 붙는다.
   * 원격이면 연결할 때 실행기 번들과 mate-kit·pi-isolation을 그 호스트에 올린다 (hosts.ts, host-deploy).
   */
  const hostChoiceFile = () => join(ctx.userData, "mate-host.json");
  let currentHostId = LOCAL_HOST_ID;
  /** 원격이면 그 호스트의 Mate 홈과 사용자 홈 (연결을 준비할 때 정해진다) */
  let remoteMate: RemoteMate | undefined;
  let sshHostStore: SshHostList | undefined;
  const sshHosts = () => (sshHostStore ??= ctx.sshHosts ?? new SshHostStore(join(ctx.userData, "ssh-hosts.json")));
  const isRemote = () => currentHostId !== LOCAL_HOST_ID;

  /** 이 PC에서만 되는 일. 원격이면 이유를 알린다 */
  function localOnly(what: string): void {
    if (isRemote()) throw new Error(`${what}은(는) 원격 호스트에서는 할 수 없습니다 (이 PC의 Mate에서만 됩니다)`);
  }

  /**
   * 휴대폰 연결 토큰을 실행기에 넘긴다 (설계 DESIGN-MATE-REMOTE.md §5). 실행기는 메모리에만 둔다.
   * 원격 실행기는 명령 줄·환경 변수로 받지 않으므로(그 호스트의 ps·셸 기록) 붙을 때마다 넘긴다.
   * 로컬도 같은 길로 넘겨, 토큰을 바꿔도 실행기를(도는 임무를) 다시 띄우지 않는다.
   * 토큰이 있는데 이 PC에서 풀 수 없으면(다른 PC가 저장한 토큰) 그 PC가 넘긴 연결을 끄지 않게 아무것도 하지 않는다.
   */
  async function pushTelegramToken(): Promise<void> {
    // PC의 프록시 설정도 함께 알린다 (텔레그램 프록시 auto, 회사망)
    await pushSystemProxy().catch(() => undefined);
    const token = (await telegramEnv(runnerStore))[TELEGRAM_TOKEN_ENV];
    if (token) await call("setTelegramToken", token);
    else if (!(await runnerStore.config()).telegram.tokenEnc) await call("setTelegramToken", null);
  }

  /**
   * PC의 프록시 설정(Windows 인터넷 옵션·macOS 네트워크 설정·PAC)을 Electron으로 알아내 실행기에 알린다.
   * 실행기는 Node라 OS 프록시 설정을 스스로 읽지 못한다. 원격 호스트는 그 호스트의 망이라 알리지 않는다
   */
  async function pushSystemProxy(): Promise<void> {
    if (isRemote()) return;
    const resolved = await session.defaultSession.resolveProxy("https://api.telegram.org");
    await call("setSystemProxy", parseResolvedProxy(resolved) ?? null);
  }

  async function launchFor(hostId: string) {
    if (hostId === LOCAL_HOST_ID) {
      const [runtime, files] = await Promise.all([resolveNodeRuntime(), localRunnerFiles()]);
      remoteMate = undefined;
      // 휴대폰 연결 토큰은 실행기를 띄울 때만 풀어서 넘긴다 (connect가 실행기를 띄우는 경우)
      return {
        command: runtime.command,
        args: [files.runnerScript, "connect"],
        env: { ...process.env, ...runtime.env, ...runnerEnv(), PI_DESKTOP_MATE_KIT: files.kitDir, ...(await telegramEnv(localStore)) },
      };
    }
    const options = { runnerScript: runnerScript(), version: app.getVersion(), kitDir: kitDir() };
    let prepared;
    if (hostId.startsWith(WSL_PREFIX)) prepared = await prepareMateWsl(hostId.slice(WSL_PREFIX.length), options);
    else if (hostId.startsWith(SSH_PREFIX)) {
      const host = sshHosts().get(hostId.slice(SSH_PREFIX.length));
      if (!host) throw new Error(`등록되지 않은 SSH 호스트입니다: ${hostId.slice(SSH_PREFIX.length)}`);
      prepared = await prepareMateSsh(host, options);
    } else throw new Error(`알 수 없는 호스트입니다: ${hostId}`);
    remoteMate = prepared.remote;
    return { command: prepared.spec.command, args: prepared.spec.args, env: { ...process.env, ...prepared.spec.env } };
  }

  /**
   * 호스트를 바꾼다. 앞 호스트의 실행기는 그대로 두면 임무가 두 곳에서 같이 돌 수 있어, stopPrevious면 멈춘다 (DESIGN-MATE-REMOTE.md §3.1).
   * 화면은 새로 읽는다.
   */
  async function switchHost(hostId: string, stopPrevious: boolean): Promise<void> {
    if (hostId === currentHostId) return;
    if (hostId.startsWith(SSH_PREFIX) && !sshHosts().get(hostId.slice(SSH_PREFIX.length))) throw new Error("등록되지 않은 SSH 호스트입니다");
    if (stopPrevious) await stopRunner().catch(() => undefined);
    writeHostChoice(hostChoiceFile(), hostId);
    currentHostId = hostId;
    connection?.dispose();
    lastOverview = undefined;
    // 다른 호스트의 것은 새로 기준을 잡는다
    notes = undefined;
    readinessCache = undefined;
    startConnection();
    ctx.reload();
  }

  /**
   * PC 알림 (notifier.ts). 실행기가 바뀌었다고 알리면 잠깐 모았다가 overview를 견줘 새것만 알린다.
   * 창을 보고 있으면 화면에 이미 보이므로 띄우지 않는다. 알림을 누르면 창을 앞으로 가져온다.
   */
  let notes: NoteState | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleNotes(): void {
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => void showNotes(), 500);
  }

  async function showNotes(): Promise<void> {
    let current: Overview;
    try {
      current = await call<Overview>("overview");
    } catch {
      return;
    }
    const { notes: fresh, state } = newNotes(notes, current);
    notes = state;
    if (fresh.length === 0 || ctx.isViewing()) return;
    ctx.onNotify?.();
    const popup = current.config.desktopNotify && Notification.isSupported();
    for (const note of fresh) {
      const tab = note.target ?? "inbox";
      // 트레이 아이콘·작업 표시줄의 새 알림은 PC 팝업을 꺼 두었거나(휴대폰으로 받음) 휴대폰으로 간 것이어도 남긴다
      const alert = addTrayAlert(note.title, note.body, { workspace: "mate", tab }) ?? null;
      if (!popup || note.phone) continue;
      // 창(합친 앱이면 Mate 작업 공간)을 앞으로 가져온 뒤, 화면이 준비되면 그 알림의 탭을 연다.
      // Windows 알림 센터에서 누르면 route로 앱이 열려 같은 곳으로 간다 (app-notification.ts)
      showAppNotification({
        title: note.title,
        body: note.body,
        route: { workspace: "mate", tab },
        alert,
        onClick: () => ctx.reveal(() => ctx.send(IpcChannels.openTab, tab)),
      });
    }
  }

  function startConnection(): void {
    const hostId = currentHostId;
    connection = new RunnerConnection({
      launch: () => launchFor(hostId),
      onChanged: () => {
        sendToWindow(IpcChannels.changed);
        scheduleNotes();
      },
      onState: (state: RunnerConnectionState) => {
        runnerError = state.status === "disconnected" ? `실행기에 연결하지 못했습니다: ${state.reason}` : undefined;
        if (state.status === "connected") {
          void pushTelegramToken().catch(() => undefined);
          scheduleNotes();
        }
        sendToWindow(IpcChannels.changed);
      },
    });
    connection.start();
  }

  /** 지금 호스트의 실행기를 멈춘다. 로컬은 pid로(실행기가 멈춰 있어도 되게), 원격은 실행기에 멈추라고 한다 */
  async function stopRunner(): Promise<void> {
    if (isRemote()) await call("stopRunner");
    else await runnerCommand(runnerScript(), "stop", runnerEnv());
  }

  /** 실행기를 멈췄다가 다시 띄운다. 연결은 끊긴 뒤 다시 붙으며 새로 띄운다 */
  async function restartRunner(): Promise<void> {
    await stopRunner().catch(() => undefined);
  }

  /** 로그인할 때 실행: 창 없이 실행기만 확인한다 */
  async function ensureRunner(): Promise<void> {
    try {
      const files = await localRunnerFiles();
      const result = await runnerCommand(files.runnerScript, "start", {
        ...runnerEnv(),
        PI_DESKTOP_MATE_KIT: files.kitDir,
        ...(await telegramEnv(localStore)),
      });
      runnerError = result.status === "failed" ? "실행기를 띄우지 못했습니다. 로그를 확인하세요." : undefined;
    } catch (error) {
      runnerError = `실행기를 띄우지 못했습니다: ${(error as Error).message}`;
    }
  }

  /** Pi 준비 상태 (그 호스트의 Pi). pi --list-models가 몇 초 걸려 5분 동안 기억해 둔다 */
  let readinessCache: Promise<PiSetupView> | undefined;
  let readinessAt = 0;

  function readiness(refresh = false): Promise<PiSetupView> {
    if (refresh || !readinessCache || Date.now() - readinessAt > 5 * 60_000) {
      readinessAt = Date.now();
      readinessCache = call<PiReadiness>("piReadiness").then(
        (status) => ({ ...status, checkedAt: Date.now() }),
        (error: Error) => ({
          stage: "no-pi" as const,
          piError: `Pi 상태를 확인하지 못했습니다: ${error.message}`,
          node: { path: "", ok: false },
          authProviders: [],
          models: [],
          checkedAt: Date.now(),
        }),
      );
    }
    return readinessCache;
  }

  /** 마지막으로 받은 overview. 실행기와 끊겼을 때 화면이 비지 않게 이것에 "꺼짐"을 붙여 보인다 */
  let lastOverview: Overview | undefined;

  async function overview(): Promise<Overview> {
    try {
      lastOverview = await call<Overview>("overview");
      return lastOverview;
    } catch (error) {
      if (!lastOverview) throw error;
      const runner: RunnerView = { ...lastOverview.runner, alive: false, error: runnerError ?? (error as Error).message };
      delete runner.pid;
      delete runner.current;
      return { ...lastOverview, runner };
    }
  }

  function registerIpc(): void {
    // 화면이 쓰는 데이터는 실행기의 app-api로 넘긴다 (DESIGN-MATE-REMOTE.md §2.2)
    const forward = (channel: string, name: string) => ipcMain.handle(channel, (_e, ...args: unknown[]) => call(name, ...args));
    ipcMain.handle(IpcChannels.overview, () => overview());
    ipcMain.handle(IpcChannels.saveDuty, (_e, draft: DutyDraft) => call("saveDuty", draft));
    forward(IpcChannels.deleteDuty, "deleteDuty");
    forward(IpcChannels.deleteRun, "deleteRun");
    forward(IpcChannels.clearChat, "clearChat");
    forward(IpcChannels.systemDigest, "systemDigest");
    forward(IpcChannels.systemClear, "systemClear");
    forward(IpcChannels.observeRetry, "observeRetry");
    // 비상 정지·잠금 해제 (docs/MATE-REMOTE-CONTROL.md)
    ipcMain.handle(IpcChannels.emergencyStop, () => call("emergencyStop", "app"));
    forward(IpcChannels.emergencyUnlock, "emergencyUnlock");
    forward(IpcChannels.pcLog, "pcLog");
    // 휴대폰 연결을 지금 다시 시도한다 (PC 프록시 설정을 다시 읽은 뒤)
    ipcMain.handle(IpcChannels.telegramRetry, async () => {
      await pushSystemProxy().catch(() => undefined);
      await call("telegramRetry");
      return telegramView(runnerStore);
    });
    forward(IpcChannels.restoreTrash, "restoreTrash");
    forward(IpcChannels.emptyTrash, "emptyTrash");
    forward(IpcChannels.applyInstall, "applyInstall");
    forward(IpcChannels.describeInstall, "describeInstall");
    forward(IpcChannels.skillsList, "skillsList");
    ipcMain.handle(IpcChannels.skillSave, (_e, previous: string | undefined, input: SkillInput) => call("skillSave", previous, input));
    forward(IpcChannels.skillDelete, "skillDelete");
    ipcMain.handle(IpcChannels.skillOpenFolder, async () => {
      localOnly("스킬 폴더 열기");
      await mkdir(paths.skills, { recursive: true });
      const error = await shell.openPath(paths.skills);
      if (error) throw new Error(error);
    });
    forward(IpcChannels.listMcp, "mcpList");
    forward(IpcChannels.tunablesList, "tunablesList");
    forward(IpcChannels.tunableSet, "tunableSet");
    ipcMain.handle(IpcChannels.appTunablesList, () => appTunableStore().items());
    ipcMain.handle(IpcChannels.appTunableSet, (_e, id: string, value: number | string | null) => appTunableStore().set(String(id), value));
    forward(IpcChannels.usageSummary, "usageSummary");
    forward(IpcChannels.addMcpPreset, "mcpAddPreset");
    forward(IpcChannels.setMcpEnabled, "mcpSetEnabled");
    forward(IpcChannels.removeMcp, "mcpRemove");
    // mcp.json은 앱 안에서 고친다 (웹·원격 호스트에서는 파일을 프로그램으로 열 수 없다)
    forward(IpcChannels.mcpReadText, "mcpReadText");
    forward(IpcChannels.mcpWriteText, "mcpWriteText");
    ipcMain.handle(IpcChannels.checkMcp, () => call<McpCheckResult>("mcpCheck"));
    // Pi 패키지(확장)와 다른 앱에서 가져오기 (DESIGN-APPS.md §3.5). 설치는 실행기가 그 호스트의 Pi로 한다 (오래 걸릴 수 있다)
    forward(IpcChannels.packagesList, "packagesList");
    ipcMain.handle(IpcChannels.packageInstall, (_e, source: string) => callLong("packageInstall", source));
    ipcMain.handle(IpcChannels.packageRemove, (_e, source: string) => callLong("packageRemove", source));
    forward(IpcChannels.importList, "importList");
    forward(IpcChannels.importSkill, "importSkill");
    forward(IpcChannels.runNow, "runNow");
    ipcMain.handle(IpcChannels.setInbox, (_e, ids: string[], status: InboxStatus | undefined) => call("setInbox", ids, status));
    ipcMain.handle(IpcChannels.saveConfig, (_e, patch: ConfigPatch) => saveConfigOnRunner(patch));
    ipcMain.handle(IpcChannels.pickDirectory, async () => {
      const parent = ctx.window();
      const result = parent
        ? await dialog.showOpenDialog(parent, { properties: ["openDirectory"] })
        : await dialog.showOpenDialog({ properties: ["openDirectory"] });
      return result.canceled ? undefined : result.filePaths[0];
    });
    ipcMain.handle(IpcChannels.restartRunner, async () => {
      await restartRunner();
      return (await overview()).runner;
    });
    ipcMain.handle(IpcChannels.revealHome, () => {
      localOnly("데이터 폴더 열기");
      return shell.openPath(paths.home);
    });
    // 호스트 (DESIGN-MATE-REMOTE.md §3.1): 고르기, 그 호스트의 폴더 훑기. SSH 호스트 목록은 Pi 작업 공간 것을 함께 쓴다
    ipcMain.handle(
      IpcChannels.listHosts,
      async (): Promise<HostView[]> => [
        {
          id: LOCAL_HOST_ID,
          kind: "local",
          label: process.platform === "win32" ? "로컬 (Windows)" : process.platform === "darwin" ? "로컬 (macOS)" : "로컬 (Linux)",
        },
        ...(await listWslDistros()).map((d): HostView => ({ id: `${WSL_PREFIX}${d}`, kind: "wsl", label: `WSL: ${d}` })),
        ...sshHosts()
          .list()
          .map((h): HostView => ({ id: `${SSH_PREFIX}${h.name}`, kind: "ssh", label: `SSH: ${h.name}` })),
      ],
    );
    ipcMain.handle(
      IpcChannels.currentHost,
      (): CurrentHost => ({ id: currentHostId, remote: isRemote(), ...(remoteMate ? { home: remoteMate.home, userHome: remoteMate.userHome } : {}) }),
    );
    ipcMain.handle(IpcChannels.setHost, (_e, hostId: string, stopPrevious: boolean) => switchHost(String(hostId), stopPrevious !== false));
    ipcMain.handle(IpcChannels.openSshHosts, async () => {
      if (!ctx.openSshHosts) throw new Error("SSH 호스트는 Pi 작업 공간의 호스트 목록에서 \"SSH 호스트 관리…\"로 더합니다");
      await ctx.openSshHosts();
    });
    forward(IpcChannels.listDir, "listDir");
    forward(IpcChannels.makeDir, "makeDir");
    ipcMain.handle(IpcChannels.getAutostart, () => ctx.autostart.get());
    ipcMain.handle(IpcChannels.telegramView, () => telegramView(runnerStore));
    ipcMain.handle(IpcChannels.telegramSetToken, async (_e, token: string) => {
      await saveTelegramToken(runnerStore, String(token));
      await pushTelegramToken();
      return telegramView(runnerStore);
    });
    ipcMain.handle(IpcChannels.telegramRemove, async () => {
      await removeTelegram(runnerStore);
      await pushTelegramToken();
      return telegramView(runnerStore);
    });
    ipcMain.handle(IpcChannels.telegramPair, async () => {
      await createPairingCode(runnerStore);
      return telegramView(runnerStore);
    });
    ipcMain.handle(IpcChannels.telegramUnpair, async () => {
      await unpairTelegram(runnerStore);
      return telegramView(runnerStore);
    });
    ipcMain.handle(IpcChannels.telegramTest, () => sendTelegramTest(runnerStore));
    // 다음 입력 예측: 실행기가 Pi를 한 번 돌린다 (실행기 쪽 제한 daemon.nextPromptTimeoutSec보다 넉넉히 2분)
    ipcMain.handle(IpcChannels.nextPrompt, (_e, params: unknown) =>
      connection ? connection.callLong(120_000, "nextPrompt", params) : Promise.reject(new Error("실행기에 아직 연결하지 않았습니다")),
    );
    ipcMain.handle(IpcChannels.chatSend, (_e, text: string, answerTo?: string, images?: unknown) =>
      call("chatSend", String(text ?? ""), typeof answerTo === "string" ? answerTo : null, Array.isArray(images) && images.length > 0 ? images : null),
    );
    ipcMain.handle(IpcChannels.piReadiness, (_e, refresh: boolean) => readiness(refresh === true));
    ipcMain.handle(IpcChannels.openPiManager, async () => {
      if (!ctx.openPiManager) throw new Error("Pi 관리는 Pi 작업 공간에서 엽니다");
      await ctx.openPiManager();
    });
    ipcMain.handle(IpcChannels.setAutostart, (_e, enabled: boolean) => {
      // 로그인할 때 시작은 이 PC의 실행기만 띄운다 (원격 실행기는 그 호스트에서 돈다, DESIGN-MATE-REMOTE.md §4)
      localOnly("로그인할 때 실행기 시작");
      return ctx.autostart.set(enabled === true);
    });
    ipcMain.handle(IpcChannels.delegate, (_e, itemId: string, folder?: string) => call("delegate", String(itemId), typeof folder === "string" ? folder : null));
    ipcMain.handle(IpcChannels.applyChange, (_e, itemId: string) => call("applyChange", String(itemId)));
    ipcMain.handle(IpcChannels.discardChange, (_e, itemId: string) => call("discardChange", String(itemId)));
    ipcMain.handle(IpcChannels.readSession, (_e, runId: string) => call("readSession", String(runId)));
  }

  let ipcRegistered = false;
  return {
    start() {
      // 앱 수치(app-tunables.json)는 이 앱의 상태 폴더에 둔다 (DESIGN-APPS.md §7)
      initAppTunables(ctx.userData);
      currentHostId = readHostChoice(hostChoiceFile());
      if (!ipcRegistered) {
        registerIpc();
        ipcRegistered = true;
      }
      startConnection();
    },
    dispose() {
      if (noteTimer) clearTimeout(noteTimer);
      connection?.dispose();
      connection = undefined;
    },
    stopLocalRunner: () => runnerCommand(runnerScript(), "stop", runnerEnv()).then(() => undefined),
    ensureRunner,
    async emergencyStop(by) {
      if (connection && !isRemote()) {
        await call("emergencyStop", by);
        return;
      }
      await writeLock(paths, by, Date.now());
    },
    async localStatus() {
      const [pid, state, items, inboxState, lock] = await Promise.all([readPid(paths), loadState(paths), readInbox(paths.inbox).catch(() => []), loadInboxState(paths), readLock(paths)]);
      return {
        ...(lock ? { locked: true } : {}),
        // 번호가 살아 있는 것만 보면 재부팅 뒤 같은 번호를 받은 다른 프로그램을 실행기로 안다 (#271)
        alive: await isRunner(paths, pid),
        ...(state.heartbeatAt ? { heartbeatAt: state.heartbeatAt } : {}),
        ...(state.current ? { current: state.current.dutyId } : {}),
        // 실행기가 날짜를 넘긴 뒤 아직 돌지 않았으면 어제 수다
        todayRuns: state.today.date === new Date().toLocaleDateString("sv-SE") ? state.today.count : 0,
        newInbox: items.filter((item) => !inboxState[item.id]).length,
      };
    },
  };
}
