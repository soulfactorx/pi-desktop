import { ensureLoginPath } from "./login-path";
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, type MenuItemConstructorOptions } from "electron";
import { pendingAlerts } from "./pending-alerts";
import { existsSync as fileExists, writeFileSync as writeFlag } from "node:fs";
import { createAppTray, type AppTray } from "./tray";
import { loadWindowState, trackWindowState } from "@pi-desktop/window-state";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { SessionEventNotification } from "@pi-desktop/host-protocol";
import { IpcChannels } from "../shared/api";
import { TerminalService } from "./terminal";
import { HostManager } from "./host-manager";
import { SshHostStore } from "./ssh-hosts";
import { ImportStore } from "./imports";
import { CopyStore } from "./copies";
import { ActionLog } from "./action-log";
import { ErrorRing, reportSystemInfo } from "./report-info";
import { Updater } from "./updater";
import { RemoteWebService } from "./remote-web";
import { appMenuTemplate } from "./app-menu";
import { ReplayCollector } from "./replay-collector";
import { agentVersion } from "./agent-build";
import { initAppTunables } from "./app-tunables";
import { hostEventHandlers, registerHandlers, type Router } from "./ipc-handlers";
import { revealWindow, usesSingleInstanceLock } from "./single-instance";
import { Workspaces } from "./workspaces";
import { frameNavigation } from "./navigation";
import { APP_PROTOCOL, routeFromArgv, showAppNotification } from "./app-notification";
import { migrateFromOldApps, oldApps } from "./migrate";
import { isRunnerOnlyLaunch, repairLinuxAutostart } from "../../../mate/src/main/autostart";
import { appMenuTemplate as agentMenuTemplate } from "../../../agent/src/main/app-menu";
import type { PluginWorkspaceId, WorkspaceId } from "../shared/api";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * 번들된 Host Agent 위치. 설치한 앱은 리소스의 host-agent 폴더(electron-builder.yml의 extraResources),
 * 개발 중에는 워크스페이스의 빌드 결과를 쓴다.
 */
function agentScriptPath(): string {
  if (process.env.PI_DESKTOP_AGENT_SCRIPT) return process.env.PI_DESKTOP_AGENT_SCRIPT;
  if (app.isPackaged) return join(process.resourcesPath, "host-agent", "host-agent.mjs");
  return resolve(app.getAppPath(), "../../packages/host-agent/dist/host-agent.mjs");
}

// 개발·E2E 검증용: 지정한 포트로 Chrome DevTools Protocol을 연다. 일반 실행에서는 열지 않는다.
// 설치본은 환경 변수로 열지 않는다(보안 검토). CDP는 앱을 마음대로 조작할 수 있어서, 환경 변수 하나로
// 몰래 열리지 않게 한다. 설치본을 검증할 때는 실행 인자 --remote-debugging-port=<포트>를 직접 준다.
if (process.env.PI_DESKTOP_REMOTE_DEBUG_PORT && !app.isPackaged) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.PI_DESKTOP_REMOTE_DEBUG_PORT);
}

// 설치본은 한 번만 뜬다 (single-instance.ts). 잠금을 못 잡은 두 번째 실행은 창·연결기를 만들지 않고 끝나고,
// 처음 실행이 second-instance를 받아 기존 창을 앞으로 가져온다.
// 로그인할 때 띄운 실행(--mate-runner-only, Mate 작업 공간의 "PC를 켜면 실행기 자동 시작")은 창 없이 트레이에만 뜬다.
// 실행기를 확인하고 트레이에서 상태를 보인다. 그 뒤 앱을 열면 second-instance로 창을 연다. 이미 앱이 떠 있으면 그 앱이 실행기를 지키므로 끝난다
const runnerOnlyLaunch = isRunnerOnlyLaunch();
const isPrimaryInstance = !usesSingleInstanceLock(app.isPackaged) || app.requestSingleInstanceLock();
if (!isPrimaryInstance) app.quit();
let appTray: AppTray | undefined;

let mainWindow: BrowserWindow | undefined;
let hosts: HostManager | undefined;

