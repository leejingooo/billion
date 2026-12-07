// 주문 가격/방향을 변경하거나 상계하지 않는 표시 전용 집계.
export function combineOrders(plans, sameBrokerAccount = false) {
  const groups = new Map();
  for (const plan of plans) {
    if (plan.archived || !plan.selected) continue;
    if (!["SOXL", "TQQQ"].includes(plan.ticker))
      throw Error(`${plan.label}: 종목을 확인하세요.`);
    for (const [index, order] of plan.orders.entries()) {
      if (
        !(Number.isInteger(order.qty) && order.qty > 0) ||
        !["buy", "sell"].includes(order.side) ||
        !["LOC", "LIMIT", "MOC"].includes(order.type) ||
        (order.type !== "MOC" &&
          !(Number.isFinite(order.price) && order.price > 0))
      ) {
        throw new Error(`${plan.label}: 유효하지 않은 주문입니다.`);
      }
      const session =
        order.session ||
        (order.type === "LIMIT" ? "프리·본·애프터" : "본장 종가");
      const key = JSON.stringify([
        sameBrokerAccount ? "shared" : plan.id,
        plan.ticker,
        order.side,
        order.type,
        order.price,
        session,
      ]);
      if (!groups.has(key))
        groups.set(key, {
          key,
          ticker: plan.ticker,
          side: order.side,
          type: order.type,
          price: order.price,
          session,
          qty: 0,
          allocations: [],
          conflict: false,
        });
      const row = groups.get(key);
      row.qty += order.qty;
      if (!Number.isSafeInteger(row.qty))
        throw Error("합산 수량 범위를 초과했습니다.");
      row.allocations.push({
        accountId: plan.id,
        label: plan.label,
        qty: order.qty,
        orderIndex: index,
        orderLabel: order.label || "사다리",
      });
    }
  }
  const rows = [...groups.values()];
  if (sameBrokerAccount)
    for (const buy of rows.filter((o) => o.side === "buy")) {
      for (const sell of rows.filter(
        (o) => o.side === "sell" && o.ticker === buy.ticker,
      )) {
        // LIMIT는 장중 체결도 가능하므로 겹침은 보수적 경고이며 체결 예측이 아니다.
        if (
          buy.type === "MOC" ||
          sell.type === "MOC" ||
          buy.price >= sell.price
        )
          buy.conflict = sell.conflict = true;
      }
    }
  return rows.sort(
    (a, b) =>
      a.ticker.localeCompare(b.ticker) ||
      a.side.localeCompare(b.side) ||
      (b.price ?? 0) - (a.price ?? 0),
  );
}

// On a cent grid, signed demand drops at each sell price and one cent
// above each buy price. Split each drop into its positive and negative legs.
export function netOrders(plans) {
  const original = combineOrders(plans, true);
  if (new Set(plans.map((p) => p.ticker)).size !== 1)
    throw Error("한 종목씩 선택하세요.");
  const drops = new Map();
  let demand = 0;
  for (const row of original) {
    if (row.type === "MOC") {
      if (row.side !== "sell" || row.session !== "본장 종가") throw Error("본장 MOC 매도만 지원합니다.");
      demand -= row.qty;
      continue;
    }
    if (row.type !== "LOC") continue;
    const cents = Math.round(row.price * 100);
    if (
      row.session !== "본장 종가" ||
      cents / 100 !== row.price ||
      !Number.isSafeInteger(cents + 1)
    )
      throw Error("본장 1센트 단위 LOC만 지원합니다.");
    const buy = row.side === "buy";
    const at = cents + Number(buy);
    if (buy) demand += row.qty;
    drops.set(at, (drops.get(at) || 0) + row.qty);
  }
  const orders = [];
  // If even the lowest close needs a sale, only that minimum is unconditional.
  if (demand < 0) orders.push({type:"MOC",side:"sell",price:null,qty:-demand});
  for (const [at, qty] of [...drops].sort(([a], [b]) => a - b)) {
    const next = demand - qty;
    if (![demand, next, qty].every(Number.isSafeInteger))
      throw Error("수량 범위 초과");
    const buys = Math.max(demand, 0) - Math.max(next, 0);
    if (buys && at > 1)
      orders.push({
        type: "LOC",
        side: "buy",
        price: (at - 1) / 100,
        qty: buys,
      });
    if (qty > buys)
      orders.push({
        type: "LOC",
        side: "sell",
        price: at / 100,
        qty: qty - buys,
      });
    demand = next;
  }
  const close = plans.find(p=>p.selected&&!p.archived)?.lastClose;
  const cap = close == null ? Infinity : Math.floor(Math.round(close*100)*130/100)/100;
  if (close != null) {
    for (const o of orders) if (o.side==="buy") o.price=Math.min(o.price,cap);
  }
  const rows = combineOrders(
    [
      ...plans.map((p) => ({
        ...p,
        orders: p.orders.filter((o) => o.type === "LIMIT"),
      })),
      {
        selected: true,
        ticker: plans[0].ticker,
        label: "상계 후 순주문",
        orders: orders.map((o) => ({ ...o, label: "LOC" })),
      },
    ],
    true,
  );
  attachSources(rows, original, cap);
  return rows;
}

// Match in closing-fill priority order. A matched pair contributes only
// below the sell threshold (buy) or above the buy threshold (sell).
function attachSources(rows, original, cap) {
  const targets = new Map();
  for (const row of rows) {
    if (row.type === "LIMIT") continue;
    row.allocations = [];
    targets.set(row.side + ":" + row.price, row);
  }
  function add(side, price, source, qty) {
    const target = targets.get(side + ":" + (side === "buy" ? Math.min(price, cap) : price));
    if (!target) throw Error("상계 주문 출처를 확인하세요.");
    target.allocations.push({ ...source, qty });
  }
  const lots = side => original
    .filter(r => r.side === side && r.type !== "LIMIT")
    .map(r => ({ price: r.type === "MOC" ? null : r.price, parts: r.allocations }))
    .sort((a,b) => side === "buy" ? b.price-a.price : a.price-b.price)
    .flatMap(r => r.parts.map(source => ({ price:r.price, source, left:source.qty })));
  const buys = lots("buy"), sells = lots("sell");
  let i = 0, j = 0;
  while (i < buys.length && j < sells.length) {
    const b = buys[i], s = sells[j];
    if (s.price !== null && b.price < s.price) break;
    const qty = Math.min(b.left, s.left);
    if (s.price > 0.01) add("buy", (Math.round(s.price*100)-1)/100, b.source, qty);
    add("sell", (Math.round(b.price*100)+1)/100, s.source, qty);
    b.left -= qty;
    s.left -= qty;
    if (!b.left) i++;
    if (!s.left) j++;
  }
  for (const [side, parts] of [["buy", buys], ["sell", sells]])
    for (const p of parts) if (p.left) add(side, p.price, p.source, p.left);
  for (const r of targets.values())
    if (r.allocations.reduce((n,a) => n+a.qty, 0) !== r.qty)
      throw Error("상계 주문과 가상계좌별 수량이 일치하지 않습니다.");
}

export function orderNote(row) {
  const groups = new Map();
  for (const a of row.allocations) {
    const key = a.accountId ?? a.label;
    const group = groups.get(key) ?? { label:a.label, qty:0 };
    group.qty += a.qty;
    groups.set(key, group);
  }
  return [...groups.values()].map(g => g.label + " " + g.qty + "주").join(" + ");
}
