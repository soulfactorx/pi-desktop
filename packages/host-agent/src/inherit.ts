import { statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { InheritInfo, InheritMode, InheritSourceInfo } from "@pi-desktop/host-protocol";
import { projectTrust, type TrustSdk } from "./trust";

/**
 * 상위 폴더 리소스 상속 (host-protocol InheritMode 설명 참고).
 *
 * Pi는 작업 폴더 자신의 .pi/만 읽는다. 하위 폴더에서 세션을 열면 상위 폴더 .pi/의 스킬·프롬프트·확장·패키지가 빠진다.
 * 여기서 상위 폴더들을 훑어 그 리소스를 Pi와 똑같이(그 폴더를 작업 폴더로 한 패키지 매니저의 resolve로) 찾고,
 * 세션을 열 때 --skill·--prompt-template·-e로 넘긴다.
 *
 * - 신뢰하지 않은 상위 폴더(Pi trust.json)는 건너뛴다. 확장은 코드라 신뢰 없이 실행하면 안 된다.
 * - 홈 폴더와 그 위는 보지 않는다 (~/.pi는 Pi 데이터 폴더다).
 * - 이름이 같으면 가까운 폴더(작업 폴더 자신 포함)가 이긴다. Pi는 명령줄로 받은 것을 먼저 쓰므로 가려진 것은 아예 넘기지 않는다.
 * - "하위 전용(own)"으로 정한 폴더는 상속하지 않고, 그 아래 폴더의 상속도 거기서 멈춘다.
 */

type Kind = "skills" | "prompts" | "extensions";

interface Resolved {
  path: string;
  enabled: boolean;
  metadata: { scope: string; origin: "package" | "top-level"; source: string };
}

export interface InheritSdk extends TrustSdk {
  DefaultPackageManager: new (options: { cwd: string; agentDir: string; settingsManager: unknown }) => {
    resolve(onMissing?: (source: string) => Promise<"install" | "skip" | "error">): Promise<Record<Kind | "themes", Resolved[]>>;
  };
}

/** 폴더별로 정한 방식. 데몬 홈의 folder-inherit.json */
export type InheritStore = Record<string, InheritMode>;

export function inheritStorePath(home: string): string {
  return join(home, "folder-inherit.json");
}

export async function loadInheritStore(home: string): Promise<InheritStore> {
  try {
    const data = JSON.parse(await readFile(inheritStorePath(home), "utf8")) as unknown;
    if (!data || typeof data !== "object") return {};
    const out: InheritStore = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) if (v === "inherit" || v === "own") out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export async function setInheritMode(home: string, cwd: string, mode: InheritMode | null): Promise<InheritStore> {
  const store = await loadInheritStore(home);
  const key = normalize(cwd);
  if (mode === null) delete store[key];
  else store[key] = mode;
  await mkdir(home, { recursive: true });
  const file = inheritStorePath(home);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  await rename(tmp, file);
  return store;
}

/** 저장 키: 절대 경로, 끝 구분자 없음. Windows는 대소문자를 가리지 않으므로 소문자 */
export function normalize(path: string): string {
  const p = resolve(path).replace(/[\\/]+$/, "") || sep;
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function modeOf(store: InheritStore, dir: string): InheritMode | undefined {
  return store[normalize(dir)];
}

/** 작업 폴더의 상위 폴더들 (가까운 것부터). 홈 아래면 홈 직전까지, 아니면 루트까지 */
export function ancestorsOf(cwd: string, home: string = homedir()): string[] {
  const start = resolve(cwd);
  const h = resolve(home);
  if (normalize(start) === normalize(h)) return [];
  const underHome = isInside(start, h);
  const out: string[] = [];
  let dir = start;
  while (true) {
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
    if (underHome && !isInside(dir, h)) break;
    out.push(dir);
  }
  return out;
}

function hasConfig(dir: string): boolean {
  try {
    return statSync(join(dir, ".pi")).isDirectory();
  } catch {
    return false;
  }
}

/** 리소스 이름 (같은 이름이면 가까운 폴더 것이 이긴다) */
export function resourceName(kind: Kind, path: string): string {
  const base = basename(path);
  if (kind === "skills" && base.toLowerCase() === "skill.md") return basename(dirname(path));
  const file = basename(path, extname(path));
  if (kind === "extensions" && file === "index") return basename(dirname(path));
  return file;
}

/**
 * 폴더의 .pi/에서 나온 프로젝트 리소스 (켜진 것만).
 * .agents/skills는 Pi가 원래 git 저장소 맨 위까지 올라가며 읽으므로 뺀다.
 */
async function projectResources(sdk: InheritSdk, dir: string, agentDir: string): Promise<Record<Kind, string[]>> {
  const settingsManager = sdk.SettingsManager.create(dir, agentDir);
  const resolved = await new sdk.DefaultPackageManager({ cwd: dir, agentDir, settingsManager }).resolve(async () => "skip");
  const configDir = join(dir, ".pi");
  const pick = (list: Resolved[]) =>
    list.filter((r) => r.enabled && r.metadata.scope === "project" && (r.metadata.origin === "package" || isInside(r.path, configDir))).map((r) => r.path);
  return { skills: pick(resolved.skills), prompts: pick(resolved.prompts), extensions: pick(resolved.extensions) };
}

export interface InheritPlan {
  info: InheritInfo;
  /** pi에 넘길 인자 */
  args: string[];
}

export async function planInheritance(
  sdk: InheritSdk,
  cwd: string,
  agentDir: string,
  store: InheritStore,
  home: string = homedir(),
): Promise<InheritPlan> {
  const own = modeOf(store, cwd);
  const info: InheritInfo = { cwd, mode: own ?? "inherit", explicit: own !== undefined, ownConfig: hasConfig(cwd), sources: [] };
  if (info.mode === "own") return { info, args: [] };

  // 작업 폴더 자신의 이름이 먼저 자리를 잡는다
  const taken: Record<Kind, Set<string>> = { skills: new Set(), prompts: new Set(), extensions: new Set() };
  if (info.ownConfig) {
    const mine = await projectResources(sdk, cwd, agentDir).catch(() => undefined);
    if (mine) for (const kind of KINDS) for (const p of mine[kind]) taken[kind].add(resourceName(kind, p));
  }

  const args: string[] = [];
  for (const dir of ancestorsOf(cwd, home)) {
    const mode = modeOf(store, dir);
    if (hasConfig(dir) && normalize(join(dir, ".pi")) !== normalize(agentDir)) {
      let empty = false;
      const source: InheritSourceInfo = { dir, status: "used", skills: [], prompts: [], extensions: [], ...(mode ? { mode } : {}) };
      if (projectTrust(sdk, dir, agentDir).effective !== "trusted") {
        source.status = "untrusted";
      } else {
        const found = await projectResources(sdk, dir, agentDir).catch(() => undefined);
        const total = found ? KINDS.reduce((n, k) => n + found[k].length, 0) : 0;
        if (found) {
          for (const kind of KINDS) {
            for (const p of found[kind]) {
              const name = resourceName(kind, p);
              if (taken[kind].has(name)) continue;
              taken[kind].add(name);
              source[kind].push(p);
              args.push(FLAG[kind], p);
            }
          }
        }
        if (source.skills.length + source.prompts.length + source.extensions.length === 0) source.status = "shadowed";
        // 리소스가 하나도 없는 .pi(설정만 있는 등)는 목록에 넣지 않는다
        empty = total === 0;
      }
      if (!empty) info.sources.push(source);
    }
    if (mode === "own") {
      info.stoppedAt = dir;
      break;
    }
  }
  return { info, args };
}

const KINDS: Kind[] = ["skills", "prompts", "extensions"];
const FLAG: Record<Kind, string> = { skills: "--skill", prompts: "--prompt-template", extensions: "-e" };

function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
}
