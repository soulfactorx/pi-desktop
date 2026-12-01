import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  SessionBundleSummary,
  SessionExportOptions,
  SessionExportPlan,
  SessionImportResult,
  TransferFileStats,
} from "@pi-desktop/host-protocol";

/**
 * 세션 옮기기 (다른 PC에서 이어 하기). 세션 기록과 작업 폴더의 상태를 파일 하나(.pisession)로 묶고, 다른 PC에서 푼다.
 *
 * - git 저장소: 원격 주소·지금 커밋, push하지 않은 커밋(git bundle), 커밋하지 않은 변경(patch), 새 파일만 담는다.
 *   "전체 기록"을 켜면 저장소 기록 전체를 담아 원격에 닿지 않는 PC(회사 ↔ 집)에서도 풀 수 있다.
 * - git이 아닌 폴더: 파일을 모두 또는 글(소스) 파일만 담는다. 무엇을 담을지는 계획(plan)을 보고 사람이 고른다.
 * - 비밀로 보이는 파일(.env, 키·인증서 파일 등)은 담지 않고 목록으로 알린다. Pi 로그인 정보(auth.json)도 담지 않는다.
 * - 비밀번호를 주면 AES-256-GCM으로 암호화한다 (scrypt로 키를 만든다).
 * - 가져올 때 세션 기록 안의 옛 폴더 경로를 새 경로로 바꾸고 새 세션 ID로 Pi 세션 폴더에 넣는다.
 */

const MAGIC = Buffer.from("PISESSION1\n");
const MAGIC_ENCRYPTED = Buffer.from("PISESSION1E\n");
/** 묶음 하나의 한도 (풀기 전 크기) */
export const MAX_BUNDLE_BYTES = 300 * 1024 * 1024;
/** git이 아닌 폴더에서 담는 파일 수 한도 */
export const MAX_FILES = 5000;
/** 파일 하나의 한도 */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** git이 아닌 폴더에서 건너뛰는 폴더 (다시 만들 수 있는 것) */
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".next", ".nuxt", ".cache", ".gradle", ".turbo", "dist", "build", "out", "target"]);

/** 비밀일 수 있어 담지 않는 파일 */
export function isSecretFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (/^\.env(\..+)?$/.test(name)) return !/\.(example|sample|template|dist)$/.test(name);
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$/.test(name)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/.test(name)) return !name.endsWith(".pub");
  if (/^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|auth\.json|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/.test(name)) return true;
  return false;
}

// ───────────────────────── 묶음 형식 ─────────────────────────

export interface BundleManifest {
  format: "pi-desktop-session";
  v: 1;
  createdAt: number;
  source: { platform: NodeJS.Platform; cwd: string; root: string };
  session: { name?: string; id?: string; entries: number };
  project:
    | { kind: "git"; subdir: string; branch?: string; head: string; remote?: string; full: boolean; bundle: boolean; patch: boolean; untracked: string[] }
    | { kind: "files"; files: string[] }
    | { kind: "none" };
  skipped: string[];
  /** 묶음 안의 파일 (이 순서로 내용이 이어진다) */
  entries: Array<{ name: string; size: number }>;
}

