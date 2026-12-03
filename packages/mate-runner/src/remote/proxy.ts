import type { TelegramConfig } from "../types";

/**
 * 텔레그램에 접속할 프록시 (회사망처럼 프록시를 거쳐야 바깥에 나가는 곳).
 * - auto: HTTPS_PROXY·ALL_PROXY 환경 변수 → PC의 프록시 설정(Electron이 알아내 앱이 실행기에 알려 줌) 순. NO_PROXY에 있으면 쓰지 않는다
 * - none: 바로 접속
 * - manual: 설정에 적은 주소
 * 프록시가 텔레그램을 막으면 이것으로도 접속할 수 없다 (그때는 휴대폰 연결을 끄면 된다).
 */

export const TELEGRAM_HOST = "api.telegram.org";

export function resolveProxy(
  telegram: Pick<TelegramConfig, "proxyMode" | "proxy">,
  env: NodeJS.ProcessEnv = process.env,
  systemProxy?: string,
  host: string = TELEGRAM_HOST,
): string | undefined {
  if (telegram.proxyMode === "none") return undefined;
  // 이 PC 안의 주소(시험용 가짜 서버 등)는 프록시를 거치지 않는다
  if (/^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host)) return undefined;
  if (telegram.proxyMode === "manual") return telegram.proxy || undefined;
  if (noProxy(env.NO_PROXY ?? env.no_proxy ?? "", host)) return undefined;
  const fromEnv = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy;
  if (fromEnv && /^https?:\/\//i.test(fromEnv)) return fromEnv;
  return systemProxy || undefined;
}

function noProxy(list: string, host: string): boolean {
  return list
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => entry === "*" || host === entry.replace(/^\./, "") || host.endsWith(entry.startsWith(".") ? entry : `.${entry}`));
}

/**
 * Electron session.resolveProxy의 결과("PROXY host:port; DIRECT", "HTTPS host:port", "DIRECT")에서 처음 쓸 프록시 주소.
 * SOCKS는 지원하지 않으므로 건너뛴다. 바로 접속이면 undefined
 */
export function parseResolvedProxy(result: string): string | undefined {
  for (const part of result.split(";")) {
    const m = /^\s*(PROXY|HTTPS)\s+([^\s;]+)\s*$/i.exec(part);
    if (m) return `${m[1]!.toUpperCase() === "HTTPS" ? "https" : "http"}://${m[2]}`;
  }
  return undefined;
}

/** 화면·기록에 보일 프록시 주소 (계정·비밀번호는 가린다) */
export function maskProxy(url: string | undefined): string | undefined {
  return url?.replace(/^(https?:\/\/)[^@/]+@/i, "$1***@");
}

/**
 * 연속으로 실패한 횟수에 따른 다음 재시도까지의 시간: 처음엔 빠르게(5초부터 두 배씩 2분까지),
 * 다섯 번이 넘으면 막힌 네트워크로 보고 15분, 열 번이 넘으면 30분마다 (로그·보안 장비 기록이 쌓이지 않게)
 */
export function retryDelayMs(failures: number): number {
  if (failures <= 0) return 0;
  if (failures > 10) return 30 * 60_000;
  if (failures > 5) return 15 * 60_000;
  return Math.min(5_000 * 2 ** (failures - 1), 120_000);
}

/** fetch 실패의 실제 원인 (fetch failed만으로는 차단·이름 찾기·인증서 문제를 가를 수 없다) */
export function describeFetchError(error: unknown): string {
  const e = error as Error & { cause?: { code?: string; message?: string } };
  const cause = e?.cause;
  const code = cause?.code ?? (cause?.message && cause.message !== e.message ? cause.message : undefined);
  const base = e?.message ?? String(error);
  if (!code) return base;
  const hint: Record<string, string> = {
    ENOTFOUND: "주소를 찾지 못함 (DNS 차단 또는 오프라인)",
    EAI_AGAIN: "주소를 찾지 못함 (DNS)",
    ECONNREFUSED: "연결 거부",
    ECONNRESET: "연결이 끊김 (방화벽 차단일 수 있음)",
    ETIMEDOUT: "시간 초과 (방화벽 차단일 수 있음)",
    UND_ERR_CONNECT_TIMEOUT: "연결 시간 초과 (방화벽 차단일 수 있음)",
    SELF_SIGNED_CERT_IN_CHAIN: "회사 인증서 (TLS 가로채기)",
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "회사 인증서 (TLS 가로채기)",
  };
  return `${base} (${code}${hint[code] ? `: ${hint[code]}` : ""})`;
}
