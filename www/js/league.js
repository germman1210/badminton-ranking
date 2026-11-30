/* 聯賽邏輯：比分檢查、依比賽重算積分、排名與對戰統計（純函式） */
(function (root) {
  'use strict';

  const Elo = root.Elo;
  const MAX_GAMES = 3;
  const MAX_POINTS = 99;

  /** 是否符合 21 分制（21 分、平分後領先 2 分、30 分封頂） */
  function isStandardGame(winnerPoints, loserPoints) {
    const w = winnerPoints;
    const l = loserPoints;
    if (w === 21) return l <= 19;
    if (w >= 22 && w <= 29) return w - l === 2;
    if (w === 30) return l === 28 || l === 29;
    return false;
  }

  /**
   * 檢查一場比賽的比分並判斷勝方。
   * games: [{ a, b }, ...]，1～3 局，三戰兩勝
   * 回傳 { ok, errors, warnings, winner: 'A'|'B'|null, gamesA, gamesB, pointsA, pointsB }
   * errors 會擋住儲存；warnings（不符合 21 分制）只提醒。
   */
  function evaluateGames(games) {
    const errors = [];
    const warnings = [];
    let gamesA = 0;
    let gamesB = 0;
    let pointsA = 0;
    let pointsB = 0;

    if (!Array.isArray(games) || games.length < 1 || games.length > MAX_GAMES) {
      errors.push('請輸入 1～3 局比分');
    } else {
      games.forEach((g, i) => {
        const n = i + 1;
        const a = g ? g.a : null;
        const b = g ? g.b : null;
        if (a === null || a === undefined || b === null || b === undefined) {
          errors.push(`第 ${n} 局比分還沒填完`);
          return;
        }
        if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > MAX_POINTS || b > MAX_POINTS) {
          errors.push(`第 ${n} 局比分要是 0～${MAX_POINTS} 的整數`);
          return;
        }
        if (a === b) {
          errors.push(`第 ${n} 局不能平手（${a}-${b}）`);
          return;
        }
        pointsA += a;
        pointsB += b;
        if (a > b) gamesA++;
        else gamesB++;
        if (!isStandardGame(Math.max(a, b), Math.min(a, b))) {
          warnings.push(`第 ${n} 局 ${a}-${b} 不是標準的 21 分制比分`);
        }
      });

      if (errors.length === 0) {
        if (games.length === 2 && gamesA === 1) {
          errors.push('目前 1:1，請輸入第 3 局');
        }
        if (games.length === 3) {
          const firstA = games[0].a > games[0].b;
          const secondA = games[1].a > games[1].b;
          if (firstA === secondA) errors.push('前兩局已經分出勝負，不需要第 3 局');
        }
      }
    }

    const ok = errors.length === 0;
    return {
      ok,
      errors,
      warnings,
      winner: ok ? (gamesA > gamesB ? 'A' : 'B') : null,
      gamesA,
      gamesB,
      pointsA,
      pointsB,
    };
  }

  /** 依時間先後排序：先比日期，同一天依登錄順序（編號） */
  function sortMatches(matches) {
    return matches.slice().sort((x, y) => {
      if (x.date !== y.date) return x.date < y.date ? -1 : 1;
      return x.id - y.id;
    });
  }

  function emptyStats() {
    return {
      played: 0,
      wins: 0,
      losses: 0,
      gamesWon: 0,
      gamesLost: 0,
      pointsWon: 0,
      pointsLost: 0,
      peak: Elo.INITIAL_RATING,
      history: [], // 依時間先後：{ matchId, date, opponentId, won, before, after }
    };
  }

  function recordMatch(stats, match, side, info) {
    const mine = side === 'A';
    const won = info.winner === side;
    const after = info.after[side];
    stats.played++;
    if (won) stats.wins++;
    else stats.losses++;
    stats.gamesWon += mine ? info.gamesA : info.gamesB;
    stats.gamesLost += mine ? info.gamesB : info.gamesA;
    stats.pointsWon += mine ? info.pointsA : info.pointsB;
    stats.pointsLost += mine ? info.pointsB : info.pointsA;
    stats.peak = Math.max(stats.peak, after);
    stats.history.push({
      matchId: match.id,
      date: match.date,
      opponentId: mine ? match.playerB : match.playerA,
      won,
      before: info.before[side],
      after,
    });
  }

  /**
   * 從頭依時間順序重算所有積分。
   * 積分不另外儲存，所以補登舊比賽、刪除比賽後結果一定一致。
   * 回傳 { rating: Map(選手id → 積分), stats: Map(選手id → 統計), byMatch: Map(比賽id → 該場結果) }
   */
  function compute(players, matches) {
    const rating = new Map();
    const stats = new Map();
    const byMatch = new Map();

    for (const p of players) {
      rating.set(p.id, Elo.INITIAL_RATING);
      stats.set(p.id, emptyStats());
    }

    for (const m of sortMatches(matches)) {
      if (m.playerA === m.playerB || !rating.has(m.playerA) || !rating.has(m.playerB)) continue;
      const ev = evaluateGames(m.games);
      if (!ev.ok) continue;

      const ra = rating.get(m.playerA);
      const rb = rating.get(m.playerB);
      const aWon = ev.winner === 'A';
      const multiplier = aWon
        ? Elo.marginMultiplier(ev.pointsA, ev.pointsB)
        : Elo.marginMultiplier(ev.pointsB, ev.pointsA);
      const delta = Elo.appliedChange(ra, rb, aWon, multiplier);

      const info = {
        ...ev,
        multiplier,
        expectedA: Elo.expectedScore(ra, rb),
        before: { A: ra, B: rb },
        after: { A: ra + delta, B: rb - delta },
      };
      rating.set(m.playerA, info.after.A);
      rating.set(m.playerB, info.after.B);
      byMatch.set(m.id, info);
      recordMatch(stats.get(m.playerA), m, 'A', info);
      recordMatch(stats.get(m.playerB), m, 'B', info);
    }

    return { rating, stats, byMatch };
  }

  /**
   * 排行榜：只列沒封存、至少打過一場的選手。
   * 名次以顯示的整數積分為準，同分同名次（1, 2, 2, 4）。
   */
  function ranking(players, result) {
    const active = players.filter((p) => !p.archived);
    const ranked = active
      .filter((p) => result.stats.get(p.id).played > 0)
      .map((p) => ({ player: p, rating: result.rating.get(p.id), stats: result.stats.get(p.id), rank: 0 }))
      .sort((x, y) =>
        y.rating - x.rating ||
        y.stats.wins - x.stats.wins ||
        x.player.name.localeCompare(y.player.name, 'zh-Hant'));

    ranked.forEach((r, i) => {
      const prev = ranked[i - 1];
      r.rank = prev && Math.round(prev.rating) === Math.round(r.rating) ? prev.rank : i + 1;
    });

    const unranked = active.filter((p) => result.stats.get(p.id).played === 0);
    return { ranked, unranked };
  }

  /** 某位選手對每位對手的戰績，場數多的排前面 */
  function headToHead(playerId, matches, result) {
    const byOpponent = new Map();
    for (const m of matches) {
      const info = result.byMatch.get(m.id);
      if (!info) continue;
      let side;
      if (m.playerA === playerId) side = 'A';
      else if (m.playerB === playerId) side = 'B';
      else continue;

      const opponentId = side === 'A' ? m.playerB : m.playerA;
      const row = byOpponent.get(opponentId) ||
        { opponentId, played: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0, lastDate: '' };
      row.played++;
      if (info.winner === side) row.wins++;
      else row.losses++;
      row.pointsFor += side === 'A' ? info.pointsA : info.pointsB;
      row.pointsAgainst += side === 'A' ? info.pointsB : info.pointsA;
      if (m.date > row.lastDate) row.lastDate = m.date;
      byOpponent.set(opponentId, row);
    }
    return [...byOpponent.values()].sort((x, y) =>
      y.played - x.played || (x.lastDate < y.lastDate ? 1 : x.lastDate > y.lastDate ? -1 : 0));
  }

  /** 目前連勝/連敗：{ won, count }，沒比賽回傳 null */
  function streak(history) {
    if (!history.length) return null;
    const won = history[history.length - 1].won;
    let count = 0;
    for (let i = history.length - 1; i >= 0 && history[i].won === won; i--) count++;
    return { won, count };
  }

  root.League = {
    MAX_GAMES,
    isStandardGame,
    evaluateGames,
    sortMatches,
    compute,
    ranking,
    headToHead,
    streak,
  };
})(globalThis);
