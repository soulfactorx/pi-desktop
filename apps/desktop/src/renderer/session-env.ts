import type { InheritInfo } from "@pi-desktop/host-protocol/messages";
import type { ChatItem } from "./chat-state";

/**
 * 세션 환경 창(SessionEnvPanel)의 순수 함수: 이 세션이 다룬 파일, 경로 줄이기, 상속 설명.
 */

export type FileAction = "read" | "edit" | "write";

export interface TouchedFile {
  /** 툴에 넘긴 그대로의 경로 */
  path: string;
  /** 작업 폴더 기준으로 줄인 경로 (밖이면 그대로) */
  shown: string;
  actions: FileAction[];
  /** 몇 번 다뤘는지 */
  count: number;
  /** 마지막으로 다룬 순서 (클수록 최근) */
  last: number;
}

/** Pi 내장 툴과 흔한 확장 툴 이름 → 동작 */
const TOOL_ACTION: Record<string, FileAction> = {
  read: "read",
  edit: "edit",
  multi_edit: "edit",
  write: "write",
};

function argPath(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const a = args as Record<string, unknown>;
  const p = a.path ?? a.file_path ?? a.filePath;
  return typeof p === "string" && p.trim() ? p.trim() : undefined;
}

/**
 * 대화의 툴 호출에서 이 세션이 읽고 고치고 만든 파일을 모은다 (최근 것부터).
 * bash로 만진 파일은 명령을 해석할 수 없어 넣지 않는다.
 */
export function touchedFiles(items: readonly ChatItem[], cwd: string): TouchedFile[] {
  const map = new Map<string, TouchedFile>();
  let order = 0;
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const action = TOOL_ACTION[item.toolName];
    const path = action ? argPath(item.args) : undefined;
    if (!action || !path || item.status === "error") continue;
    const key = normPath(absolute(path, cwd));
    const entry = map.get(key) ?? { path, shown: relativeTo(path, cwd), actions: [], count: 0, last: 0 };
    if (!entry.actions.includes(action)) entry.actions.push(action);
    entry.count += 1;
    entry.last = ++order;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => b.last - a.last);
}

function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isAbsolute(p: string): boolean {
  return p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(p);
}

function absolute(p: string, cwd: string): string {
  if (isAbsolute(p)) return p;
  return `${normPath(cwd)}/${p.replace(/^\.\//, "")}`;
}

/** 작업 폴더 안이면 "./"를 뗀 상대 경로, 아니면 그대로 */
export function relativeTo(path: string, cwd: string): string {
  if (!isAbsolute(path)) return path.replace(/^\.\//, "");
  const p = normPath(path);
  const base = normPath(cwd);
  const same = (a: string, b: string) => (/^[A-Za-z]:/.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (p.length > base.length && same(p.slice(0, base.length), base) && p[base.length] === "/") return p.slice(base.length + 1);
  return path;
}

export const ACTION_LABEL: Record<FileAction, string> = { read: "읽음", edit: "고침", write: "만듦" };

/** 상속 상태 한 줄 요약 */
export function inheritSummary(info: InheritInfo): string {
  if (info.mode === "own") return "이 폴더의 리소스만 씁니다 (하위 전용)";
  const used = info.sources.filter((s) => s.status === "used");
  const count = used.reduce((n, s) => n + s.skills.length + s.prompts.length + s.extensions.length, 0);
  if (used.length === 0) {
    if (info.sources.some((s) => s.status === "untrusted")) return "상위 폴더에 리소스가 있지만 신뢰하지 않은 폴더라 물려받지 않습니다";
    return "물려받을 상위 폴더 리소스가 없습니다";
  }
  return `상위 폴더 ${used.length}곳에서 ${count}개를 물려받습니다${info.ownConfig ? " (상속 + 이 폴더)" : ""}`;
}