// 문제 알리기에 담을 main의 최근 오류 (문제 알리기 화면에서 사용자가 보고 고른 뒤에만 나간다)
const mainErrors = new ErrorRing("main");
mainErrors.capture();
app.on("render-process-gone", (_event, _contents, details) => mainErrors.add("error", `화면 프로세스가 끝남: ${details.reason} (종료 코드 ${details.exitCode})`));
app.on("child-process-gone", (_event, details) => mainErrors.add("error", `하위 프로세스가 끝남: ${details.type} ${details.reason} (종료 코드 ${details.exitCode})`));
const replays = new ReplayCollector<SessionEventNotification>();

/** 렌더러로 알림을 보낸다. 창이 닫혀 있으면 버린다 (다시 열면 저널에서 재생하므로 잃지 않음). */
function sendToRenderer(channel: string, ...payload: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...payload);
}

function windowIcon(): { icon?: string } {
  if (!app.isPackaged) return { icon: join(app.getAppPath(), "build", "icon.png") };
  return process.platform === "linux" ? { icon: join(process.resourcesPath, "icon.png") } : {};
}

function createWindow(): void {
  // 지난번 창 크기·위치·최대화를 되살린다 (화면 밖이면 위치는 버린다)
  const windowStateFile = join(app.getPath("userData"), "window-state.json");
  const windowState = loadWindowState(
    windowStateFile,
    { width: 1200, height: 820, minWidth: 720, minHeight: 480 },
    screen.getAllDisplays().map((d) => d.workArea),
  );
  mainWindow = new BrowserWindow({
    ...(windowState.x !== undefined && windowState.y !== undefined ? { x: windowState.x, y: windowState.y } : {}),
    width: windowState.width,
    height: windowState.height,
    minWidth: 720,
    minHeight: 480,
    title: "Pi Desktop",
    backgroundColor: "#16171d",
    // Windows·macOS 설치본은 실행 파일 아이콘을 쓴다. Linux는 실행 파일에 아이콘이 없으므로(특히 AppImage는 .desktop도 없다)
    // 설치본도 창 아이콘을 직접 준다. 제목줄·작업 표시줄이 이것을 쓴다 (X11 _NET_WM_ICON, Wayland xdg-toplevel-icon).
    ...windowIcon(),
    webPreferences: {
      preload: join(here, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // 작업 공간 화면(Agent 등)은 이 창 안의 iframe이다. preload가 그 프레임에서도 돌아 그 앱의 API를 만든다 (preload/index.ts가 주소로 가른다)
      nodeIntegrationInSubFrames: true,
    },
  });
  if (windowState.maximized) mainWindow.maximize();
  trackWindowState(mainWindow, windowStateFile);
  // 창을 닫으면(트레이에 남음) 놓는다. 닫힌 창 객체를 쓰면 "Object has been destroyed" 오류가 나서,
  // 창이 없는 동안 Mate 알림이 트레이에 남지 않았다 (보고 있는지 묻다가 멈춤)
  const created = mainWindow;
  created.on("closed", () => {
    if (mainWindow === created) mainWindow = undefined;
  });
  // 새 창으로 연 작업 공간에서 돌아오면 메뉴바를 이 창의 작업 공간에 맞춘다
  mainWindow.on("focus", () => {
    setAppMenu();
    workspaces.focused();
    // 앱 창으로 돌아오면 트레이의 새 알림을 본 것으로 친다
    pendingAlerts.clear();
  });

  // 응답 속 링크가 앱 창을 다른 페이지로 바꾸지 않게 한다. http(s) 링크만 외부 브라우저로 연다.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) event.preventDefault();
  });
  guardFrameNavigation(mainWindow);
  // 창을 닫았다 다시 열면(트레이·독·다시 실행) 화면은 Pi로 새로 뜬다. 화면(Shell)이 처음 작업 공간 상태를 읽을 때
  // main이 기억하는 작업 공간(active)을 다시 보여 화면과 메뉴바를 맞춘다. 화면이 뜬 직후 보내는 신호는
  // React가 듣기 전에 와서 잃을 수 있어 화면이 묻게 했다 (Shell.tsx)

  // 개발 서버 주소는 개발 실행에서만 쓴다. 설치본이 환경 변수의 주소를 열면 그 페이지가 preload의 앱 API(명령 실행 등)를 갖게 된다.
  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(here, "../renderer/index.html"));
  }
}

/**
 * 창 안의 프레임(작업 공간 화면)이 다른 주소로 바뀌지 않게 한다 (navigation.ts).
 * will-navigate는 맨 위 프레임만 막아서, 작업 공간의 링크를 누르면 그 화면이 웹 페이지로 바뀌어 쓸 수 없게 됐다.
 */
