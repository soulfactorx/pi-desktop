import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionEventNotification, SessionSummary } from "@pi-desktop/host-protocol/messages";
import { STATUS_COMMAND } from "@pi-desktop/agent-kit/constants";
import { addNotice, applyEvent, initialChatState, snapshotState, type ChatState, type PendingQueue } from "../../../desktop/src/renderer/chat-state";
import {
  applyUiEvent,
  dialogResponse,
  dismissToast,
  initialExtensionUiState,
  prunePending,
  resolveDialog,
  type DialogRequest,
  type ExtensionUiState,
} from "../../../desktop/src/renderer/extension-ui-state";
import type { ConnectionState, SessionSource } from "../shared/api";

/** 모델 하나 (프로바이더·ID·이름) */
export interface ModelRef {
  provider: string;
  id: string;
  name?: string;
  /** 받는 입력 (예: ["text", "image"]) */
  input?: string[];
  /** Pi 1.9.0+: 이름 옆에 보이는 짧은 표시 (예: "preset", "hf cache") */
  label?: string;
  /** Pi 1.9.0+: 비슷한 것들 사이의 순서. 작을수록 앞, 없으면 0 */
  rank?: number;
}

/** get_session_stats 중 화면에 쓰는 부분 (Pi Desktop use-session-info와 같음) */
export interface SessionStats {
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost?: number;
  /** 컴팩션 직후에는 tokens·percent가 null이다 */
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
}

/** 이 이벤트가 오면 사용량이 바뀌었을 수 있으므로 다시 읽는다 */
const STATS_REFRESH_ON = new Set(["agent_settled", "compaction_end", "message_end"]);

/**
 * 보던 대화의 Pi 프로세스가 없어졌다 (Pi Desktop use-session의 LostSession과 같은 뜻).
 * - exited: Pi 프로세스가 끝났다 (오류, 또는 데몬을 바꾸느라 끝냄)
 * - missing: 다시 붙은 데몬에 그 대화가 없다 (Host Agent 업데이트·재시작)
 * 대화는 화면에 남기고, 같은 세션 파일로 다시 열면 이어 간다.
 */
export interface LostChat {
  reason: "exited" | "missing";
  cwd: string;
  sessionFile?: string;
}

/** agent-kit이 세션에 올라갔는지 (설계 DESIGN-AGENT.md §2.1) */
export type KitState = "checking" | "ready" | "missing";

const api = () => window.piAgent;

/**
 * 에이전트 앱의 세션 하나.
 *
 * Pi Desktop의 use-session을 줄인 것이다. 로컬 호스트 하나, 한 번에 세션 하나(새로 열기·돌고 있는 세션으로 바꾸기)를 다루고
 * 팔로우·여러 앱 입력 권한·신뢰 묻기는 두지 않는다. 이벤트 해석은 Pi Desktop의 리듀서(chat-state,
 * extension-ui-state)를 그대로 쓴다.
 */
