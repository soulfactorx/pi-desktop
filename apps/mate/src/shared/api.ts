import type { ChatLine, InboxItem } from "@pi-desktop/mate-kit/shared";
import type { NextPromptParams, NextPromptResult } from "@pi-desktop/host-protocol/messages";
import type {
  ActivityRecord,
  Duty,
  InboxStatus,
  MateConfig,
  MateTrashItem,
  ProjectSnapshot,
  RunnerState,
  RunRecord,
  RunStatus,
} from "@pi-desktop/mate-runner/types";
import type { PiReadiness } from "@pi-desktop/mate-runner/pi-readiness";
import type { EmergencyLock, PcCommandRecord } from "@pi-desktop/mate-runner/power-types";
import type { ChatView, DutyDraft, DutyView, InboxView, ObserveView, Overview, RunnerView, TranscriptItem } from "@pi-desktop/mate-runner/view-types";

export type { ChatView, DutyDraft, DutyView, InboxView, ObserveView, Overview, RunnerView, TranscriptItem };
import type { SkillInput, SkillView } from "@pi-desktop/agent-kit/skill-types";
import type { UsageRange, UsageSummary } from "@pi-desktop/agent-kit/usage-types";
import type { TunableItem } from "@pi-desktop/agent-kit/tunables-core";
import type { McpCheckResult, McpServerView } from "@pi-desktop/pi-isolation/mcp-presets";
import type { AppId, Importables, PackageResult, PackageView } from "@pi-desktop/pi-resources/types";
import type { SshHostConfig } from "@pi-desktop/host-deploy/types";
import type { FsListDirResult } from "@pi-desktop/host-protocol/messages";

export type { FsListDirResult, SshHostConfig };

/** 고를 수 있는 호스트 (DESIGN-MATE-REMOTE.md §3.1) */
/** 대화에 붙이는 이미지 (base64, data: 머리 없이) */
export interface ChatImage {
  name: string;
  mimeType: string;
  data: string;
}

export interface HostView {
  id: string;
  kind: "local" | "wsl" | "ssh";
  label: string;
}

/** 지금 호스트. 원격이면 실행기가 붙은 뒤 그 호스트의 Mate 홈·사용자 홈이 채워진다 */
export interface CurrentHost {
  id: string;
  remote: boolean;
  home?: string;
  userHome?: string;
}

export type { McpCheckResult, McpServerView, SkillInput, SkillView, UsageRange, UsageSummary };

export type { PiReadiness };

/** Pi 준비 상태 (확인한 시각과 함께) */
export interface PiSetupView extends PiReadiness {
  checkedAt: number;
}

export type { ActivityRecord, ChatLine, Duty, InboxItem, InboxStatus, MateConfig, MateTrashItem, ProjectSnapshot, RunRecord, RunStatus };

