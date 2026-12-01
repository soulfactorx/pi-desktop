/**
 * 앱에서 바로 올리는 문제 알리기·개선 제안 (docs/ISSUE-REPORTING.md).
 *
 * 화면에서 모은 것(가리킨 지점·선택한 글·주변 출력·최근 오류·환경)을 GitHub 이슈 본문으로 만든다.
 * 이슈는 공개 저장소에 올라가므로, 본문을 만들기 전에 모든 글에서 비밀로 보이는 값을 가린다(redactReport).
 * 본문 끝에는 같은 내용을 JSON으로도 붙여 Claude 세션이 그대로 읽어 처리할 수 있게 한다 (CLAUDE.md §5).
 *
 * 이 파일은 DOM·Node 없이 도는 순수 함수만 둔다 (main·웹 서버·화면이 함께 쓰고, 테스트한다).
 */

export const REPORT_REPO = "soulfactorx/pi-desktop";
/** 이슈 본문 첫 줄의 표식. 이슈 라벨 워크플로(.github/workflows/issue-report.yml)와 Claude가 이것으로 앱 보고를 알아본다 */
export const REPORT_MARKER = "<!-- pi-desktop-report v1 -->";
/** GitHub 새 이슈 주소에 본문까지 담을 때의 길이 한도 (브라우저·GitHub가 받는 주소 길이보다 넉넉히 작게) */
export const MAX_URL_LENGTH = 7000;

export type ReportKind = "bug" | "idea";
export type ReportWorkspace = "pi" | "agent" | "mate";

export interface ReportErrorEntry {
  at: number;
  /** 어디서 났나: main, server, renderer, agent, mate … */
  source: string;
  level: "error" | "warn";
  message: string;
}

/** main(또는 웹 서버)이 알려 주는 환경과 최근 기록 */
export interface ReportSystemInfo {
  app: string;
  shell: "electron" | "web";
  packaged: boolean;
  platform: string;
  osRelease: string;
  arch: string;
  /** electron·chrome·node 버전 */
  versions: Record<string, string>;
  locale?: string;
  uptimeSec: number;
  /** main·서버에서 난 최근 오류 */
  errors: ReportErrorEntry[];
  /** 최근 관리 작업 기록 (activity-log.jsonl, 최근 것부터) */
  actions: Array<{ at: number; summary: string; ok: boolean; error?: string }>;
}

/** 사용자가 가리킨 화면 지점 */
export interface ReportTarget {
  workspace: ReportWorkspace;
  /** 바깥에서 안쪽으로 이어 적은 화면 영역 (클래스·역할 이름) */
  path: string;
  /** 가까운 버튼·영역의 이름 (aria-label·title·제목) */
  label?: string;
  /** 그 지점 주변의 화면 글 (출력 내용 등) */
  text?: string;
  /** 선택한 글 */
  selection?: string;
  rect?: { x: number; y: number; w: number; h: number };
  viewport?: { w: number; h: number };
}

/** Pi 작업 공간 지금 탭의 상태 */
export interface ReportPiContext {
  connection: string;
  host?: { kind: string; agentVersion?: string; platform?: string; node?: string };
  session?: { state: string; busy: boolean; piVersion: string; model?: string; thinking?: string; items: number };
  /** 대화창의 최근 오류·안내 글 */
  notices: string[];
  /** 최근 툴 실행 (실패한 것은 출력 끝부분도) */
  tools: Array<{ name: string; status: string; exitCode?: number; output?: string }>;
}

export interface ReportDraft {
  kind: ReportKind;
  title: string;
  description: string;
  steps?: string;
  expected?: string;
  workspace: ReportWorkspace;
  target?: ReportTarget;
  system?: ReportSystemInfo;
  pi?: ReportPiContext;
  /** 화면(렌더러)에서 난 최근 오류 */
  clientErrors: ReportErrorEntry[];
  client: { userAgent: string; screen?: { w: number; h: number; dpr: number } };
  /** 사용자가 더 가리고 싶은 말 (회사 이름·프로젝트 이름 등) */
  hide: string[];
  /** 담을 묶음 (사용자가 끌 수 있다) */
  include: { target: boolean; errors: boolean; actions: boolean; pi: boolean };
  /** 스크린샷을 따로 붙여 넣을 예정인지 (본문에 자리 안내를 둔다) */
  screenshot?: boolean;
}

// ───────────────────────── 가리기 ─────────────────────────

interface Rule {
  re: RegExp;
  to: string | ((...m: string[]) => string);
}

