import { createReadStream, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { readdir, readFile, stat } from "node:fs/promises";
import type { PiLocation, SessionHistoryParams, StoredReadResult, StoredSession } from "@pi-desktop/host-protocol";
import { daemonTunables } from "./tunables";

/**
 * 설치된 Pi의 SDK를 동적으로 불러와 쓴다 (설계 §2 "SDK는 메타데이터 조회에만").
 *
 * Host Agent 번들에 Pi를 넣지 않으므로, 실행 시점에 그 호스트에 설치된 Pi 패키지에서 import한다.
 * 그래서 Pi가 업데이트되어 세션 저장 방식이 바뀌어도 그 버전의 코드가 그대로 처리한다.
 * 여기서 쓰는 SDK 표면은 최소한으로 둔다: SessionManager.list / listAll, 세션 파일 해석용 순수 함수.
 */

/** 이 파일이 쓰는 Pi SDK의 일부 (타입은 Pi의 SessionInfo에서 필요한 필드만) */
interface PiSessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
}

interface PiSdk {
  /** 세션 JSONL 내용을 항목 배열로 (첫 항목은 헤더) */
  parseSessionEntries(content: string): Array<Record<string, unknown>>;
  /** 예전 형식 항목을 현재 형식으로 (메모리 안에서만 바꾼다) */
  migrateSessionEntries(entries: Array<Record<string, unknown>>): void;
  /** 항목들에서 현재 갈래의 모델 컨텍스트(메시지)를 만든다 */
  buildSessionContext(
    entries: Array<Record<string, unknown>>,
    leafId?: string | null,
  ): { messages: unknown[]; model: { provider: string; modelId: string } | null };
  SessionManager: {
    list(cwd: string, sessionDir?: string): Promise<PiSessionInfo[]>;
    listAll(sessionDir?: string): Promise<PiSessionInfo[]>;
  };
}

const loaded = new Map<string, Promise<PiSdk>>();

/**
 * SDK 진입점. 한데 묶인 `dist/bundle/index.js`가 있으면 그것을 쓴다 (내보내는 것은 `dist/index.js`와 같다).
 * `dist/index.js`는 파일 1,600여 개를 읽어, 파일마다 검사하는 보안 프로그램이 있는 PC에서 처음에 15초까지 걸렸다 (묶음은 25개, 1초).
 */
export function sdkEntry(packageDir: string): string {
  const bundled = join(packageDir, "dist", "bundle", "index.js");
  return existsSync(bundled) ? bundled : plainEntry(packageDir);
}

const plainEntry = (packageDir: string) => join(packageDir, "dist", "index.js");

/** 묶음을 읽지 못하면(파일이 빠지거나 막힘) 묶지 않은 것으로 다시 해 본다 */
async function importSdk(packageDir: string): Promise<PiSdk> {
  const entry = sdkEntry(packageDir);
  const plain = plainEntry(packageDir);
  try {
    return (await import(pathToFileURL(entry).href)) as PiSdk;
  } catch (error) {
    if (entry === plain) throw error;
    return (await import(pathToFileURL(plain).href)) as PiSdk;
  }
}

/** 설치된 Pi의 SDK를 불러온다. 같은 설치본은 한 번만 불러온다. */
export function loadPiSdk(pi: PiLocation): Promise<PiSdk> {
  let sdk = loaded.get(pi.packageDir);
  if (!sdk) {
    sdk = importSdk(pi.packageDir).catch((error: unknown) => {
      loaded.delete(pi.packageDir);
      const message = error instanceof Error ? error.message : String(error);
      // 설치본에서 파일이 빠진 경우 (백신이 설치 중 파일을 막거나, 설치가 중간에 끊김). CLI 번들은 돌아도 SDK는 못 읽는다
      const broken = /Cannot find module|ERR_MODULE_NOT_FOUND/.test(message);
      throw new Error(
        broken
          ? `Pi 설치본에서 파일이 빠져 있어 Pi SDK를 불러오지 못했습니다 (${pi.version}). Pi 관리에서 Pi를 다시 설치하세요 (회사 백신이 설치 중 파일을 막았을 수 있습니다): ${message}`
          : `Pi SDK를 불러오지 못했습니다 (${pi.version}): ${message}`,
      );
    });
    loaded.set(pi.packageDir, sdk);
  }
  return sdk;
}

// 목록 기본 개수와 첫 질문 길이는 설정으로 꺼냈다 (daemon.sessionListLimit·firstMessageChars)

/** Pi가 저장한 세션 목록. 최근 수정 순. */
export async function listStoredSessions(sdk: PiSdk, params: SessionHistoryParams): Promise<StoredSession[]> {
  const infos = params.cwd
    ? await sdk.SessionManager.list(params.cwd, params.sessionDir)
    : await sdk.SessionManager.listAll(params.sessionDir);
  const sessions = infos
    .map((info) => toStoredSession(info))
    .sort((a, b) => b.modified - a.modified)
    .slice(0, params.limit ?? daemonTunables().num("daemon.sessionListLimit"));
  await markMissingCwds(sessions);
  return sessions;
}

/**
 * Pi SDK를 못 불러올 때(설치본에서 파일이 빠짐 등) 세션 파일을 직접 읽어 목록을 만든다.
 * Pi의 SessionManager.list·listAll(1.7.0)과 같은 규칙으로 읽는다: 첫 줄이 session 헤더, 이름은 마지막 session_info,
 * 첫 질문은 첫 user 메시지의 글, 수정 시각은 마지막 user·assistant 메시지 시각. 기록이 보이는 것이 목적이라 대략 같으면 된다
 */
