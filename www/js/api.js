/* 資料存取：Supabase 雲端資料庫與帳號登入。所有函式都是非同步的，失敗時丟出中文錯誤訊息。 */
(function (root) {
  'use strict';

  const PAGE_SIZE = 1000;
  const PLAYER_COLS = 'id, name, archived, created_at';
  const MATCH_COLS = 'id, played_on, player_a, player_b, games, note, created_by, created_at, updated_at';

  let client = null;

  function config() {
    return root.APP_CONFIG || {};
  }

  function isConfigured() {
    const c = config();
    return Boolean(c.supabaseUrl && c.supabaseKey && root.supabase && root.supabase.createClient);
  }

  function db() {
    if (!client) {
      if (!isConfigured()) throw new Error('還沒有設定資料庫連線（js/config.js）');
      client = root.supabase.createClient(config().supabaseUrl, config().supabaseKey);
    }
    return client;
  }

  // ---------- 錯誤訊息 ----------

  const AUTH_MESSAGES = {
    invalid_credentials: 'Email 或密碼錯誤',
    user_already_exists: '這個 Email 已經註冊過了',
    email_exists: '這個 Email 已經註冊過了',
    weak_password: '密碼太簡單，至少要 6 個字',
    email_not_confirmed: '這個帳號還沒完成 Email 驗證',
    email_address_invalid: 'Email 格式不正確',
    validation_failed: 'Email 或密碼格式不正確',
    over_email_send_rate_limit: '寄信次數太多，請稍後再試',
    over_request_rate_limit: '操作太頻繁，請稍後再試',
    signup_disabled: '目前不開放註冊',
    user_banned: '這個帳號已被停用',
    session_expired: '登入已過期，請重新登入',
    refresh_token_not_found: '登入已過期，請重新登入',
  };

  const CONTEXT_MESSAGES = {
    player: {
      '23505': '已經有同名的選手',
      '23503': '這位選手有比賽紀錄，不能刪除（可以改用封存）',
      '23514': '名字要 1～20 個字',
    },
    profile: {
      '23505': '這位選手已經被其他帳號綁定',
    },
    match: {
      '23503': '選手不存在',
      '23514': '比賽資料不正確（兩邊不能是同一位選手，比分須符合 1～3 局規則）',
    },
  };

  function isNetworkError(error) {
    const text = `${error.name || ''} ${error.message || ''} ${error.details || ''}`;
    return /Failed to fetch|NetworkError|Load failed|network|AuthRetryableFetchError/i.test(text);
  }

  function friendly(error, context) {
    if (!error) return new Error('發生未知錯誤');
    const message = String(error.message || '');
    const code = error.code ? String(error.code) : '';

    if (AUTH_MESSAGES[code]) return new Error(AUTH_MESSAGES[code]);
    const byContext = CONTEXT_MESSAGES[context] && CONTEXT_MESSAGES[context][code];
    if (byContext) return new Error(byContext);
    if (code === 'P0001' && message) return new Error(message); // 資料庫函式的中文訊息
    if (code === '42501' || /row-level security/i.test(message)) return new Error('你沒有權限做這件事');
    if (code === 'PGRST301' || code === 'PGRST303' || /JWT expired/i.test(message)) {
      return new Error('登入已過期，請重新登入');
    }
    if (isNetworkError(error)) return new Error('連不上伺服器，請檢查網路');
    if (/Invalid login credentials/i.test(message)) return new Error(AUTH_MESSAGES.invalid_credentials);
    if (/already registered/i.test(message)) return new Error(AUTH_MESSAGES.user_already_exists);
    if (/Password should be at least/i.test(message)) return new Error('密碼至少要 6 個字');
    return new Error(message || '發生錯誤，請稍後再試');
  }

  /** 執行 Supabase 呼叫並取出 data；有錯誤就丟出中文訊息 */
  async function run(request, context) {
    let res;
    try {
      res = await request;
    } catch (e) {
      throw friendly(e, context);
    }
    if (res.error) throw friendly(res.error, context);
    return res.data;
  }

  // ---------- 資料轉換（資料庫欄位 ↔ App 使用的格式） ----------

  function toPlayer(r) {
    return { id: r.id, name: r.name, archived: r.archived, createdAt: r.created_at };
  }

  function toMatch(r) {
    return {
      id: r.id,
      type: 'singles',
      date: r.played_on,
      playerA: r.player_a,
      playerB: r.player_b,
      games: (r.games || []).map((g) => ({ a: g.a, b: g.b })),
      note: r.note || '',
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  function matchRow(m, withClientId) {
    const row = {
      played_on: m.date,
      player_a: m.playerA,
      player_b: m.playerB,
      games: m.games.map((g) => ({ a: g.a, b: g.b })),
      note: m.note || '',
    };
    if (withClientId && m.clientId) row.client_id = m.clientId;
    return row;
  }

  function toProfile(r) {
    return { id: r.id, email: r.email, playerId: r.player_id, role: r.role, createdAt: r.created_at };
  }

  // ---------- 讀取 ----------

  /** 以 id 遞增做游標分頁，避免併發增刪造成位移漏讀（Supabase 每次最多回傳 1000 筆） */
  async function fetchAll(table, columns) {
    const rows = [];
    let lastId = 0;
    for (;;) {
      const query = db().from(table).select(columns)
        .gt('id', lastId)
        .order('id', { ascending: true })
        .limit(PAGE_SIZE);
      let res;
      try {
        res = await query;
      } catch (e) {
        throw friendly(e);
      }
      if (res.error) throw friendly(res.error);
      if (!res.data.length) return rows;
      rows.push(...res.data);
      if (res.data.length < PAGE_SIZE) return rows;
      lastId = res.data[res.data.length - 1].id;
    }
  }

  async function loadAll() {
    const [players, matches] = await Promise.all([
      fetchAll('players', PLAYER_COLS),
      fetchAll('matches', MATCH_COLS),
    ]);
    return { players: players.map(toPlayer), matches: matches.map(toMatch) };
  }

  // ---------- 帳號 ----------

  async function currentUser() {
    const data = await run(db().auth.getSession());
    return data.session ? data.session.user : null;
  }

  /** 登入狀態改變時呼叫 callback(event, user)。延後執行，避免在 Supabase 內部的鎖裡再呼叫 Supabase。 */
  function onAuthChange(callback) {
    db().auth.onAuthStateChange((event, session) => {
      setTimeout(() => callback(event, session ? session.user : null), 0);
    });
  }

  async function signUp(email, password) {
    const data = await run(db().auth.signUp({ email, password }));
    if (!data.session) {
      throw new Error('需要先到信箱點驗證連結才能登入。如果不想驗證，請管理員到 Supabase 關閉「Confirm email」。');
    }
    return data.user;
  }

  async function signIn(email, password) {
    const data = await run(db().auth.signInWithPassword({ email, password }));
    return data.user;
  }

  async function signOut() {
    await run(db().auth.signOut());
  }

  async function myProfile(userId) {
    const row = await run(db().from('profiles').select('id, email, player_id, role, created_at').eq('id', userId).maybeSingle());
    return row ? toProfile(row) : null;
  }

  async function claimablePlayers() {
    return run(db().rpc('claimable_players'));
  }

  async function claimPlayer(playerId) {
    await run(db().rpc('claim_player', { p_player_id: playerId }), 'profile');
  }

  async function createMyPlayer(name) {
    return run(db().rpc('create_my_player', { p_name: name }), 'player');
  }

  // ---------- 選手 ----------

  async function addPlayer(name) {
    const row = await run(db().from('players').insert({ name }).select(PLAYER_COLS).single(), 'player');
    return toPlayer(row);
  }

  /** fields: { name } 或 { archived } */
  async function updatePlayer(id, fields) {
    const rows = await run(db().from('players').update(fields).eq('id', id).select('id'), 'player');
    if (!rows.length) throw new Error('你沒有權限修改選手，或這位選手已不存在');
  }

  async function deletePlayer(id) {
    const rows = await run(db().from('players').delete().eq('id', id).select('id'), 'player');
    if (rows.length) return;
    // 若選手已不存在視為冪等成功；仍存在表示權限不足
    const existing = await run(db().from('players').select('id').eq('id', id).maybeSingle(), 'player');
    if (existing) throw new Error('你沒有權限刪除選手');
  }

  // ---------- 比賽 ----------

  async function addMatch(match) {
    const row = matchRow(match, true);
    let res;
    try {
      res = await db().from('matches').insert(row).select(MATCH_COLS).single();
    } catch (e) {
      throw friendly(e, 'match');
    }
    if (res.error) {
      // 冪等重試：同一個 client_id 已寫入時，回傳原本那筆比賽而不重複建立
      if (String(res.error.code || '') === '23505' && row.client_id) {
        const existing = await run(
          db().from('matches').select(MATCH_COLS).eq('client_id', row.client_id).maybeSingle(),
          'match',
        );
        if (existing) return toMatch(existing);
        throw new Error('這場比賽已被刪除，請重新整理後確認');
      }
      throw friendly(res.error, 'match');
    }
    return toMatch(res.data);
  }

  async function updateMatch(id, match) {
    const rows = await run(db().from('matches').update(matchRow(match, false)).eq('id', id).select('id'), 'match');
    if (!rows.length) throw new Error('你沒有權限修改這場比賽，或比賽已不存在');
  }

  async function deleteMatch(id) {
    const rows = await run(db().from('matches').delete().eq('id', id).select('id'), 'match');
    if (rows.length) return;
    // 若比賽已不存在視為冪等成功；仍存在表示權限不足
    const existing = await run(db().from('matches').select('id').eq('id', id).maybeSingle(), 'match');
    if (existing) throw new Error('你沒有權限刪除這場比賽（一般成員只能刪除自己當天登錄的比賽）');
  }

  // ---------- 管理員 ----------

  async function listProfiles() {
    const rows = await run(db().from('profiles').select('id, email, player_id, role, created_at').order('created_at'));
    return rows.map(toProfile);
  }

  async function setRole(userId, role) {
    await run(db().rpc('admin_set_role', { p_user: userId, p_role: role }));
  }

  async function setProfilePlayer(userId, playerId) {
    await run(db().rpc('admin_set_player', { p_user: userId, p_player_id: playerId }), 'profile');
  }

  /** 管理員：刪除某個帳號登錄的所有比賽，回傳刪除的場數 */
  async function deleteMatchesBy(userId) {
    const count = await run(db().rpc('admin_delete_matches_by', { p_user: userId }), 'match');
    return Number(count) || 0;
  }

  /** 上傳備份（合併），回傳 { players, matches, skipped } 新增數量 */
  async function importBackup(data) {
    return run(db().rpc('import_backup', { payload: data }), 'match');
  }

  async function clearAll() {
    await run(db().rpc('clear_all_data'));
  }

  root.Api = {
    isConfigured,
    loadAll,
    currentUser,
    onAuthChange,
    signUp,
    signIn,
    signOut,
    myProfile,
    claimablePlayers,
    claimPlayer,
    createMyPlayer,
    addPlayer,
    updatePlayer,
    deletePlayer,
    addMatch,
    updateMatch,
    deleteMatch,
    listProfiles,
    setRole,
    setProfilePlayer,
    deleteMatchesBy,
    importBackup,
    clearAll,
  };
})(globalThis);
