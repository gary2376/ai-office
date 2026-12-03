# ai-office 的 agent 規則
- 資料夾與命名遵守個人標準：`kb search "專案資料夾標準"`（KB: project-structure-standard）。
- 程式碼在 `src/`（main 主程序、renderer 畫面、shared 共用型別），測試在 `tests/`；不要把檔案放在專案根目錄。
- 私人資料放 `local/`（已被 .gitignore 排除，不可 `git add -f`）。
- 每完成一輪有取捨價值的改動：同步更新 `docs/ARCHITECTURE.md`。
- 架構與設計一律寫在 `docs/ARCHITECTURE.md`，不另開 DESIGN／DEVELOPMENT 之類的文件。
- 需要這些資料夾時才建，名稱固定不可自創：`scripts/`（腳本）、`evals/`（評測集與 runner）、`docs/diagrams/`（圖）。README 用的產品截圖放 `docs/diagrams/`。

## 專案地圖
新增或改名頂層資料夾、或地圖引用的檔案時同步更新；辦公室 App 的鐵櫃也讀這一段。
- `README.md` — 專案門面（做什麼、如何執行與打包） — 第一次接觸專案先讀
- `LICENSE` — MIT 授權條款 — 散布或重用時先讀
- `SECURITY.md` — 信任邊界與安全問題回報方式 — 檢查資料存取或回報問題時先讀
- `docs/diagrams/` — README 的示範資料截圖 — 更新產品畫面時先看
- `docs/ARCHITECTURE.md` — 架構、各階段（T 編號）的決策與已知限制 — 改行為或查「為什麼這樣做」先讀
- `docs/decisions/` — 決策紀錄 — 動既有設計前先找相關決策
- `src/main/` — Electron 主程序（名冊、session 探索、鐵櫃、待辦白板、釘選與隱藏、IPC 處理） — 改資料來源或檔案存取看這裡，index.ts 是接線入口
- `src/renderer/` — 畫面（場景、面板、會議室與書桌清單） — 改 UI 先看 main.ts 與 session-view.ts
- `src/shared/` — 主程序與畫面共用的型別與純函式 — 改 IPC 型別先看 types.ts
- `src/hooks/` — 寫入狀態檔的 Claude／Codex hook 原始碼（建置到 hooks/） — 改狀態偵測看這裡；Codex hook 安裝看 docs/codex-hook-setup.md
- `scripts/` — 建置、打包、smoke 與像素素材產生（art/） — 改素材看 make-sprites.mjs；跑 `npm run smoke` 驗證畫面
- `public/sprites/` — 產生出的場景素材與 layout.json（不要手改，由 scripts/make-sprites.mjs 產生） — 改版面座標先看 layout 測試
- `tests/` — vitest 測試 — 改行為前先找對應測試，`npm test` 全跑
- `data/README.md` — 資料來源與重新產生方式（data/ 其餘內容不進版控） — 需要知道資料從哪來時讀
- `local/` — 私人資料與 smoke 截圖（不進版控） — 不要讀取內容，也不要寫進任何文件
