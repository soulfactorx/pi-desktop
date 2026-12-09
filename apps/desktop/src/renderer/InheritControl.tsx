import { useState } from "react";
import type { FolderEnv, InheritInfo, InheritMode } from "@pi-desktop/host-protocol/messages";
import { inheritSummary } from "./session-env";

interface Props {
  hostId: string;
  info: InheritInfo;
  /** 바꾼 뒤의 환경 */
  onChanged: (env: FolderEnv) => void;
  /** 바꾼 것이 지금 세션에도 들어가려면 다시 열어야 할 때 안내 */
  sessionOpen?: boolean;
}

/**
 * 상위 폴더 리소스 상속 (host-agent inherit.ts): 방식 고르기와 물려받는 폴더 목록.
 * 세션 환경 창과 리소스 창에서 같이 쓴다.
 */
export function InheritControl({ hostId, info, onChanged, sessionOpen }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [changed, setChanged] = useState(false);

  const choose = async (mode: InheritMode) => {
    if (mode === info.mode) return;
    setBusy(true);
    setError(undefined);
    try {
      // 기본값(상속)으로 돌아가면 저장된 것을 지운다
      onChanged(await window.piDesktop.setFolderInherit(hostId, info.cwd, mode === "inherit" ? null : mode));
      setChanged(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="inherit-control">
      <div className="segmented" role="radiogroup" aria-label="상위 폴더 리소스">
        <button
          type="button"
          role="radio"
          aria-checked={info.mode === "inherit"}
          className={info.mode === "inherit" ? "on" : ""}
          disabled={busy}
          onClick={() => void choose("inherit")}
          title="상위 폴더 .pi의 스킬·프롬프트·확장을 물려받고, 이 폴더 것을 더합니다. 이름이 같으면 이 폴더 것이 이깁니다"
        >
          상속 + 이 폴더
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={info.mode === "own"}
          className={info.mode === "own" ? "on" : ""}
          disabled={busy}
          onClick={() => void choose("own")}
          title="상위 폴더 리소스를 물려받지 않습니다. 이 폴더 아래에서 연 세션도 이 폴더 위로는 올라가지 않습니다"
        >
          이 폴더만 (하위 전용)
        </button>
      </div>
      <p className="inherit-summary">{inheritSummary(info)}</p>
      {info.sources.length > 0 && (
        <ul className="inherit-sources">
          {info.sources.map((s) => (
            <li key={s.dir} className={`inherit-source ${s.status}`}>
              <span className="inherit-dir" title={s.dir}>
                {s.dir}
              </span>
              <span className="inherit-counts">
                {s.status === "untrusted"
                  ? "신뢰하지 않은 폴더라 건너뜀 (리소스 창에서 그 폴더를 신뢰하면 물려받습니다)"
                  : s.status === "shadowed"
                    ? "모두 더 가까운 폴더의 같은 이름에 가려짐"
                    : [
                        s.skills.length && `스킬 ${s.skills.length}`,
                        s.prompts.length && `프롬프트 ${s.prompts.length}`,
                        s.extensions.length && `확장 ${s.extensions.length}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                {s.mode === "own" && " · 하위 전용 폴더 (여기서 멈춤)"}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="inherit-note">
        AGENTS.md(CLAUDE.md)는 이 설정과 상관없이 Pi가 상위 폴더까지 모두 읽습니다. 하위 폴더는 따로 정하지 않으면 상위 리소스를 그대로 물려받습니다.
      </p>
      {changed && sessionOpen && <p className="inherit-note warn">바꾼 설정은 새로 여는 세션부터 들어갑니다. 지금 세션은 다시 열면 반영됩니다.</p>}
      {error && <p className="sidebar-error">{error}</p>}
    </div>
  );
}
