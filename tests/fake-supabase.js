/*
 * 測試用的假 Supabase：在瀏覽器的 localStorage 裡模擬資料庫、帳號與權限規則（對應 supabase/schema.sql）。
 * 只給自動化測試使用：在頁面載入前注入，會取代 window.supabase 與 window.APP_CONFIG。
 * 測試可以透過 window.__fake 調整狀態（改身分、模擬離線、把比賽改成昨天登錄）。
 */
(function (root) {
  'use strict';

  const STORE_KEY = '__fake_supabase__';
  const zoneDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  });

  function loadDb() {
    try {
      return JSON.parse(root.localStorage.getItem(STORE_KEY));
    } catch (e) {
      return null;
    }
  }

  let db = loadDb() || { users: [], profiles: [], players: [], matches: [], seq: 1, session: null };
  const save = () => root.localStorage.setItem(STORE_KEY, JSON.stringify(db));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const nowIso = () => new Date().toISOString();
  const delay = () => new Promise((r) => setTimeout(r, 5));
  const ok = (data, extra) => Object.assign({ data, error: null }, extra || {});
  const fail = (code, message) => ({ data: null, error: { code, message, details: null, hint: null } });
  const raise = (message) => fail('P0001', message);
  const rls = (table) => fail('42501', `new row violates row-level security policy for table "${table}"`);
  const offlineError = () => fail('', 'TypeError: Failed to fetch');

  const fake = { offline: false };

  const uid = () => (db.session ? db.session.user.id : null);
  const me = () => (db.session ? db.profiles.find((p) => p.id === uid()) || null : null);
  const role = () => (me() ? me().role : 'anon');
  const isEditor = () => role() === 'editor' || role() === 'admin';
  const isAdmin = () => role() === 'admin';
  const myPlayerId = () => (me() ? me().player_id : null);
  const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

  function validGames(g) {
    if (!Array.isArray(g) || g.length < 1 || g.length > 3) return false;
    if (!g.every((x) => x &&
      Number.isInteger(x.a) && Number.isInteger(x.b) &&
      x.a >= 0 && x.b >= 0 && x.a <= 99 && x.b <= 99 && x.a !== x.b)) return false;
    if (g.length === 2) return (g[0].a > g[0].b) === (g[1].a > g[1].b);
    if (g.length === 3) return (g[0].a > g[0].b) !== (g[1].a > g[1].b);
    return true;
  }

  function matchSignature(date, a, b, games) {
    const swapped = a > b;
    const p1 = swapped ? b : a;
    const p2 = swapped ? a : b;
    const scoreStr = (games || []).map((g) => (swapped ? `${g.b}:${g.a}` : `${g.a}:${g.b}`)).join(',');
    return `${date}|${p1}|${p2}|${scoreStr}`;
  }

  function maxAllowedDate() {
    return zoneDate.format(new Date(Date.now() + 86400000));
  }

  /** 對應資料庫的 member_min_date()：台灣時間今天往前 14 天 */
  function memberMinDate() {
    const [y, m, d] = zoneDate.format(new Date()).split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d - 14));
    return t.toISOString().slice(0, 10);
  }

  function checkMatchRow(row) {
    if (row.played_on && row.played_on > maxAllowedDate()) return raise('比賽日期不能是未來');
    if (row.player_a === row.player_b) return fail('23514', 'violates check constraint "matches_different_players"');
    if (!validGames(row.games)) return fail('23514', 'violates check constraint "matches_games_check"');
    if (!db.players.some((p) => p.id === row.player_a) || !db.players.some((p) => p.id === row.player_b)) {
      return fail('23503', 'violates foreign key constraint');
    }
    return null;
  }

  // ---------- 帳號 ----------

  const listeners = [];
  function emit(event) {
    const session = db.session ? clone(db.session) : null;
    listeners.forEach((cb) => setTimeout(() => cb(event, session), 0));
  }

  const noUser = (error) => ({ data: { user: null, session: null }, error });

  const auth = {
    async getSession() {
      return ok({ session: db.session ? clone(db.session) : null });
    },
    onAuthStateChange(cb) {
      listeners.push(cb);
      setTimeout(() => cb('INITIAL_SESSION', db.session ? clone(db.session) : null), 0);
      return { data: { subscription: { unsubscribe() {} } } };
    },
    async signUp({ email, password }) {
      await delay();
      if (fake.offline) return noUser({ name: 'AuthRetryableFetchError', message: 'Failed to fetch' });
      const mail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+$/.test(mail)) return noUser({ code: 'email_address_invalid', message: 'Email address is invalid' });
      if (String(password).length < 6) return noUser({ code: 'weak_password', message: 'Password should be at least 6 characters.' });
      if (db.users.some((u) => u.email === mail)) return noUser({ code: 'user_already_exists', message: 'User already registered' });
      const user = { id: `user-${db.seq++}`, email: mail };
      db.users.push({ ...user, password });
      db.profiles.push({ id: user.id, email: mail, player_id: null, role: 'pending', created_at: nowIso() });
      db.session = { user };
      save();
      emit('SIGNED_IN');
      return ok({ user: clone(user), session: clone(db.session) });
    },
    async signInWithPassword({ email, password }) {
      await delay();
      if (fake.offline) return noUser({ name: 'AuthRetryableFetchError', message: 'Failed to fetch' });
      const mail = String(email).trim().toLowerCase();
      const u = db.users.find((x) => x.email === mail && x.password === password);
      if (!u) return noUser({ code: 'invalid_credentials', message: 'Invalid login credentials' });
      db.session = { user: { id: u.id, email: u.email } };
      save();
      emit('SIGNED_IN');
      return ok({ user: clone(db.session.user), session: clone(db.session) });
    },
    async signOut() {
      await delay();
      db.session = null;
      save();
      emit('SIGNED_OUT');
      return { error: null };
    },
  };

  // ---------- 資料表查詢 ----------

  function visibleRows(table) {
    if (table === 'players' || table === 'matches') return db[table];
    if (table === 'profiles') return db.profiles.filter((p) => isAdmin() || p.id === uid());
    return [];
  }

  class Query {
    constructor(table) {
      this.table = table;
      this.op = 'select';
      this.filters = [];
      this.returning = false;
      this.withCount = false;
      this.orderBy = null;
      this.rangeArgs = null;
      this.limitCount = null;
      this.mode = 'many';
      this.payload = null;
    }

    select(columns, options) {
      if (this.op !== 'select') this.returning = true;
      if (options && options.count) this.withCount = true;
      return this;
    }

    insert(row) { this.op = 'insert'; this.payload = row; return this; }
    update(fields) { this.op = 'update'; this.payload = fields; return this; }
    delete() { this.op = 'delete'; return this; }
    eq(column, value) { this.filters.push(['eq', column, value]); return this; }
    gt(column, value) { this.filters.push(['gt', column, value]); return this; }
    order(column, options) { this.orderBy = [column, !options || options.ascending !== false]; return this; }
    range(from, to) { this.rangeArgs = [from, to]; return this; }
    limit(n) { this.limitCount = n; return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybe'; return this; }

    then(resolve, reject) {
      return delay().then(() => (fake.offline ? offlineError() : this.exec())).then(resolve, reject);
    }

    matches(row) {
      return this.filters.every(([op, c, v]) => (op === 'gt' ? row[c] > v : row[c] === v));
    }

    finish(rows, total) {
      if (this.mode === 'single') {
        return rows.length === 1 ? ok(rows[0]) : fail('PGRST116', 'JSON object requested, multiple (or no) rows returned');
      }
      if (this.mode === 'maybe') return ok(rows[0] || null);
      return ok(rows, this.withCount ? { count: total } : undefined);
    }

    done(rows) {
      save();
      return this.returning ? this.finish(clone(rows), rows.length) : ok(null);
    }

    exec() {
      if (this.op === 'select') {
        if (this.table === 'profiles' && !uid()) return fail('42501', 'permission denied for table profiles');
        let rows = visibleRows(this.table).filter((r) => this.matches(r));
        if (this.orderBy) {
          const [col, asc] = this.orderBy;
          rows = rows.slice().sort((x, y) => (x[col] < y[col] ? -1 : x[col] > y[col] ? 1 : 0) * (asc ? 1 : -1));
        }
        const total = rows.length;
        if (this.rangeArgs) rows = rows.slice(this.rangeArgs[0], this.rangeArgs[1] + 1);
        if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
        return this.finish(clone(rows), total);
      }
      if (this.op === 'insert') return this.doInsert();
      if (this.op === 'update') return this.doUpdate();
      return this.doDelete();
    }

    doInsert() {
      const row = clone(this.payload);
      if (this.table === 'players') {
        if (!isEditor()) return rls('players');
        const name = String(row.name || '').trim();
        if (name.length < 1 || name.length > 20) return fail('23514', 'violates check constraint "players_name_check"');
        if (db.players.some((p) => sameName(p.name, name))) return fail('23505', 'duplicate key value violates unique constraint "players_name_unique"');
        const rec = { id: db.seq++, name, archived: Boolean(row.archived), created_at: nowIso(), created_by: uid() };
        db.players.push(rec);
        return this.done([rec]);
      }
      if (this.table === 'matches') {
        // 對應 stamp_match 觸發器（在 RLS 之前執行，給出清楚的錯誤訊息）
        if (row.played_on && row.played_on > maxAllowedDate()) return raise('比賽日期不能是未來');
        if (role() === 'pending') return raise('你的帳號還在等待管理員核准，核准後才能登錄比賽');
        if (role() === 'member' && row.played_on < memberMinDate()) {
          return raise(`一般成員只能登錄最近 14 天內的比賽（${memberMinDate()} 以後）`);
        }
        const hasArchived = [row.player_a, row.player_b].some((pid) => {
          const pl = db.players.find((p) => p.id === pid);
          return pl && pl.archived;
        });
        const allowed = isEditor() ||
          (role() === 'member' && myPlayerId() !== null &&
            [row.player_a, row.player_b].includes(myPlayerId()) && !hasArchived &&
            row.played_on >= memberMinDate());
        if (!allowed) return rls('matches');
        const problem = checkMatchRow(row);
        if (problem) return problem;
        const clientId = row.client_id || null;
        if (clientId && db.matches.some((m) => m.client_id === clientId)) {
          return fail('23505', 'duplicate key value violates unique constraint "matches_client_id_unique"');
        }
        const rec = {
          id: db.seq++, client_id: clientId, played_on: row.played_on, player_a: row.player_a, player_b: row.player_b,
          games: row.games, note: row.note || '', created_by: uid(), created_at: nowIso(),
          updated_by: null, updated_at: null,
        };
        db.matches.push(rec);
        return this.done([rec]);
      }
      return fail('42501', `permission denied for table ${this.table}`);
    }

    doUpdate() {
      if (this.table !== 'players' && this.table !== 'matches') return fail('42501', `permission denied for table ${this.table}`);
      const targets = isEditor() ? db[this.table].filter((r) => this.matches(r)) : [];
      const fields = this.payload;
      for (const r of targets) {
        if (this.table === 'players' && 'name' in fields) {
          const name = String(fields.name).trim();
          if (name.length < 1 || name.length > 20) return fail('23514', 'violates check constraint "players_name_check"');
          if (db.players.some((p) => p.id !== r.id && sameName(p.name, name))) {
            return fail('23505', 'duplicate key value violates unique constraint "players_name_unique"');
          }
        }
        if (this.table === 'matches') {
          const problem = checkMatchRow({ ...r, ...fields });
          if (problem) return problem;
        }
      }
      for (const r of targets) {
        if (this.table === 'players') {
          if ('name' in fields) r.name = String(fields.name).trim();
          if ('archived' in fields) r.archived = Boolean(fields.archived);
        } else {
          const prevClientId = r.client_id || null;
          Object.assign(r, clone(fields), { client_id: prevClientId, updated_by: uid(), updated_at: nowIso() });
        }
      }
      return this.done(targets.map((r) => ({ id: r.id })));
    }

    doDelete() {
      let targets = db[this.table] ? db[this.table].filter((r) => this.matches(r)) : [];
      if (this.table === 'players') {
        if (!isEditor()) targets = [];
        const used = targets.some((p) => db.matches.some((m) => m.player_a === p.id || m.player_b === p.id));
        if (used) return fail('23503', 'update or delete on table "players" violates foreign key constraint');
        for (const p of targets) db.profiles.forEach((pr) => { if (pr.player_id === p.id) pr.player_id = null; });
      } else if (this.table === 'matches') {
        const today = zoneDate.format(new Date());
        targets = targets.filter((m) => isEditor() || (role() === 'member' && m.created_by === uid() &&
          zoneDate.format(new Date(m.created_at)) === today));
      } else {
        return fail('42501', `permission denied for table ${this.table}`);
      }
      const ids = new Set(targets.map((r) => r.id));
      db[this.table] = db[this.table].filter((r) => !ids.has(r.id));
      return this.done(targets.map((r) => ({ id: r.id })));
    }
  }

  // ---------- 資料庫函式 ----------

  const RPC = {
    claimable_players() {
      const linked = new Set(db.profiles.map((p) => p.player_id).filter((x) => x !== null));
      return ok(db.players.filter((p) => !p.archived && !linked.has(p.id))
        .map((p) => ({ id: p.id, name: p.name }))
        .sort((a, b) => a.name.localeCompare(b.name)));
    },
    claim_player({ p_player_id: playerId }) {
      if (role() === 'anon') return raise('請先登入');
      if (role() === 'disabled') return raise('這個帳號已被停權');
      if (myPlayerId() === playerId) return ok(null);
      if (myPlayerId() !== null) return raise('你的帳號已經綁定選手了');
      if (!db.players.some((p) => p.id === playerId && !p.archived)) return raise('找不到這位選手');
      if (db.profiles.some((p) => p.player_id === playerId)) return raise('這位選手已經被其他帳號綁定');
      me().player_id = playerId;
      save();
      return ok(null);
    },
    create_my_player({ p_name: rawName }) {
      if (role() === 'anon') return raise('請先登入');
      if (role() === 'disabled') return raise('這個帳號已被停權');
      const name = String(rawName || '').trim();
      if (name.length < 1 || name.length > 20) return raise('名字要 1～20 個字');
      if (myPlayerId() !== null) {
        const bound = db.players.find((p) => p.id === myPlayerId());
        if (bound && sameName(bound.name, name)) return ok(bound.id);
        return raise('你的帳號已經綁定選手了');
      }
      if (db.players.some((p) => sameName(p.name, name))) return raise(`已經有叫「${name}」的選手，請改選這位選手或換個名字`);
      const rec = { id: db.seq++, name, archived: false, created_at: nowIso(), created_by: uid() };
      db.players.push(rec);
      me().player_id = rec.id;
      save();
      return ok(rec.id);
    },
    admin_set_role({ p_user: userId, p_role: newRole }) {
      if (!isAdmin()) return raise('只有管理員可以設定權限');
      if (!['pending', 'member', 'editor', 'disabled'].includes(newRole)) return raise(`不支援的身分：${newRole}`);
      if (userId === uid()) return raise('不能修改自己的身分');
      const p = db.profiles.find((x) => x.id === userId);
      if (!p) return raise('找不到這個帳號');
      if (p.role === 'admin') return raise('不能在 App 裡修改其他管理員的身分');
      p.role = newRole;
      save();
      return ok(null);
    },
    admin_set_player({ p_user: userId, p_player_id: playerId }) {
      if (!isAdmin()) return raise('只有管理員可以修改綁定');
      if (playerId !== null) {
        if (!db.players.some((p) => p.id === playerId)) return raise('找不到這位選手');
        if (db.profiles.some((p) => p.player_id === playerId && p.id !== userId)) return raise('這位選手已經被其他帳號綁定');
      }
      const p = db.profiles.find((x) => x.id === userId);
      if (!p) return raise('找不到這個帳號');
      p.player_id = playerId;
      save();
      return ok(null);
    },
    admin_delete_matches_by({ p_user: userId }) {
      if (!isAdmin()) return raise('只有管理員可以批次刪除比賽');
      if (!userId) return raise('請指定帳號');
      if (userId === uid()) return raise('不能用這個功能刪除自己登錄的比賽');
      const before = db.matches.length;
      db.matches = db.matches.filter((m) => m.created_by !== userId);
      save();
      return ok(before - db.matches.length);
    },
    import_backup({ payload }) {
      if (!isAdmin()) return raise('只有管理員可以上傳備份');
      const idMap = new Map();
      let players = 0;
      let matches = 0;
      let skipped = 0;
      for (const p of payload.players) {
        let rec = db.players.find((x) => sameName(x.name, p.name));
        if (!rec) {
          rec = { id: db.seq++, name: p.name.trim(), archived: Boolean(p.archived), created_at: nowIso(), created_by: uid() };
          db.players.push(rec);
          players++;
        }
        idMap.set(p.id, rec.id);
      }
      const existingCounts = new Map();
      for (const x of db.matches) {
        const sig = matchSignature(x.played_on, x.player_a, x.player_b, x.games);
        existingCounts.set(sig, (existingCounts.get(sig) || 0) + 1);
      }
      const ordered = payload.matches.slice().sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.id - y.id));
      for (const m of ordered) {
        const a = idMap.get(m.playerA);
        const b = idMap.get(m.playerB);
        if (!a || !b) return raise(`比賽 ${m.id} 的選手不在備份裡`);
        const sig = matchSignature(m.date, a, b, m.games);
        const rem = existingCounts.get(sig) || 0;
        if (rem > 0) {
          existingCounts.set(sig, rem - 1);
          skipped++;
          continue;
        }
        const row = { played_on: m.date, player_a: a, player_b: b, games: clone(m.games), note: m.note || '' };
        const problem = checkMatchRow(row);
        if (problem) return problem;
        db.matches.push({
          id: db.seq++, client_id: null, ...row,
          created_by: uid(), created_at: nowIso(), updated_by: null, updated_at: null,
        });
        matches++;
      }
      save();
      return ok({ players, matches, skipped });
    },
    clear_all_data() {
      if (!isAdmin()) return raise('只有管理員可以清空資料');
      db.matches = [];
      db.profiles.forEach((p) => { p.player_id = null; });
      db.players = [];
      save();
      return ok(null);
    },
  };

  async function rpc(name, args) {
    await delay();
    if (fake.offline) return offlineError();
    if (!RPC[name]) return fail('PGRST202', `Could not find the function public.${name}`);
    return RPC[name](args || {});
  }

  const client = { auth, from: (table) => new Query(table), rpc };
  const library = { createClient: () => client };

  // 取代真正的 supabase-js 與設定檔（之後載入的 vendor/supabase.js、js/config.js 的指定會被忽略）
  Object.defineProperty(root, 'supabase', { configurable: false, get: () => library, set: () => {} });
  Object.defineProperty(root, 'APP_CONFIG', {
    configurable: false,
    get: () => ({ supabaseUrl: 'https://fake.supabase.local', supabaseKey: 'fake-key' }),
    set: () => {},
  });

  // ---------- 給測試用的控制 ----------

  root.__fake = {
    get offline() { return fake.offline; },
    set offline(v) { fake.offline = Boolean(v); },
    data: () => clone(db),
    setRole(email, newRole) {
      const p = db.profiles.find((x) => x.email === email);
      if (!p) throw new Error(`no profile ${email}`);
      p.role = newRole;
      save();
    },
    /** 直接放一場比賽進資料庫（略過權限），用來模擬別人很久以前登錄的資料 */
    seedMatch(row) {
      const rec = {
        id: db.seq++, client_id: null, note: '', updated_by: null, updated_at: null, created_at: nowIso(), ...row,
      };
      db.matches.push(rec);
      save();
      return rec.id;
    },
    /** 把某場比賽的登錄時間改成 days 天前 */
    ageMatch(id, days) {
      const m = db.matches.find((x) => x.id === id);
      m.created_at = new Date(Date.now() - days * 86400000).toISOString();
      save();
    },
  };
})(globalThis);