function guardFrameNavigation(win: BrowserWindow): void {
  const rendererRoot = pathToFileURL(join(here, "../renderer")).href;
  win.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    const action = frameNavigation(event.url, rendererRoot);
    if (action === "allow") return;
    event.preventDefault();
    if (action === "external") void shell.openExternal(event.url);
  });
}

/** SSH 호스트 목록 (앱이 준비되면 만든다). Agent·Mate 작업 공간도 이 목록을 쓴다 */
let sshHostsRef: SshHostStore | undefined;

/** 작업 공간 (DESIGN-ONE-APP.md). 지금은 Agent·Mate 미리 보기 */
const workspaces = new Workspaces({
  window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined),
  // 트레이에만 있을 때 알림·트레이 메뉴로 작업 공간을 열면 창부터 연다
  openWindow: () => {
    createWindow();
    return mainWindow;
  },
  sendToShell: (channel, ...args) => sendToRenderer(channel, ...args),
  rendererFile: (id) => join(here, "../renderer", id, "index.html"),
  sshHosts: () => sshHostsRef,
  onActiveChanged: () => setAppMenu(),
  // Agent·Mate 화면에서 연다. 새 창으로 연 작업 공간에서 눌러도 Pi Desktop 창을 앞으로 가져와 보인다
  openPiManager: () => workspaces.reveal("pi", () => sendToRenderer(IpcChannels.menuCommand, "pi-manager")),
  openSshHosts: () => workspaces.reveal("pi", () => sendToRenderer(IpcChannels.menuCommand, "ssh-hosts")),
});

/**
 * 작업 공간을 새 창으로 연다 (설계 DESIGN-ONE-APP.md D4). 그 앱 화면을 창의 맨 위 페이지로 열고, preload가 주소로 그 앱 API를 만든다.
 * Pi Desktop 창 안의 작업 공간도 그대로 쓸 수 있다 (같은 본체에 함께 붙는다). 이미 열려 있으면 앞으로 가져온다.
 */
function openWorkspaceWindow(id: PluginWorkspaceId): void {
  const existing = workspaces.windowOf(id);
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }
  const plugin = workspaces.state().plugins.find((p) => p.id === id);
  if (!plugin?.enabled || !plugin.url) return;
  const win = new BrowserWindow({
    width: 1000,
    height: 760,
    minWidth: 360,
    minHeight: 420,
    title: `${plugin.name} — Pi Desktop`,
    backgroundColor: "#16171d",
    ...windowIcon(),
    webPreferences: {
      preload: join(here, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== win.webContents.getURL()) event.preventDefault();
  });
  guardFrameNavigation(win);
  // 이 창을 보는 동안 메뉴바는 이 작업 공간의 것 (Agent 메뉴 명령은 이 창으로만 간다)
  win.on("focus", () => {
    setAppMenu({ id, win });
    workspaces.focused(id);
    pendingAlerts.clear();
  });
  workspaces.attachWindow(id, win);
  void win.loadFile(join(here, "../renderer", id, "index.html"));
}

/** 메뉴바 "작업 공간": 작업 공간 바꾸기와 플러그인 켜기·끄기 */
function workspaceMenu(): MenuItemConstructorOptions {
  const state = workspaces.state();
  const current = workspaces.current;
  const go = (id: WorkspaceId) => () => workspaces.show(id);
  return {
    label: "작업 공간",
    submenu: [
      { label: "Pi", type: "radio", checked: current === "pi", click: go("pi") },
      ...state.plugins
        .filter((p) => p.enabled && p.url)
        .map((p): MenuItemConstructorOptions => ({ label: p.name, type: "radio", checked: current === p.id, click: go(p.id) })),
      { type: "separator" },
      ...state.plugins
        .filter((p) => p.enabled && p.url)
        .map((p): MenuItemConstructorOptions => ({ label: `${p.name}를 새 창으로 열기`, click: () => openWorkspaceWindow(p.id as PluginWorkspaceId) })),
      { type: "separator" },
      ...state.plugins.map(
        (p): MenuItemConstructorOptions => ({
          label: `${p.name} 켜기`,
          type: "checkbox",
          checked: p.enabled,
          click: () => {
            workspaces.setEnabled(p.id as PluginWorkspaceId, !p.enabled);
            sendToRenderer(IpcChannels.showWorkspace, workspaces.current);
            setAppMenu();
          },
        }),
      ),
    ],
  };
}

