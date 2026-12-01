import { describe, expect, it } from "vitest";
import { buildIssue, issueUrl, MAX_URL_LENGTH, parseHideWords, redactText, REPORT_MARKER, type ReportDraft } from "../../src/shared/report";

describe("문제 알리기: 가리기 (redactText)", () => {
  it("API 키·토큰·JWT·Bearer·이름 붙은 비밀 값을 가린다", () => {
    const text = [
      "key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv",
      "gh ghp_abcdefghijklmnopqrstuvwxyz0123",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "Authorization: Bearer abcdefghijklmnop1234",
      'config {"apiKey": "my-secret-value"} password=hunter22',
      "https://user:pa55word@registry.example.com/npm",
    ].join("\n");
    const { text: out, count } = redactText(text);
    expect(out).not.toMatch(/sk-ant-api03|ghp_abc|eyJzdWIi|abcdefghijklmnop1234|my-secret-value|hunter22|pa55word/);
    expect(out).toContain("<API 키 숨김>");
    expect(out).toContain("<GitHub 토큰 숨김>");
    expect(out).toContain("<계정 숨김>@registry.example.com");
    expect(count).toBeGreaterThanOrEqual(6);
  });

  it("메일·집 폴더의 사용자 이름·IP를 가리고, 버전 번호와 127.0.0.1은 남긴다", () => {
    const { text } = redactText(
      "C:\\Users\\hong\\AppData\\Roaming\\npm and /home/kim/.pi and /Users/lee/x mail hong@corp.co.kr host 10.20.30.40 local 127.0.0.1 chrome 130.0.6723.191 pi 1.7.0",
    );
    expect(text).toContain("C:\\Users\\<사용자>\\AppData");
    expect(text).toContain("/home/<사용자>/.pi");
    expect(text).toContain("/Users/<사용자>/x");
    expect(text).toContain("<메일 숨김>");
    expect(text).toContain("<IP 숨김>");
    expect(text).toContain("127.0.0.1");
    expect(text).toContain("130.0.6723.191");
    expect(text).toContain("pi 1.7.0");
  });

  it("경로·평범한 글은 그대로 두고, 섞인 긴 값은 가린다", () => {
    const path = "apps/desktop/src/renderer/components/really-long-file-name-for-testing.tsx";
    expect(redactText(path).text).toBe(path);
    expect(redactText("totalTokens: 1234, max_tokens: 4096").text).toBe("totalTokens: 1234, max_tokens: 4096");
    expect(redactText("id Ab3dEf7hIj9kLmN0pQr2StU4vWx6Yz81").text).toBe("id <긴 값 숨김>");
    expect(redactText("commit 0123456789abcdef0123456789abcdef01234567").text).toBe("commit <긴 값 숨김>");
  });

  it("사용자가 정한 말을 대소문자 없이 가린다", () => {
    expect(parseHideWords("우리회사, Project-X\n a ,우리회사")).toEqual(["우리회사", "Project-X"]);
    const { text, count } = redactText("우리회사의 project-x 저장소", ["우리회사", "Project-X"]);
    expect(text).toBe("<가림>의 <가림> 저장소");
    expect(count).toBe(2);
  });
});

const draft = (over: Partial<ReportDraft> = {}): ReportDraft => ({
  kind: "bug",
  title: "사이드바 오류",
  description: "C:\\Users\\hong\\proj 를 열면 에러",
  steps: "1. 앱을 연다",
  expected: "목록이 보인다",
  workspace: "pi",
  target: {
    workspace: "pi",
    path: "div.app › aside.sidebar › div.history-error",
    label: "세션 기록",
    text: "Cannot find module memory.mjs token=abcdef123456",
    selection: "memory.mjs",
    rect: { x: 10, y: 20, w: 200, h: 40 },
    viewport: { w: 1200, h: 800 },
  },
  system: {
    app: "0.7.47",
    shell: "electron",
    packaged: true,
    platform: "win32",
    osRelease: "10.0.22631",
    arch: "x64",
    versions: { node: "24.1.0", electron: "44.9.1" },
    locale: "ko",
    uptimeSec: 100,
    errors: [{ at: 2, source: "main", level: "error", message: "boom at /home/kim/x" }],
    actions: [{ at: 1, summary: "Pi 업데이트 (pi)", ok: false, error: "SELF_SIGNED_CERT_IN_CHAIN" }],
  },
  pi: {
    connection: "connected",
    host: { kind: "local", agentVersion: "0.9.1", platform: "win32", node: "24.1.0" },
    session: { state: "running", busy: false, piVersion: "1.7.0", model: "anthropic/claude-x", items: 12 },
    notices: ["Pi 오류"],
    tools: [{ name: "bash", status: "error", exitCode: 1, output: "npm ERR! hong@corp.com" }],
  },
  clientErrors: [{ at: 3, source: "renderer", level: "warn", message: "warn" }],
  client: { userAgent: "UA", screen: { w: 1920, h: 1080, dpr: 1 } },
  hide: [],
  include: { target: true, errors: true, actions: true, pi: true },
  ...over,
});

