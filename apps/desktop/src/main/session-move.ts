import { open, readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  Methods,
  type SessionExportOptions,
  type SessionExportResult,
  type SessionImportInspectResult,
  type SessionImportResult,
} from "@pi-desktop/host-protocol";

/**
 * 세션 옮기기의 앱 쪽 (host-agent/session-transfer.ts). 묶음은 데몬(그 호스트)이 만들고 풀며,
 * 앱은 저장·열기 대화상자를 띄우고 이 PC의 파일과 데몬 사이에서 조각(1MB, base64)으로 옮긴다.
 * SSH·WSL 호스트의 세션도 이 PC의 파일로 내보내고 가져올 수 있다.
 */

export interface Requester {
  request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

export interface SessionMoveDeps {
  /** 저장할 곳을 고른다 (취소면 undefined). 없는 셸(웹)은 undefined */
  saveBundle?: (suggestedName: string) => Promise<string | undefined>;
  /** 가져올 파일을 고른다 */
  openBundle?: () => Promise<string | undefined>;
}

const CHUNK = 1024 * 1024;
const LONG = 15 * 60_000;
const NOT_HERE = "세션 옮기기는 데스크톱 앱에서 씁니다 (휴대폰 웹은 아직 지원하지 않습니다)";

export async function exportToFile(
  conn: Requester,
  deps: SessionMoveDeps,
  options: SessionExportOptions,
  suggestedName: string,
): Promise<{ path: string; result: Omit<SessionExportResult, "id"> } | undefined> {
  if (!deps.saveBundle) throw new Error(NOT_HERE);
  // 무거운 일을 하기 전에 저장할 곳부터 묻는다 (취소하면 아무것도 하지 않는다)
  const path = await deps.saveBundle(suggestedName);
  if (!path) return undefined;
  const built = await conn.request<SessionExportResult>(Methods.sessionExport, options, LONG);
  const handle = await open(path, "w");
  try {
    for (let offset = 0; offset < built.size; ) {
      const chunk = await conn.request<{ data: string; done: boolean }>(Methods.transferRead, { id: built.id, offset, length: CHUNK }, LONG);
      const data = Buffer.from(chunk.data, "base64");
      if (data.length === 0) throw new Error("세션 파일을 받다가 멈췄습니다");
      await handle.write(data, 0, data.length, offset);
      offset += data.length;
    }
  } finally {
    await handle.close();
    await conn.request(Methods.transferDiscard, { id: built.id }).catch(() => undefined);
  }
  const { id: _id, ...result } = built;
  return { path, result };
}

export interface OpenedBundle {
  id: string;
  fileName: string;
  inspect: SessionImportInspectResult;
}

/** 이 PC의 .pisession 파일을 골라 데몬에 보내고 요약을 받는다 */
export async function openBundle(conn: Requester, deps: SessionMoveDeps): Promise<OpenedBundle | undefined> {
  if (!deps.openBundle) throw new Error(NOT_HERE);
  const path = await deps.openBundle();
  if (!path) return undefined;
  const info = await stat(path);
  if (info.size > 310 * 1024 * 1024) throw new Error("세션 파일이 너무 큽니다");
  const data = await readFile(path);
  const { id } = await conn.request<{ id: string }>(Methods.transferBegin, { size: data.length });
  for (let offset = 0; offset < data.length; offset += CHUNK) {
    await conn.request(Methods.transferWrite, { id, offset, data: data.subarray(offset, offset + CHUNK).toString("base64") }, LONG);
  }
  const inspect = await conn.request<SessionImportInspectResult>(Methods.sessionImportInspect, { id }, LONG);
  return { id, fileName: basename(path), inspect };
}

export function inspectBundle(conn: Requester, id: string, password?: string): Promise<SessionImportInspectResult> {
  return conn.request<SessionImportInspectResult>(Methods.sessionImportInspect, { id, ...(password ? { password } : {}) }, LONG);
}

export function importOpened(conn: Requester, id: string, targetDir: string, password?: string): Promise<SessionImportResult> {
  return conn.request<SessionImportResult>(Methods.sessionImport, { id, targetDir, ...(password ? { password } : {}) }, LONG);
}
