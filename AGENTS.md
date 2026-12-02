# Repository instructions

Repository development guidance for coding agents working in this codebase. 專案說明見 [README](README.md)。

1. **LGPL 檢查不得放寬**：`wasm/package.mjs` 的 LGPL 檢查（`config.h` 不得啟用 GPL、nonfree 或 version3 元件，授權必須是 LGPL-2.1-or-later）只能加嚴，不得刪除、跳過或放寬；新增外部 lib 時不得連結 GPL 的 lib。
2. **不得手改產物**：libav.js 的產物與 `wasm/.work/` 的內容一律由 `wasm/build.sh` 產生，不手改；對 libav.js 的修改一律加在 `wasm/patches/`。
3. **commit 與 branch 的命名**：
   - commit message 第一行使用簡短英文，以 `feat:`、`fix:`、`chore:`、`docs:` 開頭；需要詳細說明時空一行，以中文（繁體）撰寫。
   - branch 為 `<前綴>/<issue number>-<描述>`，前綴同上（`feat/`、`fix/`、`chore/`、`docs/`），描述用簡短的英文 kebab-case；沒有對應 issue 時省略 number。
