# ai-office 架構與決策

> 每個決策寫「為什麼這樣、被否決的方案、踩過的坑」。事後補寫沒做過的故事沒有價值。

## 1. 概觀

T26 像素素材使用 624×270 邏輯畫布。執行 `node scripts/make-sprites.mjs` 會以共用調色盤產生 `public/sprites/` 的 PNG 與 `layout.json`。同一指令也會更新 `local/` 的原尺寸與 3 倍最近鄰預覽。只需重合成預覽時，可執行 `node scripts/art/preview.mjs`。


`src/main/` 的 T1 核心只依賴 Node 與共同型別。名冊載入時驗證資料，狀態偵測可注入行程清單與活動時間。快照共用一份行程清單，並按座位排序。

## 2. 關鍵決策

- 打包用 Electron 套件內附的 `checksums.json` 驗證快取 ZIP，雜湊缺失或不符就中止。打包器讀取已驗證的暫存副本，避免快取在校驗後被換掉。
- 接續、分支和交辦共用工作目錄檢查。實際資料夾須位於原有允許範圍、由本機帳號擁有，且群組與其他使用者沒有寫入位元。只對實際目錄套用權限條件，以支援掛載點允許群組寫入的 macOS 外接碟。交辦掃描根目錄和選擇視窗的起始位置由 `AI_OFFICE_PROJECTS_ROOT` 設定。
- Hooks 只在 CLI 各自的紀錄根目錄內讀取轉錄檔，拒絕符號連結並核對檔名和內容的 session ID。Claude 核對標題列，Codex 在同一檔案描述元核對首筆中繼資料及讀取回合尾端。Codex 標題仍由索引依 ID 查找。
- 歷史提示在搜尋前遮蔽，釘選也在儲存與讀取時遮蔽，以降低舊資料或新入口繞過遮蔽的機會。格式比對僅能辨識已知模式，原始 CLI 紀錄仍由各 CLI 管理。

背景、辦公桌椅、雙螢幕亮面和人物分層。前端可依座位狀態疊圖，讓空位沿用同一個桌椅底圖。兩間會議室的桌椅、全像螢幕與門牌畫在 `room.png`，會議人物另用 20×28 動畫格，便於共用同一張背景並替換各席人物。辦公人物維持 24×32。所有動畫格橫向排列，`layout.json` 記錄每格尺寸、索引及每秒幀數，預覽也讀取這份定義。

座標以左上角為原點，x 向右、y 向下。白板文字區 `whiteboardText` 為 `(173, 26, 150, 52)`，底圖保留單一暗色供文字疊印。書架在左上、鐵櫃在其下方，六張 72×48 辦公桌以 3×2 排列。矩形座標皆為 `{x,y,w,h}`。右側 `meetingRooms` 沿用 T22 會議區的外框範圍，上方 Claude 室為 `(451, 9, 167, 122)`，下方 Codex 室為 `(451, 137, 167, 122)`，中間留 6 像素。兩室各有一張矮橫桌，桌子上下各四席，門牌位於室內下緣。每筆座標代表人物腳底中心，20×28 影格從 `(x - 10, y - 28)` 疊上。右半部座位翻轉影格，讓人物朝內。滑鼠移到房間或鍵盤聚焦時顯示的待命人數提示，以及 +N 徽章，都放在第一排座位上方。


- 行程比對使用執行檔 basename，避免把相近名稱或命令的其他參數判成目標行程。
- 白板嚴格解碼 UTF-8，保留 BOM 與原換行。讀取結果即使是空清單也包含白板識別。新增與勾選都核對白板路徑雜湊，勾選另外核對行號、文字、完成狀態，以及該行之前同文字、同狀態的待辦筆數。衝突時畫面重新載入白板並提示，新增欄位保留輸入。寫入拒絕符號連結，同一路徑的編輯依序執行。主程序比對檔案版本，發現外部更新時重新讀取並重新驗證，最多嘗試五次。原始位元組先存入暫存檔，最後一次版本檢查通過才更新單一 `.bak`，隨即替換白板。衝突放棄時保留既有備份。

## 3. 踩過的坑

T14 將鐵櫃整體熱區設為 75×123，使三列櫃門的各格熱區完整落在鐵櫃範圍內。測試檢查各格互斥，以及白板、書架、鐵櫃、徽章、辦公桌與會議室熱區互斥。

## 4. 已知限制與未驗證項目

- Hook 路徑驗證與後續開檔或狀態寫入是分開的系統呼叫。可寫入祖先目錄的帳號若在兩者之間替換目錄，仍可能影響讀寫位置。
- 取得精確的最新活動時間，需要讀取每個 glob 候選的檔案中繼資料。掃描只保留目前最新時間，檔案數超過 200 時仍會繼續讀取中繼資料。
- 最後一次版本檢查、備份替換與白板替換是分開的系統呼叫。外部程式若恰好在版本檢查後、白板替換前寫入，仍可能被覆蓋。

本機 App 的威脅模型是單一使用者自行控制名冊與設定的根目錄。本輪刻意接受以下限制。

- M2：若根目錄的上層符號連結被改指，清單會依重新解析後的位置授權。
- M3：同一白板的不同別名路徑可能進入不同的寫入佇列。
- M4：Smoke 的路徑護欄涵蓋名冊、白板、Electron 設定檔與截圖路徑。名冊引用的書架、鐵櫃與活動紀錄仍可能讀到測試目錄外，開啟檔案也仍可呼叫作業系統。
- M7：原子替換不保留原有 ACL 或群組所有權，群組權限位元也可能受程序的 umask 影響。
- M5：書架和鐵櫃仍在主程序同步掃描。書架在完成遍歷和排序後才套用 5,000 項授權上限，因此大量檔案或慢速磁碟仍可能拖慢主程序。
- 座位逾時會結束快照對該席的等待，已開始的底層 I/O 可能繼續執行。若同文同狀態的待辦取代原行，且該行之前的同類筆數也相同，現有欄位無法區分兩筆。

