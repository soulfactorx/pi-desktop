import { existsSync, readFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Methods, type SessionEventNotification, type SessionSummary } from "@pi-desktop/host-protocol";
import { listenWebServer } from "@pi-desktop/web-shell/http-server";
import { isLoopbackAddress } from "@pi-desktop/web-shell/auth";
import { PushCenter } from "@pi-desktop/web-shell/push";
import { ShellChannels } from "@pi-desktop/web-shell/protocol";
import { IpcChannels, type UpdateState } from "../shared/api";
import { ActionLog } from "../main/action-log";
import { ErrorRing, reportSystemInfo } from "../main/report-info";
import { agentVersion } from "../main/agent-build";
import { appNum, initAppTunables } from "../main/app-tunables";
import { CopyStore } from "../main/copies";
import { HostManager } from "../main/host-manager";
import { ImportStore } from "../main/imports";
import { hostEventHandlers, registerHandlers } from "../main/ipc-handlers";
import { ReplayCollector } from "../main/replay-collector";
import { SshHostStore } from "../main/ssh-hosts";
import { TerminalService } from "../main/terminal";
import { WebRouter } from "./web-router";
import { webWorkspacesState } from "./web-workspaces";
import { setWebEmbed, type WebEmbed } from "@pi-desktop/web-shell/embed";
import { sessionNote } from "./session-notify";
import { FileManager } from "./file-manager";
import { DiskUsage } from "./disk-usage";
import { FILE_DOWNLOAD_PATH, FileChannels, sessionOpenValue } from "../shared/web-files";

/**
 * 웹 서버 pi-web (설계 §5.10). 데스크톱 앱의 main 프로세스 자리를 Node 서버가 맡고, 화면은 브라우저로 연다.
 * Android 휴대폰에서는 Termux에서 이 서버와 Pi를 돌리고 휴대폰 브라우저로 http://127.0.0.1:<포트>를 연다.
 *
 * 묶음(release) 구조: server.mjs 옆에 public/(화면), host-agent/host-agent.mjs, package.json
 * 주소·토큰 확인, 화면 파일, 공유 받기, 서비스 워커는 web-shell 서버(listenWebServer)가 맡는다.
 * WebSocket 메시지는 Agent·Mate(web-shell의 IpcHub)와 달리 데스크톱 main의 처리기(main/ipc-handlers)를 WebRouter로 바로 부른다.
 */

const here = dirname(fileURLToPath(import.meta.url));

// PC 앱이 띄운 서버(원격 웹 접속, main/remote-web.ts)는 Electron을 Node로 쓴다. 이 표시가 남으면 내장 터미널의 셸과
// 그 아래 프로그램(VS Code 같은 다른 Electron 앱)까지 Node로 돈다. Node가 필요한 곳(데몬 연결기)은 따로 준다
delete process.env.ELECTRON_RUN_AS_NODE;

const { values: flags } = parseArgs({
  options: {
    port: { type: "string" },
    host: { type: "string" },
    home: { type: "string" },
    // Agent·Mate 웹 서버를 이 프로세스에서 함께 띄운다 (pi-web start). 같은 포트의 /agent/·/mate/ 아래에 붙는다
    workspaces: { type: "boolean" },
  },
});

const port = Number(flags.port ?? process.env.PI_WEB_PORT ?? 8787);
const listenHost = flags.host ?? process.env.PI_WEB_HOST ?? "127.0.0.1";
/** 데이터(토큰·SSH 호스트·작업 기록) 위치. 설치 스크립트는 ~/.pi-web/data를 쓴다 */
const dataDir = flags.home ?? process.env.PI_WEB_DATA ?? join(homedir(), ".pi-web", "data");
const publicDir = process.env.PI_WEB_PUBLIC ?? join(here, "public");
const agentScript = process.env.PI_DESKTOP_AGENT_SCRIPT ?? join(here, "host-agent", "host-agent.mjs");
const loopbackOnly = isLoopbackAddress(listenHost);
/** SSH 호스트 목록. PC 앱이 띄우면 앱의 목록을 함께 쓴다 (PI_WEB_SSH_HOSTS) */
const sshHostsFile = process.env.PI_WEB_SSH_HOSTS || join(dataDir, "ssh-hosts.json");

