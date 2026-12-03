import { useEffect, useRef, useState, type RefObject } from "react";
import { breakdownContext, compactionTrigger, type CompactionSettings, type ContextPart } from "./context-breakdown";
import { formatCost, formatTokens } from "./format";
import type { SessionInfo } from "./use-session-info";

/**
 * 컨텍스트 자세히 보기 (세션 바의 "컨텍스트"를 누르면 아래로 펼쳐진다).
 * - 지금 컨텍스트가 무엇으로 차 있는지 (get_messages로 대화를 종류별로 어림, 나머지는 시스템 프롬프트·툴 정의 등)
 * - 자동 압축이 언제 시작되는지 (settings.json의 compaction 설정)
 * - 지금 압축 (요약할 때 지킬 지시를 적을 수 있다), 자동 압축 켜고 끄기
 */

const PART_COLORS: Record<ContextPart["key"], string> = {
  system: "var(--muted)",
  summary: "var(--tree-meta, #b48ef5)",
  user: "var(--tree-user, var(--accent))",
  assistant: "var(--tree-assistant, var(--ok))",
  thinking: "color-mix(in srgb, var(--tree-assistant, var(--ok)) 55%, var(--panel))",
  toolCall: "var(--tree-tool, var(--warn))",
  toolResult: "color-mix(in srgb, var(--tree-tool, var(--warn)) 60%, var(--panel))",
  bash: "var(--shell-accent, var(--warn))",
};

