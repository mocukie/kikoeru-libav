import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { parseVersions, wasmReleaseTag, wasmTreeHash } from '../../scripts/wasm.ts';

describe('wasm/ 的 tree hash 與 Release tag', () => {
  let root: string;
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (path: string, content: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kikoeru-libav-test-'));
    git('init', '--quiet');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    write('wasm/.gitignore', '.work/\n');
    write('wasm/versions.env', '# 註解\nLIBAVJS_VERSION=6.10.9.0\nVARIANT=kikoeru\n');
    write('wasm/build.sh', 'echo build\n');
    write('README.md', '# readme\n');
    git('add', '--all');
    git('commit', '--quiet', '-m', 'init');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('沒有修改時等於 git rev-parse HEAD:wasm', () => {
    assert.equal(wasmTreeHash(root), git('rev-parse', 'HEAD:wasm'));
  });

  it('包含尚未 commit 的修改與新檔案', () => {
    const committed = wasmTreeHash(root);
    write('wasm/build.sh', 'echo changed\n');
    const modified = wasmTreeHash(root);
    assert.notEqual(modified, committed);
    write('wasm/new.patch', 'patch\n');
    assert.notEqual(wasmTreeHash(root), modified);
  });

  it('不受 gitignored 的 wasm/.work/ 與 wasm/ 以外的修改影響', () => {
    const before = wasmTreeHash(root);
    write('wasm/.work/release/libav.tgz', 'binary');
    write('README.md', '# changed\n');
    assert.equal(wasmTreeHash(root), before);
  });

  it('不改動 repo 的 index', () => {
    write('wasm/build.sh', 'echo changed\n');
    wasmTreeHash(root);
    assert.equal(git('diff', '--cached', '--name-only'), '');
  });

  it('tag 是 ffmpeg-wasm-<libav.js 版本>-<tree hash 前 8 碼>', () => {
    assert.equal(
      wasmReleaseTag(root),
      `ffmpeg-wasm-6.10.9.0-${git('rev-parse', 'HEAD:wasm').slice(0, 8)}`,
    );
  });

  it('wasm/ 內有被 ignore 的檔案（.work/ 以外）時不給 tag：build 會讀到它，tree hash 卻不含它', () => {
    write('.git/info/exclude', '*.local\n');
    write('wasm/patches/draft.local', 'patch\n');
    assert.throws(() => wasmReleaseTag(root), /wasm\/patches\/draft\.local/);
  });

  it('已 commit 的檔案之後被 ignore 規則套到時不給 tag：tree hash 的 index 不含它，build 仍會讀到它', () => {
    write('wasm/patches/a.patch', 'patch\n');
    git('add', '--all');
    git('commit', '--quiet', '-m', 'patch');
    write('.git/info/exclude', '*.patch\n');
    assert.throws(() => wasmReleaseTag(root), /wasm\/patches\/a\.patch/);
  });

  it('wasm/ 內有空目錄時不給 tag：sources.tar 會含它，tree hash 卻不含它', () => {
    mkdirSync(join(root, 'wasm/fragments/empty'), { recursive: true });
    assert.throws(() => wasmReleaseTag(root), /wasm\/fragments\/empty/);
  });

  it('wasm/.work/ 的內容不影響 tag', () => {
    const before = wasmReleaseTag(root);
    write('wasm/.work/release/libav.tgz', 'binary');
    mkdirSync(join(root, 'wasm/.work/empty'), { recursive: true });
    assert.equal(wasmReleaseTag(root), before);
  });
});

describe('parseVersions', () => {
  it('讀取 KEY=VALUE，略過註解與空行', () => {
    assert.deepEqual(parseVersions('# x=1\n\nA=1\nB=two words\n'), { A: '1', B: 'two words' });
  });

  it('不是 KEY=VALUE 的行視為錯誤', () => {
    assert.throws(() => parseVersions('A=1\nnot a pair\n'), /not a pair/);
  });
});