export function encodeBundle(manifest: BundleManifest, contents: Buffer[], password?: string): Buffer {
  const head = Buffer.from(JSON.stringify(manifest), "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  const payload = gzipSync(Buffer.concat([length, head, ...contents]), { level: 6 });
  if (!password) return Buffer.concat([MAGIC, payload]);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(password, salt), iv);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([MAGIC_ENCRYPTED, salt, iv, cipher.getAuthTag(), encrypted]);
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

export class BundlePasswordError extends Error {}

export function isEncryptedBundle(data: Buffer): boolean {
  return data.subarray(0, MAGIC_ENCRYPTED.length).equals(MAGIC_ENCRYPTED);
}

export function decodeBundle(data: Buffer, password?: string): { manifest: BundleManifest; files: Map<string, Buffer> } {
  let payload: Buffer;
  if (isEncryptedBundle(data)) {
    if (!password) throw new BundlePasswordError("비밀번호가 필요한 파일입니다");
    const at = MAGIC_ENCRYPTED.length;
    const salt = data.subarray(at, at + 16);
    const iv = data.subarray(at + 16, at + 28);
    const tag = data.subarray(at + 28, at + 44);
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(password, salt), iv);
    decipher.setAuthTag(tag);
    try {
      payload = Buffer.concat([decipher.update(data.subarray(at + 44)), decipher.final()]);
    } catch {
      throw new BundlePasswordError("비밀번호가 맞지 않거나 파일이 손상되었습니다");
    }
  } else if (data.subarray(0, MAGIC.length).equals(MAGIC)) {
    payload = data.subarray(MAGIC.length);
  } else {
    throw new Error("Pi Desktop 세션 파일(.pisession)이 아닙니다");
  }
  const raw = gunzipSync(payload, { maxOutputLength: MAX_BUNDLE_BYTES + 1024 * 1024 });
  const length = raw.readUInt32BE(0);
  const manifest = JSON.parse(raw.subarray(4, 4 + length).toString("utf8")) as BundleManifest;
  if (manifest.format !== "pi-desktop-session" || manifest.v !== 1) throw new Error("지원하지 않는 세션 파일 형식입니다");
  const files = new Map<string, Buffer>();
  let offset = 4 + length;
  for (const entry of manifest.entries) {
    files.set(entry.name, raw.subarray(offset, offset + entry.size));
    offset += entry.size;
  }
  return { manifest, files };
}

// ───────────────────────── git ─────────────────────────

function git(cwd: string, args: string[], options: { allowFail?: boolean; timeoutMs?: number } = {}): Promise<{ ok: boolean; out: Buffer; err: string }> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "buffer", maxBuffer: MAX_BUNDLE_BYTES, timeout: options.timeoutMs ?? 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout, stderr) => {
        const err = Buffer.isBuffer(stderr) ? stderr.toString("utf8").trim() : String(stderr ?? "");
        if (error && !options.allowFail) reject(new Error(`git ${args[0]} 실패: ${err || error.message}`));
        else resolvePromise({ ok: !error, out: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? "")), err });
      },
    );
  });
}

const text = (b: Buffer) => b.toString("utf8").trim();

/** 원격 주소에서 계정·토큰을 뺀다 (https://user:token@host/… → https://host/…) */
export function cleanRemote(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1");
}

interface GitInfo {
  root: string;
  /** 저장소 안에서 작업 폴더의 위치 (/로, "" = 맨 위) */
  subdir: string;
  head: string;
  branch?: string;
  remote?: string;
  unpushed: number;
  hasRemotes: boolean;
}

async function gitInfo(cwd: string): Promise<GitInfo | undefined> {
  // 저장소 맨 위는 git이 알려 주는 경로(긴 이름) 대신 작업 폴더에서 거슬러 올라간다.
  // Windows는 같은 폴더를 짧은 이름(RUNNER~1)과 긴 이름으로 부를 수 있어, 두 경로의 상대 경로가 엉뚱해진다
  const prefix = await git(cwd, ["rev-parse", "--show-prefix"], { allowFail: true });
  if (!prefix.ok) return undefined;
  const depth = text(prefix.out).split("/").filter(Boolean).length;
  const root = resolve(cwd, ...Array<string>(depth).fill(".."));
  const head = await git(cwd, ["rev-parse", "HEAD"], { allowFail: true });
  // 커밋이 하나도 없는 저장소는 폴더로 다룬다
  if (!head.ok) return undefined;
  const branch = text((await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true })).out);
  const remote = await git(cwd, ["remote", "get-url", "origin"], { allowFail: true });
  const remotes = text((await git(cwd, ["remote"], { allowFail: true })).out);
  const unpushed = remotes ? Number(text((await git(cwd, ["rev-list", "--count", "HEAD", "--not", "--remotes"], { allowFail: true })).out)) || 0 : 0;
  return {
    root,
    subdir: text(prefix.out).replace(/\/+$/, ""),
    head: text(head.out),
    ...(branch && branch !== "HEAD" ? { branch } : {}),
    ...(remote.ok && text(remote.out) ? { remote: cleanRemote(text(remote.out)) } : {}),
    unpushed,
    hasRemotes: remotes.length > 0,
  };
}

/** git이 무시하지 않는 새 파일 (상대 경로) */
async function untrackedFiles(root: string): Promise<string[]> {
  const out = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return out.out.toString("utf8").split("\0").filter(Boolean);
}