const RULES: Rule[] = [
  // 비밀 키 모양 (이름이 붙은 값보다 먼저: 값 전체를 가린다)
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, to: "<개인 키 숨김>" },
  { re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, to: "<API 키 숨김>" },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, to: "<GitHub 토큰 숨김>" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, to: "<GitHub 토큰 숨김>" },
  { re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, to: "<Slack 토큰 숨김>" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, to: "<AWS 키 숨김>" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, to: "<Google 키 숨김>" },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, to: "<JWT 숨김>" },
  { re: /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, to: (_m, word) => `${word} <숨김>` },
  // 이름이 비밀스러운 값: api_key=..., "password": "...", Authorization: ...
  {
    re: /((?:api[_-]?key|apikey|access[_-]?key|secret|token|password|passwd|pwd|authorization|cookie|session[_-]?id|client[_-]?secret)["']?\s*[:=]\s*["']?)([^\s"',;&}]{4,})/gi,
    to: (_m, name) => `${name}<숨김>`,
  },
  // URL 안의 사용자:비밀번호@
  { re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, to: (_m, scheme) => `${scheme}<계정 숨김>@` },
  // 메일 주소
  { re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, to: "<메일 숨김>" },
  // 집 폴더의 사용자 이름: C:\Users\이름, /home/이름, /Users/이름
  { re: /([A-Za-z]:[\\/]+Users[\\/]+)([^\\/\s"'<>]+)/gi, to: (_m, head, name) => (/^(Public|Default|<사용자>)$/i.test(name) ? `${head}${name}` : `${head}<사용자>`) },
  { re: /(\/(?:home|Users)\/)([^/\s"'<>]+)/g, to: (_m, head, name) => (name === "<사용자>" ? `${head}${name}` : `${head}<사용자>`) },
  // 사설·공인 IPv4 (127.0.0.1·0.0.0.0은 남긴다: 문제를 알아보는 데 필요하고 개인 정보가 아니다)
  {
    re: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    to: (m) => (m === "127.0.0.1" || m === "0.0.0.0" || m.split(".").some((n) => Number(n) > 255) ? m : "<IP 숨김>"),
  },
  // 긴 무작위 값 (40자 넘는 16진수, 대·소문자·숫자가 섞인 긴 값): 키·해시일 수 있다. 경로(/가 여럿)는 남긴다
  { re: /\b[0-9a-f]{40,}\b/gi, to: "<긴 값 숨김>" },
  {
    re: /[A-Za-z0-9+/_-]{32,}={0,2}/g,
    to: (m) => ((m.match(/\//g)?.length ?? 0) <= 1 && /\d/.test(m) && /[a-z]/.test(m) && /[A-Z]/.test(m) ? "<긴 값 숨김>" : m),
  },
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 글 하나에서 비밀로 보이는 값과 사용자가 정한 말을 가린다. 가린 개수도 돌려준다 */
export function redactText(text: string, hide: readonly string[] = []): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.re, (...args: unknown[]) => {
      const groups = args.slice(0, -2).map((v) => (typeof v === "string" ? v : "")) as string[];
      const next = typeof rule.to === "string" ? rule.to : rule.to(...groups);
      if (next !== groups[0]) count++;
      return next;
    });
  }
  for (const word of hide.map((w) => w.trim()).filter((w) => w.length >= 2)) {
    out = out.replace(new RegExp(escapeRegExp(word), "gi"), () => {
      count++;
      return "<가림>";
    });
  }
  return { text: out, count };
}

/** 값 안의 모든 글을 가린다 (객체·배열을 따라 들어간다) */
export function redactValue<T>(value: T, hide: readonly string[] = []): { value: T; count: number } {
  let count = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const r = redactText(v, hide);
      count += r.count;
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value) as T, count };
}

/** 쉼표·줄바꿈으로 적은 "더 가릴 말"을 나눈다 */
export function parseHideWords(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((w) => w.trim()).filter((w) => w.length >= 2))];
}

// ───────────────────────── 본문 만들기 ─────────────────────────

const WORKSPACE_NAME: Record<ReportWorkspace, string> = { pi: "Pi", agent: "Agent", mate: "Mate" };

/** 작업 공간별로 먼저 볼 코드 (Claude가 처리할 때의 출발점) */
export function codeHints(workspace: ReportWorkspace, shell: "electron" | "web" | undefined): string[] {
  const hints: Record<ReportWorkspace, string[]> = {
    pi: ["apps/desktop/src/renderer (화면)", "apps/desktop/src/main (Electron main·IPC)", "packages/host-agent (데몬·Pi 프로세스)"],
    agent: ["apps/agent/src/renderer (화면)", "packages/agent-kit (작업·예약·도구)"],
    mate: ["apps/mate/src/renderer (화면)", "packages/mate-kit, packages/mate-runner (관찰·실행기)"],
  };
  const list = [...hints[workspace]];
  if (shell === "web") list.push("packages/web-shell, apps/desktop/src/server (휴대폰 웹 pi-web)");
  return list;
}

function clip(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const t = text.trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max)}\n… (${t.length - max}자 줄임)` : t;
}

/** 코드 블록 안의 ``` 가 블록을 끝내지 않게 펜스를 길게 한다 */
function fence(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${text}\n${f}`;
}

function details(summary: string, body: string): string {
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`;
}

function time(at: number): string {
  return new Date(at).toISOString().replace("T", " ").slice(0, 19);
}

/** 본문에 붙이는 원본 데이터 (가리기 전). buildIssue가 가린 뒤 붙인다 */
export function reportData(draft: ReportDraft): Record<string, unknown> {
  const s = draft.system;
  return {
    v: 1,
    kind: draft.kind,
    workspace: draft.workspace,
    title: draft.title.trim(),
    description: draft.description.trim(),
    ...(draft.steps?.trim() ? { steps: draft.steps.trim() } : {}),
    ...(draft.expected?.trim() ? { expected: draft.expected.trim() } : {}),
    ...(s
      ? {
          app: { version: s.app, shell: s.shell, packaged: s.packaged, uptimeSec: s.uptimeSec },
          os: { platform: s.platform, release: s.osRelease, arch: s.arch, locale: s.locale },
          versions: s.versions,
        }
      : {}),
    client: draft.client,
    ...(draft.include.target && draft.target
      ? {
          target: {
            ...draft.target,
            text: clip(draft.target.text, 1500),
            selection: clip(draft.target.selection, 2000),
          },
        }
      : {}),
    ...(draft.include.pi && draft.pi && draft.workspace === "pi" ? { pi: draft.pi } : {}),
    ...(draft.include.errors
      ? {
          errors: [...(s?.errors ?? []), ...draft.clientErrors]
            .sort((a, b) => b.at - a.at)
            .slice(0, 20)
            .map((e) => ({ ...e, message: clip(e.message, 600) ?? "" })),
        }
      : {}),
    ...(draft.include.actions && s ? { actions: s.actions.slice(0, 15) } : {}),
    codeHints: codeHints(draft.workspace, s?.shell),
  };
}

export interface BuiltIssue {
  title: string;
  body: string;
  labels: string[];
  /** 가린 값의 수 */
  masked: number;
}

/** 이슈 제목·본문을 만든다. 모든 글은 가린 뒤에 쓴다 */
export function buildIssue(draft: ReportDraft): BuiltIssue {
  const { value: data, count } = redactValue(reportData(draft), draft.hide);
  const d = data as ReturnType<typeof reportData> & {
    title: string;
    description: string;
    steps?: string;
    expected?: string;
    target?: ReportTarget;
    pi?: ReportPiContext;
    errors?: ReportErrorEntry[];
    actions?: ReportSystemInfo["actions"];
    app?: { version: string; shell: string; packaged: boolean };
    os?: { platform: string; release: string; arch: string; locale?: string };
    versions?: Record<string, string>;
    codeHints: string[];
  };
  const prefix = draft.kind === "bug" ? "[버그]" : "[개선]";
  const area = WORKSPACE_NAME[draft.workspace];
  const title = `${prefix} ${area}: ${d.title || (draft.kind === "bug" ? "문제" : "제안")}`.slice(0, 200);

  const parts: string[] = [REPORT_MARKER];
  parts.push(`## ${draft.kind === "bug" ? "무엇이 문제인가요" : "무엇을 바라나요"}\n\n${d.description || "(설명 없음)"}`);
  if (d.steps) parts.push(`## 재현 순서\n\n${d.steps}`);
  if (d.expected) parts.push(`## ${draft.kind === "bug" ? "기대한 동작" : "기대하는 효과"}\n\n${d.expected}`);

  const where: string[] = [`- 작업 공간: **${area}**`];
  if (d.target) {
    where.push(`- 화면 영역: \`${d.target.path || "(알 수 없음)"}\``);
    if (d.target.label) where.push(`- 가까운 항목: ${d.target.label}`);
    if (d.target.rect && d.target.viewport) {
      const r = d.target.rect;
      where.push(`- 위치: ${r.x},${r.y} 크기 ${r.w}×${r.h} (창 ${d.target.viewport.w}×${d.target.viewport.h})`);
    }
  }
  parts.push(`## 위치\n\n${where.join("\n")}`);
  if (d.target?.selection) parts.push(details("선택한 글", fence(d.target.selection)));
  if (d.target?.text) parts.push(details("그 지점의 화면 내용", fence(d.target.text)));
  if (draft.screenshot) parts.push("## 스크린샷\n\n<!-- 앱이 클립보드에 복사한 스크린샷을 여기에 붙여 넣으세요 (Ctrl+V). 빨간 상자가 가리킨 지점입니다 -->");

  const env: string[] = [];
  if (d.app) env.push(`| 앱 | Pi Desktop ${d.app.version} (${d.app.shell === "web" ? "휴대폰 웹 pi-web" : "데스크톱"}${d.app.packaged ? "" : ", 개발 실행"}) |`);
  if (d.os) env.push(`| OS | ${d.os.platform} ${d.os.release} ${d.os.arch}${d.os.locale ? ` · ${d.os.locale}` : ""} |`);
  if (d.versions) env.push(`| 런타임 | ${Object.entries(d.versions).map(([k, v]) => `${k} ${v}`).join(" · ")} |`);
  if (d.pi) {
    if (d.pi.host) env.push(`| 호스트 | ${d.pi.host.kind} · ${d.pi.connection}${d.pi.host.agentVersion ? ` · agent ${d.pi.host.agentVersion}` : ""}${d.pi.host.platform ? ` · ${d.pi.host.platform}` : ""}${d.pi.host.node ? ` · Node ${d.pi.host.node}` : ""} |`);
    else env.push(`| 호스트 | ${d.pi.connection} |`);
    if (d.pi.session) {
      const s = d.pi.session;
      env.push(`| Pi 세션 | Pi ${s.piVersion} · ${s.state}${s.busy ? " (작업 중)" : ""}${s.model ? ` · ${s.model}` : ""}${s.thinking ? ` · thinking ${s.thinking}` : ""} · 항목 ${s.items}개 |`);
    }
  }
  if (env.length) parts.push(`## 환경\n\n| 항목 | 값 |\n|---|---|\n${env.join("\n")}`);

  if (d.pi && (d.pi.notices.length || d.pi.tools.length)) {
    const lines = [
      ...d.pi.notices.map((n) => `- 안내: ${n.replace(/\n/g, " ")}`),
      ...d.pi.tools.map((t) => `- 툴 ${t.name}: ${t.status}${t.exitCode !== undefined ? ` (종료 코드 ${t.exitCode})` : ""}`),
    ];
    const outputs = d.pi.tools.filter((t) => t.output).map((t) => `**${t.name}**\n${fence(t.output!)}`);
    parts.push(details(`대화창의 최근 상태 (${lines.length})`, [lines.join("\n"), ...outputs].join("\n\n")));
  }
  if (d.errors?.length) {
    parts.push(details(`최근 오류 (${d.errors.length})`, fence(d.errors.map((e) => `${time(e.at)} [${e.source}] ${e.level}: ${e.message}`).join("\n"))));
  }
  if (d.actions?.length) {
    parts.push(details(`최근 작업 기록 (${d.actions.length})`, d.actions.map((a) => `- ${time(a.at)} ${a.ok ? "✓" : "✗"} ${a.summary}${a.error ? ` — ${a.error}` : ""}`).join("\n")));
  }
  parts.push(`## 처리 안내 (Claude)\n\n먼저 볼 코드:\n${d.codeHints.map((h) => `- ${h}`).join("\n")}\n\n아래 JSON이 이 보고의 원본 데이터입니다. 비밀로 보이는 값은 앱이 \`<…숨김>\`으로 가렸습니다.`);
  parts.push(details("원본 데이터 (JSON)", fence(JSON.stringify(data, null, 1), "json")));

  return { title, body: parts.join("\n\n"), labels: [draft.kind === "bug" ? "bug" : "enhancement", "app-report"], masked: count };
}

/**
 * GitHub 새 이슈 주소. 본문이 길면 주소에 담지 않고(bodyInUrl=false) 짧은 안내만 넣는다:
 * 그때 화면은 본문을 클립보드에 복사하고, 사용자는 GitHub 화면에서 붙여 넣는다.
 */
export function issueUrl(issue: BuiltIssue, repo = REPORT_REPO): { url: string; bodyInUrl: boolean } {
  const base = `https://github.com/${repo}/issues/new`;
  const make = (body: string) => `${base}?${new URLSearchParams({ title: issue.title, labels: issue.labels.join(","), body }).toString()}`;
  const full = make(issue.body);
  if (full.length <= MAX_URL_LENGTH) return { url: full, bodyInUrl: true };
  const short = `${REPORT_MARKER}\n\n<!-- 본문이 길어 앱이 클립보드에 복사했습니다. 이 글을 지우고 붙여 넣으세요 (Ctrl+V 또는 길게 눌러 붙여넣기) -->\n`;
  return { url: make(short), bodyInUrl: false };
}
