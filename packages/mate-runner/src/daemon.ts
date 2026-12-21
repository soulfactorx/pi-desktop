import { readLock, writeLock, type EmergencyLock, type LockSource } from "./emergency";
import { missingPackages, packageDirs, packageToolNames } from "@pi-desktop/pi-resources";
import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { appendProposal, extensionEntries, makeProposal } from "@pi-desktop/mate-kit";
import { askPermission } from "./permission";
import { installHints } from "./install";
import { isolationDirOf, runPi, type PiLaunch, type RunOutcome } from "./executor";
import type { MatePaths } from "./paths";
import { isDue, localDateKey } from "./schedule";
import { ChangeWatchers, execCommand, notePending, type Exec } from "./watchers";
import { Observer, observerDuty, recordActivity } from "./observer";
import { liveForget, liveOf, liveStep } from "./live";
import { emptySystemState, SYSTEM_TOPICS, SystemWatch } from "./system/watch";
import { TELEGRAM_TOKEN_ENV } from "./remote/telegram-api";
import { TelegramRemote } from "./remote/telegram-remote";
import { ChatAgent } from "./chat/chat-agent";
import type { Candidate, SessionAggregate } from "./activity-types";
import { collectChange, prepareWorkspace, removeWorkspace, type Workspace } from "./workspace";
import {
  findSessionFile,
  getDuty,
  listDuties,
  loadConfig,
  loadState,
  markInterruptedRuns,
  newRunId,
  pruneRuns,
  saveState,
  takeRequests,
  writeRun,
} from "./store";
import { isChangeTrigger, type Duty, type MateConfig, type RunRecord, type RunnerState } from "./types";
import { mateDefault, mateTunables } from "./tunables";
import { logTime } from "./log-time";

// 테스트에서는 PI_DESKTOP_MATE_TICK_MS로 줄인다
const TICK_MS = Number(process.env.PI_DESKTOP_MATE_TICK_MS) || mateDefault<number>("runner.tickMs");

/** 동시에 도는 임무 수의 상한 (설정 runner.maxParallel) */
function maxParallel(): number {
  return Math.max(1, Math.floor(mateTunables().num("runner.maxParallel")));
}

export interface RunnerOptions {
  paths: MatePaths;
  /** mate-kit 폴더 */
  kitDir: string;
  /** 실행마다 Pi 위치를 찾는다 (사용자가 Pi를 업데이트해도 따라가도록) */
  locatePi: () => Promise<PiLaunch>;
  build?: string;
  now?: () => number;
  /** 변화 계기의 git·poll 명령 실행 (테스트에서 바꿔 끼움) */
  exec?: Exec;
  /** Pi 실행 (테스트에서 바꿔 끼움) */
  runPi?: typeof runPi;
}

interface Pick {
  duty: Duty;
  reason: RunRecord["reason"];
  cause?: string;
  /** 관찰자 실행: 제안에 붙일 주제 */
  topic?: string;
  /** 관찰자 실행이 살펴보는 후보 (실패하면 다시 하려고 들고 다닌다) */
  job?: Candidate;
}

/** 끝난 Pi 세션을, 그 폴더(또는 상위 폴더)의 "작업을 마치면" 임무에 기다리는 변화로 남긴다 */
export function markSessionEnds(duties: Duty[], state: RunnerState, ended: SessionAggregate[], now: number): void {
  for (const session of ended) {
    for (const duty of duties) {
      if (!duty.enabled || duty.trigger.kind !== "session") continue;
      if (!isSameOrInside(session.cwd, duty.cwd)) continue;
      const entry = (state.duties[duty.id] ??= {});
      if (!entry.watch) continue; // 감시가 아직 자리 잡지 않음 (다음 확인부터)
      const edits = session.editedFiles.length;
      const cause = `Pi 세션이 끝남: "${session.firstPrompt ?? ""}"${edits ? ` (파일 ${edits}개 고침)` : ""}`;
      entry.watch = notePending(entry.watch, cause, now);
    }
  }
}

