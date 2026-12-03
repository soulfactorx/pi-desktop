/**
 * 대화에서 찾기 (Ctrl+F, 이슈 #245). 브라우저 찾기보다 조금 똑똑하게: 대소문자 구분, 단어 전체 일치.
 * - 화면의 글을 바꾸지 않고 CSS Custom Highlight로 칠한다 (React가 그린 DOM을 건드리지 않는다)
 * - 코드 강조·굵게처럼 글이 여러 조각(text node)으로 나뉘어도 이어서 찾는다. 문단·줄이 바뀌는 곳은 이어 붙이지 않는다
 */

export interface FindOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

const escapeRegExp = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 글에서 찾은 곳 [시작, 끝) 목록. 단어 전체 일치는 앞뒤가 글자·숫자·_가 아닐 때 (한글도 글자로 본다) */
export function findMatches(text: string, query: string, options: FindOptions): Array<[number, number]> {
  if (!query) return [];
  const body = escapeRegExp(query);
  const pattern = options.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body;
  const re = new RegExp(pattern, `gu${options.caseSensitive ? "" : "i"}`);
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(re)) {
    if (m[0].length === 0) continue;
    out.push([m.index!, m.index! + m[0].length]);
    if (out.length >= 5000) break;
  }
  return out;
}

/** 이 요소 안에서 글이 이어지는 덩어리 (그 안의 조각들은 이어 붙여 찾는다) */
const BLOCK = "p,li,pre,td,th,h1,h2,h3,h4,h5,h6,summary,blockquote,.msg,.tool-head,.shell-command,.notice,.tool-output,.shell-output,.error-line,.code-body";
/** 찾지 않는 곳 (찾기 막대, 숨은 메뉴 등) */
const SKIP = ".chat-find,.quote-ask-bar,.chat-nav,.msg-actions,.tool-caret,.tool-button,.msg-resend,script,style,textarea,input";

interface Piece {
  node: Text;
  start: number;
}

/** root 안의 글을 덩어리별로 모은다: 덩어리마다 이어 붙인 글과 조각 위치 */
export function collectText(root: Element): Array<{ text: string; pieces: Piece[] }> {
  const groups = new Map<Element, { text: string; pieces: Piece[] }>();
  const order: Element[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (!parent || parent.closest(SKIP)) return NodeFilter.FILTER_REJECT;
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const block = node.parentElement!.closest(BLOCK) ?? root;
    let group = groups.get(block);
    if (!group) {
      group = { text: "", pieces: [] };
      groups.set(block, group);
      order.push(block);
    }
    group.pieces.push({ node, start: group.text.length });
    group.text += node.nodeValue;
  }
  return order.map((el) => groups.get(el)!);
}

function locate(pieces: Piece[], offset: number, end: boolean): { node: Text; offset: number } {
  // 끝 위치는 앞 조각의 끝으로 (다음 조각의 0보다 자연스럽다)
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i]!;
    if (end ? offset > p.start : offset >= p.start) return { node: p.node, offset: offset - p.start };
  }
  return { node: pieces[0]!.node, offset: 0 };
}

/** root 안에서 찾은 곳의 Range 목록 (화면 순서) */
export function findRanges(root: Element, query: string, options: FindOptions): Range[] {
  const ranges: Range[] = [];
  for (const group of collectText(root)) {
    for (const [s, e] of findMatches(group.text, query, options)) {
      const a = locate(group.pieces, s, false);
      const b = locate(group.pieces, e, true);
      const range = root.ownerDocument.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      ranges.push(range);
    }
  }
  return ranges;
}

type HighlightRegistry = Map<string, unknown>;
const registry = (): HighlightRegistry | undefined => (globalThis as unknown as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
const HighlightCtor = (): (new (...ranges: Range[]) => unknown) | undefined => (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

/** 찾은 곳을 칠한다 (모두 + 지금 것). 이 기능이 없는 브라우저면 false (그래도 이동은 된다) */
export function paintMatches(ranges: Range[], current: number): boolean {
  const reg = registry();
  const Ctor = HighlightCtor();
  if (!reg || !Ctor) return false;
  reg.set("pi-find", new Ctor(...ranges));
  const now = ranges[current];
  if (now) reg.set("pi-find-current", new Ctor(now));
  else reg.delete("pi-find-current");
  return true;
}

export function clearMatches(): void {
  const reg = registry();
  reg?.delete("pi-find");
  reg?.delete("pi-find-current");
}

/** 찾기를 여는 사건 (메뉴·오른쪽 클릭). detail.query가 있으면 그 글로 시작한다. 보이는 대화창만 받는다 */
export const CHAT_FIND_EVENT = "pi-chat-find";

export function openChatFind(query?: string): void {
  window.dispatchEvent(new CustomEvent<{ query?: string }>(CHAT_FIND_EVENT, { detail: query ? { query } : {} }));
}
