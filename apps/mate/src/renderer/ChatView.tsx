import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import { MarkdownText } from "./MarkdownText";
import type { ChatImage, ChatLine, InboxView, Overview } from "../shared/api";
import type { Act } from "./App";
import { InboxCard } from "./InboxPanel";
import { costLabel, formatTokens, mateNextPromptTranscript, relativeTime } from "./mate-view";
import { useNextPromptEnabled, usePrediction } from "../../../desktop/src/renderer/next-prompt";
import { fillPrediction, NextPromptHint, predictionKey } from "../../../desktop/src/renderer/NextPromptHint";
import { canReadClipboard, enterHint, isSendKey, readBase64, readClipboardImages, transferFiles, useDraftImages, useSharedImages, isWebClient } from "./clipboard-images";
import { ImagePasteBox } from "./ImagePasteBox";
import { ChatNavigator } from "./ChatNavigator";
import { QuoteAsk } from "./QuoteAsk";
import { withQuote } from "./quote-text";
import { useLightbox } from "./ImageLightbox";
import { isVideoFile, VIDEO_FRAMES, videoFrames, videoNote, withVideoNote } from "./video-frames";
import { ComposerGrip, useComposerSize } from "./composer-size";
import { useDraftText } from "./draft-text";

/** 한 번에 보낼 수 있는 이미지 (실행기와 같은 한도) */
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** 입력창이 "/"로 시작하면 보여 줄 명령 */
const COMMANDS: Array<[string, string]> = [
  ["/status", "실행기·오늘 실행·새 제안"],
  ["/inbox", "새 제안 목록"],
  ["/duties", "임무 목록"],
  ["/folders", "지시할 수 있는 폴더"],
  ["/run ", "임무를 지금 실행"],
  ["/ask ", "[폴더] 지시 — 읽기만 하며 살펴보기"],
  ["/fix ", "[폴더] 지시 — 별도 작업 공간에서 고치기"],
  ["/new", "새 대화 시작"],
  ["/help", "도움말"],
];

type Entry = { kind: "line"; at: number; line: ChatLine } | { kind: "item"; at: number; item: InboxView };

/**
 * Mate와의 대화 (설계 DESIGN-MATE.md §13).
 * 대화 기록과 새 제안을 시간 순서로 함께 보여 준다. Mate의 질문에는 선택지 버튼으로 답한다.
 * "/"로 시작하면 명령, 그 밖에는 그냥 말로 묻거나 시킨다. 휴대폰(텔레그램)에서 나눈 대화도 함께 보인다.
 */