function isSameOrInside(child: string, parent: string): boolean {
  const norm = (p: string) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !/^[a-zA-Z]:/.test(rel));
}


export async function log(paths: MatePaths, message: string): Promise<void> {
  try {
    await mkdir(paths.runDir, { recursive: true });
    const size = await stat(paths.log).then((s) => s.size, () => 0);
    if (size > mateTunables().num("runner.logBytes")) await writeFile(paths.log, "", "utf8");
    await appendFile(paths.log, `${logTime()} ${message}\n`, "utf8");
  } catch {
    // 로그 실패로 실행을 멈추지 않는다
  }
}

/**
 * act 실행의 변경을 "승인 대기" 제안으로 인박스에 올린다. 올렸으면 true (작업 공간을 남김).
 * 변경이 없거나, 같은 패치를 이미 올렸으면 false (작업 공간을 지움).
 */
async function offerChange(options: RunnerOptions, duty: Duty, runId: string, ws: Workspace, outcome: RunOutcome): Promise<boolean> {
  const change = await collectChange(options.exec ?? execCommand, ws).catch(() => undefined);
  if (!change) return false;
  const n = change.info.files.length;
  const item = makeProposal(
    {
      title: `${duty.name}: 파일 ${n}개 고침`,
      summary: outcome.summary ?? "작업 공간에서 파일을 고쳤습니다. 내용을 보고 적용할지 정하세요.",
      // 고친 파일 안에 ```가 있어도 블록이 끊기지 않게 네 개로 감싼다. 앱은 diff 블록을 색·줄 번호로 보인다 (DiffView)
      detail: `\`\`\`\n${change.stat}\n\`\`\`\n\n\`\`\`\`diff\n${change.patch}\n\`\`\`\``,
      severity: "action",
    },
    { dutyId: duty.id, runId },
  );
  item.hash = createHash("sha256").update(`${duty.id}\n${change.patch}`).digest("hex").slice(0, 16);
  item.change = change.info;
  if (!(await appendProposal(options.paths.inbox, item))) return false;
  outcome.proposals += 1;
  outcome.changeFiles = n;
  return true;
}

/**
 * 임무 한 번을 실행하고 기록을 남긴다.
 * observe 단계는 제안 도구가 없으므로 마지막 답변을 인박스에 결과로 남긴다 (실행마다 한 건, 같은 내용은 중복 제거).
 */
