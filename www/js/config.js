/*
 * Supabase 專案設定
 * 在 Supabase 後台 → Project Settings → API Keys 可以找到：
 *   supabaseUrl：Project URL，例如 https://abcdefgh.supabase.co
 *   supabaseKey：Publishable key（sb_publishable_ 開頭）或舊版的 anon key
 * 這把金鑰本來就是設計給 App 公開使用的，資料安全由資料庫的權限規則（RLS）把關。
 * 千萬不要填 secret key 或 service_role key。
 */
window.APP_CONFIG = {
  supabaseUrl: 'https://uhvtzbhxlebofmtfitjd.supabase.co',
  supabaseKey: 'sb_publishable_sSBHFfU7S1nVG1QMOuxxiw_OLT1U7Hk',
};
