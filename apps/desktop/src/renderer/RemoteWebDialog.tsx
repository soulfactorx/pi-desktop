import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { REMOTE_WEB_KIND_LABEL, type RemoteWebAddress, type RemoteWebScope, type RemoteWebState } from "../shared/remote-web";

/**
 * 원격 접속 창 (보기 → 원격 접속 (브라우저)…). 설계 DESIGN.md §5.12.
 * 이 PC가 웹 서버를 띄워, 휴대폰·다른 PC의 브라우저로 Pi·Agent·Mate를 그대로 쓰게 한다 (텔레그램 없이).
 */

export const REMOTE_WEB_OPEN_EVENT = "pi-remote-web-open";

/** 원격 접속 창을 연다 (메뉴 명령) */
export function openRemoteWebDialog(): void {
  window.dispatchEvent(new Event(REMOTE_WEB_OPEN_EVENT));
}

const SCOPES: Array<{ id: RemoteWebScope; label: string; hint: string }> = [
  { id: "network", label: "다른 기기에서도", hint: "같은 와이파이·사내망, Tailscale로 연결된 휴대폰·PC" },
  { id: "local", label: "이 PC에서만", hint: "시험용. 다른 기기는 붙지 못한다" },
];

const STATUS_LABEL: Record<RemoteWebState["status"], string> = {
  off: "꺼짐",
  starting: "켜는 중…",
  on: "켜짐",
  error: "문제 있음",
};

