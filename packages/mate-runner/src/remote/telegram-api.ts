/**
 * 텔레그램 Bot API의 아주 작은 클라이언트 (https://core.telegram.org/bots/api).
 * PC에서 바깥으로만 연결한다(롱폴링). 공개 주소·포트를 열 필요가 없다.
 * 시험할 때는 PI_DESKTOP_MATE_TELEGRAM_API로 가짜 서버 주소를 준다.
 */
import type { ProxyAgent } from "undici";
import { describeFetchError } from "./proxy";

export const TELEGRAM_API_ENV = "PI_DESKTOP_MATE_TELEGRAM_API";
export const TELEGRAM_TOKEN_ENV = "PI_DESKTOP_MATE_TELEGRAM_TOKEN";

export interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string; first_name?: string; username?: string };
    text?: string;
    /** 답장한 메시지 (Mate 질문에 답장하면 그 질문의 답으로 본다) */
    reply_to_message?: { message_id: number };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id: number; chat: { id: number; type: string } };
  };
}

export class TelegramApi {
  private agent: { url: string; dispatcher: ProxyAgent } | undefined;

  constructor(
    private readonly token: string,
    private readonly base: string = process.env[TELEGRAM_API_ENV] || "https://api.telegram.org",
    /** 지금 쓸 프록시 주소 (없으면 바로 접속, remote/proxy.ts) */
    private readonly proxy: () => string | undefined = () => undefined,
  ) {}

  /**
   * 프록시를 거치면 undici의 fetch와 ProxyAgent를 쓴다 (전역 fetch에 다른 판의 dispatcher를 넘기면 맞지 않는다).
   * undici는 프록시를 쓸 때만 불러온다: 실행기 번들에는 들어 있지만, 이 모듈을 함께 읽는 앱(Electron main)에는 없어도 되게
   */
  private async send(url: string, init: RequestInit): Promise<Response> {
    const proxy = this.proxy();
    if (!proxy) return fetch(url, init);
    const undici = await import("undici");
    if (this.agent?.url !== proxy) {
      void this.agent?.dispatcher.close().catch(() => undefined);
      this.agent = { url: proxy, dispatcher: new undici.ProxyAgent(proxy) };
    }
    return undici.fetch(url, { ...(init as object), dispatcher: this.agent.dispatcher } as never) as unknown as Promise<Response>;
  }

  async call<T>(method: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await this.send(`${this.base}/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if ((error as Error).name === "AbortError") throw error;
      // "fetch failed"만으로는 차단·DNS·인증서를 가를 수 없어 원인을 붙인다 (토큰이 든 주소는 담지 않는다)
      throw new Error(describeFetchError(error));
    }
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!res.ok || !body.ok) throw new Error(`텔레그램 ${method} 실패: ${body.description ?? `HTTP ${res.status}`}`);
    return body.result as T;
  }

  getMe(): Promise<{ username: string }> {
    return this.call("getMe");
  }

  getUpdates(offset: number | undefined, timeoutSec: number, signal?: AbortSignal): Promise<TgUpdate[]> {
    return this.call("getUpdates", { ...(offset ? { offset } : {}), timeout: timeoutSec, allowed_updates: ["message", "callback_query"] }, signal);
  }

  sendMessage(chatId: number, text: string, buttons?: Array<Array<{ text: string; callback_data: string }>>): Promise<{ message_id: number }> {
    return this.call("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(buttons && buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }

  editButtons(chatId: number, messageId: number, buttons: Array<Array<{ text: string; callback_data: string }>>): Promise<unknown> {
    return this.call("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: buttons } });
  }

  /** "입력 중…" 표시 (몇 초 동안) */
  typing(chatId: number): Promise<unknown> {
    return this.call("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  answerCallback(id: string, text?: string): Promise<unknown> {
    return this.call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
  }
}