/**
 * 한 프로세스로 띄우는 Agent·Mate 웹 서버 (--workspaces, DESIGN-ONE-APP.md). 데이터 폴더는 pi-web과 같게 Pi Web 데이터 폴더 옆의 agent·mate.
 * 서버 묶음(agent/server.mjs·mate/server.mjs)은 Pi Web이 뜬 뒤에 불러온다 (아래 loadWorkspaces).
 */
const embed: WebEmbed | undefined = flags.workspaces
  ? {
      host: listenHost,
      // 포트는 따로 듣지 않으므로 쓰지 않는다 (Pi Web 서버가 뜬 뒤 mount를 채운다)
      agent: { port: port, dataDir: join(dataDir, "..", "agent") },
      mate: { port: port, dataDir: join(dataDir, "..", "mate") },
      sshHostsFile,
      urls: {},
      shutdowns: [],
    }
  : undefined;

function appVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}
const version = appVersion();

const router = new WebRouter();
const replays = new ReplayCollector<SessionEventNotification>();
const sshHosts = new SshHostStore(sshHostsFile);
const push = new PushCenter(dataDir);
const hosts: HostManager = new HostManager({
  agentScript,
  agentVersion: agentVersion(agentScript),
  sshHosts,
  ...hostEventHandlers((channel, ...payload) => {
    router.broadcast(channel, ...payload);
    if (channel === IpcChannels.sessionEvent) notifyInBackground(payload[0] as string, payload[1] as SessionEventNotification);
  }, replays),
});

/** 세션 id → 폴더 (알림 제목용). 모르는 세션이 오면 그 호스트의 목록을 다시 읽는다 */
const sessionFolders = new Map<string, string>();

/**
 * 휴대폰 알림 (설계 §5.10 "알림", web-shell의 웹 푸시). 보는 탭이 없을 때 작업이 끝나거나 답을 기다리면 웹 푸시로 보낸다.
 * 보는 탭이 있으면 화면이 이미 보여 준다.
 */
function notifyInBackground(hostId: string, n: SessionEventNotification): void {
  if (router.anyVisible() || push.count === 0 || !sessionNote(n.event, "")) return;
  void (async () => {
    if (!sessionFolders.has(n.sessionId)) {
      const sessions = await hosts.get(hostId).request<SessionSummary[]>(Methods.sessionList);
      for (const s of sessions) sessionFolders.set(s.sessionId, s.cwd);
    }
    const cwd = sessionFolders.get(n.sessionId) ?? "";
    const note = sessionNote(n.event, basename(cwd) || cwd || "세션");
    // 누르면 그 세션을 연다 (화면이 탭을 고르거나 새 탭으로 연다)
    if (note) await push.send({ title: `Pi Web · ${note.title}`, body: note.body, tag: n.sessionId, open: sessionOpenValue({ hostId, sessionId: n.sessionId }) });
  })().catch(() => undefined);
}
const terminals = new TerminalService({ data: IpcChannels.terminalData, exit: IpcChannels.terminalExit });

// 문제 알리기에 담을 서버의 최근 오류 (사용자가 보고 고른 뒤에만 나간다)
const serverErrors = new ErrorRing("server");
serverErrors.capture();
const actionLog = new ActionLog(join(dataDir, "activity-log.jsonl"));

registerHandlers(router, {
  manager: hosts,
  sshHosts,
  imports: new ImportStore(join(dataDir, "imports.json")),
  copies: new CopyStore(join(dataDir, "copies.json")),
  actionLog,
  terminals,
  replays,
  // 브라우저는 서버의 OS 대화상자를 띄울 수 없다. 화면은 대신 폴더 탐색 창을 쓴다 (shell === "web")
  pickDirectory: async () => undefined,
  revealPath: () => false,
  appTunables: initAppTunables(dataDir),
});

