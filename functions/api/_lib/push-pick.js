// 中央の「推」(2027-01-01 ユーザー要望「推は1日1競馬場あたり1、2レース、かつおすすめの買い目で90%くらいは当たるレース」・仕様確認済み。
// docs/design/screens.md「中央の推は1日1競馬場で最大2レース」)。
// 仮想着順の点から「ワイド 仮想1〜4位BOXが当たる(1〜4位のうち2頭以上が3着以内に来る)見込み」を出し、競馬場×日ごとに見込みの高い順で最大 PUSH_MAX レースを選ぶ。
// 見込みが PUSH_MIN 未満のレースと非推奨の組(実際の購入の回収率が80%未満)は選ばない(0レースの日もある)。
// 買い目は「馬連 仮想1位→仮想2〜4位」(public/bet-advice.js の ADVICE_PUSH_KIND。同じ日にワイドBOXから変更。選び方の物差しはワイドBOXのまま)。
// 式は夜間の計算(scripts/pace-nightly.mjs 2a)が作り、おすすめの買い目の表(app_settings の bet_advice)の push に入れる。
// 見込みは目印と一緒に race_signals の列 push_p に保存する(@STEP: race_signals_push)。地方は今までどおり(組の回収率)。DB は使わない
export const PUSH_MAX = 2;
export const PUSH_MIN = 0.8;
const MIN_ROWS = 300; // これより少なければ式を作らない
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const dot = (w, f) => f.reduce((s, v, i) => s + v * w[i], 0);

// scores: 仮想着順の点(predictFinish の calc.s。全頭)→ 式の材料 [1, 頭数/10, 上位3頭の勝つ見込みの合計] | null
export function pushFeaturesOf(scores) {
  if (!Array.isArray(scores) || scores.length < 5 || !scores.every(Number.isFinite)) return null;
  const top = Math.max(...scores);
  const ex = scores.map((s) => Math.exp(s - top));
  const sum = ex.reduce((a, b) => a + b, 0);
  return [1, scores.length / 10, [...ex].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0) / sum];
}

// rows: [{ f: pushFeaturesOf の戻り値, hit: 当たったか }] → 式の重み | null(ロジスティック回帰。ニュートン法・弱い正則化)
export function fitPushModel(rows) {
  if (!Array.isArray(rows) || rows.length < MIN_ROWS) return null;
  const n = rows[0].f.length;
  let w = Array(n).fill(0);
  for (let it = 0; it < 25; it++) {
    const A = Array.from({ length: n }, (_, i) => [...Array.from({ length: n }, (_, j) => (i === j ? (i ? 1 : 1e-6) : 0)), i ? -w[i] : 0]);
    for (const { f, hit } of rows) {
      const q = sigmoid(dot(w, f)), e = (hit ? 1 : 0) - q;
      for (let i = 0; i < n; i++) {
        A[i][n] += e * f[i];
        for (let j = 0; j < n; j++) A[i][j] += q * (1 - q) * f[i] * f[j];
      }
    }
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
      [A[i], A[p]] = [A[p], A[i]];
      for (let k = 0; k < n; k++) {
        if (k === i) continue;
        const m = A[k][i] / A[i][i];
        for (let j = i; j <= n; j++) A[k][j] -= m * A[i][j];
      }
    }
    w = w.map((v, i) => v + A[i][n] / A[i][i]);
  }
  return w.every(Number.isFinite) ? w.map((v) => Math.round(v * 1e6) / 1e6) : null;
}

// 1レースの見込み(0〜1。小数4桁)。model: { w }。式が無ければ null、式はあるが出せないレースは 0(計算し直しを繰り返さないため)
export function pushProbOf(model, scores) {
  if (!Array.isArray(model?.w)) return null;
  const f = pushFeaturesOf(scores);
  return f && f.length === model.w.length ? Math.round(sigmoid(dot(model.w, f)) * 1e4) / 1e4 : 0;
}

// rows: 中央のレース [{ id, day: 日と競馬場のキー, p: 見込み, ng: 非推奨の組か, ready: 計算し終えているか }] → 推のレースの id(Set)。
// 同じ日・競馬場に計算待ちが1つでもあれば、その競馬場はまだ選ばない(計算が進むたびに推が移らないように)
export function choosePushes(rows) {
  const days = new Map();
  for (const r of rows || []) { if (!days.has(r.day)) days.set(r.day, []); days.get(r.day).push(r); }
  const out = new Set();
  for (const list of days.values()) {
    if (list.some((r) => r.ready === false)) continue;
    list.filter((r) => !r.ng && Number(r.p) >= PUSH_MIN).sort((a, b) => b.p - a.p || a.id - b.id).slice(0, PUSH_MAX).forEach((r) => out.add(r.id));
  }
  return out;
}

// 夜間の計算: 中央のレースの行から式と成績を作る。rows: [{ id, date, day, f, hit: 選び方の物差しが当たったか, ret: 推の買い目の購入1円あたりの払戻, ng }]
// → { w, races, check } | null。check は、月ごとにその月より前だけで式を作って選んだときの成績(recent は後ろ半分の日付)
export function buildPushModel(rows) {
  const list = [...(rows || [])].filter((r) => r.f).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const w = fitPushModel(list);
  if (!w) return null;
  const got = [];
  const days = new Set();
  for (const ym of [...new Set(list.map((r) => r.date.slice(0, 7)))]) {
    const m = fitPushModel(list.filter((r) => r.date.slice(0, 7) < ym));
    if (!m) continue;
    const month = list.filter((r) => r.date.slice(0, 7) === ym);
    month.forEach((r) => days.add(r.day));
    const ids = choosePushes(month.map((r) => ({ id: r.id, day: r.day, ng: r.ng, p: sigmoid(dot(m, r.f)) })));
    got.push(...month.filter((r) => ids.has(r.id)));
  }
  const pct = (l, v) => (l.length ? Math.round((l.reduce((s, r) => s + v(r), 0) / l.length) * 1000) / 10 : null);
  const ret = (l) => pct(l, (r) => r.ret);
  const half = Math.floor(got.length / 2);
  return { w, races: list.length, check: { races: got.length, days: days.size, hit: pct(got, (r) => (r.ret > 0 ? 1 : 0)), ret: ret(got), a: ret(got.slice(0, half)), b: ret(got.slice(half)), x3: pct(got, (r) => (r.ret >= 3 ? 1 : 0)) } };
}
