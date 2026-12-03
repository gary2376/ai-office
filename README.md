# AI 辦公室

用一間像素辦公室，看見本機 Claude Code 與 Codex CLI 的工作進度、待回覆事項和用量。

## 為什麼做

同時開著幾個終端機時，常要逐個切回去確認誰還在跑、誰在等核准、哪個回合已經完成。AI 辦公室把這些訊號放進同一個畫面，旁邊也放著常用規則檔和待辦。

## 系統特色

以下截圖使用 smoke 示範資料，工作階段、待辦與用量都是模擬的。

### 多個 agent，一個畫面
書桌是工作中的 session，會議室收納待命的 session。白板可以新增、勾選待辦，並直接交辦給 Claude Code 或 Codex CLI。

<img src="docs/diagrams/office.png" alt="像素辦公室：書桌、會議室與待辦白板" width="720">

### 誰在等你，一眼看到
收到支援的 hook 事件時，書桌亮起「等你回覆」，右上角顯示待回覆數量。

<img src="docs/diagrams/waiting.png" alt="書桌上的等你回覆提示" width="720">

### 放在背景就好
不用一直開著視窗。關閉視窗只是隱藏，App 繼續在 macOS 選單列顯示工作中人數，並依設定發送等待回覆、工作完成等通知；打包版還能在設定中開啟開機啟動。要完全結束請按 Cmd+Q。

### 書架與鐵櫃：規則放哪裡，一目了然
**書架**列出並開啟名冊指定的共用規則檔。讓新加入的 AI 的指示檔指向同一份入口，它就能從一開始依循你的規則。**鐵櫃**依書桌上的工作階段列出該專案的規則與限制（例如 `AGENTS.md` 和專案地圖中的檔案）。兩者提供的是檔案入口，AI 是否讀取取決於各自的指示檔與設定。

<img src="docs/diagrams/shelf.png" alt="書架面板列出共用規則檔" width="720">

### session 管理與接續
搜尋、釘選、重新命名工作階段，從 App 在 Terminal 接續或分支對話。

<img src="docs/diagrams/sessions.png" alt="工作階段清單與操作按鈕" width="720">

### 歷史指令搜尋
搜尋近 14 天交代給 Claude 的指令，找到後直接接續。常見憑證格式會遮蔽。

<img src="docs/diagrams/history.png" alt="歷史指令搜尋面板" width="720">

### 用量與額度提醒
統計今日、近 5 小時及近 7 天的 token；有收到額度資料時顯示剩餘額度，偏低時可提醒。

<img src="docs/diagrams/usage.png" alt="token 統計與額度面板" width="720">

## 架構

```mermaid
flowchart LR
  H["Claude／Codex hooks"] --> S["本機狀態檔"]
  S --> M["Electron 主程序"]
  F["名冊、對話紀錄、Markdown 白板"] --> M
  M <-->|只開放固定功能的 IPC| R["Canvas 場景與 DOM 面板"]
```

主程序約每 3 秒更新狀態快照，用量另行更新。設計取捨見 [架構文件](docs/ARCHITECTURE.md)。

## 快速開始

需要 macOS、Git、Node.js 22.12 以上的 22.x（或 24.x）與 npm。要看到自己的工作階段，請使用已安裝的 Claude Code 或 Codex CLI。從 App 接續或分支對話時，macOS 可能詢問是否允許 App 控制 Terminal。

### 1. 下載並安裝依賴

```sh
git clone https://github.com/gary2376/ai-office.git
cd ai-office
npm ci
```

### 2. 建立資料目錄、名冊和白板

第一次設定時，從同一個終端機執行以下指令。名冊啟用 Claude 和 Codex，保留四個空位。名冊須有六個不同座位，空位的 `id` 填 `null`。

```sh
mkdir -p -m 700 "$HOME/ai-office/辦公室/狀態/claude" "$HOME/ai-office/辦公室/狀態/codex" \
  "$HOME/ai-office/辦公室/用量" "$HOME/ai-office/projects"
touch "$HOME/ai-office/待辦.md"
cat > "$HOME/ai-office/辦公室/員工名冊.json" <<'EOF'
{
  "共用": { "書架": "~/ai-office", "白板": "~/ai-office/待辦.md" },
  "活動門檻秒數": 60,
  "員工": [
    { "座位": 1, "id": "claude", "名稱": "Claude", "偵測": {
      "行程": ["claude"], "活動紀錄": ["~/.claude/projects/**/*.jsonl"]
    } },
    { "座位": 2, "id": "codex", "名稱": "Codex", "偵測": {
      "行程": ["codex"], "活動紀錄": ["~/.codex/session_index.jsonl", "~/.codex/sessions/**/*.jsonl"]
    } },
    { "座位": 3, "id": null },
    { "座位": 4, "id": null },
    { "座位": 5, "id": null },
    { "座位": 6, "id": null }
  ]
}
EOF
```

