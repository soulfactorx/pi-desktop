import { useEffect, useState } from "react";
import { NextPromptModelSelect } from "./NextPromptModel";
import { useNextPromptEnabled } from "./next-prompt";
import type { ModelInfo } from "./use-session-info";

/**
 * 다음 입력 예측 설정 (명령 팔레트 "다음 입력 예측 설정…", 입력창 아래 "설정"). 켜고 끄기와 쓸 모델.
 * 모델 목록은 지금 세션의 Pi가 쓸 수 있는 모델이고, 세션이 없으면 그 호스트의 모델 목록이다.
 */
export function NextPromptDialog({
  hostId,
  models,
  currentModel,
  onClose,
}: {
  hostId: string;
  /** 지금 세션의 모델 목록. 세션이 없으면 비어 있어 그 호스트의 모델 목록(pi --list-models)을 읽는다 */
  models: readonly ModelInfo[];
  currentModel: string | undefined;
  onClose: () => void;
}) {
  const [on, setOn] = useNextPromptEnabled();
  const [hostModels, setHostModels] = useState<ModelInfo[]>();
  useEffect(() => {
    if (models.length > 0) return;
    void window.piDesktop.piModels(hostId).then(
      (r) => setHostModels(r.models),
      () => setHostModels([]),
    );
  }, [hostId, models.length]);
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal next-prompt-dialog" role="dialog" aria-label="다음 입력 예측" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="modal-title">다음 입력 예측</h2>
        <label className="next-prompt-dialog-check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span>답이 끝나면 다음에 칠 말을 예측해 비어 있는 입력창에 흐린 글로 보이기 (기본 켜짐)</span>
        </label>
        <div className="next-prompt-dialog-row">
          <span>예측에 쓸 모델</span>
          <NextPromptModelSelect models={models.length > 0 ? models : (hostModels ?? [])} disabled={!on} />
        </div>
        <p className="muted next-prompt-dialog-note">
          "자동"이면 지금 대화의 모델{currentModel ? ` (${currentModel})` : ""}을 씁니다. 답마다 한 번 더 부르므로 가볍고 싼 모델을 고르면 비용과 기다림이
          줄어듭니다. 고른 모델이 그 호스트에 없으면 지금 대화의 모델로 묻습니다. 이 기기에만 적용됩니다.
        </p>
        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
