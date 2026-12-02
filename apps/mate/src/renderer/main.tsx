import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
// Pi Desktop 창 안(iframe)에서 문제 알리기: 오른쪽 클릭·오류·지점 읽기를 맨 위 창에 넘긴다 (단독 창이면 아무것도 하지 않는다)
import { installReportBridge } from "../../../desktop/src/renderer/report-bridge";
// 화면 테마: Pi Desktop 창이 고른 테마를 이 화면에도 입힌다 (단독 창이면 같은 저장소에서 읽는다)
import { installThemeBridge } from "../../../desktop/src/renderer/theme";
import "./styles.css";
// 좁은 창(720px 이하)은 휴대폰 웹과 같은 모양
import "./narrow.css";

installReportBridge("mate");
installThemeBridge();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
