import type { ChatLine, DutyDraft, DutyView, InboxView, PiSetupView, RunRecord, RunStatus } from "../shared/api";

type Trigger = DutyDraft["trigger"];

export const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"];

export const PROFILE_LABELS: Record<DutyDraft["profile"], { name: string; hint: string }> = {
  observe: { name: "보고", hint: "읽기만 하고, 실행마다 결과 한 건을 인박스에 남깁니다" },
  propose: { name: "제안", hint: "읽기만 하고, 알릴 것이 있을 때만 골라 인박스에 남깁니다" },
  act: {
    name: "고치기",
    hint: "별도 작업 공간(git worktree)에서 고치고, 인박스에서 \"적용\"을 눌러야 내 폴더에 들어옵니다 (git 저장소만)",
  },
};

export function triggerLabel(trigger: Trigger): string {
  switch (trigger.kind) {
    case "manual":
      return "직접 실행";
    case "interval": {
      const every = trigger.minutes % 60 === 0 ? `${trigger.minutes / 60}시간마다` : `${trigger.minutes}분마다`;
      const days = trigger.weekdays?.length ? `${trigger.weekdays.map((d) => WEEKDAY_LABELS[d]).join("·")} ` : "";
      return trigger.from ? `${days}${trigger.from}~${trigger.to} ${every}` : `${days}${every}`;
    }
    case "daily": {
      const days = trigger.weekdays?.length ? trigger.weekdays.map((d) => WEEKDAY_LABELS[d]).join("·") : "매일";
      return `${days} ${trigger.time}`;
    }
    case "git":
      return "새 커밋이 생기면";
    case "files":
      return "파일이 바뀌면";
    case "poll":
      return `"${trigger.command}" 결과가 바뀌면 (${trigger.minutes}분마다 확인)`;
    case "session":
      return "작업을 마치면 (Pi 세션이 끝나면)";
  }
}

/** 임무 폼의 "언제" 선택지 */
export const TRIGGER_KINDS: Array<{ kind: Trigger["kind"]; label: string }> = [
  { kind: "manual", label: "직접 실행만" },
  { kind: "interval", label: "일정 간격" },
  { kind: "daily", label: "정한 시각" },
  { kind: "git", label: "저장소 변화 (새 커밋·브랜치)" },
  { kind: "files", label: "파일 변화 (저장 후 잠잠해지면)" },
  { kind: "poll", label: "명령 결과 변화" },
  { kind: "session", label: "작업을 마치면 (이 폴더의 Pi 세션이 끝나면)" },
];

export const TRIGGER_HINTS: Record<Trigger["kind"], string> = {
  manual: "\"지금 실행\"을 누를 때만 돕니다.",
  interval: "앱을 닫아도 실행기가 돌며 간격을 지킵니다. 시간대를 정하면 그 안에서만 돕니다 (시간대가 열리면 바로 한 번, 그 뒤 간격마다).",
  daily: "앱을 닫아도 실행기가 돌며 시간표를 지킵니다. PC가 꺼져 있던 동안 놓친 실행은 한 번만 따라잡습니다.",
  git: "30초마다 브랜치·커밋을 확인합니다. 임무를 만들 때의 커밋은 기준으로만 삼습니다.",
  files: "작업 폴더의 파일 저장을 지켜봅니다 (.git·node_modules·빌드 결과 제외). 저장이 몰리면 잠잠해진 뒤 한 번 돕니다.",
  poll: "읽기 명령 하나(|·&& 없이)를 정한 간격마다 돌려 출력이 바뀌면 돕니다. 시각처럼 매번 바뀌는 출력은 피하세요.",
  session:
    "Pi Desktop·터미널 Pi로 이 폴더(또는 하위 폴더)에서 한 작업이 끝나면(세션이 몇 분 조용하면) 돕니다. 활동 탭에서 활동 관찰을 켜야 합니다. 예: 방금 고친 코드 검토, 빠진 테스트 찾기.",
};

