import test from "node:test";
import assert from "node:assert/strict";
import { netOrders } from "../features/combinedOrders.js";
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
test("장중 지정가와 MOC 유지, 혼합 종목 거부", () => {
  const p = plan("buy", 30, 4);
  for (const type of ["LIMIT", "MOC"])
    assert.ok(
      netOrders([p, plan("sell", 29, 3, type)]).some(
        (o) => o.type === type && o.qty === 3 && o.conflict,
      ),
    );
  assert.throws(() => netOrders([p, { ...p, ticker: "TQQQ" }]));
});