export async function runDuty(
  options: RunnerOptions,
  duty: Duty,
  run: { reason: RunRecord["reason"]; cause?: string; runId?: string; topic?: string },
  signal?: AbortSignal,
): Promise<RunRecord> {
  const { paths } = options;
  const now = options.now ?? Date.now;
  const { reason, cause } = run;
  const runId = run.runId ?? newRunId(now());
  const config = await loadConfig(paths);
  const record: RunRecord = {
    id: runId,
    dutyId: duty.id,
    dutyName: duty.name,
    reason,
    ...(cause ? { cause } : {}),
    status: "running",
    startedAt: now(),
    model: duty.model ?? config.model,
    profile: duty.profile,
    ...(duty.id.startsWith("phone-") ? { remote: true } : {}),
  };
  await writeRun(paths, record);
  await log(paths, `run start ${runId} duty=${duty.id} reason=${reason} model=${record.model}`);
  // 설치 폴더가 없는 패키지는 세션에 올라가지 않아 그 도구를 쓸 수 없다 (스킬·MCP 탭의 "다시 설치")
  const missing = missingPackages(paths.home);
  if (missing.length > 0) await log(paths, `warn package folder missing (tools unavailable, reinstall in 스킬·MCP): ${missing.join(", ")}`);

  const exec = options.exec ?? execCommand;
  let outcome: RunOutcome;
  let workspace: Workspace | undefined;
  const blockedPath = join(paths.runDir, "blocked", `${runId}.jsonl`);
  try {
    // act는 사용자 폴더 대신 별도 작업 공간에서 돈다
    if (duty.profile === "act") workspace = await prepareWorkspace(exec, duty.cwd, paths.worktrees, runId);
    const [launch, extensions] = await Promise.all([options.locatePi(), extensionEntries(options.kitDir)]);
    outcome = await (options.runPi ?? runPi)(
      launch,
      {
        duty,
        ...(cause ? { cause } : {}),
        ...(run.topic ? { topic: run.topic } : {}),
        runId,
        model: record.model,
        extensions,
        packages: packageDirs(paths.home),
        packageTools: packageToolNames(paths.home),
        home: paths.home,
        isolationDir: isolationDirOf(options.kitDir),
        ...(duty.profile !== "observe" ? { installHints: await installHints(paths).catch(() => []) } : {}),
        inboxPath: paths.inbox,
        chatPath: paths.chat,
        blockedPath,
        sessionsDir: paths.sessions,
        timeoutSec: duty.timeoutSec ?? mateTunables().num("duty.defaultTimeoutSec"),
        maxCostUsd: duty.maxCostUsd ?? config.maxCostUsd,
        ...(workspace ? { workspace: { cwd: workspace.cwd, root: workspace.worktree } } : {}),
        ...(config.power.devCommands ? { power: { dev: true } } : {}),
      },
      signal,
    );
  } catch (error) {
    outcome = { status: "failed", error: (error as Error).message, costUsd: 0, tokens: 0, proposals: 0 };
  }

  if (workspace) {
    const kept = outcome.status === "done" && (await offerChange(options, duty, runId, workspace, outcome));
    if (!kept) await removeWorkspace(exec, workspace.repo, workspace.worktree, workspace.copy).catch(() => undefined);
  }

  if (duty.profile === "observe" && outcome.status === "done" && outcome.summary) {
    const item = makeProposal({ title: `${duty.name} 결과`, summary: outcome.summary }, { dutyId: duty.id, runId });
    if (await appendProposal(paths.inbox, item)) outcome.proposals += 1;
  }

  // 막힌 명령이 있어도 이미 고친 변경을 올렸으면, 다시 실행하지 않아도 된다고 알린다 (같은 일을 두 번 하지 않게)
  const offered = outcome.changeFiles ? `이 실행은 이미 파일 ${outcome.changeFiles}개를 고쳐 인박스에 올렸어요. 그 변경으로 충분하면 "허용하지 않음"을 눌러도 돼요 (다시 실행하면 같은 일을 처음부터 다시 해요).` : undefined;
  await askPermission(paths, duty, runId, blockedPath, now(), undefined, offered).catch((error: Error) => log(paths, `permission ask error ${error.message}`));

  const sessionFile = outcome.sessionId ? await findSessionFile(paths, outcome.sessionId) : undefined;
  const finished: RunRecord = {
    ...record,
    ...outcome,
    ...(sessionFile ? { sessionFile } : {}),
    ...(missing.length > 0 ? { missingPackages: missing } : {}),
    endedAt: now(),
  };
  await writeRun(paths, finished);
  await pruneRuns(paths);
  await log(paths, `run end ${runId} status=${finished.status}${finished.error ? ` error=${finished.error.split("\n")[0]}` : ""}`);
  return finished;
}

/**
 * 상주 실행기 (설계 DESIGN-MATE.md §2.3).
 * 30초마다(그리고 실행 요청 폴더가 바뀌면 바로) 요청과 시간표를 확인하고, 한 번에 하나씩 실행한다.
 */
