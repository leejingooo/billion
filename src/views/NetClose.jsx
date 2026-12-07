import {closingFills} from "../features/closingFills.js";
import { useState } from "react";
import { applyDay as single } from "../programs/mubaeSingle/App";
import { applyDay as multi } from "../programs/mubaeMulti/App";
import { rawGet, rawSet, ACCOUNT_STATE_EVENT } from "../storage/adapter";
import { listAccounts } from "../storage/accounts";
import { MUBAE_KEYS } from "../features/cycleFunding";

const sum = (list) => list.reduce((n, o) => n + o.qty, 0);
const key = (p) => MUBAE_KEYS[p.programType];
const read = (p) => rawGet(p.id, key(p));

export default function NetClose({ plans, rows, onDone }) {
  const [date, setDate] = useState("");
  const [price, setPrice] = useState("");
  const [edits,setEdits]=useState({});
  const edit=(k,v)=>setEdits(prev=>({...prev,[k]:v}));
  const [manual,setManual]=useState(false);
  const limitCount=(p,o)=>Number(limits[p.id])>0 ? (manual && edits[p.id]!==undefined && edits[p.id]!=="" ? Number(edits[p.id]):o.qty):0;
  const [limits, setLimits] = useState({});
  const [error, setError] = useState("");
  const close = Number(price);
  const valid =
    close > 0 &&
    Math.round(close * 100) / 100 === close &&
    Number.isFinite(close);
  let result;
  const adjusted=manual?edits:{};
  let preview = [],
    issue = "";
  if (valid)
    try {
      result=closingFills(plans,rows,close,adjusted.done,adjusted.extra,adjusted.price);
      preview = plans.map((p) => {
        const s = JSON.parse(p.snapshot);
        const fills = [...result.fills.get(p.id)];
        for(const o of p.orders.filter(o=>o.type==="LIMIT")){
          const qty=limitCount(p,o);
          if(!Number.isSafeInteger(qty)||qty<0||qty>o.qty||(!qty&&Number(limits[p.id])>0))throw Error("지정가 체결수량 확인 필요");
          if(qty)fills.push({...o,qty,fillPrice:Number(limits[p.id])});
        }
        const filledBuys = fills.filter((o) => o.side === "buy");
        const filledSells = fills.filter((o) => o.side === "sell");
        const { ns } = (p.programType === "mubaeSingle" ? single : multi)(s, {
          date,
          close,
          filledBuys,
          filledSells,
        });
        if (
          ![ns.cash, ns.shares, ns.avg, ns.T].every(Number.isFinite) ||
          ns.cash < 0 ||
          ns.shares < 0
        )
          throw Error(p.label + " 잔고 확인 필요");
        ns.history.at(-1).netted = true;
        if(manual) ns.history.at(-1).manualNet = true;
        return {
          p,
          ns,
          buy: sum(filledBuys),
          sell: sum(filledSells),
          before: s.shares,
        };
      });
    } catch (e) {
      issue = e.message;
    }
  const expected = preview.reduce((n, r) => n + r.ns.shares, 0);
  const limitOrders = plans.flatMap((p) =>
    p.orders.filter((o) => o.type === "LIMIT").map((o) => ({ p, o })),
  );
  const limitQty = limitOrders.reduce(
    (n, { p, o }) => n + limitCount(p,o),
    0,
  );
  const ready =
    valid &&
    !issue &&
    date > plans[0].lastDate &&
    (result.target===result.submitted || manual) &&
    expected === preview.reduce((n, r) => n + r.before, 0) + result.delta - limitQty &&
    limitOrders.every(
      ({ p, o }) =>
        Number(limits[p.id]) >= o.price ||
        (limits[p.id] === "0" && (manual || close < o.price)),
    );
  function save() {
    if (!ready) return;
    const written = [];
    try {
      const accounts = listAccounts();
      if (
        plans.some(
          (p) =>
            read(p) !== p.snapshot ||
            !accounts.some((a) => a.id === p.id && !a.archived),
        )
      )
        throw Error("계좌가 변경됐습니다. 새로고침 후 다시 확인하세요.");
      for (const { p, ns } of preview) {
        rawSet(p.id, key(p), JSON.stringify(ns));
        written.push(p);
      }
    } catch (e) {
      for (const p of written.reverse()) {
        try {
          rawSet(p.id, key(p), p.snapshot);
        } catch {
          setError("복구 실패 · 각 전략의 기록을 확인하세요.");
          return;
        }
      }
      setError(e.message);
      return;
    }
    onDone();
    for (const p of plans)
      window.dispatchEvent(
        new CustomEvent(ACCOUNT_STATE_EVENT, {
          detail: { accountId: p.id, reload: true },
        }),
      );
  }
  const field = "bg-zinc-800 p-2 rounded w-36";
  return (
    <section className="mt-5 border border-zinc-700 rounded p-4 space-y-3 text-sm">
      <h3 className="font-bold">상계 주문 장 마감</h3>
      <p>
        종가 기준 자동 계산 · 부분 체결 및 애프터장 보충 매수는 아래에서 수정하세요. 별지점 수동 변경 시 개별 정산하세요.
      </p>
      <div className="flex flex-wrap gap-3">
        <label>
          미국 거래일{" "}
          <input
            className={field}
            type="date"
            value={date}
            onChange={(e) => {setDate(e.target.value);setEdits({});setManual(false);setLimits({})}}
          />
        </label>
        <label>
          종가 ${" "}
          <input
            className={field}
            type="number"
            step="0.01"
            value={price}
            onChange={(e) => {setPrice(e.target.value);setEdits({});setManual(false)}}
          />
        </label>
      </div>
      {date && date <= plans[0].lastDate && (
        <p>기준일 이후 거래일을 선택하세요.</p>
      )}
      <label className="block"><input type="checkbox" checked={manual} onChange={e=>{setManual(e.target.checked);setEdits({})}}/> 부분 체결 · 미체결 · 애프터장 보충 매수</label>
      {manual&&<div className="space-y-2">
        <p>내부 상계분은 유지하고 종가 체결분을 MOC → 유리한 체결 우선순위(높은 매수·낮은 매도 지정가) → 전략 표시 순으로 배분합니다. 아래 전략별 결과를 확인하세요.</p>
        {[[ "done","실제 종가 순체결 주수 (방향 제외, 빈칸은 전량)" ],["extra","애프터장 추가 매수 주수"],["price","애프터장 매수 평균가 $"]].map(([k,label])=><label key={k} className="block">{label} <input className={field} type="number" min="0" value={edits[k]??""} onChange={e=>edit(k,e.target.value)}/></label>)}
      </div>}
      {limitOrders.map(({ p, o }) => (
        <label className="block" key={p.id}>
          {p.label} 지정가 매도 {o.qty}주 ≥ ${o.price} · 평균 체결가{" "}
          <input
            className={field}
            type="number"
            placeholder="미체결은 0"
            value={limits[p.id] ?? ""}
            onChange={(e) => setLimits({ ...limits, [p.id]: e.target.value })}
          />
          {manual&&Number(limits[p.id])>0&&<input className={field} type="number" aria-label={p.label+" 지정가 체결 수량"} placeholder={"전량 "+o.qty+"주"} value={edits[p.id]??""} onChange={e=>edit(p.id,e.target.value)}/>}
        </label>
      ))}
      {valid && !issue && (
        <>
          <p>
            종가 주문 예상 {result.submitted>0?"+":""}{result.submitted}주 · 지정가 매도 {limitQty}주 · 상계 {result.crossed}주
          </p>
          {result.target!==result.submitted&&<p className="text-amber-300">+30% 상한으로 순매수 {result.target}주 미체결 예상 · 위 수정란에서 미체결 또는 보충 매수를 확인하세요.</p>}
          {result.delta!==result.target&&<p className="text-amber-300">원주문 대비 {result.delta-result.target}주 차이 · 실제 반영 수량을 확인하세요.</p>}
          {preview.map(({ p, ns, buy, sell }) => (
            <p key={p.id}>
              {p.label} · 가상 매수 {buy}주 / 매도 {sell}주 → 보유 {ns.shares}주
              · 평단 ${ns.avg.toFixed(2)} · T {+ns.T.toFixed(5)}
            </p>
          ))}
          <p>가상 보유 합계 {expected}주 · 당일 증감 {result.delta-limitQty}주</p>
        </>
      )}
      <button
        disabled={!ready}
        onClick={save}
        className="bg-amber-400 text-black p-2 rounded disabled:opacity-30"
      >
        {manual?"수정 체결 확인 후 일괄 기록":"전량 체결 내역 확인 후 일괄 기록"}
      </button>
      <p role="alert">{issue || error}</p>
    </section>
  );
}
