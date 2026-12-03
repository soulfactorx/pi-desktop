/**
 * 원격 웹 접속 (설계 DESIGN.md §5.12). PC 앱이 휴대폰 웹(pi-web) 서버를 함께 띄워, 휴대폰·다른 PC의 브라우저로
 * 이 PC의 Pi·Agent·Mate를 그대로 쓰게 한다. 텔레그램 없이 브라우저만으로 쓰는 길이다.
 * main(remote-web.ts)과 화면(RemoteWebDialog.tsx)이 함께 쓴다. node 모듈을 import하지 않는다.
 */

/** 어디서 접속을 받나. local: 이 PC 안에서만(시험용), network: 같은 네트워크·Tailscale의 다른 기기에서도 */
export type RemoteWebScope = "local" | "network";

export interface RemoteWebConfig {
  /** 켜 두면 앱을 켤 때 서버도 함께 켠다 */
  enabled: boolean;
  scope: RemoteWebScope;
  port: number;
}

export const DEFAULT_REMOTE_WEB: RemoteWebConfig = { enabled: false, scope: "network", port: 8787 };

export type RemoteWebAddressKind = "local" | "tailscale" | "lan" | "other";

export interface RemoteWebAddress {
  kind: RemoteWebAddressKind;
  /** 토큰이 든 접속 주소 (#token=…) */
  url: string;
  /** 주소창에 보일 부분 (토큰을 뺀 것) */
  display: string;
}

export interface RemoteWebState {
  /** 이 앱에서 쓸 수 있는가 (웹 버전·묶음이 없는 개발 빌드는 아니다) */
  available: boolean;
  /** 쓸 수 없는 까닭 */
  reason?: string;
  config: RemoteWebConfig;
  status: "off" | "starting" | "on" | "error";
  error?: string;
  addresses: RemoteWebAddress[];
  /** 서버가 켜진 때 (ms) */
  since?: number;
  /** 서버가 남긴 마지막 몇 줄 (문제를 찾을 때) */
  log: string[];
}

export const REMOTE_WEB_KIND_LABEL: Record<RemoteWebAddressKind, string> = {
  tailscale: "Tailscale (밖에서도)",
  lan: "같은 네트워크 (와이파이·사내망)",
  other: "다른 주소",
  local: "이 PC에서만",
};

export function normalizeRemoteWebConfig(raw: unknown): RemoteWebConfig {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const port = Number(value.port);
  return {
    enabled: value.enabled === true,
    scope: value.scope === "local" ? "local" : "network",
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_REMOTE_WEB.port,
  };
}

/** 주소의 IPv4가 어떤 망인가. Tailscale은 100.64.0.0/10(CGNAT 대역)을 쓴다 */
export function addressKind(host: string): RemoteWebAddressKind {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (name === "localhost" || name === "::1" || /^127\./.test(name)) return "local";
  if (name.endsWith(".ts.net")) return "tailscale";
  const parts = name.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return "other";
  const [a, b] = parts as [number, number, number, number];
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "lan";
  return "other";
}

const KIND_ORDER: Record<RemoteWebAddressKind, number> = { tailscale: 0, lan: 1, other: 2, local: 3 };

/** 서버가 알린 주소들(토큰이 든 url)을 망 종류로 나누고, 다른 기기에서 쓸 주소를 앞에 둔다 */
export function remoteWebAddresses(urls: readonly string[]): RemoteWebAddress[] {
  const seen = new Set<string>();
  const list: RemoteWebAddress[] = [];
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    const display = `${parsed.protocol}//${parsed.host}/`;
    if (seen.has(display)) continue;
    seen.add(display);
    list.push({ kind: addressKind(parsed.hostname), url, display });
  }
  return list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}
