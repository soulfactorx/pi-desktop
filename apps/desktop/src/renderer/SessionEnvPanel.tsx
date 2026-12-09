import { useCallback, useEffect, useMemo, useState } from "react";
import type { FolderEnv, ResourcesView } from "@pi-desktop/host-protocol/messages";
import type { ChatItem } from "./chat-state";
import { InheritControl } from "./InheritControl";
import { shortPath } from "./resources-view";
import { ACTION_LABEL, relativeTo, touchedFiles } from "./session-env";

interface Props {
  hostId: string;
  hostLabel: string;
  /** 세션의 작업 폴더 */
  cwd: string;
  sessionFile?: string;
  piVersion?: string;
  /** 세션이 열려 있으면(읽기 전용 따라 보기가 아니면) true: 상속을 바꾸면 다시 열어야 한다고 알린다 */
  live: boolean;
  items: readonly ChatItem[];
  /** 탐색기에서 보기 (로컬·WSL만) */
  onReveal?: (path: string) => void;
  onOpenResources: () => void;
  onClose: () => void;
}

/**
 * 세션 환경 창: 지금 세션이 쓰는 작업 폴더·세션 파일·git 저장소·AGENTS.md·물려받는 리소스·이 세션이 다룬 파일.
 * 상단 바의 "지금 세션 <폴더>"를 눌러 연다.
 */
export function SessionEnvPanel({ hostId, hostLabel, cwd, sessionFile, piVersion, live, items, onReveal, onOpenResources, onClose }: Props) {
  const [env, setEnv] = useState<FolderEnv>();
  const [resources, setResources] = useState<ResourcesView>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [folder, view] = await Promise.all([window.piDesktop.folderEnv(hostId, cwd), window.piDesktop.listResources(hostId, cwd).catch(() => undefined)]);
      setEnv(folder);
      setResources(view);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [hostId, cwd]);

  useEffect(() => void load(), [load]);

  const files = useMemo(() => touchedFiles(items, cwd), [items, cwd]);
  const git = env?.git;
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(text);
      setTimeout(() => setCopied(undefined), 1500);
    });
  };

  const pathRow = (label: string, path: string | undefined, hint?: string) =>
    path && (
      <div className="env-row">
        <span className="env-label">{label}</span>
        <span className="env-value" title={path}>
          {path}
          {hint && <span className="muted"> {hint}</span>}
        </span>
        <span className="env-actions">
          <button type="button" className="small" onClick={() => copy(path)}>
            {copied === path ? "복사함" : "복사"}
          </button>
          {onReveal && (
            <button type="button" className="small" onClick={() => onReveal(path)}>
              위치 열기
            </button>
          )}
        </span>
      </div>
    );

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal session-env" role="dialog" aria-label="세션 환경" onMouseDown={(e) => e.stopPropagation()}>
        <header className="pi-manager-head">
          <h2>세션 환경</h2>
          <span className="modal-badge">{hostLabel}</span>
          <span className="spacer" />
          <button type="button" disabled={loading} onClick={() => void load()}>
            {loading ? "읽는 중…" : "다시 읽기"}
          </button>
          <button type="button" onClick={onClose}>
            닫기
          </button>
        </header>
        {error && <div className="banner error">{error}</div>}

        <section className="env-section">
          <h3>폴더와 파일</h3>
          {pathRow("작업 폴더", cwd)}
          {pathRow("세션 파일", sessionFile)}
          {piVersion && (
            <div className="env-row">
              <span className="env-label">Pi</span>
              <span className="env-value">{piVersion}</span>
            </div>
          )}
        </section>

        <section className="env-section">
          <h3>git 저장소</h3>
          {!env ? (
            <p className="muted">읽는 중…</p>
          ) : !git ? (
            <p className="muted">git 저장소가 아닙니다 (또는 이 호스트에 git이 없습니다).</p>
          ) : (
            <>
              {pathRow("저장소", git.root, git.root === cwd ? undefined : `(작업 폴더: ${relativeTo(cwd, git.root) || "."})`)}
              <div className="env-row">
                <span className="env-label">브랜치</span>
                <span className="env-value">
                  {git.branch ?? "브랜치 아님 (detached)"}
                  {git.worktree && <span className="resource-badge">worktree</span>}
                  {git.ahead !== undefined && (git.ahead > 0 || (git.behind ?? 0) > 0) && (
                    <span className="muted">
                      {" "}
                      원격보다 {git.ahead > 0 ? `${git.ahead}개 앞섬` : ""}
                      {git.ahead > 0 && (git.behind ?? 0) > 0 ? " · " : ""}
                      {(git.behind ?? 0) > 0 ? `${git.behind}개 뒤짐` : ""}
                    </span>
                  )}
                </span>
              </div>
              {git.head && (
                <div className="env-row">
                  <span className="env-label">커밋</span>
                  <span className="env-value" title={git.subject}>
                    <code>{git.head}</code> {git.subject}
                  </span>
                </div>
              )}
              {git.remote && (
                <div className="env-row">
                  <span className="env-label">원격</span>
                  <span className="env-value" title={git.remote}>
                    {git.remote}
                  </span>
                </div>
              )}
              <div className="env-row">
                <span className="env-label">바뀐 파일</span>
                <span className="env-value">{git.changed === 0 ? "없음 (깨끗함)" : `${git.changed}개 (커밋 안 됨)`}</span>
              </div>
            </>
          )}
        </section>

        <section className="env-section">
          <h3>
            불러오는 리소스
            <button type="button" className="link" onClick={onOpenResources}>
              리소스 창에서 자세히
            </button>
          </h3>
          {resources ? (
            <>
              <div className="env-row">
                <span className="env-label">컨텍스트</span>
                <span className="env-value env-list">
                  {resources.contextFiles.length === 0
                    ? "AGENTS.md 없음"
                    : resources.contextFiles.map((f) => (
                        <span key={f.path} title={f.path}>
                          {shortPath(f.path, resources)}
                        </span>
                      ))}
                </span>
              </div>
              <div className="env-row">
                <span className="env-label">개수</span>
                <span className="env-value">
                  스킬 {resources.skills.filter((s) => s.enabled).length} · 프롬프트 {resources.prompts.filter((s) => s.enabled).length} · 확장{" "}
                  {resources.extensions.filter((s) => s.enabled).length} · 패키지 {resources.packages.length}
                </span>
              </div>
            </>
          ) : (
            <p className="muted">{loading ? "읽는 중…" : "리소스 목록을 읽지 못했습니다."}</p>
          )}
        </section>

        <section className="env-section">
          <h3>상위 폴더 리소스</h3>
          {env ? <InheritControl hostId={hostId} info={env.inherit} sessionOpen={live} onChanged={setEnv} /> : <p className="muted">읽는 중…</p>}
        </section>

        <section className="env-section">
          <h3>이 세션이 다룬 파일 {files.length > 0 && <span className="muted">{files.length}개</span>}</h3>
          {files.length === 0 ? (
            <p className="muted">아직 read·edit·write 툴로 다룬 파일이 없습니다. (bash로 만진 파일은 여기 나오지 않습니다)</p>
          ) : (
            <ul className="env-files">
              {files.slice(0, 200).map((f) => (
                <li key={f.path} title={f.path}>
                  <span className="env-file-path">{f.shown}</span>
                  {f.actions.map((a) => (
                    <span key={a} className={`resource-badge env-action ${a}`}>
                      {ACTION_LABEL[a]}
                    </span>
                  ))}
                  {f.count > 1 && <span className="muted"> ×{f.count}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
