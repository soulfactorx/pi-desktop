import { execFile } from "node:child_process";
import { resolve } from "node:path";
import type { GitInfo } from "@pi-desktop/host-protocol";

/**
 * 작업 폴더의 git 저장소 정보 (세션 환경 창). git이 없거나 저장소 밖이면 undefined.
 * 읽기만 한다: rev-parse·status·log·remote. 원격 주소의 계정·토큰은 지운다.
 */
export async function gitInfo(cwd: string, git = "git"): Promise<GitInfo | undefined> {
  const run = (args: string[]) =>
    new Promise<string | undefined>((resolve) => {
      execFile(git, ["-c", "core.quotepath=false", ...args], { cwd, timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) =>
        resolve(error ? undefined : stdout.trim()),
      );
    });
  const top = await run(["rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir"]);
  if (!top) return undefined;
  const [root, gitDir, commonDir] = top.split(/\r?\n/);
  if (!root) return undefined;
  const [branch, head, subject, remote, status, counts] = await Promise.all([
    run(["symbolic-ref", "--quiet", "--short", "HEAD"]),
    run(["rev-parse", "--short", "HEAD"]),
    run(["log", "-1", "--format=%s"]),
    run(["remote", "get-url", "origin"]),
    run(["status", "--porcelain"]),
    run(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
  ]);
  const info: GitInfo = { root, changed: status ? status.split(/\r?\n/).filter(Boolean).length : 0 };
  if (branch) info.branch = branch;
  if (head) info.head = head;
  if (subject) info.subject = subject;
  if (remote) info.remote = redactRemote(remote);
  const m = counts?.match(/^(\d+)\s+(\d+)$/);
  if (m) {
    info.ahead = Number(m[1]);
    info.behind = Number(m[2]);
  }
  // 하위 폴더에서 물으면 한쪽은 상대 경로로 온다. 작업 폴더 기준으로 맞춰 비교한다
  if (gitDir && commonDir && resolve(cwd, gitDir) !== resolve(cwd, commonDir)) info.worktree = true;
  return info;
}

/** https://user:token@github.com/a/b → https://github.com/a/b */
export function redactRemote(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]+@/i, "$1");
}
