import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionPruneRemove, SessionSummary } from "@pi-desktop/host-protocol/messages";
import { countLines, filterRows, groupRows, isGroup, layoutTree, type TreeItem, type TreeNode, type TreeRow, type TreeView } from "./session-tree";
import { type FlatTreeNode, unflattenTree } from "../shared/tree-flat";

/** 줄 종류 표시 (색은 테마의 --tree-*) */
const KIND_MARK: Record<TreeRow["kind"], { mark: string; title: string }> = {
  user: { mark: "Q", title: "질문" },
  assistant: { mark: "A", title: "답변" },
  tool: { mark: "$", title: "툴 호출" },
  meta: { mark: "⚙", title: "설정 바뀜" },
};

interface Props {
  hostId: string;
  session: SessionSummary;
  disabled: boolean;
  onFork: (entryId: string) => void;
  /** 같은 세션 안에서 이 위치로 옮긴다 (요약 방법은 부모가 묻는다) */
  onNavigate: (row: TreeRow) => void;
  /** 대화의 일부를 지운다 (확인은 부모가 묻는다) */
  onPrune: (remove: SessionPruneRemove, row?: TreeRow) => void;
  /** 대화 화면에서 고른 질문 (보낸 시각). seq가 바뀌면 그 줄을 고른다 */
  focus?: { at: number; seq: number };
  /** 바뀌면 다시 읽는다 (옮긴 뒤) */
  version: number;
  onClone: () => void;
  onClose: () => void;
}

const VIEWS: Array<{ id: TreeView; label: string; title: string }> = [
  { id: "questions", label: "질문", title: "내가 한 질문만 봅니다 (가장 간단)" },
  { id: "conversation", label: "질문·답", title: "질문과 Pi의 답을 봅니다" },
  { id: "all", label: "전체", title: "툴 호출·설정 바뀜까지 모두 봅니다" },
];

const VIEW_KEY = "pi-desktop.tree-view";
const HELP_KEY = "pi-desktop.tree-help-seen";

function loadView(): TreeView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "conversation" || v === "all" || v === "questions" ? v : "questions";
  } catch {
    return "questions";
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 저장할 수 없으면 이번만
  }
}

