import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  buildIssue,
  issueUrl,
  parseHideWords,
  type ReportDraft,
  type ReportKind,
  type ReportPiContext,
  type ReportSystemInfo,
  type ReportTarget,
  type ReportWorkspace,
} from "../shared/report";
import { openChatFind } from "./chat-find";
import {
  addClientError,
  captureErrors,
  clientErrors,
  describeElement,
  isBridgeMessage,
  isEditable,
  REPORT_CONTEXT_EVENT,
  REPORT_OPEN_EVENT,
  type ReportContextRequest,
  type ReportOpenRequest,
} from "./report-bridge";

/**
 * 문제 알리기 (docs/ISSUE-REPORTING.md). Shell 위에 늘 붙어 있다.
 *
 * - 오른쪽 클릭(데스크톱): 입력칸이 아닌 곳에서 "여기서 문제 알리기·개선 제안" 메뉴를 띄운다. Agent·Mate 화면(iframe)의 오른쪽 클릭도
 *   report-bridge가 넘겨 준다. 웹은 브라우저 메뉴(길게 눌러 복사 등)를 가로채지 않고 메뉴의 "화면에서 가리켜 알리기"를 쓴다.
 * - 지점 고르기: 화면을 덮고 누른 곳을 가리킨 지점으로 삼는다 (휴대폰도 같다).
 * - 데스크톱은 창을 찍어 가리킨 곳에 빨간 상자를 그린 스크린샷을 만든다 (클립보드로 복사해 이슈에 붙여 넣는다).
 * - 창에서 내용을 고르고 미리 본 뒤 "GitHub에서 열기"를 누르면, 가린 본문을 채운 새 이슈 화면을 연다.
 */

interface MenuState {
  x: number;
  y: number;
  target: ReportTarget;
  hasSelection: boolean;
  selection: string;
}

interface DialogState {
  kind: ReportKind;
  workspace: ReportWorkspace;
  target?: ReportTarget;
  screenshot?: string;
}

const HIDE_KEY = "pi-desktop.report.hide";
const GUIDE_URL = "https://github.com/soulfactorx/pi-desktop/blob/main/docs/ISSUE-REPORTING.md";

