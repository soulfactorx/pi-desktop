import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ensureLoginPath } from "./login-path";

const execFileAsync = promisify(execFile);

/** Pi가 요구하는 가장 낮은 Node 버전 (22.19) */
const MIN_NODE: [number, number] = [22, 19];

/** `node --version` 출력이 Pi가 도는 버전인지 본다 */
export function isSupportedNodeVersion(output: string): boolean {
  const match = /^v?(\d+)\.(\d+)\./.exec(output.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/**
 * Windows에서 확인을 마친 node를 다음 실행에도 기억하는 파일. 사내 보안 프로그램이 있는 PC에서는
 * `node --version` 한 번에 1초가 걸려, 앱을 켤 때마다 다시 띄우지 않는다. node를 바꾸면(크기·시각이 다르면) 다시 확인한다.
 * 다른 OS는 파일이 그대로여도 라이브러리가 바뀌어 깨질 수 있어(Homebrew) 기억하지 않는다.
 */
export interface NodeProbeOptions {
  cacheFile?: string;
  run?: (command: string) => Promise<string>;
}

const defaultCacheFile = () =>
  process.platform === "win32" ? join(process.env.PI_DESKTOP_HOME || join(homedir(), ".pi-desktop"), "node-check.json") : undefined;

const nodeVersion = async (command: string) => (await execFileAsync(command, ["--version"], { timeout: 10_000, windowsHide: true })).stdout;

/** node가 실행되고 Pi가 도는 버전인지. 같은 파일을 전에 확인했으면 띄우지 않는다 */
export async function checkNode(command: string, options: NodeProbeOptions = {}): Promise<boolean> {
  const cacheFile = options.cacheFile ?? defaultCacheFile();
  const key = cacheFile
    ? await stat(command).then(
        (s) => `${command}|${s.size}|${s.mtimeMs}`,
        () => undefined,
      )
    : undefined;
  if (cacheFile && key) {
    const saved = await readFile(cacheFile, "utf8")
      .then((text) => (JSON.parse(text) as { ok?: unknown } | null)?.ok)
      .catch(() => undefined);
    if (saved === key) return true;
  }
  let ok = false;
  try {
    ok = isSupportedNodeVersion(await (options.run ?? nodeVersion)(command));
  } catch {
    return false;
  }
  if (ok && cacheFile && key) {
    await mkdir(join(cacheFile, ".."), { recursive: true })
      .then(() => writeFile(cacheFile, JSON.stringify({ ok: key }), "utf8"))
      .catch(() => undefined); // 적지 못하면 다음에 다시 확인한다
  }
  return ok;
}

/** PATH에서 처음 나오는 node. Windows는 `where`를 띄우지 않고 폴더를 직접 본다 */
export async function findNode(path: string | undefined = process.env.PATH, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (platform === "win32") {
    for (const part of (path ?? "").split(";")) {
      const dir = part.trim().replace(/^"|"$/g, "");
      if (!dir) continue;
      const file = join(dir, "node.exe");
      if (await stat(file).then((s) => s.isFile(), () => false)) return file;
    }
    return undefined;
  }
  const { stdout } = await execFileAsync("which", ["node"], { timeout: 5_000, windowsHide: true });
  return stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim();
}

const usableNodes = new Map<string, Promise<boolean>>();

/**
 * 찾은 node가 실제로 실행되는지 본다. Homebrew로 라이브러리만 올라가 깨진 node(dyld "Library not loaded")나
 * 너무 낮은 버전을 고르면 Host Agent·실행기가 뜨지 못하므로, 그때는 Electron의 Node를 쓴다.
 * 성공한 경로만 기억한다 (실패는 사용자가 고칠 수 있으므로 다음에 다시 본다).
 */
export function probeNode(command: string): Promise<boolean> {
  const known = usableNodes.get(command);
  if (known) return known;
  const probe = checkNode(command);
  usableNodes.set(command, probe);
  void probe.then((ok) => {
    if (!ok) usableNodes.delete(command);
  });
  return probe;
}

export interface NodeRuntime {
  /** 실행 파일 경로 */
  command: string;
  /** 이 런타임으로 실행할 때 추가할 환경 변수 */
  env: Record<string, string>;
  /** 어디서 찾았는지 (UI 표시용) */
  source: "system" | "electron";
}

/**
 * Host Agent(와 그 아래 Pi)를 실행할 Node를 고른다.
 *
 * Pi는 사용자가 설치한 시스템 Node(22.19 이상)에서 돌도록 만들어졌으므로 시스템 node를 우선한다.
 * 찾지 못했거나 실행되지 않으면(깨진 설치·낮은 버전) Electron 실행 파일을 Node 모드(ELECTRON_RUN_AS_NODE)로 쓴다.
 */
export async function resolveNodeRuntime(): Promise<NodeRuntime> {
  // Finder로 띄운 macOS 앱은 PATH가 짧아 Homebrew·nvm의 node를 못 찾는다 (login-path.ts, 이슈 #256)
  await ensureLoginPath();
  try {
    const first = await findNode();
    if (first && (await probeNode(first))) return { command: first, env: {}, source: "system" };
  } catch {
    // 아래 대체 경로로 진행
  }
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" }, source: "electron" };
}