## 5. T2 桌面程式

- esbuild 將 Electron 主程序與預載打包成 CommonJS，畫面另外打包為 IIFE。三個入口共用 TypeScript 契約。預載只暴露 `window.office` 的方法。IPC 檢查來源頁面、主框架、參數數量與型別。
- 主程序每 3 秒重讀名冊並建立快照。有效快照透過 IPC 推送，讀取失敗由 `getSnapshot` 回報。畫面每輪先讀快照以等待名冊就緒，再讀 session 清單。兩者就緒後更新場景，並在待辦讀取完成後排定下一輪。偵測失敗限於單一座位，每席預設最多等 4 秒，逾時標示閒置。取得活動時間後才取目前時間，超前超過 5 秒會標示時鐘偏差。名冊接受開頭的 UTF-8 BOM 並拒絕無效編碼。畫面有素材、快照和 session 清單即可顯示，白板獨立回報讀取錯誤。白板以非阻塞模式開啟，確認開啟的檔案是一般檔案後才讀取。
- 主程序每次列出書架或鐵櫃都整批換新授權，最多保留 5,000 項。動作前重新取得 lstat 與 realpath，檢查最新清單與各項目授權的根目錄。白名單內的一般文字檔可交給預設程式，資料夾、套件及其他檔案只在檔案管理員顯示。
- Canvas 與 DOM 共用素材配置的邏輯座標系和縮放倍率。背景與工作書桌由 Canvas 繪製，會議室人物使用 DOM 精靈圖，大廳人物與勾勾由 Canvas 繪製，按鈕疊層共用同一套座標。座位名稱、鍵盤熱區與白板表單也以 DOM 呈現。
- 右側面板固定在視窗右緣，與場景分開定位。場景的置中座標與倍率只取決於視窗和畫布尺寸。倍率以 0.25 遞增、最低 1 倍。達 2 倍後，若可用倍率只比整數多 0.25，採用整數倍率以保留像素邊緣的清晰度。預設視窗 1248×580 剛好是 2 倍（與 624×290 場景同比例，無上下黑邊）；1440×810 也是 2 倍，1920×1080 為 3 倍。面板寬度受會議室左側可保留的空間限制，讓書架、鐵櫃、白板、書桌、人數徽章及一部分會議室保持可見。開啟和關閉面板時，焦點移動使用 `preventScroll`。
- Smoke 啟動器以 mkdtemp 建立專用目錄。主程序檢查名冊、白板、Electron 設定檔與截圖路徑的類型和位置，拒絕專用目錄下的符號連結，違規時以狀態碼 1 結束。Smoke 也核對書架分組、鐵櫃檔名與缺項提示，以及白板新增和勾選的寫入結果。
- 鐵櫃 glob 共用子目錄讀取結果，檢查上限為 16 層及 2,000 個項目。書架和鐵櫃遇到個別讀取錯誤會標示「讀取失敗」，並保留其他結果。鐵櫃遞迴探查會略過權限不足的子目錄，繼續探查同層目錄。
- 名稱標籤的矩形由新版桌面座標計算。兩排標籤預設各距桌面 7 個邏輯像素，顯示動作泡泡時移到桌下。

## 6. T7 最近動作

App 與三支 hook 共用 `src/shared/office-paths.ts` 解析路徑。依序採用環境變數、`~/ai-office/paths.json`、`~/ai-office` 通用位置；不內建任何特定磁碟路徑（公開版不該自動信任同名掛載卷）。名冊、書架、狀態和額度可各自移動。App 的快照、工作階段清單、完成確認和等待處理都使用同一個狀態根目錄，隔離的 smoke 測試沿用暫存書架。有效狀態檔優先，其次從名冊活動紀錄中最新的 JSONL 取摘要。狀態檔回報會補充 `doing` 和 `detail`，工作狀態及人數沿用行程和活動時間判定，避免外部文字回報改變工作人數。

對話解析每次最多讀尾端 64 KiB。讀取起點落在檔案中間時略過第一段，並逐行向前找可摘要的工具呼叫。若最新工具呼叫超出此範圍，可能只能顯示較早的動作或無摘要。

狀態 JSON 最多讀取 64 KiB。狀態檔與對話紀錄的檔案及路徑目錄用 `lstat` 檢查類型並拒絕符號連結。用 `realpath` 確認檔案仍位於狀態目錄或活動紀錄樣式的固定目錄內，開檔後再以 `fstat` 核對一般檔案和檔案識別。

Shell 摘要格式為「執行指令：npm test」，整句最多 40 字。程式名稱取 basename，僅在緊接程式名的第二個 token 由 `[A-Za-z0-9:_-]` 組成、長度最多 20 且不以旗標開頭時顯示。遇到 `cd`、`export`、`env`、`sudo` 會嘗試略過前置命令。無法安全辨識程式名稱時只顯示「執行指令」。狀態檔的「正在做什麼」會去除控制字元、整理成單行，並限制為 60 字。兩種摘要都保留敏感標記遮蔽，處理完成後才進入快照與活動紀錄。

## 7. T8 活動紀錄、通知與選單列

- 首份有效快照建立比對基準。主程序按座位比較狀態和已遮蔽的 `doing`，同席同輪的變化合併成一筆。最近 200 筆存於記憶體，依新到舊提供，可按座位篩選。關閉程式後紀錄消失。
- 設定於啟動時從 `userData/settings.json` 載入。使用非阻塞且不跟隨符號連結的方式開檔，只讀取至多 16 KiB 的一般檔案。兩欄都必須是布林值。缺檔時預設開啟通知，讀取或驗證失敗時關閉通知與提示音，並記錄一行警告。寫入時主程序同步驗證 patch，將完整設定寫到同目錄的暫存檔，再以 rename 替換。替換成功後才更新記憶體，連續 IPC patch 會依處理順序合併。
- 完成通知以員工 ID 計時，從首次觀察到工作中開始計算。逾時或快照中斷會重設連續工作時間。30 秒門檻與 60 秒節流使用單調時鐘，輪詢間隔內的狀態切換無法觀察。通知只顯示員工名稱與固定完成訊息。
- macOS 選單列顯示工作人數。關閉視窗時隱藏，點選選單列後顯示同一視窗。輪詢與 IPC 處理器隨視窗存活，真正關閉時一起清理。Smoke 停用選單列與系統通知。