export async function listStoredSessionsFromFiles(params: SessionHistoryParams, env: NodeJS.ProcessEnv = process.env): Promise<StoredSession[]> {
  const agentDir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const root = params.sessionDir || env.PI_CODING_AGENT_SESSION_DIR || join(agentDir, "sessions");
  let files: string[] = [];
  if (params.cwd && !params.sessionDir) {
    const safe = `--${resolve(params.cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    files = await jsonlFiles(join(root, safe));
  } else if (params.sessionDir) {
    files = await jsonlFiles(root);
  } else {
    const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) if (d.isDirectory()) files.push(...(await jsonlFiles(join(root, d.name))));
  }
  const infos = (await Promise.all(files.map((f) => sessionInfoFromFile(f)))).filter((i): i is PiSessionInfo => i !== undefined);
  const wanted = params.cwd && params.sessionDir ? resolve(params.cwd) : undefined;
  const sessions = infos
    .filter((i) => !wanted || resolve(i.cwd) === wanted)
    .map((info) => toStoredSession(info))
    .sort((a, b) => b.modified - a.modified)
    .slice(0, params.limit ?? daemonTunables().num("daemon.sessionListLimit"));
  await markMissingCwds(sessions);
  return sessions;
}

async function jsonlFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
}

async function sessionInfoFromFile(path: string): Promise<PiSessionInfo | undefined> {
  const stream = createReadStream(path, { encoding: "utf8" });
  try {
    let header: Record<string, unknown> | undefined;
    let name: string | undefined;
    let messageCount = 0;
    let firstMessage = "";
    let last = 0;
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!header) {
        if (entry.type !== "session") return undefined;
        header = entry;
        continue;
      }
      if (entry.type === "session_info") name = typeof entry.name === "string" ? entry.name.trim() || undefined : undefined;
      if (entry.type !== "message") continue;
      messageCount++;
      const message = entry.message as { role?: unknown; content?: unknown; timestamp?: unknown } | undefined;
      if (message?.role !== "user" && message?.role !== "assistant") continue;
      const at = typeof message.timestamp === "number" ? message.timestamp : new Date(String(entry.timestamp)).getTime();
      if (!Number.isNaN(at)) last = Math.max(last, at);
      const text =
        typeof message.content === "string"
          ? message.content
          : Array.isArray(message.content)
            ? (message.content as Array<{ type?: unknown; text?: unknown }>).filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join(" ")
            : "";
      if (!firstMessage && message.role === "user" && text) firstMessage = text;
    }
    if (!header) return undefined;
    const created = new Date(String(header.timestamp));
    return {
      path,
      id: String(header.id ?? ""),
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      ...(name ? { name } : {}),
      ...(typeof header.parentSession === "string" ? { parentSessionPath: header.parentSession } : {}),
      created,
      modified: last > 0 ? new Date(last) : Number.isNaN(created.getTime()) ? (await stat(path)).mtime : created,
      messageCount,
      firstMessage: firstMessage || "(no messages)",
    };
  } catch {
    return undefined;
  } finally {
    stream.destroy();
  }
}

/**
 * 작업 폴더가 지워진 세션에 cwdMissing을 붙인다. Pi는 이런 세션을 그대로 열지 못하므로
 * 화면이 미리 알고 다른 열기 방법을 고르게 한다 (예: WSL을 다시 시작해 비워진 /tmp의 세션).
 * 같은 폴더의 세션이 많으므로 폴더마다 한 번만 확인한다.
 */
async function markMissingCwds(sessions: StoredSession[]): Promise<void> {
  const cwds = [...new Set(sessions.map((s) => s.cwd).filter(Boolean))];
  const missing = new Set<string>();
  await Promise.all(
    cwds.map(async (cwd) => {
      const info = await stat(cwd).catch(() => undefined);
      if (!info?.isDirectory()) missing.add(cwd);
    }),
  );
  for (const session of sessions) if (missing.has(session.cwd)) session.cwdMissing = true;
}

function toStoredSession(info: PiSessionInfo): StoredSession {
  const session: StoredSession = {
    path: info.path,
    id: info.id,
    cwd: info.cwd,
    created: toMs(info.created),
    modified: toMs(info.modified),
    messageCount: info.messageCount,
    firstMessage: (info.firstMessage ?? "").slice(0, daemonTunables().num("daemon.firstMessageChars")),
  };
  if (info.name) session.name = info.name;
  if (info.parentSessionPath) session.parentSessionPath = info.parentSessionPath;
  return session;
}

function toMs(value: Date | string | number): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * 저장된 세션 파일을 읽어 현재 갈래의 대화를 만든다. **파일에는 절대 쓰지 않는다.**
 *
 * 다른 프로그램(TUI 등)이 쓰고 있는 파일일 수 있어 SessionManager.open(마이그레이션 등으로 파일을 다시 쓸 수
 * 있음)은 쓰지 않고, 내용을 직접 읽어 SDK의 순수 함수로만 해석한다.
 * 상대가 마지막 줄을 쓰는 중이면 그 줄은 잘려 있을 수 있으므로 마지막 줄바꿈까지만 해석한다.
 * 세션은 항목을 뒤에 덧붙이는 트리라서, 마지막으로 덧붙은 항목이 현재 위치(leaf)다.
 */
export async function readStoredSession(sdk: PiSdk, path: string): Promise<StoredReadResult> {
  const [raw, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
  const complete = raw.slice(0, raw.lastIndexOf("\n") + 1);
  const entries = sdk.parseSessionEntries(complete);
  sdk.migrateSessionEntries(entries);
  const body = entries.filter((entry) => entry.type !== "session");
  const leaf = body.at(-1);
  const leafId = typeof leaf?.id === "string" ? leaf.id : null;
  const context = sdk.buildSessionContext(body, leafId);
  return {
    path,
    messages: context.messages,
    leafId,
    model: context.model,
    size: info.size,
    modified: info.mtimeMs,
  };
}
