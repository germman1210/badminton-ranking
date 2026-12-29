/* 羽球排名 App：畫面、表單、換頁與權限 */
(function () {
  'use strict';

  const view = document.getElementById('view');
  const titleEl = document.getElementById('page-title');
  const backBtn = document.getElementById('back-btn');
  const refreshBtn = document.getElementById('refresh-btn');
  const bannerEl = document.getElementById('banner');
  const toastEl = document.getElementById('toast');

  const TIME_ZONE = 'Asia/Taipei'; // 「當天可刪除」以台灣時間判斷，和資料庫規則一致
  const AUTO_REFRESH_MS = 30 * 1000; // 切回 App 時，超過這個時間就自動重新載入
  const MEMBER_DAYS = 14; // 一般成員只能登錄最近幾天內的比賽，和資料庫的 member_min_date() 一致
  const ROLE_LABELS = { pending: '待核准', member: '一般成員', editor: '可修改資料', admin: '管理員', disabled: '已停權' };
  const ROLE_HINTS = {
    pending: '帳號正在等待管理員核准，核准後就能登錄自己的比賽。',
    member: `可以登錄自己有參加、最近 ${MEMBER_DAYS} 天內的比賽，當天可以刪除自己登錄的比賽。`,
    editor: '可以登錄、修改、刪除任何比賽，也可以管理選手。',
    admin: '擁有全部權限，並可以核准新帳號、設定其他人的身分。',
    disabled: '帳號已停權，只能查看資料。',
  };

  const state = {
    data: { players: [], matches: [] },
    result: null,
    playersById: new Map(),
    loaded: false, // 是否有資料可以顯示（雲端或離線快取）
    loadError: null,
    online: true, // 最近一次和雲端同步是否成功
    syncedAt: null,
    loadSeq: 0, // 遞增序號，避免較早發出的載入請求覆蓋較新的資料
    loadingPromise: null,
    busy: false,
    user: null,
    profile: null,
    formDirty: false, // 使用者正在填表單時，背景更新不重畫畫面
    lastDate: null, // 登錄比賽時沿用上次選的日期
    highlightMatchId: null,
    claimable: null, // 註冊 / 綁定時可選的選手
    adminProfiles: null, // 權限管理頁的帳號列表
    legacy: Store.loadLegacy(), // 改用雲端前存在這個瀏覽器的資料
  };

  // ---------- 小工具 ----------

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const pad2 = (n) => String(n).padStart(2, '0');
  const WEEKDAYS = '日一二三四五六';
  const MINUS = '−';
  const zoneDateFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  });

  const localDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const todayStr = () => localDateStr(new Date());
  /** 一般成員能登錄的最早日期（今天往前 MEMBER_DAYS 天） */
  function memberMinDate() {
    const d = new Date();
    d.setDate(d.getDate() - MEMBER_DAYS);
    return localDateStr(d);
  }
  const zoneDate = (d) => zoneDateFormat.format(d);

  function newUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function fmtDate(s, withWeekday) {
    const [y, m, d] = s.split('-').map(Number);
    const base = y === new Date().getFullYear() ? `${m}/${d}` : `${y}/${m}/${d}`;
    return withWeekday ? `${base}（${WEEKDAYS[new Date(y, m - 1, d).getDay()]}）` : base;
  }

  const fmtTime = (d) => `${fmtDate(localDateStr(d))} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const pct = (wins, played) => (played ? `${Math.round((wins / played) * 100)}%` : '—');
  const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `${MINUS}${-n}` : '±0');
  const deltaHtml = (n) => `<span class="delta ${n > 0 ? 'up' : n < 0 ? 'down' : 'flat'}">${signed(n)}</span>`;
  const sideDelta = (info, side) => Math.round(info.after[side]) - Math.round(info.before[side]);
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-Hant');

  function player(id) {
    return state.playersById.get(id);
  }

  function playerName(id) {
    const p = player(id);
    return p ? p.name : '（未知選手）';
  }

  function playerLink(id, extraClass) {
    const p = player(id);
    if (!p) return '<span>（未知選手）</span>';
    const cls = ['plink', extraClass, p.archived ? 'archived' : ''].filter(Boolean).join(' ');
    return `<a class="${cls}" href="#/player/${p.id}">${esc(p.name)}</a>`;
  }

  function activePlayers() {
    return state.data.players.filter((p) => !p.archived).sort(byName);
  }

  function hasMatches(playerId) {
    return state.data.matches.some((m) => m.playerA === playerId || m.playerB === playerId);
  }

  /** 新到舊 */
  function sortDesc(matches) {
    return League.sortMatches(matches).reverse();
  }

  /** actions: [{ href | action, label, primary }] */
  function emptyCard(title, text, actions) {
    const buttons = (actions || []).map((a) => (a.href
      ? `<a class="btn${a.primary ? ' primary' : ''}" href="${a.href}">${a.label}</a>`
      : `<button type="button" class="btn${a.primary ? ' primary' : ''}" data-action="${a.action}">${a.label}</button>`)).join('');
    return `<section class="card empty">
      <h2>${title}</h2>
      ${text ? `<p>${text}</p>` : ''}
      ${buttons ? `<div class="btn-row center">${buttons}</div>` : ''}
    </section>`;
  }

  function loadingCard() {
    return '<section class="card empty"><div class="spinner" aria-hidden="true"></div><p>載入中…</p></section>';
  }

  function needConfigCard() {
    return emptyCard('還沒有連接資料庫', '請依照 README 的步驟建立 Supabase 專案，並填寫 js/config.js。');
  }

  /** 還沒有資料可以顯示時的畫面（設定、載入中、載入失敗） */
  function notLoadedCard() {
    if (!Api.isConfigured()) return needConfigCard();
    if (state.loadError) {
      return emptyCard('無法載入資料', esc(state.loadError), [{ action: 'refresh', label: '重試', primary: true }]);
    }
    return loadingCard();
  }

  let toastTimer = null;
  function toast(message, isError) {
    toastEl.textContent = message;
    toastEl.classList.toggle('error', !!isError);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), isError ? 4500 : 2400);
  }

  function showFormError(form, message) {
    const el = form.querySelector('.form-error');
    if (el) {
      el.textContent = message;
      el.hidden = false;
    } else {
      toast(message, true);
    }
  }

  // ---------- 權限 ----------

  const role = () => (state.user && state.profile ? state.profile.role : 'anon');
  const isEditor = () => role() === 'editor' || role() === 'admin';
  const isAdmin = () => role() === 'admin';
  const myPlayerId = () => (state.user && state.profile ? state.profile.playerId : null);
  const myPlayer = () => player(myPlayerId());
  const canRecord = () => isEditor() || (role() === 'member' && Boolean(myPlayer()) && !myPlayer().archived);

  function canDeleteMatch(m) {
    if (isEditor()) return true;
    return role() === 'member' &&
      m.createdBy === state.user.id &&
      Boolean(m.createdAt) &&
      zoneDate(new Date(m.createdAt)) === zoneDate(new Date());
  }

  // ---------- 資料 ----------

  function recompute() {
    state.playersById = new Map(state.data.players.map((p) => [p.id, p]));
    state.result = League.compute(state.data.players, state.data.matches);
  }

  async function loadData() {
    const seq = ++state.loadSeq;
    const userId = state.user ? state.user.id : null;
    // 管理員順便載入帳號列表，才能提醒有新帳號在等待核准
    const wantAccounts = Boolean(userId && isAdmin());
    const [data, profile, accounts] = await Promise.all([
      Api.loadAll(),
      userId ? Api.myProfile(userId) : Promise.resolve(null),
      wantAccounts ? Api.listProfiles().catch(() => null) : Promise.resolve(null),
    ]);
    if (seq !== state.loadSeq) return false;
    state.data = data;
    if ((state.user ? state.user.id : null) === userId) {
      state.profile = profile;
      if (accounts) state.adminProfiles = accounts;
    }
    state.loaded = true;
    state.loadError = null;
    state.online = true;
    state.syncedAt = new Date();
    Store.saveCache(data);
    recompute();
    return true;
  }

  /** 從雲端重新載入並更新畫面。background：失敗時不跳錯誤訊息。 */
  function refresh(options) {
    const background = options && options.background;
    if (!Api.isConfigured()) return Promise.resolve();
    if (state.loadingPromise) return state.loadingPromise;
    refreshBtn.classList.add('spinning');
    const seqBefore = state.loadSeq;
    const promise = loadData()
      .then((applied) => {
        if (applied) rerender();
      })
      .catch((e) => {
        // 期間若有更新的 loadData 啟動，不覆蓋其同步狀態
        if (state.loadSeq > seqBefore + 1) return;
        state.online = false;
        if (!state.loaded) state.loadError = e.message;
        if (!background) toast(e.message, true);
        rerender();
      })
      .finally(() => {
        if (state.loadingPromise === promise) {
          state.loadingPromise = null;
          refreshBtn.classList.remove('spinning');
        }
      });
    state.loadingPromise = promise;
    return promise;
  }

  /** 執行一個修改動作，成功後重新載入資料。回傳是否成功。 */
  async function mutate(action, successMessage) {
    if (state.busy) return false;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setBusy(false);
      toast(e.message, true);
      return false;
    }
    try {
      await loadData();
    } catch (e) {
      state.online = false; // 動作已成功，只是重新載入失敗；下次會再同步
    }
    setBusy(false);
    if (successMessage) toast(successMessage);
    return true;
  }

  function setBusy(on) {
    state.busy = on;
    document.body.classList.toggle('busy', on);
  }

  // ---------- 帳號 ----------

  async function loadProfile() {
    if (!state.user) {
      state.profile = null;
      return;
    }
    try {
      state.profile = await Api.myProfile(state.user.id);
    } catch (e) {
      /* 離線時保留原本的資料 */
    }
  }

  async function initAuth() {
    try {
      state.user = await Api.currentUser();
    } catch (e) {
      state.user = null;
    }
    await loadProfile();
    Api.onAuthChange(async (event, user) => {
      const before = state.user ? state.user.id : null;
      const after = user ? user.id : null;
      state.user = user;
      if (before === after && event !== 'USER_UPDATED') return;
      await loadProfile();
      state.adminProfiles = null;
      state.lastDate = null;
      rerender();
    });
  }

  // ---------- 換頁 ----------

  const ROUTES = {
    ranking: { title: '排名', tab: 'ranking', render: viewRanking },
    matches: { title: '比賽紀錄', tab: 'matches', render: viewMatches, after: afterMatches },
    new: { title: '登錄比賽', tab: 'new', render: viewNewMatch, after: afterMatchForm },
    edit: { title: '修改比賽', tab: 'matches', render: viewEditMatch, after: afterMatchForm, back: true },
    players: { title: '選手', tab: 'players', render: viewPlayers },
    player: { title: '選手資料', tab: null, render: viewPlayer, after: afterPlayer, back: true },
    settings: { title: '設定', tab: 'settings', render: viewSettings },
    login: { title: '登入', tab: 'settings', render: viewLogin, back: true },
    signup: { title: '註冊', tab: 'settings', render: viewSignup, after: afterChooser, back: true },
    link: { title: '綁定選手', tab: 'settings', render: viewLink, after: afterChooser, back: true },
    admin: { title: '權限管理', tab: 'settings', render: viewAdmin, after: afterAdmin, back: true },
  };

  function parseRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    if (parts[0] === 'match' && parts[2] === 'edit') return { name: 'edit', params: { id: Number(parts[1]) } };
    const name = ROUTES[parts[0]] ? parts[0] : 'ranking';
    const params = {};
    if (name === 'player') {
      params.id = Number(parts[1]);
      if (parts[2] === 'vs') params.vs = Number(parts[3]);
    }
    return { name, params };
  }

  function render(options) {
    const keepScroll = options && options.keepScroll;
    const { name, params } = parseRoute();
    const route = ROUTES[name];
    const out = route.render(params);
    const html = typeof out === 'string' ? out : out.html;
    const title = (typeof out === 'object' && out.title) || route.title;

    view.innerHTML = html;
    state.formDirty = false;
    titleEl.textContent = title;
    document.title = name === 'ranking' ? '羽球排名' : `${title} · 羽球排名`;
    backBtn.hidden = !route.back;
    document.querySelectorAll('.tabbar a').forEach((a) => {
      const active = a.dataset.tab === route.tab;
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    updateBanner();

    if (!keepScroll) window.scrollTo(0, 0);
    if (route.after && !(options && options.skipAfter)) route.after(params);
  }

  /** 資料更新後重畫；使用者正在填表單時只更新提示，不清掉輸入 */
  function rerender() {
    if (state.formDirty) {
      const form = document.getElementById('match-form');
      if (form) updatePreview(form);
      updateBanner();
      return;
    }
    render({ keepScroll: true });
  }

  function updateBanner() {
    let html = '';
    if (!Api.isConfigured()) {
      html = '還沒有連接資料庫，請依照 README 設定 js/config.js。';
    } else if (!state.online && state.loaded) {
      html = `目前離線${state.syncedAt ? `，顯示 ${fmtTime(state.syncedAt)} 的資料` : ''}，暫時無法修改。` +
        '<button type="button" class="link-btn" data-action="refresh">重試</button>';
    } else if (role() === 'disabled') {
      html = '你的帳號已被停權，只能查看資料。';
    } else if (role() === 'pending' && state.loaded) {
      html = '你的帳號正在等待管理員核准，核准後就能登錄比賽。' +
        (myPlayer() ? '' : '<a href="#/link">先綁定選手</a>');
    } else if (isAdmin() && pendingAccounts().length && parseRoute().name !== 'admin') {
      html = `有 ${pendingAccounts().length} 個新帳號在等待核准。<a href="#/admin">前往核准</a>`;
    } else if (role() === 'member' && myPlayer() && myPlayer().archived && state.loaded) {
      html = '你綁定的選手已被封存，目前無法登錄新比賽。';
    } else if (role() === 'member' && !myPlayer() && state.loaded) {
      html = '你的帳號還沒綁定選手，綁定後才能登錄比賽。<a href="#/link">現在綁定</a>';
    }
    bannerEl.innerHTML = html;
    bannerEl.hidden = !html;
  }

  // 記錄 App 內的換頁，讓「返回」不會跳出 App
  const navStack = [location.hash || '#/ranking'];
  function onHashChange() {
    const hash = location.hash || '#/ranking';
    if (navStack.length > 1 && navStack[navStack.length - 2] === hash) navStack.pop();
    else navStack.push(hash);
    render();
  }

  function goBack(fallback) {
    if (navStack.length > 1) history.back();
    else location.replace(fallback || '#/ranking');
  }

  // ---------- 排名 ----------

  function viewRanking() {
    if (!state.loaded) return notLoadedCard();
    if (activePlayers().length === 0) {
      if (isEditor()) return emptyCard('還沒有選手', '新增選手後就能開始登錄比賽。', [{ href: '#/players', label: '新增選手', primary: true }]);
      if (state.user) return emptyCard('還沒有選手', '等其他人註冊，或請管理員新增選手。');
      return emptyCard('還沒有選手', '註冊帳號時會建立你的選手資料。',
        [{ href: '#/signup', label: '註冊', primary: true }, { href: '#/login', label: '登入' }]);
    }
    const { ranked, unranked } = League.ranking(state.data.players, state.result);
    let html = '';
    if (ranked.length === 0) {
      html += emptyCard('還沒有比賽紀錄', '登錄第一場比賽後，這裡就會出現排名。',
        canRecord() ? [{ href: '#/new', label: '登錄比賽', primary: true }] : []);
    } else {
      html += `<ol class="list rank-list">${ranked.map(rankRow).join('')}</ol>`;
    }
    if (unranked.length) {
      html += `<h2 class="section-title">尚未出賽</h2>
        <ul class="chip-list">${unranked.map((p) => `<li>${playerLink(p.id, 'chip')}</li>`).join('')}</ul>`;
    }
    return html;
  }

  function formStrip(history) {
    const recent = history.slice(-5);
    const words = recent.map((h) => (h.won ? '勝' : '敗')).join('、');
    return `<span class="form-strip" aria-label="最近 ${recent.length} 場：${words}">${recent
      .map((h) => `<i class="${h.won ? 'w' : 'l'}" aria-hidden="true">${h.won ? '勝' : '敗'}</i>`)
      .join('')}</span>`;
  }

  function meTag(playerId) {
    return playerId === myPlayerId() ? ' <span class="tag me">你</span>' : '';
  }

  function rankRow(r) {
    const s = r.stats;
    const last = s.history[s.history.length - 1];
    const lastDelta = Math.round(last.after) - Math.round(last.before);
    const medal = r.rank <= 3 ? ` rank-${r.rank}` : '';
    return `<li><a class="rank-row" href="#/player/${r.player.id}">
      <span class="rank${medal}" aria-label="第 ${r.rank} 名">${r.rank}</span>
      <span class="rank-main">
        <span class="name">${esc(r.player.name)}${meTag(r.player.id)}</span>
        <span class="sub">${s.wins} 勝 ${s.losses} 敗 · 勝率 ${pct(s.wins, s.played)}</span>
        ${formStrip(s.history)}
      </span>
      <span class="rank-elo">
        <span class="elo">${Math.round(r.rating)}</span>
        <span class="sub" aria-label="上一場 ${signed(lastDelta)}">${deltaHtml(lastDelta)}</span>
      </span>
    </a></li>`;
  }

  // ---------- 比賽紀錄 ----------

  function viewMatches() {
    if (!state.loaded) return notLoadedCard();
    if (state.data.matches.length === 0) {
      return emptyCard('還沒有比賽紀錄', canRecord() ? '打完一場就來登錄吧。' : '登入後就能登錄自己的比賽。',
        canRecord() ? [{ href: '#/new', label: '登錄比賽', primary: true }]
          : state.user ? [] : [{ href: '#/login', label: '登入', primary: true }]);
    }
    let html = `<p class="summary">共 ${state.data.matches.length} 場</p>`;
    let currentDate = null;
    for (const m of sortDesc(state.data.matches)) {
      if (m.date !== currentDate) {
        if (currentDate !== null) html += '</div>';
        currentDate = m.date;
        html += `<h2 class="section-title">${fmtDate(m.date, true)}</h2><div class="match-group">`;
      }
      html += matchCard(m);
    }
    html += '</div>';
    return html;
  }

  function matchActions(m) {
    let html = '';
    if (isEditor()) html += `<a class="link-btn" href="#/match/${m.id}/edit">修改</a>`;
    if (canDeleteMatch(m)) html += `<button type="button" class="link-btn danger" data-action="delete-match" data-id="${m.id}">刪除</button>`;
    return html ? `<span class="mc-actions">${html}</span>` : '';
  }

  function matchCard(m) {
    const info = state.result.byMatch.get(m.id);
    const flash = state.highlightMatchId === m.id ? ' flash' : '';
    if (!info) {
      return `<article class="card match-card" id="m${m.id}"><p class="msg error">這場比賽的資料有問題，沒有計入積分。</p>
        <div class="mc-foot">${matchActions(m)}</div></article>`;
    }
    const row = (side) => {
      const won = info.winner === side;
      const id = side === 'A' ? m.playerA : m.playerB;
      return `<div class="mc-row${won ? ' won' : ''}">
        ${playerLink(id, 'mc-name')}
        ${won ? '<span class="tag win">勝</span>' : '<span></span>'}
        <span class="mc-games">${side === 'A' ? info.gamesA : info.gamesB}</span>
        <span class="mc-delta">${deltaHtml(sideDelta(info, side))}</span>
      </div>`;
    };
    // 勝方排上面，比分也以勝方在前
    const aWon = info.winner === 'A';
    const scores = m.games.map((g) => (aWon ? `${g.a}-${g.b}` : `${g.b}-${g.a}`)).join(' · ');
    return `<article class="card match-card${flash}" id="m${m.id}">
      ${aWon ? row('A') + row('B') : row('B') + row('A')}
      <div class="mc-foot">
        <span class="mc-scores">${scores}</span>
        <span class="mc-mult">比分係數 ×${info.multiplier.toFixed(2)}</span>
        ${matchActions(m)}
      </div>
      ${m.note ? `<p class="mc-note">${esc(m.note)}</p>` : ''}
    </article>`;
  }

  function afterMatches() {
    if (state.highlightMatchId === null) return;
    const card = document.getElementById(`m${state.highlightMatchId}`);
    if (card) card.scrollIntoView({ block: 'center' });
    state.highlightMatchId = null;
  }

  async function deleteMatch(id) {
    const m = state.data.matches.find((x) => x.id === id);
    if (!m) return;
    const text = `刪除 ${fmtDate(m.date)} ${playerName(m.playerA)} vs ${playerName(m.playerB)} 這場比賽？\n所有人的積分會重新計算。`;
    if (!confirm(text)) return;
    if (await mutate(() => Api.deleteMatch(id), '已刪除比賽')) render({ keepScroll: true });
  }

  // ---------- 登錄 / 修改比賽 ----------

  /** 不能登錄比賽時顯示的畫面；可以登錄就回傳 null */
  function recordGate() {
    if (!state.loaded) return notLoadedCard();
    if (!state.user) {
      return emptyCard('登入後才能登錄比賽', '不用登入也能看排名和比賽紀錄。',
        [{ href: '#/login', label: '登入', primary: true }, { href: '#/signup', label: '註冊' }]);
    }
    if (!state.profile) {
      return state.online
        ? loadingCard()
        : emptyCard('無法讀取帳號資料', '連上網路後按重試，才能登錄比賽。', [{ action: 'refresh', label: '重試', primary: true }]);
    }
    if (role() === 'disabled') return emptyCard('帳號已停權', '停權的帳號只能查看資料，有問題請聯絡管理員。');
    if (role() === 'pending') {
      return myPlayer()
        ? emptyCard('等待管理員核准', `你的帳號已綁定「${esc(myPlayer().name)}」。管理員核准後，就能登錄自己的比賽。`)
        : emptyCard('等待管理員核准', '先綁定你是哪位選手，管理員核准後就能登錄比賽。',
          [{ href: '#/link', label: '綁定選手', primary: true }]);
    }
    if (role() === 'member' && myPlayer() && myPlayer().archived) {
      return emptyCard('選手已封存', '你綁定的選手已被封存，目前無法登錄新比賽。需要還原請聯絡管理員。');
    }
    if (!canRecord()) {
      return emptyCard('還沒綁定選手', '綁定你是哪位選手後，就能登錄自己的比賽。', [{ href: '#/link', label: '綁定選手', primary: true }]);
    }
    if (isEditor() && activePlayers().length < 2) {
      return emptyCard('至少需要 2 位選手', `目前有 ${activePlayers().length} 位選手。`, [{ href: '#/players', label: '新增選手', primary: true }]);
    }
    if (!isEditor() && !activePlayers().some((p) => p.id !== myPlayerId())) {
      return emptyCard('還沒有其他選手', '等其他人註冊，或請管理員新增選手後，就能登錄比賽。');
    }
    return null;
  }

  function viewNewMatch() {
    return recordGate() || matchFormHtml(null);
  }

  function viewEditMatch({ id }) {
    if (!state.loaded) return notLoadedCard();
    if (!isEditor()) {
      return emptyCard('沒有權限', '只有管理員授權的人可以修改比賽。', [{ href: '#/matches', label: '回比賽紀錄' }]);
    }
    const m = state.data.matches.find((x) => x.id === id);
    if (!m) return emptyCard('找不到這場比賽', '可能已經被刪除了。', [{ href: '#/matches', label: '回比賽紀錄' }]);
    return matchFormHtml(m);
  }

  function matchFormHtml(match) {
    const editing = Boolean(match);
    const today = todayStr();
    const lockA = !isEditor(); // 一般成員：選手 A 固定是自己
    const me = myPlayerId();

    const list = activePlayers();
    if (editing) {
      for (const id of [match.playerA, match.playerB]) {
        if (!list.some((p) => p.id === id) && player(id)) list.push(player(id));
      }
    }
    const options = (selected, excludeId) => '<option value="">選擇選手</option>' + list
      .filter((p) => p.id !== excludeId)
      .map((p) => `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}${p.archived ? '（封存）' : ''}</option>`)
      .join('');

    const fieldA = lockA
      ? `<div class="field"><span class="label">選手 A（你）</span>
          <div class="locked">${esc(playerName(me))}</div><input type="hidden" name="a" value="${me}"></div>`
      : `<div class="field"><label for="f-a">選手 A</label><select id="f-a" name="a">${options(editing ? match.playerA : null)}</select></div>`;
    const fieldB = `<div class="field"><label for="f-b">${lockA ? '對手' : '選手 B'}</label>
      <select id="f-b" name="b">${options(editing ? match.playerB : null, lockA ? me : null)}</select></div>`;
    const games = editing
      ? match.games.map((g) => ({ a: String(g.a), b: String(g.b) }))
      : [{ a: '', b: '' }, { a: '', b: '' }];

    // 一般成員只能登錄最近 MEMBER_DAYS 天內的比賽；上次選的日期太舊就改回今天
    const minDate = isEditor() ? '' : memberMinDate();
    let dateValue = editing ? match.date : state.lastDate || today;
    if (minDate && dateValue < minDate) dateValue = today;

    return `<form id="match-form" class="card form" data-match-id="${editing ? match.id : ''}" data-client-id="${editing ? '' : newUuid()}" novalidate autocomplete="off">
      <div class="field">
        <label for="f-date">日期</label>
        <input type="date" id="f-date" name="date" value="${dateValue}" max="${today}"${minDate ? ` min="${minDate}"` : ''} required>
        ${minDate ? `<p class="hint">只能登錄最近 ${MEMBER_DAYS} 天內的比賽；更早的比賽請找管理員補登。</p>` : ''}
      </div>
      <div class="versus">${fieldA}<span class="vs" aria-hidden="true">VS</span>${fieldB}</div>
      <fieldset class="games">
        <legend>比分（A : B）</legend>
        <div id="game-rows">${gameRowsHtml(games)}</div>
        <button type="button" class="btn ghost small" data-action="add-game"${games.length >= League.MAX_GAMES ? ' hidden' : ''}>＋ 第 3 局</button>
      </fieldset>
      <div class="field">
        <label for="f-note">備註（選填）</label>
        <input type="text" id="f-note" name="note" maxlength="100" enterkeyhint="done" value="${editing ? esc(match.note) : ''}">
      </div>
      <div id="preview" class="preview" aria-live="polite"></div>
      <button type="submit" class="btn primary block">${editing ? '儲存修改' : '儲存比賽'}</button>
      ${editing ? '<button type="button" class="btn ghost block" data-action="cancel">取消</button>' : ''}
    </form>`;
  }

  function gameRowsHtml(values) {
    return values.map((v, i) => {
      const n = i + 1;
      const removable = values.length > 1 && i === values.length - 1;
      const input = (side, value) => `<input type="number" inputmode="numeric" pattern="[0-9]*" min="0" max="99"
        class="score" data-side="${side}" value="${esc(value)}" aria-label="第 ${n} 局 ${side.toUpperCase()} 得分">`;
      return `<div class="game-row">
        <span class="game-no">第 ${n} 局</span>
        ${input('a', v.a)}<span class="colon" aria-hidden="true">:</span>${input('b', v.b)}
        ${removable
          ? `<button type="button" class="icon-btn" data-action="remove-game" aria-label="移除第 ${n} 局">✕</button>`
          : '<span class="icon-spacer"></span>'}
      </div>`;
    }).join('');
  }

  function readGameValues(form) {
    return [...form.querySelectorAll('.game-row')].map((row) => ({
      a: row.querySelector('[data-side="a"]').value.trim(),
      b: row.querySelector('[data-side="b"]').value.trim(),
    }));
  }

  function setGameRows(form, values) {
    form.querySelector('#game-rows').innerHTML = gameRowsHtml(values);
    form.querySelector('[data-action="add-game"]').hidden = values.length >= League.MAX_GAMES;
    updatePreview(form);
  }

  function readMatchForm(form) {
    const raw = readGameValues(form);
    const toNumber = (s) => (s === '' ? null : Number(s));
    return {
      editId: Number(form.dataset.matchId) || null,
      a: Number(form.elements.a.value) || null,
      b: Number(form.elements.b.value) || null,
      date: form.elements.date.value,
      note: form.elements.note.value.trim(),
      games: raw.map((g) => ({ a: toNumber(g.a), b: toNumber(g.b) })),
      complete: raw.every((g) => g.a !== '' && g.b !== ''),
    };
  }

  function checkMatchDraft(d) {
    const errors = [];
    if (!d.a || !d.b) errors.push('請選擇兩位選手');
    else if (d.a === d.b) errors.push('兩邊不能是同一位選手');
    else if (!player(d.a) || !player(d.b)) errors.push('所選的選手已不存在，請重新選擇');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) errors.push('請選擇日期');
    else if (d.date > todayStr()) errors.push('日期不能是未來');
    else if (!isEditor() && d.date < memberMinDate()) {
      errors.push(`只能登錄最近 ${MEMBER_DAYS} 天內的比賽（${fmtDate(memberMinDate())} 以後），更早的比賽請找管理員補登`);
    }
    const ev = League.evaluateGames(d.games);
    return { errors: errors.concat(ev.errors), warnings: ev.warnings };
  }

  function messagesHtml(errors, warnings) {
    return errors.map((e) => `<p class="msg error">${esc(e)}</p>`).join('') +
      warnings.map((w) => `<p class="msg warn">⚠ ${esc(w)}</p>`).join('');
  }

  function updatePreview(form, forceErrors) {
    const box = form.querySelector('#preview');
    const d = readMatchForm(form);
    const { errors, warnings } = checkMatchDraft(d);
    const playersReady = d.a && d.b && d.a !== d.b;

    // 還在填寫中時只給提示，不急著報錯
    if (!forceErrors && (!d.complete || !playersReady)) {
      if (d.a && d.a === d.b) box.innerHTML = '<p class="msg error">兩邊不能是同一位選手</p>';
      else box.innerHTML = '<p class="hint">選好選手、填完比分後，這裡會顯示積分變化</p>';
      return;
    }
    if (errors.length) {
      box.innerHTML = messagesHtml(errors, []);
      return;
    }

    // 把這場當作已登錄（或已修改）來試算，補登舊日期時也會算對
    const draftId = d.editId || state.data.matches.reduce((max, m) => Math.max(max, m.id), 0) + 1;
    const draft = { id: draftId, type: 'singles', date: d.date, playerA: d.a, playerB: d.b, games: d.games };
    const others = state.data.matches.filter((m) => m.id !== d.editId);
    const info = League.compute(state.data.players, others.concat([draft])).byMatch.get(draftId);
    if (!info) {
      box.innerHTML = '<p class="msg error">無法試算積分，請確認選手與比分</p>';
      return;
    }
    const winnerId = info.winner === 'A' ? d.a : d.b;
    const line = (side, id) => `<li><span class="pv-name">${esc(playerName(id))}</span>
      <span class="pv-change">${Math.round(info.before[side])} → ${Math.round(info.after[side])}</span>
      ${deltaHtml(sideDelta(info, side))}</li>`;
    box.innerHTML = `<div class="preview-card">
      <p class="pv-winner"><strong>勝方：${esc(playerName(winnerId))}</strong>（${info.gamesA} : ${info.gamesB}）</p>
      <ul class="pv-list">${line('A', d.a)}${line('B', d.b)}</ul>
      <p class="pv-mult">比分係數 ×${info.multiplier.toFixed(2)} · 總得分 ${info.pointsA} : ${info.pointsB}</p>
    </div>${messagesHtml([], warnings)}`;
  }

  function afterMatchForm() {
    const form = document.getElementById('match-form');
    if (form) updatePreview(form);
  }

  async function submitMatch(form) {
    const d = readMatchForm(form);
    const { errors, warnings } = checkMatchDraft(d);
    if (errors.length) {
      updatePreview(form, true);
      form.querySelector('#preview').scrollIntoView({ block: 'nearest' });
      return;
    }
    if (warnings.length && !confirm(`${warnings.join('\n')}\n\n確定要儲存嗎？`)) return;

    const payload = {
      date: d.date,
      playerA: d.a,
      playerB: d.b,
      games: d.games,
      note: d.note,
      clientId: d.editId ? null : (form.dataset.clientId || null),
    };
    let saved = null;
    const ok = await mutate(async () => {
      if (d.editId) await Api.updateMatch(d.editId, payload);
      else saved = await Api.addMatch(payload);
    });
    if (!ok) return;
    state.lastDate = d.date;
    state.highlightMatchId = d.editId || (saved && saved.id);
    toast(d.editId ? '已儲存修改' : `已儲存：${playerName(d.a)} vs ${playerName(d.b)}`);
    if (d.editId) location.replace('#/matches');
    else location.hash = '#/matches';
  }

  // ---------- 選手 ----------

  function viewPlayers() {
    if (!state.loaded) return notLoadedCard();
    const editor = isEditor();
    const active = activePlayers();
    let html = '';

    if (editor) {
      html += `<form id="player-form" class="card add-player" novalidate autocomplete="off">
        <label for="f-name" class="sr-only">選手名字</label>
        <input type="text" id="f-name" name="name" placeholder="輸入選手名字" maxlength="20" enterkeyhint="done">
        <button type="submit" class="btn primary">新增</button>
      </form>
      <p class="msg error form-error" hidden></p>`;
    } else {
      html += `<p class="hint page-hint">${state.user
        ? '新增或修改選手需要管理員授權。'
        : '註冊帳號時會自動建立你的選手資料。'}</p>`;
    }

    if (active.length === 0) {
      html += '<p class="hint center">還沒有選手。</p>';
    } else {
      html += `<h2 class="section-title">選手（${active.length}）</h2>
        <ul class="list player-list">${active.map((p) => playerRow(p, editor)).join('')}</ul>`;
    }

    const archived = state.data.players.filter((p) => p.archived).sort(byName);
    if (editor && archived.length) {
      html += `<details class="archived-box">
        <summary>已封存（${archived.length}）</summary>
        <p class="hint">封存的選手不會出現在排名和選單中，比賽紀錄仍然保留。</p>
        <ul class="list player-list">${archived.map((p) => `<li class="player-item">
          <span class="pl-main">${playerLink(p.id, 'pl-name')}</span>
          <button type="button" class="btn small" data-action="restore-player" data-id="${p.id}">還原</button>
        </li>`).join('')}</ul>
      </details>`;
    }
    return html;
  }

  function playerRow(p, editor) {
    const s = state.result.stats.get(p.id);
    const buttons = editor
      ? `<button type="button" class="btn small" data-action="rename-player" data-id="${p.id}">改名</button>
         <button type="button" class="btn small danger" data-action="remove-player" data-id="${p.id}">${hasMatches(p.id) ? '封存' : '刪除'}</button>`
      : '';
    return `<li class="player-item">
      <span class="pl-main">
        <span class="pl-name">${playerLink(p.id)}${meTag(p.id)}</span>
        <span class="sub">${Math.round(state.result.rating.get(p.id))} 分 · ${s.played} 場</span>
      </span>
      ${buttons}
    </li>`;
  }

  function cleanName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ');
  }

  function validateName(name, selfId) {
    if (!name) return '請輸入名字';
    if (name.length > 20) return '名字最多 20 個字';
    const lower = name.toLowerCase();
    const dup = state.data.players.find((p) => p.id !== selfId && p.name.toLowerCase() === lower);
    if (dup) {
      return dup.archived ? `已經有封存的「${dup.name}」，可以到下方「已封存」還原` : `已經有叫「${dup.name}」的選手`;
    }
    return null;
  }

  async function addPlayer(form) {
    const name = cleanName(form.elements.name.value);
    const error = validateName(name, null);
    if (error) {
      showFormError(view, error);
      form.elements.name.focus();
      return;
    }
    if (!(await mutate(() => Api.addPlayer(name), `已新增 ${name}`))) return;
    render({ keepScroll: true });
    const input = document.getElementById('f-name');
    if (input) input.focus();
  }

  async function renamePlayer(id) {
    const p = player(id);
    if (!p) return;
    const input = prompt('新的名字', p.name);
    if (input === null) return;
    const name = cleanName(input);
    if (name === p.name) return;
    const error = validateName(name, id);
    if (error) {
      toast(error, true);
      return;
    }
    if (await mutate(() => Api.updatePlayer(id, { name }), `已改名為 ${name}`)) render({ keepScroll: true });
  }

  async function removePlayer(id) {
    const p = player(id);
    if (!p) return;
    let ok;
    if (!hasMatches(id)) {
      if (!confirm(`刪除選手「${p.name}」？`)) return;
      ok = await mutate(() => Api.deletePlayer(id), `已刪除 ${p.name}`);
    } else {
      const played = state.data.matches.filter((m) => m.playerA === id || m.playerB === id).length;
      const text = `「${p.name}」有 ${played} 場比賽紀錄，不能直接刪除。\n\n` +
        '封存後會從排名和選單中隱藏，比賽紀錄和其他人的積分都不會改變，之後也可以還原。\n\n要封存嗎？';
      if (!confirm(text)) return;
      ok = await mutate(() => Api.updatePlayer(id, { archived: true }), `已封存 ${p.name}`);
    }
    if (ok) render({ keepScroll: true });
  }

  async function restorePlayer(id) {
    const p = player(id);
    if (!p) return;
    if (await mutate(() => Api.updatePlayer(id, { archived: false }), `已還原 ${p.name}`)) render({ keepScroll: true });
  }

  // ---------- 選手頁 ----------

  function stat(label, value) {
    return `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  }

  function viewPlayer({ id, vs }) {
    if (!state.loaded) return notLoadedCard();
    const p = player(id);
    if (!p) return { html: emptyCard('找不到這位選手', '可能已經被刪除了。', [{ href: '#/ranking', label: '回排名' }]), title: '選手資料' };

    const s = state.result.stats.get(id);
    const rating = state.result.rating.get(id);
    const { ranked } = League.ranking(state.data.players, state.result);
    const me = ranked.find((r) => r.player.id === id);
    const st = League.streak(s.history);
    const rankText = p.archived ? '已封存' : me ? `第 ${me.rank} 名 / ${ranked.length} 人` : '尚未出賽';

    let html = `<section class="card hero">
      <div class="hero-head"><h2>${esc(p.name)}${meTag(id)}</h2><span class="tag">${rankText}</span></div>
      <p class="hero-figure"><span class="hero-num">${Math.round(rating)}</span><span class="hero-label">Elo 積分</span></p>
      <dl class="stat-grid">
        ${stat('勝率', pct(s.wins, s.played))}
        ${stat('戰績', `${s.wins} 勝 ${s.losses} 敗`)}
        ${stat('目前', st ? `${st.count} 連${st.won ? '勝' : '敗'}` : '—')}
        ${stat('局數', `${s.gamesWon} : ${s.gamesLost}`)}
        ${stat('得失分', s.played ? signed(s.pointsWon - s.pointsLost) : '—')}
        ${stat('最高積分', Math.round(s.peak))}
      </dl>
    </section>`;

    if (s.played === 0) {
      html += emptyCard('還沒有比賽紀錄', '登錄比賽後，這裡會顯示積分走勢和對戰紀錄。',
        canRecord() && !p.archived ? [{ href: '#/new', label: '登錄比賽', primary: true }] : []);
      return { html, title: p.name };
    }

    html += `<section class="card">
      <h3>積分走勢</h3>
      <div id="rating-chart" class="chart"></div>
    </section>`;

    const h2h = League.headToHead(id, state.data.matches, state.result);
    html += `<section class="card">
      <h3>對戰紀錄</h3>
      <table class="h2h">
        <thead><tr><th scope="col">對手</th><th scope="col">場數</th><th scope="col">勝-敗</th><th scope="col">勝率</th><th scope="col">得失分</th></tr></thead>
        <tbody>${h2h.map((r) => {
          const selected = r.opponentId === vs;
          const href = selected ? `#/player/${id}` : `#/player/${id}/vs/${r.opponentId}`;
          return `<tr class="${selected ? 'selected' : ''}" data-href="${href}">
            <th scope="row"><a href="${href}">${esc(playerName(r.opponentId))}</a></th>
            <td>${r.played}</td><td>${r.wins}-${r.losses}</td><td>${pct(r.wins, r.played)}</td>
            <td>${signed(r.pointsFor - r.pointsAgainst)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
      <p class="hint">點一位對手，下方只顯示你們之間的比賽</p>
    </section>`;

    const list = sortDesc(state.data.matches.filter((m) =>
      (m.playerA === id || m.playerB === id) && (!vs || m.playerA === vs || m.playerB === vs)));
    html += `<section class="card" id="pm-section">
      <div class="section-head">
        <h3>${vs ? `對 ${esc(playerName(vs))} 的比賽（${list.length}）` : `比賽紀錄（${list.length}）`}</h3>
        ${vs ? `<a class="btn ghost small" href="#/player/${id}">顯示全部</a>` : ''}
      </div>
      <ul class="pm-list">${list.map((m) => playerMatchRow(m, id)).join('')}</ul>
      ${vs && player(vs) ? `<p class="more-link"><a href="#/player/${vs}">查看 ${esc(playerName(vs))} 的選手頁 ›</a></p>` : ''}
    </section>`;

    return { html, title: p.name };
  }

  function playerMatchRow(m, id) {
    const info = state.result.byMatch.get(m.id);
    if (!info) return '';
    const side = m.playerA === id ? 'A' : 'B';
    const mine = side === 'A';
    const won = info.winner === side;
    const opponentId = mine ? m.playerB : m.playerA;
    const scores = m.games.map((g) => (mine ? `${g.a}-${g.b}` : `${g.b}-${g.a}`)).join(' · ');
    return `<li class="pm${won ? ' won' : ' lost'}">
      <span class="pm-result">${won ? '勝' : '敗'}</span>
      <span class="pm-main">
        <span class="pm-line">vs ${playerLink(opponentId)}</span>
        <span class="sub">${fmtDate(m.date)} · ${scores}</span>
      </span>
      <span class="pm-elo">
        <span class="pm-rating">${Math.round(info.after[side])}</span>
        ${deltaHtml(sideDelta(info, side))}
      </span>
    </li>`;
  }

  function afterPlayer({ id, vs }) {
    const chartEl = document.getElementById('rating-chart');
    if (chartEl) {
      const s = state.result.stats.get(id);
      const points = [{ rating: Elo.INITIAL_RATING, title: '起始積分', detail: '' }].concat(s.history.map((h) => ({
        rating: h.after,
        title: `${fmtDate(h.date)} vs ${playerName(h.opponentId)}`,
        detail: `${h.won ? '勝' : '敗'} ${signed(Math.round(h.after) - Math.round(h.before))}`,
      })));
      RatingChart.mount(chartEl, points);
    }
    if (vs) {
      const section = document.getElementById('pm-section');
      if (section) section.scrollIntoView({ block: 'start' });
    }
  }

  // ---------- 登入 / 註冊 / 綁定選手 ----------

  function viewLogin() {
    if (!Api.isConfigured()) return needConfigCard();
    if (state.user) return emptyCard('你已經登入了', esc(state.user.email || ''), [{ href: '#/settings', label: '前往設定' }]);
    return `<form id="login-form" class="card form" novalidate>
      <div class="field">
        <label for="f-email">Email</label>
        <input type="email" id="f-email" name="email" autocomplete="email" inputmode="email" required>
      </div>
      <div class="field">
        <label for="f-password">密碼</label>
        <input type="password" id="f-password" name="password" autocomplete="current-password" required>
      </div>
      <p class="msg error form-error" hidden></p>
      <button type="submit" class="btn primary block">登入</button>
      <p class="hint center-text">還沒有帳號？<a href="#/signup">註冊</a></p>
    </form>`;
  }

  function chooserOptionsHtml(list, selected) {
    if (list === null) return '<option value="">載入中…</option>';
    const sel = selected !== undefined ? selected : (list.length === 0 ? 'new' : '');
    return `<option value=""${sel === '' ? ' selected' : ''}>請選擇</option>${list
      .map((p) => `<option value="${p.id}"${String(p.id) === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
      <option value="new"${sel === 'new' ? ' selected' : ''}>我是新選手</option>`;
  }

  function chooserHtml() {
    const list = state.claimable;
    return `<div class="field">
        <label for="f-player">我是哪位選手</label>
        <select id="f-player" name="player"${list === null ? ' disabled' : ''}>${chooserOptionsHtml(list)}</select>
        <p class="hint">名單裡已經有你，就選自己；沒有的話選「我是新選手」。</p>
      </div>
      <div class="field" id="new-name-field"${list !== null && list.length === 0 ? '' : ' hidden'}>
        <label for="f-new-name">你的名字（排名上顯示的名字）</label>
        <input type="text" id="f-new-name" name="newName" maxlength="20" autocomplete="nickname">
      </div>`;
  }

  function viewSignup() {
    if (!Api.isConfigured()) return needConfigCard();
    if (state.user) return emptyCard('你已經登入了', esc(state.user.email || ''), [{ href: '#/settings', label: '前往設定' }]);
    return `<form id="signup-form" class="card form" novalidate>
      <div class="field">
        <label for="f-email">Email</label>
        <input type="email" id="f-email" name="email" autocomplete="email" inputmode="email" required>
      </div>
      <div class="field">
        <label for="f-password">密碼（至少 6 個字）</label>
        <input type="password" id="f-password" name="password" autocomplete="new-password" minlength="6" required>
      </div>
      <div id="player-chooser">${chooserHtml()}</div>
      <p class="msg error form-error" hidden></p>
      <button type="submit" class="btn primary block">註冊</button>
      <p class="hint center-text">已經有帳號？<a href="#/login">登入</a></p>
    </form>`;
  }

  function viewLink() {
    if (!Api.isConfigured()) return needConfigCard();
    if (!state.user) return emptyCard('請先登入', '', [{ href: '#/login', label: '登入', primary: true }]);
    if (!state.profile) {
      return state.online
        ? loadingCard()
        : emptyCard('無法讀取帳號資料', '連上網路後按重試，才能綁定選手。', [{ action: 'refresh', label: '重試', primary: true }]);
    }
    if (player(myPlayerId())) {
      return emptyCard('已經綁定選手', `你的帳號綁定的是「${esc(playerName(myPlayerId()))}」。要更改請聯絡管理員。`,
        [{ href: '#/settings', label: '回設定' }]);
    }
    return `<form id="link-form" class="card form" novalidate>
      <p>綁定你是哪位選手後，就能登錄自己的比賽。</p>
      <div id="player-chooser">${chooserHtml()}</div>
      <p class="msg error form-error" hidden></p>
      <button type="submit" class="btn primary block">綁定</button>
    </form>`;
  }

  /** 註冊 / 綁定頁：載入可選的選手後，只更新選單選項，保留已選項目與輸入中的名字 */
  async function afterChooser() {
    if (!document.getElementById('player-chooser')) return;
    try {
      state.claimable = await Api.claimablePlayers();
    } catch (e) {
      if (state.claimable === null) state.claimable = [];
      toast(e.message, true);
    }
    const select = document.getElementById('f-player');
    if (!select) return;
    const prev = select.disabled ? '' : select.value;
    let next = '';
    if (prev === 'new') {
      next = 'new';
    } else if (prev) {
      if (state.claimable.some((p) => String(p.id) === prev)) next = prev;
      else toast('剛剛選的選手已被綁定，請重新選擇', true);
    } else if (state.claimable.length === 0) {
      next = 'new';
    }
    select.innerHTML = chooserOptionsHtml(state.claimable, next);
    select.value = next;
    select.disabled = false;
    toggleNewName(select.form);
  }

  function toggleNewName(form) {
    const field = form.querySelector('#new-name-field');
    if (field) field.hidden = form.elements.player.value !== 'new';
  }

  /** 讀取「我是哪位選手」的選擇，回傳 { error } 或 { playerId } 或 { newName } */
  function readChooser(form) {
    const choice = form.elements.player.value;
    if (!choice) return { error: '請選擇你是哪位選手' };
    if (choice !== 'new') return { playerId: Number(choice) };
    const name = cleanName(form.elements.newName.value);
    const error = validateName(name, null);
    return error ? { error } : { newName: name };
  }

  async function linkChosenPlayer(choice) {
    if (choice.newName) await Api.createMyPlayer(choice.newName);
    else await Api.claimPlayer(choice.playerId);
  }

  async function submitLogin(form) {
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    if (!email || !password) {
      showFormError(form, '請輸入 Email 和密碼');
      return;
    }
    const ok = await mutate(async () => {
      state.user = await Api.signIn(email, password);
      await loadProfile();
    });
    if (!ok) return;
    const me = player(myPlayerId());
    toast(me ? `歡迎回來，${me.name}` : '已登入');
    goBack('#/settings');
  }

  async function submitSignup(form) {
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showFormError(form, '請輸入正確的 Email');
      return;
    }
    if (password.length < 6) {
      showFormError(form, '密碼至少要 6 個字');
      return;
    }
    const choice = readChooser(form);
    if (choice.error) {
      showFormError(form, choice.error);
      return;
    }
    let linkError = null;
    const ok = await mutate(async () => {
      state.user = await Api.signUp(email, password);
      try {
        await linkChosenPlayer(choice);
      } catch (e) {
        linkError = e;
      }
      await loadProfile();
    });
    if (!ok) return;
    state.claimable = null;
    if (linkError) {
      toast(`帳號已建立，但綁定選手失敗：${linkError.message}`, true);
      location.replace('#/link');
      return;
    }
    toast(role() === 'pending' ? '註冊完成！管理員核准後就能登錄比賽' : '註冊完成，可以開始登錄比賽了');
    location.replace('#/ranking');
  }

  async function submitLink(form) {
    const choice = readChooser(form);
    if (choice.error) {
      showFormError(form, choice.error);
      return;
    }
    const ok = await mutate(async () => {
      await linkChosenPlayer(choice);
      await loadProfile();
    });
    if (!ok) return;
    state.claimable = null;
    toast(`已綁定：${playerName(myPlayerId())}`);
    location.replace('#/ranking');
  }

  async function logout() {
    const ok = await mutate(async () => {
      await Api.signOut();
      state.user = null;
      state.profile = null;
      state.adminProfiles = null;
      state.lastDate = null;
    });
    if (!ok) return;
    toast('已登出');
    render();
  }

  // ---------- 權限管理（管理員） ----------

  function pendingAccounts() {
    return (state.adminProfiles || []).filter((acc) => acc.role === 'pending');
  }

  /** 某個帳號登錄的比賽場數 */
  function matchesCreatedBy(userId) {
    return state.data.matches.filter((m) => m.createdBy === userId).length;
  }

  function viewAdmin() {
    if (!state.loaded) return notLoadedCard();
    if (!isAdmin()) return emptyCard('只有管理員可以使用', '', [{ href: '#/settings', label: '回設定' }]);
    if (state.adminProfiles === null) return loadingCard();
    const pending = pendingAccounts();
    const others = state.adminProfiles.filter((acc) => acc.role !== 'pending');
    let html = '';
    if (pending.length) {
      html += `<h2 class="section-title">等待核准（${pending.length}）</h2>
        <p class="hint page-hint">核准前請確認綁定的選手真的是本人。核准後才能登錄比賽。</p>
        <ul class="list account-list pending-list">${pending.map(accountRow).join('')}</ul>`;
    }
    html += `<h2 class="section-title">所有帳號（${others.length}）</h2>
      <p class="hint page-hint">「可修改資料」可以修改、刪除任何比賽，也可以管理選手；「已停權」只能查看。
        有人亂登錄時，可以先停權，再刪除他登錄的比賽。</p>
      <ul class="list account-list">${others.map(accountRow).join('')}</ul>`;
    return html;
  }

  function accountRow(acc) {
    const self = state.user && acc.id === state.user.id;
    const fixedRole = self || acc.role === 'admin';
    const roleControl = fixedRole
      ? `<span class="tag role-${acc.role}">${ROLE_LABELS[acc.role] || acc.role}${self ? '（你）' : ''}</span>`
      : `<select data-role-for="${acc.id}">${['pending', 'member', 'editor', 'disabled']
        .map((r) => `<option value="${r}"${r === acc.role ? ' selected' : ''}>${ROLE_LABELS[r]}</option>`).join('')}</select>`;
    const count = matchesCreatedBy(acc.id);
    const actions = [];
    if (acc.role === 'pending') {
      actions.push(`<button type="button" class="btn small primary" data-action="approve-account" data-user="${acc.id}">核准</button>`);
    }
    if (!self && count > 0) {
      actions.push(`<button type="button" class="btn small danger" data-action="delete-matches-by" data-user="${acc.id}">刪除他登錄的 ${count} 場比賽</button>`);
    }
    const taken = new Set(state.adminProfiles.filter((x) => x.id !== acc.id && x.playerId).map((x) => x.playerId));
    const playerOptions = '<option value="">未綁定</option>' + state.data.players
      .filter((p) => !taken.has(p.id))
      .sort(byName)
      .map((p) => `<option value="${p.id}"${p.id === acc.playerId ? ' selected' : ''}>${esc(p.name)}${p.archived ? '（封存）' : ''}</option>`)
      .join('');
    const created = acc.createdAt ? `註冊於 ${fmtDate(localDateStr(new Date(acc.createdAt)))}` : '';
    return `<li class="account-item" id="acc-${acc.id}">
      <div class="acc-head">
        <span class="acc-email">${esc(acc.email || '（沒有 Email）')}</span>
        <span class="sub">${created}${created ? ' · ' : ''}登錄了 ${count} 場比賽</span>
      </div>
      <div class="acc-controls">
        <label class="mini-field"><span>身分</span>${roleControl}</label>
        <label class="mini-field"><span>選手</span><select data-player-for="${acc.id}">${playerOptions}</select></label>
      </div>
      ${actions.length ? `<div class="btn-row acc-actions">${actions.join('')}</div>` : ''}
    </li>`;
  }

  async function approveAccount(userId) {
    const acc = (state.adminProfiles || []).find((x) => x.id === userId);
    if (!acc) return;
    const who = acc.playerId ? `（選手：${playerName(acc.playerId)}）` : '（還沒綁定選手）';
    if (!confirm(`核准 ${acc.email}${who}？\n核准後他就能登錄自己有參加的比賽。`)) return;
    await mutate(() => Api.setRole(acc.id, 'member'), `已核准 ${acc.email}`);
    await afterAdmin();
  }

  async function deleteMatchesBy(userId) {
    const acc = (state.adminProfiles || []).find((x) => x.id === userId);
    if (!acc) return;
    const count = matchesCreatedBy(userId);
    if (!count) return;
    const text = `刪除 ${acc.email} 登錄的全部 ${count} 場比賽？\n\n` +
      '所有人的積分會重新計算，而且無法復原，建議先到設定頁匯出備份。\n' +
      (acc.role === 'disabled' ? '' : '如果是有人亂登錄，記得也把他停權。\n') +
      '\n確定要刪除嗎？';
    if (!confirm(text)) return;
    let deleted = 0;
    const ok = await mutate(async () => {
      deleted = await Api.deleteMatchesBy(userId);
    });
    if (ok) toast(`已刪除 ${deleted} 場比賽`);
    await afterAdmin();
  }

  async function afterAdmin() {
    if (!isAdmin()) return;
    try {
      state.adminProfiles = await Api.listProfiles();
    } catch (e) {
      toast(e.message, true);
      if (state.adminProfiles === null) state.adminProfiles = [];
    }
    if (parseRoute().name === 'admin' && !state.formDirty) render({ keepScroll: true, skipAfter: true });
  }

  async function changeRole(select) {
    const acc = state.adminProfiles.find((x) => x.id === select.dataset.roleFor);
    if (!acc) return;
    const next = select.value;
    if (!confirm(`把 ${acc.email} 設為「${ROLE_LABELS[next]}」？`)) {
      select.value = acc.role;
      return;
    }
    if (!(await mutate(() => Api.setRole(acc.id, next), '已更新身分'))) select.value = acc.role;
    await afterAdmin();
  }

  async function changeAccountPlayer(select) {
    const acc = state.adminProfiles.find((x) => x.id === select.dataset.playerFor);
    if (!acc) return;
    const playerId = select.value ? Number(select.value) : null;
    const text = playerId ? `把 ${acc.email} 綁定到「${playerName(playerId)}」？` : `解除 ${acc.email} 的選手綁定？`;
    if (!confirm(text)) {
      select.value = acc.playerId || '';
      return;
    }
    const ok = await mutate(() => Api.setProfilePlayer(acc.id, playerId), '已更新綁定');
    if (!ok) select.value = acc.playerId || '';
    if (ok && state.user && acc.id === state.user.id) await loadProfile();
    await afterAdmin();
  }

  // ---------- 設定 ----------

  function viewSettings() {
    let html = accountCardHtml();
    if (isAdmin()) {
      const waiting = pendingAccounts().length;
      html += `<section class="card">
        <h3>管理</h3>
        <p>核准新帳號、設定誰可以修改資料、停權帳號、刪除某個帳號登錄的所有比賽。</p>
        ${waiting ? `<p class="msg warn">有 ${waiting} 個新帳號在等待核准</p>` : ''}
        <a class="btn${waiting ? ' primary' : ''}" href="#/admin">權限管理</a>
      </section>`;
    }
    html += backupCardHtml();
    if (state.legacy) html += legacyCardHtml();
    html += rulesCardHtml();
    if (isAdmin()) {
      html += `<section class="card">
        <h3>清空資料</h3>
        <p>刪除雲端上所有選手和比賽紀錄（帳號會保留，但會解除綁定），無法復原。</p>
        <button type="button" class="btn danger" data-action="clear-all">清空所有資料</button>
      </section>`;
    }
    if (state.syncedAt) html += `<p class="footnote">資料更新時間：${fmtTime(state.syncedAt)}</p>`;
    return html;
  }

  function accountCardHtml() {
    if (!Api.isConfigured()) {
      return '<section class="card"><h3>帳號</h3><p>還沒有連接資料庫，請依照 README 設定 js/config.js。</p></section>';
    }
    if (!state.user) {
      return `<section class="card">
        <h3>帳號</h3>
        <p>不用登入也能看排名；登入後才能登錄比賽。</p>
        <div class="btn-row"><a class="btn primary" href="#/login">登入</a><a class="btn" href="#/signup">註冊</a></div>
      </section>`;
    }
    const p = state.profile;
    const roleHtml = p
      ? `<span class="tag role-${p.role}">${ROLE_LABELS[p.role] || p.role}</span>`
      : (state.online ? '讀取中…' : '離線，無法讀取');
    let playerHtml = '—';
    if (p) playerHtml = player(p.playerId) ? playerLink(p.playerId) : '<a href="#/link">尚未綁定，現在綁定</a>';
    return `<section class="card">
      <h3>帳號</h3>
      <dl class="kv">
        <div><dt>Email</dt><dd>${esc(state.user.email || '')}</dd></div>
        <div><dt>身分</dt><dd>${roleHtml}</dd></div>
        <div><dt>選手</dt><dd>${playerHtml}</dd></div>
      </dl>
      ${p ? `<p class="hint">${ROLE_HINTS[p.role] || ''}</p>` : ''}
      <button type="button" class="btn" data-action="logout">登出</button>
    </section>`;
  }

  function backupCardHtml() {
    const active = state.data.players.filter((p) => !p.archived).length;
    const archived = state.data.players.length - active;
    return `<section class="card">
      <h3>資料備份</h3>
      <p>資料存在雲端資料庫，所有人看到的是同一份。也可以匯出一份備份檔自己保存。</p>
      <p class="hint">目前：${active} 位選手${archived ? `（另有 ${archived} 位封存）` : ''}、${state.data.matches.length} 場比賽</p>
      <div class="btn-row">
        <button type="button" class="btn primary" data-action="export">匯出備份</button>
        ${isAdmin() ? '<label class="btn file-btn">上傳備份到雲端<input type="file" id="import-file" accept=".json,application/json" hidden></label>' : ''}
      </div>
      ${isAdmin() ? '<p class="hint">上傳會和雲端資料合併：同名選手視為同一人，完全相同的比賽不會重複新增。</p>' : ''}
    </section>`;
  }

  function legacyCardHtml() {
    const d = state.legacy;
    return `<section class="card">
      <h3>這個瀏覽器裡的舊資料</h3>
      <p>找到改用雲端之前存在這個瀏覽器的資料：${d.players.length} 位選手、${d.matches.length} 場比賽。</p>
      ${isAdmin() ? '' : '<p class="hint">只有管理員可以上傳到雲端。可以先匯出成檔案交給管理員。</p>'}
      <div class="btn-row">
        ${isAdmin() ? '<button type="button" class="btn primary" data-action="upload-legacy">上傳到雲端</button>' : ''}
        <button type="button" class="btn" data-action="export-legacy">匯出成檔案</button>
        <button type="button" class="btn danger" data-action="clear-legacy">刪除舊資料</button>
      </div>
    </section>`;
  }

  function rulesCardHtml() {
    const examples = [[21, 19], [21, 15], [21, 10], [21, 5]].map(([w, l]) => {
      const mult = Elo.marginMultiplier(w * 2, l * 2);
      const gain = Elo.appliedChange(Elo.INITIAL_RATING, Elo.INITIAL_RATING, true, mult);
      return `<tr><td>${w}-${l}、${w}-${l}</td><td>×${mult.toFixed(2)}</td><td>${signed(gain)}</td></tr>`;
    }).join('');
    return `<section class="card">
      <h3>積分怎麼算</h3>
      <ul class="rules">
        <li>每位選手從 <strong>${Elo.INITIAL_RATING}</strong> 分開始。</li>
        <li>贏球加分、輸球扣分，雙方加減的分數一樣。</li>
        <li>贏了積分比自己高的人加得多；輸給積分比自己低的人扣得多。</li>
        <li>比分越懸殊，加減越多（比分係數 ${Elo.MULT_MIN.toFixed(2)}～${Elo.MULT_MAX.toFixed(2)}）。</li>
      </ul>
      <p class="hint">兩位 ${Elo.INITIAL_RATING} 分的選手打完一場：</p>
      <table class="rule-table">
        <thead><tr><th scope="col">比分</th><th scope="col">比分係數</th><th scope="col">勝方</th></tr></thead>
        <tbody>${examples}</tbody>
      </table>
      <p class="formula">積分變化 = ${Elo.K} × 比分係數 × (實際結果 − 預期勝率)<br>
        比分係數 = ${Elo.MULT_MIN} + 1.5 × (勝方總得分 − 敗方總得分) ÷ 雙方總得分</p>
    </section>`;
  }

  /** 匯出備份。轉成 APK 時只需要改這個函式（改用 Capacitor 的 Filesystem + Share）。 */
  async function exportBackup(data, prefix) {
    let backup;
    try {
      backup = Store.toBackup(data);
    } catch (e) {
      toast(`匯出失敗：${e.message}`, true);
      return;
    }
    const json = JSON.stringify(backup, null, 2);
    const filename = `${prefix}-${todayStr()}.json`;

    // 手機瀏覽器：優先用系統分享（可存到雲端硬碟、傳給自己）
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && typeof File === 'function') {
      const file = new File([json], filename, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: '羽球排名備份' });
          return;
        } catch (e) {
          if (e.name === 'AbortError') return;
        }
      }
    }

    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已下載備份檔');
  }

  async function uploadToCloud(data) {
    let summary = null;
    const ok = await mutate(async () => {
      summary = await Api.importBackup(data);
    });
    if (!ok) return false;
    toast(`上傳完成：新增 ${summary.players} 位選手、${summary.matches} 場比賽` +
      (summary.skipped ? `（${summary.skipped} 場重複已略過）` : ''));
    render({ keepScroll: true });
    return true;
  }

  function importFile(input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try {
        data = Store.parseBackup(String(reader.result));
      } catch (e) {
        toast(`上傳失敗：${e.message}`, true);
        return;
      }
      const text = `備份檔內有 ${data.players.length} 位選手、${data.matches.length} 場比賽。\n` +
        '要上傳並和雲端資料合併嗎？同名選手視為同一人，完全相同的比賽不會重複新增。';
      if (confirm(text)) uploadToCloud(data);
    };
    reader.onerror = () => toast('讀取檔案失敗', true);
    reader.readAsText(file);
  }

  async function uploadLegacy() {
    const d = state.legacy;
    if (!d) return;
    const text = `把這個瀏覽器裡的 ${d.players.length} 位選手、${d.matches.length} 場比賽上傳到雲端？\n` +
      '同名選手視為同一人，完全相同的比賽不會重複新增。';
    if (!confirm(text)) return;
    if (await uploadToCloud(d)) toast('上傳完成。確認雲端資料沒問題後，可以刪除這份舊資料。');
  }

  function clearLegacy() {
    if (!confirm('刪除這個瀏覽器裡的舊資料？雲端上的資料不受影響。')) return;
    Store.clearLegacy();
    state.legacy = null;
    toast('已刪除舊資料');
    render({ keepScroll: true });
  }

  async function clearAll() {
    if (!confirm('確定要清空雲端上所有選手和比賽紀錄嗎？')) return;
    if (!confirm('所有人都會看到資料被清空，而且無法復原。建議先匯出備份。\n\n真的要清空嗎？')) return;
    if (await mutate(() => Api.clearAll(), '已清空所有資料')) render();
  }

  // ---------- 事件 ----------

  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (target) {
      if (state.busy) return;
      const id = Number(target.dataset.id);
      const form = target.closest('form');
      switch (target.dataset.action) {
        case 'refresh': refresh(); break;
        case 'delete-match': deleteMatch(id); break;
        case 'add-game': {
          const values = readGameValues(form);
          if (values.length < League.MAX_GAMES) {
            values.push({ a: '', b: '' });
            setGameRows(form, values);
            form.querySelectorAll('.game-row')[values.length - 1].querySelector('input').focus();
          }
          break;
        }
        case 'remove-game': {
          const values = readGameValues(form);
          values.pop();
          setGameRows(form, values);
          break;
        }
        case 'cancel': goBack('#/matches'); break;
        case 'rename-player': renamePlayer(id); break;
        case 'remove-player': removePlayer(id); break;
        case 'restore-player': restorePlayer(id); break;
        case 'approve-account': approveAccount(target.dataset.user); break;
        case 'delete-matches-by': deleteMatchesBy(target.dataset.user); break;
        case 'logout': logout(); break;
        case 'export': exportBackup(state.data, '羽球排名備份'); break;
        case 'export-legacy': exportBackup(state.legacy, '羽球排名舊資料'); break;
        case 'upload-legacy': uploadLegacy(); break;
        case 'clear-legacy': clearLegacy(); break;
        case 'clear-all': clearAll(); break;
        default: break;
      }
      return;
    }
    // 對戰紀錄整列都可以點
    const row = e.target.closest('tr[data-href]');
    if (row && !e.target.closest('a')) location.hash = row.dataset.href;
  });

  document.addEventListener('submit', (e) => {
    const form = e.target;
    const handlers = {
      'match-form': submitMatch,
      'player-form': addPlayer,
      'login-form': submitLogin,
      'signup-form': submitSignup,
      'link-form': submitLink,
    };
    if (handlers[form.id]) {
      e.preventDefault();
      if (!state.busy) handlers[form.id](form);
    }
  });

  document.addEventListener('input', (e) => {
    const form = e.target.closest('form');
    if (!form) return;
    state.formDirty = true;
    if (form.id === 'match-form') updatePreview(form);
    const error = form.querySelector('.form-error') || document.querySelector('#view > .form-error');
    if (error) error.hidden = true;
  });

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'import-file') {
      if (state.busy) {
        t.value = '';
        return;
      }
      importFile(t);
    } else if (t.id === 'f-player') {
      toggleNewName(t.form);
    } else if (t.dataset.roleFor) {
      if (state.busy) {
        const acc = state.adminProfiles && state.adminProfiles.find((x) => x.id === t.dataset.roleFor);
        if (acc) t.value = acc.role;
        return;
      }
      changeRole(t);
    } else if (t.dataset.playerFor) {
      if (state.busy) {
        const acc = state.adminProfiles && state.adminProfiles.find((x) => x.id === t.dataset.playerFor);
        if (acc) t.value = acc.playerId || '';
        return;
      }
      changeAccountPlayer(t);
    }
  });

  backBtn.addEventListener('click', () => goBack());
  window.addEventListener('hashchange', onHashChange);

  // 切回 App 或恢復網路時，自動抓最新資料（別人剛登錄的比賽）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!state.syncedAt || Date.now() - state.syncedAt.getTime() > AUTO_REFRESH_MS) refresh({ background: true });
  });
  window.addEventListener('online', () => refresh({ background: true }));

  // ---------- 啟動 ----------

  async function start() {
    const cache = Store.loadCache();
    if (cache) {
      state.data = cache.data;
      state.syncedAt = cache.savedAt;
      state.loaded = true;
    }
    recompute();
    render();
    if (!Api.isConfigured()) return;
    await initAuth();
    rerender();
    await refresh();
  }

  start();
})();
