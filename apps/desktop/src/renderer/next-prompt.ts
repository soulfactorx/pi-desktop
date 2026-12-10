import { useEffect, useRef, useState } from "react";
import type { NextPromptParams, NextPromptResult } from "@pi-desktop/host-protocol/messages";
import type { ChatItem } from "./chat-state";

/**
 * 다음 입력 예측 (설계 §4.1 "입력창 예측"). 답이 끝나면 최근 대화를 짧게 요약해 데몬(pi.nextPrompt)에 보내고,
 * 돌아온 한 줄을 입력창이 비어 있을 때 흐린 글로 보인다. Tab(휴대폰은 단추)으로 채운다.
 *
 * 기본으로 켜져 있고, 입력창 아래 "끄기"나 명령 팔레트로 끈다. 기기마다(localStorage) 기억한다.
 */

const PREF_KEY = "pi-desktop.nextPrompt";

/** 요약에 넣을 최근 질문 수 */
const TURNS = 3;
/** 메시지 하나에서 쓰는 최대 글자 수 (긴 답은 앞뒤만) */
const MAX_MESSAGE = 800;
/** 요약 전체의 최대 글자 수 (데몬도 자르지만 보내는 양을 줄인다) */
const MAX_TRANSCRIPT = 6000;
/** 끝난 지 이보다 오래된 답(저장된 세션을 다시 열 때의 재생)에는 예측하지 않는다 */
const FRESH_MS = 60_000;

export function readNextPromptEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeNextPromptEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, "off");
  } catch {
    // 저장하지 못해도 이번 화면에서는 바뀐다
  }
  window.dispatchEvent(new Event(PREF_EVENT));
}

const PREF_EVENT = "pi-desktop:next-prompt-pref";

const MODEL_KEY = "pi-desktop.nextPromptModel";

