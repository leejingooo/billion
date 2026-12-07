// Internal crossing fills at the close. A shortfall affects only the net side.
// Price priority, then stable strategy/order order for equal prices.
export function closingFills(plans, rows, close, partial="", extra="", price="") {
  const eligible=o=>o.type==="MOC" || (o.type==="LOC" && (o.side==="buy"?close<=o.price:close>=o.price));
  const signed=(n,o)=>n+(o.side==="buy"?o.qty:-o.qty);
  const submitted=rows.filter(eligible).reduce(signed,0);
  const raw=plans.flatMap(p=>p.orders.filter(eligible).map(o=>({...o,id:p.id})));
  const target=raw.reduce(signed,0);
  if(submitted!==target && !(target>0 && submitted===0)) throw Error("상계 수량 계산 불일치");
  const done=partial===""?Math.abs(submitted):Number(partial);
  const add=Number(extra);
  if(!Number.isSafeInteger(done)||done<0||done>Math.abs(submitted))throw Error("종가 체결 수량을 확인하세요.");
  if(!Number.isSafeInteger(add)||add<0||add>Math.max(0,target-done)||
     (add>0?!(Number.isFinite(+price)&&+price>0):price!==""))throw Error("애프터장 매수 수량과 가격을 확인하세요.");
  const priority=o=>o.type==="MOC"?-Infinity:o.side==="buy"?-o.price:o.price;
  const fills=new Map(plans.map(p=>[p.id,[]]));
  const buy=raw.filter(o=>o.side==="buy").reduce((n,o)=>n+o.qty,0);
  const crossed=Math.min(buy,buy-target);
  const delta=Math.sign(submitted)*done;
  const budget={buy:crossed+Math.max(0,delta),sell:crossed+Math.max(0,-delta)};
  let left=add;
  for(const o of raw.sort((a,b)=>priority(a)-priority(b))){
    const qty=Math.min(o.qty,budget[o.side]);
    budget[o.side]-=qty;
    if(qty)fills.get(o.id).push({...o,qty,fillPrice:close});
    if(left && o.side==="buy" && qty<o.qty){
      const q=Math.min(left,o.qty-qty);
      fills.get(o.id).push({...o,type:"MANUAL",qty:q,fillPrice:+price});
      left-=q;
    }
  }
  if(left||budget.buy||budget.sell)throw Error("체결 배분 오류");
  return {fills,delta:delta+add,submitted,target,crossed};
}