async function changedCount(root: string): Promise<number> {
  const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]);
  return out.out.toString("utf8").split("\0").filter((l) => /^.. /.test(l)).length;
}

// ───────────────────────── 폴더 ─────────────────────────

interface FileItem {
  path: string;
  size: number;
  binary: boolean;
}

async function looksBinary(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(8000);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

/** 폴더의 파일 (건너뛰는 폴더·비밀 파일은 skipped로). 한도를 넘으면 멈춘다 */
async function walkFiles(root: string, skipped: string[]): Promise<{ files: FileItem[]; truncated: boolean }> {
  const files: FileItem[] = [];
  let truncated = false;
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        return;
      }
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) skipped.push(`${rel}/ (다시 만들 수 있는 폴더)`);
        else await visit(full);
      } else if (entry.isFile()) {
        if (isSecretFile(rel)) {
          skipped.push(`${rel} (비밀일 수 있는 파일)`);
          continue;
        }
        const info = await stat(full);
        if (info.size > MAX_FILE_BYTES) {
          skipped.push(`${rel} (50MB 넘음)`);
          continue;
        }
        files.push({ path: rel, size: info.size, binary: await looksBinary(full).catch(() => true) });
      }
    }
  };
  await visit(root);
  return { files, truncated };
}

function stats(files: FileItem[]): TransferFileStats {
  const text = files.filter((f) => !f.binary);
  const binary = files.filter((f) => f.binary);
  return {
    count: files.length,
    bytes: files.reduce((n, f) => n + f.size, 0),
    textCount: text.length,
    textBytes: text.reduce((n, f) => n + f.size, 0),
    binaryCount: binary.length,
    binaryBytes: binary.reduce((n, f) => n + f.size, 0),
    largest: [...files].sort((a, b) => b.size - a.size).slice(0, 5).map((f) => ({ path: f.path, size: f.size, binary: f.binary })),
  };
}

// ───────────────────────── 세션 파일 ─────────────────────────

async function readSession(sessionFile: string): Promise<{ lines: string[]; header: Record<string, unknown>; name?: string }> {
  const raw = await readFile(sessionFile, "utf8");
  const lines = raw.split("\n").filter((l) => l.trim());
  const header = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  if (header.type !== "session" || typeof header.cwd !== "string") throw new Error("Pi 세션 파일이 아닙니다 (첫 줄에 세션 정보가 없습니다)");
  let name: string | undefined;
  for (const line of lines) {
    if (!line.includes('"session_info"')) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; name?: unknown };
      if (entry.type === "session_info" && typeof entry.name === "string") name = entry.name;
    } catch {
      // 깨진 줄은 건너뛴다
    }
  }
  return { lines, header, ...(name ? { name } : {}) };
}

// ───────────────────────── 내보내기 ─────────────────────────

export async function exportPlan(sessionFile: string): Promise<SessionExportPlan> {
  const session = await readSession(sessionFile);
  const cwd = session.header.cwd as string;
  const base: Omit<SessionExportPlan, "project"> = {
    sessionFile,
    cwd,
    ...(session.name ? { name: session.name } : {}),
    entries: session.lines.length - 1,
    sessionBytes: Buffer.byteLength(session.lines.join("\n")),
    cwdExists: await stat(cwd).then((s) => s.isDirectory(), () => false),
  };
  if (!base.cwdExists) return { ...base, project: { kind: "none" } };
  const info = await gitInfo(cwd);
  if (info) {
    const skipped: string[] = [];
    const untracked: FileItem[] = [];
    for (const rel of await untrackedFiles(info.root)) {
      if (isSecretFile(rel)) skipped.push(`${rel} (비밀일 수 있는 파일)`);
      else {
        const full = join(info.root, rel);
        const size = (await stat(full).catch(() => undefined))?.size ?? 0;
        if (size > MAX_FILE_BYTES) skipped.push(`${rel} (50MB 넘음)`);
        else untracked.push({ path: rel, size, binary: await looksBinary(full).catch(() => true) });
      }
    }
    const pack = text((await git(info.root, ["count-objects", "-v"], { allowFail: true })).out);
    const packKb = Number(/size-pack: (\d+)/.exec(pack)?.[1] ?? 0) + Number(/^size: (\d+)/m.exec(pack)?.[1] ?? 0);
    return {
      ...base,
      project: {
        kind: "git",
        root: info.root,
        subdir: info.subdir,
        head: info.head,
        ...(info.branch ? { branch: info.branch } : {}),
        ...(info.remote ? { remote: info.remote } : {}),
        hasRemotes: info.hasRemotes,
        unpushed: info.unpushed,
        changed: await changedCount(info.root),
        untracked: stats(untracked),
        historyBytes: packKb * 1024,
        skipped,
      },
    };
  }
  const skipped: string[] = [];
  const { files, truncated } = await walkFiles(cwd, skipped);
  return { ...base, project: { kind: "files", ...stats(files), truncated, skipped } };
}

