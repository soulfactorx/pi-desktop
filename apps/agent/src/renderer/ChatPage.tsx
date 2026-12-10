import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { ChatView } from "../../../desktop/src/renderer/ChatView";
import { withQuote } from "../../../desktop/src/renderer/quote-text";
import { useLightbox } from "../../../desktop/src/renderer/ImageLightbox";
import { isVideoFile, VIDEO_FRAMES, videoFrames, videoNote, withVideoNote } from "../../../desktop/src/renderer/video-frames";
import { StatusLine, Widgets } from "../../../desktop/src/renderer/ExtensionUi";
import { acceptsImages, splitAttachments, withAttachments } from "./attachments";
import { useAppNumber } from "./app-number";
import {
  canReadClipboard,
  enterHint,
  isSendKey,
  isWebClient,
  readBase64,
  readClipboardImages,
  submitOnEnterUp,
  touchTyping,
  transferFiles,
  useDraftImages,
  useSharedImages,
} from "./clipboard-images";
import { ImagePasteBox } from "./ImagePasteBox";
import { useDraftText } from "./draft-text";
import { ComposerGrip, useComposerSize } from "./composer-size";
import type { ImageAttachment } from "../shared/api";
import { EXAMPLES } from "./examples";
import { FolderMenu } from "./FolderMenu";
import type { SessionStats, useAgentSession } from "./use-agent-session";
import { formatCost, formatPercent, formatTokens } from "../../../desktop/src/renderer/format";
import { QueuePanel } from "../../../desktop/src/renderer/RunStatus";
import { restoreQueueToDraft } from "../../../desktop/src/renderer/run-status";
import { ModelPicker } from "../../../desktop/src/renderer/ModelPicker";
import { useNextPrompt, useNextPromptEnabled } from "../../../desktop/src/renderer/next-prompt";
import { fillPrediction, NextPromptHint, predictionKey } from "../../../desktop/src/renderer/NextPromptHint";

/** Pi의 steer: 지금 하던 도구 호출이 끝나는 대로 바로 전달한다 */
const STEER_TITLE = "끼어들기 (Alt+Enter): 지금 하던 도구 호출이 끝나는 대로 바로 전달합니다";
/** Pi의 follow-up: 지금 작업이 모두 끝난 뒤에 보낸다 */
const FOLLOW_UP_TITLE = "끝나면 보내기 (Enter): 지금 작업이 모두 끝난 뒤에 이어서 보냅니다";

type Session = ReturnType<typeof useAgentSession>;

/**
 * 대화 화면. 세션이 없으면 할 수 있는 일을 보여 주고, 예시를 누르면 대화를 열어 입력창에 채운다.
 * 머리에는 작업 폴더·모델(이 세션만 바꿈)·agent-kit 상태를 보인다.
 */
