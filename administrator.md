# 羽球排名：管理員手冊

這份文件寫給管理員：負責設定、維護這個網站，以及處理成員問題的人。
一般球友的使用說明請看 [README.md](README.md)。

## 常用網址

| 用途 | 網址 |
|---|---|
| 網站（給大家用） | https://germman1210.github.io/badminton-ranking/ |
| 程式碼（GitHub） | https://github.com/germman1210/badminton-ranking |
| 資料庫後台（Supabase） | https://supabase.com/dashboard/project/uhvtzbhxlebofmtfitjd |
| SQL Editor | https://supabase.com/dashboard/project/uhvtzbhxlebofmtfitjd/sql/new |
| 帳號列表（刪除帳號用） | Supabase 後台 → Authentication → Users |

## 身分與權限

| 動作 | 不用登入 | 一般成員 | 可修改資料 | 管理員 |
|---|---|---|---|---|
| 看排名、比賽、選手頁 | ✓ | ✓ | ✓ | ✓ |
| 登錄比賽 | | 自己有參加、最近 14 天內 | 任何比賽、任何日期 | 任何比賽、任何日期 |
| 刪除比賽 | | 自己登錄的，限當天 | ✓ | ✓ |
| 修改比賽 | | | ✓ | ✓ |
| 新增 / 改名 / 封存 / 刪除選手 | | | ✓ | ✓ |
| 設定別人的身分、停權 | | | | ✓ |
| 刪除某個帳號登錄的所有比賽 | | | | ✓ |
| 上傳備份、清空資料 | | | | ✓ |

- 任何人都可以用 Email 註冊，註冊完就是一般成員，可以馬上登錄自己的比賽。
- 「當天可刪除」以台灣時間判斷。
- 規則寫在資料庫裡（`supabase/schema.sql` 的觸發器與 RLS），就算有人繞過網站直接呼叫 API，也做不到沒有權限的事。網站只是把沒權限的按鈕藏起來。
- App 裡不能把別人設成管理員。要新增管理員，請在 SQL Editor 執行（Email 換成對方的）：
  ```sql
  update public.profiles set role = 'admin' where email = 'someone@example.com';
  ```

## 日常管理（都在網站上操作）

用管理員帳號登入後，到「設定 → 權限管理」。每個帳號會顯示 Email、註冊日期、登錄了幾場比賽。

### 設定身分
在帳號的「身分」下拉選單選擇：
- **一般成員**：預設身分
- **可修改資料**：可以修改、刪除任何比賽，管理選手，補登超過 14 天的比賽。適合給信得過的幹部
- **已停權**：只能看，不能做任何修改

### 修改帳號綁定的選手
在帳號的「選手」下拉選單換成正確的選手；選「未綁定」就是解除綁定。
有人註冊時選錯選手、或冒充別人時用這個修正。

### 有人亂登錄、洗榜時
1. 把他的身分改成「已停權」
2. 按「刪除他登錄的 N 場比賽」，一次清掉他登錄過的所有比賽
3. 所有人的積分會自動重新計算

自己的帳號沒有這個按鈕，避免誤刪。刪除前建議先匯出備份（見下方）。

### 補登很久以前的比賽
一般成員只能登錄最近 14 天內的比賽。更早的比賽請由你或「可修改資料」的人到「登錄」頁補登，日期不受限制。

### 修改或刪除比賽
到「比賽」頁，每場比賽右下角有「修改」和「刪除」。修改或刪除後，所有人的積分會依日期從頭重算。

### 管理選手
到「選手」頁可以新增、改名、刪除選手。
- 有比賽紀錄的選手不能刪除，按鈕會變成「封存」：從排名和選單中隱藏，比賽紀錄和其他人的積分都不受影響
- 封存的選手在頁面下方「已封存」裡可以還原

### 成員忘記密碼
網站目前沒有「忘記密碼」功能。處理方式：
1. 到 Supabase 後台 → Authentication → Users，刪除他的帳號（他的選手和比賽紀錄會保留）
2. 請他用同一個 Email 重新註冊，註冊時在「我是哪位選手」選回自己原本的名字
3. 如果名單裡找不到他的名字，到「權限管理」把他的新帳號綁定回原本的選手

### 刪除帳號
帳號只能在 Supabase 後台 → Authentication → Users 刪除。刪除帳號不會刪掉他的選手和比賽紀錄。

## 備份

- **匯出備份**：「設定 → 匯出備份」會下載一份 JSON 檔。**免費方案沒有可以自己還原的自動備份，請定期匯出**，例如每個月一次，或做大量刪除之前
- **上傳備份到雲端**：「設定 → 上傳備份到雲端」會和雲端資料合併。同名選手視為同一人，完全相同的比賽不會重複新增
- **清空所有資料**：「設定 → 清空所有資料」會刪掉雲端上所有選手和比賽，帳號保留但解除綁定。無法復原，要按兩次確認

## 定期維護

- **專案暫停**：Supabase 免費方案的專案，連續一週沒人使用就會被暫停，網站會讀不到資料。
  到 Supabase 後台的專案列表按 **Restore** 就會恢復（要等幾分鐘）。
  **暫停超過 90 天就不能從後台恢復**，請不要放著不管。
