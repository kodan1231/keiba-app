// 仮想着順の並び・勝つ見込み・ゴールタイムを、各馬の点から出す(2026-12-22。ES モジュール・依存なし)。
// サーバー(functions/api/_lib/popularity.js の predictFinish)と予想登録画面(prediction.js。その日の傾向で調整した点で計算し直す)が
// この1か所を使う。仕様は docs/design/screens.md「仮想着順」。
//
// scores: 各馬の点(出走馬の並び。高いほど前)
// calc: { winTime: 1着のタイム(秒)| null, km: 距離÷1000,
//         gm: [順位 k(1〜)ごとの [実際の k+1 着と1着の差の平均(1000mあたり), 仮想 k+1 位と仮想1位の点の差の平均] | null],
//         gb, gc: 着差 = gc + gb ×(仮想1位の点−その馬の点)(gm が無いとき), gap: [順位 k(0〜)ごとの着差の平均(1000mあたり)| null](以前の式) }
// → [{ rank: 仮想の着順, win: 勝つ見込み(0〜1), time: 秒 | null }](出走馬の並び)
export const FIN_GM_RATIO_MIN = 0.25;
export const FIN_GM_RATIO_MAX = 3;

export function finishFromScores(scores, calc) {
  const s = scores.map(Number);
  const m = Math.max(...s);
  const e = s.map((v) => Math.exp(v - m));
  const Z = e.reduce((a, b) => a + b, 0);
  const order = s.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => x[1]);
  const km = Number(calc?.km) || 0;
  const winTime = calc?.winTime ?? null;
  const smax = s[order[0]];
  const horses = new Array(s.length);
  let prevGap = 0;
  order.forEach((i, rank) => {
    let gapSec = 0;
    if (rank > 0) {
      const gm = calc?.gm?.[rank] || null;
      if (gm) {
        // 着順ごとの実際の着差の平均 ×(点の差 ÷ その順位の平均の点の差)。前の馬より前には出さない
        const ratio = gm[1] > 0 ? Math.min(FIN_GM_RATIO_MAX, Math.max(FIN_GM_RATIO_MIN, (smax - s[i]) / gm[1])) : 1;
        gapSec = Math.max(prevGap, gm[0] * ratio * km);
      } else if (Number.isFinite(calc?.gb) && Number.isFinite(calc?.gc)) gapSec = Math.max(0, calc.gc + calc.gb * (smax - s[i])) * km;
      else gapSec = (calc?.gap?.[rank] || 0) * km; // 以前の式(gb・gc が無い): 頭数帯×順位の平均
    }
    prevGap = gapSec;
    horses[i] = {
      rank: rank + 1,
      win: Math.round((e[i] / Z) * 1000) / 1000,
      time: winTime === null ? null : Math.round((winTime + gapSec) * 10) / 10,
    };
  });
  return horses;
}

// その日の傾向で調整した点(軸指数・相手指数に足す点 adds)を、仮想着順の点へ当てる(2026-12-22)。
// calc.dax・calc.dpa: 軸指数・相手指数が1増えたときの点の増え方(仮想着順の式は軸指数・相手指数について一次式)
export function tunedFinishScores(calc, adds) {
  const dax = Number(calc?.dax) || 0, dpa = Number(calc?.dpa) || 0;
  return (calc?.s || []).map((v, i) => Number(v) + (Number(adds?.[i]) || 0) * (dax + dpa));
}
