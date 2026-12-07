import { open, readdir, readFile, readlink, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import type { Exec } from "../watchers";
import type { DiskSnapshot, FailedUnit } from "./types";

/**
 * 시스템 관찰의 수집기 (설계 DESIGN-MATE.md §10.1). 모델이 아니라 정해진 읽기 명령만 쓴다.
 * 결과는 그대로 남기지 않고 watch.ts가 요약·가림을 거쳐 남긴다.
 */

export type Platform = "win32" | "linux" | "darwin" | "unsupported";

/** 시스템 관찰을 쓸 수 있는 곳 (휴대폰 Termux는 시스템 로그·프로그램 목록을 볼 수 없다) */
export function systemPlatform(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): Platform {
  if (env.PREFIX?.includes("com.termux") || platform === "android") return "unsupported";
  return platform === "win32" || platform === "linux" || platform === "darwin" ? platform : "unsupported";
}

/** 오류 로그 한 줄 (가리기 전) */
export interface RawEvent {
  source: string;
  id: string;
  level: "critical" | "error";
  at: number;
  message: string;
  /** 여러 줄 원문 (Windows 이벤트의 전체 메시지). 가리기 전 */
  detail?: string;
}

export interface HealthReading {
  events: RawEvent[];
  failed: Array<Pick<FailedUnit, "name" | "kind">>;
  /** 읽지 못한 이유 */
  problem?: string;
}

const PS_PREFIX = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='SilentlyContinue';";

function powershell(exec: Exec, script: string, cwd: string) {
  return exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS_PREFIX + script], cwd);
}

/** Windows: 시스템·응용 프로그램 로그의 위험·오류, 실패한 예약 작업(사용자가 만든 것) */
export function windowsHealthScript(sinceMs: number): string {
  return [
    `$s=[DateTimeOffset]::FromUnixTimeMilliseconds(${Math.floor(sinceMs)}).LocalDateTime;`,
    "$e=@(Get-WinEvent -FilterHashtable @{LogName=@('System','Application');Level=@(1,2);StartTime=$s} -MaxEvents 300 | ForEach-Object {",
    "[pscustomobject]@{p=$_.ProviderName;i=$_.Id;l=$_.Level;t=$_.TimeCreated.ToUniversalTime().ToString('o');m=(($_.Message -split \"`n\")[0]);d=$(if ($_.Message) { $_.Message.Substring(0,[Math]::Min(2000,$_.Message.Length)) })} });",
    "$t=@(Get-ScheduledTask -TaskPath '\\' | Where-Object {$_.State -ne 'Disabled'} | ForEach-Object { $i=$_ | Get-ScheduledTaskInfo;",
    "if ($i.LastTaskResult -ne 0 -and $i.LastTaskResult -ne 267009 -and $i.LastTaskResult -ne 267011 -and $i.LastRunTime -gt (Get-Date).AddDays(-7)) { $_.TaskName } });",
    "[pscustomobject]@{events=$e;tasks=$t} | ConvertTo-Json -Compress -Depth 3",
  ].join("");
}

export function parseWindowsHealth(stdout: string): HealthReading {
  const text = stdout.trim();
  if (!text) return { events: [], failed: [] };
  const raw = JSON.parse(text) as { events?: unknown; tasks?: unknown };
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : v ? [v as T] : []);
  const events = list<{ p?: string; i?: number; l?: number; t?: string; m?: string; d?: string }>(raw.events).flatMap((e) => {
    const at = Date.parse(e.t ?? "");
    if (!e.p || !Number.isFinite(at)) return [];
    return [{ source: e.p, id: String(e.i ?? 0), level: e.l === 1 ? ("critical" as const) : ("error" as const), at, message: e.m ?? "", ...(e.d && e.d.trim() !== (e.m ?? "").trim() ? { detail: e.d } : {}) }];
  });
  const failed = list<string>(raw.tasks)
    .filter((n) => typeof n === "string" && n.trim())
    .map((name) => ({ name, kind: "task" as const }));
  return { events, failed };
}

