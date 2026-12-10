import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { NextPromptParams, NextPromptResult, PiLocation } from "@pi-desktop/host-protocol";
import { systemCaArgs } from "./system-ca";
import { daemonTunables } from "./tunables";

/**
 * 다음 입력 예측 (설계 §4.1 "입력창 예측"). 답이 끝나면 화면이 최근 대화 요약을 보내고,
 * 여기서 Pi를 한 번 더 짧게 돌려 "사용자가 다음에 칠 말"을 한 줄로 받는다.
 *
 * - 세션의 Pi 프로세스(RPC)는 건드리지 않는다. 따로 `pi -p --no-session`으로 한 번 돌리고 끝낸다
 * - 도구·확장·스킬·MCP·AGENTS.md를 모두 끄고 시스템 프롬프트를 바꿔, 짧고 싸게 끝나게 한다
 * - 실패하거나 확신이 없으면 빈 글이다. 화면은 빈 글이면 아무것도 보이지 않는다
 */

/** 모델에게 주는 지시. 사용자의 말투와 언어로, 답이 아니라 "다음에 칠 말"만 */
export const NEXT_PROMPT_SYSTEM = [
  "You predict the next message a user will type to their coding agent.",
  "You are given the recent conversation between the user and the agent.",
  "Reply with only that next user message: one short line, in the user's language and tone, the way they would type it",
  "(for example a natural follow-up request, the next step of the work, or a short confirmation).",
  "Do not answer it, do not explain, do not add quotes or labels.",
  "If you cannot predict it with reasonable confidence, reply with exactly NONE.",
].join(" ");

/** 넘기는 대화 요약의 최대 길이. 명령줄 인자로 넘기므로 Windows 명령줄 한도(32K자)보다 넉넉히 작게 */
export const NEXT_PROMPT_MAX_TRANSCRIPT = 8000;
/** 돌려주는 예측의 최대 길이 */
export const NEXT_PROMPT_MAX_TEXT = 300;

/** `pi -p`에 넘길 인자 (CLI 경로 뒤) */
export function nextPromptArgs(params: NextPromptParams): string[] {
  const transcript = params.transcript.length > NEXT_PROMPT_MAX_TRANSCRIPT ? params.transcript.slice(-NEXT_PROMPT_MAX_TRANSCRIPT) : params.transcript;
  const model = params.model?.trim();
  return [
    "-p",
    "--no-session",
    "--no-tools",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
    "--thinking",
    "off",
    ...(model ? ["--model", model] : []),
    "--system-prompt",
    NEXT_PROMPT_SYSTEM,
    "--",
    `Recent conversation:\n\n${transcript}\n\nThe user's next message:`,
  ];
}

/**
 * 모델 출력에서 예측 한 줄을 꺼낸다. 따옴표·머리말("User:")·코드 울타리를 벗기고 첫 줄만 쓴다.
 * NONE이거나 비었으면 빈 글.
 */
export function cleanNextPrompt(output: string): string {
  const lines = output
    .replace(/```[a-z]*\n?/gi, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let text = lines[0] ?? "";
  text = text.replace(/^(?:(?:the )?user(?:'s next message)?|next message|사용자|다음 입력)\s*[:：]\s*/i, "").trim();
  text = text.replace(/^["'“”‘’「『]+|["'“”‘’」』]+$/g, "").trim();
  if (!text || /^none\.?$/i.test(text)) return "";
  return text.length > NEXT_PROMPT_MAX_TEXT ? `${text.slice(0, NEXT_PROMPT_MAX_TEXT - 1)}…` : text;
}

/** Pi를 한 번 돌려 다음 입력을 예측한다. 실패해도 던지지 않고 error를 담는다 */
export function predictNextPrompt(pi: PiLocation, params: NextPromptParams, env: NodeJS.ProcessEnv = process.env): Promise<NextPromptResult> {
  return new Promise((resolve) => {
    const child = spawn(pi.nodePath ?? process.execPath, [...systemCaArgs(pi.nodePath, env), pi.cliPath, ...nextPromptArgs(params)], {
      // 프로젝트 파일(.pi/·AGENTS.md)을 읽지 않게 홈에서 돌린다
      cwd: homedir(),
      env: { ...env, ...pi.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout = (stdout + chunk.toString("utf8")).slice(-16384)));
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-4096)));
    const timer = setTimeout(() => child.kill(), daemonTunables().num("daemon.nextPromptTimeoutSec") * 1000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ text: "", error: error.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ text: cleanNextPrompt(stdout) });
      const reason = signal ? "시간이 지나 멈췄습니다" : stderr.trim().split("\n").at(-1) || `pi -p 종료 코드 ${code}`;
      resolve({ text: "", error: reason });
    });
  });
}
