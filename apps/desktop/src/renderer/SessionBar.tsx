import { useCallback, useEffect, useRef, useState } from "react";
import { compactionTrigger, resolveCompaction, type CompactionSettings } from "./context-breakdown";
import { ContextPanel } from "./ContextPanel";
import { formatCost, formatPercent, formatTokens } from "./format";
import { ModelPicker } from "./ModelPicker";
import type { SessionInfo } from "./use-session-info";

const THINKING_LABELS: Record<string, string> = {
  off: "끔",
  minimal: "최소",
  low: "낮음",
  medium: "보통",
  high: "높음",
  xhigh: "매우 높음",
  max: "최대",
};

interface Props {
  info: SessionInfo;
  running: boolean;
  disabled: boolean;
  /** 컨텍스트 자세히 보기·압축 설정 읽기에 쓴다 */
  hostId: string;
  sessionId: string;
  cwd: string;
  onModel: (provider: string, id: string) => void;
  onThinking: (level: string) => void;
  onCompact: (instructions?: string) => void;
  onAutoCompaction: (enabled: boolean) => void;
  /** Pi 관리 → 설정 (압축 설정 바꾸기) */
  onOpenSettings: () => void;
  treeOpen: boolean;
  onToggleTree: () => void;
  /** /model·메뉴에서 모델 선택기를 연다 */
  modelPickerRequest?: { seq: number; query?: string };
}

/** 이 세션의 압축 설정 (사용자·프로젝트 settings.json, 모델별 덮어쓰기). 못 읽으면 Pi 기본값 */
function useCompactionSettings(hostId: string, cwd: string, modelKey: string | undefined): [CompactionSettings, () => void] {
  const [settings, setSettings] = useState<CompactionSettings>(() => resolveCompaction(undefined, undefined, modelKey));
  const load = useCallback(() => {
    void Promise.all([
      window.piDesktop.settingsRead(hostId).catch(() => undefined),
      window.piDesktop.settingsRead(hostId, { scope: "project", cwd }).catch(() => undefined),
    ]).then(([user, project]) => setSettings(resolveCompaction(user?.values, project?.values, modelKey)));
  }, [hostId, cwd, modelKey]);
  useEffect(load, [load]);
  return [settings, load];
}

