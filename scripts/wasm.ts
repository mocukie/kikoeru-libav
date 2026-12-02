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
 * 以暫時的 index 取得 `wasm/` 的快照，不改動 repo 的 index：
 * - `tree`：`wasm/` 的 git tree hash，包含尚未 commit 的修改與未被 ignore 的新檔案；
 *   working tree 乾淨時等於 `git rev-parse HEAD:wasm`。
 * - `untracked`：沒有進入這份 index、build 卻會讀到的東西，也就是被 ignore 的檔案（包括已 commit、
 *   之後才被 ignore 規則套到的檔案）與空目錄；工作目錄 wasm/.work/ 除外。
 * 兩者出自同一份 index，所以 tree hash 不含的 build 輸入一定會出現在 `untracked`。
 */
function wasmSnapshot(root: string): { tree: string; untracked: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'kikoeru-libav-index-'));
  try {
    const options = {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index') },
    } as const;
    execFileSync('git', ['add', '--all', '--', 'wasm'], options);
    // 不加 --exclude-standard：列出這份 index 以外的全部檔案（含被 ignore 的）。git 不追蹤目錄，空目錄另外找。
    const files = execFileSync(
      'git',
      ['ls-files', '--others', '--', 'wasm', `:(exclude)${WORK_DIR}`],
      options,
    )
      .split('\n')
      .filter((path) => path !== '');
    const untracked = [...files, ...emptyDirs(root, 'wasm')];
    const tree = execFileSync('git', ['write-tree', '--prefix=wasm/'], options).trim();
    return { tree, untracked };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `dir` 之下（含自己）的空目錄，路徑以 `/` 結尾；略過 wasm/.work/。 */
function emptyDirs(root: string, dir: string): string[] {
  const entries = readdirSync(join(root, dir), { withFileTypes: true });
  if (entries.length === 0) return [`${dir}/`];
  return entries
    .filter((entry) => entry.isDirectory() && `${dir}/${entry.name}/` !== WORK_DIR)
    .flatMap((entry) => emptyDirs(root, `${dir}/${entry.name}`));
}

/** `wasm/` 的 git tree hash（見 `wasmSnapshot`）。 */
export function wasmTreeHash(root: string): string {
  return wasmSnapshot(root).tree;
}

/**
 * wasm Release 的 tag：`ffmpeg-wasm-<libav.js 版本>-<wasm/ 的 tree hash 前 8 碼>`。
 * wasm/ 有 tree hash 不含的 build 輸入時失敗，讓 tag 與 build 一定使用同一組檔案。
 */
export function wasmReleaseTag(root: string): string {
  const { tree, untracked } = wasmSnapshot(root);
  if (untracked.length > 0) {
    throw new Error(
      `wasm/ 有 tree hash 不含、build 卻會讀到的東西，請刪除或移出 wasm/：\n${untracked.map((p) => `- ${p}`).join('\n')}`,
    );
  }
  const versions = parseVersions(readFileSync(join(root, 'wasm', 'versions.env'), 'utf8'));
  const version = versions.LIBAVJS_VERSION;
  if (!version) throw new Error('wasm/versions.env 沒有 LIBAVJS_VERSION。');
  return `ffmpeg-wasm-${version}-${tree.slice(0, 8)}`;
}