export const IpcChannels = {
  overview: "mate:overview",
  saveDuty: "mate:save-duty",
  deleteDuty: "mate:delete-duty",
  deleteRun: "mate:delete-run",
  clearChat: "mate:clear-chat",
  systemDigest: "mate:system-digest",
  systemClear: "mate:system-clear",
  observeRetry: "mate:observe-retry",
  emergencyStop: "mate:emergency-stop",
  emergencyUnlock: "mate:emergency-unlock",
  pcLog: "mate:pc-log",
  telegramRetry: "mate:telegram-retry",
  restoreTrash: "mate:restore-trash",
  emptyTrash: "mate:empty-trash",
  runNow: "mate:run-now",
  setInbox: "mate:set-inbox",
  saveConfig: "mate:save-config",
  pickDirectory: "mate:pick-directory",
  restartRunner: "mate:restart-runner",
  revealHome: "mate:reveal-home",
  readSession: "mate:read-session",
  applyChange: "mate:apply-change",
  delegate: "mate:delegate",
  discardChange: "mate:discard-change",
  getAutostart: "mate:get-autostart",
  setAutostart: "mate:set-autostart",
  piReadiness: "mate:pi-readiness",
  openPiManager: "mate:open-pi-manager",
  telegramView: "mate:telegram-view",
  telegramSetToken: "mate:telegram-set-token",
  telegramRemove: "mate:telegram-remove",
  telegramPair: "mate:telegram-pair",
  telegramUnpair: "mate:telegram-unpair",
  telegramTest: "mate:telegram-test",
  chatSend: "mate:chat-send",
  nextPrompt: "mate:next-prompt",
  listHosts: "mate:list-hosts",
  currentHost: "mate:current-host",
  setHost: "mate:set-host",
  openSshHosts: "mate:open-ssh-hosts",
  listDir: "mate:list-dir",
  makeDir: "mate:make-dir",
  applyInstall: "mate:apply-install",
  describeInstall: "mate:describe-install",
  skillsList: "mate:skills-list",
  skillSave: "mate:skill-save",
  skillDelete: "mate:skill-delete",
  skillOpenFolder: "mate:skill-open-folder",
  listMcp: "mate:list-mcp",
  tunablesList: "mate:tunables-list",
  tunableSet: "mate:tunable-set",
  appTunablesList: "mate:app-tunables-list",
  appTunableSet: "mate:app-tunable-set",
  usageSummary: "mate:usage-summary",
  addMcpPreset: "mate:add-mcp-preset",
  setMcpEnabled: "mate:set-mcp-enabled",
  removeMcp: "mate:remove-mcp",
  mcpReadText: "mate:mcp-read-text",
  mcpWriteText: "mate:mcp-write-text",
  checkMcp: "mate:check-mcp",
  packagesList: "mate:packages-list",
  packageInstall: "mate:package-install",
  packageRemove: "mate:package-remove",
  importList: "mate:import-list",
  importSkill: "mate:import-skill",
  changed: "mate:changed",
  /** main → 화면: 이 탭을 연다 (알림을 누름) */
  openTab: "mate:open-tab",
} as const;


/** 휴대폰(텔레그램) 연결 상태 */
export interface TelegramView {
  hasToken: boolean;
  /** 토큰이 저장돼 있지만 이 앱이 풀 수 없다 (단독 Mate 앱이나 다른 PC에서 저장한 토큰). 다시 넣어야 한다 */
  tokenUnreadable?: boolean;
  botName?: string;
  tokenHint?: string;
  paired: boolean;
  chatName?: string;
  /** 지금 쓸 수 있는 연결 코드 */
  pairingCode?: string;
  pairingExpires?: number;
  lastPollAt?: number;
  lastError?: string;
  /** 잇달아 실패한 횟수와 다음 재시도 시각 (막힌 네트워크면 간격이 15·30분으로 늘어난다) */
  failures?: number;
  nextRetryAt?: number;
  /** 실행기가 지금 쓰는 프록시 (계정은 가림) */
  proxy?: string;
  /** OS 키체인을 쓸 수 있는지 (없으면 토큰을 저장할 수 없음) */
  keychain: boolean;
}

export interface AutostartView {
  supported: boolean;
  enabled: boolean;
  reason?: string;
}