function readHide(): string {
  try {
    return localStorage.getItem(HIDE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveHide(value: string): void {
  try {
    localStorage.setItem(HIDE_KEY, value);
  } catch {
    // 기억하지 못해도 이번 보고에는 쓴다
  }
}

/**
 * 긴 글을 클립보드에 넣는다. 보안 연결이 아닌 웹(http로 연 휴대폰 웹)에는 navigator.clipboard가 없어
 * 숨긴 입력칸에 넣고 골라 복사 명령을 쓴다 (지금 고른 글이 아니라 이 글을 복사하도록).
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 아래 복사 명령으로
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  document.body.appendChild(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** 창 화면을 찍고 가리킨 곳에 빨간 상자를 그린다 (데스크톱만) */
async function captureWithBox(target: ReportTarget | undefined): Promise<string | undefined> {
  if (window.piDesktop.shell !== "electron") return undefined;
  await nextFrame();
  const shot = await window.piDesktop.reportCapture().catch(() => undefined);
  if (!shot) return undefined;
  if (!target?.rect) return shot;
  try {
    const img = new Image();
    img.src = shot;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return shot;
    ctx.drawImage(img, 0, 0);
    const scale = img.naturalWidth / window.innerWidth;
    const r = target.rect;
    ctx.strokeStyle = "#f2555a";
    ctx.lineWidth = Math.max(3, 3 * scale);
    ctx.strokeRect(r.x * scale, r.y * scale, Math.max(r.w, 8) * scale, Math.max(r.h, 8) * scale);
    return canvas.toDataURL("image/png");
  } catch {
    return shot;
  }
}

/** iframe(작업 공간 화면) 안 좌표의 사각형을 맨 위 창 좌표로 옮긴다 */
function offsetTarget(target: ReportTarget, frame: HTMLIFrameElement | undefined, workspace: ReportWorkspace): ReportTarget {
  if (!frame) return { ...target, workspace };
  const box = frame.getBoundingClientRect();
  return {
    ...target,
    workspace,
    ...(target.rect ? { rect: { ...target.rect, x: Math.round(target.rect.x + box.left), y: Math.round(target.rect.y + box.top) } } : {}),
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
}

function frames(): Array<{ frame: HTMLIFrameElement; workspace: ReportWorkspace }> {
  return [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-workspace]")].map((frame) => ({
    frame,
    workspace: frame.dataset.workspace as ReportWorkspace,
  }));
}

export function ReportLayer({ active }: { active: ReportWorkspace }) {
  const [menu, setMenu] = useState<MenuState>();
  const [picking, setPicking] = useState<{ kind: ReportKind } | undefined>();
  const [hover, setHover] = useState<{ x: number; y: number; w: number; h: number }>();
  const [dialog, setDialog] = useState<DialogState>();
  const activeRef = useRef(active);
  activeRef.current = active;

  // 이 창의 오류를 모은다 (iframe의 오류는 메시지로 온다)
  useEffect(() => captureErrors("renderer"), []);

  const open = useCallback(async (kind: ReportKind, workspace: ReportWorkspace, target?: ReportTarget) => {
    setMenu(undefined);
    setPicking(undefined);
    setHover(undefined);
    // 창이 뜨기 전에 찍는다 (스크린샷에 이 창이 찍히지 않게)
    const screenshot = target ? await captureWithBox(target) : await captureWithBox(undefined);
    setDialog({ kind, workspace, ...(target ? { target } : {}), ...(screenshot ? { screenshot } : {}) });
  }, []);

  // 메뉴 명령(App) → 열기
  useEffect(() => {
    const onOpen = (e: Event) => {
      const req = (e as CustomEvent<ReportOpenRequest>).detail;
      if (req.mode === "pick") {
        setDialog(undefined);
        setPicking({ kind: req.kind ?? "bug" });
        return;
      }
      void open(req.kind ?? "bug", req.workspace ?? req.target?.workspace ?? activeRef.current, req.target);
    };
    window.addEventListener(REPORT_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(REPORT_OPEN_EVENT, onOpen);
  }, [open]);

  // 작업 공간 화면(iframe)에서 온 메시지: 자기 iframe이 보낸 것만 받는다
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!isBridgeMessage(e.data)) return;
      const from = frames().find((f) => f.frame.contentWindow === e.source);
      if (!from) return;
      const data = e.data;
      if (data.type === "pi-report:error") {
        addClientError({ ...data.entry, source: from.workspace });
      } else if (data.type === "pi-report:open") {
        const req = data.request;
        if (req.mode === "pick") setPicking({ kind: req.kind ?? "bug" });
        else void open(req.kind ?? "bug", from.workspace, req.target ? offsetTarget(req.target, from.frame, from.workspace) : undefined);
      } else if (data.type === "pi-report:menu") {
        const box = from.frame.getBoundingClientRect();
        setMenu({
          x: data.x + box.left,
          y: data.y + box.top,
          target: offsetTarget(data.target, from.frame, from.workspace),
          hasSelection: data.hasSelection,
          selection: data.target.selection ?? "",
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [open]);

  // 오른쪽 클릭 (데스크톱의 Pi 화면). 터미널·입력칸처럼 자기 메뉴가 있거나 편집하는 곳은 그대로 둔다
  useEffect(() => {
    if (window.piDesktop.shell === "web") return;
    const onContext = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || !el || isEditable(el) || el.closest(".report-layer")) return;
      e.preventDefault();
      const selection = window.getSelection()?.toString() ?? "";
      setMenu({ x: e.clientX, y: e.clientY, target: describeElement(el, "pi"), hasSelection: selection.trim().length > 0, selection });
    };
    window.addEventListener("contextmenu", onContext);
    return () => window.removeEventListener("contextmenu", onContext);
  }, []);

  // 메뉴 닫기: 다른 곳 누름·Esc·스크롤·창 크기
  useEffect(() => {
    if (!menu && !picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenu(undefined);
      setPicking(undefined);
      setHover(undefined);
    };
    const close = () => setMenu(undefined);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu, picking]);

  /** 지점 고르기 중 한 점 아래의 요소 (덮개는 건너뛴다). iframe이면 그 화면에 물어본다 */
  const pointTarget = useCallback(async (x: number, y: number): Promise<ReportTarget | undefined> => {
    const el = document.elementsFromPoint(x, y).find((n) => !n.closest(".report-layer"));
    if (!el) return undefined;
    const frame = frames().find((f) => f.frame === el);
    if (!frame) return describeElement(el, activeRef.current === "pi" ? "pi" : activeRef.current);
    const box = frame.frame.getBoundingClientRect();
    const id = Math.floor(Math.random() * 1e9);
    const reply = await new Promise<ReportTarget | undefined>((resolve) => {
      const done = (target?: ReportTarget) => {
        window.removeEventListener("message", onMessage);
        clearTimeout(timer);
        resolve(target);
      };
      const onMessage = (e: MessageEvent) => {
        if (e.source === frame.frame.contentWindow && isBridgeMessage(e.data) && e.data.type === "pi-report:described" && e.data.id === id) done(e.data.target);
      };
      const timer = setTimeout(() => done(undefined), 1500);
      window.addEventListener("message", onMessage);
      frame.frame.contentWindow?.postMessage({ type: "pi-report:describe-at", id, x: x - box.left, y: y - box.top }, "*");
    });
    // 답이 없으면(옛 화면) 작업 공간 전체를 가리킨 것으로 둔다
    const fallback: ReportTarget = {
      workspace: frame.workspace,
      path: `iframe[${frame.workspace}]`,
      rect: { x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) },
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
    return reply ? offsetTarget(reply, frame.frame, frame.workspace) : fallback;
  }, []);

  const pickMove = (x: number, y: number) => {
    const el = document.elementsFromPoint(x, y).find((n) => !n.closest(".report-layer"));
    if (!el) return setHover(undefined);
    const r = el.getBoundingClientRect();
    setHover({ x: r.left, y: r.top, w: r.width, h: r.height });
  };

  return (
    <div className="report-layer">
      {menu &&
        createPortal(
          <div className="report-menu-backdrop" onMouseDown={() => setMenu(undefined)} onContextMenu={(e) => e.preventDefault()}>
            <div
              className="report-menu"
              role="menu"
              style={{ left: Math.min(menu.x, window.innerWidth - 240), top: Math.min(menu.y, window.innerHeight - 140) }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {menu.hasSelection && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void copyText(menu.selection);
                    setMenu(undefined);
                  }}
                >
                  복사
                </button>
              )}
              {menu.target.workspace === "pi" && /\bdiv\.chat\b/.test(menu.target.path) && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(undefined);
                    openChatFind(menu.selection.trim() && !menu.selection.includes("\n") ? menu.selection.trim() : undefined);
                  }}
                >
                  대화에서 찾기… <span className="report-menu-key">Ctrl+F</span>
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => void open("bug", menu.target.workspace, menu.target)}>
                여기서 문제 알리기…
              </button>
              <button type="button" role="menuitem" onClick={() => void open("idea", menu.target.workspace, menu.target)}>
                여기서 개선 제안…
              </button>
            </div>
          </div>,
          document.body,
        )}
      {picking &&
        createPortal(
          <div
            className="report-layer report-pick"
            onMouseMove={(e) => pickMove(e.clientX, e.clientY)}
            // 선택한 글이 풀리지 않게 한다
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              const kind = picking.kind;
              void pointTarget(e.clientX, e.clientY).then((target) => open(kind, target?.workspace ?? activeRef.current, target));
            }}
          >
            {hover && <div className="report-pick-box" style={{ left: hover.x, top: hover.y, width: hover.w, height: hover.h }} />}
            <div className="report-pick-hint">
              알릴 곳을 누르세요 · 선택한 글도 함께 담습니다
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPicking(undefined);
                  setHover(undefined);
                }}
              >
                취소 (Esc)
              </button>
            </div>
          </div>,
          document.body,
        )}
      {dialog && createPortal(<ReportDialog initial={dialog} onClose={() => setDialog(undefined)} />, document.body)}
    </div>
  );
}