interface Props {
  info: SessionInfo;
  hostId: string;
  sessionId: string;
  compaction: CompactionSettings;
  running: boolean;
  disabled: boolean;
  anchor: RefObject<HTMLElement | null>;
  onCompact: (instructions?: string) => void;
  onAutoCompaction: (enabled: boolean) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

export function ContextPanel({ info, hostId, sessionId, compaction, running, disabled, anchor, onCompact, onAutoCompaction, onOpenSettings, onClose }: Props) {
  const [parts, setParts] = useState<ContextPart[]>();
  const [error, setError] = useState<string>();
  const [instructions, setInstructions] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const usage = info.stats?.contextUsage;
  const window_ = usage?.contextWindow ?? info.model?.contextWindow;
  const total = usage?.tokens ?? null;
  const trigger = compactionTrigger(window_, compaction.reserveTokens);
  const autoOn = info.autoCompaction ?? false;

  useEffect(() => {
    let alive = true;
    void window.piDesktop.sendCommand(hostId, sessionId, { type: "get_messages" }).then(
      (response) => {
        if (!alive) return;
        if (response.success !== true) throw new Error(String(response.error ?? "대화를 읽지 못했습니다"));
        const messages = ((response.data as { messages?: unknown[] } | undefined)?.messages ?? []) as unknown[];
        setParts(breakdownContext(messages, total));
      },
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [hostId, sessionId, total]);

  // 밖을 누르거나 Esc면 닫는다
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  const sum = parts?.reduce((n, p) => n + p.tokens, 0) ?? 0;
  const scale = window_ ? window_ : Math.max(sum, 1);
  const stats = info.stats;

  return (
    <div className="context-panel" role="dialog" aria-label="컨텍스트 자세히" ref={panel}>
      <div className="context-head">
        <strong>컨텍스트</strong>
        <span>
          {total === null ? "압축 직후 (다음 응답 뒤에 갱신)" : `${formatTokens(total)} / ${formatTokens(window_)} 토큰`}
          {usage?.percent != null && <b> · {usage.percent.toFixed(1)}%</b>}
        </span>
      </div>

      <div className="context-bar" aria-hidden="true">
        {parts?.map((p) => (
          <span key={p.key} style={{ width: `${(p.tokens / scale) * 100}%`, background: PART_COLORS[p.key] }} title={`${p.label} ${formatTokens(p.tokens)}`} />
        ))}
        {autoOn && trigger && <span className="context-marker" style={{ left: `${Math.min(100, trigger.percent)}%` }} title={`자동 압축 시작 ${trigger.percent}%`} />}
      </div>

      {error && <p className="move-error">{error}</p>}
      {!parts && !error && <p className="report-muted">대화를 읽는 중…</p>}
      {parts && (
        <table className="context-parts">
          <tbody>
            {parts.map((p) => (
              <tr key={p.key}>
                <td>
                  <span className="context-swatch" style={{ background: PART_COLORS[p.key] }} />
                  {p.label}
                </td>
                <td>{formatTokens(p.tokens)}</td>
                <td>{window_ ? `${((p.tokens / window_) * 100).toFixed(1)}%` : ""}</td>
              </tr>
            ))}
            {window_ && total !== null && (
              <tr className="context-free">
                <td>
                  <span className="context-swatch" />
                  남은 공간
                </td>
                <td>{formatTokens(Math.max(0, window_ - total))}</td>
                <td>{(((window_ - total) / window_) * 100).toFixed(1)}%</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      <p className="context-note">대화 부분은 글 길이로 어림한 값입니다. 나머지(시스템 프롬프트·툴 정의·AGENTS.md 등)는 Pi가 알려 준 전체에서 뺀 값입니다.</p>

      <section className="context-section">
        <h4>자동 압축 {autoOn ? <span className="context-on">켜짐</span> : <span className="context-off">꺼짐</span>}</h4>
        {trigger ? (
          <p>
            컨텍스트가 <b>{formatTokens(trigger.tokens)} 토큰 ({trigger.percent}%)</b>을 넘으면, 즉 남은 공간이 {formatTokens(compaction.reserveTokens)} 토큰보다 적어지면 Pi가 알아서
            앞의 대화를 요약합니다. 최근 {formatTokens(compaction.keepRecentTokens)} 토큰은 그대로 둡니다.
            <span className="report-muted">
              {" "}
              ({compaction.source === "default" ? "Pi 기본값" : compaction.source === "model" ? "이 모델에 맞춘 설정" : "settings.json 설정"})
            </span>
          </p>
        ) : (
          <p className="report-muted">이 모델의 컨텍스트 크기를 몰라 시작 시점을 계산하지 못했습니다.</p>
        )}
        <div className="context-actions">
          <label className="auto-compact">
            <input type="checkbox" checked={autoOn} disabled={disabled || info.autoCompaction === undefined} onChange={(e) => onAutoCompaction(e.target.checked)} />
            이 세션에서 자동 압축
          </label>
          <button type="button" className="link" onClick={onOpenSettings} title="Pi 관리 → 설정에서 compaction.reserveTokens·keepRecentTokens를 바꿉니다">
            시작 시점 바꾸기…
          </button>
        </div>
      </section>

      <section className="context-section">
        <h4>지금 압축</h4>
        <p className="report-muted">지금까지의 대화를 요약으로 바꿔 컨텍스트를 줄입니다. 요약할 때 꼭 남길 것을 적을 수 있습니다 (선택).</p>
        <div className="move-row">
          <input
            className="modal-input"
            placeholder="예: 바꾼 파일 목록과 남은 할 일은 자세히"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !disabled && !running && onCompact(instructions.trim() || undefined)}
          />
          <button type="button" className="primary" disabled={disabled || running} onClick={() => onCompact(instructions.trim() || undefined)}>
            ⇲ 지금 압축
          </button>
        </div>
        {running && <p className="report-muted">Pi가 작업 중일 때는 압축할 수 없습니다.</p>}
      </section>

      {stats && (
        <section className="context-section">
          <h4>이 세션 누적</h4>
          <p className="context-stats">
            {stats.userMessages !== undefined && <span>질문 {stats.userMessages}</span>}
            {stats.assistantMessages !== undefined && <span>답변 {stats.assistantMessages}</span>}
            {stats.toolCalls !== undefined && <span>툴 호출 {stats.toolCalls}</span>}
            {stats.tokens && (
              <span>
                입력 {formatTokens(stats.tokens.input)} · 출력 {formatTokens(stats.tokens.output)} · 캐시 읽기 {formatTokens(stats.tokens.cacheRead)} · 캐시 쓰기{" "}
                {formatTokens(stats.tokens.cacheWrite)}
              </span>
            )}
            <span>비용 {formatCost(stats.cost)}</span>
          </p>
        </section>
      )}
    </div>
  );
}
