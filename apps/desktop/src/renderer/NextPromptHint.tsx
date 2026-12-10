import type { KeyboardEvent, RefObject } from "react";
import { touchTyping } from "./clipboard-images";

/**
 * 다음 입력 예측의 입력창 쪽 (next-prompt.ts). Pi Desktop·Agent·Mate 입력창이 같이 쓴다.
 * - 입력창이 비어 있으면 예측을 placeholder(흐린 글)로 보이고, 아래 한 줄에 "Tab 예측 채우기 · 끄기"
 * - Tab(또는 맨 앞에서 →)으로 채우고 Esc로 치운다
 */

/** 예측을 입력창에 채우고 커서를 끝에 둔다 */
export function fillPrediction(prediction: string, setValue: (text: string) => void, textarea: RefObject<HTMLTextAreaElement | null>, dismiss: () => void): void {
  setValue(prediction);
  dismiss();
  requestAnimationFrame(() => {
    const el = textarea.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(prediction.length, prediction.length);
  });
}

/** 예측이 보일 때의 키: 처리했으면 true (호출한 쪽은 다른 처리를 하지 않는다) */
export function predictionKey(e: KeyboardEvent<HTMLTextAreaElement>, prediction: string | undefined, accept: () => void, dismiss: () => void): boolean {
  if (!prediction || e.nativeEvent.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
  if (e.key === "Tab" || (e.key === "ArrowRight" && e.currentTarget.selectionStart === 0)) {
    e.preventDefault();
    accept();
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    dismiss();
    return true;
  }
  return false;
}

/** 입력창 아래 한 줄: 채우기 단추와 끄기 */
export function NextPromptHint({
  onAccept,
  onOff,
  onSettings,
  offTitle = "다음 입력 예측을 끕니다",
}: {
  onAccept: () => void;
  onOff?: (() => void) | undefined;
  /** 예측 설정(켜고 끄기·모델)을 연다. 없으면 단추를 보이지 않는다 */
  onSettings?: (() => void) | undefined;
  /** 끈 뒤 어디서 다시 켜는지 */
  offTitle?: string;
}) {
  return (
    <span className="composer-hint next-prompt-hint">
      <button type="button" onClick={onAccept} title="예측한 다음 입력을 입력창에 채웁니다">
        {touchTyping() ? "예측 채우기" : "Tab 예측 채우기"}
      </button>
      {onSettings && (
        <button type="button" className="muted" onClick={onSettings} title="예측을 켜고 끄거나 예측에 쓸 모델을 고릅니다">
          설정
        </button>
      )}
      {onOff && (
        <button type="button" className="muted" onClick={onOff} title={offTitle}>
          끄기
        </button>
      )}
    </span>
  );
}