## 8. T9 動作泡泡、活動紀錄與設定

- 動作泡泡用 DOM 文字疊在 Canvas 上，共用場景的整數倍率。純函式把泡泡連同尾巴放在桌面矩形上方，顯示泡泡時姓名移到桌下方。截斷依字素計數，18 字上限包含省略號，避免拆開組合字元。
- 活動面板沿用右側面板。開啟時及 renderer 每輪快照更新時讀取紀錄，在畫面依座位篩選並取最近 30 筆，同時間保留主程序的順序。設定面板一次儲存一個欄位，等待期間阻止重複切換並保留鍵盤焦點，失敗時回復上次確認的設定並顯示錯誤。
- Smoke 先完成既有書架及白板檢查，再於暫存書架目錄原子發布狀態檔。主程序下一輪快照產生真實事件，供泡泡和活動面板截圖驗證。設定同時核對畫面切換與暫存設定檔內容。

## 9. T10 macOS 打包

- Electron Packager 使用本機快取的 Electron arm64 ZIP，可透過 `ELECTRON_CACHE` 指定快取目錄。應用程式內容在 `Contents/Resources/app/`，明確允許 `dist/` 與根目錄的 `package.json`，避免把私人資料或開發檔案帶進 App。主入口為 `dist/main.cjs`。esbuild 已整合應用程式程式碼，外部匯入由 Electron 和 Node 內建模組提供，因此可排除整個 `node_modules/`。打包明確關閉 ASAR，讓部署內容可直接檢查，也避免 Electron Packager 為寫入 ASAR 完整性摘要而重簽 Framework。
- 每次建置清空 `dist/`，只輸出指定的編譯與畫面檔案，以及 `public/sprites/` 的素材清單。打包前遞迴檢查，遇到符號連結、特殊檔案或清單外項目就中止。Electron Packager 關閉跟隨符號連結。
- 圖示沿用 `public/sprites/` 的像素素材，先合成 512 × 512 PNG，再輸出各尺寸的 `build/icon.iconset/`，優先由 macOS 的 `iconutil` 轉成 `build/icon.icns` 供打包使用。若 `iconutil` 回報 `Invalid Iconset`，腳本會把相同尺寸的 PNG 直接寫入 ICNS。

### 怎麼開啟

開發時用 `npm start` 建置並啟動。要產出 App，在已安裝專案依賴的 Apple Silicon Mac 上執行 `npm run pack`，完成後在 Finder 開啟 `out/AI 辦公室-darwin-arm64/AI 辦公室.app`。

