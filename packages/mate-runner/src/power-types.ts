/** PC 원격 작업·비상 정지의 화면용 타입 (docs/MATE-REMOTE-CONTROL.md). 앱 화면이 Node 모듈 없이 쓴다 */

export type LockSource = "app" | "telegram" | "tray" | "chat";

export interface EmergencyLock {
  at: number;
  by: LockSource;
  reason?: string;
}

/** 잠금 해제의 확인 글. 앱에서 이 글을 그대로 입력해야 풀린다 */
export const UNLOCK_PHRASE = "잠금 해제";

export type PcShell = "powershell" | "cmd" | "bash";

export interface PcCommandRecord {
  at: number;
  command: string;
  shell: PcShell;
  source: string;
  reason?: string;
  /** asked: 승인을 물음, ran: 실행함, denied: 거절, blocked: 꺼져 있거나 잠겨 실행하지 않음, expired: 시간이 지나 실행하지 않음 */
  status: "asked" | "ran" | "denied" | "blocked" | "expired";
  exitCode?: number | null;
  durationMs?: number;
  output?: string;
}