// 앱 자동 업데이트는 데스크톱 앱 것이다. 웹 묶음은 `pi-web update`(설치 스크립트)로 바꾼다.
const noUpdates: UpdateState = { status: "disabled", current: version, mode: "notify" };
router.handle(IpcChannels.updateState, () => noUpdates);
router.handle(IpcChannels.checkForUpdates, () => noUpdates);
router.handle(IpcChannels.confirmUpdate, () => undefined);
router.handle(IpcChannels.installUpdate, () => undefined);
router.handle(IpcChannels.openRelease, () => undefined);
// 문제 알리기: 웹은 서버가 창을 찍을 수 없고, 클립보드는 화면(브라우저)이 직접 쓴다
router.handle(IpcChannels.reportInfo, () =>
  reportSystemInfo({ app: version, shell: "web", packaged: true, locale: Intl.DateTimeFormat().resolvedOptions().locale, errors: serverErrors, actionLog }),
);
router.handle(IpcChannels.reportCapture, () => undefined);
router.handle(IpcChannels.reportCopyImage, () => false);
// 작업 공간 (DESIGN-ONE-APP.md P4): 함께 뜬 Agent·Mate 웹 서버를 작업 공간 막대에 띄운다. 켜고 끄기는 pi-web 명령이 한다
router.handle(IpcChannels.workspacesState, () => webWorkspacesState(dataDir, embed));
router.handle(IpcChannels.setWorkspaceEnabled, () => {
  throw new Error("휴대폰 웹에서는 pi-web 명령으로 켜고 끕니다 (pi-web agent start, pi-web mate stop)");
});
router.handle(IpcChannels.workspaceShown, () => undefined);
router.handle(IpcChannels.workspaceReady, () => undefined);
router.handle(IpcChannels.revealWorkspace, () => undefined);
// 원격 웹 접속은 PC 앱의 것이다 (웹 버전 자신이 그 서버다)
const noRemoteWeb = {
  available: false,
  reason: "브라우저에서는 바꿀 수 없습니다. PC의 Pi Desktop 앱에서 켜고 끕니다.",
  config: { enabled: true, scope: "network", port },
  status: "on",
  addresses: [],
  log: [],
} as const;
router.handle(IpcChannels.remoteWebState, () => noRemoteWeb);
router.handle(IpcChannels.setRemoteWeb, () => noRemoteWeb);
router.handle(IpcChannels.rotateRemoteWebToken, () => noRemoteWeb);
// 웹은 브라우저 알림(화면)과 웹 푸시(서버)를 쓴다
router.handle(IpcChannels.showNotification, () => false);

// 파일 관리자 (설계 §5.10): 서버(Termux)의 홈 폴더 아래를 화면에서 다룬다
const files = new FileManager();
// 용량 보기: 원할 때만 센다. 파일을 바꾸면 기억한 용량을 고친다 (지우면 빼고, 그 밖은 "바뀜"으로)
const usage = new DiskUsage({ maxMs: () => appNum("app.diskUsageMaxSeconds") * 1000 });
const strings = (paths: unknown) => (Array.isArray(paths) ? paths.map(String) : []);
router.handle(FileChannels.list, (_peer, path?: string) => files.list(path));
router.handle(FileChannels.makeDir, async (_peer, parent: string, name: string) => {
  const made = await files.makeDir(parent, name);
  usage.changed([made]);
  return made;
});
router.handle(FileChannels.makeFile, async (_peer, parent: string, name: string) => {
  const made = await files.makeFile(parent, name);
  usage.changed([made]);
  return made;
});
router.handle(FileChannels.rename, async (_peer, path: string, name: string) => {
  const from = files.resolvePath(path);
  const to = await files.rename(path, name);
  usage.changed([to], [from]);
  return to;
});
router.handle(FileChannels.transfer, async (_peer, paths: string[], dest: string, mode: "move" | "copy") => {
  const sources = strings(paths);
  const resolved = sources.map((p) => files.resolvePath(p));
  try {
    const done = await files.transfer(sources, dest, mode === "copy" ? "copy" : "move");
    usage.changed(done, mode === "copy" ? [] : resolved);
    return done;
  } catch (error) {
    // 중간에 멈췄어도 일부는 옮겨졌을 수 있다
    usage.changed([], mode === "copy" ? [] : resolved, [files.resolvePath(dest)]);
    throw error;
  }
});
router.handle(FileChannels.remove, async (_peer, paths: string[]) => {
  const targets = strings(paths);
  const sizes = await Promise.all(targets.map(async (p) => ({ path: files.resolvePath(p), size: await usage.sizeOf(files.resolvePath(p)) })));
  try {
    return await files.remove(targets);
  } finally {
    // 지운 것만 뺀다 (중간에 멈춘 경우 남은 것은 그대로 있다)
    for (const { path, size } of sizes) if (!(await lstat(path).catch(() => undefined))) usage.removed(path, size);
  }
});
router.handle(FileChannels.readText, (_peer, path: string) => files.readText(path));
router.handle(FileChannels.writeText, async (_peer, path: string, text: string, baseMtime?: number) => {
  const mtime = await files.writeText(path, String(text), typeof baseMtime === "number" ? baseMtime : undefined);
  usage.changed([files.resolvePath(path)]);
  return mtime;
});
router.handle(FileChannels.upload, async (_peer, dir: string, name: string, base64: string) => {
  const saved = await files.upload(dir, String(name), String(base64));
  usage.changed([saved]);
  return saved;
});
router.handle(FileChannels.downloadTicket, async (_peer, path: string) => ({ url: `${FILE_DOWNLOAD_PATH}?ticket=${await files.downloadTicket(path)}`}));
router.handle(FileChannels.usageStart, (_peer, path: string, refresh?: boolean) => usage.start(files.resolvePath(path), refresh === true));
router.handle(FileChannels.usagePoll, (_peer, id: string) => usage.poll(String(id)));
router.handle(FileChannels.usageCancel, (_peer, id: string) => usage.cancel(String(id)));

