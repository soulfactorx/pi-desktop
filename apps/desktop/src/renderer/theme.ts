/**
 * 화면 테마 (보기 → 화면 테마…). 사람마다 대화·툴 출력·세션 트리를 구분해 보는 기준이 달라
 * 다크/라이트 모드, 프리셋, 색·글자 크기 직접 바꾸기를 둔다.
 *
 * - 테마는 CSS 변수(styles.css의 :root)를 문서의 style에 덮어써서 바꾼다. 기본 프리셋은 지금까지의 색과 같다.
 * - 설정은 이 기기의 localStorage에 둔다 (사람마다 다른 취향이라 기기마다 기억하면 된다). 저장하지 못해도 화면은 기본 테마로 뜬다.
 * - Agent·Mate 화면(iframe)도 같은 변수 이름을 쓰므로 같은 테마를 입힌다 (installThemeBridge).
 */

export type ThemeMode = "system" | "dark" | "light";
export type Scheme = "dark" | "light";
export type Density = "compact" | "normal" | "comfortable";

/** 테마로 바꿀 수 있는 색. 이름은 CSS 변수 이름(--이름)과 같다 */
export const TOKEN_GROUPS: Array<{ label: string; tokens: Array<{ name: TokenName; label: string }> }> = [
  {
    label: "기본",
    tokens: [
      { name: "bg", label: "배경" },
      { name: "panel", label: "패널" },
      { name: "panel-2", label: "패널 (진하게)" },
      { name: "border", label: "테두리" },
      { name: "text", label: "글자" },
      { name: "muted", label: "흐린 글자" },
      { name: "accent", label: "강조" },
      { name: "accent-text", label: "강조 위 글자 (버튼)" },
      { name: "ok", label: "성공" },
      { name: "bad", label: "오류" },
      { name: "warn", label: "주의" },
    ],
  },
  {
    label: "대화",
    tokens: [
      { name: "user", label: "내 메시지 배경" },
      { name: "user-text", label: "내 메시지 글자" },
      { name: "assistant-bg", label: "답변 배경" },
    ],
  },
  {
    label: "툴·터미널 출력",
    tokens: [
      { name: "tool-bg", label: "툴 카드 배경" },
      { name: "tool-head-bg", label: "툴 카드 머리" },
      { name: "tool-border", label: "툴 카드 테두리" },
      { name: "tool-accent", label: "툴 카드 왼쪽 띠" },
      { name: "shell-accent", label: "셸 명령 왼쪽 띠" },
      { name: "shell-bg", label: "터미널 출력 배경" },
      { name: "shell-text", label: "터미널 출력 글자" },
    ],
  },
  {
    label: "세션 트리",
    tokens: [
      { name: "tree-user", label: "질문 표시" },
      { name: "tree-assistant", label: "답변 표시" },
      { name: "tree-tool", label: "툴 호출 표시" },
      { name: "tree-meta", label: "설정 바뀜 표시" },
    ],
  },
];

export type TokenName =
  | "bg"
  | "panel"
  | "panel-2"
  | "border"
  | "text"
  | "muted"
  | "accent"
  | "accent-text"
  | "ok"
  | "bad"
  | "warn"
  | "user"
  | "user-text"
  | "assistant-bg"
  | "tool-bg"
  | "tool-head-bg"
  | "tool-border"
  | "tool-accent"
  | "shell-accent"
  | "shell-bg"
  | "shell-text"
  | "tree-user"
  | "tree-assistant"
  | "tree-tool"
  | "tree-meta";

export type Tokens = Record<TokenName, string>;

export const TOKEN_NAMES: TokenName[] = TOKEN_GROUPS.flatMap((g) => g.tokens.map((t) => t.name));

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  dark: Tokens;
  light: Tokens;
}

/** 기본: 지금까지의 색. 대화·툴 카드가 같은 패널 색이라 차분하다 */
const DEFAULT_DARK: Tokens = {
  bg: "#16171d",
  panel: "#1e2028",
  "panel-2": "#262934",
  border: "#333746",
  text: "#e6e7ec",
  muted: "#9095a6",
  accent: "#6c8cff",
  "accent-text": "#ffffff",
  ok: "#3ecf8e",
  bad: "#f2555a",
  warn: "#e8b04b",
  user: "#2b3350",
  "user-text": "#e6e7ec",
  "assistant-bg": "transparent",
  "tool-bg": "#1e2028",
  "tool-head-bg": "transparent",
  "tool-border": "#333746",
  "tool-accent": "#333746",
  "shell-accent": "#333746",
  "shell-bg": "#16171d",
  "shell-text": "#e6e7ec",
  "tree-user": "#6c8cff",
  "tree-assistant": "#9095a6",
  "tree-tool": "#9095a6",
  "tree-meta": "#9095a6",
};