export class Runner {
  private state: RunnerState = { duties: {}, today: { date: "", count: 0 } };
  private busy = false;
  private again = false;
  private timer: NodeJS.Timeout | undefined;
  private watcher: FSWatcher | undefined;
  private abort = new AbortController();
  /** "지금 실행" 요청 중 아직 실행하지 않은 임무 */
  private queue: string[] = [];
  /** 지금 도는 임무 (임무 id → 실행). 같은 임무는 한 번에 하나만 돈다 */
  private running = new Map<string, Promise<void>>();
  /** 상태 파일 쓰기를 차례로 한다 (동시에 도는 실행이 함께 쓰므로. Windows는 겹친 이름 바꾸기가 실패한다) */
  private saving: Promise<void> = Promise.resolve();
  private readonly watchers: ChangeWatchers;
  private readonly observer: Observer;
  private readonly system: SystemWatch;
  private remote: TelegramRemote | undefined;
  private telegramToken: string | undefined;
  private chat: ChatAgent | undefined;

  constructor(private readonly options: RunnerOptions) {
    this.watchers = new ChangeWatchers(options.exec, (message) => void log(options.paths, message));
    this.observer = new Observer(options.paths, options.exec ?? execCommand);
    this.system = new SystemWatch(options.paths, options.exec ?? execCommand, { save: () => this.save() });
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  async start(): Promise<void> {
    const { paths } = this.options;
    await mkdir(paths.requests, { recursive: true });
    this.state = await loadState(paths);
    // 지난번 실행기가 실행 도중 끝났다면(업데이트·종료) 그 실행 기록을 "중단됨"으로 바꾼다.
    // 그대로 두면 실행 기록에 "실행 중"으로 영영 남는다
    const interrupted = await markInterruptedRuns(paths, this.now()).catch(() => []);
    for (const run of interrupted) await log(paths, `run interrupted ${run.id} duty=${run.dutyId}`);
    delete this.state.current;
    delete this.state.running;
    delete this.state.waiting;
    this.state = { ...this.state, pid: process.pid, build: this.options.build, startedAt: this.now(), heartbeatAt: this.now() };
    await saveState(paths, this.state);
    await log(paths, `runner start pid=${process.pid}`);
    try {
      this.watcher = watch(paths.requests, () => void this.tick());
    } catch {
      // 감시를 못 해도 주기 확인으로 처리된다
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    // Mate 대화: 임무 실행과 따로 돌아, 임무가 도는 중에도 답한다
    const exec = this.options.exec ?? execCommand;
    this.chat = new ChatAgent({
      paths,
      kitDir: this.options.kitDir,
      locatePi: this.options.locatePi,
      exec,
      log: (message) => void log(paths, message),
      onEmergency: (by) => this.emergencyStop(by).then(() => undefined),
      ...(this.options.now ? { now: this.options.now } : {}),
    });
    await this.chat.start();
    // 휴대폰 연결: 앱이 봇 토큰을 넘겼을 때만. 임무 실행과 따로 돌아 버튼에 바로 답한다
    this.setTelegramToken(process.env[TELEGRAM_TOKEN_ENV]);
    await this.tick();
  }

  /**
   * 휴대폰 연결을 이 봇 토큰으로 켜거나(바뀌었으면 다시) 끈다.
   * 로컬은 실행기를 띄울 때 환경 변수로, 원격은 앱이 붙은 뒤 RPC로 넘긴다. 토큰은 메모리에만 두고 디스크에 쓰지 않는다
   * (설계 DESIGN-MATE-REMOTE.md §5). 그래서 원격 실행기가 다시 뜨면 앱이 붙을 때까지 휴대폰 연결이 쉰다.
   */
  setTelegramToken(token: string | undefined): void {
    if (token === this.telegramToken || !this.chat) return;
    this.remote?.stop();
    this.remote = undefined;
    this.telegramToken = token || undefined;
    if (!this.telegramToken) return;
    const { paths } = this.options;
    this.remote = new TelegramRemote(paths, this.telegramToken, this.options.exec ?? execCommand, (message) => void log(paths, message), this.chat);
    this.remote.systemProxy = this.systemProxy;
    this.remote.start();
  }

  /**
   * 비상 정지 (emergency.ts): 잠그고, 도는 임무·대화의 Pi를 바로 끝내고, 기다리던 요청을 버린다.
   * 휴대폰 연결은 끊지 않는다 (잠겼다는 답과 /status는 받는다). 잠금은 앱에서만 푼다.
   */
  async emergencyStop(by: LockSource, reason?: string): Promise<EmergencyLock> {
    const { paths } = this.options;
    const lock = await writeLock(paths, by, this.now(), reason);
    this.queue = [];
    await takeRequests(paths).catch(() => []);
    // 도는 실행을 끝낸다. 새 신호로 바꿔 두어야 잠금을 푼 뒤 실행할 수 있다
    const running = this.running.size;
    this.abort.abort();
    this.abort = new AbortController();
    this.chat?.cancelWork();
    await log(paths, `EMERGENCY STOP by=${by} running=${running}`);
    return lock;
  }

  /** PC의 프록시 설정 (앱이 Electron으로 알아내 알려 준다). 텔레그램 프록시가 auto일 때 쓴다 (remote/proxy.ts) */
  private systemProxy: string | undefined;

  setSystemProxy(url: string | undefined): void {
    this.systemProxy = url || undefined;
    if (this.remote) {
      this.remote.systemProxy = this.systemProxy;
      this.remote.retryNow();
    }
  }

  /** 휴대폰 연결을 기다리지 않고 지금 다시 시도한다 (앱의 "지금 다시 시도") */
  telegramRetry(): void {
    this.remote?.retryNow();
  }

  /** 휴대폰 연결(텔레그램 폴링)이 켜져 있는가 */
  get phoneActive(): boolean {
    return !!this.remote;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.watcher?.close();
    this.watchers.dispose();
    this.remote?.stop();
    this.chat?.stop();
    // 도는 실행이 있으면 abort 신호로 Pi 프로세스 트리를 끝낸다
    this.abort.abort();
    await log(this.options.paths, `runner stop pid=${process.pid}`);
  }

  /** 상태 파일을 쓴다 (앞선 쓰기가 끝난 뒤에) */
  private save(): Promise<void> {
    const { paths } = this.options;
    this.saving = this.saving.then(() => saveState(paths, this.state)).catch((error: Error) => log(paths, `state save error ${error.message}`));
    return this.saving;
  }

  /**
   * 요청 → 시간표 순으로 할 일을 골라, 동시 실행 상한(runner.maxParallel)까지 띄운다. 실행은 기다리지 않는다.
   * 실행이 끝나면 다시 확인한다. 확인하는 동안 다시 깨우는 신호가 오면(요청 파일이 막 생김) 한 번 더 확인한다.
   * 그러지 않으면 그 요청이 다음 주기 확인(30초)까지 밀린다.
   */
  async tick(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      // 비상 정지로 잠겼으면 아무것도 실행하지 않는다 (요청도 쌓지 않고 버린다, emergency.ts)
      if (await readLock(this.options.paths)) {
        // 앱·트레이가 잠금 파일만 썼어도(실행기에 붙지 않은 채) 도는 실행을 끝낸다
        if (this.running.size > 0 || this.chat?.busy) {
          this.abort.abort();
          this.abort = new AbortController();
          this.chat?.cancelWork();
          await log(this.options.paths, "EMERGENCY STOP (lock file) running stopped");
        }
        await this.heartbeat();
        await takeRequests(this.options.paths).catch(() => []);
        this.queue = [];
        return;
      }
      do {
        this.again = false;
        await this.heartbeat();
        let housekeeping = true;
        while (!this.abort.signal.aborted && this.running.size < maxParallel()) {
          const next = await this.pickNext(housekeeping);
          housekeeping = false;
          if (!next) break;
          this.launch(next);
        }
        await this.saveWaiting();
      } while (this.again && !this.abort.signal.aborted);
    } catch (error) {
      await log(this.options.paths, `tick error ${(error as Error).stack ?? error}`);
    } finally {
      this.busy = false;
    }
  }

  /** 한 실행을 띄운다. 끝나면 목록에서 빼고 다시 확인한다 */
  private launch(pick: Pick): void {
    const id = pick.duty.id;
    const run = this.execute(pick)
      .catch((error: Error) => log(this.options.paths, `run error ${id} ${error.stack ?? error.message}`))
      .finally(() => {
        this.running.delete(id);
        if (!this.abort.signal.aborted) void this.tick();
      });
    this.running.set(id, run);
  }

  /** 기다리는 "지금 실행" 요청을 상태에 남긴다 (화면이 "대기 중"으로 보인다) */
  private async saveWaiting(): Promise<void> {
    const waiting = [...new Set(this.queue)];
    const before = this.state.waiting ?? [];
    if (waiting.length === before.length && waiting.every((id, i) => before[i] === id)) return;
    if (waiting.length) this.state.waiting = waiting;
    else delete this.state.waiting;
    await this.save();
  }

  /** 테스트용: 지금 도는 실행이 모두 끝날 때까지 기다린다 */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0 || this.busy) await Promise.race([...this.running.values(), new Promise((r) => setTimeout(r, 20))]);
  }

  /**
   * 다음에 띄울 일을 고른다. 이미 도는 임무는 고르지 않는다 (요청은 끝날 때까지 기다린다).
   * @param housekeeping 변화 감지·활동 관찰·시스템 관찰도 한다 (한 번의 확인에 한 번만)
   */
  private async pickNext(housekeeping = true): Promise<Pick | undefined> {
    const { paths } = this.options;
    const requests = await takeRequests(paths);
    for (const request of requests) this.queue.push(request.dutyId);
    for (let i = 0; i < this.queue.length; ) {
      const id = this.queue[i]!;
      if (this.running.has(id)) {
        i++;
        continue;
      }
      this.queue.splice(i, 1);
      // 같은 임무를 여러 번 눌렀으면 한 번만 돈다
      while (this.queue.includes(id) && !this.running.has(id)) this.queue.splice(this.queue.indexOf(id), 1);
      const duty = await getDuty(paths, id);
      if (duty) return { duty, reason: "manual" };
    }
    if (!housekeeping && this.running.size > 0) {
      // 같은 확인 안의 두 번째 고르기: 관찰은 다시 하지 않고 시간표만 본다
      return this.dueDuty(await listDuties(paths), await loadConfig(paths));
    }
    const today = localDateKey(this.now());
    if (this.state.today.date !== today) this.state.today = { date: today, count: 0, costUsd: 0 };
    const duties = await listDuties(paths);
    // 일시 정지·상한 중에도 변화는 기록해 둔다 (기준이 어긋나지 않게)
    await this.watchers.refresh(duties, () => this.state, this.now());
    const config = await loadConfig(paths);
    // 관찰 현황: 이번 확인 시각 (화면의 "지금 관찰 중")
    if (config.observe.enabled || config.observe.system.health || config.observe.system.habits || config.observe.system.apps) {
      liveOf(this.state, this.now()).tickAt = this.now();
      liveForget(this.state, config);
    } else delete this.state.live;
    // 활동 관찰: 끝난 Pi 세션을 "작업을 마치면" 임무에 변화로 알린다
    const observed = await this.observer.tick(this.state, config, this.now()).catch(async (error: Error) => {
      await log(paths, `observe error ${error.stack ?? error.message}`);
      return { ended: [] };
    });
    markSessionEnds(duties, this.state, observed.ended, this.now());
    // 시스템 관찰: 켠 출처만 정해진 간격으로 읽고, 규칙 알림·되풀이 작업 질문을 남긴다
    await this.system.tick(this.state, config, this.now()).catch((error: Error) => log(paths, `system watch error ${error.stack ?? error.message}`));
    const due = this.dueDuty(duties, config);
    if (due || config.paused || this.state.today.count >= config.dailyRunLimit) return due;
    // 관찰자·시스템 분석은 다른 실행이 없을 때만 한다 (사용자의 임무를 먼저)
    if (this.running.size > 0) return undefined;
    // 할 임무가 없고 사용자가 쉬는 중이면 관찰자가 후보 하나를 살펴본다
    const job = this.observer.nextJob(this.state, config, this.now());
    if (job) return { duty: observerDuty(job, this.now()), reason: "observe", cause: job.title, topic: job.topic, job };
    // 하루 한 번 시스템 관찰 요약을 모델에게 보내 제안받는다 (켰을 때만)
    const systemJob = await this.system.nextJob(this.state, config, this.now()).catch(() => undefined);
    if (systemJob) return { duty: systemJob, reason: "observe", cause: "시스템 관찰 요약", topic: SYSTEM_TOPICS.digest };
    return undefined;
  }

  /** 시간표·변화로 돌 때가 된 임무 (도는 중인 것은 빼고) */
  private dueDuty(duties: Duty[], config: MateConfig): Pick | undefined {
    if (config.paused || this.state.today.count >= config.dailyRunLimit) return undefined;
    for (const duty of duties) {
      if (this.running.has(duty.id)) continue;
      const entry = this.state.duties[duty.id];
      if (!isDue(duty, entry?.lastRunAt, this.now(), entry?.watch)) continue;
      if (!isChangeTrigger(duty.trigger)) return { duty, reason: "schedule" };
      return { duty, reason: "change", ...(entry?.watch?.pending ? { cause: entry.watch.pending.cause } : {}) };
    }
    return undefined;
  }

  private async execute({ duty, reason, cause, topic, job }: Pick): Promise<void> {
    const { paths } = this.options;
    const startedAt = this.now();
    // 실패해도 마지막 실행 시각을 남겨, 같은 임무를 곧바로 다시 돌리지 않는다
    this.state.duties[duty.id] = { ...this.state.duties[duty.id], lastRunAt: startedAt };
    if (reason !== "manual") this.state.today.count += 1;
    const runId = newRunId(startedAt);
    const now = { runId, dutyId: duty.id, startedAt, ...(cause && reason === "observe" ? { cause } : {}) };
    this.state.running = [...(this.state.running ?? []).filter((r) => r.dutyId !== duty.id), now];
    this.state.current = now;
    await this.save();
    const record = await runDuty(this.options, duty, { reason, ...(cause ? { cause } : {}), ...(topic ? { topic } : {}), runId }, this.abort.signal);
    // 관찰자 실행은 활동 기록에도 남긴다 (무엇을 살펴봤고 제안을 몇 개 남겼는지)
    if (reason === "observe") {
      const durationMs = this.now() - startedAt;
      await recordActivity(paths, {
        at: this.now(),
        kind: "observer-run",
        runId,
        cause: cause ?? duty.name,
        ...(topic ? { topic } : {}),
        status: record.status,
        proposals: record.proposals ?? 0,
        durationMs,
        ...(record.costUsd ? { costUsd: record.costUsd } : {}),
      });
      // 실패하면 (API 키 만료 등) 그 일을 버리지 않고 잠시 뒤·"다시 살펴보기" 때 다시 한다
      if (topic === SYSTEM_TOPICS.digest) this.system.afterRun(this.state, record.status === "done", this.now());
      else if (job) this.observer.afterRun(this.state, job, record.status, this.now());
      if (topic === SYSTEM_TOPICS.digest) {
        const prev = this.state.live?.steps.analysis;
        liveStep(this.state, "analysis", this.now(), record.status === "done" ? `요약을 살펴봄 · 제안 ${record.proposals ?? 0}개` : `요약 분석 실패 (${record.status})`, {
          ok: record.status === "done",
          ...(prev?.next !== undefined ? { next: prev.next } : {}),
        });
      }
    }
    // 실행하는 동안 생긴 변화는 남기고, 실행 전 변화만 처리한 것으로 본다
    const entry = this.state.duties[duty.id] ?? {};
    const watch = entry.watch && entry.watch.pending && entry.watch.pending.lastAt <= startedAt ? { ...entry.watch, pending: undefined } : entry.watch;
    this.state.duties[duty.id] = { ...entry, lastRunAt: startedAt, lastStatus: record.status, ...(watch ? { watch } : {}) };
    this.state.today.costUsd = (this.state.today.costUsd ?? 0) + (record.costUsd ?? 0);
    this.state.running = (this.state.running ?? []).filter((r) => r.runId !== runId);
    if (this.state.running.length) this.state.current = this.state.running.at(-1)!;
    else {
      delete this.state.running;
      delete this.state.current;
    }
    await this.save();
  }

  /** "다시 살펴보기": 실패한 관찰자 실행·시스템 요약 분석을 바로 다시 한다 (API 키를 고친 뒤). 다시 할 일 수 */
  async retryObservations(): Promise<number> {
    const count = this.observer.retryFailed(this.state) + (this.system.retryAnalysis(this.state) ? 1 : 0);
    await this.save();
    if (count) void this.tick();
    return count;
  }

  /** 시스템 관찰이 모은 기록을 지운다. 읽은 위치는 남겨, 지운 기록을 다시 읽어 오지 않게 한다 */
  async clearSystem(): Promise<void> {
    const st = this.state.system;
    if (!st) return;
    this.state.system = { ...emptySystemState(this.now()), history: st.history, ...(st.healthCursor ? { healthCursor: st.healthCursor } : {}) };
    await this.save();
  }

  private async heartbeat(): Promise<void> {
    this.state.heartbeatAt = this.now();
    await this.save();
  }
}

