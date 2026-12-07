// 일반모드 전반전의 매수분. 매도에 따른 T 조정은 호출부에서 별도로 적용한다.
export function firstHalfBuyIncrement(orders, filledBuys, buyQty, close) {
  if (buyQty === 0) return 0;
  const closeQty = Math.floor(orders.info.per / close + 1e-9);
  if (buyQty >= Math.max(1, closeQty)) return 1;

  const original = orders.info.uncappedBuys;
  const merged = original && orders.buys[0];
  if (merged && orders.buys.length === 1 && close <= merged.price && buyQty >= merged.qty) return 1;

  // 원래 주문의 별지점·평단을 실제 제출한 LOC에 대응시킨다.
  // 상한 이상인 주문은 모두 같은 LOC 한 줄의 체결로 확인한다.
  const plan = original || orders.buys;
  if (!plan.some(order => order.label === "평단")) return 0.5;
  const coreOrders = plan.filter(order => order.label !== "");
  const fullyFilled = coreOrders.every(order => {
    const submitted = merged && filledBuys.some(f => f.label === merged.label) && order.price >= merged.price ? merged : order;
    return filledBuys.some(fill => fill.type === "LOC" && fill.label === submitted.label
      && fill.price === submitted.price && fill.qty >= submitted.qty);
  });
  return fullyFilled ? 1 : 0.5;
}
