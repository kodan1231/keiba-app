// CSV取り込み(購入履歴)の解析の関数。DB不使用。functions/api/ticket-imports/index.js と tests/ticket-csv.test.mjs が使う。
// 仕様は docs/design/csv-import.md(2026-11-30に index.js から切り出し。中身は変えていない)
export function decodeCsv(buffer) {
  const bytes = new Uint8Array(buffer);
  try { return new TextDecoder("shift_jis").decode(bytes); } catch { return new TextDecoder("utf-8").decode(bytes); }
}
export function parseCsv(text) {
  const rows=[]; let row=[], field="", quoted=false;
  for(let i=0;i<text.length;i++){ const c=text[i], n=text[i+1];
    if(quoted){ if(c==='"'&&n==='"'){field+='"';i++;} else if(c==='"') quoted=false; else field+=c; continue; }
    if(c==='"') quoted=true; else if(c===','){row.push(field);field='';}
    else if(c==='\r'&&n==='\n'){row.push(field);rows.push(row);row=[];field='';i++;}
    else if(c==='\n'||c==='\r'){row.push(field);rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(field.length||row.length){row.push(field);rows.push(row);} return rows.filter(r=>r.some(v=>String(v).trim()!==''));
}
export const clean=v=>String(v??"").replace(/^\uFEFF/,'').trim();
export const normalizeHeader=v=>clean(v).replace(/\s+/g,'').replace(/[（）()]/g,'');
export const findColumn=(headers,candidates)=>{const hs=headers.map(normalizeHeader);for(const c of candidates){const i=hs.indexOf(normalizeHeader(c));if(i>=0)return i;}return -1;};
export const toInt=v=>{const n=Number(String(v??'').replace(/[,\s円]/g,''));return Number.isFinite(n)?Math.trunc(n):0;};
// BOX/ながし等の購入金額列は「単価／合計」の複合表記になることがある(例: "200／3600")。
// この場合は合計(末尾の値)を購入金額として採用する。
export const parseAmount=v=>{const s=clean(v); if(!s) return 0; if(s.includes('／')||s.includes('/')){const parts=s.split(/[／\/]/).map(toInt); return parts[parts.length-1]||0;} return toInt(s);};
export const normalizeTrack=v=>clean(v).replace(/競馬場$/,'');
// races.race_date は YYYY-MM-DD 形式で保存する前提のため、CSVの日付表記を正規化する。
// Club JRA-Net等のCSVでは区切りなしの YYYYMMDD 形式で出力されることがあり、
// そのまま保存すると画面側の new Date() で Invalid Date になる。
export function normalizeDate(v){
  const s=clean(v);
  if(!s) return s;
  let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(m) return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
  m=s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if(m) return `${m[1]}-${m[2]}-${m[3]}`;
  m=s.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/);
  if(m) return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
  m=s.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  if(m) return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
  return s; // 未知の形式はそのまま(手動修正できるよう画面側で確認可能)
}
export const BET_MAP={"単勝":"tan","複勝":"fuku","枠連":"wakuren","馬連":"umaren","馬単":"umatan","ワイド":"wide","三連複":"sanrenpuku","3連複":"sanrenpuku","三連単":"sanrentan","3連単":"sanrentan"};
export function betType(v){const s=clean(v);return BET_MAP[s]||Object.entries(BET_MAP).find(([k])=>s.includes(k))?.[1]||s||'unknown';}
export function ordered(type){return type==='umatan'||type==='sanrentan';}
// 馬番区切り文字はCSVの出力元によって表記ゆれがある(半角ハイフン「-」、
// 全角ハイフン「－」、水平線「―」、ハイフン各種「‐‑–—」など)ため、まとめて許容する。
export function parseNumbers(s){return clean(s).replace(/[()（）]/g,'').split(/\s*(?:→|->|＞|>|,|、|;|；|[\-－―‐‑–—]|\s)\s*/).map(x=>Number(x)).filter(Number.isInteger).filter(n=>n>0);}
export function comboSize(type){return type==='tan'||type==='fuku'?1:type==='wakuren'||type==='umaren'||type==='wide'||type==='umatan'?2:3;}
export function kCombinations(arr,k){
  const out=[]; const combo=[];
  const recurse=(start)=>{ if(combo.length===k){out.push(combo.slice());return;} for(let i=start;i<arr.length;i++){combo.push(arr[i]);recurse(i+1);combo.pop();} };
  recurse(0); return out;
}
export function permutations(arr){
  if(arr.length<=1) return [arr.slice()];
  const out=[];
  for(let i=0;i<arr.length;i++){ const rest=arr.slice(0,i).concat(arr.slice(i+1)); for(const p of permutations(rest)) out.push([arr[i],...p]); }
  return out;
}
export function dedupeCombos(list){
  const seen=new Set(); const out=[];
  for(const c of list){ const key=c.join(','); if(seen.has(key)) continue; seen.add(key); out.push(c); }
  return out;
}
// CSVの「馬／組番」列を実際の買い目(馬番配列)へ展開する。対応パターン:
//   - 単一/複数の明示的な組み合わせ (例: "01―03" / "01―02;03―04")
//   - 全角スラッシュ区切りのフォーメーション(群数が式別の点数と一致): 各群から1頭ずつ選ぶ直積
//   - 全角スラッシュ区切りの軸ながし(群数2・軸+相手群): 相手群から不足分を選んで軸と組み合わせ
//     (「マルチ」等、着順を問わない式別では全順列を生成する)
//   - スラッシュなしのセミコロン区切りのみ(BOX): 全馬番からのC(n,式別の点数)
// 式別の「1着ながし」「2着ながし」「1・2着ながし」等から、軸を置く着順(1始まり)を返す(2026-11-16)。
// 「マルチ」や着の指定が無い式別は null(従来どおり、着順を問わない全順列)。
export function nagashiAxisPositions(betText){
  const s=clean(betText).normalize('NFKC');
  if(/マルチ/.test(s)) return null;
  const m=s.match(/([123])(?:[・･,、]([123]))?着ながし/);
  if(!m) return null;
  return [Number(m[1]),...(m[2]?[Number(m[2])]:[])];
}
export function splitCombinations(text,type,betText=''){
  const raw=clean(text); if(!raw)return [];
  const size=comboSize(type);
  const isOrdered=ordered(type);
  if(size<2) return raw?[[Number(clean(raw).replace(/\D/g,''))]].filter(c=>Number.isInteger(c[0])&&c[0]>0):[];

  if(raw.includes('／')||raw.includes('/')){
    const groups=raw.split(/[／\/]/).map(part=>parseNumbers(part)).filter(g=>g.length>0);
    if(groups.length===size){
      // フォーメーション: 各群から1頭ずつ、同一組み合わせ内で重複しないように選ぶ
      const out=[];
      const recurse=(i,current)=>{
        if(i===groups.length){ out.push(current.slice()); return; }
        for(const n of groups[i]){ if(current.includes(n)) continue; current.push(n); recurse(i+1,current); current.pop(); }
      };
      recurse(0,[]);
      const normalized=isOrdered?out:out.map(c=>c.slice().sort((a,b)=>a-b));
      if(normalized.length) return dedupeCombos(normalized);
    } else if(groups.length===2){
      // 軸(1頭以上)+相手群のながし。相手群から不足分を選んで軸と組み合わせる。
      const [axisGroup,partnerGroup]=groups;
      const need=size-axisGroup.length;
      // 馬単・3連単の着順指定のながし(「3連単1着ながし」等。2026-11-16): 軸は指定の着に固定し、相手だけを並べ替える。
      // 以前はマルチと同じ全順列にしていたため、3連単1着ながし 相手2頭(2点)が6点になり、金額も6等分されていた
      const axisPositions=isOrdered?nagashiAxisPositions(betText):null;
      if(axisPositions&&axisPositions.length===axisGroup.length&&axisPositions.every(p=>p<=size)&&need>0&&need<=partnerGroup.length){
        const out=[];
        for(const pick of kCombinations(partnerGroup,need)){
          if(pick.some(n=>axisGroup.includes(n))) continue;
          for(const perm of permutations(pick)){
            const combo=new Array(size); axisPositions.forEach((p,i)=>{combo[p-1]=axisGroup[i];});
            let j=0; for(let k=0;k<size;k++) if(combo[k]===undefined) combo[k]=perm[j++];
            out.push(combo);
          }
        }
        if(out.length) return dedupeCombos(out);
      }
      if(need>0&&need<=partnerGroup.length){
        const picks=kCombinations(partnerGroup,need);
        let combos=picks.map(p=>[...axisGroup,...p]);
        combos=isOrdered?combos.flatMap(c=>permutations(c)):combos.map(c=>c.slice().sort((a,b)=>a-b));
        if(combos.length) return dedupeCombos(combos);
      }
    }
  }

  // セミコロン区切り: 個々の組み合わせが明示されている場合と、
  // スラッシュなしのBOX(全馬番の羅列)の場合がある。
  const partsSemi=raw.split(/[;；\n]+/).map(clean).filter(Boolean);
  const explicitCombos=[]; const flatNums=[];
  for(const part of partsSemi){
    const nums=parseNumbers(part); if(!nums.length) continue;
    if(nums.length===size){ explicitCombos.push(nums); continue; }
    if(nums.length>size){ for(let i=0;i+size<=nums.length;i+=size) explicitCombos.push(nums.slice(i,i+size)); continue; }
    flatNums.push(...nums);
  }
  if(explicitCombos.length) return explicitCombos;
  if(flatNums.length>=size){
    const uniq=[...new Set(flatNums)];
    let combos=kCombinations(uniq,size);
    combos=isOrdered?combos.flatMap(c=>permutations(c)):combos.map(c=>c.slice().sort((a,b)=>a-b));
    return dedupeCombos(combos);
  }
  return [];
}
export function selectionsFromNums(nums){return nums.map(horse_number=>({horse_number}));}
export function inferFinish(type, nums){return type==='sanrentan'&&nums.length===3?nums:null;}

// 「的中／返還」列は、1行に複数の的中組み合わせがある場合(BOX・ながし等で複数点的中)、
// "的中02―05／的中02―09／的中05―09" のように「的中」を各組み合わせの前に繰り返して
// ／(全角スラッシュ)で連結する。これを的中組み合わせ1件ごとに分解する。
export function splitHitSegments(hitText){
  if(!/^的中/.test(hitText)) return [];
  return hitText.split(/[／\/]/).map(s=>clean(s).replace(/^的中/,'')).map(clean).filter(Boolean);
}
// 「払戻単価」列も的中組み合わせと同じ並び順で／連結される(例: "800／680／650")。
// 100円あたりの払戻額(レート)なので、各組み合わせの購入金額に応じて実際の払戻額を計算する。
export function splitRefundUnits(refundUnitText){
  const s=clean(refundUnitText); if(!s) return [];
  return s.split(/[／\/]/).map(toInt);
}
// 「的中／返還」列の返還の馬番。例: "返還11" → [11]、"的中04―12／返還11" → [11](2026-11-13)
export function splitRefundNumbers(hitText){
  return clean(hitText).split(/[／\/]/).map(clean).filter(s=>/^返還/.test(s)).flatMap(s=>parseNumbers(s.replace(/^返還/,'')));
}
// 買い目ごとの返還額を返す関数(返還でなければ null)。docs/design/csv-import.md「返還」
export function refundedItemsOf(type,items,hitText,returnAmount,totalAmount,perAmount){
  const nums=new Set(splitRefundNumbers(hitText));
  if(!returnAmount&&!nums.size) return ()=>null;
  // 全部返還(返還金額=購入額)、または買い目が1点: 返還金額そのもの
  if(returnAmount>0&&(returnAmount===totalAmount||items.length===1)){
    const each=items.length===1?returnAmount:perAmount;
    return ()=>each;
  }
  // 枠連は馬番から買い目(枠番)を決められない(レース結果の払戻の表 payouts.refunds の再計算に任せる)
  if(type==='wakuren'||!nums.size) return ()=>null;
  return (sel)=>sel.some(n=>nums.has(n))?perAmount:null;
}
// 的中組み合わせごとの払戻額(rate=100円あたりの払戻)を Map<comboKey, rate> として組み立てる。
// 組み合わせ数と払戻単価の数が一致しない場合(想定外の表記ゆれ)は、安全側に倒して
// 空Mapを返し、呼び出し側で従来通りの一括判定にフォールバックする。
export function buildHitRateMap(hitText, refundUnitText, type){
  const segments=splitHitSegments(hitText);
  if(!segments.length) return { map: new Map(), hitCombos: [] };
  const rates=splitRefundUnits(refundUnitText);
  const keyOf=(nums)=>nums.join(type==='sanrentan'?'→':'-');
  const hitCombos=[];
  const map=new Map();
  const sizeOk = rates.length === segments.length;
  segments.forEach((seg,i)=>{
    const nums=parseNumbers(seg);
    const size=comboSize(type);
    if(nums.length!==size) return; // 解析できない断片は無視する
    const combo = ordered(type) ? nums : nums.slice().sort((a,b)=>a-b);
    hitCombos.push(combo);
    if(sizeOk) map.set(keyOf(combo), rates[i]);
  });
  return { map, hitCombos };
}

// races.finish_order (JSON配列, 例: [3,1,7]) の現在値と、今回の行から分かった
// 着順情報(1件のみ的中かつ順序が一意に定まる場合のみ)をマージする。
// sanrentan(3着まで確定)を最も信頼できる情報源として扱い、他の情報で上書きしない。
// tan(1着のみ)・umatan(1・2着)は、まだ何も分かっていない着順スロットのみを埋める。
export function mergeFinishOrder(existingJson, type, hitCombos){
  if(hitCombos.length!==1) return null;
  const combo=hitCombos[0];
  let partial=null, authoritative=false;
  if(type==='sanrentan'&&combo.length===3){ partial=combo; authoritative=true; }
  else if(type==='umatan'&&combo.length===2){ partial=combo; }
  else if(type==='tan'&&combo.length===1){ partial=combo; }
  if(!partial) return null;

  let existing=null;
  try{ const parsed=existingJson?JSON.parse(existingJson):null; if(Array.isArray(parsed)) existing=parsed; }catch{}
  const merged=existing?existing.slice():[];
  let changed=false;
  for(let i=0;i<partial.length;i++){
    if(authoritative || merged[i]===undefined || merged[i]===null){
      if(merged[i]!==partial[i]){ merged[i]=partial[i]; changed=true; }
    }
  }
  return changed?merged:null;
}

// races.payouts (JSON, 例: {"wide":[{"combo":[2,9],"rate":680}, ...]}) へ、
// 今回の行で分かった的中組み合わせごとの払戻レート(100円あたり)をマージする。
// 同じ式別・同じ組み合わせが既にあれば新しい値で上書きし、無ければ追加する。
export function mergePayouts(existingJson, type, hitCombos, hitRateMap){
  if(!hitCombos.length||!hitRateMap.size) return null;
  let payouts={};
  try{ const parsed=existingJson?JSON.parse(existingJson):{}; if(parsed&&typeof parsed==='object') payouts=parsed; }catch{}
  const list=Array.isArray(payouts[type])?payouts[type].slice():[];
  const byKey=new Map(list.map(c=>[JSON.stringify(c.combo),c]));
  let changed=false;
  for(const combo of hitCombos){
    const key=combo.join(type==='sanrentan'?'→':'-');
    if(!hitRateMap.has(key)) continue;
    const rate=hitRateMap.get(key);
    const comboKey=JSON.stringify(combo);
    const current=byKey.get(comboKey);
    if(!current||current.rate!==rate){ byKey.set(comboKey,{combo,rate}); changed=true; }
  }
  if(!changed) return null;
  payouts[type]=Array.from(byKey.values());
  return payouts;
}
