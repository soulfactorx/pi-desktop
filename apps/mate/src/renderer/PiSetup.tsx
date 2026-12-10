import { useState } from "react";
import type { PiSetupView } from "../shared/api";
import type { Act } from "./App";
import { ModelPicker } from "../../../desktop/src/renderer/ModelPicker";
import type { ModelInfo } from "../../../desktop/src/renderer/use-session-info";
import { piSetupIssues } from "./mate-view";

/**
 * Pi 준비 안내 (설계 DESIGN-MATE.md §9). 문제가 없으면 아무것도 그리지 않는다.
 * Pi 설치·로그인·모델 관리는 Pi 작업 공간의 Pi 관리에서만 한다 (설계 DESIGN-ONE-APP.md §7). 여기서는 그리로 보낸다.
 */
export function PiSetupBanner({
  setup,
  model,
  act,
  onRefresh,
  onUsePiDefault,
}: {
  setup: PiSetupView;
  model: string;
  act: Act;
  onRefresh: () => void;
  onUsePiDefault: () => void;
}) {
  const issues = piSetupIssues(setup, model);
  if (issues.length === 0) return null;

  return (
    <div className="setup-banner">
      {issues.map((issue) => (
        <div key={issue.kind} className={`setup-issue ${issue.level}`}>
          <strong>{issue.title}</strong>
          <span className="muted">{issue.detail}</span>
          <div className="row">
            {(issue.kind === "no-pi" || issue.kind === "no-models") && (
              <button className="small primary" onClick={() => void act(() => window.mate.openPiManager())}>
                Pi 관리 열기
              </button>
            )}
            {issue.kind === "git-bash" && (
              <a className="small-link" href="https://git-scm.com/download/win" target="_blank" rel="noreferrer">
                Git for Windows 내려받기
              </a>
            )}
            {issue.kind === "model" && setup.piDefaultModel && (
              <button className="small" onClick={onUsePiDefault}>
                Pi 기본 모델({setup.piDefaultModel})로 바꾸기
              </button>
            )}
          </div>
        </div>
      ))}
      <div className="row">
        <button className="small" onClick={onRefresh}>
          다시 확인
        </button>
      </div>
    </div>
  );
}

/**
 * 모델 고르기: Pi Desktop의 모델 선택기(검색·최근 사용·프로바이더별)를 같이 쓴다.
 * 값이 비어 있으면 "따르기"(inheritLabel)를 보이고, 목록에 없는 값은 직접 입력 칸으로 넣는다.
 */
export function ModelSelect({
  value,
  onChange,
  setup,
  inheritLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  setup: PiSetupView | undefined;
  inheritLabel: string;
}) {
  const models = setup?.models ?? [];
  const known = models.some((m) => `${m.provider}/${m.id}` === value);
  const [custom, setCustom] = useState(!!value && !known && models.length > 0);
  return (
    <div className="row model-select">
      <ModelPicker
        models={models}
        current={value ? modelFromValue(value) : undefined}
        disabled={!setup}
        placeholder={setup ? inheritLabel : "모델 목록을 불러오는 중…"}
        onPick={(picked) => {
          setCustom(false);
          onChange(`${picked.provider}/${picked.id}`);
        }}
      />
      {value && (
        <button type="button" onClick={() => (setCustom(false), onChange(""))} title={inheritLabel}>
          따르기
        </button>
      )}
      {!custom && (
        <button type="button" onClick={() => setCustom(true)}>
          직접 입력…
        </button>
      )}
      {custom && (
        <input className="grow" value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="provider/model-id" autoFocus />
      )}
    </div>
  );
}

/** "provider/id"를 선택기가 쓰는 모델로 바꾼다. 목록에 없는 값(직접 입력)도 그대로 보인다 */
export function modelFromValue(value: string): ModelInfo {
  const at = value.indexOf("/");
  return at > 0 ? { provider: value.slice(0, at), id: value.slice(at + 1) } : { provider: "", id: value };
}
