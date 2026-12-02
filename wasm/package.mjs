// 套件 @kikoeru/libav 的組成與檢查，由 build.sh 在 build image 內執行（image 的 Node 不支援 TypeScript，所以是 .mjs）。
// 用法：
//   node package.mjs lgpl <config.h>
//     LGPL 檢查：config.h 啟用了 GPL、nonfree 或 version3 元件時失敗。
//   node package.mjs assemble <libav.js 的 dist 目錄> <產物名稱> <tag> <LGPL 全文> <輸出目錄>
//     以 package.template.json 與 NOTICE.template 組出套件的目錄（npm pack 的輸入）。
//     Release 的 URL 由 package.template.json 的 repository 與 tag 推導，所以也在 wasm/ 的範圍內。
//   tar -tzf <tgz> | node package.mjs check-pack <產物名稱>
//     檢查 tgz 的檔案清單：必要的檔案都在，且沒有其他檔案（不含 sources.tar）。
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 以 `values` 取代範本中的 `{key}`；留下未取代的佔位符時失敗。 */
function render(template, values) {
  const text = readFileSync(new URL(template, import.meta.url), 'utf8').replace(
    /\{(\w+)\}/g,
    (match, key) => values[key] ?? match,
  );
  const left = /\{\w+\}/.exec(text);
  if (left !== null) throw new Error(`${template} 有未取代的佔位符：${left[0]}`);
  return text;
}

/** 套件的 package.json；`name` 是 libav.js 帶完整版本的產物名稱，版本是 `0.0.0-<tag>`。 */
function packageJson(name, tag) {
  return JSON.parse(render('package.template.json', { name, version: `0.0.0-${tag}` }));
}

/** Release 頁面的 URL（原始碼的提供處）：套件範本的 `repository.url` 加上 tag。 */
function releaseUrlOf(pkg, tag) {
  const repo = pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '');
  return `${repo}/releases/tag/${tag}`;
}

/**
 * 套件內的全部檔案（相對於套件根目錄）：package.json 加上 `exports` 指向的所有檔案（含型別）。
 * 檔案清單只由範本的 `exports` 決定，新增匯出時不必另外維護清單。
 */
function packageFiles(pkg) {
  const targets = [];
  const collect = (value) => {
    if (typeof value === 'string') targets.push(value.replace(/^\.\//, ''));
    else for (const nested of Object.values(value)) collect(nested);
  };
  collect(pkg.exports);
  return ['package.json', ...new Set(targets)];
}

/** `dist/` 內的檔案：libav.js 原封不動的產物。 */
const distFilesOf = (pkg) =>
  packageFiles(pkg)
    .filter((file) => file.startsWith('dist/'))
    .map((file) => file.slice('dist/'.length));

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** 由套件寫出的檔案（不是 libav.js 的產物）；其餘 `exports` 指向的檔案都在 `dist/`。 */
const GENERATED = ['package.json', 'wasm.json', 'NOTICE', 'LGPL-2.1.txt'];

/**
 * 組出套件的目錄（npm pack 的輸入）：`dist/` 放 libav.js 原封不動的產物，根目錄放 package.json、
 * wasm.json（tag、Release 的 URL、`dist/` 各檔的 sha256）、NOTICE 與 LGPL 全文。
 * 版本是 `0.0.0-<tag>`。`out` 已存在時整個重建；權限固定，讓 tgz 可重現。
 */
export function assemble({ fromDist, name, tag, lgplText, out }) {
  const pkg = packageJson(name, tag);
  const releaseUrl = releaseUrlOf(pkg, tag);
  const unexpected = packageFiles(pkg).filter(
    (file) => !file.startsWith('dist/') && !GENERATED.includes(file),
  );
  if (unexpected.length > 0) throw new Error(`exports 指向未知的檔案：${unexpected.join('、')}`);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'dist'), { recursive: true });
  const files = {};
  for (const file of distFilesOf(pkg)) {
    copyFileSync(join(fromDist, file), join(out, 'dist', file));
    files[file] = sha256(readFileSync(join(out, 'dist', file)));
  }
  copyFileSync(lgplText, join(out, 'LGPL-2.1.txt'));
  writeFileSync(join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(join(out, 'wasm.json'), `${JSON.stringify({ tag, releaseUrl, files }, null, 2)}\n`);
  writeFileSync(
    join(out, 'NOTICE'),
    render('NOTICE.template', { name, tag, releaseUrl, version: pkg.version }),
  );

  for (const file of packageFiles(pkg)) chmodSync(join(out, file), 0o644);
  for (const dir of [out, join(out, 'dist')]) chmodSync(dir, 0o755);
}

/**
 * 檢查 `tar -tzf` 列出的 tgz 檔案清單：每個檔案都在 `package/` 之下的正確位置，且沒有其他檔案。
 * 以完整的封存路徑比對；回傳問題清單，目錄的 entry 略過。版本不影響檔案清單，以佔位的 tag 展開範本。
 */
export function checkPackFiles(paths, name) {
  const expected = packageFiles(packageJson(name, 'check')).map((file) => `package/${file}`);
  const actual = paths.filter((path) => !path.endsWith('/'));
  return [
    ...expected.filter((path) => !actual.includes(path)).map((path) => `套件缺少：${path}`),
    ...actual.filter((path) => !expected.includes(path)).map((path) => `不該在套件內：${path}`),
  ];
}

/**
 * LGPL 檢查：讀 FFmpeg configure 產生的 config.h，啟用了 GPL、nonfree 或 version3 元件，
 * 或授權不是 LGPL-2.1-or-later 時回傳問題清單。找不到 define 也算問題。
 */
export function checkLgpl(configH) {
  const define = (name) => new RegExp(`^#define ${name} (.*)$`, 'm').exec(configH)?.[1];
  const problems = [];
  for (const name of ['CONFIG_GPL', 'CONFIG_NONFREE', 'CONFIG_VERSION3']) {
    const value = define(name);
    if (value !== '0') problems.push(`${name} 為 ${value ?? '未定義'}`);
  }
  const license = define('FFMPEG_LICENSE');
  if (license !== '"LGPL version 2.1 or later"') {
    problems.push(`FFMPEG_LICENSE 為 ${license ?? '未定義'}，不是 "LGPL version 2.1 or later"`);
  }
  return problems;
}

/** 有問題時印出清單並以 1 結束。 */
function exitOnProblems(title, problems) {
  if (problems.length === 0) return;
  console.error(`${title}：\n${problems.map((p) => `- ${p}`).join('\n')}`);
  process.exit(1);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'lgpl' && args.length === 1) {
    exitOnProblems('LGPL 檢查失敗', checkLgpl(readFileSync(args[0], 'utf8')));
  } else if (command === 'assemble' && args.length === 5) {
    const [fromDist, name, tag, lgplText, out] = args;
    assemble({ fromDist, name, tag, lgplText, out });
  } else if (command === 'check-pack' && args.length === 1) {
    const paths = readFileSync(0, 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    exitOnProblems('套件的檔案清單不符', checkPackFiles(paths, args[0]));
  } else {
    console.error('用法見 package.mjs 開頭的註解。');
    process.exit(2);
  }
}
