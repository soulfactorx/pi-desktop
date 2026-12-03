import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { app, appReady, configureShell, emitApp, hub, onQuit } from "@pi-desktop/web-shell/electron-main";
import { startWebServer } from "@pi-desktop/web-shell/server";
import { embeddedApp } from "@pi-desktop/web-shell/embed";
import { MOUNT_PREFIXES } from "@pi-desktop/web-shell/protocol";
import { IpcChannels } from "../shared/api";

/**
 * Pi Desktop Mate 웹 버전의 서버 (설계 DESIGN.md §5.11). Mate의 main 코드(src/main)를 고치지 않고 Node에서 돌린다.
 * "electron"은 web-shell의 대체 모듈로, 자동 업데이트·로그인 항목은 웹 대체로 바뀌어 묶인다 (scripts/build-web.mjs).
 *
 * 실행기(mate-runner)는 Mate 설치본처럼 따로 떠서 서버를 꺼도 임무 시간표를 지키고 텔레그램에 연결한다.
 * 묶음 구조: server.mjs 옆에 public/(화면), resources/(mate-runner·mate-kit·pi-isolation: Mate 설치본의 extraResources와 같다)
 */

const here = dirname(fileURLToPath(import.meta.url));

/** Pi Web 서버가 한 프로세스로 불러왔으면 그 설정 (명령줄 인자는 Pi Web 것이라 읽지 않는다) */
const embedded = embeddedApp("mate");
const { values: flags } = embedded
  ? { values: {} as { port?: string; host?: string; home?: string } }
  : parseArgs({
  options: {
    port: { type: "string" },
    host: { type: "string" },
    home: { type: "string" },
  },
});

const port = embedded?.port ?? Number(flags.port ?? process.env.PI_WEB_PORT ?? 8789);
const host = embedded?.embed.host ?? flags.host ?? process.env.PI_WEB_HOST ?? "127.0.0.1";
/** 웹 서버의 데이터(토큰·호스트 선택·SSH 호스트·텔레그램 토큰 암호화 키·올린 파일). Mate 홈(~/.pi-desktop-mate)과는 다르다 */
const dataDir = embedded?.dataDir ?? flags.home ?? process.env.PI_WEB_DATA ?? join(homedir(), ".pi-web", "mate");
const publicDir = embedded ? join(here, "public") : (process.env.PI_WEB_PUBLIC ?? join(here, "public"));

function version(): string {
  try {
    return String(JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}

configureShell({ name: "Pi Desktop Mate", version: version(), dataDir, appPath: here, packaged: true });
// 설치본처럼 번들 파일(mate-runner, mate-kit, pi-isolation)을 resources에서 찾게 한다
if (embedded) {
  // 한 프로세스에서는 process.resourcesPath를 앱마다 바꿀 수 없다. 번들 파일 위치를 이 앱 이름의 환경 변수로 알린다
  // PC 앱이 띄운 서버(원격 웹 접속)는 앱의 resources를 쓴다: 같은 PC의 데몬·실행기와 빌드가 같아야 서로 바꿔 띄우지 않는다
  const resources = process.env.PI_WEB_APP_RESOURCES || join(here, "resources");
  // 창 아이콘처럼 위치만 읽는 곳을 위해 비어 있으면 채워 둔다 (번들 파일은 아래 환경 변수로 찾는다)
  const proc = process as unknown as { resourcesPath?: string };
  proc.resourcesPath ??= resources;
  process.env.PI_DESKTOP_MATE_RUNNER = join(resources, "mate-runner", "mate-runner.mjs");
  process.env.PI_DESKTOP_MATE_KIT = join(resources, "mate-kit");
} else {
  (process as unknown as { resourcesPath: string }).resourcesPath = process.env.PI_WEB_RESOURCES ?? join(here, "resources");
}

// Mate main: ipcMain 처리기를 걸고, app.whenReady 뒤에 실행기에 붙는다 (없으면 띄운다)
await import("../main/web-main");

/**
 * Pi 설치·로그인은 Pi 작업 공간이 맡는다. 휴대폰에서는 같은 묶음의 Pi Web(pi-web, 8787)이 그 자리다.
 * "Pi 관리 열기"를 누르면 Pi Web 주소를 새 탭으로 연다.
 */
function piWebUrl(): string | undefined {
  try {
    return readFileSync(join(process.env.PI_WEB_HOME ?? join(homedir(), ".pi-web"), "data", "url"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function openPiWeb(): void {
  // 한 포트면 Pi Web은 같은 사이트의 첫 화면이다
  const url = embedded?.embed.mount ? "/" : piWebUrl();
  if (!url) throw new Error("Pi Web이 꺼져 있습니다. 서버(Termux·VM)에서 pi-web start를 실행한 뒤 다시 누르세요");
  hub.controlOne({ kind: "open", url });
}

appReady();
await app.whenReady();
hub.override(IpcChannels.openPiManager, () => openPiWeb());

const mount = embedded?.embed.mount;
const server = await startWebServer({
  app: "Pi Desktop Mate",
  version: version(),
  port,
  host,
  dataDir,
  publicDir,
  // 한 프로세스로 불려 왔으면 Pi Web 서버의 /mate/ 아래에 붙는다 (한 포트)
  ...(mount ? { mount: { ...mount, prefix: MOUNT_PREFIXES.mate } } : {}),
}).catch((error: Error) => {
  console.error(error.message);
  // 한 프로세스로 불려 왔으면 Pi Web은 그대로 두고 이 작업 공간만 빠진다
  if (embedded) throw error;
  process.exit(1);
});

console.log(`Pi Mate Web ${version()}`);
console.log(`브라우저로 여세요: ${server.url}`);

// 서버를 꺼도 실행기는 남아 임무를 돌린다. 연결기만 정리한다 (Mate의 will-quit과 같다)
function shutdown(): void {
  emitApp("before-quit");
  emitApp("will-quit");
  server.close();
  if (!embedded) process.exit(0);
}
onQuit(shutdown);
if (embedded) {
  // 신호와 끄기는 Pi Web 서버가 받아 함께 끈다
  // 한 포트면 같은 사이트의 경로 (화면이 지금 연 주소에 붙여 연다)
  embedded.embed.urls.mate = mount ? MOUNT_PREFIXES.mate : server.url;
  embedded.embed.shutdowns.push(shutdown);
} else {
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