let updaterRef: Updater | undefined;
/** 원격 웹 접속 서버 (remote-web.ts). 앱을 끝내면 끈다 */
let remoteWeb: RemoteWebService | undefined;

/**
 * 문제 알리기 창을 연다 (화면의 Shell이 띄운다, renderer/ReportLayer.tsx). Agent·Mate 메뉴에서도 부른다.
 * mode "pick"은 화면에서 지점을 가리켜 고르는 것부터 시작한다. 창이 없으면 열고, 화면이 뜬 뒤에 보낸다
 */
function openReport(workspace: WorkspaceId, mode: "issue" | "pick"): void {
  openMainCommand(`report-${mode}:${workspace}`);
}

/** Pi Desktop 창(Shell)에 메뉴 명령을 보낸다. 창이 없으면 열고, 화면이 뜬 뒤에 보낸다 (문제 알리기·화면 테마) */
function openMainCommand(command: string): void {
  if (revealWindow(mainWindow)) {
    sendToRenderer(IpcChannels.menuCommand, command);
    return;
  }
  createWindow();
  mainWindow?.webContents.once("did-finish-load", () => setTimeout(() => sendToRenderer(IpcChannels.menuCommand, command), 1500));
}

/** Mate를 보는 동안의 메뉴바: Mate는 기능 화면을 화면 안의 탭으로 열므로 편집·보기만 둔다 ("작업 공간"은 setAppMenu가 더한다) */
function mateMenuTemplate(about: () => void): MenuItemConstructorOptions[] {
  const mac = process.platform === "darwin";
  return [
    ...(mac ? [{ role: "appMenu" } as MenuItemConstructorOptions] : []),
    { role: "editMenu", label: "편집" },
    {
      label: "보기",
      submenu: [
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as MenuItemConstructorOptions]),
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { label: "화면 테마…", click: () => openMainCommand("theme") },
      ],
    },
    {
      label: "도움말",
      submenu: [
        { label: "업데이트 확인", click: () => void updaterRef?.check(true) },
        { type: "separator" },
        { label: "문제 알리기·개선 제안…", click: () => openReport("mate", "issue") },
        { label: "화면에서 가리켜 알리기", click: () => openReport("mate", "pick") },
        { type: "separator" },
        { label: "Pi Desktop 정보", click: about },
      ],
    },
  ];
}

/** 지금 작업 공간에 맞는 메뉴바. Agent를 보는 동안은 Agent 메뉴(기능 화면은 메뉴바에서 연다), Mate는 Mate 메뉴에 "작업 공간"을 더한다 */
function setAppMenu(target?: { id: PluginWorkspaceId; win: BrowserWindow }): void {
  const current = target?.id ?? workspaces.current;
  const about = () =>
    void dialog.showMessageBox({
      type: "info",
      title: "Pi Desktop 정보",
      message: `Pi Desktop ${app.getVersion()}`,
      detail: `Pi coding agent를 포크하지 않고 GUI로 쓰는 데스크톱 앱\nElectron ${process.versions.electron} · Node ${process.versions.node}\nhttps://github.com/soulfactorx/pi-desktop`,
    });
  const base =
    current === "agent"
      ? agentMenuTemplate(process.platform, app.isPackaged, {
          command: (id) => workspaces.agentMenuCommand(id, target?.win),
          checkForUpdates: () => void updaterRef?.check(true),
          openReleases: () => void updaterRef?.openRelease(),
          reportIssue: (mode) => openReport("agent", mode),
          openTheme: () => openMainCommand("theme"),
          about,
        })
      : current === "mate"
        ? mateMenuTemplate(about)
        : appMenuTemplate(process.platform, {
          command: (id) => mainWindow?.webContents.send(IpcChannels.menuCommand, id),
          openUrl: (url) => void shell.openExternal(url),
          about,
        });
  // "도움말" 앞에 둔다 (없으면 끝에)
  const help = base.findIndex((m) => m.role === "help" || m.label === "도움말");
  base.splice(help >= 0 ? help : base.length, 0, workspaceMenu());
  Menu.setApplicationMenu(Menu.buildFromTemplate(base));
}