function helpSeen(): boolean {
  try {
    return localStorage.getItem(HELP_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * 대화 분기(세션 트리) 패널 (설계 §4.1). Pi get_tree로 대화가 어디서 갈라졌는지 보여준다.
 * 줄을 누르면 아래에 그 줄로 할 수 있는 일(되돌아가 다시 묻기, 새 세션으로 갈라내기)과 무엇이 일어나는지를 보여준다.
 * 질문 바로가기(대화 칸의 ☰)는 화면 스크롤만 하고, 이 패널은 대화의 위치 자체를 옮긴다.
 */
export function TreePanel({ hostId, session, disabled, onFork, onNavigate, onPrune, focus, version, onClose, onClone }: Props) {
  const [rows, setRows] = useState<TreeRow[]>([]);
  const [lines, setLines] = useState(1);
  // 펼친 묶음 (첫 줄 id)
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | undefined>();
  const [view, setView] = useState<TreeView>(loadView);
  const [query, setQuery] = useState("");
  const [currentOnly, setCurrentOnly] = useState(false);
  const [selected, setSelected] = useState<string | undefined>();
  const [help, setHelp] = useState(() => !helpSeen());

  const load = useCallback(async () => {
    try {
      const response = await window.piDesktop.sendCommand(hostId, session.sessionId, { type: "get_tree" });
      if (response.success !== true) throw new Error(String(response.error ?? "트리를 받지 못했습니다"));
      // 메인은 트리를 평평한 목록(nodes)으로 넘긴다 (깊은 트리는 contextBridge를 넘지 못한다, 이슈 #262)
      const data = response.data as { tree?: TreeNode[]; nodes?: FlatTreeNode[]; leafId?: string | null } | undefined;
      const tree = data?.tree ?? (data?.nodes ? unflattenTree<TreeNode>(data.nodes) : []);
      setRows(layoutTree(tree, data?.leafId));
      setLines(countLines(tree));
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [hostId, session.sessionId]);

  // 세션 파일이 바뀌면(fork·clone) 다시 읽는다.
  useEffect(() => {
    void load();
  }, [load, session.sessionFile, version]);

  // 다른 세션으로 옮기면 고른 줄을 지운다
  useEffect(() => setSelected(undefined), [session.sessionId, version]);

  // 실행이 끝날 때마다 새 항목이 생기므로 다시 읽는다.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.piDesktop.onSessionEvent((id, n) => {
      if (id !== hostId || n.sessionId !== session.sessionId) return;
      if ((n.event as { type?: string } | null)?.type !== "agent_settled") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void load(), 300);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [hostId, session.sessionId, load]);

  // 대화 화면의 질문에서 열었으면 그 줄을 고르고 보이는 곳으로 옮긴다 (트리를 아직 읽지 못했으면 읽은 뒤에)
  const handledFocus = useRef(0);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!focus || handledFocus.current === focus.seq || rows.length === 0) return;
    const row = rows.find((r) => r.kind === "user" && r.active && r.at === focus.at) ?? rows.find((r) => r.kind === "user" && r.at === focus.at);
    if (!row) return;
    handledFocus.current = focus.seq;
    setQuery("");
    setSelected(row.id);
    requestAnimationFrame(() => list.current?.querySelector(".tree-row.selected")?.scrollIntoView({ block: "center" }));
  }, [focus, rows]);

  const items: TreeItem[] = useMemo(() => groupRows(filterRows(rows, { view, query, currentOnly })), [rows, view, query, currentOnly]);
  const questions = useMemo(() => rows.filter((r) => r.kind === "user").length, [rows]);
  const picked = selected ? rows.find((r) => r.id === selected) : undefined;
  const filtered = query.trim() !== "" || currentOnly;

  const chooseView = (next: TreeView) => {
    setView(next);
    remember(VIEW_KEY, next);
  };

  const closeHelp = () => {
    setHelp(false);
    remember(HELP_KEY, "1");
  };

  // 질문 하나와 그 뒤의 답·툴 줄을 한 세트로 보이게: 질문 줄은 세트의 머리(구분선·배경), 나머지는 그 안쪽
  const turnClass = useMemo(() => {
    const map = new Map<string, string>();
    let seenQuestion = false;
    for (const item of items) {
      if (item.kind === "user") {
        map.set(item.id, seenQuestion ? " turn-head turn-next" : " turn-head");
        seenQuestion = true;
      } else if (seenQuestion) map.set(item.id, " in-turn");
    }
    return map;
  }, [items]);

  const renderRow = (row: TreeRow, member = false) => (
    <li
      key={row.id}
      className={`tree-row kind-${row.kind}${member ? " in-turn" : (turnClass.get(row.id) ?? "")}${row.active ? " active" : ""}${row.isLeaf ? " leaf" : ""}${row.branchStart ? " branch" : ""}${member ? " member" : ""}${row.id === selected ? " selected" : ""}`}
      style={{ paddingLeft: `${8 + row.depth * 14 + (member ? 16 : 0)}px` }}
      aria-selected={row.id === selected}
      onClick={() => setSelected((s) => (s === row.id ? undefined : row.id))}
    >
      {row.branchStart && (
        <span className="tree-branch-mark" title="여기서 대화가 갈라졌습니다">
          ↳
        </span>
      )}
      <span className={`tree-kind kind-${row.kind}`} title={KIND_MARK[row.kind].title}>
        {KIND_MARK[row.kind].mark}
      </span>
      <span className="tree-text" title={row.text}>
        {row.label && <span className="tree-label">{row.label}</span>}
        {row.text}
      </span>
      {row.isLeaf && <span className="tree-here">지금 여기</span>}
    </li>
  );

  return (
    <aside className="tree-panel">
      <div className="tree-head">
        <h3 className="sidebar-title" title="세션 트리">
          대화 분기
        </h3>
        <div className="tree-actions">
          <button type="button" className={help ? "on" : ""} onClick={() => (help ? closeHelp() : setHelp(true))} title="이 패널은 무엇인가요?">
            ?
          </button>
          <button type="button" onClick={() => void load()} title="다시 읽기">
            새로고침
          </button>
          <button type="button" disabled={disabled} onClick={onClone} title="지금 위치까지의 대화를 새 세션으로 복제합니다. 이 세션은 그대로입니다">
            복제
          </button>
          <button type="button" onClick={onClose} aria-label="대화 분기 닫기">
            닫기
          </button>
        </div>
        <div className="tree-filter">
          <input
            type="search"
            value={query}
            placeholder="찾기 (질문·답의 글자)"
            aria-label="트리에서 찾기"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          <div className="segmented tree-view" role="radiogroup" aria-label="보기">
            {VIEWS.map((v) => (
              <button key={v.id} type="button" role="radio" aria-checked={view === v.id} className={view === v.id ? "on" : ""} title={v.title} onClick={() => chooseView(v.id)}>
                {v.label}
              </button>
            ))}
          </div>
          <label className="tree-current-only" title="처음부터 지금 위치까지 이어지는 줄기만 봅니다">
            <input type="checkbox" checked={currentOnly} onChange={(e) => setCurrentOnly(e.target.checked)} />
            지금 줄기만
          </label>
        </div>
        <p className="tree-summary">
          질문 {questions}개 · {lines > 1 ? `대화 줄기 ${lines}개 (갈라진 곳은 ↳)` : "갈라진 곳 없음"}
          {filtered && ` · ${items.length}줄 보임`}
          {lines > 1 && (
            <button
              type="button"
              className="link"
              disabled={disabled}
              onClick={() => onPrune({ kind: "others" })}
              title="지금 이어지는 대화만 남기고 다른 분기를 모두 지워 한 줄 대화로 만듭니다"
            >
              다른 분기 모두 지우기
            </button>
          )}
        </p>
      </div>
      {help && (
        <div className="tree-help">
          <p>
            <strong>대화 분기</strong>는 이 세션의 대화가 어디서 갈라졌는지 보여줍니다. 질문으로 화면을 옮기기만 하려면 대화 칸 오른쪽 아래의{" "}
            <b>☰ 질문 바로가기</b>를 쓰세요.
          </p>
          <ul>
            <li>
              <b>되돌아가 다시 묻기</b>: 지난 질문을 고르고 되돌아가면, 그 질문이 입력창에 채워집니다. 고쳐 보내면 그 자리에서 대화가 새 분기로
              이어지고, 원래 대화는 지워지지 않고 다른 분기(↳)로 남아 언제든 다시 돌아올 수 있습니다.
            </li>
            <li>
              <b>새 세션으로 갈라내기</b>: 이 세션은 그대로 두고, 고른 질문 직전까지를 담은 새 세션을 만듭니다.
            </li>
            <li>
              <b>지우기</b>: 질문을 고르면 그 질문과 답만, 또는 그 뒤까지 지울 수 있습니다. 갈라진 곳이 있으면 위의 “다른 분기 모두 지우기”로 한 줄
              대화로 정리합니다. 지우기 전 대화는 휴지통에 남습니다.
            </li>
            <li>진하게 보이는 줄이 지금 이어지는 대화, “지금 여기”가 다음 메시지가 붙을 곳입니다.</li>
          </ul>
          <button type="button" className="link" onClick={closeHelp}>
            알겠습니다
          </button>
        </div>
      )}
      {error && <p className="sidebar-error">{error}</p>}
      {!error && items.length === 0 && <p className="tree-empty">{filtered ? "맞는 줄이 없습니다." : "아직 대화가 없습니다."}</p>}
      <ol className="tree" ref={list}>
        {items.flatMap((item) => {
          if (!isGroup(item)) return [renderRow(item)];
          const expanded = open.has(item.id);
          const toggle = () =>
            setOpen((prev) => {
              const next = new Set(prev);
              if (next.has(item.id)) next.delete(item.id);
              else next.add(item.id);
              return next;
            });
          return [
            <li
              key={item.id}
              className={`tree-row kind-${item.kind} group${turnClass.get(item.id) ?? ""}${item.active ? " active" : ""}${item.branchStart ? " branch" : ""}`}
              style={{ paddingLeft: `${8 + item.depth * 14}px` }}
            >
              <button type="button" className="tree-group-toggle" aria-expanded={expanded} onClick={toggle} title={expanded ? "접기" : "펼치기"}>
                {expanded ? "▾" : "▸"}
              </button>
              <span className={`tree-kind kind-${item.kind}`} title={KIND_MARK[item.kind].title}>
                {KIND_MARK[item.kind].mark}
              </span>
              <span className="tree-text" title={item.text} onClick={toggle}>
                {item.text}
              </span>
            </li>,
            ...(expanded ? item.members.map((m) => renderRow(m, true)) : []),
          ];
        })}
      </ol>
      {picked ? (
        <TreeActions row={picked} disabled={disabled} onNavigate={onNavigate} onFork={onFork} onPrune={onPrune} onClose={() => setSelected(undefined)} />
      ) : (
        rows.length > 0 && <p className="tree-pick-hint">줄을 누르면 그 위치로 할 수 있는 일이 여기에 나옵니다.</p>
      )}
    </aside>
  );
}

