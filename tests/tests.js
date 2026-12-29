/* 用瀏覽器打開 tests/test.html 就會執行 */
(function () {
  'use strict';

  const results = [];
  function test(name, fn) {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (e) {
      results.push({ name, ok: false, message: e.message });
    }
  }
  function eq(actual, expected, label) {
    if (actual !== expected) {
      throw new Error(`${label ? `${label}：` : ''}預期 ${JSON.stringify(expected)}，實際 ${JSON.stringify(actual)}`);
    }
  }
  function near(actual, expected, tolerance, label) {
    if (Math.abs(actual - expected) > (tolerance || 1e-9)) {
      throw new Error(`${label ? `${label}：` : ''}預期約 ${expected}，實際 ${actual}`);
    }
  }
  function ok(condition, label) {
    if (!condition) throw new Error(label || '條件不成立');
  }
  function throws(fn, label) {
    try {
      fn();
    } catch (e) {
      return e;
    }
    throw new Error(label || '預期會丟出錯誤');
  }

  const P = (id, name, archived) => ({ id, name, archived: !!archived, createdAt: '' });
  const M = (id, date, a, b, games) => ({
    id, type: 'singles', date, playerA: a, playerB: b,
    games: games.map(([x, y]) => ({ a: x, b: y })), note: '', createdAt: '',
  });
  const G = (games) => games.map(([a, b]) => ({ a, b }));

  // ---------- Elo ----------

  test('同分選手預期勝率 50%', () => near(Elo.expectedScore(1500, 1500), 0.5));
  test('高 200 分預期勝率約 76%', () => near(Elo.expectedScore(1600, 1400), 0.7597, 1e-4));
  test('比分係數：21-15 為 1.00', () => near(Elo.marginMultiplier(21, 15), 1));
  test('比分係數：21-19 為 0.825', () => near(Elo.marginMultiplier(21, 19), 0.825));
  test('比分係數：21-10 約 1.28', () => near(Elo.marginMultiplier(21, 10), 1.2823, 1e-4));
  test('比分係數：懸殊比分封頂 1.5', () => eq(Elo.marginMultiplier(21, 0), 1.5));
  test('比分係數：勝方總分較少時取最低 0.75', () => eq(Elo.marginMultiplier(47, 59), 0.75));
  test('同分對打 21-15：勝方 +16', () => near(Elo.ratingChange(1500, 1500, true, 1), 16));
  test('贏的人一定加分、輸的人一定扣分', () => {
    ok(Elo.ratingChange(1900, 1300, true, 0.75) > 0, '強者小勝也要加分');
    ok(Elo.ratingChange(1300, 1900, false, 0.75) < 0, '弱者小輸也要扣分');
  });

  test('實際變化取整數', () => {
    eq(Elo.appliedChange(1500, 1500, true, 1), 16);
    eq(Elo.appliedChange(1500, 1500, false, 1), -16);
    eq(Elo.appliedChange(1500, 1500, true, Elo.marginMultiplier(42, 38)), 13);
  });
  test('實力差距極大時，贏方至少 +1、輸方至少 −1', () => {
    eq(Elo.appliedChange(2400, 1000, true, 0.75), 1);
    eq(Elo.appliedChange(1000, 2400, false, 0.75), -1);
  });
  test('勝方與敗方對調（.5 邊界）計算結果完全對稱', () => {
    const m2 = Elo.marginMultiplier(42, 22); // 21-11, 21-11 → 19.5
    eq(Elo.appliedChange(1500, 1500, true, m2), 20);
    eq(Elo.appliedChange(1500, 1500, false, m2), -20);
    const m3 = Elo.marginMultiplier(49, 47); // 21-15, 7-21, 21-11 → 12.5
    eq(Elo.appliedChange(1500, 1500, true, m3), 13);
    eq(Elo.appliedChange(1500, 1500, false, m3), -13);
    const rA = League.compute([P(1, 'A'), P(2, 'B')], [M(1, '2026-11-01', 1, 2, [[21, 11], [21, 11]])]);
    const rB = League.compute([P(1, 'A'), P(2, 'B')], [M(1, '2026-11-01', 2, 1, [[11, 21], [11, 21]])]);
    eq(rA.rating.get(1), rB.rating.get(1), 'A 積分應對稱');
    eq(rA.rating.get(2), rB.rating.get(2), 'B 積分應對稱');
  });

  // ---------- 比分檢查 ----------

  test('2:0 判 A 勝', () => {
    const r = League.evaluateGames(G([[21, 15], [21, 18]]));
    eq(r.ok, true);
    eq(r.winner, 'A');
    eq(r.gamesA, 2);
    eq(r.pointsA, 42);
    eq(r.pointsB, 33);
  });
  test('三局 2:1 判 B 勝', () => {
    const r = League.evaluateGames(G([[21, 19], [15, 21], [18, 21]]));
    eq(r.ok, true);
    eq(r.winner, 'B');
    eq(r.gamesB, 2);
  });
  test('一局制也可以', () => eq(League.evaluateGames(G([[19, 21]])).winner, 'B'));
  test('兩局 1:1 要求第 3 局', () => eq(League.evaluateGames(G([[21, 15], [15, 21]])).errors[0], '目前 1:1，請輸入第 3 局'));
  test('前兩局 2:0 不能有第 3 局', () => eq(League.evaluateGames(G([[21, 15], [21, 15], [21, 15]])).ok, false));
  test('平手不行', () => eq(League.evaluateGames(G([[20, 20]])).ok, false));
  test('沒填完不行', () => eq(League.evaluateGames([{ a: 21, b: null }]).errors[0], '第 1 局比分還沒填完'));
  test('小數、負數不行', () => {
    eq(League.evaluateGames([{ a: 21.5, b: 3 }]).ok, false);
    eq(League.evaluateGames([{ a: -1, b: 21 }]).ok, false);
  });
  test('0 局、4 局不行', () => {
    eq(League.evaluateGames([]).ok, false);
    eq(League.evaluateGames(G([[21, 1], [1, 21], [21, 1], [21, 1]])).ok, false);
  });
  test('21-20 只給警告，不擋', () => {
    const r = League.evaluateGames(G([[21, 20]]));
    eq(r.ok, true);
    eq(r.warnings.length, 1);
  });
  test('延長賽 22-20、30-29、30-28 不警告', () => {
    eq(League.evaluateGames(G([[22, 20]])).warnings.length, 0);
    eq(League.evaluateGames(G([[29, 30]])).warnings.length, 0);
    eq(League.evaluateGames(G([[30, 28]])).warnings.length, 0);
  });
  test('15 分制比分給警告', () => eq(League.evaluateGames(G([[15, 10]])).warnings.length, 1));
  test('23-20 給警告（延長賽要剛好領先 2 分）', () => eq(League.evaluateGames(G([[23, 20]])).warnings.length, 1));

  // ---------- 積分計算 ----------

  const players3 = [P(1, '小明'), P(2, '小華'), P(3, '阿強')];

  test('同分對打 21-15、21-15：勝方 +16、敗方 −16', () => {
    const r = League.compute(players3, [M(10, '2026-11-01', 1, 2, [[21, 15], [21, 15]])]);
    near(r.rating.get(1), 1516);
    near(r.rating.get(2), 1484);
    near(r.rating.get(3), 1500);
  });
  test('積分總和不變', () => {
    const r = League.compute(players3, [
      M(10, '2026-11-01', 1, 2, [[21, 19], [21, 10]]),
      M(11, '2026-11-02', 2, 3, [[21, 5], [12, 21], [21, 19]]),
      M(12, '2026-11-03', 3, 1, [[21, 8], [21, 3]]),
    ]);
    eq(r.rating.get(1) + r.rating.get(2) + r.rating.get(3), 4500);
    for (const v of r.rating.values()) ok(Number.isInteger(v), `積分應為整數：${v}`);
  });
  test('比分越懸殊加越多', () => {
    const close = League.compute(players3, [M(10, '2026-11-01', 1, 2, [[21, 19], [21, 19]])]).rating.get(1);
    const big = League.compute(players3, [M(10, '2026-11-01', 1, 2, [[21, 5], [21, 5]])]).rating.get(1);
    ok(big > close, `懸殊 ${big} 應大於接近 ${close}`);
  });
  test('爆冷門加分較多', () => {
    // 先讓 1 號變強，再比較 2 號贏 1 號、2 號贏 3 號
    const base = [M(10, '2026-11-01', 1, 3, [[21, 15], [21, 15]]), M(11, '2026-11-02', 1, 3, [[21, 15], [21, 15]])];
    const upset = League.compute(players3, base.concat([M(12, '2026-11-03', 2, 1, [[21, 15], [21, 15]])])).byMatch.get(12);
    const normal = League.compute(players3, [M(12, '2026-11-03', 2, 1, [[21, 15], [21, 15]])]).byMatch.get(12);
    ok(upset.after.A - upset.before.A > normal.after.A - normal.before.A);
  });
  test('補登較早日期的比賽，會依日期順序重算', () => {
    const late = M(20, '2026-11-20', 1, 2, [[21, 15], [21, 15]]);
    const early = M(21, '2026-11-10', 2, 3, [[21, 10], [21, 10]]);
    const r1 = League.compute(players3, [late, early]);
    const r2 = League.compute(players3, [early, late]);
    for (const id of [1, 2, 3]) near(r1.rating.get(id), r2.rating.get(id));
    near(r1.byMatch.get(21).before.A, 1500, 1e-9, '較早的那場應該是第一場');
  });
  test('同一天依登錄順序（編號）計算', () => {
    const r = League.compute(players3, [
      M(31, '2026-11-01', 1, 3, [[21, 15]]),
      M(30, '2026-11-01', 1, 2, [[21, 15]]),
    ]);
    near(r.byMatch.get(30).before.A, 1500);
    ok(r.byMatch.get(31).before.A > 1500, '編號 31 應在 30 之後');
  });
  test('資料有問題的比賽會被略過', () => {
    const r = League.compute(players3, [
      M(40, '2026-11-01', 1, 99, [[21, 15]]),
      M(41, '2026-11-01', 1, 1, [[21, 15]]),
      M(42, '2026-11-01', 1, 2, [[21, 21]]),
    ]);
    eq(r.byMatch.size, 0);
    near(r.rating.get(1), 1500);
  });
  test('封存選手的比賽仍然計入對手積分', () => {
    const r = League.compute([P(1, '小明'), P(2, '小華', true)], [M(50, '2026-11-01', 1, 2, [[21, 15]])]);
    near(r.rating.get(1), 1516);
  });
  test('個人統計：勝敗、局數、得失分、最高積分', () => {
    const r = League.compute(players3, [
      M(60, '2026-11-01', 1, 2, [[21, 15], [21, 15]]),
      M(61, '2026-11-02', 2, 1, [[21, 19], [19, 21], [21, 17]]),
    ]);
    const s = r.stats.get(1);
    eq(s.played, 2);
    eq(s.wins, 1);
    eq(s.losses, 1);
    eq(s.gamesWon, 3);
    eq(s.gamesLost, 2);
    eq(s.pointsWon, 42 + 19 + 21 + 17);
    eq(s.pointsLost, 30 + 21 + 19 + 21);
    near(s.peak, 1516);
    eq(s.history.length, 2);
    eq(s.history[1].opponentId, 2);
  });

  // ---------- 排名與對戰 ----------

  test('依積分排序，四捨五入後同分同名次', () => {
    const players = [P(1, 'A'), P(2, 'B'), P(3, 'C'), P(4, 'D')];
    const stats = new Map(players.map((p) => [p.id, { played: 1, wins: 0 }]));
    const rating = new Map([[1, 1520], [2, 1511.6], [3, 1512.4], [4, 1490]]);
    const { ranked } = League.ranking(players, { rating, stats });
    eq(ranked.map((r) => r.player.id).join(','), '1,3,2,4');
    eq(ranked.map((r) => r.rank).join(','), '1,2,2,4');
  });
  test('沒出賽、封存的選手不列入排名', () => {
    const players = [P(1, '小明'), P(2, '小華'), P(3, '阿強'), P(4, '封存', true)];
    const r = League.compute(players, [M(70, '2026-11-01', 1, 4, [[21, 15]])]);
    const { ranked, unranked } = League.ranking(players, r);
    eq(ranked.map((x) => x.player.id).join(','), '1');
    eq(unranked.map((p) => p.id).join(','), '2,3');
  });
  test('對戰紀錄', () => {
    const matches = [
      M(80, '2026-11-01', 1, 2, [[21, 15]]),
      M(81, '2026-11-02', 2, 1, [[21, 18]]),
      M(82, '2026-11-03', 1, 2, [[21, 19]]),
      M(83, '2026-11-04', 3, 1, [[10, 21]]),
    ];
    const r = League.compute(players3, matches);
    const h = League.headToHead(1, matches, r);
    eq(h.length, 2);
    eq(h[0].opponentId, 2);
    eq(h[0].played, 3);
    eq(h[0].wins, 2);
    eq(h[0].losses, 1);
    eq(h[0].pointsFor, 21 + 18 + 21);
    eq(h[0].pointsAgainst, 15 + 21 + 19);
    eq(h[1].opponentId, 3);
    eq(h[1].wins, 1);
  });
  test('連勝計算', () => {
    eq(League.streak([]), null);
    const s = League.streak([{ won: false }, { won: true }, { won: true }, { won: true }]);
    eq(s.won, true);
    eq(s.count, 3);
  });

  // ---------- 備份檔 ----------

  const sample = {
    version: 1,
    nextId: 4,
    players: [P(1, '小明'), P(2, '小華')],
    matches: [M(3, '2026-11-01', 1, 2, [[21, 15], [21, 18]])],
  };

  test('匯出再匯入資料一致', () => {
    const back = Store.parseBackup(JSON.stringify(sample));
    eq(JSON.stringify(back), JSON.stringify(sample));
  });
  test('nextId 太小會自動修正', () => {
    const back = Store.normalize({ ...sample, nextId: 1 });
    eq(back.nextId, 4);
  });
  test('匯出備份會去掉雲端專用的欄位', () => {
    const cloud = {
      players: [P(5, '小明'), P(6, '小華')],
      matches: [{ ...M(9, '2026-11-01', 5, 6, [[21, 15]]), createdBy: 'user-1', updatedAt: null }],
    };
    const b = Store.toBackup(cloud);
    eq(b.version, 1);
    eq(b.nextId, 10);
    eq('createdBy' in b.matches[0], false);
    eq(JSON.stringify(Store.parseBackup(JSON.stringify(b))), JSON.stringify(b));
  });
  test('格式錯誤的備份會被拒絕', () => {
    throws(() => Store.parseBackup('不是 JSON'), '非 JSON');
    throws(() => Store.normalize({ ...sample, version: 2 }), '版本不對');
    throws(() => Store.normalize({ version: 1, players: [] }), '缺少比賽');
    throws(() => Store.normalize({ ...sample, players: [P(1, '小明'), P(1, '重複')] }), '選手編號重複');
    throws(() => Store.normalize({ ...sample, players: [P(1, '  ')] }), '空白名字');
    throws(() => Store.normalize({ ...sample, matches: [M(3, '2026-11-01', 1, 9, [[21, 15]])] }), '不存在的選手');
    throws(() => Store.normalize({ ...sample, matches: [M(3, '2026/11/01', 1, 2, [[21, 15]])] }), '日期格式');
    throws(() => Store.normalize({ ...sample, matches: [M(3, '2026-11-01', 1, 2, [[21, 21]])] }), '比分平手');
  });

  // ---------- 顯示結果 ----------

  const failed = results.filter((r) => !r.ok);
  document.title = failed.length ? `FAIL ${failed.length}/${results.length}` : `PASS ${results.length}`;
  const summary = document.getElementById('summary');
  summary.textContent = failed.length
    ? `✗ ${failed.length} 項失敗（共 ${results.length} 項）`
    : `✓ 全部 ${results.length} 項通過`;
  summary.className = failed.length ? 'fail' : 'pass';
  const list = document.getElementById('results');
  for (const r of results) {
    const li = document.createElement('li');
    li.className = r.ok ? 'pass' : 'fail';
    li.textContent = `${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : ` — ${r.message}`}`;
    list.appendChild(li);
  }
})();