// 웹 푸시 구독 (화면은 web-shell의 notify.ts)
router.handle(ShellChannels.pushKey, () => push.publicKey());
router.handle(ShellChannels.pushSubscribe, (_peer, subscription: unknown) => {
  push.subscribe(subscription as Parameters<PushCenter["subscribe"]>[0]);
  return push.count;
});
router.handle(ShellChannels.pushUnsubscribe, (_peer, endpoint: string) => push.unsubscribe(String(endpoint)));
router.handle(ShellChannels.pushTest, async () => ({ sent: await push.send({ title: "Pi Web · 알림 시험", body: "휴대폰 알림이 잘 옵니다." }), total: push.count }));

const running = await listenWebServer({
  app: "Pi Desktop",
  version,
  port,
  host: listenHost,
  dataDir,
  publicDir,
  // 이미지 첨부(한 장 20MB, 열 장까지)가 base64로 한 메시지에 담길 수 있어 넉넉히 받는다.
  maxPayload: 300 * 1024 * 1024,
  route: (req, res) => {
    if (req.url?.split("?")[0] !== FILE_DOWNLOAD_PATH) return false;
    // 브라우저가 링크로 받으므로 토큰 대신 화면이 받은 일회용 티켓을 확인한다
    const ticket = new URL(req.url, "http://localhost").searchParams.get("ticket");
    void files.serveDownload(ticket, res).then((ok) => {
      if (!ok && !res.headersSent) res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("내려받기 주소가 지났거나 맞지 않습니다");
    });
    return true;
  },
  connect: (ws) => void router.attach(ws),
}).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});

console.log(`Pi Web ${version}`);
console.log(`브라우저로 여세요: ${running.url}`);
if (!loopbackOnly) console.log(`주의: ${listenHost}에 열었습니다. 같은 네트워크의 다른 기기도 접속할 수 있으니 토큰을 남에게 보이지 마세요.`);

// 서버를 꺼도 각 호스트의 데몬과 Pi 세션은 계속 돈다. 연결기와 터미널만 정리한다 (설계 §3.4).
function shutdown(): void {
  for (const close of embed?.shutdowns ?? []) {
    try {
      close();
    } catch {
      // 하나가 실패해도 나머지는 끈다
    }
  }
  terminals.dispose();
  hosts.dispose();
  running.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

/** Agent·Mate 웹 서버를 이 프로세스에서 띄운다. 하나가 실패해도 Pi Web과 다른 하나는 그대로 둔다 */
async function loadWorkspaces(config: WebEmbed): Promise<void> {
  setWebEmbed(config);
  for (const id of ["agent", "mate"] as const) {
    const entry = join(here, id, "server.mjs");
    if (!existsSync(entry)) continue;
    try {
      await import(pathToFileURL(entry).href);
    } catch (error) {
      console.error(`${id === "agent" ? "Agent" : "Mate"} 작업 공간을 띄우지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
if (embed) {
  // Agent·Mate를 이 서버의 /agent/·/mate/ 아래에 붙인다 (한 포트). 대표 주소는 토큰을 뺀 것
  embed.mount = { baseUrl: running.url.replace(/#.*$/, ""), tokenFile: join(dataDir, "token"), pushKeysFile: join(dataDir, "vapid.json") };
  await loadWorkspaces(embed);
}
