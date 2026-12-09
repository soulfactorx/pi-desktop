import { describe, expect, it } from "vitest";
import type { InheritInfo } from "@pi-desktop/host-protocol/messages";
import type { ChatItem } from "../../src/renderer/chat-state";
import { inheritSummary, relativeTo, touchedFiles } from "../../src/renderer/session-env";

const tool = (toolName: string, args: unknown, status: "done" | "error" = "done"): ChatItem => ({
  kind: "tool",
  key: `${toolName}-${Math.random()}`,
  toolCallId: "t",
  toolName,
  args,
  status,
  output: "",
});

describe("touchedFiles (이 세션이 다룬 파일)", () => {
  it("read·edit·write 툴의 경로를 모아 최근 것부터, 같은 파일은 하나로 합친다", () => {
    const items: ChatItem[] = [
      tool("read", { path: "src/a.ts" }),
      tool("edit", { path: "/work/proj/src/a.ts" }),
      tool("write", { path: "notes.md" }),
      tool("bash", { command: "rm x" }),
      tool("read", { path: "/etc/hosts" }),
      tool("edit", { path: "broken.ts" }, "error"),
    ];
    const files = touchedFiles(items, "/work/proj");
    expect(files.map((f) => [f.shown, f.actions, f.count])).toEqual([
      ["/etc/hosts", ["read"], 1],
      ["notes.md", ["write"], 1],
      ["src/a.ts", ["read", "edit"], 2],
    ]);
  });

  it("Windows 경로도 작업 폴더 기준으로 줄인다", () => {
    expect(relativeTo("C:\\work\\proj\\src\\b.ts", "c:\\work\\proj")).toBe("src/b.ts");
    expect(relativeTo("/work/projx/a", "/work/proj")).toBe("/work/projx/a");
  });
});

describe("inheritSummary", () => {
  const base: InheritInfo = { cwd: "/p/sub", mode: "inherit", explicit: false, ownConfig: false, sources: [] };
  it("물려받는 개수·하위 전용·신뢰 안 함을 한 줄로", () => {
    expect(inheritSummary(base)).toBe("물려받을 상위 폴더 리소스가 없습니다");
    expect(inheritSummary({ ...base, mode: "own" })).toContain("하위 전용");
    expect(
      inheritSummary({ ...base, ownConfig: true, sources: [{ dir: "/p", status: "used", skills: ["s"], prompts: ["a", "b"], extensions: [] }] }),
    ).toBe("상위 폴더 1곳에서 3개를 물려받습니다 (상속 + 이 폴더)");
    expect(inheritSummary({ ...base, sources: [{ dir: "/q", status: "untrusted", skills: [], prompts: [], extensions: [] }] })).toContain("신뢰하지 않은");
  });
});
