import { useCallback, useEffect, useState } from "react";
import type { PcCommandRecord } from "@pi-desktop/mate-runner/power-types";
import type { Overview } from "../shared/api";
import type { Act } from "./App";
import { relativeTime } from "./mate-view";

/**
 * PC 원격 작업 (docs/MATE-REMOTE-CONTROL.md). 휴대폰 탭 맨 아래.
 * 1) PC 상태 보기: 늘 켜짐 (읽기만) 2) 개발 모드: 고치기 작업 공간에서 빌드·테스트·설치
 * 3) PC 조작: 대화·휴대폰이 제안한 명령을 [실행]을 눌러야 실행. 켜려면 보안 안내를 읽고 동의해야 한다
 * 비상 정지 안내와 PC 명령 기록도 여기서 본다. 이 설정은 이 화면에서만 바꾼다 (대화·휴대폰으로는 못 바꾼다).
 */

const CONSENTS = [
  "텔레그램 계정이 털리면 다른 사람이 이 PC에 명령을 보낼 수 있다는 것을 압니다. 텔레그램에 2단계 인증(비밀번호)을 켜 두었습니다.",
  "[실행]을 누르기 전에 명령 전체를 읽고, 무엇을 하는지 모르는 명령은 거절하겠습니다.",
  "회사 PC라면 회사 보안 규정이 원격 조작을 허용하는지 확인했습니다.",
  "이상하면 휴대폰에서 /stop(또는 \"비상정지\"), PC에서는 🛑 비상 정지·트레이의 \"Mate 비상 정지\"로 바로 멈출 수 있다는 것을 압니다.",
];

const STATUS: Record<PcCommandRecord["status"], string> = { asked: "물음", ran: "실행함", denied: "거절", blocked: "막힘", expired: "시간 지남" };

