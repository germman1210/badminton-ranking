# 羽球排名

記錄羽球單打比賽，用 Elo 積分自動排名。資料存在 Supabase 雲端資料庫，所有人看到同一份排名。

## 功能

- **排名**：依 Elo 積分排序，顯示勝敗、勝率、最近 5 場、上一場積分變化
- **比賽**：所有比賽紀錄（依日期分組）
- **＋ 登錄**：選對手、日期、1～3 局比分，輸入時即時顯示積分變化
- **選手**：選手列表；有權限的人可以新增、改名、封存
- **選手頁**：積分、勝率、戰績、積分走勢圖、對每位對手的戰績
- **設定**：登入 / 註冊、權限管理（管理員）、匯出備份、積分規則

## 權限

| 動作 | 不用登入 | 一般成員 | 可修改資料 | 管理員 |
|---|---|---|---|---|
| 看排名、比賽、選手頁 | ✓ | ✓ | ✓ | ✓ |
| 登錄比賽 | | 只能登錄自己有參加的 | 任何比賽 | 任何比賽 |
| 刪除比賽 | | 自己登錄的，限當天 | ✓ | ✓ |
| 修改比賽 | | | ✓ | ✓ |
| 新增 / 改名 / 封存 / 刪除選手 | | | ✓ | ✓ |
| 設定別人的身分、停權 | | | | ✓ |
| 上傳備份、清空資料 | | | | ✓ |

- 任何人都可以用 Email 註冊，註冊時選「我是哪位選手」（或建立新選手），註冊完就是一般成員。
- 規則寫在資料庫裡（`supabase/schema.sql` 的 RLS），就算繞過 App 直接呼叫 API 也做不到沒有權限的事。
- 管理員在「設定 → 權限管理」可以把成員設為「可修改資料」或「停權」，也可以修改帳號綁定的選手。

## 第一次設定（約 10 分鐘）

1. **建立專案**：到 [supabase.com](https://supabase.com) 註冊，按 New project。地區選 Northeast Asia (Tokyo) 或 Southeast Asia (Singapore)。資料庫密碼自己保存好（App 用不到）。
2. **建立資料表**：左側選單 SQL Editor → New query → 把 `supabase/schema.sql` 整份貼上 → Run。
3. **關閉 Email 驗證**：Authentication → Sign In / Providers → Email → 關閉「Confirm email」→ Save。
   不關的話每個人註冊都要收驗證信，而免費方案每小時只能寄幾封信。
4. **填寫連線設定**：在專案頁面上方按「Connect」（或 Project Settings → API Keys），把
   Project URL 和 Publishable key 填進 `www/js/config.js`：
   ```js
   window.APP_CONFIG = {
     supabaseUrl: 'https://xxxxxxxx.supabase.co',
     supabaseKey: 'sb_publishable_xxxxxxxx',
   };
   ```
   Publishable key 本來就是給 App 公開使用的。**不要**填 secret key 或 service_role key。
5. **設定管理員**：打開 App，到「設定 → 註冊」建立你自己的帳號，再回到 SQL Editor 執行（Email 換成你的）：
   ```sql
   update public.profiles set role = 'admin' where email = 'you@example.com';
   ```
   重新整理 App，設定頁就會出現「權限管理」。
6. **搬移舊資料（選用）**：如果之前用過只存在瀏覽器的版本，用同一個瀏覽器以管理員登入，
   設定頁會出現「這個瀏覽器裡的舊資料」，按「上傳到雲端」即可。

## 使用

網址：**https://germman1210.github.io/badminton-ranking/**（手機、電腦都能開，可以直接分享給其他人）

也可以在自己電腦上用瀏覽器打開 `www/index.html`，資料一樣是雲端那一份。

不用登入就能看排名；登錄比賽要先註冊或登入。

- App 切回畫面時會自動抓最新資料，也可以按右上角的重新整理。
- 沒有網路時會顯示上次載入的資料，但不能修改。

## 積分規則

- 每位選手從 1500 分開始
- 每場變化 = 32 × 比分係數 × (實際結果 − 預期勝率)，四捨五入成整數
- 預期勝率 = 1 / (1 + 10^((對手積分 − 自己積分) / 400))
- 比分係數 = 0.75 + 1.5 × (勝方總得分 − 敗方總得分) ÷ 雙方總得分，範圍 0.75～1.5
- 贏的人至少 +1、輸的人至少 −1，雙方加減的分數相同
- 積分不存在資料庫，每次都依比賽日期從頭重算，所以補登、修改、刪除比賽後結果都正確

參數在 `www/js/elo.js` 開頭。

## 檔案

```
www/                    App 本體（之後轉 APK 時，Capacitor 直接打包這個資料夾）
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
```

## 更新網站

網站由 GitHub Pages 提供，內容是 `gh-pages` 分支（也就是 `www` 資料夾）。修改程式並提交到 `main` 之後，執行：

```
git push origin main
git push origin "$(git subtree split --prefix www main)":refs/heads/gh-pages
```

約 1 分鐘後網站就會更新。

## 注意

- Supabase 免費方案：500 MB 空間；**專案連續一週沒人使用會被暫停**，到後台按 Restore 就會恢復，資料不會不見。
- 「當天可刪除」以台灣時間判斷。
- 帳號只能由管理員在 Supabase 後台（Authentication → Users）刪除。
