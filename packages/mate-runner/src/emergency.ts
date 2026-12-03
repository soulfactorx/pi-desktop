import { readFile, rm } from "node:fs/promises";
import type { MatePaths } from "./paths";
import { saveConfig, writeJsonAtomic } from "./store";

/**
 * 비상 정지 (docs/MATE-REMOTE-CONTROL.md). 누르면 Mate가 잠긴다:
 * - 도는 임무·대화의 Pi를 바로 끝내고, 기다리던 요청을 버린다
 * - PC 조작·개발 모드·휴대폰 고치기를 끈다 (풀어도 다시 켜야 한다)
 * - 잠긴 동안 자동 실행·대화·휴대폰 지시·버튼을 모두 거부한다
 * 잠금은 PC의 Mate 앱에서 "잠금 해제"를 직접 입력해야만 풀린다. 휴대폰(텔레그램)으로는 잠글 수만 있고 풀 수 없다
 * (휴대폰을 잃어버렸을 때 다른 사람이 풀지 못하게).
 */

import { UNLOCK_PHRASE, type EmergencyLock, type LockSource } from "./power-types";

export { UNLOCK_PHRASE, type EmergencyLock, type LockSource };

const SOURCE_NAMES: Record<LockSource, string> = { app: "Mate 앱", telegram: "휴대폰(텔레그램)", tray: "트레이 메뉴", chat: "Mate 대화" };

export function lockSourceName(by: LockSource): string {
  return SOURCE_NAMES[by] ?? by;
}

/** 잠겨 있으면 잠금 정보 */
export async function readLock(paths: MatePaths): Promise<EmergencyLock | undefined> {
  try {
    const raw = JSON.parse(await readFile(paths.lock, "utf8")) as Partial<EmergencyLock>;
    if (typeof raw.at !== "number") return { at: 0, by: "app" };
    return { at: raw.at, by: (raw.by && raw.by in SOURCE_NAMES ? raw.by : "app") as LockSource, ...(typeof raw.reason === "string" ? { reason: raw.reason } : {}) };
  } catch (error) {
    // 파일이 없으면 잠기지 않음. 읽을 수 없게 깨졌으면 안전하게 잠긴 것으로 본다
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : { at: 0, by: "app", reason: "잠금 파일을 읽지 못했습니다" };
  }
}

/** 잠그고 위험한 기능을 끈다 (이미 잠겨 있으면 처음 잠금을 그대로 둔다) */
export async function writeLock(paths: MatePaths, by: LockSource, now: number, reason?: string): Promise<EmergencyLock> {
  const existing = await readLock(paths);
  if (existing) return existing;
  const lock: EmergencyLock = { at: now, by, ...(reason ? { reason } : {}) };
  await writeJsonAtomic(paths.lock, lock);
  await saveConfig(paths, { power: { pcControl: false, devCommands: false }, telegram: { allowFix: false } }).catch(() => undefined);
  return lock;
}

export async function clearLock(paths: MatePaths, phrase: string): Promise<void> {
  if (phrase.trim() !== UNLOCK_PHRASE) throw new Error(`풀려면 "${UNLOCK_PHRASE}"를 그대로 입력하세요`);
  await rm(paths.lock, { force: true });
}

export function lockMessage(lock: EmergencyLock): string {
  const when = lock.at ? new Date(lock.at).toLocaleString() : "";
  return `🔒 Mate는 비상 정지로 잠겨 있어요${when ? ` (${when}, ${lockSourceName(lock.by)})` : ""}. 아무것도 실행하지 않아요. PC의 Mate 앱에서 직접 잠금을 해제해야 다시 쓸 수 있어요.`;
}
