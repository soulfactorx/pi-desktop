import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, normalizeTheme, PRESETS, resolveTokens, schemeOf, themeVariables, TOKEN_NAMES } from "../../src/renderer/theme";

describe("화면 테마", () => {
  it("모든 프리셋이 다크·라이트마다 모든 색을 정한다", () => {
    for (const p of PRESETS) for (const scheme of ["dark", "light"] as const) for (const name of TOKEN_NAMES) expect(p[scheme][name], `${p.id}.${scheme}.${name}`).toBeTruthy();
  });

  it("기본 프리셋은 지금까지의 색(styles.css :root)과 같다", () => {
    const dark = resolveTokens(DEFAULT_THEME, "dark");
    expect(dark).toMatchObject({ bg: "#16171d", panel: "#1e2028", text: "#e6e7ec", accent: "#6c8cff", user: "#2b3350" });
    expect(resolveTokens(DEFAULT_THEME, "light")).toMatchObject({ bg: "#f6f7f9", accent: "#3d5ef0" });
  });

  it("직접 바꾼 색은 그 모드에만 프리셋 위에 덮어쓴다", () => {
    const theme = normalizeTheme({ preset: "distinct", custom: { dark: { "shell-bg": "#000000" } } });
    expect(resolveTokens(theme, "dark")["shell-bg"]).toBe("#000000");
    expect(resolveTokens(theme, "light")["shell-bg"]).toBe(PRESETS.find((p) => p.id === "distinct")!.light["shell-bg"]);
  });

  it("저장된 값·붙여 넣은 글에서 모르는 값과 색이 아닌 값은 버린다", () => {
    const theme = normalizeTheme({ mode: "neon", preset: "nope", fontSize: 99, custom: { dark: { bg: "url(javascript:alert(1))", text: "#fff", evil: "#000" } }, density: "x" });
    expect(theme).toEqual({ ...DEFAULT_THEME, fontSize: 20, custom: { dark: { text: "#fff" }, light: {} } });
    expect(normalizeTheme(null)).toEqual(DEFAULT_THEME);
  });

  it("시스템 모드는 OS를 따르고, CSS 변수로 글자 크기·간격·답변 여백을 정한다", () => {
    expect(schemeOf(DEFAULT_THEME, true)).toBe("dark");
    expect(schemeOf({ ...DEFAULT_THEME, mode: "light" }, true)).toBe("light");
    const vars = themeVariables({ ...DEFAULT_THEME, fontSize: 16, density: "compact" }, "dark");
    expect(vars).toMatchObject({ "--font-size": "16px", "--code-font-size": "12px", "--chat-gap": "6px", "--assistant-pad": "0", "--bg": "#16171d" });
    expect(themeVariables({ ...DEFAULT_THEME, preset: "distinct" }, "dark")["--assistant-pad"]).toBe("8px 12px");
  });
});