const DEFAULT_LIGHT: Tokens = {
  bg: "#f6f7f9",
  panel: "#ffffff",
  "panel-2": "#f0f1f4",
  border: "#dcdee5",
  text: "#1d1f27",
  muted: "#666b7a",
  accent: "#3d5ef0",
  "accent-text": "#ffffff",
  ok: "#3ecf8e",
  bad: "#f2555a",
  warn: "#e8b04b",
  user: "#e4e9ff",
  "user-text": "#1d1f27",
  "assistant-bg": "transparent",
  "tool-bg": "#ffffff",
  "tool-head-bg": "transparent",
  "tool-border": "#dcdee5",
  "tool-accent": "#dcdee5",
  "shell-accent": "#dcdee5",
  "shell-bg": "#f6f7f9",
  "shell-text": "#1d1f27",
  "tree-user": "#3d5ef0",
  "tree-assistant": "#666b7a",
  "tree-tool": "#666b7a",
  "tree-meta": "#666b7a",
};

export const PRESETS: ThemePreset[] = [
  { id: "default", name: "기본", description: "지금까지의 색. 차분하고 눈에 덜 띈다", dark: DEFAULT_DARK, light: DEFAULT_LIGHT },
  {
    id: "distinct",
    name: "구분 강조",
    description: "질문·답변·툴·터미널 출력을 색과 왼쪽 띠로 또렷이 나눈다. 트리도 종류마다 색이 다르다",
    dark: {
      ...DEFAULT_DARK,
      user: "#25365f",
      "assistant-bg": "#1b1d25",
      "tool-bg": "#1c2230",
      "tool-head-bg": "#232b3d",
      "tool-border": "#34405a",
      "tool-accent": "#5b8def",
      "shell-accent": "#e8b04b",
      "shell-bg": "#0d0f12",
      "shell-text": "#cfe8c9",
      "tree-user": "#7fa2ff",
      "tree-assistant": "#3ecf8e",
      "tree-tool": "#e8b04b",
      "tree-meta": "#b48ef5",
    },
    light: {
      ...DEFAULT_LIGHT,
      user: "#dbe5ff",
      "assistant-bg": "#ffffff",
      "tool-bg": "#f4f7fd",
      "tool-head-bg": "#e8eefb",
      "tool-border": "#c9d5ee",
      "tool-accent": "#3d6ee0",
      "shell-accent": "#d08a00",
      "shell-bg": "#1e2128",
      "shell-text": "#e3eadf",
      "tree-user": "#2f55e0",
      "tree-assistant": "#178a5b",
      "tree-tool": "#b26b00",
      "tree-meta": "#8040d0",
    },
  },
  {
    id: "contrast",
    name: "고대비",
    description: "검정·흰색 바탕에 굵은 테두리. 글자와 구분선이 가장 또렷하다",
    dark: {
      ...DEFAULT_DARK,
      bg: "#000000",
      panel: "#0b0b0b",
      "panel-2": "#1a1a1a",
      border: "#8a8a8a",
      text: "#ffffff",
      muted: "#c8c8c8",
      accent: "#ffd400",
      "accent-text": "#000000",
      user: "#1f2a55",
      "user-text": "#ffffff",
      "tool-bg": "#050505",
      "tool-head-bg": "#161616",
      "tool-border": "#bdbdbd",
      "tool-accent": "#ffd400",
      "shell-accent": "#00e0ff",
      "shell-bg": "#000000",
      "shell-text": "#f5f5f5",
      "tree-user": "#ffd400",
      "tree-assistant": "#ffffff",
      "tree-tool": "#00e0ff",
      "tree-meta": "#ff9df5",
    },
    light: {
      ...DEFAULT_LIGHT,
      bg: "#ffffff",
      panel: "#ffffff",
      "panel-2": "#ececec",
      border: "#3a3a3a",
      text: "#000000",
      muted: "#333333",
      accent: "#0033cc",
      user: "#dfe7ff",
      "user-text": "#000000",
      "tool-bg": "#ffffff",
      "tool-head-bg": "#eeeeee",
      "tool-border": "#222222",
      "tool-accent": "#0033cc",
      "shell-accent": "#a35200",
      "shell-bg": "#f2f2f2",
      "shell-text": "#000000",
      "tree-user": "#0033cc",
      "tree-assistant": "#000000",
      "tree-tool": "#a35200",
      "tree-meta": "#7a00a8",
    },
  },
  {
    id: "soft",
    name: "부드럽게",
    description: "따뜻한 종이 느낌의 낮은 대비. 오래 읽을 때 눈이 편하다",
    dark: {
      ...DEFAULT_DARK,
      bg: "#1f1c19",
      panel: "#27231f",
      "panel-2": "#302b26",
      border: "#3e3832",
      text: "#e9e1d6",
      muted: "#a89c8d",
      accent: "#d9a35f",
      "accent-text": "#1f1c19",
      user: "#3a3127",
      "user-text": "#efe6da",
      "tool-bg": "#24201c",
      "tool-head-bg": "#2b2621",
      "tool-border": "#433c35",
      "tool-accent": "#8fae7d",
      "shell-accent": "#d9a35f",
      "shell-bg": "#191714",
      "shell-text": "#ded4c6",
      "tree-user": "#d9a35f",
      "tree-assistant": "#b8c9a8",
      "tree-tool": "#a89c8d",
      "tree-meta": "#a89c8d",
    },
    light: {
      ...DEFAULT_LIGHT,
      bg: "#f5efe4",
      panel: "#fbf7f0",
      "panel-2": "#efe7da",
      border: "#ddd2c1",
      text: "#3b342c",
      muted: "#7c7064",
      accent: "#a8641f",
      user: "#efe0c8",
      "user-text": "#3b342c",
      "tool-bg": "#f8f2e8",
      "tool-head-bg": "#f0e6d6",
      "tool-border": "#dccfbb",
      "tool-accent": "#6f8f5a",
      "shell-accent": "#a8641f",
      "shell-bg": "#efe6d7",
      "shell-text": "#3b342c",
      "tree-user": "#a8641f",
      "tree-assistant": "#55744a",
      "tree-tool": "#7c7064",
      "tree-meta": "#7c7064",
    },
  },
  {
    id: "terminal",
    name: "터미널",
    description: "초록 글자의 터미널 느낌. 셸 출력과 명령이 눈에 잘 띈다",
    dark: {
      ...DEFAULT_DARK,
      bg: "#0c120e",
      panel: "#111a14",
      "panel-2": "#17231b",
      border: "#24382a",
      text: "#d6f5dc",
      muted: "#7fa889",
      accent: "#39d98a",
      "accent-text": "#04140a",
      user: "#163222",
      "user-text": "#e0fae6",
      "tool-bg": "#0f1712",
      "tool-head-bg": "#142019",
      "tool-border": "#2a4532",
      "tool-accent": "#39d98a",
      "shell-accent": "#f0c94b",
      "shell-bg": "#050806",
      "shell-text": "#7dff9e",
      "tree-user": "#39d98a",
      "tree-assistant": "#d6f5dc",
      "tree-tool": "#f0c94b",
      "tree-meta": "#7fa889",
    },
    light: {
      ...DEFAULT_LIGHT,
      bg: "#eef4ef",
      panel: "#f8fbf8",
      "panel-2": "#e3ece5",
      border: "#c4d6c8",
      text: "#11261a",
      muted: "#4f6b58",
      accent: "#11804a",
      user: "#d4ecdc",
      "user-text": "#11261a",
      "tool-bg": "#f3f8f4",
      "tool-head-bg": "#e5efe8",
      "tool-border": "#bcd2c2",
      "tool-accent": "#11804a",
      "shell-accent": "#9a6b00",
      "shell-bg": "#0f1912",
      "shell-text": "#8cf5a8",
      "tree-user": "#11804a",
      "tree-assistant": "#11261a",
      "tree-tool": "#9a6b00",
      "tree-meta": "#4f6b58",
    },
  },
];

