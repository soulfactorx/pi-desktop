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
