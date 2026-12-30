import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SessionPruneRemove } from "@pi-desktop/host-protocol";

/**
 * 대화의 일부 지우기 (이슈 #278, #279).
 *
 * Pi의 세션 파일은 덧붙이기만 하는 트리라 지난 대화를 지우는 명령이 없다. 그래서 남길 항목만 담은 새 세션 파일을
 * 만들고, 데몬이 Pi를 그 파일로 옮긴 뒤(switch_session) 원래 파일을 휴지통으로 보낸다. 원래 파일은 고치지 않는다.
 *
 * - turn: 질문 하나와 그 답(다음 질문 앞까지). 뒤의 대화는 앞에 이어 붙인다
 * - from: 이 질문부터 뒤를 모두. 지금 위치가 그 안이면 질문 직전으로 돌아간다
 * - others: 지금 이어지는 대화만 남기고 다른 분기를 모두
 *
 * 세션이 길 수 있어 재귀 없이 돈다.
 */

export type SessionEntry = Record<string, unknown> & { id: string; type: string; parentId: string | null };

export interface PruneResult {
  /** 새 파일에 쓸 순서 (부모가 먼저, 지금 위치가 마지막). Pi는 마지막 항목을 지금 위치로 읽는다 */
  entries: SessionEntry[];
  /** 지운 질문 수 */
  questions: number;
}

function roleOf(entry: SessionEntry | undefined): string | undefined {
  if (entry?.type !== "message") return undefined;
  const role = (entry.message as { role?: unknown } | undefined)?.role;
  return typeof role === "string" ? role : undefined;
}

export const isQuestion = (entry: SessionEntry | undefined): boolean => roleOf(entry) === "user";

/** 답에 딸린 항목인가. 모델·이름·시스템 프롬프트·요약·사용량 기록은 대화가 아니므로 남긴다 */
function isAnswerPart(entry: SessionEntry): boolean {
  if (entry.type === "custom_message") return true;
  return entry.type === "message" && roleOf(entry) !== "system" && !isQuestion(entry);
}

