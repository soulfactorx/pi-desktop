import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { CHAT_FIND_EVENT, clearMatches, findRanges, paintMatches, type FindOptions } from "./chat-find";

const OPTIONS_KEY = "pi-desktop.find-options";

function readOptions(): FindOptions {
  try {
    const v = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") as Partial<FindOptions>;
    return { caseSensitive: v.caseSensitive === true, wholeWord: v.wholeWord === true };
  } catch {
    return { caseSensitive: false, wholeWord: false };
  }
}

/** 이 대화창이 지금 보이는지 (숨은 탭·작업 공간의 대화창은 찾기를 받지 않는다) */
const visible = (el: HTMLElement | null) => !!el && el.offsetParent !== null && el.getClientRects().length > 0;

/**
 * 대화에서 찾기 막대 (이슈 #245). Ctrl+F·메뉴·오른쪽 클릭으로 연다.
 * Enter 다음, Shift+Enter 이전, Esc 닫기. Aa 대소문자 구분, ab| 단어 전체 일치 (이 기기에 기억).
 */
export function ChatFind({ scroller, version }: { scroller: RefObject<HTMLDivElement | null>; version: unknown }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<FindOptions>(readOptions);
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const ranges = useRef<Range[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const show = useCallback((initial?: string) => {
    const sel = initial ?? window.getSelection()?.toString().trim();
    if (sel && !sel.includes("\n") && sel.length <= 200) setQuery(sel);
    setOpen(true);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }, []);

  // Ctrl+F (이 대화창이 보일 때), 메뉴·오른쪽 클릭의 찾기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f") return;
      if (!visible(scroller.current)) return;
      // 터미널은 자기 단축키를 쓴다
      if ((e.target as Element | null)?.closest?.(".xterm")) return;
      e.preventDefault();
      show();
    };
    const onOpen = (e: Event) => {
      if (!visible(scroller.current)) return;
      show((e as CustomEvent<{ query?: string }>).detail?.query);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(CHAT_FIND_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(CHAT_FIND_EVENT, onOpen);
    };
  }, [scroller, show]);

  const goTo = useCallback((i: number, scroll: boolean) => {
    const list = ranges.current;
    if (!list.length) {
      setIndex(0);
      paintMatches([], 0);
      return;
    }
    const next = ((i % list.length) + list.length) % list.length;
    setIndex(next);
    const range = list[next]!;
    // 접힌 <details>(생각 등) 안이면 펼친다
    const details = range.startContainer.parentElement?.closest("details");
    if (details && !details.open) details.open = true;
    paintMatches(list, next);
    if (scroll) {
      const box = range.getBoundingClientRect();
      const host = scroller.current;
      if (host && box.height) {
        const view = host.getBoundingClientRect();
        host.scrollTop += box.top - view.top - view.height / 2;
      } else range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    }
  }, [scroller]);

  // 찾기: 글·옵션이 바뀌거나 대화가 바뀌면 다시 찾는다 (지금 위치는 유지)
  useEffect(() => {
    if (!open || !scroller.current) return;
    const timer = setTimeout(() => {
      ranges.current = query ? findRanges(scroller.current!, query, options) : [];
      setCount(ranges.current.length);
      goTo(Math.min(index, Math.max(0, ranges.current.length - 1)), false);
    }, 120);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, options, version]);

  // 글이나 옵션을 바꾸면 처음 찾은 곳으로 간다
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => goTo(0, true), 140);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, options]);

  useEffect(() => {
    if (!open) clearMatches();
    return () => clearMatches();
  }, [open]);

  const setOption = (key: keyof FindOptions) => {
    const next = { ...options, [key]: !options[key] };
    setOptions(next);
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
    } catch {
      // 기억하지 못해도 이번에는 쓴다
    }
  };

  if (!open) return null;
  return (
    <div
      className="chat-find"
      role="search"
      aria-label="대화에서 찾기"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
        }
      }}
    >
      <input
        ref={input}
        type="text"
        value={query}
        placeholder="대화에서 찾기"
        aria-label="찾을 글"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            goTo(index + (e.shiftKey ? -1 : 1), true);
          }
        }}
      />
      <span className={`chat-find-count${query && count === 0 ? " none" : ""}`}>{query ? (count ? `${index + 1}/${count}` : "없음") : ""}</span>
      <button type="button" className={options.caseSensitive ? "on" : ""} aria-pressed={options.caseSensitive} title="대소문자 구분" onClick={() => setOption("caseSensitive")}>
        Aa
      </button>
      <button type="button" className={options.wholeWord ? "on" : ""} aria-pressed={options.wholeWord} title="단어 전체 일치" onClick={() => setOption("wholeWord")}>
        <u>ab</u>
      </button>
      <button type="button" disabled={!count} title="이전 (Shift+Enter)" aria-label="이전" onClick={() => goTo(index - 1, true)}>
        ↑
      </button>
      <button type="button" disabled={!count} title="다음 (Enter)" aria-label="다음" onClick={() => goTo(index + 1, true)}>
        ↓
      </button>
      <button type="button" title="닫기 (Esc)" aria-label="닫기" onClick={() => setOpen(false)}>
        ✕
      </button>
    </div>
  );
}
