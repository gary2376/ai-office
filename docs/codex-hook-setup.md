# 讓 Codex CLI 回報辦公室狀態

本機 Codex CLI 0.170.0 的 `hooks` 功能預設啟用。官方 command hook 透過 stdin 傳入 JSON。辦公室讀取其中的 `session_id`（Codex thread ID）、`cwd`、`hook_event_name`，以及工具摘要事件的 `tool_name` 和 `tool_input`。提示文字、工具回應、助理回覆皆不寫入狀態檔。

| 事件 | 回報 |
| --- | --- |
| `SessionStart`、`UserPromptSubmit` | 工作中，開始處理任務 |
| `PreToolUse`、`PostToolUse` | 工作中，顯示已遮蔽的工具摘要，等待回覆期間由 `PostToolUse` 恢復工作 |
| `PermissionRequest` | 等你回覆，顯示「等你允許」 |
| `Interrupt` | 閒置，顯示「已中斷」。後續工具結束或送出提示時恢復工作 |
| `PostModelRequest` | 成功時直接結束。失敗時只有同一回合的 rollout 已確認撞到用量上限，才顯示「我要過勞了」 |
| `Stop` | 完成後在大廳等候；仍有效的等待或限額保留原狀態 |
| `SessionEnd` | 移除該工作階段的狀態檔 |

## 安裝

1. 在 ai-office 執行 `npm run build:hook`。使用 `command -v node` 找到 Node 的絕對路徑，確認版本為 22.12 或更新版本。以下的 `/absolute/path/to/node` 與 `/absolute/path/to/ai-office` 請換成實際路徑。
2. [README 快速開始](../README.md#快速開始) 已建立 `~/ai-office/辦公室/狀態/codex/`。自訂狀態根目錄時，先建立實際的根目錄及 `codex/` 子目錄，再從有相同 `AI_OFFICE_STATUS_DIR` 的終端機啟動 App 和 Codex。

3. 備份 `~/.codex/config.toml`，再把下列區塊附加到檔案末尾。保留既有的根層 `notify` 與 hook 設定。

```toml
[[hooks.SessionStart]]
[[hooks.SessionStart.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.PreToolUse]]
[[hooks.PreToolUse.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.PermissionRequest]]
[[hooks.PermissionRequest.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.PostToolUse]]
[[hooks.PostToolUse.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.Stop]]
[[hooks.Stop.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.Interrupt]]
[[hooks.Interrupt.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.PostModelRequest]]
[[hooks.PostModelRequest.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2

[[hooks.SessionEnd]]
[[hooks.SessionEnd.hooks]]
type = "command"
command = "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status-codex.cjs'"
timeout = 2
```

4. 重新開啟 Codex CLI，用 `/hooks` 檢查並信任這九筆命令。確認辦公室名冊中有 Codex 員工。

## 驗證

- 在新 Codex 工作階段送出一個會執行本機工具的任務。從另一個終端機查看狀態目錄的 `codex/<thread_id>.json` 與 `codex.json`。執行期間應更新為 `working`，回合完成時更新為 `done`，離開時移除 thread 狀態檔。指令很快時可用檔案的更新時間確認最後一次回報。
- 在回合進行中按下中斷鍵，確認狀態變成 `idle` 並顯示「已中斷」。接著送出新提示，確認恢復 `working`。
- 同時開兩個工作階段時，各自使用不同的 thread 檔。`codex.json` 反映最後完成寫入的一筆。辦公室讀取各 thread 的狀態，工作或閒置回報超過 60 秒後會回退到名冊設定的索引與紀錄。Claude 與 Codex 的 hook 共用清理規則，等待、完成或限額回報超過 24 小時才失效。比等待檔更新時間晚超過 5 秒的紀錄活動可提前結束等待。也可在辦公室的工作階段清單或書桌面板按「移到會議室」。長工具執行或長時間純推理期間，兩個事件之間可能超過 60 秒。
- 若沒有更新，先在 `/hooks` 確認信任狀態，再檢查 Node、產物和狀態目錄路徑。hook 遇到錯誤會靜默離開。

## 用量上限

Codex CLI 0.170.0 的本機 rollout 記錄顯示，失敗回合以 `event_msg/task_complete` 的 `error.codex_error_info` 回報 `usage_limit_exceeded`。辦公室只比對明確的用量或速率上限錯誤碼，每次只檢查有限長度的尾端，並核對回合及事件時間。CLI 派送 `Stop` 時，hook 可由 `transcript_path` 判定。CLI 若跳過 `Stop`，主程序會比對名冊中該 thread 的 rollout 與仍存在的工作或完成回報。因此請在 Codex 員工的「活動紀錄」保留 `~/.codex/sessions/**/*.jsonl`，以及原有索引設定。

隔離測試擷取到以下 stdin 欄位。

- `Interrupt` 包含 `session_id`、`turn_id`、`transcript_path`、`cwd`、`hook_event_name`、`model`、`permission_mode`。
- 連線失敗時的 `PostModelRequest` 包含 `session_id`、`turn_id`、`cwd`、`transcript_path`、`model`、`hook_event_name`、`status`、`error`、`token_usage`。

成功事件在解析 stdin 後直接結束，略過狀態目錄、索引與 rollout。連線失敗樣本的 `error` 是字串，實際撞到用量上限時的內容仍待驗證。hook 只在失敗事件帶有可讀的 `transcript_path`，而且尾端已有同一 `turn_id` 的結構化限額錯誤時更新狀態。若回合完成紀錄尚未寫入，仍由 `Stop` 或主程序的原有備援比對。

已設定原本七組事件時，只需加上 `Interrupt` 和 `PostModelRequest` 的區塊。限額結束依後續工作事件或 24 小時上限判斷。若只靠主程序的 rollout 備援，需持續讀得到匹配的工作檔和尾端錯誤資料；新回合已寫入紀錄或尾端超出讀取範圍時，備援會回退到一般狀態。

## 回復

移除新增的九個辦公室 hook 區塊，或還原設定備份，然後重新啟動 Codex。若曾透過 `/hooks` 信任命令，備份也可一併還原新增加的信任項目。工作或閒置狀態超過 60 秒即失效，等待、完成或限額回報超過 24 小時即失效。名冊可繼續使用 `session_index.jsonl`，並從設定的 rollout 紀錄補回工作目錄。紀錄備援透過索引更新時間推估工作狀態，精度受更新時機影響。
