// node scripts/wasm-build.ts：以目前 wasm/ 的 tag 在 Docker 內執行 wasm/build.sh。
// build.sh 依序做 LGPL 檢查、npm pack、檢查 tgz 的檔案清單與 smoke test，產出 Release 的全部檔案到 wasm/.work/release/。
// CI 的 ensure-wasm 也用它 build，之後把 wasm/.work/release/ 的全部檔案發布成 Release。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { repoRoot, wasmReleaseTag, wasmReleaseUrl, wasmWorkDir } from './wasm.ts';

const tag = wasmReleaseTag(repoRoot);
const work = wasmWorkDir(repoRoot);
console.log(`build ${tag}`);

const build = spawnSync(join(repoRoot, 'wasm', 'build.sh'), [tag, wasmReleaseUrl(repoRoot, tag)], {
  stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status ?? 1);

// 原始大小與 brotli（quality 11）後的大小，PR description 與 CI log 用。
const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;
const dist = join(work, 'package', 'dist');
console.log('\n| 檔案 | raw | brotli |\n|---|---|---|');
for (const file of readdirSync(dist).sort()) {
  const data = readFileSync(join(dist, file));
  const brotli = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
  console.log(`| \`${file}\` | ${kib(data.length)} | ${kib(brotli.length)} |`);
}

const release = join(work, 'release');
const tgz = readdirSync(release).find((file) => file.endsWith('.tgz'));
if (tgz === undefined) throw new Error('wasm/.work/release/ 沒有套件的 tgz。');
console.log(`\nRelease 的全部檔案在 wasm/.work/release/。本機試用：file:${join(release, tgz)}`);