/** Linux: journalctl JSON 줄 (오류 이상) */
export function parseJournal(stdout: string): RawEvent[] {
  const out: RawEvent[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Record<string, unknown>;
      const priority = Number(e.PRIORITY ?? 3);
      const source = String(e._SYSTEMD_UNIT ?? e.SYSLOG_IDENTIFIER ?? e._COMM ?? "system");
      const message = Array.isArray(e.MESSAGE) ? Buffer.from(e.MESSAGE as number[]).toString("utf8") : String(e.MESSAGE ?? "");
      const at = Math.floor(Number(e.__REALTIME_TIMESTAMP ?? 0) / 1000);
      if (!Number.isFinite(at) || at <= 0) continue;
      out.push({ source, id: priority <= 2 ? "crit" : "err", level: priority <= 2 ? "critical" : "error", at, message });
    } catch {
      // 한 줄이 깨져도 나머지는 읽는다
    }
  }
  return out;
}

/** systemctl --failed --no-legend --plain 출력의 유닛 이름 */
export function parseFailedUnits(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((l) => l.trim().replace(/^●\s*/, "").split(/\s+/)[0] ?? "")
    .filter((n) => /^[\w@.:-]+\.(service|timer|mount|socket|path|target)$/.test(n));
}

/** macOS 진단 보고서 폴더 (사용자 것과 시스템 것). 크래시·커널 패닉·멈춤이 파일로 남는다 */
export function macReportDirs(home = homedir()): string[] {
  return [join(home, "Library", "Logs", "DiagnosticReports"), "/Library/Logs/DiagnosticReports"];
}

/** .ips 머리줄의 bug_type → 종류. 그 밖(분석·스택샷 등)은 보지 않는다 */
const MAC_BUG_TYPES: Record<string, { id: string; level: RawEvent["level"] }> = {
  "109": { id: "crash", level: "error" },
  "309": { id: "crash", level: "error" },
  "210": { id: "panic", level: "critical" },
  "298": { id: "hang", level: "error" },
};

/** 옛 형식 파일의 확장자 → 종류 */
const MAC_EXTENSIONS: Record<string, { id: string; level: RawEvent["level"] }> = {
  ".crash": { id: "crash", level: "error" },
  ".panic": { id: "panic", level: "critical" },
  ".hang": { id: "hang", level: "error" },
  ".spin": { id: "hang", level: "error" },
};

const MAC_KIND_LABEL: Record<string, string> = { crash: "비정상 종료", panic: "커널 패닉", hang: "응답 없음" };

/**
 * macOS 진단 보고서 하나를 읽는다. 파일 이름은 "<프로그램>-<날짜>.ips" 꼴이고,
 * .ips는 첫 줄이 머리(JSON: app_name·bug_type·timestamp), 그 뒤가 본문(JSON)이다.
 * 본문은 클 수 있어 앞부분만 받아 예외 종류만 꺼낸다.
 */
export function parseMacReport(fileName: string, head: string, mtimeMs: number): RawEvent | undefined {
  const ext = parse(fileName).ext.toLowerCase();
  const fromName = fileName.replace(/[-_]\d{4}-\d{2}-\d{2}[-_].*$/, "").replace(/\.[^.]+$/, "") || "unknown";
  if (ext !== ".ips") {
    const kind = MAC_EXTENSIONS[ext];
    if (!kind) return undefined;
    const source = kind.id === "panic" ? "kernel" : fromName;
    return { source, ...kind, at: mtimeMs, message: `${source} ${MAC_KIND_LABEL[kind.id]}` };
  }
  const newline = head.indexOf("\n");
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(newline >= 0 ? head.slice(0, newline) : head) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const kind = MAC_BUG_TYPES[String(header.bug_type ?? "")];
  if (!kind) return undefined;
  const source = kind.id === "panic" ? "kernel" : String(header.app_name ?? header.name ?? fromName) || fromName;
  const at = Date.parse(String(header.timestamp ?? "").replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)? ([+-]\d{2})(\d{2})$/, "$1T$2$3$4:$5"));
  const body = newline >= 0 ? head.slice(newline + 1) : "";
  const exceptionType = /"exception"\s*:\s*\{[^{}]*?"type"\s*:\s*"([^"]+)"/.exec(body)?.[1];
  const signal = /"exception"\s*:\s*\{[^{}]*?"signal"\s*:\s*"([^"]+)"/.exec(body)?.[1];
  const reason = [exceptionType, signal].filter(Boolean).join(" · ");
  const version = header.app_version ? ` ${String(header.app_version)}` : "";
  const os = header.os_version ? `macOS: ${String(header.os_version)}` : "";
  const detail = [`보고서: ${fileName}`, os].filter(Boolean).join("\n");
  return {
    source,
    ...kind,
    at: Number.isFinite(at) ? at : mtimeMs,
    message: `${source}${version} ${MAC_KIND_LABEL[kind.id]}${reason ? ` (${reason})` : ""}`,
    detail,
  };
}