export interface MateApi {
  overview(): Promise<Overview>;
  saveDuty(draft: DutyDraft): Promise<Duty>;
  /** 임무를 휴지통으로 옮긴다 */
  deleteDuty(id: string): Promise<void>;
  /** 실행 기록을 세션 파일과 함께 휴지통으로 옮긴다 */
  deleteRun(id: string): Promise<void>;
  /** 대화 기록을 휴지통으로 옮긴다 (다음 말부터 새 대화). 지울 것이 없었으면 false */
  clearChat(): Promise<boolean>;
  /** 시스템 관찰: 분석을 켜면 모델에게 보낼 요약 (미리 보기) */
  systemDigest(): Promise<string>;
  /** 시스템 관찰이 모은 기록을 모두 지운다 */
  systemClear(): Promise<void>;
  /** 실패한 관찰(API 키 만료 등)을 다시 한다. 다시 할 일 수 */
  observeRetry(): Promise<number>;
  /** 비상 정지: 도는 일을 모두 멈추고 Mate를 잠근다 (docs/MATE-REMOTE-CONTROL.md) */
  emergencyStop(): Promise<EmergencyLock>;
  /** 잠금 해제. 확인 글("잠금 해제")을 그대로 넣어야 한다 */
  emergencyUnlock(phrase: string): Promise<void>;
  /** PC 조작으로 묻고 실행한 명령 기록 (최근 것부터) */
  pcLog(): Promise<PcCommandRecord[]>;
  /** 휴지통 항목을 원래 자리로 되살린다 */
  restoreTrash(id: string): Promise<void>;
  /** 휴지통을 비운다 (ids가 없으면 전부). 정말 지운 항목 수 */
  emptyTrash(ids?: string[]): Promise<number>;
  /** Mate가 제안한 설치(스킬 초안·MCP 서버·다른 앱 스킬 복사)를 적용한다. 사용자에게 보일 한 줄을 돌려준다 */
  applyInstall(itemId: string): Promise<string>;
  /** 설치 제안을 적용하기 전에 보일 내용 (Markdown) */
  describeInstall(itemId: string): Promise<string>;
  /** 호스트 목록 (로컬, WSL 배포판, 등록한 SSH 호스트) */
  listHosts(): Promise<HostView[]>;
  currentHost(): Promise<CurrentHost>;
  /** 호스트를 바꾼다. stopPrevious면 앞 호스트의 실행기를 멈춘다. 다시 붙고 화면을 새로 읽는다 */
  setHost(hostId: string, stopPrevious: boolean): Promise<void>;
  /** SSH 호스트를 더하거나 고친다: Pi 작업 공간의 "SSH 호스트 관리"를 연다 (목록은 Pi 작업 공간과 함께 쓴다) */
  openSshHosts(): Promise<void>;
  /** 그 호스트의 폴더를 실행기로 훑는다 (원격 호스트의 폴더 고르기) */
  listDir(path?: string): Promise<FsListDirResult>;
  makeDir(parent: string, name: string): Promise<string>;
  /** Mate 홈 skills/의 스킬 (DESIGN-APPS.md §3.4) */
  skillsList(): Promise<SkillView[]>;
  /** 스킬을 만들거나 고친다. previous가 있으면 그 이름의 스킬을 고친다(이름 바꾸기 포함) */
  skillSave(previous: string | undefined, input: SkillInput): Promise<void>;
  /** 스킬을 휴지통으로 옮긴다 */
  skillDelete(name: string): Promise<void>;
  skillOpenFolder(): Promise<void>;
  /** Mate 홈 mcp.json의 서버 (키 값은 보내지 않는다) */
  listMcp(): Promise<McpServerView[]>;
  /** 설정으로 꺼낸 프롬프트와 수치 (그 호스트의 Mate 홈, DESIGN-APPS.md §7) */
  tunablesList(): Promise<TunableItem[]>;
  /** 값을 바꾼다. null이면 기본값으로 되돌린다 */
  tunableSet(id: string, value: number | string | null): Promise<TunableItem>;
  /** 이 앱(이 PC의 메인)의 수치 */
  appTunablesList(): Promise<TunableItem[]>;
  appTunableSet(id: string, value: number | string | null): Promise<TunableItem>;
  /** 기간별 토큰·비용 (Mate 대화와 임무 실행) */
  usageSummary(range: UsageRange): Promise<UsageSummary>;
  /** 미리 정한 서버를 넣는다. 키가 필요한 서버는 key를 env에 넣는다 */
  addMcpPreset(id: string, key?: string): Promise<McpServerView[]>;
  setMcpEnabled(name: string, enabled: boolean): Promise<McpServerView[]>;
  removeMcp(name: string): Promise<McpServerView[]>;
  /** mcp.json 원문 (없으면 빈 설정을 만든다). 앱 안에서 고친다 (웹·원격 호스트에서도) */
  mcpReadText(): Promise<{ path: string; text: string }>;
  /** 고친 mcp.json 원문을 저장한다. JSON이 틀리면 오류 */
  mcpWriteText(text: string): Promise<McpServerView[]>;
  /** 서버마다 연결해 보고 결과를 받는다 (pi mcp list) */
  checkMcp(): Promise<McpCheckResult>;
  /** Mate 홈에 설치한 Pi 패키지(확장) (DESIGN-APPS.md §3.5). 도구는 처음 쓸 때 허용을 묻는다 */
  packagesList(): Promise<PackageView[]>;
  packageInstall(source: string): Promise<PackageResult>;
  packageRemove(source: string): Promise<PackageResult>;
  /** 다른 앱(Pi Desktop·Agent)에서 가져올 수 있는 스킬·패키지 */
  importList(): Promise<Importables>;
  importSkill(from: AppId, name: string): Promise<void>;
  runNow(id: string): Promise<void>;
  setInbox(ids: string[], status: InboxStatus | undefined): Promise<void>;
  saveConfig(
    patch: Partial<Omit<MateConfig, "observe" | "telegram" | "power">> & {
      power?: Partial<MateConfig["power"]>;
      observe?: Partial<MateConfig["observe"]>;
      telegram?: Partial<MateConfig["telegram"]>;
    },
  ): Promise<MateConfig>;
  pickDirectory(): Promise<string | undefined>;
  restartRunner(): Promise<RunnerView>;
  revealHome(): Promise<void>;
  /** 실행 기록의 Pi 세션을 대화 형태로 읽는다 */
  readSession(runId: string): Promise<TranscriptItem[]>;
  /** act 변경을 내 작업 폴더에 적용한다 (커밋하지 않은 변경으로) */
  applyChange(itemId: string): Promise<void>;
  /** act 변경과 그 작업 공간을 버린다 */
  discardChange(itemId: string): Promise<void>;
  /** 제안의 맡길 일을 그 폴더에서 바로 실행한다 (git 저장소면 고치기) */
  /** 제안의 맡길 일을 고치기로 실행한다. folder를 주면 그 폴더에서 (제안이 폴더를 모를 때) */
  delegate(itemId: string, folder?: string): Promise<void>;
  /** 로그인할 때 실행기 시작 (설치본만) */
  getAutostart(): Promise<AutostartView>;
  setAutostart(enabled: boolean): Promise<AutostartView>;
  /** Pi 준비 상태 (설치·로그인·모델). refresh면 캐시를 버리고 다시 확인 */
  piReadiness(refresh?: boolean): Promise<PiSetupView>;
  /** Pi 관리(설치·로그인·모델)를 연다. Pi 관리는 Pi 작업 공간에만 있다 */
  openPiManager(): Promise<void>;
  /** 휴대폰(텔레그램) 연결 */
  telegramView(): Promise<TelegramView>;
  /** 봇 토큰을 확인하고 암호화해 저장한 뒤 실행기를 다시 띄운다 */
  telegramSetToken(token: string): Promise<TelegramView>;
  telegramRemove(): Promise<TelegramView>;
  /** 10분짜리 연결 코드를 만든다 */
  telegramPair(): Promise<TelegramView>;
  telegramUnpair(): Promise<TelegramView>;
  telegramTest(): Promise<void>;
  /** 휴대폰 연결을 기다리지 않고 지금 다시 시도한다 */
  telegramRetry(): Promise<TelegramView>;
  /**
   * Mate에게 말한다 ("/"로 시작하면 명령). answerTo는 Mate 질문에 답할 때 그 질문 줄 id.
   * images는 붙여넣거나 고른 이미지 (4장, 한 장 5MB까지)
   */
  chatSend(text: string, answerTo?: string, images?: ChatImage[]): Promise<void>;
  /** 다음 입력 예측: 대화 요약으로 사용자가 다음에 칠 말을 한 줄로 (실행기가 Pi를 도구 없이 한 번 돌린다) */
  nextPrompt(params: NextPromptParams): Promise<NextPromptResult>;
  /** Mate 홈의 파일이 바뀌면 불린다. 해제 함수를 돌려준다 */
  onChanged(listener: () => void): () => void;
  /** 알림을 눌러 열 탭 ("chat" | "runs" | "inbox") */
  onOpenTab(listener: (tab: string) => void): () => void;
}