const terminals = new TerminalService({ data: IpcChannels.terminalData, exit: IpcChannels.terminalExit });

/** ipcMain에 처리기를 단다. 처리기는 요청을 보낸 창(WebContents)을 첫 인자로 받는다 */
const ipcRouter: Router = {
  handle: (channel, listener) => ipcMain.handle(channel, (event, ...args) => listener(event.sender, ...args)),
  on: (channel, listener) => ipcMain.on(channel, (event, ...args) => listener(event.sender, ...args)),
};

async function pickDirectory(): Promise<string | undefined> {
  // 대화상자에서도 새 폴더를 만들 수 있게 한다 (macOS 새 폴더 버튼, Windows는 없는 경로를 쓰면 만들지 묻는다).
  const options = { properties: ["openDirectory" as const, "createDirectory" as const, "promptToCreate" as const] };
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

app.on("second-instance", (_event, argv) => {
  // macOS는 창을 다 닫아도 앱이 남으므로 창이 없으면 새로 연다 (activate와 같다)
  if (!revealWindow(mainWindow) && app.isReady()) createWindow();
  // Windows 알림 센터에서 Agent·Mate 알림을 누르면 앱 주소(pi-desktop://)로 열린다 → 그 화면으로 간다
  const route = routeFromArgv(argv);
  if (route) workspaces.openRoute(route);
});

app.whenReady().then(() => {
  // 셸의 PATH를 미리 읽어 둔다 (데몬·Mate 실행기를 띄우기 전에 끝나도록. node-runtime이 기다린다)
  void ensureLoginPath();
  if (!isPrimaryInstance) return;
  const script = agentScriptPath();
  const sshHosts = new SshHostStore(join(app.getPath("userData"), "ssh-hosts.json"));
  sshHostsRef = sshHosts;
  // 0.7.0: 옛 단독 Agent·Mate 앱의 지금 호스트·앱 수치·SSH 호스트를 처음 한 번 옮긴다 (DESIGN-ONE-APP.md §9)
  migrateFromOldApps({ userData: app.getPath("userData"), apps: oldApps(app.getPath("appData")), sshHosts });
  hosts = new HostManager({
    agentScript: script,
    agentVersion: agentVersion(script),
    sshHosts,
    ...hostEventHandlers(sendToRenderer, replays),
  });
  const actionLog = new ActionLog(join(app.getPath("userData"), "activity-log.jsonl"));
  registerHandlers(ipcRouter, {
    manager: hosts,
    sshHosts,
    imports: new ImportStore(join(app.getPath("userData"), "imports.json")),
    copies: new CopyStore(join(app.getPath("userData"), "copies.json")),
    actionLog,
    terminals,
    replays,
    pickDirectory,
    revealPath: (path) => {
      shell.showItemInFolder(path);
      return true;
    },
    appTunables: initAppTunables(app.getPath("userData")),
    // 세션 옮기기 (session-move.ts): .pisession 파일 저장·열기
    sessionMove: {
      saveBundle: async (name) => {
        const options = {
          title: "세션 내보내기",
          defaultPath: join(app.getPath("documents"), name),
          filters: [{ name: "Pi Desktop 세션", extensions: ["pisession"] }],
        };
        const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
        return result.canceled ? undefined : result.filePath;
      },
      openBundle: async () => {
        const options = {
          title: "세션 가져오기",
          properties: ["openFile" as const],
          filters: [{ name: "Pi Desktop 세션", extensions: ["pisession"] }],
        };
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        return result.canceled ? undefined : result.filePaths[0];
      },
    },
  });
  // 문제 알리기 (shared/report.ts): 환경·최근 오류, 창 찍기, 그림을 클립보드로
  ipcMain.handle(IpcChannels.reportInfo, () =>
    reportSystemInfo({ app: app.getVersion(), shell: "electron", packaged: app.isPackaged, locale: app.getLocale(), errors: mainErrors, actionLog }),
  );
  ipcMain.handle(IpcChannels.reportCapture, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return undefined;
    const image = await win.webContents.capturePage();
    return image.isEmpty() ? undefined : image.toDataURL();
  });
  ipcMain.handle(IpcChannels.reportCopyImage, async (_event, dataUrl: unknown) => {
    const prefix = "data:image/png;base64,";
    if (typeof dataUrl !== "string" || !dataUrl.startsWith(prefix) || dataUrl.length > 30_000_000) return false;
    const png = Buffer.from(dataUrl.slice(prefix.length), "base64");
    if (png.length === 0) return false;
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
    return true;
  });
  // 앱 기능 메뉴: 항목은 화면(지금 탭)에 명령 id를 보낸다 (app-menu.ts). 작업 공간에 따라 바뀐다 (setAppMenu)
  setAppMenu();
  // 작업 공간 (DESIGN-ONE-APP.md): 상태·켜기·바뀐 작업 공간·프레임 준비. 켜 둔 플러그인은 지금 시작한다
  ipcMain.handle(IpcChannels.workspacesState, () => workspaces.state());
  ipcMain.handle(IpcChannels.setWorkspaceEnabled, (_event, id: PluginWorkspaceId, on: boolean) => {
    const state = workspaces.setEnabled(id, on === true);
    setAppMenu();
    // 화면(작업 공간 막대)이 상태를 다시 읽게 한다
    sendToRenderer(IpcChannels.showWorkspace, workspaces.current);
    return state;
  });
  ipcMain.handle(IpcChannels.workspaceShown, (_event, id: WorkspaceId) => workspaces.shown(id));
  ipcMain.handle(IpcChannels.workspaceReady, (_event, id: PluginWorkspaceId) => workspaces.ready(id));
  ipcMain.handle(IpcChannels.revealWorkspace, (_event, id: WorkspaceId) => workspaces.reveal(id));
  // Pi 탭 소식 알림: main이 띄워야 Windows 알림 센터에서 눌러도 앱 주소로 그 탭에 온다 (app-notification.ts)
  ipcMain.handle(IpcChannels.showNotification, (_event, input: { title: string; body: string; silent?: boolean; tabId: string }) => {
    const tabId = String(input?.tabId ?? "");
    if (!/^[\w-]{1,40}$/.test(tabId)) return false;
    showAppNotification({
      title: String(input.title ?? "").slice(0, 200),
      body: String(input.body ?? "").slice(0, 400),
      silent: input.silent === true,
      route: { workspace: "pi", tab: tabId },
      onClick: () => workspaces.openRoute({ workspace: "pi", tab: tabId }),
    });
    return true;
  });
  workspaces.start();
  // 원격 웹 접속 (remote-web.ts, 설계 §5.12): 휴대폰·다른 PC의 브라우저로 이 PC를 쓴다. 켜 두었으면 지금 띄운다
  remoteWeb = new RemoteWebService({
    userData: app.getPath("userData"),
    bundleDir: app.isPackaged ? join(process.resourcesPath, "pi-web") : resolve(app.getAppPath(), "../../out/pi-web"),
    ...(app.isPackaged ? { appResources: process.resourcesPath } : {}),
    agentScript: script,
    execPath: process.execPath,
    changed: (state) => sendToRenderer(IpcChannels.remoteWebChanged, state),
  });
  ipcMain.handle(IpcChannels.remoteWebState, () => remoteWeb!.state());
  ipcMain.handle(IpcChannels.setRemoteWeb, (_event, patch: unknown) => remoteWeb!.update(patch && typeof patch === "object" ? patch : {}));
  ipcMain.handle(IpcChannels.rotateRemoteWebToken, () => remoteWeb!.rotateToken());
  remoteWeb.start();
  // 리눅스: PC를 켤 때 자동 시작 항목이 지금 AppImage를 가리키게 한다 (업데이트로 파일 이름이 바뀌면 옛 경로가 남는다)
  void repairLinuxAutostart().catch(() => undefined);
  // 로그인할 때 뜬 실행은 창 없이 트레이에만 (실행기는 위의 start가 띄우고, 여기서 한 번 더 확인한다)
  if (runnerOnlyLaunch) void workspaces.loginLaunch().catch(() => undefined);
  else createWindow();
  // 트레이: Mate 실행기 상태를 보이고, 창을 닫아도 앱은 여기에 남는다 (tray.ts)
  appTray = createAppTray(resourceFile("icon.png"), {
    open: () => {
      if (!revealWindow(mainWindow)) createWindow();
    },
    openMate: (tab) => workspaces.openRoute({ workspace: "mate", tab }),
    startMate: () => workspaces.ensureMateRunner().then(() => appTray?.refresh()),
    mateEmergency: () => workspaces.mateEmergency().then(() => appTray?.refresh()),
    mateStatus: () => workspaces.mateStatus(),
    openRoute: (route) => workspaces.openRoute(route),
    // 작업 표시줄에도 새 알림을 보인다 (Windows: 아이콘에 빨간 점, macOS·Linux: 앱 배지 수)
    alertsChanged: (count) => {
      app.setBadgeCount(count);
      if (process.platform === "win32" && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setOverlayIcon(count > 0 ? nativeImage.createFromPath(resourceFile("alert-dot.png")) : null, count > 0 ? `새 알림 ${count}건` : "");
      }
    },
    // 업데이트: 창이 닫혀 있어도 트레이에서 확인·설치한다 (updaterRef는 아래에서 만든다)
    updateState: () => updaterRef?.current ?? { status: "disabled", current: app.getVersion(), mode: "auto" },
    checkForUpdates: () => void updaterRef?.check(true),
    installUpdate: () => void updaterRef?.install(),
    quit: () => app.quit(),
  }, resourceFile("tray-alert.png"));
  // 알림 센터의 알림을 누르면 Windows가 앱 주소로 이 앱을 연다 (Agent·Mate 알림, app-notification.ts). 설치본만 등록한다
  if (process.platform === "win32" && app.isPackaged && !app.isDefaultProtocolClient(APP_PROTOCOL)) app.setAsDefaultProtocolClient(APP_PROTOCOL);
  // 앱이 꺼져 있을 때 알림을 눌러 열렸으면 그 화면으로 간다 (작업 공간 화면이 뜬 뒤)
  const launchRoute = routeFromArgv(process.argv);
  if (launchRoute) mainWindow?.webContents.once("did-finish-load", () => workspaces.openRoute(launchRoute));

  // 자동 업데이트 (설치한 앱에서만 확인한다)
  // 설치 직전에 Mate 작업 공간의 실행기를 멈춘다 (실행기가 이 앱 실행 파일을 Node로 쓰면 설치 파일을 잡고 있지 않게)
  const updater = new Updater(
    (state) => {
      sendToRenderer(IpcChannels.updateStateChanged, state);
      // 트레이 메뉴의 업데이트 줄도 바꾼다
      void appTray?.refresh();
    },
    () => mainWindow,
    () => workspaces.beforeInstall(),
  );
  ipcMain.handle(IpcChannels.updateState, () => updater.current);
  ipcMain.handle(IpcChannels.checkForUpdates, (_event, interactive?: boolean) => updater.check(interactive === true));
  ipcMain.handle(IpcChannels.confirmUpdate, () => updater.confirmUpdate());
  ipcMain.handle(IpcChannels.installUpdate, () => updater.install());
  ipcMain.handle(IpcChannels.openRelease, () => updater.openRelease());
  updater.start();
  updaterRef = updater;

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform === "darwin") return;
  // 트레이가 있으면 앱은 트레이에 남는다 (Mate 실행기 상태·다시 열기). 끝내기는 트레이 메뉴
  if (appTray) return trayNoticeOnce();
  app.quit();
});