/** 진단 보고서 폴더에서 since 뒤에 생긴 보고서를 읽는다 (가장 최근 100개까지) */
export async function readMacReports(sinceMs: number, dirs: string[]): Promise<RawEvent[]> {
  const found: Array<{ path: string; name: string; mtimeMs: number }> = [];
  for (const dir of dirs) {
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      const ext = parse(name).ext.toLowerCase();
      if (ext !== ".ips" && !(ext in MAC_EXTENSIONS)) continue;
      const path = join(dir, name);
      const info = await stat(path).catch(() => undefined);
      if (info?.isFile() && info.mtimeMs >= sinceMs) found.push({ path, name, mtimeMs: info.mtimeMs });
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const events: RawEvent[] = [];
  for (const file of found.slice(0, 100)) {
    const head = await readHead(file.path, 64 * 1024).catch(() => "");
    const event = parseMacReport(file.name, head, file.mtimeMs);
    if (event) events.push(event);
  }
  return events;
}

async function readHead(path: string, bytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * `launchctl list` 출력(PID·마지막 종료 상태·이름)에서 실패해 멈춘 사용자 에이전트를 고른다.
 * 돌고 있지 않고(PID 없음) 마지막 종료 코드가 0이 아닌 것. Apple 것과 신호로 끝난 것(음수)은 뺀다.
 */
export function parseLaunchctlList(stdout: string): string[] {
  const out: string[] = [];
  for (const line of stdout.split("\n")) {
    const [pid, status, label] = line.trim().split(/\s+/);
    if (!label || pid !== "-" || !/^\d+$/.test(status ?? "") || status === "0") continue;
    if (label.startsWith("com.apple.") || label === "Label") continue;
    out.push(label);
  }
  return out;
}

export async function readHealth(platform: Platform, exec: Exec, sinceMs: number, cwd: string, home = homedir()): Promise<HealthReading> {
  if (platform === "win32") {
    const { code, stdout } = await powershell(exec, windowsHealthScript(sinceMs), cwd);
    if (code !== 0 && !stdout.trim()) return { events: [], failed: [], problem: "Windows 이벤트 로그를 읽지 못했습니다 (PowerShell)" };
    try {
      return parseWindowsHealth(stdout);
    } catch {
      return { events: [], failed: [], problem: "Windows 이벤트 로그 결과를 읽지 못했습니다" };
    }
  }
  if (platform === "linux") {
    const since = `@${Math.floor(sinceMs / 1000)}`;
    const journal = await exec("journalctl", ["-p", "3", "--since", since, "-o", "json", "--no-pager", "-q", "-n", "500"], cwd);
    const system = await exec("systemctl", ["--failed", "--no-legend", "--plain", "--no-pager"], cwd);
    const user = await exec("systemctl", ["--user", "--failed", "--no-legend", "--plain", "--no-pager"], cwd);
    const failed = [
      ...(system.code === 0 ? parseFailedUnits(system.stdout).map((name) => ({ name, kind: "service" as const })) : []),
      ...(user.code === 0 ? parseFailedUnits(user.stdout).map((name) => ({ name, kind: "user-service" as const })) : []),
    ];
    if (journal.code !== 0)
      return { events: [], failed, problem: "시스템 로그(journalctl)를 읽지 못했습니다. systemd가 없거나, 사용자를 systemd-journal 그룹에 넣어야 할 수 있습니다" };
    return { events: parseJournal(journal.stdout), failed };
  }
  if (platform === "darwin") {
    // 통합 로그(log show)의 오류는 평소에도 1분에 수천 줄이라 보지 않는다. 진단 보고서(크래시·패닉·멈춤)와 실패한 에이전트를 본다
    const events = await readMacReports(sinceMs, macReportDirs(home));
    const agents = await exec("launchctl", ["list"], cwd);
    const failed = agents.code === 0 ? parseLaunchctlList(agents.stdout).map((name) => ({ name, kind: "user-service" as const })) : [];
    return { events, failed };
  }
  return { events: [], failed: [], problem: "이 기기에서는 시스템 로그를 볼 수 없습니다" };
}

/** 디스크 남은 용량 (시스템 드라이브와 홈이 있는 드라이브) */
export async function readDisks(platform: Platform, now: number, home = homedir()): Promise<DiskSnapshot[]> {
  const mounts = platform === "win32" ? [`${process.env.SystemDrive ?? "C:"}\\`, parse(home).root] : ["/", home];
  const out: DiskSnapshot[] = [];
  for (const mount of [...new Set(mounts)]) {
    try {
      const s = await statfs(mount);
      const total = s.blocks * s.bsize;
      const free = s.bavail * s.bsize;
      // 같은 저장소를 두 번 보이지 않는다 (/와 홈이 같은 디스크)
      if (total > 0 && !out.some((d) => d.total === total && Math.abs(d.free - free) < 64 * 1024 * 1024)) out.push({ mount, total, free, at: now });
    } catch {
      // 못 읽는 곳은 건너뛴다
    }
  }
  return out;
}

// ── 켜져 있는 프로그램 (이름만) ──

/** 늘 떠 있어 뜻이 없는 프로그램 */
const BACKGROUND = new Set([
  "applicationframehost", "textinputhost", "systemsettings", "shellexperiencehost", "searchhost", "searchapp", "startmenuexperiencehost",
  "explorer", "lockapp", "widgets", "gamebar", "nvidia share",
  "bash", "zsh", "sh", "fish", "dash", "sshd", "ssh-agent", "gpg-agent", "systemd", "dbus-daemon", "dbus-broker", "pipewire", "pipewire-pulse",
  "wireplumber", "pulseaudio", "xdg-desktop-portal", "xdg-document-portal", "xdg-permission-store", "at-spi-bus-launcher", "at-spi2-registryd",
  "gvfsd", "gnome-keyring-daemon", "tmux: server", "tmux", "screen", "node", "python", "python3", "sleep", "cat",
]);

export function appName(name: string): string | undefined {
  const clean = name.trim().replace(/\.exe$/i, "");
  if (!clean || clean.length > 60) return undefined;
  if (BACKGROUND.has(clean.toLowerCase())) return undefined;
  if (/^(kworker|gvfs|evolution-|gsd-|xdg-|ibus|fcitx|at-spi|tracker-)/i.test(clean)) return undefined;
  return clean;
}

/** macOS ps의 실행 파일 경로 → 앱 이름 (.app 안의 것만) */
export function macAppName(path: string): string | undefined {
  const m = /\/([^/]+)\.app\/Contents\/MacOS\//.exec(path);
  return m?.[1];
}

export async function readApps(platform: Platform, exec: Exec, cwd: string): Promise<{ names: string[]; problem?: string }> {
  if (platform === "win32") {
    // 창이 있는 프로그램만 (창 제목은 읽지 않는다)
    const { code, stdout } = await powershell(exec, "Get-Process | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object -ExpandProperty ProcessName", cwd);
    if (code !== 0 && !stdout.trim()) return { names: [], problem: "프로그램 목록을 읽지 못했습니다 (PowerShell)" };
    return { names: uniq(stdout.split(/\r?\n/).flatMap((n) => appName(n) ?? [])) };
  }
  if (platform === "darwin") {
    const { code, stdout } = await exec("ps", ["-x", "-o", "comm="], cwd);
    if (code !== 0) return { names: [], problem: "프로그램 목록을 읽지 못했습니다 (ps)" };
    return { names: uniq(stdout.split("\n").flatMap((p) => macAppName(p) ?? [])) };
  }
  if (platform === "linux") return { names: await linuxApps() };
  return { names: [], problem: "이 기기에서는 프로그램 목록을 볼 수 없습니다" };
}

/** Linux: 내 프로세스 중 시스템 폴더 밖의 실행 파일 이름 (/proc의 comm·exe만 읽는다. 인자는 읽지 않는다) */
async function linuxApps(): Promise<string[]> {
  const uid = process.getuid?.();
  const names: string[] = [];
  const pids = (await readdir("/proc").catch(() => [] as string[])).filter((d) => /^\d+$/.test(d));
  for (const pid of pids) {
    try {
      const info = await stat(`/proc/${pid}`);
      if (uid !== undefined && info.uid !== uid) continue;
      const exe = await readlink(`/proc/${pid}/exe`).catch(() => "");
      if (!exe || /^\/(usr\/)?(lib|libexec|sbin|lib64)\//.test(exe) || exe.startsWith("/usr/sbin/")) continue;
      const comm = (await readFile(`/proc/${pid}/comm`, "utf8")).trim();
      const name = appName(comm);
      if (name) names.push(name);
    } catch {
      // 사라진 프로세스
    }
  }
  return uniq(names);
}

function uniq(names: string[]): string[] {
  return [...new Set(names)];
}

// ── 셸 기록 ──

export type HistoryFormat = "bash" | "zsh" | "fish" | "pwsh";

/** 이 기기의 셸 기록 파일 (있는 것만) */
export async function historyFiles(platform: Platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): Promise<Array<{ path: string; format: HistoryFormat }>> {
  const candidates: Array<{ path: string; format: HistoryFormat }> = [
    { path: join(home, ".bash_history"), format: "bash" },
    { path: join(home, ".zsh_history"), format: "zsh" },
    { path: join(home, ".histfile"), format: "zsh" },
    { path: join(home, ".local", "share", "fish", "fish_history"), format: "fish" },
    { path: join(home, ".local", "share", "powershell", "PSReadLine", "ConsoleHost_history.txt"), format: "pwsh" },
  ];
  if (platform === "win32") {
    const appData = env.APPDATA ?? join(home, "AppData", "Roaming");
    candidates.push({ path: join(appData, "Microsoft", "Windows", "PowerShell", "PSReadLine", "ConsoleHost_history.txt"), format: "pwsh" });
  }
  const out: Array<{ path: string; format: HistoryFormat }> = [];
  for (const c of candidates) if (await stat(c.path).then((s) => s.isFile(), () => false)) out.push(c);
  return out;
}

/** 기록 줄들을 명령과 시각으로 (시각이 없으면 undefined) */
export function parseHistory(text: string, format: HistoryFormat): Array<{ command: string; at?: number }> {
  const out: Array<{ command: string; at?: number }> = [];
  const lines = text.split(/\r?\n/);
  if (format === "fish") {
    let current: { command: string; at?: number } | undefined;
    for (const line of lines) {
      const cmd = /^- cmd: (.*)$/.exec(line);
      if (cmd) {
        if (current) out.push(current);
        current = { command: cmd[1]!.replace(/\\n/g, " ") };
        continue;
      }
      const when = /^\s+when: (\d+)$/.exec(line);
      if (when && current) current.at = Number(when[1]) * 1000;
    }
    if (current) out.push(current);
    return out;
  }
  let pendingAt: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    if (format === "bash" && /^#\d{9,11}$/.test(line)) {
      pendingAt = Number(line.slice(1)) * 1000;
      continue;
    }
    if (format === "zsh") {
      const m = /^: (\d{9,11}):\d+;(.*)$/.exec(line);
      if (m) {
        out.push({ command: m[2]!, at: Number(m[1]) * 1000 });
        continue;
      }
    }
    // 이어지는 줄(\·`로 끝남)의 뒷부분은 앞 명령의 인자라 버린다
    if (i > 0 && /[\\`]$/.test(lines[i - 1] ?? "")) continue;
    out.push({ command: line, ...(pendingAt !== undefined ? { at: pendingAt } : {}) });
    pendingAt = undefined;
  }
  return out;
}

/** 파일의 offset 뒤를 읽는다 (최대 1MB). 줄 중간에서 끊기지 않게 마지막 줄바꿈까지만 */
export async function readTail(path: string, offset: number, maxBytes = 1024 * 1024): Promise<{ text: string; offset: number; size: number }> {
  const size = (await stat(path)).size;
  if (size <= offset) return { text: "", offset: size < offset ? size : offset, size };
  const start = Math.max(offset, size - maxBytes);
  const handle = await open(path, "r");
  try {
    const buf = Buffer.alloc(size - start);
    await handle.read(buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { text: "", offset, size };
    let text = buf.subarray(0, end + 1).toString("utf8");
    // 1MB만 읽었으면 첫 줄은 잘렸을 수 있다
    if (start > offset) text = text.slice(text.indexOf("\n") + 1);
    return { text, offset: start + end + 1, size };
  } finally {
    await handle.close();
  }
}
