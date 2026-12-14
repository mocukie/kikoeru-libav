# kikoeru-libav

FFmpeg 的 WebAssembly build：[libav.js](https://github.com/Yahweasel/libav.js) 的自訂 variant（Asyncify 單一 build），打包成 tarball 套件 `@kikoeru/libav`，以 GitHub Release 發布。Release 同時是 FFmpeg（LGPL-2.1-or-later）對應原始碼的提供處。

套件不發布到 npm registry，以 Release 上 tgz 的 URL 安裝：

```json
{
  "dependencies": {
    "@kikoeru/libav": "https://github.com/mocukie/kikoeru-libav/releases/download/<tag>/kikoeru-libav-0.0.0-<tag>.tgz"
  }
}
```

## 套件

`dist/` 平放 libav.js 原封不動的產物，檔名帶完整的 libav.js 版本與 variant 名稱（例如 `libav-6.11.9.0.2-kikoeru.wasm.wasm`）。使用端只透過 `exports` 中不帶版本的 subpath 取用，升級 libav.js 時 import 不必修改：

| subpath | 內容 |
|---|---|
| `.` | libav.js 的 frontend（0BSD），型別是 `dist/libav.types.d.ts` |
| `./binary` | `.wasm` |
| `./glue` | Emscripten 的 glue；開頭的 license header 列出編進 `.wasm` 的全部授權 |
| `./manifest` | `wasm.json`：`tag`、`releaseUrl`（原始碼的提供處）與 `files`（`dist/` 各檔的 sha256） |
| `./notice` | `NOTICE`：FFmpeg 的 LGPL 聲明、`dist/` 來自哪一個 Release、原始碼的位置 |
| `./license` | `LGPL-2.1.txt`：LGPL-2.1 全文 |

`version` 是 `0.0.0-<tag>`，由 tag 機械地推導。tgz 是 `npm pack` 的預設檔名 `kikoeru-libav-0.0.0-<tag>.tgz`，可重現：同一份 `wasm/` 兩次 build 的 tgz bytes 相同。套件內不含 `sources.tar`。

## Release

tag 是 `ffmpeg-wasm-<libav.js 版本>-<wasm/ 的 git tree hash 前 8 碼>`，例如 `ffmpeg-wasm-6.11.9.0.2-14e9e6cd`。決定 Release 內容的檔案（包括 Release URL 的推導）全部放在 `wasm/`，所以內容不同時 tag 一定不同，同樣的內容只發一次。

tree hash 包含尚未 commit 的修改與新檔案。`wasm/` 內除了工作目錄 `wasm/.work/` 之外，不得有被 ignore 的檔案或空目錄：build 會讀到它們，tree hash 卻不含它們，所以有的話會無法計算 tag。

| 資產 | 內容 |
|---|---|
| `kikoeru-libav-0.0.0-<tag>.tgz` | 套件 |
| `sources.tar` | LGPL-2.1 §6 的對應原始碼：FFmpeg、libav.js、emfiberthreads 的上游 tarball，`wasm/` 的全部檔案，以及 FFmpeg 的 configure 參數 |
| `NOTICE`、`LGPL-2.1.txt` | 與套件內的相同，方便在 Release 頁直接查看 |
| `SHA256SUMS` | 以上全部檔案的 sha256 |

### 發布規則

由 CI（`.github/workflows/ci.yml`）發布，不手動建立 Release：

- **`ensure-wasm`**：push 任何 branch 與 PR 時執行。先跑 `.github/tests/` 的單元測試，再計算 tag，Release 已發布就跳過；否則 checkout 要打 tag 的 commit（PR 是 head，不是合成的 merge commit），在 Docker 內 build，任一檢查失敗都不發布。
- **`publish-wasm`**：發布 push 與同 repo 的 PR 的 build，Release 的 tag 指向 build 的那個 commit。同一個 tag 的發布互斥：同一個 commit 的 push 與 PR 同時 build 時，後取得互斥的一方會發現已發布而跳過。先建成 draft、上傳全部資產後才公開，所以公開的 Release 一定是完整的。
- fork 的 PR 只 build、不發布。
- 被使用端的 `main` 引用過的 Release 永不刪除，其他 Release 可以手動清掉。使用端改用新 Release 的變更，要等本 repo 對應的 PR 合併進 `main` 之後才合併。

## Build

需要 Docker 與 Node 24。

```sh
node scripts/wasm-build.ts
```

依目前的 `wasm/`（包含尚未 commit 的修改）計算 tag，執行 `wasm/build.sh`，最後印出 `dist/` 各檔的大小（raw 與 brotli）。`wasm/build.sh` 的步驟：

1. 下載上游 tarball 並以 `versions.env` 核對 sha256。
2. clone libav.js 的 tag 並核對 commit，套用 `patches/`，加入 `fragments/`。
3. 在 Docker 內 build variant。
4. **LGPL 檢查**：FFmpeg configure 產生的 `config.h` 不得啟用 GPL、nonfree 或 version3 元件，授權必須是 LGPL-2.1-or-later。
5. 組出套件（`package.template.json`、`NOTICE.template`），`npm pack`，檢查 tgz 的檔案清單：必要的檔案都在，且沒有其他檔案（不含 `sources.tar`）。
6. **smoke test**：解開 tgz 當成已安裝的套件，只透過 `exports` 載入，demux 並解碼以 FFmpeg image 產生的短音訊，並對照 `fragments.txt` 確認每個 demuxer 與音訊 decoder 都有測到。也確認 patch 加入的函式可用，manifest 與 `dist/` 每個檔案的 sha256 一致，NOTICE 寫明 tag 與 Release URL，授權全文與 FFmpeg 上游的原文 bytes 相同。
7. 打包 `sources.tar`，寫出 `SHA256SUMS`。

產物在 gitignored 的 `wasm/.work/release/`。`JOBS=<n>` 可限制平行數。tag 計算與 `wasm/package.mjs` 的單元測試：`node --test '.github/tests/*.test.ts'`。

### 本機試用

要在發布之前試用，把使用端的依賴暫時改成本機的 tgz，不要 commit：

```json
"@kikoeru/libav": "file:/絕對路徑/kikoeru-libav/wasm/.work/release/kikoeru-libav-0.0.0-<tag>.tgz"
```

平常的做法是 push branch，由 CI 發布 Release 後改用 Release 的 URL。

### 從 `sources.tar` 重新 build

解開後執行 `sources/wasm/build.sh <tag>`（tag 寫進套件的版本、NOTICE 與 manifest，Release URL 由它推導），需要 Docker 與網路（clone libav.js、`npm ci`）。上游 tarball 可先放進 `sources/wasm/.work/downloads/`。同一份 `wasm/` 的產物 bit-for-bit 相同。

## 升級 libav.js

1. 讀上游 release notes 與兩個 tag 之間的 diff，確認是否影響 `fragments.txt` 用到的 fragment、`patches/` 改到的檔案與 Asyncify 的 build。
2. 改 `versions.env`：`LIBAVJS_VERSION`、`LIBAVJS_COMMIT`（tag 指向的 commit），以及新版 Makefile 的 `FFMPEG_VERSION` 與 FFmpeg tarball 的 `FFMPEG_SHA256`（以 FFmpeg 的簽章核對 tarball 後再計算）。emfiberthreads 的版本在上游 `mk/emfiberthreads.mk`，有變時一併改 `EMFT_*`。
3. 對照上游 CI（`.github/workflows/build-and-test.yaml` 的 `setup-emsdk`）的 emsdk 版本；有變時改 `Dockerfile` 的 image 與 digest。
4. `patches/` 在新 tag 上必須能乾淨套用；套不上時修正 patch，不手改產物。
5. 本機 `node scripts/wasm-build.ts` 通過後 push branch、開 PR，由 CI 發布 Release（見「發布規則」）。
6. 使用端改用新 Release 的 URL；依「發布規則」，要等本 repo 的 PR 合併進 `main` 之後才合併。

## `wasm/`

| 檔案 | 內容 |
|---|---|
| `versions.env` | libav.js 的 tag 與 commit、上游 tarball 的版本與 sha256、variant 名稱 |
| `fragments.txt` | variant 的 libav.js configuration fragment |
| `fragments/` | 本 repo 的 fragment（`kikoeru-memory`：wasm 記憶體上限 512 MiB） |
| `patches/` | 對 libav.js 0BSD wrapper 的 patch（不改 FFmpeg） |
| `Dockerfile` | build 環境，emsdk image 釘 digest |
| `build.sh` | build、檢查與打包的全部步驟 |
| `package.template.json`、`NOTICE.template` | 套件的 `package.json`（含 `exports`）與 NOTICE 的範本 |
| `package.mjs` | LGPL 檢查、推導 Release URL、組出套件、檢查 tgz 的檔案清單（套件的檔案清單由範本的 `exports` 決定） |
| `smoke.mjs` | smoke test |

不要手改產物；對 libav.js 的修改一律加在 `patches/`。

## 授權

整個 repo（script、patch、fragment）與套件都是 LGPL-2.1-or-later，全文見 [LICENSE](LICENSE)。libav.js 本身是 0BSD；編進 `.wasm` 的各元件授權列在 glue 開頭的 license header。
