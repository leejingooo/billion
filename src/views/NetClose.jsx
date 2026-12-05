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
  const [actual, setActual] = useState("");
  const [limits, setLimits] = useState({});
  const [error, setError] = useState("");
  const close = Number(price);
  const valid =
    close > 0 &&
    Math.round(close * 100) / 100 === close &&
    Number.isFinite(close);
  const filled = (o) =>
    o.type === "MOC" ||
    (o.side === "buy" ? close <= o.price : close >= o.price);
  const closing = rows.filter((o) => o.type !== "LIMIT" && filled(o));
  const delta = closing.reduce(
    (n, o) => n + (o.side === "buy" ? o.qty : -o.qty),
    0,
  );
  let preview = [],
    issue = "";
  if (valid)
    try {
      preview = plans.map((p) => {
        const s = JSON.parse(p.snapshot);
        const fills = p.orders
          .filter((o) =>
            o.type === "LIMIT" ? Number(limits[p.id]) > 0 : filled(o),
          )
          .map((o) => ({
            ...o,
            fillPrice: o.type === "LIMIT" ? Number(limits[p.id]) : close,
          }));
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
    (n, { p, o }) => n + (Number(limits[p.id]) > 0 ? o.qty : 0),
    0,
  );
  const ready =
    valid &&
    !issue &&
    date > plans[0].lastDate &&
    actual !== "" &&
    Number(actual) === expected &&
    expected === preview.reduce((n, r) => n + r.before, 0) + delta - limitQty &&
    limitOrders.every(
      ({ p, o }) =>
        Number(limits[p.id]) >= o.price ||
        (limits[p.id] === "0" && close < o.price),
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
        선택한 전략이 해당 종목 보유분 전부일 때 사용하세요. 부분 체결·추가
        거래·별지점 수동 변경 시 개별 정산하세요.
      </p>
      <div className="flex flex-wrap gap-3">
        <label>
          미국 거래일{" "}
          <input
            className={field}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label>
          종가 ${" "}
          <input
            className={field}
            type="number"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
      </div>
      {date && date <= plans[0].lastDate && (
        <p>기준일 이후 거래일을 선택하세요.</p>
      )}
      {limitOrders.map(({ p, o }) => (
        <label className="block" key={p.id}>
          {p.label} 지정가 매도 {o.qty}주 ≥ ${o.price} · 전량 체결가{" "}
          <input
            className={field}
            type="number"
            placeholder="미체결은 0"
            value={limits[p.id] ?? ""}
            onChange={(e) => setLimits({ ...limits, [p.id]: e.target.value })}
          />
        </label>
      ))}
      {valid && !issue && (
        <>
          <p>
            종가 순체결 {delta > 0 ? "+" : ""}
            {delta}주 · 장중 매도 {limitQty}주 · 상계{" "}
            {Math.min(
              ...["buy", "sell"].map((side) =>
                sum(
                  plans.flatMap((p) =>
                    p.orders.filter(
                      (o) => o.type === "LOC" && o.side === side && filled(o),
                    ),
                  ),
                ),
              ),
            )}
            주
          </p>
          {preview.map(({ p, ns, buy, sell }) => (
            <p key={p.id}>
              {p.label} · 가상 매수 {buy}주 / 매도 {sell}주 → 보유 {ns.shares}주
              · 평단 ${ns.avg.toFixed(2)} · T {+ns.T.toFixed(5)}
            </p>
          ))}
          <label className="block">
            예상 합계 {expected}주 · 실제 장 마감 보유량{" "}
            <input
              className={field}
              type="number"
              value={actual}
              onChange={(e) => setActual(e.target.value)}
            />
          </label>
          {actual !== "" && Number(actual) !== expected && (
            <p className="text-amber-300">보유수량 불일치 · 저장 차단</p>
          )}
        </>
      )}
      <button
        disabled={!ready}
        onClick={save}
        className="bg-amber-400 text-black p-2 rounded disabled:opacity-30"
      >
        전량 체결 내역 확인 후 일괄 기록
      </button>
      <p role="alert">{issue || error}</p>
    </section>
  );
}
