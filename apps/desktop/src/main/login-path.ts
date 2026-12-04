import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * macOS·Linux에서 Finder·Dock·메뉴로 띄운 앱은 셸 설정(.zshrc 등)을 읽지 않아 PATH가 /usr/bin:/bin:/usr/sbin:/sbin뿐이다.
 * 그러면 Homebrew·nvm 등으로 깐 node·npm을 찾지 못해, 데몬이 Electron의 node로 돌고 `pi update`가
 * "spawn npm ENOENT"로 실패한다 (이슈 #256). 로그인 셸이 쓰는 PATH를 한 번 읽어 앱의 PATH 앞에 붙인다.
 * 데몬·Pi·Mate 실행기는 이 PATH를 물려받는다.
 */

const START = "__PI_DESKTOP_PATH_START__";
const END = "__PI_DESKTOP_PATH_END__";

/** 셸이 읽지 못해도 흔히 node가 있는 곳 (있는 것만 더한다) */
export function commonBinDirs(home: string = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const dirs = [join(home, ".local", "bin"), join(home, ".volta", "bin"), join(home, ".local", "share", "pi-node", "current", "bin")];
  if (platform === "darwin") dirs.unshift("/opt/homebrew/bin", "/usr/local/bin");
  else dirs.unshift("/usr/local/bin");
  return dirs;
}

/** 지금 PATH에 셸의 PATH와 흔한 폴더를 더한다. 셸 것이 앞, 원래 것이 뒤, 겹치는 것은 한 번만 */
export function mergePath(current: string | undefined, shell: string | undefined, extras: readonly string[] = []): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of [...(shell ?? "").split(delimiter), ...(current ?? "").split(delimiter), ...extras]) {
    const dir = part.trim();
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out.join(delimiter);
}

/** 셸 출력에서 표시 사이의 PATH를 꺼낸다 (셸 설정이 다른 글을 찍어도 섞이지 않게) */
export function extractPath(stdout: string): string | undefined {
  const start = stdout.lastIndexOf(START);
  const end = stdout.lastIndexOf(END);
  if (start < 0 || end < start) return undefined;
  const value = stdout.slice(start + START.length, end).trim();
  return value || undefined;
}

function readShellPath(): Promise<string | undefined> {
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", `printf '%s%s%s' '${START}' "$PATH" '${END}'`],
      { timeout: 5_000, env: { ...process.env, DISABLE_AUTO_UPDATE: "true" }, windowsHide: true },
      (_error, stdout) => resolve(extractPath(String(stdout ?? ""))),
    );
  });
}

let pending: Promise<void> | undefined;

/** 앱이 뜰 때 한 번: 로그인 셸의 PATH를 앱 PATH에 붙인다. 여러 번 불러도 한 번만 한다 (Windows는 하지 않는다) */
export function ensureLoginPath(): Promise<void> {
  if (process.platform === "win32") return Promise.resolve();
  pending ??= readShellPath()
    .catch(() => undefined)
    .then((shellPath) => {
      const extras = commonBinDirs().filter((dir) => existsSync(dir));
      process.env.PATH = mergePath(process.env.PATH, shellPath, extras);
    });
  // 같은 프로세스에 불려 온 Agent·Mate 작업 공간도 기다릴 수 있게 알린다 (앱끼리 소스를 import하지 않는다)
  (globalThis as Record<symbol, unknown>)[Symbol.for("pi-desktop.login-path")] = pending;
  return pending;
}
