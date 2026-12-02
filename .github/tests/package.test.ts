// wasm/package.mjs 的單元測試：套件的組成與檢查。build 本身（Docker）的驗證是 wasm/smoke.mjs。
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { assemble, checkLgpl, checkPackFiles } from '../../wasm/package.mjs';

const NAME = 'libav-6.10.9.0-kikoeru';

/** `tar -tzf` 列出的正確套件內容。 */
const PACKED = [
  'package/package.json',
  'package/NOTICE',
  'package/LGPL-2.1.txt',
  'package/wasm.json',
  `package/dist/${NAME}.mjs`,
  `package/dist/${NAME}.wasm.mjs`,
  `package/dist/${NAME}.wasm.wasm`,
  'package/dist/libav.types.d.ts',
];

describe('checkPackFiles', () => {
  it('必要的檔案都在、沒有多餘的檔案時通過', () => {
    assert.deepEqual(checkPackFiles(PACKED, NAME), []);
  });

  it('缺少檔案時列出缺少的檔案', () => {
    const paths = PACKED.filter((p) => !p.endsWith('.wasm.wasm'));
    assert.deepEqual(checkPackFiles(paths, NAME), [`套件缺少：package/dist/${NAME}.wasm.wasm`]);
  });

  it('含有 sources.tar 或其他檔案時失敗', () => {
    assert.deepEqual(
      checkPackFiles([...PACKED, 'package/sources.tar', 'package/README.md'], NAME),
      ['不該在套件內：package/sources.tar', '不該在套件內：package/README.md'],
    );
  });

  it('略過目錄的 entry', () => {
    assert.deepEqual(checkPackFiles(['package/', 'package/dist/', ...PACKED], NAME), []);
  });

  it('不在 package/ 之下的路徑也算多餘', () => {
    assert.deepEqual(checkPackFiles([...PACKED, 'sources.tar'], NAME), [
      '不該在套件內：sources.tar',
    ]);
  });

  it('同名的檔案放錯位置時失敗', () => {
    const paths = PACKED.map((p) => (p === 'package/NOTICE' ? 'NOTICE' : p));
    assert.deepEqual(checkPackFiles(paths, NAME), [
      '套件缺少：package/NOTICE',
      '不該在套件內：NOTICE',
    ]);
  });
});

