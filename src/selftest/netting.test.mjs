import test from "node:test";
import assert from "node:assert/strict";
import { netOrders, orderNote } from "../features/combinedOrders.js";
const plan = (side, price, qty, type = "LOC") => ({
  selected: true,
  ticker: "SOXL",
  orders: [{ side, price, qty, type }],
});
test("LOC 상계 예시 및 1센트 경계", () => {
  const plans = [
    plan("sell", 30, 100),
    plan("buy", 32, 30),
    plan("buy", 32, 20),
  ];
  assert.deepEqual(
    netOrders(plans).map((r) => [r.side, r.price, r.qty]),
    [
      ["buy", 29.99, 50],
      ["sell", 32.01, 50],
      ["sell", 30, 50],
    ],
  );
});
test("사다리·동가·다중 주문에서 순수량과 종가 현금흐름 보존", () => {
  for (let k = 1; k <= 100; k++) {
    const plans = Array.from({ length: 23 }, (_, i) =>
      plan(
        i % 3 ? "buy" : "sell",
        (2900 + ((k * i) % 200)) / 100,
        1 + ((k + i) % 13),
      ),
    );
    const rows = netOrders(plans);
    assert.ok(rows.every((r) => !r.conflict));
    for (const r of rows) assert.equal(r.allocations.reduce((n,a)=>n+a.qty,0),r.qty);
    for (let c = 2899; c <= 3101; c++) {
      const net = (orders) =>
        orders.reduce(
          (n, o) =>
            n +
            (o.side === "buy"
              ? o.price >= c / 100
                ? o.qty
                : 0
              : o.price <= c / 100
                ? -o.qty
                : 0),
          0,
        );
      const expected = net(plans.flatMap((p) => p.orders));
      assert.equal(net(rows), expected);
      assert.equal(-net(rows) * c, -expected * c);
    }
  }
});
test("장중 지정가 유지, 혼합 종목 거부", () => {
  const p = plan("buy", 30, 4);
  for (const type of ["LIMIT"])
    assert.ok(
      netOrders([p, plan("sell", 29, 3, type)]).some(
        (o) => o.type === type && o.qty === 3 && o.conflict,
      ),
    );
  assert.throws(() => netOrders([p, { ...p, ticker: "TQQQ" }]));
});
test("비고는 각 행에 포함된 수량만 표시한다", () => {
  const plans = [
    plan("sell",30,100), plan("buy",32,30), plan("buy",32,20),
    plan("sell",40,2,"LIMIT"), plan("buy",28,7)
  ].map((p,id)=>({...p,id,label:"무매"+id}));
  const notes=Object.fromEntries(netOrders(plans).map(r=>[r.price,orderNote(r)]));
  assert.equal(notes[30],"무매0 50주");
  assert.equal(notes[32.01],"무매0 50주");
  assert.equal(notes[29.99],"무매1 30주 + 무매2 20주");
  assert.equal(notes[28],"무매4 7주");
  assert.equal(notes[40],"무매3 2주");
});

test("상한 통합 시 동일 계좌를 합산하고 MOC 상계분은 제외한다",()=>{
  const plans=[plan("buy",56,10),plan("buy",54,3),plan("sell",null,4,"MOC")]
    .map((p,id)=>({...p,id,label:"무매"+id,lastClose:38.2}));
  plans[0].orders.push(...plan("buy",52,2).orders);
  const rows=netOrders(plans);
  assert.equal(orderNote(rows.find(r=>r.price===49.66)),"무매0 8주 + 무매1 3주");
  assert.equal(orderNote(rows.find(r=>r.price===56.01)),"무매2 4주");
  plans[2].orders[0].qty=20;
  assert.equal(orderNote(netOrders(plans).find(r=>r.type==="MOC")),"무매2 5주");
});

import { closingFills } from "../features/closingFills.js";
test("MOC와 LOC의 내부 상계 · 전체 가격대 현금과 순수량, 단방향 검증",()=>{
  for(const q of [10,40,50]){
    const plans=[plan("sell",null,q,"MOC"),plan("buy",45,30),plan("buy",43,10),plan("sell",48,6)].map((p,id)=>({...p,id}));
    const rows=netOrders(plans);
    assert.ok(rows.every(o=>!o.conflict));
    for(let c=1;c<=6000;c++){
      const price=c/100;
      const expected=(c<=4500?30:0)+(c<=4300?10:0)-q-(c>=4800?6:0);
      const gross=rows.reduce((n,o)=>n+(o.type==="MOC"||(o.side==="buy"?price<=o.price:price>=o.price)?o.qty:0),0);
      const r=closingFills(plans,rows,price);
      assert.equal(gross,Math.abs(expected));
      assert.equal(r.delta,expected);
      const cash=[...r.fills.values()].flat().reduce((n,o)=>n+(o.side==="buy"?-1:1)*o.qty*Math.round(o.fillPrice*100),0);
      assert.equal(cash+expected*c,0);
    }
  }
});
test("상한보다 상계 우선 · $50에서 151주 대신 141주 매도",()=>{
  const plans=[plan("sell",42.64,46),plan("sell",43.95,105),plan("buy",53.06,9),plan("buy",52.69,1)].map((p,id)=>({...p,id,lastClose:38.20}));
  const rows=netOrders(plans);
  assert.equal(closingFills(plans,rows,50).delta,-141);
  assert.equal(closingFills(plans,rows,53.07).delta,-151);
  const partial=closingFills(plans,rows,50,"100");
  assert.equal(partial.delta,-100);
  assert.equal(partial.fills.get(1)[0].qty,64);
  assert.throws(()=>closingFills(plans,rows,50,"142"));
});
test("순매수 상한 초과와 부분 체결 · 애프터장 실제 단가 별도 기록",()=>{
  const plans=[plan("buy",54,20),plan("sell",40,5)].map((p,id)=>({...p,id,lastClose:38.2}));
  const rows=netOrders(plans);
  const skip=closingFills(plans,rows,50);
  assert.equal(skip.target,15);assert.equal(skip.delta,0);assert.equal(skip.crossed,5);
  const r=closingFills(plans,rows,50,"0","15","50.2");
  assert.deepEqual(r.fills.get(0).map(o=>[o.qty,o.fillPrice]),[[5,50],[15,50.2]]);
  assert.equal(closingFills(plans,rows,45,"4","11","45.2").delta,15);
  assert.throws(()=>closingFills(plans,rows,45,"4","12","45.2"));
});
