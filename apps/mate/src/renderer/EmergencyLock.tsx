import { useState } from "react";
import { UNLOCK_PHRASE, type EmergencyLock } from "@pi-desktop/mate-runner/power-types";

/**
 * 비상 정지 (docs/MATE-REMOTE-CONTROL.md).
 * - 머리의 🛑 단추: 누르면 바로 멈추고 잠근다 (묻지 않는다: 급할 때 쓰는 단추라서. 잘못 눌러도 앱에서 풀면 된다)
 * - 잠긴 동안 Mate 화면 전체를 덮는다. "잠금 해제"를 그대로 입력해야 풀린다 (휴대폰으로는 풀 수 없다)
 */

const BY: Record<EmergencyLock["by"], string> = { app: "Mate 앱", telegram: "휴대폰(텔레그램)", tray: "트레이 메뉴", chat: "Mate 대화" };

export function EmergencyButton({ act }: { act: (fn: () => Promise<unknown>) => Promise<unknown> }) {
  return (
    <button
      className="emergency-button"
      title={"비상 정지: Mate가 하던 일(임무·대화·PC 명령)을 모두 바로 멈추고 잠급니다.\nPC 조작·개발 모드·휴대폰 고치기도 꺼집니다. 다시 쓰려면 이 앱에서 잠금을 풀어야 합니다.\n휴대폰에서는 /stop 또는 \"비상정지\"."}
      onClick={() => void act(() => window.mate.emergencyStop())}
    >
      🛑 비상 정지
    </button>
  );
}

export function LockScreen({ lock, act }: { lock: EmergencyLock; act: (fn: () => Promise<unknown>) => Promise<unknown> }) {
  const [phrase, setPhrase] = useState("");
  const [understood, setUnderstood] = useState(false);
  const ready = phrase.trim() === UNLOCK_PHRASE && understood;
  return (
    <div className="lock-screen" role="alertdialog" aria-label="Mate 잠김">
      <div className="lock-card">
        <div className="lock-icon" aria-hidden="true">
          🔒
        </div>
        <h2>Mate가 비상 정지로 잠겨 있습니다</h2>
        <p className="muted">
          {lock.at ? new Date(lock.at).toLocaleString() : "언제인지 모름"} · {BY[lock.by] ?? lock.by}에서 멈춤
          {lock.reason ? ` · ${lock.reason}` : ""}
        </p>
        <ul className="lock-list">
          <li>하던 임무·대화·PC 명령을 모두 끝냈고, 기다리던 요청은 버렸습니다.</li>
          <li>잠긴 동안 자동 실행·대화·휴대폰 지시·알림 버튼을 모두 거부합니다.</li>
          <li>
            <b>PC 조작·개발 모드·휴대폰 고치기는 꺼졌습니다.</b> 풀어도 꺼진 채이니, 필요하면 휴대폰 탭에서 다시 켜세요.
          </li>
        </ul>
        <div className="lock-check">
          <p>
            <b>풀기 전에 확인하세요:</b> 왜 멈췄는지(휴대폰을 잃어버림, 이상한 명령, 모르는 실행), 휴대폰 탭의 "PC 명령 기록"과 실행 기록에 모르는
            것이 없는지, 텔레그램 계정이 안전한지. 계정이 의심되면 먼저 휴대폰 탭에서 "연결 해제"와 "봇 토큰 지우기"를 하세요.
          </p>
          <label className="radio">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            확인했고, 다시 쓰겠습니다
          </label>
          <div className="row">
            <input
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder={`"${UNLOCK_PHRASE}"를 그대로 입력`}
              aria-label="잠금 해제 확인 글"
              onKeyDown={(e) => e.key === "Enter" && ready && void act(() => window.mate.emergencyUnlock(phrase))}
            />
            <button className="primary" disabled={!ready} onClick={() => void act(() => window.mate.emergencyUnlock(phrase))}>
              잠금 해제
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
