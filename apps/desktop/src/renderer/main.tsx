import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Shell } from "./Shell";
import "./styles.css";
import { loadAppTunables } from "./app-tunables";
import { startTheme } from "./theme";

// 화면 테마는 그리기 전에 입힌다 (기본 색이 잠깐 보였다 바뀌지 않게, theme.ts)
startTheme();

// 바꾼 앱 수치를 먼저 받아 둔다 (DESIGN-APPS.md §7). 못 받아도 기본값으로 그린다
void loadAppTunables().finally(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Shell />
    </StrictMode>,
  ),
);
