/* 本機儲存：備份檔檢查、離線快取、舊版（只存在瀏覽器）資料的讀取 */
(function (root) {
  'use strict';

  const LEGACY_KEY = 'badminton-ranking-v1'; // 網頁版第一版把資料存在這裡
  const CACHE_KEY = 'badminton-ranking-cache-v1'; // 雲端資料的離線快取
  const VERSION = 1;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function emptyData() {
    return { version: VERSION, nextId: 1, players: [], matches: [] };
  }

  /** 檢查並整理備份資料。格式不對就丟出錯誤，訊息可以直接給使用者看。 */
  function normalize(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('檔案內容不是羽球排名的備份');
    if (obj.version !== VERSION) throw new Error('不支援這個備份檔的版本');
    if (!Array.isArray(obj.players) || !Array.isArray(obj.matches)) throw new Error('備份檔缺少選手或比賽資料');

    const playerIds = new Set();
    const players = obj.players.map((p, i) => {
      if (!p || !Number.isInteger(p.id) || p.id < 1 || typeof p.name !== 'string' || !p.name.trim()) {
        throw new Error(`第 ${i + 1} 位選手的資料不正確`);
      }
      if (playerIds.has(p.id)) throw new Error('選手編號重複');
      playerIds.add(p.id);
      return {
        id: p.id,
        name: p.name.trim().slice(0, 20),
        archived: p.archived === true,
        createdAt: typeof p.createdAt === 'string' ? p.createdAt : '',
      };
    });

    const matchIds = new Set();
    const matches = obj.matches.map((m, i) => {
      const where = `第 ${i + 1} 場比賽`;
      if (!m || !Number.isInteger(m.id) || m.id < 1 || matchIds.has(m.id)) throw new Error(`${where}的編號不正確`);
      matchIds.add(m.id);
      if (typeof m.date !== 'string' || !DATE_RE.test(m.date)) throw new Error(`${where}的日期不正確`);
      if (!playerIds.has(m.playerA) || !playerIds.has(m.playerB) || m.playerA === m.playerB) {
        throw new Error(`${where}的選手不正確`);
      }
      const games = Array.isArray(m.games) ? m.games.map((g) => ({ a: g ? g.a : null, b: g ? g.b : null })) : [];
      if (!root.League.evaluateGames(games).ok) throw new Error(`${where}的比分不正確`);
      return {
        id: m.id,
        type: 'singles',
        date: m.date,
        playerA: m.playerA,
        playerB: m.playerB,
        games,
        note: typeof m.note === 'string' ? m.note.slice(0, 200) : '',
        createdAt: typeof m.createdAt === 'string' ? m.createdAt : '',
      };
    });

    let maxId = 0;
    for (const p of players) maxId = Math.max(maxId, p.id);
    for (const m of matches) maxId = Math.max(maxId, m.id);
    const nextId = Number.isInteger(obj.nextId) && obj.nextId > maxId ? obj.nextId : maxId + 1;

    return { version: VERSION, nextId, players, matches };
  }

  /** 解析備份檔文字 */
  function parseBackup(text) {
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      throw new Error('檔案不是有效的 JSON');
    }
    return normalize(obj);
  }

  /** 把目前的資料轉成備份檔格式 */
  function toBackup(data) {
    return normalize({ version: VERSION, players: data.players, matches: data.matches });
  }

  function readJson(key) {
    try {
      const raw = root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  /** 舊版網頁存在瀏覽器裡的資料（沒有或讀不出來就回傳 null） */
  function loadLegacy() {
    const obj = readJson(LEGACY_KEY);
    if (!obj) return null;
    try {
      const data = normalize(obj);
      return data.players.length || data.matches.length ? data : null;
    } catch (e) {
      return null;
    }
  }

  /** 離線快取：上次從雲端載入的資料 */
  function loadCache() {
    const obj = readJson(CACHE_KEY);
    if (!obj || !obj.data || !Array.isArray(obj.data.players) || !Array.isArray(obj.data.matches)) return null;
    return { data: obj.data, savedAt: obj.savedAt ? new Date(obj.savedAt) : null };
  }

  function saveCache(data) {
    try {
      root.localStorage.setItem(CACHE_KEY, JSON.stringify({ data, savedAt: new Date().toISOString() }));
    } catch (e) {
      /* 快取存不下也沒關係，下次再從雲端讀 */
    }
  }

  function clearLegacy() {
    try {
      root.localStorage.removeItem(LEGACY_KEY);
    } catch (e) {
      /* 無法存取就算了 */
    }
  }

  root.Store = { VERSION, emptyData, normalize, parseBackup, toBackup, loadLegacy, clearLegacy, loadCache, saveCache };
})(globalThis);
