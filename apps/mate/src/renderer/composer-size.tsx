import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

/*
 * 입력창 높이 (Pi Desktop·Agent·Mate가 같은 파일을 복사해 쓴다).
 * - 글이 늘면 저절로 높아진다 (화면 높이의 45%까지, 그 뒤로는 입력창 안에서 스크롤)
 * - 입력창 위 손잡이를 끌면 높이를 직접 정한다 (마우스·터치). 정한 높이는 기억하고, 글이 더 많으면 그보다 더 늘어난다
 * - 손잡이를 두 번 누르면 직접 정한 높이를 지우고 자동으로 돌아간다
 * - 어느 경우든 입력창을 담은 세로 칸에 남은 자리보다 커지지 않는다. 위쪽 줄(세션 정보 등)이 늘어나도
 *   입력창이 칸 밖으로 밀려나 창 전체가 아래로 내려가지 않게 한다 (트리를 열면 정보 줄이 두 줄이 되는 경우 등)
 */

const AUTO_MAX = 0.45;
const MANUAL_MAX = 0.75;
const MIN_HEIGHT = 40;
/** 입력창이 커져도 대화 칸에 남겨 둘 높이 */
const CHAT_MIN = 120;

interface Room {
  /** 입력창 글 칸이 쓸 수 있는 가장 큰 높이 */
  max: number;
  /** 크기가 바뀌면 다시 맞춰야 하는 이웃 칸들 */
  watch: HTMLElement[];
}

/**
 * 입력창이 쓸 수 있는 자리를 잰다. 입력창을 담은 세로 flex 칸(대화 칸처럼 늘어나는 형제가 있는 곳)을 찾아,
 * 칸 높이에서 다른 줄의 높이·입력창 둘레·대화 칸 최소 높이를 뺀다. 그런 칸이 없으면 undefined.
 */
function measureRoom(el: HTMLTextAreaElement): Room | undefined {
  let child: HTMLElement = el;
  let parent = el.parentElement;
  while (parent) {
    const style = getComputedStyle(parent);
    if (style.display.endsWith("flex") && style.flexDirection === "column") {
      const siblings = [...parent.children].filter((c): c is HTMLElement => {
        if (c === child || !(c instanceof HTMLElement)) return false;
        const position = getComputedStyle(c).position;
        return position !== "absolute" && position !== "fixed";
      });
      const grower = siblings.find((c) => Number(getComputedStyle(c).flexGrow) > 0);
      if (grower) {
        const others = siblings.filter((c) => c !== grower).reduce((sum, c) => sum + c.offsetHeight, 0);
        const chrome = child.offsetHeight - el.offsetHeight;
        return { max: parent.clientHeight - others - chrome - CHAT_MIN, watch: [parent, ...siblings] };
      }
    }
    child = parent;
    parent = parent.parentElement;
  }
  return undefined;
}

function loadHeight(key: string): number | undefined {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value >= MIN_HEIGHT ? value : undefined;
  } catch {
    return undefined;
  }
}

function saveHeight(key: string, value: number | undefined): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(Math.round(value)));
  } catch {
    // 저장할 수 없으면 이번만 쓴다
  }
}

/**
 * @param value 입력창의 글 (바뀔 때마다 높이를 다시 맞춘다)
 * @param storageKey 직접 정한 높이를 기억할 이름 (앱마다)
 */
export function useComposerSize(textarea: RefObject<HTMLTextAreaElement | null>, value: string, storageKey: string) {
  const manual = useRef<number | undefined>(loadHeight(storageKey));
  const observer = useRef<ResizeObserver | undefined>(undefined);

  const fit = useCallback(() => {
    const el = textarea.current;
    if (!el) return;
    const viewport = window.visualViewport?.height ?? window.innerHeight;
    const autoMax = Math.max(MIN_HEIGHT * 2, Math.round(viewport * AUTO_MAX));
    const room = measureRoom(el);
    // 이웃 칸(세션 정보 줄 등)의 높이가 바뀌어도 다시 맞춘다. 이미 보는 것은 다시 넣어도 그대로다
    for (const target of room?.watch ?? []) observer.current?.observe(target);
    const limit = room ? Math.max(MIN_HEIGHT, Math.floor(room.max)) : Number.POSITIVE_INFINITY;
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = "auto";
    const natural = el.scrollHeight + border;
    const base = manual.current ?? 0;
    el.style.height = `${Math.min(limit, Math.max(base, Math.min(natural, autoMax)))}px`;
  }, [textarea]);

  useLayoutEffect(fit, [value, fit]);

  useEffect(() => {
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    // 처음 그린 뒤 화면 CSS·글꼴이 늦게 적용되면 줄 높이가 달라지므로 크기가 바뀔 때마다 다시 맞춘다.
    // 같은 글이면 맞춘 높이도 같아 다시 알림이 오지 않는다 (되풀이되지 않음)
    let frame = 0;
    const watcher =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(fit);
          });
    observer.current = watcher;
    if (textarea.current) watcher?.observe(textarea.current);
    fit();
    return () => {
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
      watcher?.disconnect();
      observer.current = undefined;
      cancelAnimationFrame(frame);
    };
  }, [fit, textarea]);

  /** 손잡이를 위로 끌면 높아지고 아래로 끌면 낮아진다 */
  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const el = textarea.current;
      if (!el || e.button !== 0) return;
      e.preventDefault();
      const startY = e.clientY;
      const startHeight = el.offsetHeight;
      const room = measureRoom(el);
      const max = Math.min(
        Math.round((window.visualViewport?.height ?? window.innerHeight) * MANUAL_MAX),
        room ? Math.max(MIN_HEIGHT, Math.floor(room.max)) : Number.POSITIVE_INFINITY,
      );
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const next = Math.min(max, Math.max(MIN_HEIGHT, startHeight + (startY - ev.clientY)));
        manual.current = next;
        el.style.height = `${next}px`;
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        saveHeight(storageKey, manual.current);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    },
    [textarea, storageKey],
  );

  const onDoubleClick = useCallback(() => {
    manual.current = undefined;
    saveHeight(storageKey, undefined);
    fit();
  }, [storageKey, fit]);

  return { fit, gripProps: { onPointerDown, onDoubleClick } };
}

/** 입력창 위의 손잡이 (끌어서 높이 조절, 두 번 누르면 자동) */
export function ComposerGrip(props: { onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void; onDoubleClick: () => void }) {
  return (
    <div
      className="composer-grip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="입력창 높이 조절"
      title="끌어서 입력창 높이 조절 · 두 번 누르면 자동"
      {...props}
    />
  );
}
