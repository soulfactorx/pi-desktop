import type { ReportErrorEntry, ReportTarget, ReportWorkspace } from "../shared/report";

/**
 * 문제 알리기의 화면 쪽 연결 (docs/ISSUE-REPORTING.md). 세 작업 공간 화면이 함께 쓴다.
 *
 * - 맨 위 창(Pi Desktop 화면)의 ReportLayer가 문제 알리기 창·오른쪽 클릭 메뉴·지점 고르기를 맡는다.
 * - Agent·Mate 화면은 그 창 안의 iframe이다. iframe 안의 일(오른쪽 클릭, 오류, 지점 읽기, 선택 글 알리기)은
 *   postMessage로 맨 위 창에 넘긴다 (installReportBridge). 맨 위 창은 자기 iframe이 보낸 메시지만 받는다.
 * - 가리킨 지점은 화면 영역 이름·주변 글·선택한 글로 적는다 (describeElement). 입력칸의 값은 읽지 않는다.
 */

/** 맨 위 창에서 문제 알리기 창을 여는 사건 (App의 메뉴 명령 → ReportLayer) */
export const REPORT_OPEN_EVENT = "pi-report-open";

export interface ReportOpenRequest {
  mode: "issue" | "pick";
  kind?: "bug" | "idea";
  workspace?: ReportWorkspace;
  target?: ReportTarget;
}

/** 문제 알리기 창이 지금 Pi 탭의 상태를 묻는 사건. 보고 있는 Workspace가 detail.pi를 채운다 */
export const REPORT_CONTEXT_EVENT = "pi-report-context";
export interface ReportContextRequest {
  pi?: import("../shared/report").ReportPiContext;
}

const MESSAGE_PREFIX = "pi-report:";

/** iframe ↔ 맨 위 창 메시지 */
export type BridgeMessage =
  | { type: "pi-report:open"; request: ReportOpenRequest }
  | { type: "pi-report:menu"; x: number; y: number; target: ReportTarget; hasSelection: boolean }
  | { type: "pi-report:error"; entry: ReportErrorEntry }
  | { type: "pi-report:describe-at"; id: number; x: number; y: number }
  | { type: "pi-report:described"; id: number; target?: ReportTarget };

export function isBridgeMessage(data: unknown): data is BridgeMessage {
  return typeof data === "object" && data !== null && typeof (data as { type?: unknown }).type === "string" && (data as { type: string }).type.startsWith(MESSAGE_PREFIX);
}

/** 메뉴 명령 id("report-issue", "report-pick:mate")로 문제 알리기 창을 연다 */
export function openReport(command: string): void {
  const [head, ws] = command.split(":");
  const workspace = ws === "pi" || ws === "agent" || ws === "mate" ? ws : undefined;
  requestReport({ mode: head === "report-pick" ? "pick" : "issue", ...(workspace ? { workspace } : {}) });
}

/** 이 화면에서 문제 알리기를 열 수 있나: Pi Desktop 창(Shell) 안이거나 그 안의 iframe. Agent·Mate를 단독 창으로 열면 없다 */
export function canReport(): boolean {
  return (!!window.top && window.top !== window) || !!document.querySelector(".space-root");
}

/** 문제 알리기 창을 연다. iframe(Agent·Mate 화면)에서 부르면 맨 위 창에 부탁한다 */
export function requestReport(request: ReportOpenRequest): void {
  if (window.top && window.top !== window) {
    window.parent.postMessage({ type: "pi-report:open", request } satisfies BridgeMessage, "*");
    return;
  }
  window.dispatchEvent(new CustomEvent<ReportOpenRequest>(REPORT_OPEN_EVENT, { detail: request }));
}

// ───────────────────────── 최근 오류 ─────────────────────────

const KEEP = 30;
const errors: ReportErrorEntry[] = [];

export function addClientError(entry: ReportErrorEntry): void {
  errors.push({ ...entry, message: entry.message.slice(0, 2000) });
  if (errors.length > KEEP) errors.splice(0, errors.length - KEEP);
}

/** 화면(맨 위 창과 iframe에서 넘어온 것)에서 난 최근 오류 */
export function clientErrors(): ReportErrorEntry[] {
  return [...errors];
}