export async function buildExport(options: SessionExportOptions): Promise<{ data: Buffer; name: string; summary: SessionBundleSummary }> {
  const session = await readSession(options.sessionFile);
  const cwd = session.header.cwd as string;
  const plan = await exportPlan(options.sessionFile);
  const entries: BundleManifest["entries"] = [];
  const contents: Buffer[] = [];
  const add = (name: string, data: Buffer) => {
    entries.push({ name, size: data.length });
    contents.push(data);
  };
  add("session.jsonl", Buffer.from(`${session.lines.join("\n")}\n`, "utf8"));
  let project: BundleManifest["project"] = { kind: "none" };
  let root = cwd;
  const skipped: string[] = [];

  if (plan.project.kind === "git" && options.content !== "none") {
    const p = plan.project;
    root = p.root;
    const temp = await mkdtemp(join(tmpdir(), "pi-desktop-export-"));
    try {
      const full = options.fullHistory === true || !p.hasRemotes;
      let bundle = false;
      if (full || p.unpushed > 0) {
        const file = join(temp, "repo.bundle");
        const refs = p.branch ? ["HEAD", p.branch] : ["HEAD"];
        await git(root, ["bundle", "create", file, ...refs, ...(full ? [] : ["--not", "--remotes"])], { timeoutMs: 10 * 60_000 });
        add("repo.bundle", await readFile(file));
        bundle = true;
      }
      const patch = (await git(root, ["diff", "HEAD", "--binary"])).out;
      if (patch.length) add("changes.patch", patch);
      const untracked: string[] = [];
      for (const rel of await untrackedFiles(root)) {
        if (isSecretFile(rel)) {
          skipped.push(`${rel} (비밀일 수 있는 파일)`);
          continue;
        }
        const data = await readFile(join(root, rel)).catch(() => undefined);
        if (!data || data.length > MAX_FILE_BYTES) continue;
        add(`files/${rel}`, data);
        untracked.push(rel);
      }
      project = { kind: "git", subdir: p.subdir, ...(p.branch ? { branch: p.branch } : {}), head: p.head, ...(p.remote ? { remote: p.remote } : {}), full, bundle, patch: patch.length > 0, untracked };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } else if (plan.project.kind === "files" && options.content !== "none") {
    const { files } = await walkFiles(cwd, skipped);
    const chosen = options.content === "text" ? files.filter((f) => !f.binary) : files;
    for (const f of files) if (!chosen.includes(f)) skipped.push(`${f.path} (글 파일이 아님)`);
    for (const f of chosen) add(`files/${f.path}`, await readFile(join(cwd, f.path)));
    project = { kind: "files", files: chosen.map((f) => f.path) };
  }

  const total = contents.reduce((n, c) => n + c.length, 0);
  if (total > MAX_BUNDLE_BYTES) throw new Error(`담을 내용이 너무 큽니다 (${Math.round(total / 1048576)}MB, 한도 ${MAX_BUNDLE_BYTES / 1048576}MB). 글 파일만 담거나 세션만 내보내세요`);
  const manifest: BundleManifest = {
    format: "pi-desktop-session",
    v: 1,
    createdAt: Date.now(),
    source: { platform: process.platform, cwd, root },
    session: { ...(session.name ? { name: session.name } : {}), ...(typeof session.header.id === "string" ? { id: session.header.id } : {}), entries: session.lines.length - 1 },
    project,
    skipped,
    entries,
  };
  const data = encodeBundle(manifest, contents, options.password || undefined);
  const name = `${safeName(session.name ?? basename(cwd)) || "session"}.pisession`;
  return { data, name, summary: summarize(manifest, isEncryptedBundle(data)) };
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 60);
}