/** 앱에 딸린 그림 파일 (설치본은 resources, 개발 중에는 build 폴더) */
function resourceFile(name: string): string {
  return app.isPackaged ? join(process.resourcesPath, name) : join(app.getAppPath(), "build", name);
}

/** 처음 창을 닫았을 때 한 번만, 트레이에 남았다고 알린다 */
function trayNoticeOnce(): void {
  const flag = join(app.getPath("userData"), "tray-notice-shown");
  if (fileExists(flag)) return;
  try {
    writeFlag(flag, `${Date.now()}\n`);
    new Notification({
      title: "Pi Desktop은 트레이에 남아 있습니다",
      body: "알림 영역의 Pi Desktop 아이콘에서 Mate 실행기 상태를 보고 다시 열 수 있습니다. 끝내려면 아이콘 메뉴의 '끝내기'를 누르세요.",
    }).show();
  } catch {
    // 알림을 못 띄워도 트레이는 그대로
  }
}

// 앱을 닫아도 각 호스트의 데몬과 Pi 세션은 계속 돈다. 연결기만 정리한다 (설계 §3.4).
app.on("will-quit", () => {
  appTray?.dispose();
  appTray = undefined;
  terminals.dispose();
  hosts?.dispose();
  workspaces.dispose();
  remoteWeb?.dispose();
});