// ── 하나만 돌기 ──

export function isAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: 있지만 신호를 보낼 권한이 없음 (살아 있음)
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function readPid(paths: MatePaths): Promise<number | undefined> {
  const text = await readFile(paths.pid, "utf8").catch(() => "");
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/**
 * 다른 실행기가 돌고 있으면 false. 아니면 자기 pid를 기록한다.
 * running: 그 pid가 실행기인지. 살아 있는 것만 보면 재부팅 뒤 같은 번호를 받은 다른 프로그램을 실행기로 안다 (#271, runner-alive.ts)
 */
export async function acquirePid(paths: MatePaths, running: (pid: number) => Promise<boolean> = async (pid) => isAlive(pid)): Promise<boolean> {
  await mkdir(paths.runDir, { recursive: true });
  const existing = await readPid(paths);
  if (existing && existing !== process.pid && (await running(existing))) return false;
  await writeFile(paths.pid, String(process.pid), "utf8");
  // 동시에 둘이 떴다면 나중에 쓴 쪽만 남는다
  await new Promise((r) => setTimeout(r, 50));
  return (await readPid(paths)) === process.pid;
}

export async function releasePid(paths: MatePaths): Promise<void> {
  if ((await readPid(paths)) === process.pid) await rm(paths.pid, { force: true });
}

/**
 * 실행기를 끝내고, 끝난 것을 확인하면 pid 파일을 지운다. 끝났으면 true.
 * pid가 실행기인지는 부르는 쪽이 먼저 확인한다 (runner-alive.ts isRunner). 아니면 관계없는 프로그램을 끝낸다 (#271).
 * Windows의 kill은 강제 종료라 실행기가 releasePid를 못 하고 pid 파일이 남는다.
 * 남은 pid가 다른 프로세스에 재사용되면 다음 start·acquirePid가 그 프로세스를 실행기로 알고
 * 새 실행기를 띄우지 않는다 (start는 "started"라 답하지만 아무 실행기도 돌지 않음).
 */
export async function killRunner(paths: MatePaths, pid: number, waitMs = 5_000): Promise<boolean> {
  try {
    process.kill(pid);
  } catch {
    // 이미 끝남
  }
  for (const end = Date.now() + waitMs; isAlive(pid) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  if (isAlive(pid)) return false;
  // 그사이 새 실행기가 자기 pid를 썼으면 건드리지 않는다
  if ((await readPid(paths)) === pid) await rm(paths.pid, { force: true });
  return true;
}

export async function fileHash(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex").slice(0, 16);
}
