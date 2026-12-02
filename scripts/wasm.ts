// wasm Release 的 tag 與 URL。scripts/wasm-*.ts 共用；函式都以 repo 根目錄為參數，方便以暫時的 git repo 測試。
// Release 的內容全部由 wasm/ 決定（套件的範本、NOTICE 範本與打包步驟都在 wasm/ 內），所以 tag 只看 wasm/。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本 repo 的根目錄。 */
export const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** wasm/build.sh 的工作目錄（gitignored）：release/ 是 Release 的全部檔案，package/ 是套件的內容。 */
export function wasmWorkDir(root: string): string {
  return join(root, 'wasm', '.work');
}

/** 讀取 wasm/versions.env：每行一個 KEY=VALUE，# 開頭為註解。 */
export function parseVersions(text: string): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const [, key, value] = /^([A-Z0-9_]+)=(.*)$/.exec(trimmed) ?? [];
    if (key === undefined || value === undefined) {
      throw new Error(`wasm/versions.env 有無法解析的行：${trimmed}`);
    }
    versions[key] = value;
  }
  return versions;
}

/**
 * `wasm/` 的 git tree hash。包含尚未 commit 的修改與未被 ignore 的新檔案；
 * working tree 乾淨時等於 `git rev-parse HEAD:wasm`。用暫時的 index 計算，不改動 repo 的 index。
 */
export function wasmTreeHash(root: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'kikoeru-libav-index-'));
  try {
    const options = {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') },
    } as const;
    execFileSync('git', ['add', '--all', '--', 'wasm'], options);
    return execFileSync('git', ['write-tree', '--prefix=wasm/'], options).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** wasm Release 的 tag：`ffmpeg-wasm-<libav.js 版本>-<wasm/ 的 tree hash 前 8 碼>`。 */
export function wasmReleaseTag(root: string): string {
  const versions = parseVersions(readFileSync(join(root, 'wasm', 'versions.env'), 'utf8'));
  const version = versions.LIBAVJS_VERSION;
  if (!version) throw new Error('wasm/versions.env 沒有 LIBAVJS_VERSION。');
  return `ffmpeg-wasm-${version}-${wasmTreeHash(root).slice(0, 8)}`;
}

/** GitHub repo 的網址，取自套件範本（wasm/package.template.json）的 `repository.url`。 */
export function githubRepoUrl(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, 'wasm', 'package.template.json'), 'utf8')) as {
    repository: { url: string };
  };
  return pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
}

/** Release 頁面的網址，寫進 NOTICE 與 wasm.json 作為原始碼的提供處。 */
export function wasmReleaseUrl(root: string, tag: string): string {
  return `${githubRepoUrl(root)}/releases/tag/${tag}`;
}