export function summarize(manifest: BundleManifest, encrypted: boolean): SessionBundleSummary {
  const p = manifest.project;
  return {
    encrypted,
    createdAt: manifest.createdAt,
    sourcePlatform: manifest.source.platform,
    sourceCwd: manifest.source.cwd,
    folderName: basename(manifest.source.root.replace(/[\\/]+$/, "")) || "project",
    ...(manifest.session.name ? { name: manifest.session.name } : {}),
    entries: manifest.session.entries,
    project:
      p.kind === "git"
        ? { kind: "git", subdir: p.subdir, ...(p.branch ? { branch: p.branch } : {}), head: p.head, ...(p.remote ? { remote: p.remote } : {}), full: p.full, bundle: p.bundle, patch: p.patch, untracked: p.untracked.length }
        : p.kind === "files"
          ? { kind: "files", files: p.files.length }
          : { kind: "none" },
    skipped: manifest.skipped,
    bytes: manifest.entries.reduce((n, e) => n + e.size, 0),
  };
}

// ───────────────────────── 가져오기 ─────────────────────────

/** Pi 세션 폴더 이름 (Pi의 규칙: 앞의 구분자를 빼고 / \ :를 -로) */
export function sessionDirName(cwd: string): string {
  return `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** 한 경로가 세션 글에 나타날 수 있는 모양: JSON 안의 글(\\), /로 적은 것, Git Bash의 /c/… */
function pathForms(path: string): { json: string; slash: string; bash: string } {
  const json = JSON.stringify(path).slice(1, -1);
  if (!/^[A-Za-z]:\\/.test(path)) return { json, slash: json, bash: json };
  const slash = path.replace(/\\/g, "/");
  return { json, slash, bash: `/${path[0]!.toLowerCase()}${slash.slice(2)}` };
}

const escapeRegExp = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 세션 기록의 옛 경로를 새 경로로 바꾼다 (같은 모양끼리, 이름이 이어지는 옆 폴더 C:\a\proj2는 건드리지 않는다) */
export function rewritePaths(line: string, from: string, to: string): string {
  const f = pathForms(from);
  const t = pathForms(to);
  const pairs = (["json", "slash", "bash"] as const)
    .map((k) => [f[k], t[k]] as const)
    .filter(([a], i, all) => a && all.findIndex(([b]) => b === a) === i)
    .sort((a, b) => b[0].length - a[0].length);
  let out = line;
  for (const [a, b] of pairs) out = out.replace(new RegExp(`${escapeRegExp(a)}(?![A-Za-z0-9_.-])`, "g"), () => b);
  return out;
}

export function rewriteSession(lines: string[], from: string, to: string, newCwd: string, newId: string): string {
  const out = lines.map((line, i) => {
    if (i === 0) {
      const header = JSON.parse(line) as Record<string, unknown>;
      header.id = newId;
      header.cwd = newCwd;
      delete header.parentSession;
      return JSON.stringify(header);
    }
    return rewritePaths(line, from, to);
  });
  return `${out.join("\n")}\n`;
}

async function isEmptyDir(path: string): Promise<boolean | undefined> {
  try {
    return (await readdir(path)).length === 0;
  } catch {
    return undefined;
  }
}

/** 받는 PC에서 안전하게 쓸 수 있는 상대 경로인지 (밖으로 나가는 경로를 막는다) */
function safeJoin(root: string, rel: string): string {
  const full = resolve(root, rel);
  if (isAbsolute(rel) || (full !== root && !full.startsWith(root + sep))) throw new Error(`묶음 안의 경로가 올바르지 않습니다: ${rel}`);
  return full;
}

export async function importBundle(
  data: Buffer,
  options: { password?: string; targetDir: string; agentDir: string; sessionDir?: string; reuseExisting?: boolean },
): Promise<SessionImportResult> {
  const { manifest, files } = decodeBundle(data, options.password);
  const target = resolve(options.targetDir.replace(/^~(?=$|[\\/])/, homedir()));
  const notes: string[] = [];
  const p = manifest.project;
  const newRoot = target;
  let newCwd = target;

  if (p.kind === "git") {
    newCwd = p.subdir ? join(target, ...p.subdir.split("/")) : target;
    const temp = await mkdtemp(join(tmpdir(), "pi-desktop-import-"));
    try {
      const bundleFile = join(temp, "repo.bundle");
      if (p.bundle) await writeFile(bundleFile, files.get("repo.bundle")!);
      const empty = await isEmptyDir(target);
      // 저장소 맨 위인지는 --show-prefix로 본다 (Windows의 짧은·긴 이름이 섞여도 맞게)
      const existingTop = empty === false ? await git(target, ["rev-parse", "--show-prefix"], { allowFail: true }) : undefined;
      let clonedFromBundle = false;
      if (existingTop?.ok) {
        if (text(existingTop.out)) throw new Error("고른 폴더는 다른 git 저장소의 하위 폴더입니다. 저장소 맨 위 폴더를 고르세요");
        const dirty = text((await git(target, ["status", "--porcelain"])).out);
        if (dirty) throw new Error("고른 저장소에 커밋하지 않은 변경이 있습니다. 정리하거나 다른 폴더를 고르세요");
        if (p.remote) {
          const fetched = await git(target, ["fetch", "origin"], { allowFail: true, timeoutMs: 5 * 60_000 });
          if (!fetched.ok) notes.push("원격 저장소에서 받아 오지 못했습니다 (묶음의 커밋만 씁니다)");
        }
        notes.push("이미 있는 저장소에 이어 붙였습니다");
      } else if (empty === false) {
        throw new Error("고른 폴더가 비어 있지 않습니다. 새 폴더 이름을 적거나 같은 저장소 폴더를 고르세요");
      } else if (p.full) {
        await mkdir(dirname(target), { recursive: true });
        await git(dirname(target), ["clone", bundleFile, target], { timeoutMs: 10 * 60_000 });
        if (p.remote) await git(target, ["remote", "set-url", "origin", p.remote]);
        else await git(target, ["remote", "remove", "origin"], { allowFail: true });
        clonedFromBundle = true;
        notes.push("묶음에 담긴 전체 기록으로 저장소를 만들었습니다");
      } else if (p.remote) {
        await mkdir(dirname(target), { recursive: true });
        const cloned = await git(dirname(target), ["clone", p.remote, target], { allowFail: true, timeoutMs: 10 * 60_000 });
        if (!cloned.ok) {
          throw new Error(
            `원격 저장소(${p.remote})를 받지 못했습니다: ${cloned.err.split("\n").pop() ?? ""}\n이 PC에서 원격에 접속할 수 없으면 보내는 PC에서 "전체 기록 담기"를 켜고 다시 내보내세요`,
          );
        }
        notes.push("원격 저장소를 받았습니다");
      } else {
        throw new Error("원격 저장소가 없는 묶음인데 전체 기록이 없습니다");
      }
      // push하지 않은 커밋 (또는 이미 있는 저장소에 붙일 전체 기록)
      if (p.bundle && !clonedFromBundle) {
        const fetched = await git(target, ["fetch", bundleFile, p.branch ?? "HEAD"], { allowFail: true, timeoutMs: 5 * 60_000 });
        if (!fetched.ok) notes.push(`묶음의 커밋을 붙이지 못했습니다: ${fetched.err.split("\n").pop() ?? ""}`);
      }
      const has = await git(target, ["cat-file", "-e", `${p.head}^{commit}`], { allowFail: true });
      if (!has.ok) throw new Error(`커밋 ${p.head.slice(0, 8)}을 찾지 못했습니다. 보내는 PC에서 push하거나 "전체 기록 담기"로 다시 내보내세요`);
      if (p.branch) {
        const local = await git(target, ["rev-parse", "--verify", `refs/heads/${p.branch}`], { allowFail: true });
        const ancestor = local.ok ? (await git(target, ["merge-base", "--is-ancestor", text(local.out), p.head], { allowFail: true })).ok : true;
        if (ancestor) await git(target, ["checkout", "-B", p.branch, p.head]);
        else {
          const name = `${p.branch}-from-pi-${new Date().toISOString().slice(0, 10)}`;
          await git(target, ["checkout", "-B", name, p.head]);
          notes.push(`이 PC의 ${p.branch} 브랜치가 갈라져 있어 ${name} 브랜치로 열었습니다`);
        }
      } else {
        await git(target, ["checkout", "--detach", p.head]);
      }
      if (p.patch) {
        const patchFile = join(temp, "changes.patch");
        await writeFile(patchFile, files.get("changes.patch")!);
        const applied = await git(target, ["apply", "--binary", "--whitespace=nowarn", patchFile], { allowFail: true });
        if (!applied.ok) {
          await writeFile(join(target, "pi-session-changes.patch"), files.get("changes.patch")!);
          notes.push("커밋하지 않은 변경을 바로 적용하지 못해 pi-session-changes.patch로 남겼습니다");
        } else notes.push("커밋하지 않은 변경을 적용했습니다");
      }
      for (const rel of p.untracked) {
        const full = safeJoin(target, rel);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, files.get(`files/${rel}`)!);
      }
      if (p.untracked.length) notes.push(`새 파일 ${p.untracked.length}개를 넣었습니다`);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  } else if (p.kind === "files") {
    const empty = await isEmptyDir(target);
    if (empty === false) throw new Error("고른 폴더가 비어 있지 않습니다. 새 폴더 이름을 적으세요");
    for (const rel of p.files) {
      const full = safeJoin(target, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, files.get(`files/${rel}`)!);
    }
    notes.push(`파일 ${p.files.length}개를 풀었습니다`);
  } else {
    await mkdir(target, { recursive: true });
  }

  // 세션: 옛 경로를 새 경로로 바꾸고 새 ID로 Pi 세션 폴더에 넣는다
  const lines = files.get("session.jsonl")!.toString("utf8").split("\n").filter((l) => l.trim());
  const id = randomUUID();
  const fromRoot = p.kind === "git" ? manifest.source.root : manifest.source.cwd;
  const body = rewriteSession(lines, fromRoot, newRoot, newCwd, id);
  const root = options.sessionDir || join(options.agentDir, "sessions");
  const dir = join(root, sessionDirName(newCwd));
  await mkdir(dir, { recursive: true });
  const sessionFile = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`);
  await writeFile(sessionFile, body, "utf8");
  if (manifest.skipped.length) notes.push(`담지 않은 파일 ${manifest.skipped.length}개는 직접 옮기세요 (.env·키 파일 등)`);
  return { sessionFile, cwd: newCwd, notes };
}