export function PowerSection({ overview, act }: { overview: Overview; act: Act }) {
  const power = overview.config.power;
  const [consentOpen, setConsentOpen] = useState(false);
  const [checked, setChecked] = useState<boolean[]>(CONSENTS.map(() => false));
  const [typed, setTyped] = useState("");
  const [log, setLog] = useState<PcCommandRecord[]>([]);
  const loadLog = useCallback(() => void window.mate.pcLog().then(setLog, () => setLog([])), []);
  useEffect(loadLog, [loadLog, overview]);
  const save = (patch: Partial<typeof power>) => void act(() => window.mate.saveConfig({ power: patch }));
  const locked = Boolean(overview.lock);

  return (
    <section className="power">
      <h3>PC 원격 작업</h3>
      <p className="muted small-text">
        Mate 대화(앱·휴대폰)로 이 PC에서 할 수 있는 일을 정합니다. 이 설정은 여기서만 바꿀 수 있고, 대화나 휴대폰으로는 바꿀 수 없습니다.{" "}
        {locked && <b>지금은 비상 정지로 잠겨 있어 아무것도 실행하지 않습니다.</b>}
      </p>

      <fieldset>
        <legend>1. PC 상태 보기 — 늘 켜짐</legend>
        <div className="muted small-text">
          실행 중인 프로그램(tasklist·ps), CPU·메모리·디스크, 네트워크(ipconfig·netstat)처럼 읽기만 하는 명령은 늘 됩니다. 예: "지금 실행 중인 앱 알려 줘",
          "메모리 많이 쓰는 프로그램이 뭐야?". 결과에 프로그램 이름·경로가 담겨 텔레그램 서버를 거칠 수 있습니다.
        </div>
      </fieldset>

      <fieldset>
        <legend>2. 개발 모드</legend>
        <label className="radio">
          <input type="checkbox" checked={power.devCommands} disabled={locked} onChange={() => save({ devCommands: !power.devCommands })} />
          고치기(/fix) 작업 공간에서 빌드·테스트·설치 명령 허용
        </label>
        <div className="muted small-text">
          npm·pnpm·yarn(install·test·run), python·pytest·pip, go, cargo, gradle·mvn, dotnet, make, git add·commit을 쓸 수 있습니다. 원본이 아니라 별도
          작업 공간(git worktree·폴더 복사본)에서만 돌고, 원본 반영은 지금처럼 다시 묻습니다. publish·login·전역(-g) 설치·git push는 막습니다.
          <br />
          ⚠ 빌드·테스트 스크립트는 프로그램을 실제로 실행하므로, 믿을 수 있는 프로젝트에서만 켜세요. 휴대폰에서 쓰려면 위의 "고치기 허용"도 켜야 합니다.
        </div>
      </fieldset>

      <fieldset className={power.pcControl ? "power-danger on" : "power-danger"}>
        <legend>3. PC 조작 — 위험</legend>
        {power.pcControl ? (
          <>
            <div className="row">
              <span className="chip bad">켜짐</span>
              <span className="muted small-text">{power.pcControlAckAt ? `${new Date(power.pcControlAckAt).toLocaleString()}에 보안 안내에 동의함` : ""}</span>
              <button className="small" onClick={() => save({ pcControl: false })}>
                끄기
              </button>
            </div>
            <div className="small-text">
              대화가 앱 켜기·끄기, 설정 확인·변경, 스크립트 실행 같은 명령을 제안하면 <b>명령 전체를 보여 주고 [실행]을 눌러야만</b> 실행합니다. 10분이 지난
              승인은 받지 않고, 모든 요청과 결과는 아래 기록에 남습니다.
            </div>
          </>
        ) : (
          <>
            <div className="small-text">
              켜면 Mate 대화가 이 PC에서 <b>어떤 명령이든</b>(PowerShell·cmd·bash) 실행하자고 할 수 있습니다. 명령마다 [실행]을 눌러야 실행하지만, 실행된
              명령은 파일을 지우거나 프로그램을 설치·종료하는 등 무엇이든 할 수 있습니다.
            </div>
            <button className="danger small" disabled={locked} onClick={() => setConsentOpen(true)}>
              보안 안내 읽고 켜기…
            </button>
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>🛑 비상 정지</legend>
        <div className="small-text">
          이상한 명령·모르는 실행이 보이거나 휴대폰을 잃어버렸으면 바로 멈추세요. Mate가 하던 일(임무·대화·PC 명령)을 모두 끝내고 <b>잠깁니다</b>. PC 조작·개발
          모드·휴대폰 고치기도 꺼집니다.
          <ul>
            <li>휴대폰: 텔레그램에 <code>/stop</code> 또는 <code>비상정지</code></li>
            <li>PC: Mate 머리의 🛑 비상 정지, 또는 트레이 아이콘 메뉴의 "Mate 비상 정지"</li>
          </ul>
          잠금은 <b>이 PC의 Mate 앱에서 "잠금 해제"를 입력해야만</b> 풀립니다. 휴대폰으로는 잠글 수만 있고 풀 수 없습니다.
        </div>
      </fieldset>

      <details className="power-log" open={log.length > 0 && power.pcControl}>
        <summary>PC 명령 기록 ({log.length})</summary>
        {log.length === 0 ? (
          <p className="muted small-text">아직 없습니다.</p>
        ) : (
          <table className="table">
            <tbody>
              {log.map((r, i) => (
                <tr key={`${r.at}-${i}`}>
                  <td className="muted small-text">{relativeTime(r.at, Date.now())}</td>
                  <td>
                    <span className={`chip ${r.status === "ran" ? (r.exitCode === 0 ? "ok" : "warn") : r.status === "asked" ? "" : "bad"}`}>{STATUS[r.status]}</span>
                  </td>
                  <td>
                    <code className="power-command">
                      [{r.shell}] {r.command}
                    </code>
                    {r.reason && <div className="muted small-text">{r.reason}</div>}
                    {r.output && (
                      <details>
                        <summary className="muted small-text">출력{r.exitCode !== undefined ? ` (종료 코드 ${String(r.exitCode)})` : ""}</summary>
                        <pre className="power-output">{r.output}</pre>
                      </details>
                    )}
                  </td>
                  <td className="muted small-text">{r.source === "telegram" ? "휴대폰" : "앱"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>

      {consentOpen && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setConsentOpen(false)}>
          <div className="modal power-consent" role="dialog" aria-label="PC 조작 보안 안내">
            <h3>⚠ PC 조작을 켜기 전에</h3>
            <p>
              PC 조작을 켜면 텔레그램(또는 Mate 대화)을 통해 이 PC에서 <b>관리자에 가까운 일</b>을 시킬 수 있습니다. 편리한 만큼 위험합니다.
            </p>
            <ul className="power-risks">
              <li>
                <b>계정 탈취:</b> 텔레그램 계정·휴대폰을 남이 쓰면 그 사람이 PC에 명령을 보낼 수 있습니다. Mate는 연결한 채팅 하나에서만 받고 명령마다
                [실행]을 받지만, 승인하는 손이 남의 것이면 막을 수 없습니다.
              </li>
              <li>
                <b>잘못된 명령:</b> AI가 제안한 명령이 틀릴 수 있습니다. 지우기(rm·del·Remove-Item), 포맷, 종료, 레지스트리·방화벽 변경, 결제·전송은 특히
                조심하세요.
              </li>
              <li>
                <b>정보 노출:</b> 명령 결과(파일 이름·설정·화면 출력)는 텔레그램 서버를 거쳐 휴대폰으로 갑니다. 비밀번호·키가 출력되는 명령은 실행하지 마세요.
              </li>
              <li>
                <b>회사 PC:</b> 원격 조작이 회사 보안 규정에 어긋날 수 있습니다. 개인 PC에서 쓰거나 규정을 먼저 확인하세요.
              </li>
              <li>
                <b>비상 정지:</b> 이상하면 휴대폰에서 <code>/stop</code>, PC에서 🛑 비상 정지. 잠금은 PC의 앱에서만 풀립니다.
              </li>
            </ul>
            {CONSENTS.map((text, i) => (
              <label key={i} className="radio power-consent-item">
                <input type="checkbox" checked={checked[i]} onChange={(e) => setChecked(checked.map((c, j) => (j === i ? e.target.checked : c)))} />
                {text}
              </label>
            ))}
            <div className="power-type">
              <div className="small-text">
                확인으로 <b>켜겠습니다</b>를 입력하세요
              </div>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="켜겠습니다" aria-label="확인 글" />
            </div>
            <div className="row">
              <button onClick={() => setConsentOpen(false)}>취소</button>
              <button
                className="danger"
                disabled={!checked.every(Boolean) || typed.trim() !== "켜겠습니다"}
                onClick={() => {
                  setConsentOpen(false);
                  setTyped("");
                  setChecked(CONSENTS.map(() => false));
                  save({ pcControl: true, pcControlAckAt: Date.now() });
                }}
              >
                PC 조작 켜기
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
