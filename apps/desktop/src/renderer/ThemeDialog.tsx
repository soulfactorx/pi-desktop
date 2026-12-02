import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_THEME,
  loadTheme,
  normalizeTheme,
  PRESETS,
  resolveTokens,
  saveTheme,
  schemeOf,
  TOKEN_GROUPS,
  type Density,
  type Scheme,
  type ThemeMode,
  type ThemeSettings,
  type TokenName,
} from "./theme";

/**
 * 화면 테마 창 (보기 → 화면 테마…). 바꾸는 대로 바로 입히고 이 기기에 기억한다.
 * 모드(시스템·다크·라이트) → 프리셋 → 글자 크기·간격 → 색 하나하나 순서로 고른다. 테마를 글(JSON)로 복사해 다른 사람과 나눌 수 있다.
 */

const MODES: Array<{ id: ThemeMode; label: string }> = [
  { id: "system", label: "시스템 따라" },
  { id: "dark", label: "다크" },
  { id: "light", label: "라이트" },
];

const DENSITIES: Array<{ id: Density; label: string }> = [
  { id: "compact", label: "좁게" },
  { id: "normal", label: "보통" },
  { id: "comfortable", label: "넓게" },
];

const prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** color 입력은 #rrggbb만 받으므로 그 모양으로 바꾼다 (transparent 등은 배경색으로 보인다) */
function toHex(value: string, fallback: string): string {
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join("")}`;
  if (/^#[0-9a-f]{8}$/i.test(v)) return v.slice(0, 7);
  return toHex(fallback, "#000000");
}

function PresetCard({ id, name, description, scheme, selected, onPick }: { id: string; name: string; description: string; scheme: Scheme; selected: boolean; onPick: () => void }) {
  const t = PRESETS.find((p) => p.id === id)![scheme];
  return (
    <button type="button" className={`theme-preset${selected ? " on" : ""}`} onClick={onPick} aria-pressed={selected} title={description}>
      <span className="theme-preview" style={{ background: t.bg, borderColor: t.border }}>
        <span className="theme-preview-user" style={{ background: t.user, color: t["user-text"] }}>
          질문
        </span>
        <span className="theme-preview-text" style={{ color: t.text, background: t["assistant-bg"] }}>
          답변 글
        </span>
        <span className="theme-preview-tool" style={{ background: t["tool-bg"], borderColor: t["tool-border"], borderLeftColor: t["shell-accent"] }}>
          <span style={{ background: t["tool-head-bg"], color: t.text }}>$ npm test</span>
          <span style={{ background: t["shell-bg"], color: t["shell-text"] }}>✓ 12 passed</span>
        </span>
      </span>
      <strong>{name}</strong>
      <span className="theme-preset-desc">{description}</span>
    </button>
  );
}

export function ThemeDialog({ onClose }: { onClose: () => void }) {
  const [theme, setTheme] = useState<ThemeSettings>(loadTheme);
  const [shareText, setShareText] = useState<string>();
  const [note, setNote] = useState<string>();
  const scheme = schemeOf(theme, prefersDark());
  const tokens = useMemo(() => resolveTokens(theme, scheme), [theme, scheme]);
  const base = useMemo(() => resolveTokens({ ...theme, custom: { dark: {}, light: {} } }, scheme), [theme, scheme]);

  // 바꾸는 대로 입히고 기억한다
  const update = (next: ThemeSettings) => {
    setTheme(next);
    saveTheme(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const setColor = (name: TokenName, value: string | undefined) => {
    const custom = { ...theme.custom[scheme] };
    if (value === undefined) delete custom[name];
    else custom[name] = value;
    update({ ...theme, custom: { ...theme.custom, [scheme]: custom } });
  };
  const customCount = Object.keys(theme.custom[scheme]).length;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal theme-dialog" role="dialog" aria-label="화면 테마">
        <div className="modal-head">
          <span className="modal-badge">이 기기에 기억 · Pi·Agent·Mate에 함께 적용</span>
          <button type="button" className="link" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
        <h3 className="modal-title">화면 테마</h3>

        <div className="theme-row">
          <span className="theme-label">모드</span>
          <div className="report-toggle" role="radiogroup" aria-label="모드">
            {MODES.map((m) => (
              <button key={m.id} type="button" className={theme.mode === m.id ? "on" : ""} onClick={() => update({ ...theme, mode: m.id })}>
                {m.label}
              </button>
            ))}
          </div>
          <span className="report-muted">지금 {scheme === "dark" ? "다크" : "라이트"}</span>
        </div>

        <div className="theme-presets">
          {PRESETS.map((p) => (
            <PresetCard key={p.id} id={p.id} name={p.name} description={p.description} scheme={scheme} selected={theme.preset === p.id} onPick={() => update({ ...theme, preset: p.id })} />
          ))}
        </div>

        <div className="theme-row">
          <label className="theme-label" htmlFor="theme-font">
            글자 크기
          </label>
          <input id="theme-font" type="range" min={11} max={20} value={theme.fontSize} onChange={(e) => update({ ...theme, fontSize: Number(e.target.value) })} />
          <span className="theme-value">{theme.fontSize}px</span>
        </div>
        <div className="theme-row">
          <label className="theme-label" htmlFor="theme-code">
            코드·터미널 글자
          </label>
          <input id="theme-code" type="range" min={10} max={18} value={theme.codeFontSize} onChange={(e) => update({ ...theme, codeFontSize: Number(e.target.value) })} />
          <span className="theme-value">{theme.codeFontSize}px</span>
        </div>
        <div className="theme-row">
          <span className="theme-label">대화 간격</span>
          <div className="report-toggle" role="radiogroup" aria-label="대화 간격">
            {DENSITIES.map((d) => (
              <button key={d.id} type="button" className={theme.density === d.id ? "on" : ""} onClick={() => update({ ...theme, density: d.id })}>
                {d.label}
              </button>
            ))}
          </div>
        </div>

        <details className="theme-colors">
          <summary>
            색 직접 바꾸기 ({scheme === "dark" ? "다크" : "라이트"}){customCount ? ` · 바꾼 색 ${customCount}개` : ""}
          </summary>
          <p className="report-muted">고른 프리셋 위에 덮어씁니다. 다크와 라이트는 따로 기억합니다.</p>
          {TOKEN_GROUPS.map((group) => (
            <fieldset key={group.label} className="theme-group">
              <legend>{group.label}</legend>
              {group.tokens.map((t) => {
                const changed = theme.custom[scheme][t.name] !== undefined;
                return (
                  <label key={t.name} className={`theme-color${changed ? " changed" : ""}`}>
                    <input type="color" value={toHex(tokens[t.name], tokens.panel)} onChange={(e) => setColor(t.name, e.target.value)} />
                    <span>{t.label}</span>
                    {changed && (
                      <button type="button" className="link" title={`프리셋 색(${base[t.name]})으로`} onClick={(e) => (e.preventDefault(), setColor(t.name, undefined))}>
                        되돌리기
                      </button>
                    )}
                  </label>
                );
              })}
            </fieldset>
          ))}
          {customCount > 0 && (
            <button type="button" onClick={() => update({ ...theme, custom: { ...theme.custom, [scheme]: {} } })}>
              바꾼 색 모두 되돌리기
            </button>
          )}
        </details>

        {shareText !== undefined && (
          <textarea
            className="modal-input theme-share"
            rows={5}
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
            placeholder="다른 사람이 복사해 준 테마 글을 여기에 붙여 넣으세요"
            aria-label="테마 글"
          />
        )}
        {note && <p className="report-note">{note}</p>}
        <div className="modal-actions">
          <button
            type="button"
            onClick={() => {
              const text = JSON.stringify(theme);
              setShareText(text);
              void navigator.clipboard?.writeText(text).then(
                () => setNote("테마를 글로 복사했습니다. 다른 사람은 이 창의 '테마 붙여넣기'로 씁니다."),
                () => setNote("아래 글을 복사해 나누세요."),
              );
            }}
          >
            테마 복사
          </button>
          <button
            type="button"
            onClick={() => {
              if (shareText === undefined) {
                setShareText("");
                setNote("받은 테마 글을 아래에 붙여 넣고 다시 '테마 붙여넣기'를 누르세요.");
                return;
              }
              try {
                update(normalizeTheme(JSON.parse(shareText)));
                setNote("테마를 적용했습니다.");
              } catch {
                setNote("테마 글을 읽지 못했습니다. 복사한 글 전체를 붙여 넣었는지 보세요.");
              }
            }}
          >
            테마 붙여넣기
          </button>
          <button type="button" onClick={() => update(DEFAULT_THEME)}>
            처음으로
          </button>
          <button type="button" className="primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