/** 모델·thinking 수준·컨텍스트 사용량(누르면 자세히)·지금 압축·자동 압축·비용 (설계 §4.1 상단 바) */
export function SessionBar(props: Props) {
  const { info, running, disabled, onModel, onThinking, onCompact, onAutoCompaction, treeOpen, onToggleTree } = props;
  const usage = info.stats?.contextUsage;
  const percent = usage?.percent ?? null;
  const modelKey = info.model ? `${info.model.provider}/${info.model.id}` : undefined;
  const [compaction, reloadCompaction] = useCompactionSettings(props.hostId, props.cwd, modelKey);
  const trigger = compactionTrigger(usage?.contextWindow ?? info.model?.contextWindow, compaction.reserveTokens);
  const triggerPercent = trigger?.percent;
  const level = percent === null ? "unknown" : triggerPercent !== undefined && percent >= triggerPercent - 5 ? "high" : percent >= 60 ? "mid" : "low";
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const autoOn = info.autoCompaction ?? false;

  return (
    <section className="session-bar">
      <div className="field">
        <span>모델</span>
        <ModelPicker
          models={info.models}
          current={info.model}
          disabled={disabled || running}
          onPick={(model) => onModel(model.provider, model.id)}
          openRequest={props.modelPickerRequest}
        />
      </div>

      <label className="field">
        <span>Thinking</span>
        <select
          value={info.thinkingLevel ?? ""}
          disabled={disabled || running || info.thinkingLevels.length <= 1}
          onChange={(e) => onThinking(e.target.value)}
        >
          {info.thinkingLevels.length === 0 && <option value="">–</option>}
          {info.thinkingLevels.map((l) => (
            <option key={l} value={l}>
              {THINKING_LABELS[l] ?? l}
            </option>
          ))}
        </select>
      </label>

      {/* 컨텍스트: 누르면 자세히, 바로 옆에 지금 압축·자동 압축 */}
      <div className="context-group" ref={anchor}>
        <button
          type="button"
          className={`usage ${level}${open ? " open" : ""}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => {
            if (!open) reloadCompaction();
            setOpen(!open);
          }}
          title={
            usage
              ? `컨텍스트 ${formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)} 토큰` +
                (percent === null ? " (압축 직후라 다음 응답 뒤에 갱신됩니다)" : "") +
                "\n누르면 무엇이 컨텍스트를 차지하는지 자세히 봅니다"
              : "사용량 정보 없음"
          }
        >
          <span className="usage-label">컨텍스트</span>
          <span className="usage-track">
            <span className="usage-fill" style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
            {autoOn && triggerPercent !== undefined && <span className="usage-marker" style={{ left: `${Math.min(100, triggerPercent)}%` }} />}
          </span>
          <span className="usage-value">{formatPercent(percent)}</span>
          <span className="usage-caret">▾</span>
        </button>
        <button
          type="button"
          className="compact-now"
          disabled={disabled || running}
          onClick={() => onCompact()}
          title={"지금 압축 (/compact): 지금까지의 대화를 요약해 컨텍스트를 줄입니다.\n최근 대화는 그대로 두고 그 앞을 요약으로 바꿉니다."}
        >
          <span aria-hidden="true">⇲</span> 지금 압축
        </button>
        <label
          className="auto-compact"
          title={
            trigger
              ? `자동 압축: 컨텍스트가 ${formatTokens(trigger.tokens)} 토큰(${trigger.percent}%)을 넘으면 Pi가 알아서 요약합니다.\n` +
                `남은 공간 ${formatTokens(compaction.reserveTokens)} 토큰 기준 (compaction.reserveTokens${compaction.source === "default" ? ", 기본값" : ""})`
              : "컨텍스트가 거의 차면 Pi가 자동으로 대화를 요약합니다"
          }
        >
          <input
            type="checkbox"
            checked={autoOn}
            disabled={disabled || info.autoCompaction === undefined}
            onChange={(e) => onAutoCompaction(e.target.checked)}
          />
          자동 압축{triggerPercent !== undefined ? <span className="auto-compact-at">{Math.round(triggerPercent)}%</span> : null}
        </label>
        {open && (
          <ContextPanel
            info={info}
            hostId={props.hostId}
            sessionId={props.sessionId}
            compaction={compaction}
            running={running}
            disabled={disabled}
            anchor={anchor}
            onCompact={(instructions) => {
              setOpen(false);
              onCompact(instructions);
            }}
            onAutoCompaction={onAutoCompaction}
            onOpenSettings={() => {
              setOpen(false);
              props.onOpenSettings();
            }}
            onClose={() => setOpen(false)}
          />
        )}
      </div>

      <span
        className="cost"
        title={
          info.stats?.tokens
            ? `세션 누적 — 입력 ${formatTokens(info.stats.tokens.input)} · 출력 ${formatTokens(info.stats.tokens.output)} · ` +
              `캐시 읽기 ${formatTokens(info.stats.tokens.cacheRead)} · 캐시 쓰기 ${formatTokens(info.stats.tokens.cacheWrite)}`
            : undefined
        }
      >
        {formatTokens(info.stats?.tokens?.total)} 토큰 · {formatCost(info.stats?.cost)}
      </span>

      <div className="spacer" />
      <button
        type="button"
        className={treeOpen ? "toggled" : ""}
        aria-pressed={treeOpen}
        onClick={onToggleTree}
        title="대화 분기(세션 트리): 지난 질문으로 되돌아가 다시 묻거나, 새 세션으로 갈라냅니다"
      >
        대화 분기
      </button>
    </section>
  );
}