export function ChatPage({
  agent,
  connected,
  title,
  renameTick,
  onRenamed,
  onNewChat,
  onNewChatInFolder,
  recent,
  home,
  onMoveTo,
  onMoveToPicked,
  prefill,
  guard,
}: {
  agent: Session;
  connected: boolean;
  /** 대화 이름 (Pi 세션 이름, 없으면 폴더 이름) */
  title?: string;
  /** 바뀔 때마다 이름 입력칸을 연다 (메뉴 F2·사이드바 두 번 누르기) */
  renameTick: number;
  onRenamed: () => void;
  /** 새 대화를 연다. folder가 없으면 마지막 폴더 */
  onNewChat: (folder?: string) => Promise<void>;
  onNewChatInFolder: () => Promise<void>;
  /** 최근 작업 폴더와 홈 (폴더 옮기기 메뉴) */
  recent: string[];
  home?: string;
  /** 지금 대화를 그 폴더로 옮겨 이어 간다 */
  onMoveTo: (folder: string) => void;
  onMoveToPicked: () => void;
  /** 입력창에 채울 글. tick이 바뀔 때마다 채운다 */
  prefill?: { text: string; tick: number };
  guard: (action: () => Promise<void>) => void;
}) {
  const { session, chat, ui, kit, model, models, stats, lost } = agent;
  /** 입력할 수 있는 대화 (Pi 프로세스가 없어진 대화는 "다시 열기" 전까지 입력하지 않는다) */
  const live = session && !lost ? session : undefined;
  // 쓰던 글은 대화마다 따로 보관한다 (다른 대화·다른 화면에 갔다 와도 남는다)
  const [draft, setDraft] = useDraftText(session ? `pi-agent.draft.${session.sessionFile ?? session.sessionId}` : undefined);
  const [renaming, setRenaming] = useState<string>();
  /** 메시지와 함께 보낼 이미지 (보내면 비운다) */
  const maxImageMb = useAppNumber("app.chatImageMaxMb");
  const [images, setImages] = useState<Array<Required<Pick<ImageAttachment, "name" | "mimeType" | "data">>>>([]);
  // 붙여 둔 이미지를 보관해, 화면이 새로 열려도(휴대폰 공유 등) 남긴다
  useDraftImages(session ? `agent:${session.sessionId}` : undefined, images, setImages);
  const [attachNote, setAttachNote] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const { gripProps } = useComposerSize(input, draft, "pi-agent:composer-height");
  const imageInput = useRef<HTMLInputElement>(null);
  const [pasteBox, setPasteBox] = useState(false);

  // 대화가 열리면 바로 입력할 수 있게 한다
  useEffect(() => {
    if (session) input.current?.focus();
    setRenaming(undefined);
  }, [session?.sessionId]);

  // 다른 화면에서 보낸 글(예: /skill:이름)을 입력창에 채운다. 새 요청일 때만
  const seenPrefill = useRef(prefill?.tick);
  useEffect(() => {
    if (!prefill || prefill.tick === seenPrefill.current) return;
    seenPrefill.current = prefill.tick;
    setDraft(prefill.text);
    input.current?.focus();
  }, [prefill?.tick, session?.sessionId]);

  // 이름 바꾸기 요청이 새로 왔을 때만 연다. 다른 화면에 갔다 돌아와 다시 그려질 때는 열지 않는다
  const seenRenameTick = useRef(renameTick);
  useEffect(() => {
    if (renameTick === seenRenameTick.current) return;
    seenRenameTick.current = renameTick;
    if (session) setRenaming(title ?? "");
  }, [renameTick]);

  /** Pi 세션 이름으로 저장한다 (세션 파일에 남아 Pi Desktop·TUI 목록에도 같은 이름이 보인다) */
  const saveName = (name: string) =>
    guard(async () => {
      setRenaming(undefined);
      const trimmed = name.trim();
      if (!session || !trimmed || trimmed === title) return;
      const response = await window.piAgent.sendCommand(session.sessionId, { type: "set_session_name", name: trimmed });
      if (response.success === false) throw new Error(String(response.error ?? "이름을 바꾸지 못했습니다"));
      onRenamed();
    });

  /** 보낸다. 실행 중이면 behavior로 끼어들기(steer)·끝나면 보내기(followUp)를 고른다 */
  const submit = (behavior?: "steer" | "followUp") => {
    const message = draft.trim() || (images.length > 0 ? "첨부한 이미지를 봐 주세요." : "");
    if (!message || !session) return;
    const sending = images;
    setDraft("");
    dismissNextPrompt();
    setImages([]);
    setAttachNote(undefined);
    guard(() => agent.send(message, sending, behavior));
  };

  /** 대기 중인 메시지를 취소하고 그 글을 입력창으로 되돌린다 */
  const clearQueue = () =>
    guard(async () => {
      const cleared = await agent.clearQueue();
      setDraft((prev) => restoreQueueToDraft(cleared, prev));
    });

  /** 중단. 대기 중이던 메시지는 입력창으로 돌아온다 */
  const abort = () =>
    guard(async () => {
      const cleared = await agent.abort();
      if (cleared) setDraft((prev) => restoreQueueToDraft(cleared, prev));
    });

  const hasDraft = Boolean(draft.trim()) || images.length > 0;

  /** 고른 파일: 이미지는 볼 수 있는 모델이면 함께 보내고, 나머지는 경로를 적는다 */
  const attach = async (paths: string[]) => {
    const { images: imagePaths, files } = splitAttachments(paths);
    const asPaths = acceptsImages(model?.input) ? files : paths;
    if (asPaths.length > 0) setDraft((prev) => withAttachments(prev, asPaths));
    if (imagePaths.length === 0) return setAttachNote(undefined);
    if (!acceptsImages(model?.input)) return setAttachNote("이 모델은 이미지를 볼 수 없어 경로만 붙였습니다. 이미지를 보려면 이미지를 받는 모델로 바꾸세요.");
    const read = await window.piAgent.readImages(imagePaths);
    addImages(read);
  };

  const addImages = (read: ImageAttachment[]) => {
    const ok = read.filter((i): i is Required<Pick<ImageAttachment, "name" | "mimeType" | "data">> & ImageAttachment => !!i.data);
    setImages((prev) => [...prev, ...ok.map((i) => ({ name: i.name, mimeType: i.mimeType, data: i.data }))]);
    const failed = read.filter((i) => !i.data);
    setAttachNote(failed.length > 0 ? `붙이지 못한 이미지: ${failed.map((i) => `${i.name} (${i.error})`).join(", ")}` : undefined);
  };

  const lightbox = useLightbox();

  /** 동영상: 장면을 뽑아 이미지로 붙이고, 입력창에 어떤 장면인지 적는다 (모델은 동영상을 받지 않는다) */
  const addVideoFiles = async (videos: File[]) => {
    for (const file of videos) {
      const name = file.name || "동영상";
      setAttachNote(`${name}에서 장면을 뽑는 중…`);
      try {
        const { duration, frames } = await videoFrames(file, VIDEO_FRAMES);
        setImages((prev) => [...prev, ...frames.map((f) => ({ name: f.name, mimeType: f.mimeType, data: f.data }))]);
        setDraft((prev) => withVideoNote(prev, videoNote(name, duration, frames)));
        setAttachNote(undefined);
      } catch (error) {
        setAttachNote(`${name}: ${(error as Error).message}`);
      }
    }
  };

  /** 브라우저가 준 이미지 파일(붙여넣기·클립보드·기기에서 고르기)을 붙인다. 동영상은 장면을 뽑아 붙인다 */
  const addImageFiles = (all: File[]) => {
    if (!acceptsImages(model?.input)) return setAttachNote("이 모델은 이미지를 볼 수 없습니다. 이미지를 받는 모델로 바꾸세요.");
    const videos = all.filter(isVideoFile);
    const files = all.filter((f) => !isVideoFile(f));
    if (videos.length > 0) void addVideoFiles(videos);
    if (files.length === 0) return;
    void Promise.all(
      files.map(async (file): Promise<ImageAttachment> => {
        const name = file.name || "붙여 넣은 이미지";
        if (file.size > maxImageMb * 1024 * 1024) return { name, mimeType: file.type, error: `${maxImageMb}MB보다 큽니다` };
        return readBase64(file).then(
          (data) => ({ name, mimeType: file.type, data }),
          () => ({ name, mimeType: file.type, error: "읽지 못했습니다" }),
        );
      }),
    ).then(addImages);
  };

  // 휴대폰 웹앱으로 공유한 이미지(스크린샷 등)를 붙인다. 대화가 없으면 열릴 때까지 남겨 둔다
  useSharedImages(addImageFiles, Boolean(session));

  /** 클립보드의 이미지(화면 캡처 등)를 붙여 넣는다. 글은 그대로 입력창에 들어간다 */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = transferFiles(e.clipboardData).filter((file) => file.type.startsWith("image/"));
    if (files.length === 0 || !session) return;
    e.preventDefault();
    addImageFiles(files);
  };

  /**
   * 📋 버튼: 붙여넣기 칸을 열고(키보드의 클립보드에 있는 스크린샷은 이 칸으로만 들어온다),
   * 브라우저가 클립보드를 읽게 해 주면 거기 있는 이미지는 바로 붙이고 칸을 닫는다
   */
  const pasteFromClipboard = async () => {
    // 데스크톱 앱은 클립보드를 바로 읽는다. 붙여넣기 칸은 휴대폰 웹 버전에서만 연다
    if (!isWebClient()) {
      try {
        const files = await readClipboardImages();
        if (files.length === 0) return setAttachNote("클립보드에 이미지가 없습니다");
        addImageFiles(files);
      } catch (error) {
        setAttachNote((error as Error).message);
      }
      return;
    }
    setPasteBox(true);
    if (!canReadClipboard()) return;
    const files = await readClipboardImages().catch(() => []);
    if (files.length === 0) return;
    setPasteBox(false);
    addImageFiles(files);
  };

  // 다음 입력 예측: 답이 끝나면 비어 있는 입력창에 흐린 글로 (기본 켬, 입력창 아래 "끄기"나 설정에서 바꾼다)
  const [nextPromptOn, setNextPromptOn] = useNextPromptEnabled();
  const [nextPrompt, dismissNextPrompt] = useNextPrompt({
    request: (params) => window.piAgent.nextPrompt(params),
    scope: session?.sessionId ?? "",
    items: chat.items,
    running: chat.running,
    model: model ? `${model.provider}/${model.id}` : undefined,
    active: nextPromptOn && Boolean(live) && connected,
  });
  const prediction = live && connected && !chat.running && draft === "" && images.length === 0 && nextPrompt ? nextPrompt : undefined;
  const acceptPrediction = () => prediction && fillPrediction(prediction, setDraft, input, dismissNextPrompt);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (predictionKey(e, prediction, acceptPrediction, dismissNextPrompt)) return;
    // PC는 Enter로 보내고, 휴대폰은 Enter가 줄바꿈이다 (보내기 버튼·Ctrl+Enter로 보낸다)
    // 실행 중 Enter는 끝나면 보내기, Alt+Enter는 끼어들기
    if (isSendKey(e.nativeEvent)) {
      e.preventDefault();
      submit(chat.running ? (e.altKey ? "steer" : "followUp") : undefined);
    }
  };

  const useExample = (prompt: string) =>
    guard(async () => {
      if (!session) await onNewChat();
      setDraft(prompt);
      input.current?.focus();
    });

  const empty = chat.items.length === 0;

  return (
    <div className="page chat-page">
      <header className="page-head">
        {session ? (
          <>
            <div className="chat-title">
              {renaming !== undefined ? (
                // Enter 는 form 제출로 처리한다: 휴대폰 한글 키보드는 조합 중 Enter 를 keydown 으로 주지 않는다
                <form
                  className="rename-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveName(renaming);
                  }}
                >
                  <input
                    autoFocus
                    className="rename-input"
                    value={renaming}
                    placeholder="대화 이름"
                    enterKeyHint="done"
                    onKeyUp={submitOnEnterUp}
                    onChange={(e) => setRenaming(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !e.nativeEvent.isComposing) setRenaming(undefined);
                    }}
                    onBlur={() => saveName(renaming)}
                  />
                </form>
              ) : (
                <span className="chat-name">
                  <strong>{title}</strong>
                  <button className="icon-button" title="대화 이름 바꾸기 (F2)" onClick={() => setRenaming(title ?? "")}>
                    ✎
                  </button>
                </span>
              )}
              <FolderMenu
                className="chat-folder link-button muted small-text"
                label={`📁 ${session.cwd} ▾`}
                title="다른 폴더로 옮겨 이 대화를 이어 갑니다"
                disabled={chat.running}
                heading="이 대화를 이어 갈 폴더 (지금까지의 대화를 가져가고, 원래 대화는 남습니다)"
                recent={recent}
                home={home}
                exclude={session.cwd}
                onPick={onMoveTo}
                onBrowse={onMoveToPicked}
              />
            </div>
            <span className="spacer" />
            {/* Pi Desktop과 같은 검색 모델 선택기: 이름·ID·프로바이더·라벨로 찾고, 최근 사용, 프로바이더 안 rank 순 (Pi 1.9.0) */}
            <ModelPicker
              models={models}
              current={model}
              disabled={Boolean(lost)}
              onPick={(picked) => guard(() => agent.changeModel(picked.provider, picked.id))}
            />
            {kit === "missing" && <span className="badge bad">agent-kit 없음</span>}
            <SessionUsage stats={stats} />
            <button className="small" onClick={() => guard(agent.close)} title="이 대화의 Pi를 끝냅니다 (기록은 Pi 세션 폴더에 남음)">
              대화 닫기
            </button>
          </>
        ) : (
          <span className="muted">대화를 열면 Pi와 agent-kit 기능을 쓸 수 있습니다</span>
        )}
      </header>

      {empty ? (
        <div className="welcome">
          <h2>{session ? "무엇을 도와드릴까요?" : "새 대화를 시작하세요"}</h2>
          {!session && (
            <div className="row">
              <button className="primary" disabled={!connected || Boolean(agent.opening)} onClick={() => guard(() => onNewChat())}>
                {agent.opening ? "여는 중…" : "새 대화"}
              </button>
              <button disabled={!connected || Boolean(agent.opening)} onClick={() => guard(onNewChatInFolder)}>
                폴더를 골라 새 대화
              </button>
            </div>
          )}
          <p className="muted">이런 일을 할 수 있습니다. 누르면 입력창에 채워집니다.</p>
          <div className="examples">
            {EXAMPLES.map((example) => (
              <button key={example.title} className="example" disabled={!connected} onClick={() => useExample(example.prompt)}>
                <strong>{example.title}</strong>
                <span>{example.detail}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <ChatView items={chat.items} running={chat.running} onResend={setDraft} onQuote={(text) => setDraft((prev) => withQuote(prev, text))} actions={{}} />
      )}

      {lost && connected && (
        <div className="banner warn lost-banner">
          <span>
            {lost.reason === "missing" ? "Host Agent가 다시 시작되어(업데이트 등) 이 대화의 Pi 프로세스가 없습니다." : "이 대화의 Pi 프로세스가 종료되었습니다."}
            {lost.sessionFile ? " 같은 대화 기록으로 다시 열면 이어 갈 수 있습니다." : " 대화 기록 파일이 없어 같은 폴더의 새 대화로 열립니다."}
          </span>
          <button type="button" className="primary" disabled={Boolean(agent.opening)} onClick={() => guard(() => agent.reopenLost())}>
            {agent.opening ? "여는 중…" : "다시 열기"}
          </button>
        </div>
      )}
      <Widgets ui={ui} placement="aboveEditor" />
      <QueuePanel queue={chat.queue} onClear={clearQueue} />
      {lightbox.element}
      <div className="composer">
        <ComposerGrip {...gripProps} />
        {/* 입력 상자: 첨부·글 칸·버튼 줄을 한 테두리 안에 담는다 */}
        <div className="composer-box">
          {(images.length > 0 || attachNote) && (
            <div className="attach-tray">
              {images.map((image, i) => (
                <span key={i} className="attach-chip" title={image.name}>
                  <img
                    src={`data:${image.mimeType};base64,${image.data}`}
                    alt={image.name}
                    className="zoomable"
                    onClick={() => lightbox.open(images.map((im) => ({ src: `data:${im.mimeType};base64,${im.data}`, name: im.name })), i)}
                  />
                  <button className="icon-button" title="빼기" onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </span>
              ))}
              {attachNote && <span className="muted small-text">{attachNote}</span>}
            </div>
          )}
          {pasteBox && session && (
            <ImagePasteBox
              onFiles={(files) => {
                setPasteBox(false);
                addImageFiles(files);
              }}
              onClose={() => setPasteBox(false)}
            />
          )}
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            disabled={!live || !connected}
            placeholder={prediction ?? (session ? enterHint("메시지 입력 (Enter 전송, Shift+Enter 줄바꿈, 이미지는 붙여 넣기도 됩니다)") : "먼저 새 대화를 여세요")}
            className={prediction ? "has-prediction" : undefined}
          />
          {/* 아래 한 줄: 왼쪽은 첨부, 오른쪽은 보내기 (실행 중이면 끼어들기·끝나면 보내기·중단) */}
          <div className="composer-bar">
            <div className="composer-tools">
              <button
                className="tool-button"
                disabled={!live}
                title="파일 첨부 (이미지는 함께 보내고, 나머지는 경로를 적습니다)"
                aria-label="파일 첨부"
                onClick={() =>
                  guard(async () => {
                    await attach(await window.piAgent.pickFiles());
                  })
                }
              >
                📎
              </button>
              <button className="tool-button" disabled={!live} onClick={() => void pasteFromClipboard()} title="클립보드의 이미지 붙이기" aria-label="클립보드의 이미지 붙이기">
                📋
              </button>
              <button className="tool-button" disabled={!live} onClick={() => imageInput.current?.click()} title="이 기기에서 이미지·동영상 고르기 (동영상은 장면을 이미지로 뽑아 붙입니다)" aria-label="이 기기에서 이미지·동영상 고르기">
                🖼
              </button>
              <input
                ref={imageInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,video/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (files.length > 0) addImageFiles(files);
                }}
              />
            </div>
            {chat.running && (
              <span className="composer-hint">
                {touchTyping() ? "처리 중 · 보낼 말을 쓰면 끼어들기·끝나면 보내기 중 고를 수 있습니다" : "처리 중 · Enter 끝나면 보내기 · Alt+Enter 끼어들기"}
              </span>
            )}
            {prediction && (
              <NextPromptHint onAccept={acceptPrediction} onOff={() => setNextPromptOn(false)} offTitle="다음 입력 예측을 끕니다 (설정에서 다시 켭니다)" />
            )}
            <div className="composer-send">
              {chat.running ? (
                hasDraft && (
                  <>
                    <button onClick={() => submit("steer")} title={STEER_TITLE}>
                      끼어들기
                    </button>
                    <button className="primary" onClick={() => submit("followUp")} title={FOLLOW_UP_TITLE}>
                      끝나면 보내기
                    </button>
                  </>
                )
              ) : (
                <button className="primary" disabled={!live || !hasDraft} onClick={() => submit()}>
                  보내기
                </button>
              )}
              {chat.running && (
                <button className="danger" onClick={abort} title="작업을 멈춥니다. 대기 중인 메시지는 입력창으로 돌아옵니다">
                  ■ 중단
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      <Widgets ui={ui} placement="belowEditor" />
      <StatusLine ui={ui} />
    </div>
  );
}

/** 세션의 컨텍스트 사용량과 전체 토큰·비용 (Pi Desktop 상단 바와 같은 모양) */
function SessionUsage({ stats }: { stats: SessionStats | undefined }) {
  const usage = stats?.contextUsage;
  const percent = usage?.percent ?? null;
  const level = percent === null ? "unknown" : percent >= 85 ? "high" : percent >= 60 ? "mid" : "low";
  return (
    <span className="session-usage">
      <span
        className={`usage ${level}`}
        title={
          usage
            ? `컨텍스트 ${formatTokens(usage.tokens)} / ${formatTokens(usage.contextWindow)} 토큰` +
              (percent === null ? " (컴팩션 직후라 다음 응답 뒤에 갱신됩니다)" : "")
            : "사용량 정보 없음"
        }
      >
        <span className="usage-label">컨텍스트</span>
        <span className="usage-track">
          <span className="usage-fill" style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
        </span>
        <span className="usage-value">{formatPercent(percent)}</span>
      </span>
      <span
        className="cost"
        title={
          stats?.tokens
            ? `입력 ${formatTokens(stats.tokens.input)} · 출력 ${formatTokens(stats.tokens.output)} · ` +
              `캐시 읽기 ${formatTokens(stats.tokens.cacheRead)} · 캐시 쓰기 ${formatTokens(stats.tokens.cacheWrite)}`
            : undefined
        }
      >
        {formatTokens(stats?.tokens?.total)} 토큰 · {formatCost(stats?.cost)}
      </span>
    </span>
  );
}