export interface ThemeSettings {
  v: 1;
  mode: ThemeMode;
  preset: string;
  /** 프리셋 위에 덮어쓴 색 (모드마다) */
  custom: { dark: Partial<Tokens>; light: Partial<Tokens> };
  /** 본문 글자 크기 (px) */
  fontSize: number;
  /** 코드·터미널 출력 글자 크기 (px) */
  codeFontSize: number;
  density: Density;
}

export const DEFAULT_THEME: ThemeSettings = { v: 1, mode: "system", preset: "default", custom: { dark: {}, light: {} }, fontSize: 14, codeFontSize: 12, density: "normal" };

const COLOR = /^(#[0-9a-f]{3,8}|transparent|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;
const clamp = (n: unknown, min: number, max: number, fallback: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback);

function cleanTokens(value: unknown): Partial<Tokens> {
  if (!value || typeof value !== "object") return {};
  const out: Partial<Tokens> = {};
  for (const name of TOKEN_NAMES) {
    const v = (value as Record<string, unknown>)[name];
    if (typeof v === "string" && COLOR.test(v.trim())) out[name] = v.trim();
  }
  return out;
}

/** 저장된 값·붙여 넣은 JSON을 믿을 수 있는 설정으로 고친다 (모르는 값·색이 아닌 값은 버린다) */
export function normalizeTheme(value: unknown): ThemeSettings {
  const v = (value && typeof value === "object" ? value : {}) as Partial<ThemeSettings> & { custom?: { dark?: unknown; light?: unknown } };
  return {
    v: 1,
    mode: v.mode === "dark" || v.mode === "light" ? v.mode : "system",
    preset: PRESETS.some((p) => p.id === v.preset) ? v.preset! : "default",
    custom: { dark: cleanTokens(v.custom?.dark), light: cleanTokens(v.custom?.light) },
    fontSize: clamp(v.fontSize, 11, 20, DEFAULT_THEME.fontSize),
    codeFontSize: clamp(v.codeFontSize, 10, 18, DEFAULT_THEME.codeFontSize),
    density: v.density === "compact" || v.density === "comfortable" ? v.density : "normal",
  };
}

export function schemeOf(settings: ThemeSettings, prefersDark: boolean): Scheme {
  return settings.mode === "system" ? (prefersDark ? "dark" : "light") : settings.mode;
}

export function resolveTokens(settings: ThemeSettings, scheme: Scheme): Tokens {
  const preset = PRESETS.find((p) => p.id === settings.preset) ?? PRESETS[0]!;
  return { ...preset[scheme], ...settings.custom[scheme] };
}

const GAP: Record<Density, string> = { compact: "6px", normal: "10px", comfortable: "16px" };

/** 문서에 입힐 CSS 변수 (이름 → 값) */
export function themeVariables(settings: ThemeSettings, scheme: Scheme): Record<string, string> {
  const tokens = resolveTokens(settings, scheme);
  const vars: Record<string, string> = {};
  for (const name of TOKEN_NAMES) vars[`--${name}`] = tokens[name];
  vars["--font-size"] = `${settings.fontSize}px`;
  vars["--code-font-size"] = `${settings.codeFontSize}px`;
  vars["--chat-gap"] = GAP[settings.density];
  // 답변 배경이 있으면 카드처럼 안쪽 여백을 둔다
  vars["--assistant-pad"] = tokens["assistant-bg"] === "transparent" ? "0" : "8px 12px";
  return vars;
}

// ───────────────────────── 저장·입히기 ─────────────────────────

export const THEME_KEY = "pi-desktop.theme";
export const THEME_EVENT = "pi-theme-changed";
export const THEME_OPEN_EVENT = "pi-theme-open";

export function loadTheme(): ThemeSettings {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    return raw ? normalizeTheme(JSON.parse(raw)) : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function saveTheme(settings: ThemeSettings): void {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify(settings));
  } catch {
    // 기억하지 못해도 이번 화면에는 입힌다
  }
  applyTheme(settings);
  window.dispatchEvent(new CustomEvent<ThemeSettings>(THEME_EVENT, { detail: settings }));
}

const prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** 이 문서에 테마를 입힌다 */
export function applyTheme(settings: ThemeSettings, doc: Document = document): void {
  const scheme = schemeOf(settings, prefersDark());
  const root = doc.documentElement;
  for (const [name, value] of Object.entries(themeVariables(settings, scheme))) root.style.setProperty(name, value);
  root.style.setProperty("color-scheme", scheme);
  root.dataset.theme = scheme;
  root.dataset.themePreset = settings.preset;
}

/** 지금 이 문서가 따르는 테마 (iframe은 맨 위 창이 보낸 것) */
let current: () => ThemeSettings = loadTheme;

/** 저장된 테마를 입히고, 시스템 모드면 OS의 다크/라이트가 바뀔 때 다시 입힌다 (맨 위 창이 시작할 때 부른다) */
export function startTheme(): void {
  applyTheme(current());
  if (typeof matchMedia === "function") matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(current()));
  // 다른 창(새 창으로 연 작업 공간)에서 바꾸면 따라간다
  window.addEventListener("storage", (e) => {
    if (e.key !== THEME_KEY) return;
    current = loadTheme;
    applyTheme(current());
  });
}

/** 테마 창을 연다 (메뉴 명령) */
export function openThemeDialog(): void {
  window.dispatchEvent(new Event(THEME_OPEN_EVENT));
}

/** 맨 위 창 → 작업 공간 화면(iframe)에 테마를 보낸다 */
export function postThemeTo(target: Window, settings: ThemeSettings = loadTheme()): void {
  target.postMessage({ type: "pi-theme:apply", settings }, "*");
}

/**
 * Agent·Mate 화면에서 부른다. 같은 저장소를 읽을 수 있으면 바로 입히고, 맨 위 창이 보내는 테마도 받는다
 * (Electron의 file:// iframe은 저장소가 따로일 수 있다).
 */
export function installThemeBridge(): void {
  startTheme();
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || window.parent === window) return;
    const data = e.data as { type?: unknown; settings?: unknown } | null;
    if (data?.type !== "pi-theme:apply") return;
    const settings = normalizeTheme(data.settings);
    current = () => settings;
    applyTheme(settings);
  });
}