describe('assemble', () => {
  const TAG = 'ffmpeg-wasm-6.10.9.0-8549728c';
  /** 由套件範本的 repository 推導的 Release URL。 */
  const RELEASE_URL = `https://github.com/mocukie/kikoeru-libav/releases/tag/${TAG}`;
  /** sha256("abc")，FIPS 180-2 的測試向量。 */
  const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  let dir: string;
  let out: string;
  const read = (path: string) => readFileSync(join(out, path), 'utf8');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kikoeru-libav-test-'));
    const dist = join(dir, 'dist');
    mkdirSync(dist);
    for (const file of [`${NAME}.mjs`, `${NAME}.wasm.mjs`, 'libav.types.d.ts', 'extra.js']) {
      writeFileSync(join(dist, file), `// ${file}\n`);
    }
    writeFileSync(join(dist, `${NAME}.wasm.wasm`), 'abc');
    writeFileSync(join(dir, 'COPYING.LGPLv2.1'), 'GNU LESSER GENERAL PUBLIC LICENSE\n');
    out = join(dir, 'package');
    assemble({
      fromDist: dist,
      name: NAME,
      tag: TAG,
      lgplText: join(dir, 'COPYING.LGPLv2.1'),
      out,
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('只放入套件的檔案，dist/ 是原封不動的產物', () => {
    assert.deepEqual(readdirSync(out).sort(), [
      'LGPL-2.1.txt',
      'NOTICE',
      'dist',
      'package.json',
      'wasm.json',
    ]);
    assert.deepEqual(readdirSync(join(out, 'dist')).sort(), [
      `${NAME}.mjs`,
      `${NAME}.wasm.mjs`,
      `${NAME}.wasm.wasm`,
      'libav.types.d.ts',
    ]);
    assert.equal(read(`dist/${NAME}.wasm.wasm`), 'abc');
    assert.equal(read('LGPL-2.1.txt'), 'GNU LESSER GENERAL PUBLIC LICENSE\n');
  });

  it('package.json：版本由 tag 推導，授權是 LGPL-2.1-or-later', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.name, '@kikoeru/libav');
    assert.equal(pkg.version, '0.0.0-ffmpeg-wasm-6.10.9.0-8549728c');
    assert.equal(pkg.license, 'LGPL-2.1-or-later');
  });

  it('exports 只有不帶版本的 subpath，各自指向套件內的實體檔', () => {
    const { exports } = JSON.parse(read('package.json'));
    assert.deepEqual(exports, {
      '.': { types: './dist/libav.types.d.ts', default: `./dist/${NAME}.mjs` },
      './binary': `./dist/${NAME}.wasm.wasm`,
      './glue': `./dist/${NAME}.wasm.mjs`,
      './manifest': './wasm.json',
      './notice': './NOTICE',
      './license': './LGPL-2.1.txt',
    });
  });

  it('wasm.json 記錄 tag、由套件範本推導的 Release URL 與 dist/ 各檔的 sha256', () => {
    const manifest = JSON.parse(read('wasm.json'));
    assert.equal(manifest.tag, TAG);
    assert.equal(manifest.releaseUrl, RELEASE_URL);
    assert.deepEqual(Object.keys(manifest.files).sort(), readdirSync(join(out, 'dist')).sort());
    assert.equal(manifest.files[`${NAME}.wasm.wasm`], ABC_SHA256);
  });

  it('NOTICE 寫明來源的 Release、glue 的 license header 與原始碼的位置', () => {
    const notice = read('NOTICE');
    assert.match(notice, /GNU\s+Lesser\s+General\s+Public\s+License\s+version\s+2\.1\s+or\s+later/);
    assert.ok(notice.includes(TAG));
    assert.ok(notice.includes(RELEASE_URL));
    assert.ok(notice.includes(`dist/${NAME}.wasm.mjs`));
    assert.ok(notice.includes('LGPL-2.1.txt'));
    assert.ok(notice.includes('sources.tar'));
    assert.ok(!/\{\w+\}/.test(notice), '範本的佔位符都已取代');
  });

  it('輸出目錄已存在時整個重建', () => {
    writeFileSync(join(out, 'stale.txt'), 'old');
    assemble({
      fromDist: join(dir, 'dist'),
      name: NAME,
      tag: TAG,
      lgplText: join(dir, 'COPYING.LGPLv2.1'),
      out,
    });
    assert.ok(!existsSync(join(out, 'stale.txt')));
  });
});

describe('checkLgpl', () => {
  /** FFmpeg configure 產生的 config.h 中，與授權有關的幾行（其餘省略）。 */
  const configH = ({
    gpl = '0',
    nonfree = '0',
    version3 = '0',
    license = 'LGPL version 2.1 or later',
  } = {}) =>
    [
      '#define FFMPEG_CONFIGURATION "--target-os=none --enable-cross-compile"',
      `#define FFMPEG_LICENSE "${license}"`,
      '#define CONFIG_THIS_IS_NOT_RELEVANT 1',
      `#define CONFIG_GPL ${gpl}`,
      `#define CONFIG_NONFREE ${nonfree}`,
      `#define CONFIG_VERSION3 ${version3}`,
      '',
    ].join('\n');

  it('LGPL-2.1-or-later 的 build 通過', () => {
    assert.deepEqual(checkLgpl(configH()), []);
  });

  it('啟用 GPL 元件（--enable-gpl）時失敗', () => {
    const problems = checkLgpl(configH({ gpl: '1', license: 'GPL version 2 or later' }));
    assert.ok(problems.includes('CONFIG_GPL 為 1'));
    assert.ok(problems.some((p) => p.includes('GPL version 2 or later')));
  });

  it('啟用 nonfree 元件時失敗', () => {
    assert.ok(
      checkLgpl(configH({ nonfree: '1', license: 'nonfree and unredistributable' })).includes(
        'CONFIG_NONFREE 為 1',
      ),
    );
  });

  it('啟用 version3（LGPL-3）時失敗', () => {
    assert.ok(
      checkLgpl(configH({ version3: '1', license: 'LGPL version 3 or later' })).includes(
        'CONFIG_VERSION3 為 1',
      ),
    );
  });

  it('找不到授權的 define 時失敗，不當成通過', () => {
    assert.equal(checkLgpl('').length, 4);
  });
});