- **帳號安全**：GitHub 和 Supabase 帳號被盜，對方就能改網站或刪資料庫。建議兩個都開啟兩步驟驗證（2FA），網站管理員帳號用一組只在這裡用的強密碼。
- **檢查身分設定**：想確認所有帳號的身分分布，可以在 SQL Editor 執行：
  ```sql
  select role, count(*) from public.profiles group by role;
  ```
- **資料是公開的**：拿到網址的人都看得到所有選手名字和比賽紀錄；Email 只有管理員看得到。不想公開真名的人請用暱稱。

## 從零開始設定（換新的 Supabase 專案時才需要）

1. **建立專案**：到 [supabase.com](https://supabase.com) 註冊，按 New project。地區選 Northeast Asia (Tokyo) 或 Southeast Asia (Singapore)。資料庫密碼自己保存好（網站用不到）。
2. **建立資料表**：SQL Editor → New query → 把 `supabase/schema.sql` 整份貼上 → Run。
   如果跳出「destructive operation」的警告，按 Run this query（它只會重建權限規則，不會刪資料）。
3. **關閉 Email 驗證**：Authentication → Sign In / Providers → Email → 關閉「Confirm email」→ Save。
   **注意：同一個面板最上面的「Enable Email provider」要保持開啟**，關掉的話就沒辦法註冊。
4. **填寫連線設定**：在專案頁面上方按「Connect」（或 Project Settings → API Keys），把
   Project URL 和 Publishable key 填進 `www/js/config.js`：
   ```js
   window.APP_CONFIG = {
     supabaseUrl: 'https://xxxxxxxx.supabase.co',
     supabaseKey: 'sb_publishable_xxxxxxxx',
   };
   ```
   Publishable key 本來就是給網站公開使用的。**不要**填 secret key 或 service_role key。
5. **設定管理員**：打開網站，到「設定 → 註冊」建立你自己的帳號，再到 SQL Editor 執行（Email 換成你的）：
   ```sql
   update public.profiles set role = 'admin' where email = 'you@example.com';
   ```
   重新整理網站，設定頁就會出現「權限管理」。
6. **搬移資料（選用）**：用管理員登入後，到「設定 → 上傳備份到雲端」上傳之前匯出的備份檔。

## 修改程式與更新網站

### 更新順序
**如果 `supabase/schema.sql` 有改，一定要先到 SQL Editor 執行新版的 schema，再更新網站。**
新版網站會用到新的欄位和函式，順序反過來的話，大家會暫時無法儲存比賽。
schema 可以重複執行，不會刪除資料。

### 更新網站
網站由 GitHub Pages 提供，內容是 `gh-pages` 分支（也就是 `www` 資料夾）。修改程式並提交到 `main` 之後，執行：

```
git push origin main
git push origin "$(git subtree split --prefix www main)":refs/heads/gh-pages
```

約 1 分鐘後網站就會更新。

### 測試
用瀏覽器打開 `tests/test.html` 就會執行單元測試（Elo 計算、比分檢查、備份檔檢查）。

## 積分規則（技術版）

- 每位選手從 1500 分開始
- 每場變化 = 32 × 比分係數 × (實際結果 − 預期勝率)，四捨五入成整數
- 預期勝率 = 1 / (1 + 10^((對手積分 − 自己積分) / 400))
- 比分係數 = 0.75 + 1.5 × (勝方總得分 − 敗方總得分) ÷ 雙方總得分，範圍 0.75～1.5
- 贏的人至少 +1、輸的人至少 −1，雙方加減的分數相同
- 積分不存在資料庫，每次都依比賽日期從頭重算，所以補登、修改、刪除比賽後結果都正確
- 比分要符合三戰兩勝：1～3 局、每局不能平手、2 局時要 2:0、3 局時前兩局要 1:1

參數在 `www/js/elo.js` 開頭。「14 天」的限制同時寫在 `supabase/schema.sql`（`member_min_date`）和 `www/js/app.js`（`MEMBER_DAYS`），要改的話兩邊都要改。

## 檔案

```
www/                    網站本體（GitHub Pages 發布的就是這個資料夾）
  index.html
  style.css
  js/config.js          Supabase 連線設定
  js/api.js             雲端資料庫與帳號（所有讀寫都經過這裡）
  js/elo.js             Elo 公式
  js/league.js          比分檢查、積分重算、排名、對戰統計
  js/store.js           備份檔檢查、離線快取、舊資料讀取
  js/chart.js           積分走勢圖
  js/app.js             畫面、表單、權限
  vendor/supabase.js    官方 supabase-js 2.119.2（放在本機，不依賴 CDN）
supabase/schema.sql     資料表、權限規則、資料庫函式
tests/test.html         單元測試，用瀏覽器打開就會執行
tests/fake-supabase.js  自動化測試用的假資料庫（模擬 schema.sql 的權限規則）
administrator.md        管理員手冊（這份）
README.md               使用者說明（GitHub 專案首頁會直接顯示）
```
