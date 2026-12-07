import { useState, useEffect } from "react";
import { listAccounts } from "../storage/accounts";
import { rawGet, ACCOUNT_STATE_EVENT } from "../storage/adapter";
import { MUBAE_KEYS } from "../features/cycleFunding";
import NetClose from "./NetClose";
import { combineOrders, netOrders, orderNote } from "../features/combinedOrders";
import { getOrders as singleOrders } from "../programs/mubaeSingle/App";
import { getOrders as multiOrders } from "../programs/mubaeMulti/App";

export default function CombinedOrders() {
  const [mode,setMode]=useState("net");
  const [selected,setSelected]=useState([]);
  const net=mode==="net";
  const sameBroker=mode!=="separate";
  function choose(ids, next=mode) {
    setSelected(ids);
    setMode(next);
    setMessage("");
  }
  const [message,setMessage]=useState("");
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => {refresh(n => n+1);};
    window.addEventListener(ACCOUNT_STATE_EVENT, update);
    return () => window.removeEventListener(ACCOUNT_STATE_EVENT, update);
  }, []);
  const errors = [];
  const plans = listAccounts().filter(a => !a.archived && MUBAE_KEYS[a.programType]).map(a => {
    try {
      const snapshot=rawGet(a.id, MUBAE_KEYS[a.programType]);
      const s = JSON.parse(snapshot || "null");
      if (!s?.initialized) return null;
      if (![s.cash,s.shares,s.avg,s.T,s.lastClose].every(Number.isFinite) || s.cash < 0 || s.shares < 0 || s.lastClose <= 0) throw Error("상태 확인 필요");
      const o = (a.programType === "mubaeSingle" ? singleOrders : multiOrders)(s);
      return {...a, snapshot, selected: selected.includes(a.id), ticker: a.programType === "mubaeSingle" ? "SOXL" : s.ticker,
        lastClose: s.lastClose, lastDate: s.history?.filter(h=>!h.kind).at(-1)?.date || s.orderPriceDate || "기준일 미확인", orders: [...(net ? o.info.uncappedBuys ?? o.buys : o.buys),...o.sells], notes: o.notes};
    } catch (e) { if (selected.includes(a.id)) errors.push(`${a.label}: ${e.message}`); return {...a, selected: selected.includes(a.id), orders: [], error: true}; }
  }).filter(Boolean);
  let rows = [];
  try { rows = combineOrders(plans, sameBroker); } catch(e) { errors.push(e.message); }
  const active = plans.filter(p => p.selected && !p.error);
  const stale = active.some(p => p.lastDate === "기준일 미확인" || active.some(q => q.ticker === p.ticker && (q.lastClose !== p.lastClose || q.lastDate !== p.lastDate)));
  const netting = net && sameBroker && active.length>=2;
  const originals=rows;
  if(net && !netting) rows=[];
  if(netting) {
    rows=[];
    if(!stale && !errors.length) try { rows=netOrders(active); } catch(e) {errors.push(e.message);}
  }
  const conflict = rows.some(r => r.conflict);
  const copy = async () => {
    if(!rows.length || conflict || stale || errors.length || (net && !netting)) return;
    const current=listAccounts();
    if(active.some(p=>rawGet(p.id,MUBAE_KEYS[p.programType])!==p.snapshot || !current.some(a=>a.id===p.id&&!a.archived))) {
      setMessage("계좌가 변경됐습니다. 새로고침 후 다시 확인하세요.");return;
    }
    const body = rows.map(r => [r.ticker,r.side === "buy" ? "매수" : "매도",r.type,r.price ?? "MOC",r.qty,r.session,
      netting ? orderNote(r,originals) : r.allocations.map(a=>`${a.label}:${a.qty}`).join(" / ")].join("\t")).join("\n");
    try { await navigator.clipboard.writeText("종목\t방향\t유형\t가격\t수량\t시간\t비고(LOC는 해당 종가 기준 누계)\n"+body);setMessage("주문표를 복사했습니다. 증권사 주문은 전송하지 않았습니다."); }
    catch { window.alert("복사하지 못했습니다. 표에서 직접 확인하세요."); }
  };
  return <div className="max-w-5xl mx-auto p-4 text-zinc-100">
    <div className="flex justify-between items-center mb-2">
      <h2 className="text-xl font-bold">{net?"LOC 상계":sameBroker?"동일가 합산":"전략별 주문"}</h2>
      <button className="text-sm text-zinc-400" onClick={()=>choose([])}>선택 해제</button>
    </div>
    {net && <p className="text-sm text-zinc-300 mb-3">같은 증권계좌에서 같은 시간·유효기간으로 주문할 전략을 선택하세요. MOC 매도도 종가 상계합니다. 장중 지정가는 별도입니다.</p>}
    {net && ["SOXL","TQQQ"].map(t=>{
      const group=plans.filter(p=>p.ticker===t&&!p.error);
      return group.length>=2 && <button key={t} className="w-full rounded-lg bg-amber-400 text-zinc-950 font-bold py-3 mb-3" onClick={()=>choose(group.map(p=>p.id))}>{t} 전체 상계 ({group.length}개)</button>;
    })}
    <div className="flex flex-wrap gap-2 mb-3">{plans.map(p=><label key={p.id} className={"rounded-lg border p-2 text-sm "+(p.selected?"border-amber-400":"border-zinc-700")}>
      <input type="checkbox" checked={p.selected} onChange={e=>choose(e.target.checked?[...selected,p.id]:selected.filter(id=>id!==p.id))}/> {p.label}
      <span className="block text-xs text-zinc-400">{p.error?"상태 확인 필요":p.ticker+" · "+p.lastDate+" · $"+p.lastClose}</span>
    </label>)}</div>
    {!plans.length && <p>운용 중인 무한매수법 계좌가 없습니다.</p>}
    <details className="text-sm text-zinc-400 mb-3"><summary>다른 주문 방식</summary>
      <div className="flex gap-2 my-2">{[["net","LOC 상계"],["sum","동일가 합산"],["separate","전략별 보기"]].map(([id,label])=><button key={id} aria-pressed={mode===id} className="rounded border border-zinc-600 px-2 py-2 aria-pressed:text-amber-300" onClick={()=>choose(selected,id)}>{label}</button>)}</div>
    </details>
    {!net && <button className="text-amber-300 mb-3" onClick={()=>choose(selected,"net")}>LOC 상계로 돌아가기</button>}
    {net&&!netting&&<p>같은 종목의 전략을 2개 이상 선택하면 상계표가 표시됩니다.</p>}
    {netting&&!stale&&!errors.length&&<h3 className="font-bold text-amber-300 mb-2">{active[0].ticker} · {active.length}개 전략 상계 후 주문표</h3>}
    {netting && originals.some(r=>r.type==="LOC"&&r.side==="buy"&&r.price>Math.floor(Math.round(active[0].lastClose*100)*130/100)/100)&&<p className="text-amber-300 text-xs">종가 상계 후 순매수에만 +30% 상한을 적용합니다. 상한 초과 시 장 마감에서 미체결을 확인하세요. 매도 주문 가능 가격은 증권사에서 확인하세요.</p>}
    {netting && <details className="text-sm mb-3"><summary>상계 전 원주문 보기 (주문용 아님)</summary>{originals.map(r=><p key={r.key}>{r.type} {r.side==="buy"?"매수":"매도"} {r.price} · {r.allocations.map(a=>a.label+" "+a.qty+"주").join(" / ")}</p>)}</details>}
    {active.flatMap(p=>p.notes.map((n,i)=><p className="text-xs text-amber-300" key={`${p.id}:${i}`}>{p.label}: {n}</p>))}
    {stale && <p className="text-amber-300 my-3">기준일이 없거나 같은 종목의 기준 날짜/종가가 다릅니다. 각 전략의 최신 상태를 확인하기 전 복사를 차단합니다.</p>}
    {conflict && <p className="text-red-300 my-3">매수·매도 가격 구간이 겹칩니다. {netting?"장중 지정가는 상계 대상에서 제외됩니다.":"상계하거나 가격을 바꾸지 않았습니다."} 한 증권계좌에서 그대로 제출하지 말고 충돌 주문을 검토하세요. 일괄 복사는 차단합니다.</p>}
    {errors.map((e,i)=><p key={i} className="text-red-300">{e}</p>)}
    {netting && rows.length>0 && <p className="text-xs text-zinc-400">LOC 비고는 해당 가격이 종가일 때의 전략별 누계입니다. 주문은 수량 열만 입력하세요.</p>}
    {rows.length>0 && <div className="overflow-x-auto my-3"><table className="w-full text-sm"><thead><tr>{["종목","방향","유형·시간","가격","수량",netting?"비고":"전략별 주문",...(conflict?["확인"]:[])].map(h=><th className="p-2 text-left" key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map(r=><tr key={r.key} className="border-t border-zinc-800"><td className="p-2">{r.ticker}</td><td className={r.side === "buy" ? "text-red-300" : "text-blue-300"}>{r.side === "buy" ? "매수" : "매도"}</td><td>{r.type}<div className="text-xs">{r.session}</div></td><td>{r.price == null ? "MOC" : `$${r.price.toFixed(2)}`}</td><td>{r.qty}주</td>{netting?<td className="text-xs text-zinc-300 min-w-28">{orderNote(r,originals)}</td>:<td className="text-xs">{r.allocations.map((a,i)=><div key={i}>{a.label}: {a.qty}주 ({a.orderLabel})</div>)}</td>}{conflict&&<td className="text-red-300">{r.conflict ? "충돌" : ""}</td>}</tr>)}</tbody></table></div>}
    {(!net||netting)&&<button onClick={copy} disabled={!rows.length || conflict || stale || errors.length > 0 || (net && !netting)} className="px-4 py-2 bg-amber-400 text-zinc-950 rounded disabled:opacity-30">주문표 복사</button>}
    <button onClick={()=>refresh(n=>n+1)} className="ml-3 px-4 py-2 border border-zinc-600 rounded">새로고침</button>
    {netting && !conflict && !stale && !errors.length && <NetClose key={JSON.stringify(active.map(p=>[p.id,p.snapshot]))} plans={active} rows={rows} onDone={()=>setMessage("선택한 전략에 장 마감을 기록했습니다. 개별 입력은 필요 없습니다.")}/>}
    {message && <p role="status" className="text-xs text-amber-300 mt-2">{message}</p>}
  </div>;
}
