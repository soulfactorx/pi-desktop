import { ModelPicker } from "./ModelPicker";
import { useNextPromptModel } from "./next-prompt";
import type { ModelInfo } from "./use-session-info";

/** "provider/id"를 선택기가 쓰는 모델로 바꾼다 (목록에 없는 값도 그대로 보인다) */
function modelFromValue(value: string, models: readonly ModelInfo[]): ModelInfo {
  const found = models.find((m) => `${m.provider}/${m.id}` === value);
  if (found) return found;
  const at = value.indexOf("/");
  return at > 0 ? { provider: value.slice(0, at), id: value.slice(at + 1) } : { provider: "", id: value };
}

/**
 * 다음 입력 예측에 쓸 모델 고르기 (next-prompt.ts). Pi Desktop·Agent·Mate가 같이 쓴다.
 * 비워 두면 "자동": 지금 대화의 모델을 쓴다. 고른 모델이 이 호스트에 없어 실패하면 지금 대화 모델로 다시 묻는다.
 */
export function NextPromptModelSelect({ models, disabled = false }: { models: readonly ModelInfo[]; disabled?: boolean }) {
  const [value, setValue] = useNextPromptModel();
  return (
    <div className="next-prompt-model">
      <ModelPicker
        models={[...models]}
        current={value ? modelFromValue(value, models) : undefined}
        disabled={disabled}
        remember={false}
        placeholder="자동 (지금 대화의 모델)"
        onPick={(m) => setValue(`${m.provider}/${m.id}`)}
      />
      {value && (
        <button type="button" className="small" onClick={() => setValue("")} title="지금 대화의 모델을 씁니다">
          자동
        </button>
      )}
    </div>
  );
}