/** 계기 종류를 바꿀 때의 기본값 */
export function defaultTrigger(kind: Trigger["kind"]): Trigger {
  switch (kind) {
    case "manual":
      return { kind };
    case "interval":
      return { kind, minutes: 60 };
    case "daily":
      return { kind, time: "09:00", weekdays: [1, 2, 3, 4, 5] };
    case "git":
      return { kind, cooldownMinutes: 15 };
    case "files":
      return { kind, quietSeconds: 60, cooldownMinutes: 15 };
    case "poll":
      return { kind, command: "gh run list --limit 5", minutes: 30 };
    case "session":
      return { kind, cooldownMinutes: 15 };
  }
}

export const STATUS_LABELS: Record<RunStatus, string> = {
  running: "실행 중",
  done: "완료",
  failed: "실패",
  timeout: "시간 초과",
  budget: "비용 상한",
};

export const REASON_LABELS: Record<RunRecord["reason"], string> = {
  manual: "지금 실행",
  schedule: "시간표",
  change: "변화 감지",
  observe: "활동 관찰",
};

/** "3분 전", "어제 09:00" 처럼 짧게 */
export function relativeTime(ms: number, now: number): string {
  const diff = now - ms;
  const abs = Math.abs(diff);
  const future = diff < 0;
  if (abs < 60_000) return future ? "곧" : "방금";
  if (abs < 3_600_000) return `${Math.round(abs / 60_000)}분 ${future ? "뒤" : "전"}`;
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const dayDiff = Math.round((startOfDay(ms) - startOfDay(now)) / 86_400_000);
  if (dayDiff === 0) return `오늘 ${time}`;
  if (dayDiff === -1) return `어제 ${time}`;
  if (dayDiff === 1) return `내일 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function durationLabel(run: RunRecord): string {
  if (!run.endedAt) return "";
  const sec = Math.max(0, Math.round((run.endedAt - run.startedAt) / 1000));
  return sec < 60 ? `${sec}초` : `${Math.floor(sec / 60)}분 ${sec % 60}초`;
}

export function costLabel(usd: number | undefined): string {
  if (!usd) return "";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

/** 새 제안 / 처리한 제안으로 나눈다 (각각 새것부터) */
export function splitInbox(items: InboxView[]): { fresh: InboxView[]; handled: InboxView[] } {
  return { fresh: items.filter((i) => !i.status), handled: items.filter((i) => !!i.status) };
}

/** 다음 실행 안내 */
export function nextRunLabel(duty: DutyView, now: number, paused: boolean): string {
  if (!duty.enabled) return "꺼짐";
  if (duty.queued) return "실행 대기 중";
  if (duty.trigger.kind === "manual") return "직접 실행만";
  if (paused) return duty.pendingChange ? `변화 감지됨 · 일시 정지됨` : "일시 정지됨";
  if (duty.pendingChange) {
    const when = duty.nextRunAt === undefined || duty.nextRunAt <= now ? "곧 실행" : `${relativeTime(duty.nextRunAt, now)} 실행`;
    return `${duty.pendingChange.cause} · ${when}`;
  }
  if (duty.trigger.kind === "session") return "작업이 끝나길 기다리는 중";
  if (duty.trigger.kind === "git" || duty.trigger.kind === "files" || duty.trigger.kind === "poll") return "변화를 지켜보는 중";
  if (duty.nextRunAt === undefined) return "";
  return duty.nextRunAt <= now ? "곧 실행" : `다음: ${relativeTime(duty.nextRunAt, now)}`;
}

export interface SetupIssue {
  kind: "no-pi" | "no-models" | "git-bash" | "model";
  level: "bad" | "warn";
  title: string;
  detail: string;
}

/** Pi 준비 상태에서 사용자에게 알릴 것 (없으면 빈 배열) */
export function piSetupIssues(setup: PiSetupView, model: string): SetupIssue[] {
  const issues: SetupIssue[] = [];
  if (setup.stage === "no-pi") {
    issues.push({
      kind: "no-pi",
      level: "bad",
      title: "Pi가 설치되어 있지 않습니다",
      detail: "Mate는 지금 호스트의 Pi로 일합니다. Pi 관리에서 이 호스트에 Pi를 설치하고 로그인하세요.",
    });
    return issues;
  }
  if (setup.stage === "no-models") {
    issues.push({
      kind: "no-models",
      level: "bad",
      title: "쓸 수 있는 모델이 없습니다",
      detail: `Pi ${setup.pi?.version ?? ""}는 있지만 로그인한 프로바이더가 없습니다. Pi 관리의 "프로바이더"에서 로그인하세요.${setup.modelsError ? ` (${setup.modelsError})` : ""}`,
    });
  } else if (model && !setup.models.some((m) => `${m.provider}/${m.id}` === model)) {
    issues.push({
      kind: "model",
      level: "warn",
      title: `기본 모델 ${model}을(를) Pi에서 쓸 수 없습니다`,
      detail: "로그인하지 않은 프로바이더이거나 이름이 다릅니다. 설정에서 목록의 모델을 고르세요.",
    });
  }
  if (setup.gitBash && !setup.gitBash.found) {
    issues.push({
      kind: "git-bash",
      level: "warn",
      title: "Git Bash가 없어 bash 명령을 쓸 수 없습니다",
      detail: "Windows에서 Pi의 bash 도구는 Git for Windows가 필요합니다. 없으면 git·gh로 살펴보는 임무가 실패합니다.",
    });
  }
  return issues;
}

/** 새 임무 폼의 빈 값과 템플릿 (설계 DESIGN-MATE.md §1의 쓰임 예) */
export function emptyDraft(cwd = ""): DutyDraft {
  return { name: "", enabled: true, cwd, prompt: "", profile: "propose", trigger: { kind: "manual" } };
}

export const DUTY_TEMPLATES: Array<{ label: string; draft: Omit<DutyDraft, "cwd"> }> = [
  {
    label: "아침 브리핑",
    draft: {
      name: "아침 브리핑",
      enabled: true,
      profile: "observe",
      trigger: { kind: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
      prompt:
        "이 저장소의 상태를 살펴 오늘 할 일을 정리하라. git status·최근 커밋, 열린 PR과 CI 상태(gh pr list, gh run list)를 확인하고 " +
        "주의할 것과 이어서 할 일을 세 줄 이내로 요약하라.",
    },
  },
  {
    label: "CI 확인",
    draft: {
      name: "CI 확인",
      enabled: true,
      profile: "propose",
      trigger: { kind: "interval", minutes: 60 },
      prompt:
        "gh run list --limit 5와 gh pr checks로 최근 CI를 확인하라. 실패한 것이 있으면 gh run view --log-failed로 원인을 찾아 " +
        "고칠 방법을 제안하라. 모두 통과했으면 아무것도 남기지 마라.",
    },
  },
  {
    label: "의존성 점검",
    draft: {
      name: "의존성 점검",
      enabled: true,
      profile: "propose",
      trigger: { kind: "daily", time: "10:00", weekdays: [1] },
      prompt: "npm outdated와 npm audit로 오래되었거나 취약한 의존성을 확인하고, 올릴 만한 것과 이유를 제안하라.",
    },
  },
];

/** 허용 이름을 화면에 보일 글로 (MCP 도구는 "MCP 서버 · 도구", 명령은 그대로) */
export function grantLabel(name: string): string {
  const { kind, tool } = grantParts(name);
  return kind === "명령" ? tool : `${kind} · ${tool}`;
}

/** 허용 이름을 종류(명령·확장·MCP <서버>)와 이름으로 나눈다. 칩에 종류를 흐리게, 이름을 굵게 보인다 */
export function grantParts(name: string): { kind: string; tool: string } {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return { kind: `MCP ${mcp[1]}`, tool: mcp[2]! };
  if (name.startsWith("ext__")) return { kind: "확장", tool: name.slice("ext__".length) };
  return { kind: "명령", tool: name };
}

/** 임무의 스킬 고르기를 바꾼다: 전부(undefined) ↔ 고르기(목록), 고르기에서 하나 켜고 끄기 */
export function toggleSkill(current: string[] | undefined, all: string[], name: string): string[] {
  const picked = new Set(current ?? all);
  if (picked.has(name)) picked.delete(name);
  else picked.add(name);
  return all.filter((n) => picked.has(n));
}

/** 토큰 수를 짧게: 950 → "950", 12_300 → "12.3k", 1_500_000 → "1.5M" */
export function formatTokens(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "–";
  const trim = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, ""));
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return `${trim(value / 1000)}k`;
  return `${trim(value / 1_000_000)}M`;
}

/**
 * 사용자가 만든 임무만 (임무 탭). 대화·휴대폰 지시(ask·fix)와 "Mate에게 맡기기"는 한 번만 도는 실행이라
 * 임무 탭에 두지 않고 실행 기록에서만 본다 (mate-runner chat/commands.ts의 isOneOff와 같은 규칙)
 */
export function userDuties<T extends { id: string }>(duties: T[]): T[] {
  return duties.filter((d) => !/^(phone|chat|delegated)-/.test(d.id));
}

/** folder가 base와 같거나 그 안에 있는지 (Windows 경로는 대소문자·구분자를 가리지 않는다) */
export function insideFolder(folder: string, base: string): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return /^[a-z]:/i.test(s) ? s.toLowerCase() : s;
  };
  const f = norm(folder);
  const b = norm(base);
  return f === b || f.startsWith(`${b}/`);
}

/** "Mate에게 자세히 묻기": 제안 내용을 대화로 보낼 글 */
export function askAboutText(item: InboxView): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  return [
    `이 제안을 자세히 설명해 줘: 무엇이 문제인지, 원인으로 짐작되는 것, 그냥 두면 어떻게 되는지, 내가 확인하거나 할 일을 순서대로.`,
    "",
    `제목: ${item.title}`,
    cut(item.summary, 1200),
    ...(item.detail ? ["", "자세한 내용:", cut(item.detail, 2000)] : []),
    ...(item.followUp ? ["", `맡길 일: ${cut(item.followUp.prompt, 600)}`] : []),
  ].join("\n");
}

/** 다음 입력 예측에 넣을 최근 말 수 (새 대화 구분선 뒤에서) */
const NEXT_PROMPT_LINES = 8;
/** 끝난 지 이보다 오래된 답에는 예측하지 않는다 (화면을 다시 열 때) */
const NEXT_PROMPT_FRESH_MS = 60_000;

/**
 * 다음 입력 예측(Pi Desktop next-prompt.ts)에 보낼 Mate 대화 요약.
 * 마지막 말이 방금 온 Mate의 답(reply)일 때만 만든다. 알림·실행 결과·질문(선택지로 답한다) 뒤에는 예측하지 않는다.
 */
export function mateNextPromptTranscript(lines: readonly ChatLine[], now: number): string | undefined {
  const start = lines.findLastIndex((l) => l.kind === "divider") + 1;
  const talk = lines.slice(start).filter((l) => l.kind !== "expire" && l.kind !== "notice" && l.text.trim());
  const last = talk.at(-1);
  if (!last || last.role !== "mate" || (last.kind !== undefined && last.kind !== "reply") || now - last.at > NEXT_PROMPT_FRESH_MS) return undefined;
  if (!talk.some((l) => l.role === "user")) return undefined;
  const clip = (text: string) => (text.length > 800 ? `${text.slice(0, 397)} […] ${text.slice(-397)}` : text);
  return talk
    .slice(-NEXT_PROMPT_LINES)
    .map((l) => `${l.role === "user" ? "User" : l.kind === "result" ? "Agent (task result)" : "Agent"}: ${clip(l.text.trim())}`)
    .join("\n\n");
}
