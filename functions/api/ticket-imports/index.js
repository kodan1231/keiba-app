import { getRaceIndex, backfillHorseNamesForRace, loadGradedRaceMapCached, classifyRace, runBatchInChunks, ticketViewEtag, notModifiedResponse, jsonWithEtag } from "../_shared.js";
import { isTicketMonth, monthCondition, currentMonthKey, monthResponse } from "../_lib/ticket-view-version.js";
import { decodeCsv, parseCsv, clean, findColumn, toInt, parseAmount, normalizeTrack, normalizeDate, betType, splitCombinations, selectionsFromNums, inferFinish, refundedItemsOf, buildHitRateMap, mergeFinishOrder, mergePayouts } from "../_lib/ticket-csv.js";


export async function onRequestPost(context){
  try{
    const form=await context.request.formData(); const file=form.get('file');
    if(!file||typeof file.arrayBuffer!=='function') return Response.json({ok:false,error:'CSVファイルが指定されていません。'},{status:400});
    const rows=parseCsv(decodeCsv(await file.arrayBuffer())); if(rows.length<2)return Response.json({ok:false,error:'CSVにデータ行がありません。'},{status:400});
    const headers=rows[0], dataRows=rows.slice(1);
    const cols={
      raceDate:findColumn(headers,['日付','購入日','開催日']), receipt:findColumn(headers,['受付番号']), sequence:findColumn(headers,['通番']), venue:findColumn(headers,['場名','競馬場']), raceNumber:findColumn(headers,['レース','レース番号']), raceName:findColumn(headers,['レース名']), betType:findColumn(headers,['式別','式別名称']), combination:findColumn(headers,['馬／組番','馬/組番','馬組番','組番','買い目']), purchaseAmount:findColumn(headers,['購入金額','購入額']), hit:findColumn(headers,['的中／返還','的中/返還','的中']), refundUnit:findColumn(headers,['払戻単価']), refundAmount:findColumn(headers,['払戻金額','払戻']), returnAmount:findColumn(headers,['返還金額','返還']), hitCombination:findColumn(headers,['的中買い目','的中組合せ','的中組み合わせ'])
    };
    const db=context.env.DB; if(!db)return Response.json({ok:false,error:'D1 binding が見つかりません。'},{status:500});
    const userId=context.data.userId;
    let imported=0, skipped=0, conflicted=0;
    // imported_ticket_groups の一意制約(uq_imported_group_source_key)は user_id を
    // 含まない設計(docs/design/csv-import.md「CSV取込の仕様」参照。同じJRA-Netアカウントを複数
    // ユーザーが共有する想定をしていないため通常は起こらない)。万が一group_keyが
    // 別ユーザーの既存データと衝突した場合、該当行だけをスキップしてconflictedとして
    // 数え、他の行の取込は継続する。
    const conflicts=[];

    // CSVの行ごとに個別クエリを発行すると、行数の多いCSVでCloudflare Workersの
    // サブリクエスト数上限(1リクエストあたりのD1呼び出し数)に抵触する
    // (「Too many API requests by single Worker invocation」エラー)。
    // 既存チェックはリクエスト開始時に1回だけ取得してメモリ上で照合し、同一レースへの
    // 参照は初回のみDBに問い合わせてキャッシュし、重複候補検出は全行の取込完了後に
    // 1回だけ行う方式で、1リクエストあたりのクエリ回数を抑える。
    // 複数ユーザー対応により、既存チェック・重複候補検出はいずれもログインユーザー
    // 自身のデータのみを対象にする(他ユーザーのCSVとは重複判定しない)。
    // 2026-10-27: 既存チェックは、このCSVに出てくる日付の分だけ読む(索引 idx_imported_tickets_race_date で絞る。
    // user_id の索引を選ぶとそのユーザーの全件を読むので +user_id で外す。一意の索引は受付番号のある行だけの部分索引で使えない)。
    // 以前はそのユーザーの全件(約2,800行。使い込むほど増える)を取込のたびに読み、元のCSVの文字列も全部持ってきていた
    // (2026-10-26 に CSV 取込が CPU 時間の上限を超えて3回失敗した)。日付は1つのCSVで数十日程度だが上限は無いので80件ずつ(+2バインド)
    const csvDates=[...new Set(dataRows.map(row=>cols.raceDate>=0?normalizeDate(row[cols.raceDate]):''))];
    const existingRows=[];
    for(let i=0;i<csvDates.length;i+=80){
      const part=csvDates.slice(i,i+80);
      existingRows.push(...((await db.prepare(`SELECT race_date, receipt_number, sequence_number, CASE WHEN receipt_number IS NULL OR receipt_number='' THEN raw_csv END AS raw_csv FROM imported_tickets WHERE source=? AND +user_id=? AND race_date IN (${part.map(()=>'?').join(',')})`).bind('club_jra_net',userId,...part).all()).results||[]));
    }
    const existingKeyed=new Set(); const existingRaw=new Set();
    for(const r of existingRows){ if(r.receipt_number) existingKeyed.add(`${r.race_date}:${r.receipt_number}:${r.sequence_number}`); else existingRaw.add(r.raw_csv); }
    const raceCache=new Map(); // key: `${race_date}|${track}|${race_number}` -> race row | null
    const newGroups=[]; // このリクエストで新規作成したグループ({groupId, race_date, track, race_number, bet_type, total_amount})

    for(const row of dataRows){
      const raw={};headers.forEach((h,i)=>raw[clean(h)]=clean(row[i]));
      const raceDate=cols.raceDate>=0?normalizeDate(row[cols.raceDate]):''; const track=cols.venue>=0?normalizeTrack(row[cols.venue]):''; const raceNumber=cols.raceNumber>=0?toInt(row[cols.raceNumber]):0;
      const receipt=cols.receipt>=0?clean(row[cols.receipt]):''; const sequence=cols.sequence>=0?clean(row[cols.sequence]):'';
      // 受付番号は日付をまたいで再利用されることがあるため(例: 開催日ごとに0001から採番)、
      // 日付を含めないキーだと別日の正当なデータが誤って重複扱いされ、スキップされてしまう。
      const sourceKey=receipt&&sequence?`${raceDate}:${receipt}:${sequence}`:JSON.stringify(raw);
      // 「合計」行などの集計行(日付・受付番号がともに空)は購入データではないためスキップする。
      if(!raceDate&&!receipt) continue;
       const type=betType(cols.betType>=0?row[cols.betType]:''); const comboText=cols.combination>=0?clean(row[cols.combination]):''; 
       const hitText=cols.hit>=0?clean(row[cols.hit]):'';
       const refundUnitText=cols.refundUnit>=0?clean(row[cols.refundUnit]):'';
       const totalAmount=cols.purchaseAmount>=0?parseAmount(row[cols.purchaseAmount]):0; const refund=cols.refundAmount>=0?toInt(row[cols.refundAmount]):(cols.refundUnit>=0?toInt(row[cols.refundUnit]):0); const hit=hitText;
       // 的中組み合わせごとの払戻レート(100円あたり)。複数的中でも組み合わせごとに正しく対応付ける。
       const { map: hitRateMap, hitCombos } = buildHitRateMap(hitText, refundUnitText, type);
      const isDup = receipt&&sequence ? existingKeyed.has(sourceKey) : existingRaw.has(sourceKey);
      if(isDup){skipped++;continue;}
      // Preserve raw row as the authoritative imported source record.
      const legacy=await db.prepare(`INSERT INTO imported_tickets(user_id,source,race_date,receipt_number,sequence_number,venue,race_number,bet_type,combination,purchase_amount,hit_refund,refund_unit,refund_amount,return_amount,raw_csv) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(userId,'club_jra_net',raceDate,receipt,sequence,track,String(raceNumber||''),type,comboText,totalAmount,hit,cols.refundUnit>=0?toInt(row[cols.refundUnit]):0,refund,cols.returnAmount>=0?toInt(row[cols.returnAmount]):0,JSON.stringify(raw)).run();
      // 同一CSV内に同じ行が複数回含まれるケースにも対応できるよう、取込直後にメモリ上の
      // 既存チェック用セットへも反映しておく。
      if(receipt&&sequence) existingKeyed.add(sourceKey); else existingRaw.add(sourceKey);
      // レースを参照する。レースの新規登録は管理者のみが行える方針のため、CSV取込側での
      // 自動作成(該当レースが無ければINSERTする処理)は行わない。該当レースが未登録の
      // 場合は race_id を null のまま取り込み、日付・競馬場・レース番号・レース名は
      // グループ側にそのまま保持する(管理者向けの「未登録レース一覧」画面から、
      // 後日そのレースが登録されれば紐付く)。
      const raceKey=`${raceDate}|${track}|${raceNumber}`;
      let race=raceCache.has(raceKey)?raceCache.get(raceKey):undefined;
      if(race===undefined){
        race=(raceDate&&track&&raceNumber)?await db.prepare('SELECT * FROM races WHERE race_date=? AND track=? AND race_number=?').bind(raceDate,track,raceNumber).first():null;
        raceCache.set(raceKey,race||null);
      }
      const raceNameForGroup=cols.raceName>=0?clean(row[cols.raceName]):null;
      const combos=splitCombinations(comboText,type,cols.betType>=0?row[cols.betType]:'');
      const hitKeys=new Set(hitCombos.map(a=>a.join(type==='sanrentan'?'→':'-')));
      let group;
      try{
        // Club JRA-Net購入履歴CSVは既に決着済みの購入履歴であり、「未確定(結果待ち)」は
        // 存在しない。「的中／返還」列が空の行(=不的中)も含め、常に確定(settled)として
        // 扱う(2026-08-14〜。以前は的中/返還列が空の場合のみunsettled扱いだった。
        // docs/BACKLOG.md「クラスタE」参照)。
        group=await db.prepare(`INSERT INTO imported_ticket_groups(user_id,source,source_row_id,race_id,group_key,race_date,track,race_number,race_name,bet_type,method,total_amount,total_payout,status,raw_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(userId,'club_jra_net',legacy.meta.last_row_id,race?.id||null,sourceKey,raceDate,track,raceNumber||null,race?.race_name||raceNameForGroup,type,'import',totalAmount,refund||null,'settled',JSON.stringify(raw)).run();
      }catch(insertError){
        const msg=insertError?.message||String(insertError);
        if(/UNIQUE constraint failed/i.test(msg)){
          // group_keyが別ユーザーの既存データと衝突。CSV原本(imported_tickets)は既に
          // 保存済みだが、正規化後のグループ・買い目は作成できないため、この行はスキップして
          // 他の行の取込を継続する。原因不明のエラーとして見えないよう、分かりやすい理由を添える。
          conflicted++;
          conflicts.push({race_date:raceDate,track,race_number:raceNumber||null,bet_type:type,combination:comboText,reason:'別のユーザーが登録済みのデータと衝突したため、この行は取り込めませんでした。'});
          continue;
        }
        throw insertError;
      }
      const groupId=group.meta.last_row_id; const items=combos.length?combos:[[]]; const perAmount=items.length&&totalAmount?Math.floor(totalAmount/items.length):0;
      const statements=[];
      // 返還(出走取消・除外。2026-11-13): 「的中／返還」列の「返還11」の馬番を含む買い目は、購入額をそのまま払い戻す(的中には数えない)。
      // 枠連は枠の馬が全部いなくならない限り返還にならず、列の馬番から買い目(枠番)を決められないため、
      // 「返還金額」列が購入額と同じ(全部返還)か買い目が1点のときだけ、その値を使う。
      const refundedOf=refundedItemsOf(type,items,hitText,cols.returnAmount>=0?toInt(row[cols.returnAmount]):0,totalAmount,perAmount);
      for(const nums of items){const key=nums.join(type==='sanrentan'?'→':'-');const refundAmount=refundedOf(nums);const isHit=refundAmount===null&&(hitKeys.has(key)||(hit && /的中/.test(hit) && items.length===1));const inferred=inferFinish(type,nums);
        // Club JRA-Net購入履歴CSVは既に決着済みの購入履歴であり、「未確定(結果待ち)」は存在しない。
        // 「的中／返還」列の値の有無にかかわらず、常に確定させる(2026-08-14〜。以前は
        // hitText===''(列が完全に空)の場合のみpayout=null(未確定)のまま残していたが、
        // Club JRA-Net CSVはそもそも決着済みデータのため、空欄も「不的中(0円)」を意味する
        // ものとして扱うよう統一した。docs/BACKLOG.md「クラスタE」参照)。
        // 的中買い目の払戻額は、組み合わせごとの払戻レート(100円あたり)×その買い目の購入金額で計算する。
        // レートが個別に取得できない場合は、的中1件のみなら従来通りrefund全額、複数件なら均等割りにフォールバックする。
        let payout;
        if(refundAmount!==null){
          payout=refundAmount;
        } else if(isHit){
          if(hitRateMap.has(key)) payout=Math.round((perAmount/100)*hitRateMap.get(key));
          else if(hitCombos.length<=1) payout=refund||0;
          else payout=Math.round((refund||0)/hitCombos.length);
        } else {
          payout=0;
        }
        const statement=db.prepare(`INSERT INTO imported_ticket_items(group_id,race_id,bet_type,selections,amount,payout,is_hit,result_inferred,source_key) VALUES(?,?,?,?,?,?,?,?,?)`).bind(groupId,race?.id||null,type,JSON.stringify(selectionsFromNums(nums)),perAmount,payout,isHit?1:0,inferred?1:0,`${sourceKey}:${key}`);
        statements.push(statement);}
      // 1行(1買い目)のCSVでも、ボックス買い等では組み合わせ数(items.length)が
      // 大きな出走頭数だと数百件に達することがある(例: 18頭ボックス三連複=C(18,3)=816通り)。
      // db.batch()に一度に積む文の数が大きくなりすぎないよう、90件ずつチャンク分割する
      // (2026-09-19。graded_races一括インポートで発生したD1の上限超過を受けて横展開した)。
      if(statements.length) await runBatchInChunks(db, statements, 90);
      // CSV取込結果のうち、着順が一意に定まる情報(単勝1着/馬単1・2着/三連単3着まで)は
      // races.finish_order へ、的中組み合わせごとの払戻レートは races.payouts へ反映する。
      if(race){
        const newFinishOrder=mergeFinishOrder(race.finish_order,type,hitCombos);
        const newPayouts=mergePayouts(race.payouts,type,hitCombos,hitRateMap);
        const nextFinishOrder=newFinishOrder?JSON.stringify(newFinishOrder):race.finish_order;
        const nextPayouts=newPayouts?JSON.stringify(newPayouts):race.payouts;
        // 値が今と同じなら書かない(2026-10-16。races の UPDATE はキャッシュの範囲を消すトリガーと購入履歴の版数を動かすため。
        // 同じCSVの取り込み直しや、同じレースの2行目以降で着順・払戻がもう入っているときに毎回書いていた)
        if((newFinishOrder||newPayouts)&&(nextFinishOrder!==race.finish_order||nextPayouts!==race.payouts)){
          await db.prepare('UPDATE races SET finish_order=?, payouts=? WHERE id=?')
            .bind(nextFinishOrder,nextPayouts,race.id).run();
          // 同一レースの後続行を処理する際に最新状態を参照できるよう、キャッシュ上の race も更新しておく。
          if(newFinishOrder) race.finish_order=JSON.stringify(newFinishOrder);
          if(newPayouts) race.payouts=JSON.stringify(newPayouts);
          raceCache.set(raceKey,race);
        }
      }
      newGroups.push({groupId,race_date:raceDate,track,race_number:raceNumber,bet_type:type,total_amount:totalAmount});
      imported++;
    }
    // 取込先レースが既に出走馬表(entries)を持っている場合、CSV取込時点では馬番のみだった
    // selectionsへその場で馬名・騎手を反映する(2026-09-18追加。以前はレース管理画面で
    // 出走馬表を保存し直すまで馬名が表示されなかった。docs/design/csv-import.md参照)。
    // raceCacheのレース数は「1回の取込CSVに含まれるレース数」で自然にバウンドされるため、
    // レースごとに1回ずつ呼んでもCLAUDE.mdの禁止パターン(全履歴・全レース規模のループ)には
    // 該当しない。
    const backfilledRaceIds=new Set();
    for(const race of raceCache.values()){
      if(!race||backfilledRaceIds.has(race.id)) continue;
      backfilledRaceIds.add(race.id);
      let entries;
      try{ entries=JSON.parse(race.entries||'[]'); }catch{ continue; }
      if(Array.isArray(entries)&&entries.length) await backfillHorseNamesForRace(db,race.id,entries);
    }
    // 重複候補の検出は全行の取込完了後に1回のクエリでまとめて行う(個別クエリの積み
    // 重ねを避けるため)。ユーザー自身のグループのみを対象にする。
    let duplicateCandidates=[];
    if(newGroups.length){
      const allGroups=(await db.prepare(`SELECT id,source,total_amount,race_date,track,race_number,bet_type FROM imported_ticket_groups WHERE user_id=?`).bind(userId).all()).results||[];
      const byKey=new Map();
      for(const g of allGroups){ const k=`${g.race_date}|${g.track}|${g.race_number}|${g.bet_type}|${g.total_amount}`; const list=byKey.get(k)||[]; list.push(g); byKey.set(k,list); }
      for(const ng of newGroups){
        const k=`${ng.race_date}|${ng.track}|${ng.race_number}|${ng.bet_type}|${ng.total_amount}`;
        const candidates=(byKey.get(k)||[]).filter(g=>g.id!==ng.groupId).sort((a,b)=>b.id-a.id).slice(0,10);
        if(candidates.length) duplicateCandidates.push({group_id:ng.groupId,candidates});
      }
    }
    return Response.json({ok:true,imported,skipped,conflicted,conflicts,duplicate_candidates:duplicateCandidates,items:(await db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM imported_ticket_items i WHERE i.group_id=g.id) AS item_count FROM imported_ticket_groups g WHERE g.user_id=? ORDER BY g.race_date DESC,g.id DESC`).bind(userId).all()).results||[]});
  }catch(error){console.error(error);return Response.json({ok:false,error:error?.message||String(error)},{status:500});}
}

export async function onRequestGet(context){
  try{
    const db=context.env.DB; const out=[];
    const userId=context.data.userId;
    // ?race_id= / ?since=(2026-09-29追加): 予想登録画面(1レース分)・馬券購入画面
    // (直近分)は全履歴が不要なため、範囲を絞れるようにした
    // (docs/design/data-model.md「GET /api/tickets・GET /api/ticket-imports の
    // 範囲限定」参照)。未指定時は従来通り全件(購入履歴画面・集計画面はこちら)。
    // 前回から購入履歴に関わるデータが何も変わっていなければ、重い問い合わせをせず 304 を返す
    // (2026-10-07。_lib/ticket-view-version.js 参照)。
    const url=new URL(context.request.url);
    const raceIdFilter=url.searchParams.get("race_id");
    const sinceFilter=url.searchParams.get("since");
    // ?month=YYYY-MM(2026-12-29): 1か月分(購入履歴画面・集計画面。_lib/ticket-view-version.js「月ごとの取得」)。
    // 全件と同じく compact=1・レガシー行も返す。鍵はデータより先に読む
    const month=url.searchParams.get("month");
    let monthKey=null;
    if(month!==null){
      if(!isTicketMonth(month)||raceIdFilter||sinceFilter) return Response.json({ok:false,error:"month の指定が正しくありません"},{status:400});
      monthKey=await currentMonthKey(db,userId,month);
      const nm=notModifiedResponse(context.request,monthKey?`W/"${monthKey}"`:null);
      if(nm) return nm;
    }
    const etag=month!==null?null:await ticketViewEtag(db,userId);
    const notModified=notModifiedResponse(context.request,etag);
    if(notModified) return notModified;
    const groupWhere=["user_id=?"]; const groupBinds=[userId];
    // 月の条件は (user_id, race_date) のインデックスの範囲で引く
    if(month!==null){ const c=monthCondition("race_date",month); groupWhere.push(c.sql); groupBinds.push(...c.binds); }
    // race_id は数値にして渡す(2026-10-08。文字列のままだと (user_id, race_id) のインデックスが使われなかった)
    if(raceIdFilter&&!/^\d+$/.test(raceIdFilter)) return Response.json({ok:true,items:[]});
    if(raceIdFilter){ groupWhere.push("race_id=?"); groupBinds.push(Number(raceIdFilter)); }
    else if(sinceFilter){ groupWhere.push("race_date>=?"); groupBinds.push(sinceFilter); }
    // ?until= / ?fields=race_ids(2026-10-18): 馬券購入画面の「購入済み」の色分けは、選んだ日の取込グループのレース番号だけ
    // (グループだけを読み、明細・レースは読まない。functions/api/tickets/index.js と同じ)
    const untilFilter=url.searchParams.get("until");
    if(!raceIdFilter&&sinceFilter&&untilFilter){ groupWhere.push("race_date<=?"); groupBinds.push(untilFilter); }
    // 2026-12-25〜 hit_race_ids(払戻の合計がある取込のレース。返還だけの取込も入る)も返す(馬券購入画面の「的中」の印)。読む行は同じ
    if(url.searchParams.get("fields")==="race_ids"){
      const ids=(await db.prepare(`SELECT race_id, MAX(CASE WHEN total_payout > 0 THEN 1 ELSE 0 END) AS hit FROM imported_ticket_groups WHERE ${groupWhere.join(" AND ")} AND race_id IS NOT NULL GROUP BY race_id`).bind(...groupBinds).all()).results||[];
      return jsonWithEtag({ok:true,race_ids:ids.map(r=>Number(r.race_id)),hit_race_ids:ids.filter(r=>Number(r.hit)===1).map(r=>Number(r.race_id))},etag);
    }
    // 1レース分のときは並び順の race_date に「+」を付け、並びのためにインデックスを選ばせない(2026-10-10。
    // 付けないと本番 D1 は (user_id, race_date) のインデックスでその利用者の全グループ〈1回約2,600行〉を読んでいた)
    const groups=(await db.prepare(`SELECT * FROM imported_ticket_groups WHERE ${groupWhere.join(" AND ")} ORDER BY ${raceIdFilter?"+race_date":"race_date"} DESC,id DESC`).bind(...groupBinds).all()).results||[];
    // グループ毎にimported_ticket_itemsを個別クエリすると、取込件数が増えるほど
    // Cloudflare Workersのサブリクエスト数上限に抵触しうる。かといって全ユーザー分の
    // imported_ticket_itemsを毎回全件SELECTする方式は、このテーブルが育つにつれて
    // D1の日次行読み取り上限を圧迫する(2026-09-12。このGETが1日で137回呼ばれ
    // 768,707行読み取りに達し上限の75%を占めていた)。
    // (imported_ticket_itemsにはuser_idを持たせていないため、imported_ticket_groups と結合して
    //  グループと同じ条件で自分の分だけを1回で取得する。2026-10-07までは group_id を90件ずつ
    //  IN (...) に渡しており、全履歴では1回の表示で約29回の問い合わせになっていた)
    // 集計画面「コース別収支」用に、各グループのレースのコース種別・距離を引く。
    // race_id を IN (...) で渡すと、取込グループが参照するレース数が D1 の
    // 「1クエリ100バインドパラメータ」上限を超えて GET 全体が失敗する
    // (2026-09-08。実際にこの障害が発生した)。races は件数が少ないので
    // 全件を1回SELECTしてメモリ上で引き当てる(全 items を1回SELECTするのと同じ方式)。
    // races は races_cache(_lib/races-cache.js。2026-09-12追加)から読む。以前は
    // 毎回全件SELECTしており、races が育つにつれてimported_ticket_itemsと同種の
    // D1読み取り上限逼迫リスクがあった。
    // race_category: 集計画面「総合成績」「レース別」タブの「すべて/重賞のみ/条件戦のみ」
    // フィルタ用("graded"/"condition"/"other")。2026-09-19追加(docs/design/graded-races.md参照)。
    // race_base_name: races.race_base_name(回次除去済みのベース名)。
    // imported_ticket_groups.race_name は取込時点のスナップショットのため、後から
    // レース名が修正されても追随しない。集計画面「レース別」の表示はこちら
    // (常に最新のraces.race_base_name)を優先する(2026-09-24追加)。
    const gradedMap=await loadGradedRaceMapCached(db);
    const raceCourseById=new Map();
    // race_id指定時は対象レースが最大1件なので、races_cache経由の全件取得ではなく
    // そのレースだけを直接SELECTする(2026-09-29追加。範囲限定の一環)。
    const racesForEnrichment=raceIdFilter
      ? [await db.prepare('SELECT * FROM races WHERE id=?').bind(raceIdFilter).first()].filter(Boolean)
      : await getRaceIndex(db); // 2026-10-07: races_cache(約10MB)ではなく一覧用の軽いキャッシュ(使うのはコース・距離・条件・レース名だけ)
    for(const r of racesForEnrichment) raceCourseById.set(r.id,{
      course_type:r.course_type,
      distance:r.distance,
      category:classifyRace(gradedMap,{race_name:r.race_name,class_flags:r.class_flags}).category,
      race_base_name:r.race_base_name,
      race_name:r.race_name,
    });
    const itemsByGroup=new Map();
    if(groups.length){
      // 2026-10-08: JOIN の形だと D1 では「直近分」でも買い目の表のほぼ全行(1回約6,700行)を読んでいたため、
      // 「自分のグループの id」の副問い合わせで買い目を group_id のインデックスから引く形にした
      const itemRows=(await db.prepare(`SELECT * FROM imported_ticket_items WHERE group_id IN (SELECT id FROM imported_ticket_groups WHERE ${groupWhere.join(" AND ")}) ORDER BY group_id, id`).bind(...groupBinds).all()).results||[];
      for(const item of itemRows){ const list=itemsByGroup.get(item.group_id)||[]; list.push(item); itemsByGroup.set(item.group_id,list); }
    }
    const represented=new Set();
    // ?compact=1(2026-11-18。全期間の取得のときだけ): 明細ごとにグループ・レースの項目を繰り返さず、グループごとにまとめて返す
    // { ok, compact:1, groups:[{ ...グループ共通の項目, it:[[明細id, selections, amount, payout, is_hit, result_inferred], ...] }], items:[以前の形の旧形式の行] }。
    // 画面は public/utils.js の expandTicketImports で以前の items の形へ戻す。明細約1.1万件で応答が約5MB → 約1/3 になる
    const compact=url.searchParams.get("compact")==="1"&&!raceIdFilter&&!sinceFilter;
    const compactGroups=[];
    for(const g of groups){
      const items=itemsByGroup.get(g.id)||[];
      const rc=raceCourseById.get(g.race_id)||null;
      if(compact){
        if(!items.length) continue;
        represented.add(Number(g.source_row_id));
        compactGroups.push({imported:true,import_group_id:g.id,group_id:`import-${g.id}`,race_id:g.race_id,race_date:g.race_date,track:g.track,race_number:g.race_number,race_name:(rc&&rc.race_name)||g.race_name,race_base_name:rc?rc.race_base_name:null,race_course_type:rc?rc.course_type:null,race_distance:rc?rc.distance:null,race_category:rc?rc.category:"other",bet_type:g.bet_type,method:g.method,source:g.source,total_group_amount:g.total_amount,
          it:items.map(item=>[item.id,JSON.parse(item.selections||'[]'),item.amount,item.payout,item.is_hit?1:0,item.result_inferred?1:0])});
        continue;
      }
      // race_name は、レースと紐付いていればレース情報(races)の今のレース名を優先する(2026-10-06)。
      // imported_ticket_groups.race_name は取込時点のスナップショットで、レース登録前にCSVを取り込むと
      // 空(またはCSV上の名前)のまま残る。後からレースを登録して race_id が紐付いても
      // (linkUnregisteredImportsToRace は race_id しか更新しない)、購入履歴画面でレース名が出なかった。
      for(const item of items){ represented.add(Number(g.source_row_id)); out.push({id:`import-${item.id}`,imported:true,import_group_id:g.id,group_id:`import-${g.id}`,race_id:g.race_id,race_date:g.race_date,track:g.track,race_number:g.race_number,race_name:(rc&&rc.race_name)||g.race_name,race_base_name:rc?rc.race_base_name:null,race_course_type:rc?rc.course_type:null,race_distance:rc?rc.distance:null,race_category:rc?rc.category:"other",bet_type:g.bet_type,method:g.method,selections:JSON.parse(item.selections||'[]'),amount:item.amount,payout:item.payout,is_hit:Boolean(item.is_hit),result_inferred:Boolean(item.result_inferred),source:g.source,total_group_amount:g.total_amount}); }
    }
    // v10以前に取り込まれたレガシー行(未正規化)も、履歴APIで後方互換表示する。
    // 2026-08-14〜: Club JRA-Net購入履歴CSVは既に決着済みという方針統一に合わせ、
    // 「的中／返還」列が空(refund=0)の行も payout=0(確定・不的中) として扱う
    // (以前は payout: refund||null で、refund=0の場合にnull=未確定のままだった。
    // docs/BACKLOG.md「クラスタE」参照)。
    // race_id指定時: レガシー行は常にrace_id=nullで出力される(下記)ため、
    // race_id一致では絶対にヒットしない。since指定時も呼び出し側(buy.js)は
    // race_idしか使わないため同様に無意味。いずれもこのクエリ自体を省略する
    // (2026-09-29追加。範囲限定の一環)。
    // 1か月分のときは (user_id, race_date) のインデックス(@STEP: user_month_versions で作る)でその月の行だけ読む
    const legacyMonth=month!==null?monthCondition("race_date",month):null;
    const legacy=(raceIdFilter||sinceFilter)?[]:(await db.prepare(`SELECT * FROM imported_tickets WHERE user_id=?${legacyMonth?` AND ${legacyMonth.sql}`:""} ORDER BY race_date DESC,id DESC`).bind(userId,...(legacyMonth?legacyMonth.binds:[])).all()).results||[];
    for(const r of legacy){ if(represented.has(Number(r.id))) continue; const type=betType(r.bet_type); const nums=splitCombinations(r.combination,type); const refund=Number(r.refund_amount||r.refund_unit||0); for(const numsOne of (nums.length?nums:[[]])) out.push({id:`legacy-import-${r.id}-${numsOne.join('-')}`,imported:true,legacy_import:true,group_id:`legacy-import-${r.id}`,race_id:null,race_date:r.race_date,track:r.venue,race_number:Number(r.race_number)||null,race_name:null,race_base_name:null,race_course_type:null,race_distance:null,race_category:"other",bet_type:type,method:'import',selections:selectionsFromNums(numsOne),amount:nums.length?Math.floor(Number(r.purchase_amount||0)/nums.length):Number(r.purchase_amount||0),payout:refund||0,is_hit:/的中/.test(r.hit_refund||'')||refund>0,source:r.source,total_group_amount:Number(r.purchase_amount||0)}); }
    const body=compact?{ok:true,compact:1,groups:compactGroups,items:out}:{ok:true,items:out};
    if(month!==null) return monthResponse(context.request,body,monthKey);
    return jsonWithEtag(body,etag);
  }catch(error){return Response.json({ok:false,error:error?.message||String(error)},{status:500});}
}
