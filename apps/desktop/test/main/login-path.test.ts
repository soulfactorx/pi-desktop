import { delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import { commonBinDirs, extractPath, mergePath } from "../../src/main/login-path";

describe("로그인 셸 PATH (이슈 #256)", () => {
  it("셸 PATH를 앞에, 원래 PATH를 뒤에 두고 겹치는 것은 한 번만", () => {
    const merged = mergePath(["/usr/bin", "/bin"].join(delimiter), ["/opt/homebrew/bin", "/usr/bin"].join(delimiter), ["/usr/local/bin", "/bin"]);
    expect(merged.split(delimiter)).toEqual(["/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/local/bin"]);
  });

  it("셸을 읽지 못해도 흔한 폴더를 더한다", () => {
    expect(mergePath("/usr/bin", undefined, ["/usr/local/bin"]).split(delimiter)).toEqual(["/usr/bin", "/usr/local/bin"]);
  });

  it("셸 설정이 찍은 다른 글 사이에서 PATH만 꺼낸다", () => {
    expect(extractPath("Welcome!\n__PI_DESKTOP_PATH_START__/opt/homebrew/bin:/usr/bin__PI_DESKTOP_PATH_END__")).toBe("/opt/homebrew/bin:/usr/bin");
    expect(extractPath("no markers")).toBeUndefined();
  });

  it("macOS는 Homebrew 폴더를 먼저 본다", () => {
    expect(commonBinDirs("/Users/me", "darwin").slice(0, 2)).toEqual(["/opt/homebrew/bin", "/usr/local/bin"]);
  });
});