/** 주소 하나를 QR(SVG)로 만든다 */
export function qrSvg(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function AddressRow({ address }: { address: RemoteWebAddress }) {
  const [showQr, setShowQr] = useState(false);
  const [copied, setCopied] = useState(false);
  const svg = useMemo(() => (showQr ? qrSvg(address.url) : ""), [showQr, address.url]);
  const copy = () => {
    void navigator.clipboard.writeText(address.url).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };
  return (
    <li className="remote-web-address">
      <div className="remote-web-address-line">
        <span className={`remote-web-kind kind-${address.kind}`}>{REMOTE_WEB_KIND_LABEL[address.kind]}</span>
        <code title="토큰이 든 전체 주소는 복사·QR로만 보인다">{address.display}</code>
        <span className="remote-web-address-actions">
          <button type="button" onClick={copy}>
            {copied ? "복사함" : "주소 복사"}
          </button>
          {address.kind !== "local" && (
            <button type="button" onClick={() => setShowQr((v) => !v)} aria-pressed={showQr}>
              QR
            </button>
          )}
        </span>
      </div>
      {showQr && (
        <div className="remote-web-qr">
          <div className="remote-web-qr-code" dangerouslySetInnerHTML={{ __html: svg }} />
          <span>휴대폰 카메라로 찍으면 바로 열린다. 이 QR에는 토큰이 들어 있으니 다른 사람에게 보이지 않는다.</span>
        </div>
      )}
    </li>
  );
}

export function RemoteWebDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<RemoteWebState>();
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    let alive = true;
    window.piDesktop.remoteWebState().then(
      (s) => {
        if (!alive) return;
        setState(s);
        setPort(String(s.config.port));
      },
      (e: unknown) => alive && setProblem(e instanceof Error ? e.message : String(e)),
    );
    const off = window.piDesktop.onRemoteWebState((s) => setState(s));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const run = async (action: () => Promise<RemoteWebState>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const next = await action();
      setState(next);
      setPort(String(next.config.port));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const config = state?.config;
  const portNumber = Number(port);
  const portValid = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;
  const portChanged = config !== undefined && portValid && portNumber !== config.port;
  const remote = state?.addresses.filter((a) => a.kind !== "local") ?? [];

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal remote-web-dialog" role="dialog" aria-label="원격 접속">
        <div className="modal-head">
          <span className="modal-badge">휴대폰·다른 PC의 브라우저로 이 PC를 쓴다</span>
          <button type="button" className="link" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        <h3 className="modal-title">원격 접속 (브라우저)</h3>

        {!state && !problem && <p className="modal-message">불러오는 중…</p>}

        {state && !state.available && <p className="modal-message">{state.reason ?? "이 앱에서는 쓸 수 없습니다."}</p>}

        {state && state.available && config && (
          <>
            <p className="modal-message">
              켜 두면 이 PC가 웹 서버를 띄웁니다. 휴대폰이나 다른 PC의 브라우저에서 아래 주소를 열면 Pi·Agent·Mate를 이 앱과 똑같이 씁니다. PC에서
              보던 세션도 그대로 이어집니다. 창을 닫아 트레이에 있어도 계속 돌고, 앱을 끝내면 함께 꺼집니다.
            </p>

            <div className="theme-row">
              <span className="theme-label">상태</span>
              <span className={`remote-web-status status-${state.status}`}>● {STATUS_LABEL[state.status]}</span>
              <button
                type="button"
                className={config.enabled ? "" : "primary"}
                disabled={busy}
                onClick={() => void run(() => window.piDesktop.setRemoteWeb({ enabled: !config.enabled }))}
              >
                {config.enabled ? "끄기" : "켜기"}
              </button>
            </div>

            <div className="theme-row">
              <span className="theme-label">접속 받는 곳</span>
              <div className="report-toggle" role="radiogroup" aria-label="접속 받는 곳">
                {SCOPES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={config.scope === s.id}
                    className={config.scope === s.id ? "on" : ""}
                    title={s.hint}
                    disabled={busy}
                    onClick={() => config.scope !== s.id && void run(() => window.piDesktop.setRemoteWeb({ scope: s.id }))}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="theme-row">
              <span className="theme-label">포트</span>
              <input
                className="remote-web-port"
                inputMode="numeric"
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                aria-invalid={!portValid}
              />
              <button type="button" disabled={busy || !portChanged} onClick={() => void run(() => window.piDesktop.setRemoteWeb({ port: portNumber }))}>
                바꾸기
              </button>
              {!portValid && <span className="remote-web-hint">1024~65535</span>}
            </div>

            {state.status === "error" && state.error && <p className="remote-web-error">{state.error}</p>}

            {state.status === "on" && (
              <>
                <h4 className="remote-web-subtitle">접속 주소</h4>
                {config.scope === "network" && remote.length === 0 && (
                  <p className="remote-web-hint">다른 기기에서 쓸 주소를 찾지 못했습니다. 이 PC가 와이파이·사내망이나 Tailscale에 연결되어 있는지 보세요.</p>
                )}
                <ul className="remote-web-addresses">
                  {state.addresses.map((a) => (
                    <AddressRow key={a.display} address={a} />
                  ))}
                </ul>
                <div className="theme-row">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (confirm("토큰을 새로 만들면 지금 열린 브라우저와 옛 주소는 더 이상 붙지 못합니다. 새로 만들까요?")) {
                        void run(() => window.piDesktop.rotateRemoteWebToken());
                      }
                    }}
                  >
                    토큰 새로 만들기
                  </button>
                  <span className="remote-web-hint">주소가 남에게 알려졌으면 새로 만드세요.</span>
                </div>
              </>
            )}

            <ul className="remote-web-notes">
              <li>
                <strong>주소의 토큰은 이 PC의 열쇠입니다.</strong> 토큰이 든 주소를 가진 사람은 이 PC에서 명령을 실행할 수 있습니다. 메신저·메일로 남에게 보내지
                마세요.
              </li>
              <li>
                <strong>집·회사 밖에서 쓰려면 Tailscale</strong>을 이 PC와 휴대폰에 깔고 같은 계정으로 로그인하세요. 공유기 포트를 열어 인터넷에 내놓지 마세요.
              </li>
              <li>같은 와이파이로 붙는 주소(http)는 암호화되지 않습니다. 카페·공용 와이파이에서는 쓰지 말고, 푸시 알림·클립보드 붙여넣기도 Tailscale 주소에서만 됩니다.</li>
              <li>Windows에서 처음 켜면 방화벽이 허용할지 묻습니다. "개인 네트워크"를 허용해야 다른 기기가 붙습니다.</li>
            </ul>

            {state.log.length > 0 && (
              <div className="remote-web-log">
                <button type="button" className="link" onClick={() => setShowLog((v) => !v)}>
                  {showLog ? "서버 기록 숨기기" : "서버 기록 보기"}
                </button>
                {showLog && <pre>{state.log.join("\n")}</pre>}
              </div>
            )}
          </>
        )}

        {problem && <p className="remote-web-error">{problem}</p>}
      </div>
    </div>
  );
}