describe("문제 알리기: 이슈 본문 (buildIssue)", () => {
  it("제목에 종류와 작업 공간을 붙이고, 본문에 표식·위치·환경·처리 안내·JSON을 담는다", () => {
    const issue = buildIssue(draft());
    expect(issue.title).toBe("[버그] Pi: 사이드바 오류");
    expect(issue.labels).toEqual(["bug", "app-report"]);
    expect(issue.body.startsWith(REPORT_MARKER)).toBe(true);
    for (const part of ["## 무엇이 문제인가요", "## 재현 순서", "## 기대한 동작", "## 위치", "aside.sidebar", "## 환경", "Pi Desktop 0.7.47", "Pi 1.7.0", "## 처리 안내 (Claude)", "apps/desktop/src/renderer", "```json"]) {
      expect(issue.body, part).toContain(part);
    }
    const json = /```json\n([\s\S]*?)\n```/.exec(issue.body)![1]!;
    const data = JSON.parse(json);
    expect(data).toMatchObject({ v: 1, kind: "bug", workspace: "pi", app: { version: "0.7.47" }, target: { selection: "memory.mjs" } });
    expect(data.errors.map((e: { source: string }) => e.source)).toEqual(["renderer", "main"]);
  });

  it("본문의 모든 글(설명·주변 내용·오류·툴 출력)을 가린다", () => {
    const issue = buildIssue(draft());
    expect(issue.body).not.toMatch(/hong|kim|abcdef123456|corp\.com/);
    expect(issue.masked).toBeGreaterThanOrEqual(4);
  });

  it("끈 묶음은 담지 않고, 다른 작업 공간이면 Pi 탭 상태를 빼고 그 코드 위치를 안내한다", () => {
    const issue = buildIssue(draft({ workspace: "mate", kind: "idea", include: { target: false, errors: false, actions: false, pi: true } }));
    expect(issue.title).toBe("[개선] Mate: 사이드바 오류");
    expect(issue.labels[0]).toBe("enhancement");
    expect(issue.body).not.toContain("aside.sidebar");
    expect(issue.body).not.toContain("최근 오류");
    expect(issue.body).not.toContain("Pi 세션");
    expect(issue.body).toContain("packages/mate-runner");
  });

  it("본문의 ``` 가 코드 블록을 깨지 않는다", () => {
    const issue = buildIssue(draft({ target: { workspace: "pi", path: "x", selection: "```\n# 제목\n```" } }));
    expect(issue.body).toContain("````\n```\n# 제목\n```\n````");
  });
});

describe("문제 알리기: 새 이슈 주소 (issueUrl)", () => {
  it("짧으면 본문을 주소에 담는다", () => {
    const { url, bodyInUrl } = issueUrl({ title: "t", body: "b", labels: ["bug", "app-report"], masked: 0 });
    expect(bodyInUrl).toBe(true);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://github.com/soulfactorx/pi-desktop/issues/new");
    expect(u.searchParams.get("body")).toBe("b");
    expect(u.searchParams.get("labels")).toBe("bug,app-report");
  });

  it("길면 짧은 안내만 담는다 (본문은 화면이 클립보드로 복사)", () => {
    const { url, bodyInUrl } = issueUrl(buildIssue(draft({ description: "사이드바가 비어 보입니다. ".repeat(200) })));
    expect(bodyInUrl).toBe(false);
    expect(url.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    expect(new URL(url).searchParams.get("body")).toContain(REPORT_MARKER);
  });
});
