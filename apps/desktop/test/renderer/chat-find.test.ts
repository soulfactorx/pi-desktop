import { describe, expect, it } from "vitest";
import { findMatches } from "../../src/renderer/chat-find";

const plain = { caseSensitive: false, wholeWord: false };

describe("대화에서 찾기 (findMatches)", () => {
  it("대소문자를 가리지 않고 모두 찾는다", () => {
    expect(findMatches("Pi pi PI api", "pi", plain)).toEqual([[0, 2], [3, 5], [6, 8], [10, 12]]);
  });

  it("대소문자 구분", () => {
    expect(findMatches("Pi pi PI", "pi", { ...plain, caseSensitive: true })).toEqual([[3, 5]]);
  });

  it("단어 전체 일치: 영어·한글 모두 앞뒤가 글자가 아닐 때만", () => {
    expect(findMatches("pi api pi-desktop pi_x", "pi", { ...plain, wholeWord: true })).toEqual([[0, 2], [7, 9]]);
    expect(findMatches("세션 세션트리 새 세션.", "세션", { ...plain, wholeWord: true })).toEqual([[0, 2], [10, 12]]);
  });

  it("정규식 글자는 글자 그대로 찾고, 빈 검색어는 아무것도 찾지 않는다", () => {
    expect(findMatches("a.b axb (x)", "a.b", plain)).toEqual([[0, 3]]);
    expect(findMatches("f(x) (x)", "(x)", plain)).toEqual([[1, 4], [5, 8]]);
    expect(findMatches("abc", "", plain)).toEqual([]);
  });
});
