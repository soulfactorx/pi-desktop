import { useEffect, useState } from "react";
import type {
  SessionBundleSummary,
  SessionExportPlan,
  SessionImportInspectResult,
  SessionImportResult,
  TransferFileStats,
} from "@pi-desktop/host-protocol/messages";

/**
 * 세션 옮기기 (다른 PC에서 이어 하기). 내보내기는 계획을 보여 주고 무엇을 담을지 고르게 한 뒤 .pisession 파일로 저장하고,
 * 가져오기는 파일을 골라 요약을 보여 주고 받을 폴더를 정해 푼 뒤 그 세션을 연다 (host-agent/session-transfer.ts).
 */

const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))}KB` : `${(bytes / 1048576).toFixed(1)}MB`);

function FileStats({ stats }: { stats: TransferFileStats }) {
  return (
    <>
      글 파일 {stats.textCount}개 ({mb(stats.textBytes)}) · 그 밖의 파일 {stats.binaryCount}개 ({mb(stats.binaryBytes)})
      {stats.largest.length > 0 && (
        <details>
          <summary className="report-muted">큰 파일</summary>
          <ul className="move-list">
            {stats.largest.map((f) => (
              <li key={f.path}>
                <code>{f.path}</code> {mb(f.size)}
                {f.binary ? " · 글 아님" : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function Skipped({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <details>
      <summary>담지 않는 파일 {list.length}개 (비밀일 수 있는 파일·다시 만들 수 있는 폴더)</summary>
      <ul className="move-list">
        {list.slice(0, 50).map((s) => (
          <li key={s}>
            <code>{s}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function SessionExportDialog({ hostId, sessionFile, onClose }: { hostId: string; sessionFile: string; onClose: () => void }) {
  const [plan, setPlan] = useState<SessionExportPlan>();
  const [error, setError] = useState<string>();
  const [content, setContent] = useState<"all" | "text" | "none">("all");
  const [fullHistory, setFullHistory] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ path: string; bytes: number; summary: SessionBundleSummary }>();

  useEffect(() => {
    window.piDesktop.sessionExportPlan(hostId, sessionFile).then(
      (p) => {
        setPlan(p);
        if (p.project.kind === "git") setFullHistory(!p.project.hasRemotes || p.project.historyBytes < 50 * 1024 * 1024);
        // git이 아닌 폴더는 글 파일만을 먼저 권한다. 폴더가 없으면 세션만
        if (p.project.kind === "files") setContent(p.project.binaryCount > 0 ? "text" : "all");
        if (p.project.kind === "none") setContent("none");
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [hostId, sessionFile]);

  const run = async () => {
    if (!plan) return;
    setBusy(true);
    setError(undefined);
    try {
      const name = `${(plan.name ?? plan.cwd.split(/[\\/]/).filter(Boolean).pop() ?? "session").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "session"}.pisession`;
      const out = await window.piDesktop.exportSession(
        hostId,
        { sessionFile, content, ...(plan.project.kind === "git" ? { fullHistory } : {}), ...(password ? { password } : {}) },
        name,
      );
      if (out) setDone({ path: out.path, bytes: out.result.size, summary: out.result.summary });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const p = plan?.project;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal report-dialog" role="dialog" aria-label="세션 내보내기">
        <h3 className="modal-title">세션 내보내기 (다른 PC에서 이어 하기)</h3>
        {!plan && !error && <p className="report-muted">세션과 작업 폴더를 살펴보는 중…</p>}
        {error && <p className="move-error">{error}</p>}
        {done ? (
          <>
            <p>
              <strong>저장했습니다.</strong> <code>{done.path}</code> ({mb(done.bytes)}
              {done.summary.encrypted ? ", 암호화" : ""})
            </p>
            <ol className="report-steps">
              <li>이 파일을 다른 PC로 옮깁니다 (USB, 메일, 메신저, 클라우드 드라이브).</li>
              <li>그 PC의 Pi Desktop에서 파일 → "세션 가져오기…"로 엽니다.</li>
              {done.summary.encrypted && <li>비밀번호는 파일과 다른 길로 알려 주세요.</li>}
              {done.summary.skipped.length > 0 && <li>담지 않은 파일({done.summary.skipped.length}개, .env 등)은 필요하면 따로 옮기세요.</li>}
            </ol>
            <div className="modal-actions">
              <button type="button" className="primary" onClick={onClose}>
                닫기
              </button>
            </div>
          </>
        ) : (
          plan &&
          p && (
            <>
              <p className="move-head">
                <strong>{plan.name ?? "이름 없는 세션"}</strong> · 기록 {plan.entries}줄 ({mb(plan.sessionBytes)})
                <br />
                <span className="report-muted">작업 폴더 {plan.cwd}</span>
              </p>
              {p.kind === "git" && (
                <fieldset className="report-include">
                  <legend>git 저장소</legend>
                  <span>
                    {p.branch ? `브랜치 ${p.branch}` : "브랜치 없음(detached)"} · 커밋 {p.head.slice(0, 8)}
                    {p.remote ? ` · 원격 ${p.remote}` : " · 원격 없음"}
                  </span>
                  <span>
                    push하지 않은 커밋 {p.unpushed}개 · 커밋하지 않은 변경 {p.changed}개 · 새 파일 {p.untracked.count}개 ({mb(p.untracked.bytes)})
                  </span>
                  <label>
                    <input type="radio" checked={content === "all"} onChange={() => setContent("all")} />
                    작업 상태도 담기 (커밋·변경·새 파일)
                  </label>
                  <label>
                    <input type="radio" checked={content === "none"} onChange={() => setContent("none")} />
                    세션 기록만 (받는 PC에 같은 저장소가 이미 같은 상태로 있을 때)
                  </label>
                  {content === "all" && (
                    <label>
                      <input type="checkbox" checked={fullHistory || !p.hasRemotes} disabled={!p.hasRemotes} onChange={(e) => setFullHistory(e.target.checked)} />
                      저장소 기록 전체 담기 (약 {mb(p.historyBytes)}) — 받는 PC가 원격 저장소에 접속하지 못할 때 (회사 ↔ 집)
                    </label>
                  )}
                  <Skipped list={p.skipped} />
                </fieldset>
              )}
              {p.kind === "files" && (
                <fieldset className="report-include">
                  <legend>작업 폴더 (git 아님) · 파일 {p.count}개, {mb(p.bytes)}</legend>
                  <span>
                    <FileStats stats={p} />
                  </span>
                  {p.truncated && <span className="move-error">파일이 너무 많아 앞의 5000개만 셌습니다. 세션 기록만 옮기기를 권합니다.</span>}
                  <label>
                    <input type="radio" checked={content === "text"} onChange={() => setContent("text")} />
                    글 파일만 담기 — 소스·문서 ({mb(p.textBytes)}, 압축하면 더 작아집니다)
                  </label>
                  <label>
                    <input type="radio" checked={content === "all"} onChange={() => setContent("all")} />
                    모든 파일 담기 ({mb(p.bytes)})
                  </label>
                  <label>
                    <input type="radio" checked={content === "none"} onChange={() => setContent("none")} />
                    세션 기록만
                  </label>
                  <Skipped list={p.skipped} />
                </fieldset>
              )}
              {p.kind === "none" && <p className="report-muted">작업 폴더가 이 호스트에 없어 세션 기록만 담습니다.</p>}
              <label className="report-hide">
                비밀번호 (선택 · 메일·메신저로 보낼 때 권장)
                <input className="modal-input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <div className="report-guard">
                API 키·로그인 정보는 담지 않습니다 (받는 PC에서 따로 로그인). .env·키 파일도 뺍니다. 회사 코드를 개인 PC로 옮겨도 되는지는 회사 규정을 먼저
                확인하세요.
              </div>
              <div className="modal-actions">
                <button type="button" onClick={onClose} disabled={busy}>
                  취소
                </button>
                <button type="button" className="primary" onClick={() => void run()} disabled={busy}>
                  {busy ? "만드는 중…" : "파일로 저장…"}
                </button>
              </div>
            </>
          )
        )}
        {!plan && error && (
          <div className="modal-actions">
            <button type="button" onClick={onClose}>
              닫기
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function describeProject(summary: SessionBundleSummary): string {
  const p = summary.project;
  if (p.kind === "git") {
    const parts = [`git ${p.branch ?? "(detached)"} @ ${p.head.slice(0, 8)}`];
    parts.push(p.full ? "전체 기록 포함" : p.remote ? `원격 ${p.remote}에서 받음` : "원격 없음");
    if (p.patch) parts.push("커밋하지 않은 변경");
    if (p.untracked) parts.push(`새 파일 ${p.untracked}개`);
    return parts.join(" · ");
  }
  if (p.kind === "files") return `파일 ${p.files}개`;
  return "세션 기록만";
}

export function SessionImportDialog({
  hostId,
  onBrowse,
  onImported,
  onClose,
}: {
  hostId: string;
  /** 받을 폴더의 부모를 고른다 */
  onBrowse: (current: string) => Promise<string | undefined>;
  onImported: (result: SessionImportResult, name?: string) => void;
  onClose: () => void;
}) {
  const [opened, setOpened] = useState<{ id: string; fileName: string }>();
  const [inspect, setInspect] = useState<SessionImportInspectResult>();
  const [password, setPassword] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<SessionImportResult>();

  useEffect(() => {
    let cancelled = false;
    window.piDesktop.openSessionBundle(hostId).then(
      (o) => {
        if (cancelled) return;
        if (!o) return onClose();
        setOpened({ id: o.id, fileName: o.fileName });
        setInspect(o.inspect);
        if (o.inspect.suggestedDir) setTarget(o.inspect.suggestedDir);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId]);

  const close = () => {
    if (opened && !result) void window.piDesktop.discardSessionBundle(hostId, opened.id).catch(() => undefined);
    onClose();
  };

  const unlock = async () => {
    if (!opened) return;
    const next = await window.piDesktop.inspectSessionBundle(hostId, opened.id, password);
    setInspect(next);
    if (next.suggestedDir) setTarget(next.suggestedDir);
  };

  const run = async () => {
    if (!opened || !target.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      setResult(await window.piDesktop.importSessionBundle(hostId, opened.id, target.trim(), password || undefined));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const summary = inspect?.summary;
  const sep = target.includes("\\") ? "\\" : "/";
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && close()}>
      <div className="modal report-dialog" role="dialog" aria-label="세션 가져오기">
        <h3 className="modal-title">세션 가져오기</h3>
        {!opened && !error && <p className="report-muted">파일을 고르는 중…</p>}
        {error && <p className="move-error">{error}</p>}
        {opened && inspect?.needsPassword && (
          <>
            <p>
              <code>{opened.fileName}</code>은 암호화돼 있습니다.
            </p>
            {inspect.error && <p className="move-error">{inspect.error}</p>}
            <input
              className="modal-input"
              type="password"
              placeholder="비밀번호"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void unlock()}
            />
            <div className="modal-actions">
              <button type="button" onClick={close}>
                취소
              </button>
              <button type="button" className="primary" onClick={() => void unlock()} disabled={!password}>
                열기
              </button>
            </div>
          </>
        )}
        {opened && summary && !result && (
          <>
            <p className="move-head">
              <strong>{summary.name ?? "이름 없는 세션"}</strong> · 기록 {summary.entries}줄 · {mb(summary.bytes)}
              <br />
              <span className="report-muted">
                {new Date(summary.createdAt).toLocaleString()}에 {summary.sourcePlatform === "win32" ? "Windows" : summary.sourcePlatform}의 {summary.sourceCwd}에서
              </span>
              <br />
              {describeProject(summary)}
            </p>
            {summary.project.kind === "git" && !summary.project.full && summary.project.remote && (
              <div className="report-guard">이 PC에서 원격 저장소({summary.project.remote})에 접속할 수 있어야 합니다. 안 되면 보내는 PC에서 "저장소 기록 전체 담기"를 켜고 다시 내보내세요.</div>
            )}
            <Skipped list={summary.skipped} />
            <label className="report-hide">
              받을 폴더 {summary.project.kind === "git" ? "(새 폴더, 또는 같은 저장소의 깨끗한 폴더)" : "(새 폴더 또는 빈 폴더)"}
              <span className="move-row">
                <input className="modal-input" value={target} onChange={(e) => setTarget(e.target.value)} />
                <button
                  type="button"
                  onClick={() =>
                    void onBrowse(target).then((parent) => {
                      if (parent && summary) setTarget(`${parent.replace(/[\\/]+$/, "")}${sep}${summary.folderName}`);
                    })
                  }
                >
                  찾아보기…
                </button>
              </span>
            </label>
            <div className="modal-actions">
              <button type="button" onClick={close} disabled={busy}>
                취소
              </button>
              <button type="button" className="primary" onClick={() => void run()} disabled={busy || !target.trim()}>
                {busy ? "가져오는 중…" : "가져오기"}
              </button>
            </div>
          </>
        )}
        {result && (
          <>
            <p>
              <strong>가져왔습니다.</strong> 작업 폴더 <code>{result.cwd}</code>
            </p>
            {result.notes.length > 0 && (
              <ul className="report-steps">
                {result.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
            <div className="modal-actions">
              <button type="button" onClick={onClose}>
                닫기
              </button>
              <button type="button" className="primary" onClick={() => onImported(result, summary?.name)}>
                세션 열기
              </button>
            </div>
          </>
        )}
        {!opened && error && (
          <div className="modal-actions">
            <button type="button" onClick={onClose}>
              닫기
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