export function useAgentSession() {
  const [connection, setConnection] = useState<ConnectionState>({ status: "connecting" });
  const [session, setSession] = useState<SessionSummary>();
  /** Pi를 띄워 대화를 여는 중인 폴더 (없으면 여는 중이 아님) */
  const [opening, setOpening] = useState<string>();
  const openingRef = useRef(false);
  const [chat, setChat] = useState<ChatState>(initialChatState);
  const [ui, setUi] = useState<ExtensionUiState>(initialExtensionUiState);
  const [kit, setKit] = useState<KitState>();
  const [model, setModel] = useState<ModelRef>();
  const [lost, setLost] = useState<LostChat>();
  const lostRef = useRef<LostChat>(undefined);
  lostRef.current = lost;
  /** 지금 대화의 세션 파일 (Pi가 알려 준 뒤에 생긴다. 다시 열 때 쓴다) */
  const fileRef = useRef<string>(undefined);
  /** 데몬이 바뀐 뒤 저절로 다시 연 대화 (한 번만 시도한다) */
  const autoReopened = useRef<string>(undefined);
  const [models, setModels] = useState<ModelRef[]>([]);
  /** 세션 전체 토큰·비용과 컨텍스트 사용량 */
  const [stats, setStats] = useState<SessionStats>();
  const sessionRef = useRef<SessionSummary>(undefined);
  /** attach 중에 알림으로 온 이벤트. 결과를 적용한 뒤에 순번으로 걸러 적용한다 */
  const attachQueueRef = useRef<SessionEventNotification[]>(undefined);

  /** 다시 붙었을 때의 효과가 최신 open을 부르도록 */
  const openRef = useRef<(cwd: string, from?: SessionSource) => Promise<boolean>>(async () => false);
  /** 이벤트 리스너가 최신 refreshStats를 부르도록 (리스너는 처음 한 번만 단다) */
  const statsRef = useRef<(sessionId: string) => void>(() => {});

  const applyNotification = useCallback((n: SessionEventNotification, replay: boolean) => {
    setChat((prev) => applyEvent(prev, n.seq, n.event));
    setUi((prev) => applyUiEvent(prev, n.seq, n.at, n.event, Date.now(), replay));
  }, []);

  const notice = useCallback((level: "info" | "error", text: string) => {
    setChat((prev) => addNotice(prev, level, text));
  }, []);

  useEffect(() => {
    void api().connectionState().then(setConnection);
    const offConnection = api().onConnection(setConnection);
    const offEvent = api().onSessionEvent((n) => {
      if (n.sessionId !== sessionRef.current?.sessionId) return;
      if (attachQueueRef.current) attachQueueRef.current.push(n);
      else applyNotification(n, false);
      if (STATS_REFRESH_ON.has(String((n.event as { type?: unknown } | null)?.type))) statsRef.current(n.sessionId);
    });
    const offExit = api().onSessionExit((n) => {
      const current = sessionRef.current;
      if (n.sessionId !== current?.sessionId) return;
      // 대화는 화면에 남기고 "다시 열기"를 보인다. 정상 종료(데몬을 바꾸느라 끝냄 등)는 따로 알리지 않는다
      setLost({ reason: "exited", cwd: current.cwd, ...(fileRef.current ?? current.sessionFile ? { sessionFile: fileRef.current ?? current.sessionFile } : {}) });
      if (n.exitCode !== 0) {
        const detail = n.stderrTail.trim().split("\n").slice(-5).join("\n");
        notice("error", `Pi 프로세스가 종료되었습니다 (code ${n.exitCode ?? n.signal})${detail ? `\n${detail}` : ""}`);
      }
    });
    const offResolved = api().onUiResolved((n) => {
      if (n.sessionId === sessionRef.current?.sessionId) setUi((prev) => resolveDialog(prev, n.id));
    });
    return () => {
      offConnection();
      offEvent();
      offExit();
      offResolved();
    };
  }, [applyNotification, notice]);

  /** agent-kit 확장 명령이 세션에 있는지 본다. 없으면 기능 없이 Pi만 도는 상태다 */
  const checkKit = useCallback(async (sessionId: string) => {
    setKit("checking");
    const response = await api().sendCommand(sessionId, { type: "get_commands" });
    const commands = (response.data as { commands?: Array<{ name?: string }> } | undefined)?.commands ?? [];
    setKit(commands.some((c) => c.name === STATUS_COMMAND) ? "ready" : "missing");
  }, []);

  /** 세션 전체 토큰·비용과 컨텍스트 사용량을 읽는다 (실패하면 그대로 둔다) */
  const refreshStats = useCallback(async (sessionId: string) => {
    try {
      const response = await api().sendCommand(sessionId, { type: "get_session_stats" });
      if (sessionRef.current?.sessionId !== sessionId || response.success !== true) return;
      setStats(response.data as SessionStats | undefined);
    } catch {
      // 세션이 끝났거나 연결이 끊긴 경우. 다음 이벤트에 다시 읽는다
    }
  }, []);

  /** 세션의 지금 모델과 고를 수 있는 모델을 읽는다 */
  const refreshModel = useCallback(async (sessionId: string) => {
    const state = await api().sendCommand(sessionId, { type: "get_state" });
    const data = state.data as { model?: ModelRef; sessionFile?: string } | undefined;
    if (data?.sessionFile && sessionRef.current?.sessionId === sessionId) fileRef.current = data.sessionFile;
    const current = data?.model;
    setModel(current ? { provider: current.provider, id: current.id, name: current.name, input: current.input } : undefined);
    const available = await api().sendCommand(sessionId, { type: "get_available_models" });
    const list = (available.data as { models?: ModelRef[] } | undefined)?.models ?? [];
    setModels(
      list.map((m) => ({
        provider: m.provider,
        id: m.id,
        name: m.name,
        input: m.input,
        ...(m.label ? { label: m.label } : {}),
        ...(typeof m.rank === "number" ? { rank: m.rank } : {}),
      })),
    );
  }, []);

  /** 세션에 처음부터 붙는다. 저널 앞부분이 잘렸으면 Pi가 가진 대화 전체로 다시 그린다 */
  const attachTo = useCallback(
    async (target: SessionSummary) => {
      setLost(undefined);
      fileRef.current = target.sessionFile;
      setChat(initialChatState);
      setUi(initialExtensionUiState);
      setKit(undefined);
      setModel(undefined);
      setStats(undefined);
      // attach 이후의 실시간 이벤트가 걸러지지 않도록 대상 세션을 먼저 지정한다.
      sessionRef.current = target;
      setSession(target);
      const queued: SessionEventNotification[] = [];
      attachQueueRef.current = queued;
      let truncated = false;
      let lastSeq = 0;
      try {
        const result = await api().attachSession(target.sessionId, 0);
        // 재생 이벤트를 먼저, 그 사이 알림으로 온 것을 나중에 적용한다 (리듀서가 순번으로 중복을 거름).
        for (const n of result.events) applyNotification(n, true);
        for (const n of queued) applyNotification(n, false);
        setUi((prev) => prunePending(prev, result.pendingUi ?? []));
        setSession(result.session);
        truncated = result.truncated;
        lastSeq = result.session.lastSeq;
      } finally {
        attachQueueRef.current = undefined;
      }
      // 저널 앞부분이 잘렸거나, 다른 세션에서 분기해 연 대화(저널에는 분기 전 대화가 없다)면 Pi가 가진 대화 전체로 다시 그린다
      const messages = await api().sendCommand(target.sessionId, { type: "get_messages" });
      const list = (messages.data as { messages?: unknown[] } | undefined)?.messages ?? [];
      setChat((prev) => (truncated || (prev.items.length === 0 && list.length > 0) ? snapshotState(list, Math.max(prev.lastSeq, lastSeq), prev.running) : prev));
      await Promise.all([checkKit(target.sessionId), refreshModel(target.sessionId).catch(() => undefined), refreshStats(target.sessionId)]);
    },
    [applyNotification, checkKit, refreshModel, refreshStats],
  );

  /**
   * 새 세션을 열고 붙는다. forkFrom을 주면 그 세션 파일의 대화를 이어 가는 새 세션으로 연다 (pi --fork)
   * Pi를 띄우는 데 몇 초 걸리므로 여는 동안 opening으로 알리고, 그 사이 온 요청은 무시한다 (여러 번 눌러도 하나만 열림).
   * @returns 열었으면 true, 이미 여는 중이라 무시했으면 false
   */
  const open = useCallback(
    async (cwd: string, from?: SessionSource): Promise<boolean> => {
      if (openingRef.current) return false;
      openingRef.current = true;
      setOpening(cwd);
      try {
        const opened = await api().openSession(cwd, from);
        await attachTo(opened);
        return true;
      } finally {
        openingRef.current = false;
        setOpening(undefined);
      }
    },
    [attachTo],
  );

  /**
   * 지금 대화를 다른 폴더로 옮긴다 (설계 DESIGN-AGENT.md §4 "작업 폴더").
   * Pi 세션의 폴더는 프로세스마다 고정이라, 대화가 있으면 지금 세션 파일에서 분기한 새 세션을 그 폴더에서 연다.
   * 지금까지의 대화를 이어 가고, 원래 대화는 그대로 남는다. 아직 아무 말도 없으면 새로 열고 빈 원래 대화는 닫는다.
   */
  const moveTo = useCallback(
    async (folder: string) => {
      const current = sessionRef.current;
      if (!current) {
        await open(folder);
        return;
      }
      const state = await api().sendCommand(current.sessionId, { type: "get_state" });
      const data = state.data as { sessionFile?: string; messageCount?: number; isStreaming?: boolean } | undefined;
      if (data?.isStreaming) throw new Error("응답하는 중에는 폴더를 바꿀 수 없습니다. 끝난 뒤 다시 시도하세요.");
      if (!data?.messageCount || !data.sessionFile) {
        // 다른 대화를 여는 중이라 열지 않았으면 원래 대화도 그대로 둔다.
        if (await open(folder)) await api().closeSession(current.sessionId);
        return;
      }
      await open(folder, { forkFrom: data.sessionFile });
    },
    [open],
  );

  /** 이 세션의 모델을 바꾼다 (Pi의 기본 모델·프로바이더 설정은 Pi Desktop에서) */
  const changeModel = useCallback(
    async (provider: string, id: string) => {
      const current = sessionRef.current;
      if (!current) return;
      const response = await api().sendCommand(current.sessionId, { type: "set_model", provider, modelId: id });
      if (response.success === false) throw new Error(String(response.error ?? "모델을 바꾸지 못했습니다"));
      await refreshModel(current.sessionId);
    },
    [refreshModel],
  );

  /** 지금 세션을 닫는다 (Pi 프로세스를 끝낸다. 대화 기록 파일은 Pi 세션 폴더에 남는다) */
  const close = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    // 없어진 대화(Pi 프로세스가 없음)는 데몬이 모른다고 답한다. 그래도 화면은 비운다
    await api().closeSession(current.sessionId).catch((error: unknown) => {
      if (!lostRef.current) throw error;
    });
    setLost(undefined);
    sessionRef.current = undefined;
    setSession(undefined);
    setStats(undefined);
    setChat(initialChatState);
    setUi(initialExtensionUiState);
    setKit(undefined);
    setModel(undefined);
  }, []);

  /**
   * 프롬프트를 보낸다. 응답 중이면 Pi가 언제 받을지 정해야 한다:
   * steer(끼어들기)는 지금 하던 도구 호출이 끝나는 대로, followUp(끝나면 보내기)은 작업이 모두 끝난 뒤.
   * 정하지 않으면 끝나면 보내기로 넣는다
   */
  const send = useCallback(
    async (message: string, images: Array<{ mimeType: string; data: string }> = [], behavior?: "steer" | "followUp") => {
      const current = sessionRef.current;
      if (!current) return;
      const response = await api().sendCommand(current.sessionId, {
        type: "prompt",
        message,
        ...(images.length > 0 ? { images: images.map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType })) } : {}),
        ...(chat.running ? { streamingBehavior: behavior ?? "followUp" } : {}),
      });
      if (response.success === false) notice("error", String(response.error ?? "보내지 못했습니다"));
    },
    [chat.running, notice],
  );

  /** 대기 중인 끼어들기·끝나면 보내기를 취소하고, 그 글을 입력창에 되돌릴 수 있게 돌려준다 (Pi Desktop과 같음) */
  const clearQueue = useCallback(async (): Promise<Partial<PendingQueue> | undefined> => {
    const current = sessionRef.current;
    if (!current) return undefined;
    const response = await api().sendCommand(current.sessionId, { type: "clear_queue" });
    if (response.success === false) throw new Error(String(response.error ?? "대기 중인 메시지를 비우지 못했습니다"));
    return response.data as Partial<PendingQueue> | undefined;
  }, []);

  /**
   * 중단. Pi는 abort만 하면 대기 중인 메시지를 이어서 처리하므로, 대기열을 먼저 비운 뒤 멈춘다.
   * 비운 메시지는 돌려주어 입력창에 되돌린다
   */
  const abort = useCallback(async (): Promise<Partial<PendingQueue> | undefined> => {
    const current = sessionRef.current;
    if (!current) return undefined;
    const pending = chat.queue.steering.length + chat.queue.followUp.length > 0 ? await clearQueue() : undefined;
    await api().sendCommand(current.sessionId, { type: "abort" });
    return pending;
  }, [chat.queue, clearQueue]);

  const answer = useCallback(
    async (dialog: DialogRequest, reply: { value?: string; confirmed?: boolean; cancelled?: boolean }) => {
      const current = sessionRef.current;
      if (!current) return;
      setUi((prev) => resolveDialog(prev, dialog.id));
      await api().sendRecord(current.sessionId, dialogResponse(dialog, reply));
    },
    [],
  );

  const dismiss = useCallback((key: string) => setUi((prev) => dismissToast(prev, key)), []);

  /** 없어진 대화를 같은 세션 파일로 다시 연다 (파일이 없으면 같은 폴더의 새 대화) */
  const reopenLost = useCallback(async () => {
    const current = sessionRef.current;
    const target = lost ?? (current ? { reason: "missing" as const, cwd: current.cwd, sessionFile: fileRef.current ?? current.sessionFile } : undefined);
    if (!target) return;
    await open(target.cwd, target.sessionFile ? { sessionFile: target.sessionFile } : undefined);
  }, [lost, open]);

  // 다시 붙으면 보던 대화가 새 데몬에도 있는지 본다. Host Agent를 업데이트하면(데몬 교체) 대화의 Pi 프로세스가 끝나므로
  // 같은 세션 파일로 저절로 다시 연다 (한 번만. 안 되면 "다시 열기"를 남긴다)
  useEffect(() => {
    if (connection.status !== "connected") return;
    const current = sessionRef.current;
    if (!current) return;
    void (async () => {
      const open = await api().listSessions().catch(() => undefined);
      if (!open || sessionRef.current?.sessionId !== current.sessionId) return;
      if (open.some((s) => s.sessionId === current.sessionId && s.state === "running")) return;
      const missing: LostChat = { reason: "missing", cwd: current.cwd, ...(fileRef.current ?? current.sessionFile ? { sessionFile: fileRef.current ?? current.sessionFile } : {}) };
      setLost(missing);
      if (autoReopened.current === current.sessionId) return;
      autoReopened.current = current.sessionId;
      try {
        await openRef.current(missing.cwd, missing.sessionFile ? { sessionFile: missing.sessionFile } : undefined);
      } catch {
        // "다시 열기"가 남는다
      }
    })();
  }, [connection.status]);

  statsRef.current = (sessionId: string) => void refreshStats(sessionId);
  openRef.current = open;
  return { connection, session, opening, chat, ui, kit, model, models, stats, lost, open, attachTo, moveTo, changeModel, close, send, clearQueue, abort, answer, dismiss, notice, reopenLost };
}