function errorText(value: unknown): string {
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 이 창의 오류(처리되지 않은 오류·Promise 거부·console.error/warn)를 모은다. 원래 동작은 그대로 둔다.
 * onEntry가 없으면 이 창의 보관소에 넣는다 (iframe은 맨 위 창으로 넘긴다).
 */
export function captureErrors(source: string, onEntry: (entry: ReportErrorEntry) => void = addClientError): void {
  const flag = "__piReportErrors";
  const w = window as unknown as Record<string, unknown>;
  if (w[flag]) return;
  w[flag] = true;
  const push = (level: ReportErrorEntry["level"], message: string) => {
    try {
      onEntry({ at: Date.now(), source, level, message });
    } catch {
      // 모으지 못해도 화면은 그대로
    }
  };
  window.addEventListener("error", (e) => push("error", e.error ? errorText(e.error) : `${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener("unhandledrejection", (e) => push("error", `처리되지 않은 Promise 거부: ${errorText(e.reason)}`));
  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      push(level, args.map(errorText).join(" "));
      original(...args);
    };
  }
}

// ───────────────────────── 가리킨 지점 읽기 ─────────────────────────

/** 화면 영역 이름으로 쓰지 않는 흔한 클래스 */
const NOISE = /^(active|on|open|hidden|show|ok|error|running|selected|disabled|has-|is-)/;

function segment(el: Element): string | undefined {
  const role = el.getAttribute("role");
  const classes = [...el.classList].filter((c) => !NOISE.test(c)).slice(0, 2);
  if (!classes.length && !role && !el.id) return undefined;
  const tag = el.tagName.toLowerCase();
  return `${tag}${el.id ? `#${el.id}` : ""}${classes.map((c) => `.${c}`).join("")}${role ? `[${role}]` : ""}`;
}

/** 화면 영역 경로: 바깥 → 안쪽, 이름 있는 요소만 (최대 8단계) */
export function elementPath(el: Element): string {
  const parts: string[] = [];
  for (let cur: Element | null = el; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
    const s = segment(cur) ?? (cur === el ? cur.tagName.toLowerCase() : undefined);
    if (s) parts.unshift(s);
  }
  return parts.slice(-8).join(" › ");
}

function visibleText(el: Element): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return "";
  return ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/** 가리킨 요소에서 위로 올라가 글이 충분히 있는(40자~4000자) 가장 가까운 덩어리 */
function contentBlock(el: Element): Element {
  let best: Element = el;
  for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
    const len = visibleText(cur).length;
    if (len > 4000) break;
    best = cur;
    if (len >= 40) break;
  }
  return best;
}

function nearestLabel(el: Element): string | undefined {
  const labelled = el.closest("[aria-label],[title]");
  const label = labelled?.getAttribute("aria-label") ?? labelled?.getAttribute("title");
  if (label) return label.slice(0, 160);
  const heading = el.closest("section,article,dialog,aside,header")?.querySelector("h1,h2,h3,h4,summary,.title");
  const text = heading ? visibleText(heading) : "";
  return text ? text.slice(0, 160) : undefined;
}

/** 요소 하나를 문제 알리기의 "가리킨 지점"으로 적는다 */
export function describeElement(el: Element, workspace: ReportWorkspace): ReportTarget {
  const block = contentBlock(el);
  const rect = block.getBoundingClientRect();
  const selection = window.getSelection()?.toString().trim();
  const text = visibleText(block);
  const label = nearestLabel(el);
  return {
    workspace,
    path: elementPath(el),
    ...(label ? { label } : {}),
    ...(text ? { text: text.slice(0, 3000) } : {}),
    ...(selection ? { selection: selection.slice(0, 4000) } : {}),
    rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
}

/** 입력칸·편집 영역: 오른쪽 클릭을 가로채지 않는다 */
export function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return !!el.closest("[contenteditable=''],[contenteditable='true'],.xterm,.cm-editor,.monaco-editor");
}

// ───────────────────────── iframe 쪽 연결 ─────────────────────────

/**
 * Agent·Mate 화면(iframe)에서 부른다. 맨 위 창이 없으면(단독으로 연 창·웹의 새 탭) 아무것도 하지 않는다.
 * - 오류를 맨 위 창으로 넘긴다
 * - 데스크톱: 오른쪽 클릭 메뉴를 맨 위 창이 띄우게 한다 (웹은 브라우저 메뉴를 그대로 둔다)
 * - 맨 위 창이 지점 고르기 중 이 화면의 한 점을 물으면 그 지점을 적어 답한다
 */
export function installReportBridge(workspace: ReportWorkspace): void {
  if (!window.top || window.top === window) return;
  const parent = window.parent;
  const post = (message: BridgeMessage) => parent.postMessage(message, "*");
  captureErrors(workspace, (entry) => post({ type: "pi-report:error", entry }));
  const web = document.documentElement.dataset.client === "web";
  if (!web) {
    window.addEventListener("contextmenu", (e) => {
      const el = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || !el || isEditable(el)) return;
      e.preventDefault();
      const selection = window.getSelection()?.toString() ?? "";
      post({ type: "pi-report:menu", x: e.clientX, y: e.clientY, target: describeElement(el, workspace), hasSelection: selection.trim().length > 0 });
    });
  }
  window.addEventListener("message", (e) => {
    if (e.source !== parent || !isBridgeMessage(e.data) || e.data.type !== "pi-report:describe-at") return;
    const el = document.elementFromPoint(e.data.x, e.data.y);
    post({ type: "pi-report:described", id: e.data.id, ...(el ? { target: describeElement(el, workspace) } : {}) });
  });
}
