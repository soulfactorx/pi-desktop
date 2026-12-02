import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// Pi Desktop 창 안(iframe)에서 문제 알리기: 오른쪽 클릭·오류·지점 읽기를 맨 위 창에 넘긴다 (단독 창이면 아무것도 하지 않는다)
import { installReportBridge } from "../../../desktop/src/renderer/report-bridge";
// 화면 테마: Pi Desktop 창이 고른 테마를 이 화면에도 입힌다 (단독 창이면 같은 저장소에서 읽는다)
import { installThemeBridge } from "../../../desktop/src/renderer/theme";
// 채팅·도구 카드·확장 UI는 Pi Desktop의 컴포넌트를 그대로 쓴다. 스타일은 Agent 화면에 맞춘 것을 따로 둔다
// (Agent 화면은 Pi Desktop 창 안에서도 iframe이라 CSS가 섞이지 않는다. DESIGN-ONE-APP.md §5)
import "./chat.css";
import "./agent.css";
import "./layout.css";
// 좁은 창(720px 이하)은 휴대폰 웹과 같은 모양: 옆 메뉴를 ☰ 서랍으로 (웹은 웹 껍데기가 같은 서랍을 단다)
import "./narrow.css";
import { installDrawer } from "@pi-desktop/web-shell/drawer";

if (document.documentElement.dataset.client !== "web") {
  installDrawer("Pi Desktop Agent", { panel: ".nav", keepOpen: ".folder-menu > button, .nav-close, .nav-act" });
}

installReportBridge("agent");
installThemeBridge();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
