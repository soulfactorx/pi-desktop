// electron-builder afterPack: macOS 앱 안의 node-pty spawn-helper에 실행 권한을 준다.
// npm에 배포된 node-pty의 prebuilds/darwin-*/spawn-helper는 실행 권한 없이(-rw-r--r--) 들어 있어,
// 그대로 담으면 내장 터미널이 "posix_spawnp failed"로 열리지 않는다 (이슈 #242).
const { chmodSync, existsSync, readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (entry.name === "spawn-helper" && /node-pty/.test(path)) out.push(path);
  }
  return out;
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = readdirSync(context.appOutDir).find((name) => name.endsWith(".app"));
  if (!app) return;
  const unpacked = join(context.appOutDir, app, "Contents", "Resources", "app.asar.unpacked");
  if (!existsSync(unpacked)) return;
  const helpers = walk(unpacked, []);
  for (const file of helpers) chmodSync(file, statSync(file).mode | 0o755);
  console.log(`[after-pack] spawn-helper 실행 권한: ${helpers.length}개`);
  if (helpers.length === 0) throw new Error("node-pty spawn-helper를 찾지 못했습니다 (macOS 내장 터미널이 열리지 않습니다)");
};