App 未經 Developer ID 簽章與 Apple 公證。首次開啟若遇到 Gatekeeper 提示，對自己打包的 App 按右鍵 →「打開」。若仍被擋，嘗試開啟後到「系統設定」→「隱私權與安全性」選擇「強制打開」。[Apple 支援](https://support.apple.com/zh-tw/102445)

## T13 多 session 探索與接續

- 有效狀態檔優先。Claude 從 14 天內依修改時間取最新 60 份對話紀錄，每份讀取尾端 256 KiB。Codex 讀取名冊明列或同一 Codex 資料目錄下的索引尾端 4 MiB，工作目錄可由名冊指定的 rollout 起始 64 KiB 補齊。兩者的具名紀錄保留 14 天，未命名紀錄保留 24 小時。來源讀取各自處理錯誤，略過符號連結與無效資料列。
- 快照與 `getSessions` 共用 3 秒快取。快照的 `workingCount` 和 `workingSessionCount` 都計算完整清單中的工作中 session，`sessionCount` 計算清單總數。書桌上限只在分配時套用。原本的員工狀態仍用於活動紀錄與完成通知。
- 接續 IPC 只接受最近一次 `getSessions` 發布的員工與 session 配對。授權在發布後 10 分鐘到期，名冊變更時清除。工作目錄留在主程序，接續結果和錯誤使用固定訊息。
- 主程序從固定受信任目錄找可執行的 CLI，並以絕對路徑啟動。工作目錄須位於家目錄或 `/Volumes/` 下，經 `realpath` 驗證未逃出根目錄，且禁止其他使用者任意寫入。失效時改用家目錄並在結果告知。Shell 命令以 `/bin/zsh -f -c` 執行，再由 `osascript` 將安全引用後的字串交給 Terminal。Smoke 模式回報「已略過」。
- Claude 與 Codex hook 驗證狀態根目錄與各自子目錄的實際路徑後才寫入。每次最多清理 20 個檔案。長效狀態以 JSON 更新時間判斷，上限 24 小時。一般工作與閒置檔案在檔案修改時間超過 10 分鐘後清理。Codex 最近的工作檔可留至 24 小時供限額偵測配對，已處理的完成事件也保留標記供重送比對。檔名必須符合 session ID 格式，且 JSON 的 `session` 必須與檔名相符。
- 索引的早期資料與大型 Claude 對話前段可能超出讀取範圍。缺少名稱時顯示六碼識別前綴，缺少可用工作目錄時回到家目錄。自動測試覆蓋 shell 參數與 AppleScript 字串往返，實際 Terminal 授權及啟動流程待實機驗證。


## T15 session 場景與面板

- 主程序與畫面共用座位分配函式。六張書桌依等待、過勞、工作中分配，各組依狀態事件時間由新到舊排列。大廳顯示最多八個待處理的完成 session。T26 只將員工 ID 為 `claude` 或 `codex` 的閒置 session 分配到會議畫面，每間按最近活動取八位並用 +N 顯示其餘人數。其他員工的閒置 session 仍隨完整清單發布，可從面板末尾的「其他」分組接續。完整清單含尚未分到書桌的工作階段。
- 會議室與書桌使用同一面板。會議室列出全部 session，並把點選房間的待命分組排在首位、捲回面板頂端。從書桌開啟則顯示點選的 session。IPC 繼續交付完整且省略 cwd 的 session 清單，分配結果由共用函式計算。以員工 ID 與 session ID 綁定該列，輪詢重新分配書桌時仍可追蹤原本點選的 session。每筆接續請求等待 IPC 結果後才可重送。面板接續結果在四秒後或關閉面板時清除，未完成的請求仍維持防重送。鐵櫃操作提示隨面板關閉清除。
- Smoke 在暫存目錄重新打包測試入口，沿用既有路徑護欄和測試，並核對真正 IPC 路徑記錄的「已略過」。測試入口把該結果傳回 renderer，以驗證提示文字。產出的 App 仍由正式主程序決定通知對象與開啟終端機的行為。

### T18 Codex 主動回報

- Codex CLI 0.170 官方 command hooks 在工作階段啟動、送出提示、工具前後、回合停止和工作階段結束時傳入 stdin JSON。工具事件補摘要，回合停止時保留仍有效的等待或過勞，正常完成回報 done。工作階段結束會移除該工作階段的狀態檔。既有的 `notify` 仍由 CLI 呼叫。設定與信任步驟見 [Codex hook 設定](codex-hook-setup.md)。
- Claude 與 Codex 各自打包成獨立的 CJS，來源共用輸入上限、摘要處理、實際路徑驗證、原子寫入和清理。Codex 需要事先建立狀態根目錄及 `codex/`，可從 `session_index.jsonl` 尾端取得 thread 名稱。
- Codex 狀態必須在有效期內，且 thread ID 與檔名相符。索引仍提供備援與名稱，rollout 的 `session_meta` 可補接續所需的工作目錄。工作或閒置事件超過 60 秒時會回退到既有偵測；目前 hook 只回報離散事件。

## T19 書桌與鐵櫃

- 鐵櫃 N 對應最近一次 `getSessions` 清單分給第 N 張書桌的 session。點開時依序顯示專案規則、Claude 專案記憶及名冊中的員工全域私人規則。空桌依同號名冊座位列出員工的全域私人規則；同號座位沒有員工時顯示「這個座位目前沒有 session」。輪詢發現對應 session 改變時，畫面關閉舊面板，主程序撤銷其開啟授權。
- 專案規則只列專案根目錄內實際存在的三個指定檔名。Claude 記憶目錄以 cwd 的斜線與句點替換成連字號定位。專案路徑共用終端機接續的 cwd 驗證。驗證失敗時保留私人規則與原因提示，各組項目依自身根目錄授權，避免符號連結跨組取得權限。完整 cwd 留在主程序，畫面用縮短後的路徑標籤。

## T20 等你回覆

- 狀態檔以 `等待原因` 記錄 `permission` 或 `question`。舊的 `idle` 等待仍可讀取，`idle_prompt` 事件不再寫入。狀態讀取與兩支 hook 清理共用有效期。
- `PostToolUse`、`UserPromptSubmit`、`SessionStart` 會恢復工作狀態，`SessionEnd` 移除該 session 的狀態。Claude 對話紀錄的使用者或助理活動，以及 Codex 索引的更新時間，比等待檔晚超過 5 秒時也會離開等待。這 5 秒容許 hook 前後的寫入時間差。
- 工作階段清單與書桌面板的「移到會議室」（其他員工為「改為待命」）透過 `dismissWaiting(employeeId, sessionId)` 驗證最近一次發布的配對。主程序以原子替換寫入閒置狀態並保留名稱與專案，同一等待事件重複操作不會再寫入，較新的等待事件可再次取得書桌順位。Smoke 的狀態寫入限於暫存根目錄。
- Claude 安裝時需把既有命令也登錄為 `Notification` hook，以及 matcher 為 `AskUserQuestion` 的 `PreToolUse` hook。Codex 0.170.0 透過 `PermissionRequest` 回報核准等待，安裝方式見 [Codex hook 設定](codex-hook-setup.md)。
- 右上角分子與選單列數字只計工作中的 session。等待另列於右上角，並在選單列附加 `!`。桌上沿用待機素材，使用琥珀色狀態燈與泡泡，減少動態偏好下持續顯示。主程序依員工、session ID 和等待事件時間追蹤等待。進入等待時依設定通知一次，持續等待每 30 分鐘最多再以「<session 名稱> 還在等你回覆」提醒一次。Smoke 停用通知，並擷取等待泡泡與 session 鐵櫃。

## 終端機接續與背景 session（2026-11-29）
前景的 `claude --resume` 會隨 Terminal 視窗關閉（SIGHUP）而結束；以 `claude --bg` 啟動的背景 session 由 Claude 的 daemon 管理，關掉終端機仍會繼續。因此 Claude 的「在終端機接續」改為：先在 `~/.claude/jobs/*/state.json` 找 `sessionId`／`resumeSessionId` 等於該 session 的背景工作（最新者），找不到才 `claude --bg --resume <id>`（需要該資料夾已信任），再用工作 id（session id 前 8 碼）`claude attach` 當檢視器；Ctrl+Z 或關視窗都不會停止 session。Codex 沒有背景模式，`codex resume` 仍隨視窗關閉而結束（已知限制）。已用實際 `claude --bg --resume` 驗證：既有工作會被沿用、不會產生複本。



## T22 完成待處理與用量上限

| 狀態 | 場景與順位 | 狀態檔有效期 | 如何離開 |
| --- | --- | --- | --- |
| `waiting` | 書桌第 1 順位，琥珀色泡泡 | 24 小時 | 「移到會議室」改為閒置。後續工作事件恢復工作；晚超過 5 秒的提供者活動也可解除。結束或到期後改以可用紀錄推估 |
| `overloaded` | 書桌第 2 順位，趴桌與紅橙色「我要過勞了」 | 24 小時 | 後續工作事件恢復工作。結束或到期後改以可用紀錄推估 |
| `working` | 書桌第 3 順位 | 60 秒 | 互動需求、完成、中斷或已確認的限額事件更新狀態。結束移除回報，到期後改以可用紀錄推估 |
| `done` | 大廳，最近完成的 8 位可操作，角落顯示 +N | 24 小時 | 點角色接續成功或按「標記為已處理」改為閒置。後續工作事件恢復工作。結束或到期後改以可用紀錄推估 |
| `idle` | 會議室待命 | 一般回報 60 秒；完成處理標記最多保留 24 小時 | 後續工作、完成或互動事件更新狀態。結束移除回報，到期後改以可用紀錄推估 |

- Claude 與 Codex 正常 `Stop` 寫入「完成了，等你下一步」。通用 `Stop` 尊重有效的等待或已確認限額；`PostToolUse`、`UserPromptSubmit`、`SessionStart` 恢復工作，`SessionEnd` 移除狀態檔。這讓只有文字回覆的對話也能留下明確的完成事件。
- Codex 的 `Interrupt` 回報閒置並顯示「已中斷」。`PostModelRequest` 只在失敗事件有同回合的結構化 rollout 限額錯誤時回報過勞。成功事件解析 stdin 後直接結束，避免每次模型請求都存取狀態目錄、索引或 rollout。回合完成紀錄尚未寫入時，由既有備援比對。
- `acknowledgeDone(employeeId, sessionId)` 與 `dismissWaiting` 共用處理流程。主程序核對最近公開的配對、狀態檔實際路徑與事件時間，再原子替換為 idle。重送同一事件維持冪等。點角色走既有接續 IPC，Terminal 接受開啟命令後才嘗試標記，期間的新事件保留。Terminal 視窗內的 CLI 是否啟動成功，仍須從該視窗確認。原子替換前的版本核對與 rename 是分開的系統呼叫。
- 快照新增 `doneSessionCount`、`overloadedSessionCount`。選單列可並列 `!`、`✓N` 和 `⚠N`。完成與限額通知依工作階段和事件時間去重並節流，標題只用顯示名稱和固定文字。Smoke 停用系統通知。
- 大廳可行走矩形避開家具熱區，路徑點限制於各自矩形。移動速度 12 px/s，目標間隔 2–5 秒，角色腳底中心保留至少 10 px。減少動態偏好使用固定站位。24×32 的走路、站立待機與趴桌素材可用同一產生腳本重建。大廳角色用原生按鈕支援 Tab 與 Enter。
- 書架只列起始文件及「共同規則」「標準流程」「個人背景與習慣」「資料位置」四個目錄的規則，遞迴排除隱藏項目、備份、辦公室狀態和待辦檔。

### Claude 設定

本機 Claude Code 2.1.309 的 `StopFailure` payload 以 `error` 回報類型，`rate_limit` 與伺服器 `overloaded`、網路、驗證及帳務錯誤分開。只接受明確的用量或速率上限類型，狀態檔只寫固定泡泡文字。單元測試用 stdin fixtures 驗證，真實撞額度時的 hook 派送待實機驗證。

重建 hook 後，在 `~/.claude/settings.json` 既有 `hooks` 下合併這個事件，Node 路徑依安裝位置調整。既有 `Stop` 同樣須指向更新後的 Claude hook。

```json
{
  "hooks": {
    "StopFailure": [
      {
        "matcher": "rate_limit",
        "hooks": [
          {
            "type": "command",
            "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"
          }
        ]
      }
    ]
  }
}
```

Codex 0.170.0 的限額備援與需保留的 hook 區塊見 [Codex hook 設定](codex-hook-setup.md)。

## T28 白板交辦

- 未完成待辦可以從白板開啟交辦面板。開新對話需選 Claude 或 Codex，再選專案資料夾。接續功能使用現有的 session 清單，按專案分組顯示，接續成功後由主程序寫入系統剪貼簿。待辦完成狀態仍由使用者勾選，交辦不寫入白板檔。
- `office:listProjects` 由共用 session 快取取 cwd，使用 `validateResumeCwd` 查核家目錄與 `/Volumes` 的信任邊界，依實際路徑去重，按最近活動排序取最多 12 個專案，另列家目錄。Renderer 只取得名稱及不透明 ID。重新發布會換發 ID，名冊變動會撤銷授權，清單 10 分鐘後到期。啟動前再次驗證專案路徑及發布授權，目錄無法使用時回傳固定錯誤。
- `office:startConversation` 與 `office:resumeSessionWithTodo` 沿用 IPC 的 sender、主 frame、頁面與參數數量檢查，主程序再驗證輸入。新對話去除控制字元，拒絕換行、空白或超過 500 字的提示，沿用固定目錄的 CLI 解析。Terminal 收到的命令經 `shellQuote` 與 `buildOsascript` 轉義，固定的 zsh 腳本用位置參數接收 cwd、CLI 路徑與提示，並在單一提示參數前加上 `--`。接續也先驗證剪貼簿文字，再沿用已發布 session 的授權及接續流程，成功後才複製原文。
- 同一待辦文字與實際專案路徑共用進行中及八秒內的成功啟動結果，失敗可重試。活動紀錄只追加「交辦」及資料夾名稱。Smoke 通過驗證後回「已略過」，跳過 Terminal 與剪貼簿。實際 CLI 的互動啟動和 macOS Terminal 授權需實機確認。

## T29 用量、搜尋篩選與分支

- 用量只統計本機 JSONL。Claude 讀取 `~/.claude/projects/` 下帶時間戳的 assistant `message.usage`，依訊息 ID 與請求 ID 合併串流重複紀錄。合計包含輸入、輸出、快取建立與快取讀取。Codex 讀取 `~/.codex/sessions/` 下的 `event_msg`／`token_count`，依事件序號去重，有每次用量時使用 `last_token_usage`，只有累計值時用 `total_token_usage` 的相鄰差值。Codex 的快取讀取是輸入的子集，合計優先採事件回報的 `total_tokens`，所以表格各欄相加可能與合計不同。介面呈現記錄到的 token 量，沒有金額。
- 只掃描修改時間在七天內的紀錄，再依事件時間計入今日（本機午夜起）、近五小時與近七天。今日前五名沿用已探索的 session 名稱與專案資料夾名，查無名稱時使用未命名標籤。主程序用非同步串流與逐行上限處理 JSONL，略過壞行，拒絕符號連結和特殊檔案；每檔上限 64 MiB，每輪最多處理 512 MiB，超限或遇到無法安全讀取的檔案時顯示「部分資料」。記憶體快取以路徑、mtime、大小辨識未變動的檔案，重用數字與時間摘要，重新計算滑動時間窗。更新與三秒快照分開，每 60 秒更新一次。 `office:getUsage` 只回傳時間、部分資料旗標、統計數字及排名顯示標籤。Smoke 的兩個用量根目錄都經專用暫存目錄檢查。
- 「全部 session」的搜尋只比對已載入的名稱、專案和最近動作，使用不分大小寫的子字串比對。晶片計數依符合搜尋的清單計算，切換時保留房間和員工分組順序。搜尋與選取的晶片只存在當次面板，快照更新保留操作狀態，關閉後重設。
- 「分支」從書桌與完整 session 清單發出 `office:forkSession`。主程序查核最近發布的員工和 session 配對，沿用可信任的 CLI 目錄、工作目錄驗證及 Terminal 引用方式，將固定腳本與 CLI 參數分開傳遞。Claude 使用 `--resume <id> --fork-session`，背景 session 也走同一指令。此環境的 Codex CLI 說明確認支援 `fork <id>`。 `office:getForkKinds` 提供名冊中對應這兩種 CLI 的員工 ID。相同 session 的進行中請求與八秒內的重複點擊共用一次啟動，活動摘要只記「分支」與資料夾名稱。Smoke 回「已略過」，實際 Terminal 授權與互動式分支待實機確認。
- 主環境使用 Node 22、已安裝的依賴與可啟動的 Electron 執行 `npm run smoke`。啟動器會產生兩種假用量紀錄及一個超限檔，獨立步驟核對兩個用量合計和「部分資料」、搜尋與晶片顯示列數、重開重設，以及分支顯示「已略過」。

## T30 每週與 5 小時額度（已用／剩餘）

- **Codex**：每個 `token_count` 事件帶 `rate_limits`（`primary`＝5 小時、`secondary`＝每週，含 `used_percent`、`window_minutes`、`resets_at`）。用量讀取器在同一次串流中取各檔最新一筆，跨檔取觀測時間最新者；依 `window_minutes` 判斷視窗，不靠欄位名稱。這是 Codex 自己寫在本機的檔案，不需憑證、不呼叫 API。
- **Claude**：Claude Code 只在 status line 命令的 stdin 提供 `rate_limits.five_hour|seven_day.{used_percentage,resets_at}`（Pro／Max 訂閱，第一次回覆後才有，任一視窗可能缺席），沒有本機檔案可讀。`hooks/office-statusline.cjs` 是轉接腳本：讀 stdin、只把兩個視窗的百分比與重置時間寫到 共用路徑解析所得用量目錄中的 `claude-limits.json`（0600，原子寫入，拒絕符號連結，60 秒內且數字相同不重寫），再把原樣 stdin 交給原本的 status line 命令並沿用其結束碼；寫入失敗一律靜默，不影響狀態列。`~/.claude/settings.json` 的 `statusLine.command` 已改為 `if node 與腳本存在 then node 腳本 <原命令> else <原命令>`，沒有 node 或檔案時退回原命令。先備份再改，只動 `statusLine.command` 一行。
- 過了 `resets_at` 的視窗視為已重置而不顯示（等下一筆回報），避免顯示過期的百分比；沒有資料時面板顯示說明文字。Claude 的資料只在有互動式 Claude Code 對話執行時更新（背景工作 `--bg` 是否呼叫 status line 未驗證）。
- 限制：額度數字是供應商回報的最後一次觀測，面板標示「額度資料時間」；Claude 的 5 小時視窗在閒置後會消失，只剩每週。

## T31 額度警示、交辦額度提示、最近交代

- **額度警示**：用量每 60 秒更新後，`createLimitTracker` 依剩餘百分比判斷：每週剩 20%、10%，5 小時剩 10%。同一個 AI、視窗、重置時間與門檻只通知一次（越過更低門檻會再通知；重置後的新視窗重新計算）；通知設定關閉時既不發也不記錄，之後開啟仍會通知。任一 AI 每週剩 20% 以下時托盤標題加 `⛽`。通知標題只含 AI 名稱、剩餘百分比與重置時間。smoke 模式不建立追蹤器、不發通知。
- **交辦額度提示**：交辦面板在 Claude／Codex 按鈕下顯示每週與 5 小時剩餘，偏低（每週 ≤20% 或 5 小時 ≤10%）標示「額度偏低」。資料取自 `office:getUsage`，取不到時不顯示、不影響交辦。
- **最近交代**：Claude session 探索時，沿用已讀取的每個對話尾端 256 KiB，取最後一則「使用者實際輸入」的文字（略過工具結果、`<` 開頭的指令包裝或系統提醒、`Caveat:`、中斷標記、meta 與 sidechain 列），單行化、遮蔽秘密（命中 token／password／secret 等關鍵字時整行後段遮蔽）、截成 40 字後放入 `Session.lastPrompt`。所有 session 列（書桌、全部 session、交辦接續）都顯示「最近交代：…」，搜尋也比對該欄位。Codex 的 rollout 把系統注入的訊息也記成 user 角色，無法可靠分辨，所以先不做。

## T32 歷史指令搜尋、開機啟動、交辦去向

- **歷史指令搜尋**（`src/main/history.ts`）：搜尋最近 14 天 Claude 對話裡「你實際輸入」的文字（沿用 `typedPrompt` 的規則，略過工具結果、指令包裝、提醒與 sidechain，單行化並遮蔽秘密，每筆最多 300 字）。檔案清單沿用員工名冊的活動紀錄樣式，略過子代理與符號連結，最多 300 個檔案、單檔上限 64 MiB；逐行串流並以 `"type":"user"` 先過濾，快取以 (路徑, mtime, 大小) 辨識。多個關鍵字以空白分隔，全部符合才算；結果依時間新到舊，最多 50 筆，空查詢給最新 30 筆；續接複製出的重複指令以 (時間, 文字) 去重。`office:searchHistory` 只接受 ≤100 字的字串。結果只有時間、專案資料夾名稱、session 名稱與文字，不含路徑。「在終端機接續」只出現在目前清單裡有的 session，並沿用既有的 `resumeSession` 授權。符號連結的對話檔（例如你把某個對話連結進專案資料夾）依既有規則不會被搜尋，也不會出現在辦公室。Codex 的指令無法可靠與系統注入訊息分辨，所以先不做。
- **開機啟動**：`Settings.開機啟動` 為選填布林（預設關，舊的 settings.json 仍有效）。只有打包後的 App（非開發、非 smoke）才呼叫 `app.setLoginItemSettings`；登入項目啟動時也會顯示視窗。App 建議放在內建磁碟的 `/Applications`（外接碟開機時可能還沒掛載）；共用資料夾還沒掛載時視窗顯示讀取失敗，App 每 3 秒重試，掛載後自動恢復。
- **交辦去向**：交辦成功（開新對話或接續）後，主程序把「待辦文字、AI、專案或 session 名稱、時間」存到使用者資料夾的 `assignments.json`（0600、原子寫入、拒絕符號連結、最多 100 筆、30 天）；白板該待辦的按鈕改顯示「已交辦」，tooltip 與無障礙名稱帶去向。不修改白板檔；`已略過`（smoke）不記錄；記錄失敗不影響交辦。

## T33 對話上下文大小與換新對話提示

- 動機：用量主要由少數超長對話造成（每回合重讀整段上下文）。共用規則 `共同規則/對話長度與換新對話.md` 要求所有 AI 在階段結束、換主題、對話過長或額度偏低時提醒使用者換新對話並附交接摘要；這裡提供「看得到大小」的輔助。
- `contextSize(row)`：Claude 對話中最後一則（非 sidechain）助理回合的 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`，即該回合讀到的上下文。沿用既有 session 探索已讀的對話尾端，不增加檔案讀取；放進 `Session.contextTokens`。Codex 不做。
- session 列在 ≥10 萬 token 時顯示「上下文約 N k」，≥30 萬加「・建議開新對話」並以警示色標示；「完成了」通知在 ≥30 萬時標題附「上下文約 N k，建議下次開新對話」（`outcomeTitle`）。過勞通知不變。門檻是經驗值（agent-inferred），集中在 `session-view.ts` 與 `notify.ts` 各一個常數。

## T34 交辦可選任何專案資料夾

- 交辦面板的專案清單由三部分組成：①最近工作階段的資料夾（最多 12 個）②程式內建的專案根目錄（見 `src/main/index.ts` 的 `projectsRoot`）底下的子資料夾（略過隱藏與 `_` 開頭，例如 `_backups`；最多合計 60 個）③家目錄。每一項都經 `validateResumeCwd`（家目錄或外接碟之下、他人不可寫、非符號連結逃逸）。
- 「選擇其他資料夾…」按鈕呼叫 `office:pickProject`，由主程序開系統的資料夾挑選視窗（預設在專案根目錄）；挑到的路徑再走同一組檢查才登記成不透明的 `projectId`（同一資料夾重複挑沿用同一個 ID；同名加 `（2）`）。renderer 只拿到 `projectId` 與顯示名稱，不會收到路徑；不在信任範圍內的資料夾（例如 `/etc`、他人可寫）會被拒絕並說明。smoke 模式不開對話框。

## T35 交辦開的對話不隨終端機視窗結束

- 問題：交辦「開新對話」原本是 `claude`／`codex` 直接跑在 Terminal 視窗裡，關掉視窗（SIGHUP）工作就停了。
- Claude：新對話改為 `claude --bg -- "<待辦>"`（背景工作，由 Claude 的 daemon 管理），再從輸出解析 8 碼工作 id 以 `claude attach` 檢視；關視窗只是中斷檢視，工作繼續（我實測 `claude --bg -- "-…"` 的提示會原樣送出並執行）。背景啟動失敗（例如工作區未信任）時顯示說明並停住。
- Codex：沒有背景模式，改為在 macOS 內建的 `/usr/bin/screen` 開 detached session（`screen -dmS ai-office-<時間>-<亂數> codex -- "<待辦>"`）再 `screen -x` 附加；關視窗只會 detach，Codex 繼續跑（我實測 codex 在 detached screen 內存活）。提示在 screen 與 shell 之間都是單一 argv，不經 shell 解讀。
- Codex 的「在終端機接續」同樣改用 screen：名稱 `ai-office-codex-<session id 前 8 字>`；該名稱的 screen 已存在就直接 `-x` 附加，不重複啟動。想回來可用 `screen -ls` 與 `screen -x <名稱>`。
- 注意：zsh 的 `"$name[[:space:]]"` 會被當成陣列下標，必須寫 `"${name}[[:space:]]"`（已修）。測試用假 screen 取代 `/usr/bin/screen`，其餘腳本邏輯照實執行。分支（fork）與 Claude 既有接續流程不變。

## T36 交辦去向看得見、對話有名稱

- 白板未完成的待辦下方直接顯示琥珀色「→ Claude・專案（時間）」（原本只有按鈕的 tooltip）；內嵌白板空間小時可能被截斷，完整內容在展開的白板面板。功能上線前的交辦沒有紀錄，無法補。
- 對話名稱：Claude 以 `--bg --name "交辦：<待辦前 24 字>"` 啟動（實測 `--name` 會寫進背景工作與對話檔的 `custom-title`，辦公室與 `claude agents` 都顯示這個名稱，不再是隨機碼）；Codex 的 screen 名稱為 `ai-office-<資料夾 ASCII 名>-<時分秒>`（Codex 的執行緒名稱由 Codex 自己產生，無法指定）。名稱經單行化與秘密遮蔽。

## T37 視窗比例、白板加高與歷史釘選

- 牆面加高 20 像素（畫面 624×290），白板文字區 y=14、高 94，預設視窗 1248×580（剛好 2 倍）。書桌、通道、窗戶、鐵櫃、會議室座標同步下移，由 `scripts/make-sprites.mjs` 與 `scripts/art/room.mjs`（`D`）產生。
- 會議室面板（全部 session）可「釘選」對話：`src/main/pin-log.ts` 把釘選存到 userData 的 `pins.json`（0600、原子寫入、拒絕符號連結、最多 100 筆、不會過期），關機重開仍在。釘選以「員工＋對話 ID」為單位，只存 ID、專案名、名稱與最近一句指令。已釘選的對話固定顯示在面板最上方；對話已不在清單時，另列「已釘選（目前不在清單）」，只能取消釘選、顯示 ID 前 8 碼供手動接續。歷史面板不再有釘選。
- 待辦打勾完成滿一天自動從白板刪除：`src/main/todo-expiry.ts` 每分鐘檢查，首次看到某項已完成時記下時間（`todo-done.json`，0600），滿 24 小時後用與勾選相同的安全寫入路徑刪掉該行（會留 `.bak`）。每個已完成項目各自計時，鍵為「白板身分＋文字＋第幾個同名已完成項」，同名或換白板不會互相沿用；程式碼圍欄（``` 或 ~~~）內的 `- [x]` 不算待辦。取消勾選或手動刪除會重新計時；App 關著時完成的項目，從下次看到起算。已知限制：若兩次檢查之間（約 1 分鐘）把同一項取消再勾回，計時不會重設；外部編輯器在寫入瞬間存檔仍有極小的覆蓋視窗（沿用勾選的寫入協定，會留 `.bak`）。smoke 也會執行這段，以便抓到啟動期錯誤。
- 會議室面板每個待命／已完成的 session 有「移除」按鈕：只是從辦公室隱藏，不刪除 Claude／Codex 的對話檔。隱藏清單存在 userData 的 `hidden-sessions.json`（沿用 `pin-log.ts`，0600），在 `createSessionCache` 的載入端過濾（`src/main/hidden-sessions.ts`），所以人數、書桌、大廳、通知都一致。進行中或等你回覆的 session 不能移除；隱藏中的 session 重新開始工作會自動回來。面板最下方「已移除的 session」可還原。

## 重新命名 session

- 會議室每列有「重新命名」。名稱存在 userData 的 `renamed-sessions.json`（沿用 pin-log 儲存），讀取時由 `withRenames` 覆蓋顯示名稱；Claude／Codex 的對話檔不會被改，所以只在辦公室裡看得到新名稱，終端機與 `claude agents` 仍是原名。
- 名稱為 80 字內的單行文字；留空會刪除覆蓋並還原原名。輸入框開啟時，面板輪詢不會重建清單，避免打到一半被清掉。

## 鐵櫃的專案地圖

- 專案 `AGENTS.md` 的 `## 專案地圖`（每行 ``- `路徑` — 用途 — 先讀時機``，格式見共用標準）會在鐵櫃多出「專案地圖」群組，列出存在的資料夾與入口檔。Agent 靠同一段文字（AGENTS.md）知道該先讀什麼，鐵櫃只是讓人看到同一份。
- `src/main/project-map.ts` 負責解析與路徑規則：忽略 fenced 範例與超長行、清掉控制與方向字元；`local/`、`data/`（`data/README.md` 例外）、`node_modules/`、`dist/`、`.git`、`.env*` 一律不列。`locker.ts` 讀取前先驗證 AGENTS.md 是專案內的一般檔案（不跟隨連結、最多 256 KiB），列舉時用 canonical 路徑並再次套用排除規則，所以連結繞進 `local/` 的項目會被略過；最多 30 項。
- 已知限制：檢查到開檔之間的路徑替換仍有極小的時間窗；地圖的「先讀時機」欄只給 agent，鐵櫃只顯示用途。

## Claude Code hook 安裝

先完成 [README 快速開始](../README.md#快速開始) 的目錄建立與 hook 建置。一般安裝使用 `~/ai-office/辦公室/狀態`。自訂狀態目錄時，讓 App 和 Claude Code 繼承相同的 `AI_OFFICE_STATUS_DIR`。

若尚未建立 `~/.claude/settings.json`，可用下面的完整範例。已有設定時，先備份，再把各陣列項目合併進現有的 `hooks`。把命令中的兩個絕對路徑換成 README 步驟印出的 Node 和 hook 路徑。

```json
{
  "hooks": {
    "SessionStart": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "UserPromptSubmit": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "PostToolUse": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "Stop": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "StopFailure": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "SessionEnd": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "Notification": [{"hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}],
    "PreToolUse": [{"matcher": "AskUserQuestion", "hooks": [{"type": "command", "command": "'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-status.cjs'"}]}]
  }
}
```

重新啟動 Claude Code。送出一個任務後檢查 `claude/` 是否出現該 session 的狀態檔。

Claude 額度另由 `hooks/office-statusline.cjs` 取得。在 `statusLine.command` 以 Node 執行該腳本，例如 `{"type":"command","command":"'/absolute/path/to/node' '/absolute/path/to/ai-office/hooks/office-statusline.cjs'"}`。一般安裝使用 `~/ai-office/辦公室/用量`，自訂時讓 App 和 Claude Code 繼承相同的 `AI_OFFICE_LIMITS_DIR`。若已有狀態列命令，可把原執行檔與各個參數依序傳給腳本以保留輸出。原設定若含管線等 shell 語法，請先封裝成可執行腳本。
