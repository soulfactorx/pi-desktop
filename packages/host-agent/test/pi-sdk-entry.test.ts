import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { loadPiSdk, sdkEntry } from "../src/pi-sdk";
import { PI_PACKAGE_DIR } from "./helpers/real-pi";

function fakePackage(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-sdk-"));
  mkdirSync(join(dir, "dist", "bundle"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  return dir;
}
const load = (packageDir: string) => loadPiSdk({ cliPath: "", packageDir, version: "test", source: "env" }) as Promise<unknown>;

describe("SDK 진입점", () => {
  it("묶음이 있으면 묶음을, 없으면 dist/index.js를 쓴다", async () => {
    const both = fakePackage({ "dist/index.js": "export const from = 'plain';", "dist/bundle/index.js": "export const from = 'bundle';" });
    expect(await load(both)).toMatchObject({ from: "bundle" });
    const plain = fakePackage({ "dist/index.js": "export const from = 'plain';" });
    expect(await load(plain)).toMatchObject({ from: "plain" });
  });

  it("묶음의 파일이 빠졌으면 dist/index.js로 물러선다", async () => {
    const broken = fakePackage({ "dist/index.js": "export const from = 'plain';", "dist/bundle/index.js": "import './chunks/none.js';" });
    expect(await load(broken)).toMatchObject({ from: "plain" });
  });

  it("실제 Pi의 묶음은 dist/index.js와 같은 것을 내보낸다", async () => {
    const entry = sdkEntry(PI_PACKAGE_DIR);
    expect(entry).toBe(join(PI_PACKAGE_DIR, "dist", "bundle", "index.js"));
    const names = async (file: string) => Object.keys((await import(/* @vite-ignore */ pathToFileURL(file).href)) as object).sort();
    expect(await names(entry)).toEqual(await names(join(PI_PACKAGE_DIR, "dist", "index.js")));
  });
});
