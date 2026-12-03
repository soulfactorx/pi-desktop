/**
 * 컨텍스트 자세히 보기 (세션 바의 "컨텍스트"를 누르면). Pi는 컨텍스트 전체 토큰 수만 알려 주므로
 * get_messages로 받은 대화를 종류별로 나눠 토큰을 어림하고, 나머지는 시스템 프롬프트·툴 정의 등으로 본다.
 * 자동 압축이 언제 시작되는지는 Pi의 규칙(contextTokens > contextWindow - reserveTokens)과 설정으로 계산한다.
 */

export type PartKey = "system" | "user" | "assistant" | "thinking" | "toolCall" | "toolResult" | "bash" | "summary";

export const PART_LABELS: Record<PartKey, string> = {
  system: "시스템 프롬프트·툴 정의·기타",
  user: "질문",
  assistant: "답변",
  thinking: "생각(thinking)",
  toolCall: "툴 호출",
  toolResult: "툴 결과",
  bash: "셸 명령(!)",
  summary: "이전 대화 요약",
};

export interface ContextPart {
  key: PartKey;
  label: string;
  tokens: number;
}

/** 글 길이로 토큰을 어림한다. UTF-8 4바이트 ≈ 1토큰 (영어 한 단어, 한글 1.3자 정도) */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return Math.ceil(bytes / 4);
}

/** 그림 하나의 어림 토큰 (모델마다 다르지만 화면 크기 그림 기준) */
const IMAGE_TOKENS = 1200;

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/** 메시지 content를 종류별로 더한다 */
function addContent(content: unknown, add: (key: PartKey, tokens: number) => void, textKey: PartKey): void {
  if (typeof content === "string") return add(textKey, estimateTokens(content));
  if (!Array.isArray(content)) return;
  for (const part of content as Array<Record<string, unknown>>) {
    if (!part || typeof part !== "object") continue;
    switch (part.type) {
      case "text":
        add(textKey, estimateTokens(String(part.text ?? "")));
        break;
      case "thinking":
        add("thinking", estimateTokens(String(part.thinking ?? "")));
        break;
      case "toolCall":
        add("toolCall", estimateTokens(`${String(part.name ?? "")} ${textOf(part.arguments)}`));
        break;
      case "image":
        add(textKey, IMAGE_TOKENS);
        break;
      default:
        add(textKey, estimateTokens(textOf(part)));
    }
  }
}

/**
 * get_messages의 메시지들을 종류별 토큰으로 나눈다. total(Pi가 알려 준 컨텍스트 토큰)이 있으면
 * 대화의 어림합과의 차이를 "시스템 프롬프트·툴 정의·기타"로 둔다 (어림이 더 크면 비율대로 줄여 total에 맞춘다).
 */
export function breakdownContext(messages: unknown[], total: number | null | undefined): ContextPart[] {
  const sums = new Map<PartKey, number>();
  const add = (key: PartKey, tokens: number) => sums.set(key, (sums.get(key) ?? 0) + tokens);
  for (const raw of messages) {
    const m = (raw ?? {}) as Record<string, unknown>;
    switch (m.role) {
      case "user":
        addContent(m.content, add, "user");
        break;
      case "assistant":
        addContent(m.content, add, "assistant");
        break;
      case "toolResult":
        addContent(m.content, add, "toolResult");
        break;
      case "bashExecution":
        add("bash", estimateTokens(`${String(m.command ?? "")}\n${String(m.output ?? "")}`));
        break;
      case "compactionSummary":
      case "branchSummary":
        add("summary", estimateTokens(String(m.summary ?? "")));
        break;
      case "custom":
        addContent(m.content, add, "user");
        break;
      default:
        // system 등 (대화에 섞여 오면 시스템 쪽으로)
        addContent(m.content, add, "system");
    }
  }
  const conversation = [...sums.values()].reduce((a, b) => a + b, 0);
  if (typeof total === "number" && total > 0) {
    if (conversation > total) {
      const scale = total / conversation;
      for (const [k, v] of sums) sums.set(k, Math.round(v * scale));
    } else {
      add("system", total - conversation);
    }
  }
  const order: PartKey[] = ["system", "summary", "user", "assistant", "thinking", "toolCall", "toolResult", "bash"];
  return order.map((key) => ({ key, label: PART_LABELS[key], tokens: sums.get(key) ?? 0 })).filter((p) => p.tokens > 0);
}

// ───────────────────────── 자동 압축 ─────────────────────────

export const DEFAULT_RESERVE_TOKENS = 16384;
export const DEFAULT_KEEP_RECENT_TOKENS = 20000;

export interface CompactionSettings {
  /** settings.json의 compaction.enabled (자동 압축). 세션의 켜짐 여부는 get_state가 알려 준다 */
  enabled?: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  /** 값이 어디서 왔나 */
  source: "default" | "settings" | "model";
}

const nonNegative = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);

/**
 * Pi와 같은 순서로 압축 설정을 정한다: 모델별 덮어쓰기 → 보통 설정 → 기본값. 프로젝트 설정이 사용자 설정 위에 얹힌다.
 * settings는 settings.json의 최상위 값 (compaction 객체가 들어 있다).
 */
export function resolveCompaction(user: Record<string, unknown> | undefined, project: Record<string, unknown> | undefined, modelKey: string | undefined): CompactionSettings {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const u = obj(user?.compaction);
  const p = obj(project?.compaction);
  const merged: Record<string, unknown> = { ...u, ...p, modelOverrides: { ...obj(u.modelOverrides), ...obj(p.modelOverrides) } };
  const override = modelKey ? obj(obj(merged.modelOverrides)[modelKey]) : {};
  const pick = (key: "reserveTokens" | "keepRecentTokens", fallback: number): [number, CompactionSettings["source"]] => {
    const fromModel = nonNegative(override[key]);
    if (fromModel !== undefined) return [fromModel, "model"];
    const fromSettings = nonNegative(merged[key]);
    if (fromSettings !== undefined) return [fromSettings, "settings"];
    return [fallback, "default"];
  };
  const [reserveTokens, reserveSource] = pick("reserveTokens", DEFAULT_RESERVE_TOKENS);
  const [keepRecentTokens, keepSource] = pick("keepRecentTokens", DEFAULT_KEEP_RECENT_TOKENS);
  const source = reserveSource === "model" || keepSource === "model" ? "model" : reserveSource === "settings" || keepSource === "settings" ? "settings" : "default";
  return {
    ...(typeof merged.enabled === "boolean" ? { enabled: merged.enabled } : {}),
    reserveTokens,
    keepRecentTokens,
    source,
  };
}

/** 자동 압축이 시작되는 컨텍스트 토큰 수와 그 비율 */
export function compactionTrigger(contextWindow: number | undefined, reserveTokens: number): { tokens: number; percent: number } | undefined {
  if (!contextWindow || contextWindow <= 0) return undefined;
  const tokens = Math.max(0, contextWindow - reserveTokens);
  return { tokens, percent: Math.round((tokens / contextWindow) * 1000) / 10 };
}
