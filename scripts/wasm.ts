// wasm Release 的 tag。scripts/wasm-*.ts 共用；函式都以 repo 根目錄為參數，方便以暫時的 git repo 測試。
// Release 的內容全部由 wasm/ 決定（套件的範本、NOTICE 範本、Release URL 的推導與打包步驟都在 wasm/ 內），
// 所以 tag 只看 wasm/。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本 repo 的根目錄。 */
export const repoRoot = fileURLToPath(new URL('..', import.meta.url));

/** wasm/build.sh 的工作目錄，唯一允許放在 wasm/ 內的 ignore 目錄。 */
const WORK_DIR = 'wasm/.work/';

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

/**
 * build 會讀到、tree hash 卻不含的東西：被 ignore 的檔案（工作目錄 wasm/.work/ 以外）與空目錄。
 * build.sh 以 glob、cp -R 與 find 讀取 wasm/，有這些東西時，同一個 tag 可能對應不同的產物或 sources.tar。
 */
export function untrackedWasmInputs(root: string): string[] {
  const ignored = execFileSync(
    'git',
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '--', 'wasm'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter((path) => path !== '' && path !== WORK_DIR);
  const empty: string[] = [];
  const walk = (dir: string) => {
    const entries = readdirSync(join(root, dir), { withFileTypes: true });
    if (entries.length === 0) empty.push(`${dir}/`);
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory() && `${path}/` !== WORK_DIR) walk(path);
    }
  };
  walk('wasm');
  return [...ignored, ...empty];
}

/**
 * wasm Release 的 tag：`ffmpeg-wasm-<libav.js 版本>-<wasm/ 的 tree hash 前 8 碼>`。
 * wasm/ 有 tree hash 不含的 build 輸入時失敗，讓 tag 與 build 一定使用同一組檔案。
 */
export function wasmReleaseTag(root: string): string {
  const untracked = untrackedWasmInputs(root);
  if (untracked.length > 0) {
    throw new Error(
      `wasm/ 有 tree hash 不含、build 卻會讀到的東西，請刪除或移出 wasm/：\n${untracked.map((p) => `- ${p}`).join('\n')}`,
    );
  }
  const versions = parseVersions(readFileSync(join(root, 'wasm', 'versions.env'), 'utf8'));
  const version = versions.LIBAVJS_VERSION;
  if (!version) throw new Error('wasm/versions.env 沒有 LIBAVJS_VERSION。');
  return `ffmpeg-wasm-${version}-${wasmTreeHash(root).slice(0, 8)}`;
}