/** 고른 줄로 할 수 있는 일과, 누르면 무엇이 일어나는지 */
function TreeActions({
  row,
  disabled,
  onNavigate,
  onFork,
  onPrune,
  onClose,
}: {
  row: TreeRow;
  disabled: boolean;
  onNavigate: (row: TreeRow) => void;
  onFork: (entryId: string) => void;
  onPrune: (remove: SessionPruneRemove, row?: TreeRow) => void;
  onClose: () => void;
}) {
  const removal = row.kind === "user" && (
    <>
      <button type="button" className="danger" disabled={disabled} onClick={() => onPrune({ kind: "turn", entryId: row.id }, row)}>
        이 질문과 답만 지우기
      </button>
      <p className="tree-picked-note">이 질문과 그 답만 빼고, 뒤의 대화는 그대로 이어 붙입니다.</p>
      <button type="button" className="danger" disabled={disabled} onClick={() => onPrune({ kind: "from", entryId: row.id }, row)}>
        {row.active ? "이 질문부터 뒤를 모두 지우기" : "이 분기를 이 질문부터 지우기"}
      </button>
      <p className="tree-picked-note">
        {row.active ? "분기를 남기지 않고 이 질문 직전으로 돌아갑니다. 질문은 입력창에 채워져 고쳐 물을 수 있습니다." : "지금 이어지는 대화는 그대로입니다."}
      </p>
    </>
  );
  return (
    <div className="tree-picked" role="region" aria-label="고른 줄">
      <div className="tree-picked-head">
        <span className={`tree-kind kind-${row.kind}`}>{KIND_MARK[row.kind].mark}</span>
        <span className="tree-picked-text" title={row.text}>
          {row.text}
        </span>
        <button type="button" className="link" onClick={onClose} aria-label="고르기 취소">
          ×
        </button>
      </div>
      {row.isLeaf ? (
        <>
          <p className="tree-picked-note">지금 여기입니다. 새 메시지는 이 줄 뒤에 이어집니다.</p>
          {removal}
        </>
      ) : row.kind === "user" ? (
        <>
          <button type="button" className="primary" disabled={disabled} onClick={() => onNavigate(row)}>
            이 질문으로 되돌아가 다시 묻기
          </button>
          <p className="tree-picked-note">
            이 세션 안에서 이 질문 직전으로 돌아가고, 질문이 입력창에 채워집니다. 고쳐서 보내면 새 분기가 생기고, 지금까지의 대화는 다른 분기로 남습니다.
          </p>
          <button type="button" disabled={disabled} onClick={() => onFork(row.id)}>
            이 질문 직전에서 새 세션으로 갈라내기
          </button>
          <p className="tree-picked-note">이 세션은 그대로 두고, 이 질문 직전까지의 대화를 담은 새 세션을 엽니다.</p>
          {removal}
        </>
      ) : row.kind === "assistant" ? (
        <>
          <button type="button" className="primary" disabled={disabled} onClick={() => onNavigate(row)}>
            이 답 뒤로 되돌아가 이어 쓰기
          </button>
          <p className="tree-picked-note">이 답까지만 이어진 상태로 돌아가 다음 질문을 씁니다. 그 뒤의 대화는 다른 분기로 남습니다. 지우려면 이 답의 질문을 고르세요.</p>
        </>
      ) : (
        <p className="tree-picked-note">툴 호출·설정 줄로는 되돌아갈 수 없습니다. 위나 아래의 질문·답을 고르세요.</p>
      )}
      {disabled && <p className="tree-picked-note">Pi가 일하는 중이거나 연결이 끊겨 지금은 옮기거나 지울 수 없습니다.</p>}
    </div>
  );
}
