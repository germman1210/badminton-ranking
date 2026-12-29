/* Elo 積分計算（純函式：不碰畫面、不碰儲存） */
(function (root) {
  'use strict';

  const INITIAL_RATING = 1500;
  const K = 32;

  // 比分係數：0.75（極接近）～ 1.5（非常懸殊）
  const MULT_MIN = 0.75;
  const MULT_MAX = 1.5;
  const MULT_SLOPE = 1.5;

  /** A 對 B 的預期勝率（0～1） */
  function expectedScore(ratingA, ratingB) {
    return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  }

  /**
   * 比分係數：看勝方與敗方「全場總得分」的差距。
   *   差距比例 = (勝方總分 − 敗方總分) / 雙方總分，小於 0 視為 0
   *   係數     = 0.75 + 1.5 × 差距比例，最多 1.5
   * 例：21-19 → 0.83、21-15 → 1.00、21-10 → 1.28、21-5 → 1.50
   * 三局大戰時勝方總分可能比較少，這時取最低的 0.75。
   */
  function marginMultiplier(winnerPoints, loserPoints) {
    const total = winnerPoints + loserPoints;
    if (!(total > 0)) return 1;
    const margin = Math.max(0, (winnerPoints - loserPoints) / total);
    return Math.min(MULT_MAX, MULT_MIN + MULT_SLOPE * margin);
  }

  /**
   * 一場比賽後 A 的積分變化（B 的變化剛好是它的負值）。
   * 變化 = K × 比分係數 × (實際結果 − 預期勝率)
   * 利用 1 − E(A, B) = E(B, A)，讓 A 勝與 B 勝在浮點運算上完全對稱；
   * 因為比分係數一定大於 0，贏的人一定加分、輸的人一定扣分。
   */
  function ratingChange(ratingA, ratingB, aWon, multiplier) {
    return aWon
      ? K * multiplier * expectedScore(ratingB, ratingA)
      : -K * multiplier * expectedScore(ratingA, ratingB);
  }

  /**
   * 實際套用到積分的整數變化（A 的變化，B 為負值）。
   * 對絕對值四捨五入再帶正負號，避免 Math.round(-x.5) 與 Math.round(+x.5) 不對稱，
   * 確保無論由勝方或敗方登錄、雙方加減的分數與結果完全一致；
   * 實力差距極大時也保證贏方至少 +1、輸方至少 −1。
   */
  function appliedChange(ratingA, ratingB, aWon, multiplier) {
    const mag = Math.max(1, Math.round(Math.abs(ratingChange(ratingA, ratingB, aWon, multiplier))));
    return aWon ? mag : -mag;
  }

  root.Elo = {
    INITIAL_RATING,
    K,
    MULT_MIN,
    MULT_MAX,
    expectedScore,
    marginMultiplier,
    ratingChange,
    appliedChange,
  };
})(globalThis);