function piContext(): ReportPiContext | undefined {
  const request: ReportContextRequest = {};
  window.dispatchEvent(new CustomEvent<ReportContextRequest>(REPORT_CONTEXT_EVENT, { detail: request }));
  return request.pi;
}

function ReportDialog({ initial, onClose }: { initial: DialogState; onClose: () => void }) {
  const [kind, setKind] = useState<ReportKind>(initial.kind);
  const [workspace, setWorkspace] = useState<ReportWorkspace>(initial.workspace);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState("");
  const [expected, setExpected] = useState("");
  const [hide, setHide] = useState(readHide);
  const [include, setInclude] = useState({ target: !!initial.target, errors: true, actions: true, pi: true, screenshot: !!initial.screenshot });
  const [system, setSystem] = useState<ReportSystemInfo>();
  const [pi] = useState(piContext);
  const [errors] = useState(clientErrors);
  const [preview, setPreview] = useState(false);
  // opened: 이 기기의 기본 브라우저로 열었다. copied: 주소만 복사했다 (다른 브라우저·나중에 로그인해서 열 사람)
  const [sent, setSent] = useState<{ bodyInUrl: boolean; how: "opened" | "copied"; url: string }>();
  const [note, setNote] = useState<string>();
  const client = useMemo(
    () => ({ userAgent: navigator.userAgent, screen: { w: window.screen.width, h: window.screen.height, dpr: window.devicePixelRatio } }),
    [],
  );

  useEffect(() => {
    void window.piDesktop.reportInfo().then(setSystem, () => setSystem(undefined));
  }, []);

  const draft: ReportDraft = {
    kind,
    title,
    description,
    ...(kind === "bug" ? { steps } : {}),
    expected,
    workspace,
    ...(initial.target ? { target: { ...initial.target, workspace } } : {}),
    ...(system ? { system } : {}),
    ...(pi ? { pi } : {}),
    clientErrors: errors,
    client,
    hide: parseHideWords(hide),
    include: { target: include.target, errors: include.errors, actions: include.actions, pi: include.pi },
    screenshot: include.screenshot && !!initial.screenshot,
  };
  const issue = buildIssue(draft);
  const ready = title.trim().length > 0 && description.trim().length > 0;

  const copyScreenshot = async () => {
    if (!initial.screenshot) return;
    const ok = await window.piDesktop.reportCopyImage(initial.screenshot).catch(() => false);
    setNote(ok ? "스크린샷을 복사했습니다. GitHub 본문의 '스크린샷' 자리에 붙여 넣으세요 (Ctrl+V)." : "스크린샷을 복사하지 못했습니다.");
  };

  const send = async () => {
    saveHide(hide);
    const { url, bodyInUrl } = issueUrl(issue);
    if (!bodyInUrl) {
      const ok = await copyText(issue.body);
      setNote(ok ? "본문이 길어 클립보드에 복사했습니다. GitHub 화면의 본문 칸에 붙여 넣으세요." : "본문을 복사하지 못했습니다. 아래 '본문 복사'를 눌러 보세요.");
    }
    window.open(url, "_blank", "noopener");
    setSent({ bodyInUrl, how: "opened", url });
  };

  /** 새 이슈 주소만 복사한다. 쓰는 브라우저(로그인한 브라우저)의 주소창에 붙여 넣어 연다 */
  const copyUrl = async () => {
    saveHide(hide);
    const { url, bodyInUrl } = issueUrl(issue);
    const ok = await copyText(url);
    setNote(
      ok
        ? `새 이슈 주소를 복사했습니다.${bodyInUrl ? "" : " 본문이 길어 주소에 다 담지 못했으니, 주소를 연 뒤 '본문 복사'로 본문도 붙여 넣으세요."}`
        : "주소를 복사하지 못했습니다. 아래 칸의 주소를 골라 직접 복사하세요.",
    );
    setSent({ bodyInUrl, how: "copied", url });
  };

  return (
    <div className="modal-backdrop report-layer" onMouseDown={(e) => e.target === e.currentTarget && !sent && onClose()}>
      <div className="modal report-dialog" role="dialog" aria-label="문제 알리기·개선 제안">
        <div className="modal-head">
          <span className="modal-badge">GitHub 이슈 · 공개</span>
          <button type="button" className="link" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        {sent ? (
          <>
            <h3 className="modal-title">GitHub에서 마무리하세요</h3>
            <ol className="report-steps">
              {sent.how === "copied" && <li>쓰는 브라우저의 주소창에 복사한 주소를 붙여 넣고 엽니다 (아래 칸의 주소와 같습니다).</li>}
              <li>{sent.how === "copied" ? "새 이슈 화면에서" : "브라우저에 열린 새 이슈 화면에서"} GitHub에 로그인합니다 (로그인돼 있으면 건너뜁니다).</li>
              {!sent.bodyInUrl &&
                (sent.how === "copied" ? (
                  <li>"본문 복사"를 누르고, 본문 칸의 안내 글을 지운 뒤 붙여 넣습니다 (Ctrl+V).</li>
                ) : (
                  <li>본문 칸의 안내 글을 지우고 붙여 넣습니다 (Ctrl+V). 본문은 클립보드에 있습니다.</li>
                ))}
              {initial.screenshot && include.screenshot && <li>"스크린샷 복사"를 누르고 본문의 스크린샷 자리에 붙여 넣습니다.</li>}
              <li>공개되어도 괜찮은 내용인지 한 번 더 보고 "Create"를 누릅니다.</li>
            </ol>
            {sent.how === "copied" && (
              <textarea
                className="report-url"
                readOnly
                rows={3}
                value={sent.url}
                aria-label="새 이슈 주소"
                onFocus={(e) => e.currentTarget.select()}
              />
            )}
            {note && <p className="report-note">{note}</p>}
            <div className="modal-actions">
              <button type="button" onClick={() => void copyText(sent.url).then((ok) => setNote(ok ? "새 이슈 주소를 복사했습니다." : "주소를 복사하지 못했습니다."))}>
                주소 복사
              </button>
              <button type="button" onClick={() => void copyText(issue.body).then((ok) => setNote(ok ? "본문을 복사했습니다." : "본문을 복사하지 못했습니다."))}>
                본문 복사
              </button>
              {initial.screenshot && include.screenshot && (
                <button type="button" onClick={() => void copyScreenshot()}>
                  스크린샷 복사
                </button>
              )}
              <button type="button" className="primary" onClick={onClose}>
                닫기
              </button>
            </div>
          </>
        ) : (
          <>
            <h3 className="modal-title">{kind === "bug" ? "문제 알리기" : "개선 제안"}</h3>
            <div className="report-row">
              <div className="report-toggle" role="radiogroup" aria-label="종류">
                <button type="button" className={kind === "bug" ? "on" : ""} onClick={() => setKind("bug")}>
                  버그
                </button>
                <button type="button" className={kind === "idea" ? "on" : ""} onClick={() => setKind("idea")}>
                  개선 제안
                </button>
              </div>
              <label className="report-inline">
                작업 공간
                <select value={workspace} onChange={(e) => setWorkspace(e.target.value as ReportWorkspace)}>
                  <option value="pi">Pi</option>
                  <option value="agent">Agent</option>
                  <option value="mate">Mate</option>
                </select>
              </label>
            </div>
            <input className="modal-input" placeholder="제목 (한 줄로)" value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} autoFocus />
            <textarea
              className="modal-input"
              rows={4}
              placeholder={kind === "bug" ? "무엇이 잘못됐나요? (보인 메시지, 언제부터인지)" : "무엇을 바라나요? 어떤 불편이 있었나요?"}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            {kind === "bug" && (
              <textarea className="modal-input" rows={3} placeholder={"재현 순서 (선택)\n1. …\n2. …"} value={steps} onChange={(e) => setSteps(e.target.value)} />
            )}
            <textarea
              className="modal-input"
              rows={2}
              placeholder={kind === "bug" ? "기대한 동작 (선택)" : "기대하는 효과 (선택)"}
              value={expected}
              onChange={(e) => setExpected(e.target.value)}
            />

            <fieldset className="report-include">
              <legend>함께 담을 것</legend>
              {initial.target && (
                <label>
                  <input type="checkbox" checked={include.target} onChange={(e) => setInclude({ ...include, target: e.target.checked })} />
                  가리킨 지점 <code>{initial.target.path.split(" › ").slice(-2).join(" › ") || "화면"}</code>
                  {initial.target.selection ? ` · 선택한 글 ${initial.target.selection.length}자` : ""}
                  {initial.target.text ? ` · 주변 내용 ${initial.target.text.length}자` : ""}
                </label>
              )}
              {initial.screenshot && (
                <label>
                  <input type="checkbox" checked={include.screenshot} onChange={(e) => setInclude({ ...include, screenshot: e.target.checked })} />
                  스크린샷 (따로 복사해 붙여 넣음 · 화면의 개인 정보는 가려지지 않습니다)
                </label>
              )}
              <label>
                <input type="checkbox" checked={include.errors} onChange={(e) => setInclude({ ...include, errors: e.target.checked })} />
                최근 오류 {(system?.errors.length ?? 0) + errors.length}건
              </label>
              <label>
                <input type="checkbox" checked={include.actions} onChange={(e) => setInclude({ ...include, actions: e.target.checked })} />
                최근 작업 기록 {system?.actions.length ?? 0}건 (설치·설정 변경 등)
              </label>
              {workspace === "pi" && pi && (
                <label>
                  <input type="checkbox" checked={include.pi} onChange={(e) => setInclude({ ...include, pi: e.target.checked })} />
                  지금 탭 상태 (연결·Pi·모델, 최근 툴 {pi.tools.length}개·오류 {pi.notices.length}건)
                </label>
              )}
              <span className="report-muted">앱 버전·OS는 늘 담습니다. 대화 내용 전체와 입력칸 내용은 담지 않습니다.</span>
            </fieldset>
            {initial.screenshot && include.screenshot && <img className="report-shot" src={initial.screenshot} alt="가리킨 곳을 빨간 상자로 표시한 스크린샷" />}

            <label className="report-hide">
              더 가릴 말 (회사·프로젝트·사람 이름 등, 쉼표로 구분 · 이 기기에 기억)
              <input className="modal-input" value={hide} onChange={(e) => setHide(e.target.value)} placeholder="예: 우리회사, project-x" />
            </label>

            <div className="report-guard">
              <strong>공개 저장소에 올라갑니다.</strong> 누구나 볼 수 있고 지워도 사본이 남을 수 있습니다.
              API 키·토큰·비밀번호·메일·집 폴더 이름·IP는 앱이 자동으로 가립니다({issue.masked}곳). 그래도 회사 코드·고객 정보·내부 주소가
              남지 않았는지 미리 보기에서 확인하세요. 보안 취약점은 공개 이슈로 올리지 마세요.{" "}
              <a href={GUIDE_URL} target="_blank" rel="noreferrer">
                안내 보기
              </a>
            </div>

            {preview && (
              <pre className="report-preview" aria-label="이슈 본문 미리 보기">
                {issue.title}
                {"\n\n"}
                {issue.body}
              </pre>
            )}
            {note && <p className="report-note">{note}</p>}
            <div className="modal-actions">
              <button type="button" onClick={() => setPreview(!preview)}>
                {preview ? "미리 보기 닫기" : "미리 보기"}
              </button>
              <button type="button" onClick={() => void copyText(`${issue.title}\n\n${issue.body}`).then((ok) => setNote(ok ? "제목과 본문을 복사했습니다." : "복사하지 못했습니다."))}>
                본문 복사
              </button>
              <button
                type="button"
                disabled={!ready}
                title={ready ? "다른 브라우저에서 열 수 있게 새 이슈 주소를 복사합니다" : "제목과 설명을 적어 주세요"}
                onClick={() => void copyUrl()}
              >
                주소 복사
              </button>
              <button type="button" className="primary" disabled={!ready} title={ready ? "" : "제목과 설명을 적어 주세요"} onClick={() => void send()}>
                GitHub에서 열기
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
