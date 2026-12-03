import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PC_OPTIONS, readChat } from "@pi-desktop/mate-kit";
import { addChatRequest, ChatAgent } from "../src/chat/chat-agent";
import { clearLock, readLock, UNLOCK_PHRASE } from "../src/emergency";
import type { RunInput } from "../src/executor";
import { piEnv } from "../src/executor";
import { matePaths, type MatePaths } from "../src/paths";
import { readPcLog } from "../src/pc-command";
import { parseCommand } from "../src/remote/messages";
import { loadConfig, saveConfig, saveDuty, takeRequests, addRequest } from "../src/store";

describe("PC 원격 작업과 비상 정지 (docs/MATE-REMOTE-CONTROL.md)", () => {
  let paths: MatePaths;
  let agent: ChatAgent;
  let calls: RunInput[];
  let clock: number;
  const kitDir = join(__dirname, "..", "..", "mate-kit");

  beforeEach(async () => {
    paths = matePaths(await mkdtemp(join(tmpdir(), "mate-power-")));
    calls = [];
    clock = 1_000_000;
    agent = new ChatAgent({
      paths,
      kitDir,
      locatePi: async () => ({ cliPath: "pi" }),
      exec: async () => ({ code: 1, stdout: "" }),
      log: () => {},
      now: () => clock,
      runPi: (async (_l: unknown, input: RunInput) => {
        calls.push(input);
        return { status: "done", costUsd: 0, tokens: 1, proposals: 0, summary: "알겠어요" };
      }) as never,
    });
  });
  afterEach(async () => {
    agent.stop();
    await rm(paths.home, { recursive: true, force: true });
  });

  const answer = async (questionText: RegExp, text: string) => {
    const q = (await readChat(paths.chat)).filter((l) => l.kind === "question" && questionText.test(l.text)).at(-1)!;
    await addChatRequest(paths, { text, source: "telegram", answerTo: q.id });
    await agent.pump();
  };

  it("PC 조작은 보안 안내에 동의해 켜야 되고, 대화가 켤 수는 없다", async () => {
    expect(await agent.doAction({ action: "pc_command", command: "echo hi" }, "telegram")).toMatch(/꺼져 있어요/);
    // 동의 기록 없이 켜려 하면 꺼진 채로 둔다
    await saveConfig(paths, { power: { pcControl: true } });
    expect((await loadConfig(paths)).power.pcControl).toBe(false);
    await expect(agent.doAction({ action: "set_config", setting: "power", value: true }, "telegram")).rejects.toThrow(/모르는 설정/);
  });

  it("명령 전체를 보여 주고 [실행]을 눌러야 실행하며, 결과와 기록을 남긴다", async () => {
    await saveConfig(paths, { power: { pcControl: true, pcControlAckAt: clock } });
    expect(await agent.doAction({ action: "pc_command", command: "echo mate-pc-ok", reason: "시험" }, "telegram")).toMatch(/골라 주세요/);
    const question = (await readChat(paths.chat)).find((l) => l.kind === "question")!;
    expect(question.text).toContain("echo mate-pc-ok");
    expect(question.options).toEqual([...PC_OPTIONS]);
    // "응" 같은 말로는 실행하지 않는다 (버튼만)
    await answer(/echo mate-pc-ok/, "응");
    expect((await readPcLog(paths)).map((r) => r.status)).toEqual(["asked"]);
    await answer(/echo mate-pc-ok/, "실행");
    const log = await readPcLog(paths);
    expect(log[0]).toMatchObject({ status: "ran", exitCode: 0, source: "telegram" });
    expect(log[0]!.output).toContain("mate-pc-ok");
    expect((await readChat(paths.chat)).at(-1)!.text).toMatch(/✅ 실행했어요[\s\S]*mate-pc-ok/);
  }, 30_000);

  it("10분이 지난 승인과 거절은 실행하지 않는다", async () => {
    await saveConfig(paths, { power: { pcControl: true, pcControlAckAt: clock } });
    await agent.doAction({ action: "pc_command", command: "echo late" }, "telegram");
    clock += 11 * 60_000;
    await answer(/echo late/, "실행");
    expect((await readPcLog(paths))[0]!.status).toBe("expired");
    await agent.doAction({ action: "pc_command", command: "echo no" }, "telegram");
    await answer(/echo no/, "거절");
    expect((await readPcLog(paths))[0]!.status).toBe("denied");
  });

  it("비상 정지: 잠그고 위험한 기능을 끄며, 잠긴 동안 아무것도 하지 않고, 앱에서 확인 글로만 푼다", async () => {
    await saveConfig(paths, { power: { pcControl: true, pcControlAckAt: clock, devCommands: true }, telegram: { allowFix: true } });
    await saveDuty(paths, { id: "brief", name: "브리핑", cwd: "/w", prompt: "p", profile: "observe", trigger: { kind: "manual" } });
    await addRequest(paths, "brief", clock);
    expect(parseCommand("비상정지")).toEqual({ kind: "emergency" });
    expect(parseCommand("/stop")).toEqual({ kind: "emergency" });
    agent.submit({ text: "/stop", source: "telegram" });
    for (let i = 0; i < 50 && !existsSync(paths.lock); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    expect(await readLock(paths)).toMatchObject({ by: "telegram" });
    expect((await loadConfig(paths)).power).toMatchObject({ pcControl: false, devCommands: false });
    expect((await loadConfig(paths)).telegram.allowFix).toBe(false);
    expect((await readChat(paths.chat)).at(-1)!.text).toMatch(/비상 정지했어요/);
    // 잠긴 동안: 대화도 명령도 하지 않는다
    await addChatRequest(paths, { text: "디스크 정리해 줘", source: "telegram" });
    await agent.pump();
    expect(calls).toHaveLength(0);
    expect((await readChat(paths.chat)).at(-1)!.text).toMatch(/잠겨 있어요/);
    // 앱의 잠금 해제는 확인 글을 그대로 받아야 한다
    await expect(clearLock(paths, "해제")).rejects.toThrow(UNLOCK_PHRASE);
    await clearLock(paths, UNLOCK_PHRASE);
    expect(await readLock(paths)).toBeUndefined();
    // 풀어도 위험한 기능은 꺼진 채다 (다시 켜야 한다)
    expect((await loadConfig(paths)).power.pcControl).toBe(false);
    await takeRequests(paths);
  });

  it("개발 모드는 고치기 작업 공간에서만, PC 조작은 대화에만 환경으로 알린다", () => {
    const base = { duty: { id: "d", name: "d", cwd: "/w", prompt: "p", profile: "act", trigger: { kind: "manual" } }, runId: "r", home: "/h", inboxPath: "/i" } as unknown as RunInput;
    expect(piEnv({ ...base, power: { dev: true }, workspace: { cwd: "/ws", root: "/ws" } }, "act").PI_DESKTOP_MATE_DEV).toBe("1");
    expect(piEnv({ ...base, power: { dev: true } }, "act").PI_DESKTOP_MATE_DEV).toBeUndefined();
    expect(piEnv({ ...base, power: { dev: true }, workspace: { cwd: "/ws", root: "/ws" } }, "propose").PI_DESKTOP_MATE_DEV).toBeUndefined();
    expect(piEnv({ ...base, power: { pc: true } }, "observe").PI_DESKTOP_MATE_PC).toBeUndefined();
  });
});