export function ChatView({ overview, now, act }: { overview: Overview; now: number; act: Act }) {
  const { chat } = overview;
  // 이미지 장수·크기 한도는 실행기 설정을 따른다 (chat.maxImages·maxImageMb, DESIGN-APPS.md §7). 받기 전에는 기본값
  const [imageLimits, setImageLimits] = useState({ count: 4, mb: 5 });
  useEffect(() => {
    void window.mate.tunablesList().then(
      (items) => {
        const value = (id: string, fallback: number) => Number(items.find((i) => i.id === id)?.value ?? fallback);
        setImageLimits({ count: value("chat.maxImages", 4), mb: value("chat.maxImageMb", 5) });
      },
      () => undefined,
    );
  }, []);
  // 쓰던 글은 보관해, 다른 화면에 갔다 와도 남긴다
  const [text, setText] = useDraftText("pi-mate.draft.chat");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { gripProps } = useComposerSize(inputRef, text, "pi-mate:composer-height");
  const [answerTo, setAnswerTo] = useState<ChatLine>();
  const [sending, setSending] = useState(false);
  const [images, setImages] = useState<ChatImage[]>([]);
  // 붙여 둔 이미지를 보관해, 화면이 새로 열려도(휴대폰 공유 등) 남긴다
  useDraftImages("mate", images, setImages);
  const [imageNote, setImageNote] = useState<string>();
  const bottom = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const [pasteBox, setPasteBox] = useState(false);

  // 다음 입력 예측: Mate가 답하고 나면 비어 있는 입력창에 흐린 글로 (기본 켬, 입력창 아래 "끄기"나 설정에서 바꾼다)
  const [nextPromptOn, setNextPromptOn] = useNextPromptEnabled();
  const [nextPrompt, dismissNextPrompt] = usePrediction({
    request: (params) => window.mate.nextPrompt(params),
    scope: "mate",
    running: sending || Boolean(chat.busy),
    build: () => mateNextPromptTranscript(chat.lines, Date.now()),
    model: overview.config.model || undefined,
    active: nextPromptOn,
  });
  const prediction = !sending && !chat.busy && !answerTo && text === "" && images.length === 0 && nextPrompt ? nextPrompt : undefined;
  const acceptPrediction = () => prediction && fillPrediction(prediction, setText, inputRef, dismissNextPrompt);

  const answered = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of chat.lines) if (l.answerTo) map.set(l.answerTo, l.kind === "expire" ? "답하지 않고 넘어갔어요" : l.text);
    return map;
  }, [chat.lines]);

  // 대화 줄 + 아직 처리하지 않은 제안을 시간 순서로 (제안은 대화 기록이 시작된 뒤 것만, 없으면 최근 7일)
  const entries = useMemo<Entry[]>(() => {
    const since = chat.lines[0]?.at ?? now - 7 * 24 * 3_600_000;
    const items = overview.inbox.filter((i) => !i.status && i.createdAt >= since).map((item): Entry => ({ kind: "item", at: item.createdAt, item }));
    // 넘어간 질문을 닫는 표시 줄은 그리지 않는다 (질문 카드에 "답하지 않고 넘어갔어요"로 보인다)
    const lines = chat.lines.filter((line) => line.kind !== "expire").map((line): Entry => ({ kind: "line", at: line.at, line }));
    return [...lines, ...items].sort((a, b) => a.at - b.at);
  }, [chat.lines, overview.inbox, now]);

  const last = entries.at(-1);
  const lastKey = last ? (last.kind === "line" ? last.line.id : last.item.id) : "";
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [lastKey, chat.busy]);

  /** 입력창의 말을 보낸다. 선택지 버튼(withImages=false)은 붙인 이미지를 남겨 둔다 */
  const send = async (value: string, to?: string, withImages = false) => {
    const t = value.trim();
    const attached = withImages ? images : [];
    if ((!t && attached.length === 0) || sending) return;
    setSending(true);
    dismissNextPrompt();
    const ok = await act(() => window.mate.chatSend(t, to, attached.length > 0 ? attached : undefined));
    setSending(false);
    if (ok) {
      setText("");
      setAnswerTo(undefined);
      if (withImages) {
        setImages([]);
        setImageNote(undefined);
      }
    }
  };

  const lightbox = useLightbox();

  /** 붙여넣기·클립보드·고르기로 받은 이미지 파일을 붙인다. 동영상은 장면을 뽑아 이미지로 붙인다 (모델은 동영상을 받지 않는다) */
  const addImageFiles = async (files: File[]) => {
    const notes: string[] = [];
    const added: ChatImage[] = [];
    for (const file of files) {
      const name = file.name || "붙여 넣은 이미지";
      if (isVideoFile(file)) {
        const room = imageLimits.count - images.length - added.length;
        if (room <= 0) {
          notes.push(`이미지는 한 번에 ${imageLimits.count}장까지라 ${name}의 장면을 넣지 못했어요`);
          continue;
        }
        setImageNote(`${name}에서 장면을 뽑는 중…`);
        try {
          const { duration, frames } = await videoFrames(file, Math.min(VIDEO_FRAMES, room));
          for (const f of frames) added.push({ name: f.name, mimeType: f.mimeType, data: f.data });
          setText((prev) => withVideoNote(prev, videoNote(name, duration, frames)));
        } catch (error) {
          notes.push(`${name}: ${(error as Error).message}`);
        }
        continue;
      }
      if (!IMAGE_TYPES.includes(file.type)) notes.push(`${name}: PNG·JPEG·GIF·WebP 이미지만 붙일 수 있어요`);
      else if (file.size > imageLimits.mb * 1024 * 1024) notes.push(`${name}: ${imageLimits.mb}MB보다 커요`);
      else if (images.length + added.length >= imageLimits.count) notes.push(`이미지는 한 번에 ${imageLimits.count}장까지예요`);
      else {
        try {
          added.push({ name, mimeType: file.type, data: await readBase64(file) });
        } catch {
          notes.push(`${name}: 읽지 못했어요`);
        }
      }
    }
    if (added.length > 0) setImages((prev) => [...prev, ...added].slice(0, imageLimits.count));
    setImageNote(notes.length > 0 ? [...new Set(notes)].join("\n") : undefined);
  };

  // 휴대폰 웹앱으로 공유한 이미지(스크린샷 등)를 붙인다
  useSharedImages((files) => void addImageFiles(files));

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = transferFiles(e.clipboardData).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return; // 글 붙여넣기는 그대로
    e.preventDefault();
    void addImageFiles(files);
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
        if (files.length === 0) return setImageNote("클립보드에 이미지가 없어요");
        await addImageFiles(files);
      } catch (error) {
        setImageNote((error as Error).message);
      }
      return;
    }
    setPasteBox(true);
    if (!canReadClipboard()) return;
    const files = await readClipboardImages().catch(() => []);
    if (files.length === 0) return;
    setPasteBox(false);
    await addImageFiles(files);
  };

  const hints = text.startsWith("/") && !text.includes("\n") ? COMMANDS.filter(([c]) => c.trim().startsWith(text.trim().split(" ")[0]!)) : [];

  return (
    <section className="chat">
      <div className="chat-log" ref={log}>
        {entries.length === 0 && (
          <div className="empty chat-empty">
            <p>Mate에게 무엇이든 물어보거나 시켜 보세요.</p>
            <p className="muted">예: “오늘 뭐 했어?”, “pi-desktop CI 왜 깨졌는지 살펴봐 줘”, “매일 아침 9시에 의존성 점검하는 임무 만들어 줘”</p>
            <p className="muted">관찰 중에 Mate가 묻고 싶은 것이 생기면 여기에 질문이 옵니다. 명령은 /로 시작합니다.</p>
          </div>
        )}
        {entries.map((e) =>
          e.kind === "item" ? (
            <ul key={e.item.id} className="chat-item">
              <InboxCard item={e.item} now={now} act={act} />
            </ul>
          ) : (
            <ChatBubble
              key={e.line.id}
              line={e.line}
              now={now}
              answer={answered.get(e.line.id)}
              onOption={(option) => void send(option, e.line.id)}
              onAnswer={() => setAnswerTo(e.line)}
              disabled={sending}
            />
          ),
        )}
        {chat.busy && <div className="chat-busy muted">Mate가 답을 쓰는 중…{chat.busy.source === "telegram" ? " (휴대폰 대화)" : ""}</div>}
        {chat.pending > 0 && !chat.busy && <div className="chat-busy muted">맡긴 일 {chat.pending}건이 끝나면 결과를 알려 드릴게요.</div>}
        <div ref={bottom} />
        <ChatNavigator scroller={log} turnSelector=".bubble.user" textSelector=".bubble-text" />
        {lightbox.element}
        <QuoteAsk root={log} onQuote={(quoted) => setText((prev) => withQuote(prev, quoted))} />
      </div>
      <div className="chat-input">
        {answerTo && (
          <div className="chat-answering">
            <span className="muted">질문에 답하는 중: {answerTo.text.slice(0, 80)}</span>
            <button className="link" onClick={() => setAnswerTo(undefined)}>
              취소
            </button>
          </div>
        )}
        {hints.length > 0 && (
          <ul className="chat-hints">
            {hints.map(([c, d]) => (
              <li key={c}>
                <button className="link" onClick={() => setText(c)}>
                  {c.trim()}
                </button>
                <span className="muted"> {d}</span>
              </li>
            ))}
          </ul>
        )}
        {(images.length > 0 || imageNote) && (
          <div className="chat-images">
            {images.map((image, i) => (
              <span key={i} className="chat-image" title={image.name}>
                <img
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={image.name}
                  className="zoomable"
                  onClick={() => lightbox.open(images.map((im) => ({ src: `data:${im.mimeType};base64,${im.data}`, name: im.name })), i)}
                />
                <button className="link" title="빼기" aria-label={`${image.name} 빼기`} onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
            {imageNote && <span className="muted small-text">{imageNote}</span>}
          </div>
        )}
        {pasteBox && (
          <ImagePasteBox
            onFiles={(files) => {
              setPasteBox(false);
              void addImageFiles(files);
            }}
            onClose={() => setPasteBox(false)}
          />
        )}
        <ComposerGrip {...gripProps} />
        {/* 입력 상자: 글 칸 아래 한 줄에 왼쪽 첨부·대화 정리, 오른쪽 보내기 (Pi Desktop·Agent와 같은 모양) */}
        <div className="composer-box">
          <textarea
            ref={inputRef}
            value={text}
            rows={2}
            placeholder={prediction ?? (answerTo ? "답을 쓰세요" : enterHint("Mate에게 말하기 (Enter 보내기, Shift+Enter 줄바꿈, /로 명령)"))}
            className={prediction ? "has-prediction" : undefined}
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (predictionKey(e, prediction, acceptPrediction, dismissNextPrompt)) return;
              // PC는 Enter로 보내고, 휴대폰은 Enter가 줄바꿈이다 (보내기 버튼·Ctrl+Enter로 보낸다)
              if (isSendKey(e.nativeEvent)) {
                e.preventDefault();
                void send(text, answerTo?.id, true);
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-tools">
              <button className="tool-button" disabled={sending} onClick={() => void pasteFromClipboard()} title="클립보드의 이미지 붙이기" aria-label="클립보드의 이미지 붙이기">
                📋
              </button>
              <button className="tool-button" disabled={sending} onClick={() => imageInput.current?.click()} title="이미지·동영상 고르기 (동영상은 장면을 이미지로 뽑아 붙입니다)" aria-label="이미지·동영상 고르기">
                🖼
              </button>
              <input
                ref={imageInput}
                type="file"
                accept={[...IMAGE_TYPES, "video/*"].join(",")}
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (files.length > 0) void addImageFiles(files);
                }}
              />
              <span className="tool-sep" aria-hidden="true" />
              <button className="tool-button" title="앞의 대화를 잊고 새로 시작합니다" disabled={sending} onClick={() => void send("/new")}>
                새 대화
              </button>
              <button
                className="tool-button"
                title="지금까지의 대화 기록을 휴지통으로 옮깁니다 (휴지통 탭에서 되살릴 수 있음)"
                disabled={sending || overview.chat.lines.length === 0}
                onClick={() => {
                  if (confirm("대화 기록을 지울까요? 휴지통으로 옮겨져 되살릴 수 있고, 다음 말부터 새 대화가 됩니다.")) void act(() => window.mate.clearChat());
                }}
              >
                기록 지우기
              </button>
            </div>
            {prediction && (
              <NextPromptHint onAccept={acceptPrediction} onOff={() => setNextPromptOn(false)} offTitle="다음 입력 예측을 끕니다 (설정에서 다시 켭니다)" />
            )}
            <div className="composer-send">
              <button className="primary" disabled={(!text.trim() && images.length === 0) || sending} onClick={() => void send(text, answerTo?.id, true)}>
                보내기
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ChatBubble({
  line,
  now,
  answer,
  onOption,
  onAnswer,
  disabled,
}: {
  line: ChatLine;
  now: number;
  answer: string | undefined;
  onOption: (option: string) => void;
  onAnswer: () => void;
  disabled: boolean;
}) {
  if (line.kind === "divider") return <div className="chat-divider muted">새 대화 · {relativeTime(line.at, now)}</div>;
  const phone = line.source === "telegram" ? " · 휴대폰" : "";
  if (line.role === "user") {
    return (
      <div className="bubble user">
        <div className="bubble-text">{line.text}</div>
        <div className="bubble-meta muted">
          {line.images ? `🖼 이미지 ${line.images}장 · ` : ""}
          {line.answerTo ? "질문에 답함 · " : ""}
          {relativeTime(line.at, now)}
          {phone}
        </div>
      </div>
    );
  }
  return (
    <div className={`bubble mate kind-${line.kind ?? "reply"}`}>
      {line.kind === "question" && <div className="bubble-label">Mate의 질문</div>}
      <div className="bubble-text markdown">
        <MarkdownText>{line.text}</MarkdownText>
      </div>
      {line.kind === "question" &&
        (answer !== undefined ? (
          <div className="muted small-text">답: {answer}</div>
        ) : (
          <div className="card-actions">
            {line.options?.map((o) => (
              <button key={o} className="small" disabled={disabled} onClick={() => onOption(o)}>
                {o}
              </button>
            ))}
            <button className="small link" onClick={onAnswer}>
              직접 답하기
            </button>
          </div>
        ))}
      <div className="bubble-meta muted">
        {line.cwd ? `${line.cwd} · ` : ""}
        {relativeTime(line.at, now)}
        {line.usage ? ` · 토큰 ${formatTokens(line.usage.tokens)}${line.usage.costUsd > 0 ? ` · ${costLabel(line.usage.costUsd)}` : ""}` : ""}
        {phone}
      </div>
    </div>
  );
}