/** 예측에 따로 쓸 모델 ("provider/id"). 빈 글이면 자동 (지금 대화의 모델) */
export function readNextPromptModel(): string {
  try {
    return localStorage.getItem(MODEL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeNextPromptModel(model: string): void {
  try {
    if (model) localStorage.setItem(MODEL_KEY, model);
    else localStorage.removeItem(MODEL_KEY);
  } catch {
    // 저장하지 못해도 이번 화면에서는 바뀐다
  }
  window.dispatchEvent(new Event(PREF_EVENT));
}

/**
 * 예측에 쓸 모델과, 그것으로 실패했을 때 다시 물을 모델.
 * 따로 고른 모델이 있으면 그것을 먼저 쓰고, 실패하면(그 호스트에 없는 모델 등) 지금 대화의 모델로 한 번 더 묻는다.
 * 고르지 않았으면("자동") 지금 대화의 모델만 쓴다 (없으면 Pi 기본 모델).
 */
export function predictionModels(chosen: string, current: string | undefined): [string | undefined, { model: string | undefined } | undefined] {
  if (!chosen || chosen === current) return [chosen || current, undefined];
  return [chosen, { model: current }];
}

/** 예측 모델 설정. 다른 탭에서 바꿔도 따라간다 */
export function useNextPromptModel(): [string, (model: string) => void] {
  const [model, setModel] = useState(readNextPromptModel);
  useEffect(() => {
    const sync = () => setModel(readNextPromptModel());
    window.addEventListener(PREF_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PREF_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [model, writeNextPromptModel];
}

/** 켜기·끄기 설정. 다른 탭에서 바꿔도 따라간다 */
export function useNextPromptEnabled(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState(readNextPromptEnabled);
  useEffect(() => {
    const sync = () => setEnabled(readNextPromptEnabled());
    window.addEventListener(PREF_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PREF_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [enabled, writeNextPromptEnabled];
}

function clip(text: string, max = MAX_MESSAGE): string {
  const flat = text.trim();
  if (flat.length <= max) return flat;
  const half = Math.floor((max - 5) / 2);
  return `${flat.slice(0, half)} […] ${flat.slice(-half)}`;
}

/** 툴 호출 한 줄: 이름과 대표 인자(경로·명령) */
function toolLine(item: Extract<ChatItem, { kind: "tool" }>): string {
  const args = (item.args ?? {}) as Record<string, unknown>;
  const main = [args.path, args.file_path, args.command, args.pattern].find((v): v is string => typeof v === "string");
  const status = item.status === "error" ? " (실패)" : "";
  return `[${item.toolName}${main ? ` ${clip(main, 160)}` : ""}${status}]`;
}

/**
 * 최근 대화 요약: 마지막 몇 번의 질문과 답, 그 사이에 쓴 툴. 데몬에 보내는 글이다.
 * 사용자 말은 "User:", 답은 "Agent:"로 적는다.
 */
export function nextPromptTranscript(items: readonly ChatItem[]): string {
  let start = 0;
  let seen = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]!.kind === "user" && ++seen === TURNS) {
      start = i;
      break;
    }
  }
  const lines: string[] = [];
  let tools: string[] = [];
  const flushTools = () => {
    if (tools.length > 0) lines.push(`Agent used tools: ${tools.slice(-8).join(" ")}`);
    tools = [];
  };
  for (const item of items.slice(start)) {
    if (item.kind === "user") {
      flushTools();
      if (item.text.trim()) lines.push(`User: ${clip(item.text)}`);
    } else if (item.kind === "assistant") {
      const text = item.blocks
        .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (text.trim()) {
        flushTools();
        lines.push(`Agent: ${clip(text)}`);
      }
    } else if (item.kind === "tool") {
      tools.push(toolLine(item));
    }
  }
  flushTools();
  const transcript = lines.join("\n\n");
  return transcript.length > MAX_TRANSCRIPT ? transcript.slice(-MAX_TRANSCRIPT) : transcript;
}

/** 예측할 만한 끝인지: 마지막 답이 정상으로 끝났고 방금 끝났다 */
export function shouldPredict(items: readonly ChatItem[], now: number): boolean {
  const last = [...items].reverse().find((i) => i.kind === "assistant" || i.kind === "user");
  if (!last || last.kind !== "assistant" || !last.done) return false;
  if (last.errorMessage || last.stopReason === "aborted" || last.stopReason === "error") return false;
  if (last.at !== undefined && now - last.at > FRESH_MS) return false;
  return items.some((i) => i.kind === "user");
}

interface PredictionOptions {
  /** 데몬에 예측을 묻는다 (Pi Desktop은 piDesktop.nextPrompt, Agent는 piAgent.nextPrompt, Mate는 실행기) */
  request: (params: NextPromptParams) => Promise<NextPromptResult>;
  /** 이 값이 바뀌면(호스트·세션) 지난 예측을 버린다 */
  scope: string;
  /** 답을 쓰는 중인지. true → false로 바뀔 때 예측한다 */
  running: boolean;
  /** 보낼 대화 요약. 예측할 때가 아니면 undefined (방금 끝난 정상 답이 아님 등) */
  build: () => string | undefined;
  /** 세션의 모델 ("provider/id"). 없으면 Pi 기본 모델 */
  model: string | undefined;
  /** 끄기 설정이거나 입력을 잠갔으면 false */
  active: boolean;
}

/** 답이 끝날 때마다 다음 입력을 예측한다. 돌려주는 글이 비면 보이지 않는다 */
export function usePrediction({ request, scope, running, build, model, active }: PredictionOptions): [string, () => void] {
  const [text, setText] = useState("");
  const counter = useRef(0);
  const wasRunning = useRef(running);
  const latest = useRef({ build, model, request });
  latest.current = { build, model, request };

  // 세션이 바뀌거나 꺼지면 버린다
  useEffect(() => {
    counter.current++;
    setText("");
  }, [scope, active]);

  useEffect(() => {
    const finished = wasRunning.current && !running;
    wasRunning.current = running;
    if (running) {
      counter.current++;
      setText("");
      return;
    }
    if (!finished || !active) return;
    const { build: make, model: currentModel, request: ask } = latest.current;
    const transcript = make();
    if (!transcript) return;
    const id = ++counter.current;
    const once = (model: string | undefined) => ask({ transcript, ...(model ? { model } : {}) });
    const [first, fallback] = predictionModels(readNextPromptModel(), currentModel);
    void once(first)
      .then((result) => (result.error && fallback !== undefined ? once(fallback.model) : result))
      .then((result) => {
        if (id === counter.current) setText(result.text);
      })
      .catch(() => {
        // 예측은 덤이다. 실패하면 보이지 않을 뿐이다
      });
  }, [running, active, scope]);

  return [text, () => setText("")];
}

/** Pi 채팅(Pi Desktop·Agent)용: 채팅 항목으로 요약을 만든다 */
export function useNextPrompt(options: Omit<PredictionOptions, "build"> & { items: readonly ChatItem[] }): [string, () => void] {
  const { items, ...rest } = options;
  return usePrediction({ ...rest, build: () => (shouldPredict(items, Date.now()) ? nextPromptTranscript(items) : undefined) || undefined });
}
