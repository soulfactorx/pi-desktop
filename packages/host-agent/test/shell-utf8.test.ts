import { describe, expect, it } from "vitest";
import { BASH_ENV_SCRIPT, utf8ShellEnv } from "../src/shell-utf8";

describe("Windows 한글 출력 (utf8ShellEnv)", () => {
  const script = () => "C:/Users/me/.pi-desktop/bash-utf8.sh";

  it("Windows에서 Pi를 띄울 때 코드 페이지·파이썬·git 설정을 더한다", () => {
    expect(utf8ShellEnv({}, "win32", script)).toEqual({
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.quotepath",
      GIT_CONFIG_VALUE_0: "false",
      BASH_ENV: "C:/Users/me/.pi-desktop/bash-utf8.sh",
    });
    expect(BASH_ENV_SCRIPT).toContain("chcp.com 65001");
    expect(BASH_ENV_SCRIPT).not.toContain("\r");
  });

  it("사용자가 정한 값은 두고, 사용자의 BASH_ENV는 이어서 읽게 한다", () => {
    const extra = utf8ShellEnv({ PYTHONIOENCODING: "cp949", GIT_CONFIG_COUNT: "2", BASH_ENV: "/c/me/env.sh" }, "win32", script);
    expect(extra).toEqual({ PYTHONUTF8: "1", BASH_ENV: "C:/Users/me/.pi-desktop/bash-utf8.sh", PI_DESKTOP_USER_BASH_ENV: "/c/me/env.sh" });
    // 이미 우리 파일이면 다시 감싸지 않는다
    expect(utf8ShellEnv({ BASH_ENV: script() }, "win32", script).PI_DESKTOP_USER_BASH_ENV).toBeUndefined();
  });

  it("Windows가 아니거나 끄면 아무것도 더하지 않고, 파일을 못 쓰면 BASH_ENV만 뺀다", () => {
    expect(utf8ShellEnv({}, "linux", script)).toEqual({});
    expect(utf8ShellEnv({ PI_DESKTOP_NO_UTF8: "1" }, "win32", script)).toEqual({});
    expect(utf8ShellEnv({}, "win32", () => undefined).BASH_ENV).toBeUndefined();
  });
});
