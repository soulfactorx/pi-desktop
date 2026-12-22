import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * act 단계에서 write·edit가 쓰려는 경로가 작업 공간(git worktree) 안인지 판정한다 (설계 DESIGN-MATE.md §4).
 *
 * - Pi가 그 경로로 열 수 있는 곳을 모두 검사하고, 하나라도 밖이면 막는다 (`spellings`).
 * - `~`로 시작하면(홈 폴더) 막는다.
 * - `.git` 안은 막는다 (저장소 메타데이터를 바꾸지 못하게).
 * - 링크를 따라 밖으로 나가지 못하게, 이미 있는 가장 가까운 상위 경로의 실제 위치로 검사한다.
 */
export function writeScopeError(rawPath: string, cwd: string, root: string): string | undefined {
  if (!rawPath.trim().replace(/^@/, "")) return "경로가 비었습니다";
  let paths: string[];
  try {
    paths = spellings(rawPath);
  } catch {
    return "잘못된 file:// 경로입니다";
  }
  for (const path of paths) {
    const error = pathError(path, cwd, root);
    if (error) return error;
  }
  return undefined;
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * Pi가 이 경로로 열 수 있는 표기들. 설치된 Pi의 버전을 모르므로 모두 본다.
 * - 1.11.0부터 앞의 `@`와 유니코드 공백을 그대로 둔다. 그 전에는 `@`를 떼고 공백을 바꿨다
 * - `file://` 주소는 푼 경로로 연다
 * - edit는 적은 이름이 없으면 macOS식 이름(AM/PM 앞 좁은 공백, NFD, 둥근 따옴표)도 찾는다
 */
function spellings(rawPath: string): string[] {
  const written = [rawPath, rawPath.trim(), rawPath.trim().replace(/^@/, "")];
  const spaced = [...written, ...written.map((p) => p.replace(UNICODE_SPACES, " "))];
  const opened = spaced.map((p) => (/^file:\/\//i.test(p) ? fileURLToPath(p) : p));
  const plain = [...opened, ...opened.map((p) => p.replace(UNICODE_SPACES, " "))];
  const variants = plain.flatMap((p) => {
    const nfd = p.normalize("NFD");
    return [p, p.replace(/ (AM|PM)\./gi, "\u202F$1."), nfd, p.replace(/'/g, "\u2019"), nfd.replace(/'/g, "\u2019")];
  });
  return [...new Set(variants)];
}

function pathError(path: string, cwd: string, root: string): string | undefined {
  if (path.startsWith("~")) return "작업 공간 밖(홈 폴더)에는 쓸 수 없습니다";
  const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  const realRoot = realOrSelf(root);
  if (!inside(target, resolve(root)) && !inside(target, realRoot)) return "작업 공간 밖에는 쓸 수 없습니다";
  const rel = relative(resolve(root), target);
  if (rel.split(/[\\/]/).some((part) => part.toLowerCase() === ".git")) return ".git 안에는 쓸 수 없습니다";
  // 링크 탈출 검사: 존재하는 가장 가까운 경로의 실제 위치가 작업 공간 안이어야 한다.
  // 끊어진 링크도 "있는 것"으로 본다 (그 링크로 쓰면 가리키는 곳에 파일이 생긴다)
  let probe = target;
  while (!entryExists(probe) && dirname(probe) !== probe) probe = dirname(probe);
  let real: string;
  try {
    real = realpathSync.native(probe);
  } catch {
    return "어디를 가리키는지 알 수 없는 링크로는 쓸 수 없습니다";
  }
  if (!inside(real, realRoot)) return "작업 공간 밖을 가리키는 링크로는 쓸 수 없습니다";
  return undefined;
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function realOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function inside(child: string, parent: string): boolean {
  const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const c = norm(child);
  const p = norm(parent.endsWith(sep) ? parent.slice(0, -1) : parent);
  return c === p || c.startsWith(p + sep);
}
