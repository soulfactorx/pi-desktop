/**
 * 사내망처럼 TLS를 가로채는 망에서는 회사 인증서가 OS 인증서 저장소에만 있다. Node는 기본으로 자기 인증서 목록만
 * 믿으므로 Pi의 fetch(예: `pi update`의 최신 버전 확인, LLM 요청)가 SELF_SIGNED_CERT_IN_CHAIN으로 실패한다.
 * Pi를 띄우는 node에 `--use-system-ca`(Node 22.15·23.8~)를 주어 OS 저장소의 인증서도 믿게 한다.
 *
 * - 환경 변수(NODE_OPTIONS)가 아니라 node 실행 인자로 준다. Pi가 띄우는 명령(bash 툴의 다른 버전 node 등)으로
 *   번지지 않게 하기 위해서다 (옛 node는 모르는 옵션이면 시작하지 않는다).
 * - 데몬 자신의 node로 Pi를 띄울 때는 그 버전을 보고 판단한다. Electron을 node로 쓰면 주지 않는다.
 *   관리형 설치의 node(pi-node)는 Pi가 요구하는 22.19 이상이다.
 * - 사용자가 이미 CA 옵션을 정했거나(NODE_OPTIONS의 --use-*-ca) PI_DESKTOP_NO_SYSTEM_CA=1이면 주지 않는다.
 */
export function systemCaArgs(
  nodePath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  self: { execPath: string; versions: NodeJS.ProcessVersions } = process,
): string[] {
  if (env.PI_DESKTOP_NO_SYSTEM_CA) return [];
  if (/--use-(system|openssl|bundled)-ca\b/.test(env.NODE_OPTIONS ?? "")) return [];
  const usesSelf = !nodePath || nodePath === self.execPath;
  if (usesSelf && (self.versions.electron || !supportsSystemCa(self.versions.node))) return [];
  return ["--use-system-ca"];
}

/** --use-system-ca가 있는 Node인가 (22.15 이상의 22, 23.8 이상, 24~) */
export function supportsSystemCa(version: string | undefined): boolean {
  const [major = 0, minor = 0] = (version ?? "").split(".").map((n) => Number(n) || 0);
  if (major >= 24) return true;
  if (major === 23) return minor >= 8;
  if (major === 22) return minor >= 15;
  return false;
}

interface TlsCa {
  getCACertificates?: (type?: "default" | "system" | "bundled" | "extra") => string[];
  setDefaultCACertificates?: (certs: string[]) => void;
}

/**
 * 데몬이 시작할 때 부른다. `--use-system-ca`를 줄 수 없는 경우(데몬이 Electron을 node로 쓰거나, Pi를 띄우는 node가 옛 버전)에도
 * 사내망 인증서를 믿게 하는 두 번째 길이다.
 * - OS 저장소의 인증서를 PEM 파일로 내보내 NODE_EXTRA_CA_CERTS로 둔다. 데몬이 띄우는 Pi·npm(모든 node 버전)이 이어받는다
 * - 데몬 자신의 요청(모델 목록·버전 확인 등)도 그 인증서를 믿게 한다 (setDefaultCACertificates가 있는 node)
 * 사용자가 NODE_EXTRA_CA_CERTS를 이미 정했거나 PI_DESKTOP_NO_SYSTEM_CA=1이면 아무것도 하지 않는다. 내보낸 파일 경로를 돌려준다.
 * 인증서는 공개 정보라 파일에 써도 된다.
 */
export function exportSystemCa(env: NodeJS.ProcessEnv, tls: TlsCa, write: (pem: string) => string): string | undefined {
  if (env.PI_DESKTOP_NO_SYSTEM_CA || env.NODE_EXTRA_CA_CERTS) return undefined;
  if (typeof tls.getCACertificates !== "function") return undefined;
  let system: string[];
  try {
    system = tls.getCACertificates("system");
  } catch {
    return undefined;
  }
  if (!system.length) return undefined;
  if (typeof tls.setDefaultCACertificates === "function") {
    try {
      tls.setDefaultCACertificates([...new Set([...tls.getCACertificates("default"), ...system])]);
    } catch {
      // 데몬 자신의 요청은 못 바꿔도 Pi에 넘기는 파일은 쓴다
    }
  }
  try {
    const file = write(`${system.join("\n")}\n`);
    env.NODE_EXTRA_CA_CERTS = file;
    return file;
  } catch {
    return undefined;
  }
}