// ───────────────────────── 나눠 보내기 ─────────────────────────

/** 앱 ↔ 데몬 사이에서 큰 묶음을 조각으로 주고받는 동안 데몬이 들고 있는 버퍼 (10분 뒤 버린다) */
export class TransferStore {
  private readonly items = new Map<string, { data: Buffer; size: number; at: number; name?: string }>();

  put(data: Buffer, name?: string): string {
    this.sweep();
    const id = randomUUID();
    this.items.set(id, { data, size: data.length, at: Date.now(), ...(name ? { name } : {}) });
    return id;
  }

  begin(size: number): string {
    if (!Number.isInteger(size) || size <= 0 || size > MAX_BUNDLE_BYTES + 1024 * 1024) throw new Error("세션 파일 크기가 올바르지 않습니다");
    return this.put(Buffer.alloc(size));
  }

  read(id: string, offset: number, length: number): { data: string; done: boolean } {
    const item = this.get(id);
    const end = Math.min(item.size, offset + Math.min(length, 4 * 1024 * 1024));
    return { data: item.data.subarray(offset, end).toString("base64"), done: end >= item.size };
  }

  write(id: string, offset: number, data: string): void {
    const item = this.get(id);
    const chunk = Buffer.from(data, "base64");
    if (offset < 0 || offset + chunk.length > item.size) throw new Error("조각 위치가 올바르지 않습니다");
    chunk.copy(item.data, offset);
    item.at = Date.now();
  }

  get(id: string): { data: Buffer; size: number; at: number; name?: string } {
    const item = this.items.get(id);
    if (!item) throw new Error("옮기던 파일을 찾지 못했습니다 (10분이 지났을 수 있습니다). 다시 해 주세요");
    return item;
  }

  discard(id: string): void {
    this.items.delete(id);
  }

  private sweep(now = Date.now()): void {
    for (const [id, item] of this.items) if (now - item.at > 10 * 60_000) this.items.delete(id);
  }
}