export function pruneEntries(all: SessionEntry[], leafId: string | null, remove: SessionPruneRemove): PruneResult {
  const byId = new Map(all.map((e) => [e.id, e]));
  const childrenOf = new Map<string | null, SessionEntry[]>();
  const parentOf = (e: SessionEntry) => (e.parentId && e.parentId !== e.id && byId.has(e.parentId) ? e.parentId : null);
  for (const entry of all) {
    const parent = parentOf(entry);
    const list = childrenOf.get(parent);
    if (list) list.push(entry);
    else childrenOf.set(parent, [entry]);
  }
  const path = new Set<string>();
  for (let at = leafId ? byId.get(leafId) : undefined; at && !path.has(at.id); ) {
    path.add(at.id);
    const parent = parentOf(at);
    at = parent ? byId.get(parent) : undefined;
  }

  const removed = new Set<string>();
  if (remove.kind === "others") {
    for (const entry of all) if (!path.has(entry.id)) removed.add(entry.id);
  } else {
    const start = byId.get(remove.entryId);
    if (!start) throw new Error("지울 질문을 찾지 못했습니다. 대화 분기를 새로고침한 뒤 다시 해 보세요");
    if (!isQuestion(start)) throw new Error("질문만 골라 지울 수 있습니다");
    removed.add(start.id);
    const stack = [...(childrenOf.get(start.id) ?? [])];
    while (stack.length > 0) {
      const entry = stack.pop()!;
      if (remove.kind === "turn") {
        if (isQuestion(entry)) continue; // 다음 질문부터는 남긴다
        if (isAnswerPart(entry)) removed.add(entry.id);
      } else removed.add(entry.id);
      for (const child of childrenOf.get(entry.id) ?? []) stack.push(child);
    }
  }
  // 지운 항목에 붙은 라벨·컨텍스트 수정도 뺀다
  for (const entry of all) {
    if ((entry.type === "label" || entry.type === "context_edit") && removed.has(String(entry.targetId))) removed.add(entry.id);
  }

  // 지운 항목은 건너뛰어 남은 조상에 잇는다. 한 번 찾은 답은 기억한다 (지운 항목이 길게 이어질 수 있다)
  const keptAncestor = new Map<string, string | null>();
  const resolveParent = (id: string | null): string | null => {
    const chain: string[] = [];
    let at = id;
    while (at && removed.has(at) && !keptAncestor.has(at)) {
      chain.push(at);
      at = parentOf(byId.get(at)!);
    }
    const found = at && removed.has(at) ? keptAncestor.get(at)! : at;
    for (const c of chain) keptAncestor.set(c, found);
    return found;
  };
  const leaf = resolveParent(leafId);

  // 요약(컴팩션) 뒤에 남기는 첫 항목이 지워졌으면, 그 줄기에서 다음으로 남은 항목을 가리키게 한다
  const fixCompaction = (entry: SessionEntry): SessionEntry => {
    const first = entry.firstKeptEntryId;
    if (entry.type !== "compaction" || typeof first !== "string" || !removed.has(first)) return entry;
    let next = entry.id;
    for (let at = parentOf(entry); at && at !== first; at = parentOf(byId.get(at)!)) if (!removed.has(at)) next = at;
    return { ...entry, firstKeptEntryId: next };
  };

  // 부모가 먼저 오는 원래 순서를 지키되, 지금 이어지는 줄기를 맨 뒤에 둔다: 마지막 항목이 지금 위치가 된다
  const kept = all.filter((e) => !removed.has(e.id)).map((e) => ({ ...fixCompaction(e), parentId: resolveParent(parentOf(e)) }));
  const line = new Set<string>();
  const keptById = new Map(kept.map((e) => [e.id, e]));
  for (let at = leaf ? keptById.get(leaf) : undefined; at; at = at.parentId ? keptById.get(at.parentId) : undefined) line.add(at.id);
  const entries = [...kept.filter((e) => !line.has(e.id)), ...kept.filter((e) => line.has(e.id))];

  // Pi는 파일의 마지막 session_info를 세션 이름으로 읽는다. 이름이 지운 분기에 적혔거나 순서가 바뀌었으면 끝에 다시 적는다
  const nameOf = (list: SessionEntry[]) => list.findLast((e) => e.type === "session_info");
  const name = nameOf(all);
  const stamp = { id: randomUUID().slice(0, 8), parentId: leaf, timestamp: new Date().toISOString() };
  if (name && nameOf(entries)?.name !== name.name) entries.push({ ...name, ...stamp });
  // 첫 질문 앞으로 돌아갔는데 다른 분기가 남아 있으면, 그 분기의 끝이 아니라 처음이 지금 위치가 되게 한다
  else if (leaf === null && entries.length > 0) entries.push({ type: "custom", customType: "pi-desktop.root", ...stamp } as SessionEntry);
  return { entries, questions: all.filter((e) => removed.has(e.id) && isQuestion(e)).length };
}

/** 질문 글 (입력창에 다시 채울 때) */
export function questionText(entry: SessionEntry | undefined): string | undefined {
  if (!entry || !isQuestion(entry)) return undefined;
  const content = (entry.message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  return (content as Array<{ type?: string; text?: string }>).filter((c) => c?.type === "text").map((c) => c.text ?? "").join("\n");
}

/**
 * 원래 파일의 머리말(작업 폴더·만든 시각·부모 세션)을 이어받은 새 세션 파일을 같은 폴더에 만든다.
 * 세션 id는 새로 준다: 원래 파일을 휴지통에서 되살려도 같은 id가 둘이 되지 않게.
 */
export async function writePruned(original: string, entries: SessionEntry[], now = new Date()): Promise<string> {
  const text = await readFile(original, "utf8");
  const end = text.indexOf("\n");
  const header = JSON.parse(end < 0 ? text : text.slice(0, end)) as Record<string, unknown>;
  if (header.type !== "session") throw new Error(`Pi 세션 파일이 아닙니다: ${original}`);
  const id = randomUUID();
  const path = join(dirname(original), `${now.toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`);
  const lines = [{ ...header, id }, ...entries].map((e) => JSON.stringify(e));
  await writeFile(path, `${lines.join("\n")}\n`, { encoding: "utf8", flag: "wx" });
  return path;
}
