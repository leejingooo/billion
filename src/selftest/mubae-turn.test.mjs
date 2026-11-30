import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { firstHalfBuyIncrement } from "../features/mubaeTurn.js";
import { mergeCappedBuys } from "../features/mubaeBuyCap.js";

const initial = {initialized:true,ticker:"SOXL",split:20,cash:44164.29,shares:15,avg:146.25,T:1,
  mode:"general",revFirst:false,cycle:2,cycleStartCash:46358.04,realizedTotal:0,
  closes:[146.25],lastClose:146.25,bigPct:10,history:[]};
function engine(type) {
  const src=readFileSync(new URL(`../programs/${type}/App.jsx`,import.meta.url),"utf8");
  const ctx=vm.createContext({ mergeCappedBuys, firstHalfBuyIncrement });
  vm.runInContext(src.split("/* ---------------- UI ---------------- */")[0].replace(/^import .*;\n/gm,""),ctx);
  return vm.runInContext("({getOrders,simulateFills,applyDay,buyTurnIncrement})",ctx);
}
for(const type of ["mubaeMulti","mubaeSingle"]) {
  const e=engine(type);
  const state=type==="mubaeSingle"?{...initial,cash:initial.cash*39/19}:initial;
  const fill=(qty,price,label="")=>({qty,fillPrice:price,label,type:"LOC"});
  const day=(s,buys,sells=[])=>e.applyDay(s,{date:"test",close:buys[0]?.fillPrice || 160,
    filledBuys:buys,filledSells:sells}).ns;
  test(`${type}: +30% 상한으로 전부 합쳐진 주문의 전량·부분·미체결`, () => {
    const s = { ...state, lastClose: 30 };
    const orders = e.getOrders(s);
    assert.ok(orders.info.uncappedBuys.length > 1);
    assert.equal(orders.buys.length, 1);
    const [order] = orders.buys;
    for (const close of [order.price, order.price - 1]) {
      const { fb, fs } = e.simulateFills(s, orders, close, false);
      assert.equal(fb[0].qty, order.qty);
      assert.ok(order.qty < Math.floor(orders.info.per / close));
      const settle = buys => e.applyDay(s, { date: "test", close, filledBuys: buys, filledSells: fs }).ns.T;
      assert.equal(settle(fb), s.T + 1);
      assert.equal(settle([{ ...fb[0], qty: order.qty - 1 }]), s.T + 0.5);
      assert.equal(settle([]), s.T);
    }
  });
  test(`${type}: 상한에 평단 주문까지 합쳐지면 아래 사다리 체결과 독립적으로 1회분`, () => {
    const s = { ...state, lastClose: 100 };
    const orders = e.getOrders(s);
    const close = 120;
    const { fb } = e.simulateFills(s, orders, close, false);
    const [merged] = fb;
    assert.equal(merged.price, 130);
    assert.ok(orders.buys.length > 1);
    assert.ok(merged.qty < Math.floor(orders.info.per / close));
    const settle = buys => e.applyDay(s, { date: "test", close, filledBuys: buys, filledSells: [] }).ns.T;
    assert.equal(settle([merged]), s.T + 1);
    assert.equal(settle([{ ...merged, qty: merged.qty - 1 }]), s.T + 0.5);
    const starOnly = { ...s, lastClose: 120 };
    const starOrders = e.getOrders(starOnly);
    const starClose = starOrders.buys[0].price;
    assert.ok(starClose > s.avg);
    const fills = e.simulateFills(starOnly, starOrders, starClose, false);
    assert.equal(day(starOnly, fills.fb).T, s.T + 0.5);
  });
  test(`${type}: 일반 별지점·평단 전량 체결은 사다리 체결 수와 관계없이 1회분`, () => {
    const split = type === "mubaeSingle" ? 40 : 20;
    const s = { ...state, T: split / 5, cash: 539.23 * (split - split / 5), avg: 69.75, lastClose: 70 };
    const orders = e.getOrders(s);
    assert.equal(orders.info.uncappedBuys, undefined);
    const close = 30;
    const { fb, fs } = e.simulateFills(s, orders, close, false);
    assert.equal(fs.length, 0);
    const [star, avg, ...ladders] = fb;
    assert.match(star.label, /별지점/);
    assert.equal(avg.label, "평단");
    assert.equal(ladders.length, 8);
    const settle = buys => day(s, buys).T - s.T;
    assert.ok(fb.reduce((sum, o) => sum + o.qty, 0) < Math.floor(orders.info.per / close));
    assert.equal(settle(fb), 1);
    assert.equal(settle([star, avg, ladders[0]]), 1);
    assert.equal(settle([star, avg]), 1);
    assert.equal(settle([star, ladders[0]]), 0.5);
    assert.equal(settle([star, { ...avg, qty: avg.qty - 1 }, ladders[0]]), 0.5);
    assert.equal(settle([avg, ladders[0]]), 0.5);
    // 별지점만 상한에 걸려도 별도 평단 LOC까지 모두 체결되면 1회분.
    const capped = e.getOrders({ ...s, lastClose: 55 });
    assert.ok(capped.info.uncappedBuys);
    const cappedFills = e.simulateFills(s, capped, close, false).fb;
    assert.equal(day({ ...s, lastClose: 55 }, cappedFills).T - s.T, 1);
  });
  test(`${type}: 9/25 기존 주문가격 보존, 6+사다리1주 → +0.5`,()=>{
    const o=e.getOrders(state);
    assert.equal(o.buys.find(x=>x.label==="").price,154.96);
    const f=e.simulateFills(state,o,146.33,false);
    if(type==="mubaeMulti") assert.equal(f.fb.reduce((n,o)=>n+o.qty,0),7);
    assert.equal(e.buyTurnIncrement(state,[fill(6,146.33,"별지점"),fill(1,146.33)]),.5);
    const ns=day(state,[fill(6,146.33,"별지점"),fill(1,146.33)]);
    assert.equal(ns.T,1.5); assert.equal(ns.shares,22);
    assert.ok(Math.abs(ns.cash-(state.cash-1024.31))<1e-8);
  });
  test(`${type}: 9/30 7+사다리1주 → +0.5`,()=>{
    const s={...state,T:3.5,shares:45,avg:145.66333333333336,cash:39803.19,lastClose:142.29};
    if(type==="mubaeSingle") s.cash*=36.5/16.5;
    assert.equal(e.getOrders(s).buys.find(o=>o.label==="").price,150.77);
    assert.equal(day(s,[fill(7,147,"별지점"),fill(1,147)]).T,4);
  });
  test(`${type}: 체결 라벨 아닌 수량으로 판정`,()=>{
    for(const label of ["평단","별지점","",undefined]) {
      assert.equal(e.buyTurnIncrement(state,[fill(7,146.33,label)]),.5);
      assert.equal(e.buyTurnIncrement(state,[fill(15,146.33,label)]),1);
    }
    assert.equal(e.buyTurnIncrement(state,[fill(1,146.33,"평단")]),null);
    assert.equal(e.buyTurnIncrement(state,[fill(0,146.33,"평단")]),0);
  });
  test(`${type}: 정상 별지점 정수 내림 수량 및 원문 p.6 예시`,()=>{
    const split=type==="mubaeSingle"?40:20, T=split/5;
    const s={...state,T,cash:539.23*(split-T),avg:69.75,lastClose:70};
    const o=e.getOrders(s);
    assert.deepEqual(Array.from(o.buys.slice(0,4),o=>[o.price,o.qty]),[[78.11,3],[69.75,4],[67.4,1],[59.91,1]]);
    for(const [price,expected] of [[70,.5],[69.75,1],[65,1]]) {
      const f=e.simulateFills(s,o,price,false);
      assert.equal(e.buyTurnIncrement(s,f.fb),expected);
    }
  });
  test(`${type}: 종가 기준 정수 1회분과 부분·다중가격 체결을 자동 처리`,()=>{
    const split=type==="mubaeSingle"?40:20;
    const s={...state,cash:500*(split-state.T)};
    const settle=buys=>e.applyDay(s,{date:"test",close:119,filledBuys:buys,filledSells:[]}).ns;
    assert.equal(settle([fill(4,119)]).T,2); // $476 체결로 1회분 충족
    assert.equal(settle([fill(2,119),fill(2,120)]).T,2);
    assert.equal(settle([fill(3,119)]).T,1.5);
    assert.equal(settle([fill(5,119)]).T,2);
    assert.equal(settle([]).T,1);
  });
  test(`${type}: 매도 곱셈·후반전·첫매수·리버스 불변`,()=>{
    const sell=(type,label)=>({qty:3,fillPrice:170,type,label});
    assert.equal(day(state,[],[sell("LOC","쿼터매도")]).T,.75);
    assert.equal(day(state,[fill(7,146.33)],[sell("LIMIT","지정가")]).T,.75);
    const split=type==="mubaeSingle"?40:20;
    assert.equal(day({...state,T:split/2},[fill(1,100)]).T,split/2+1);
    assert.equal(day({...state,shares:0,T:0,avg:0},[fill(1,100)]).T,1);
    const rev=day({...state,mode:"reverse",T:split-1.5},[fill(1,90)]);
    assert.equal(rev.T,split-1.5+1.5*.25);
  });
}

test("멀티: TQQQ/SOXL ×20/40 전반전 수량 판정",()=>{
  const e=engine("mubaeMulti");
  for(const ticker of ["TQQQ","SOXL"]) for(const split of [20,40]) {
    const s={...initial,ticker,split,T:2,cash:2000*(split-2),avg:100};
    for(const [qty,inc] of [[10,.5],[20,1]]) assert.equal(e.buyTurnIncrement(s,[{qty,fillPrice:100,label:""}]),inc);
  }
});