### 3. 啟動 App

```sh
npm start
```

App 會載入名冊與白板，並從本機活動紀錄推估工作階段狀態。

### 4. 安裝 hook

在剛 clone 的專案根目錄另開終端機，執行以下指令，確認 Node 和三支 hook 的絕對路徑。

```sh
npm run build:hook
command -v node
printf '%s\n' "$PWD/hooks/office-status.cjs" "$PWD/hooks/office-status-codex.cjs" "$PWD/hooks/office-statusline.cjs"
```

用上面印出的路徑替換安裝範例中的 Node 和腳本位置。保留 CLI 原有設定。

- **Claude Code**：將事件命令加入 `~/.claude/settings.json` 的 `hooks`。若要顯示 Claude 訂閱額度，再將 `office-statusline.cjs` 設為 `statusLine.command`。 [Claude Code 設定範例](docs/ARCHITECTURE.md#claude-code-hook-安裝)
- **Codex CLI**：將事件命令加入 `~/.codex/config.toml`。重開 Codex，使用 `/hooks` 檢查並信任命令。 [Codex CLI 設定範例](docs/codex-hook-setup.md#安裝)

重開已設定的 CLI 並送出一則提示。狀態檔會出現在 `~/ai-office/辦公室/狀態/claude/` 或 `~/ai-office/辦公室/狀態/codex/`。

### 自訂路徑

每個項目依序讀取：環境變數、`~/ai-office/paths.json` 內同名的鍵、下表的通用位置。從 Finder 開啟打包好的 App 時拿不到終端機的環境變數，請改用 `paths.json`，例如 `{ "AI_OFFICE_ROSTER": "/你的路徑/員工名冊.json" }`。

| 項目 | 環境變數 | 通用位置 |
| --- | --- | --- |
| 員工名冊 | `AI_OFFICE_ROSTER` | `~/ai-office/辦公室/員工名冊.json` |
| 工作階段狀態 | `AI_OFFICE_STATUS_DIR` | `~/ai-office/辦公室/狀態` |
| Claude 訂閱額度 | `AI_OFFICE_LIMITS_DIR` | `~/ai-office/辦公室/用量` |
| 交辦面板的專案掃描根目錄 | `AI_OFFICE_PROJECTS_ROOT` | `~/ai-office/projects` |

只搬名冊時，在啟動 App 的終端機設定 `export AI_OFFICE_ROSTER="$HOME/其他位置/員工名冊.json"` 即可。名冊中的 `共用.書架` 和 `共用.白板` 各自指定書架和白板的位置。

若也要搬狀態或額度，先建立實際目錄，再從有相同設定的終端機分別啟動 App、Claude Code 和 Codex CLI。建議用絕對路徑。狀態與額度目錄的相對路徑以家目錄為起點。變更後請重開 App 和 CLI。

```sh
export AI_OFFICE_STATUS_DIR="$HOME/其他位置/狀態"
export AI_OFFICE_LIMITS_DIR="$HOME/其他位置/用量"
mkdir -p -m 700 "$AI_OFFICE_STATUS_DIR/claude" "$AI_OFFICE_STATUS_DIR/codex" "$AI_OFFICE_LIMITS_DIR"
```

Apple Silicon Mac 可執行 `npm run pack` 自行打包，需要 `iconutil` 與本機快取的 Electron arm64 ZIP。輸出的 App 未經 Developer ID 簽章與 Apple 公證。

2026-12-03 執行 `npm test`，36 個測試檔、425 項測試全數通過。

## 資料與隱私

App 在本機讀取名冊、狀態檔及 CLI 紀錄，並可能顯示工作階段名稱、專案和歷史提示。白板會寫回指定的 Markdown 檔並保留一份備份。釘選、交辦紀錄和設定等存於 Electron 的本機使用者資料目錄。從 App 啟動或接續的 CLI 仍依各自設定與服務通訊。 [安全說明](SECURITY.md)

## 範圍

這是單人 macOS 桌面工具。沒有手機版、遠端服務或多使用者權限管理。它呈現本機可取得的訊號，無法透過輪詢掌握所有中間狀態，也不估算費用或代替 CLI 核准工具操作。

## 授權

[MIT](LICENSE)
