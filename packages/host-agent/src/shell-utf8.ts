import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentHome } from "./paths";

/**
 * Windows에서 Pi의 bash 툴·`!` 명령 출력의 한글이 깨지지 않게 한다.
 *
 * Pi는 Windows에서 명령을 Git Bash로 돌리고 출력을 UTF-8로 읽는다. 그런데 Windows 프로그램(ipconfig, cmd의 dir,
 * powershell, python 등)은 출력이 파이프일 때 한국어 코드 페이지(CP949)로 내보내서 한글이 깨진다.
 * Pi를 띄울 때만 아래 환경을 더한다 (사용자의 Pi 설정·터미널은 건드리지 않는다):
 * - BASH_ENV: 명령마다 먼저 읽는 파일. 콘솔 코드 페이지를 UTF-8(65001)로 바꾼다 (chcp). 사용자가 둔 BASH_ENV도 이어서 읽는다
 * - PYTHONUTF8·PYTHONIOENCODING: 파이썬 출력을 UTF-8로
 * - git core.quotepath=false: 한글 파일 이름을 \354\225… 대신 그대로
 * 이미 정한 값은 그대로 두고, PI_DESKTOP_NO_UTF8=1이면 아무것도 더하지 않는다.
 */

export const BASH_ENV_FILE = "bash-utf8.sh";

export const BASH_ENV_SCRIPT = [
  "# Pi Desktop이 만든 파일 (지워도 다시 만든다). Windows에서 Pi가 실행하는 명령의 한글 출력이 깨지지 않게",
  "# 콘솔 코드 페이지를 UTF-8로 둔다. 사용자가 둔 BASH_ENV가 있으면 이어서 읽는다.",
  "chcp.com 65001 >/dev/null 2>&1",
  'if [ -n "${PI_DESKTOP_USER_BASH_ENV:-}" ] && [ -f "$PI_DESKTOP_USER_BASH_ENV" ]; then . "$PI_DESKTOP_USER_BASH_ENV"; fi',
  "",
].join("\n");

/** Pi를 띄울 때 더할 환경 변수 (Windows만). writeScript는 BASH_ENV 파일을 쓰고 그 경로를 돌려준다 */
export function utf8ShellEnv(
  base: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  writeScript: () => string | undefined = writeBashEnvScript,
): Record<string, string> {
  if (platform !== "win32" || base.PI_DESKTOP_NO_UTF8) return {};
  const extra: Record<string, string> = {};
  if (!base.PYTHONUTF8) extra.PYTHONUTF8 = "1";
  if (!base.PYTHONIOENCODING) extra.PYTHONIOENCODING = "utf-8";
  if (!base.GIT_CONFIG_COUNT) {
    extra.GIT_CONFIG_COUNT = "1";
    extra.GIT_CONFIG_KEY_0 = "core.quotepath";
    extra.GIT_CONFIG_VALUE_0 = "false";
  }
  const script = writeScript();
  if (script && base.BASH_ENV !== script) {
    if (base.BASH_ENV) extra.PI_DESKTOP_USER_BASH_ENV = base.BASH_ENV;
    extra.BASH_ENV = script;
  }
  return extra;
}

let written: string | undefined;

/** ~/.pi-desktop/bash-utf8.sh를 (내용이 다를 때만) 쓰고, Git Bash가 읽을 수 있게 /로 적은 경로를 돌려준다 */
export function writeBashEnvScript(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (written) return written;
  try {
    const dir = agentHome(env);
    const file = join(dir, BASH_ENV_FILE);
    let current = "";
    try {
      current = readFileSync(file, "utf8");
    } catch {
      // 처음
    }
    if (current !== BASH_ENV_SCRIPT) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, BASH_ENV_SCRIPT);
    }
    written = file.replace(/\\/g, "/");
    return written;
  } catch {
    return undefined;
  }
}
