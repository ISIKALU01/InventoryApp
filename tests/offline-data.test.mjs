// Run with: npm test
// The offline answers (public/offline-data.js) must match what the server
// would return for the same filters and page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const sandbox = { URL, URLSearchParams };
sandbox.self = sandbox;
vm.runInNewContext(readFileSync(new URL("../public/offline-data.js", import.meta.url), "utf8"), sandbox);
const { sellapadApiKey, sellapadDatasetKey, sellapadFindList, sellapadAnswer } = sandbox;

const API = "http://localhost:8000/api";
const ask = (path, dataset, ctx = {}) => {
  const url = new URL(`${API}${path}`);
  const spec = sellapadFindList(url.pathname.replace("/api", ""));
  assert.ok(spec, `no offline list for ${path}`);
  const answer = sellapadAnswer(spec, { savedAt: 1, template: {}, ...dataset }, url, {
    permissions: [],
    dataset: () => null,
    ...ctx,
  });
  // Made in the service worker's sandbox: compare as plain JSON
  return answer === null ? null : JSON.parse(JSON.stringify(answer));
};

test("one cache key however the query is written", () => {
  assert.equal(sellapadApiKey(`${API}/x?b=2&a=1&c=`), `${API}/x?a=1&b=2`);
  assert.equal(sellapadApiKey(`${API}/x?page=1&filter=`), `${API}/x`);
  assert.equal(sellapadApiKey(`${API}/x?page=2`), `${API}/x?page=2`);
  assert.equal(sellapadDatasetKey(API, "/follow-up", { include_closed: 1, z: "" }), `${API}/__offline__/follow-up?include_closed=1`);
});

const payments = Array.from({ length: 60 }, (_, i) => ({
  id: 60 - i,
  status: i % 3 === 0 ? "paid" : i % 3 === 1 ? "requested" : "held",
  supplier: { id: i % 2 ? 4 : 7 },
  purchase_order: { id: 100 + (i % 5) },
}));

test("filters and pages a list like Laravel does", () => {
  const all = ask("/supplier-payments", { items: payments });
  assert.equal(all.total, 60);
  assert.equal(all.last_page, 3);
  assert.equal(all.data.length, 25);
  assert.equal(all.from, 1);
  assert.equal(all.to, 25);

  const paid = ask("/supplier-payments?status=paid&supplier_id=7&page=1", { items: payments });
  assert.ok(paid.data.every((p) => p.status === "paid" && p.supplier.id === 7));
  assert.equal(paid.total, payments.filter((p) => p.status === "paid" && p.supplier.id === 7).length);

  const page2 = ask("/supplier-payments?page=2", { items: payments });
  assert.equal(page2.data[0].id, 35, "order is kept: page 2 starts at the 26th row");
  assert.equal(ask("/supplier-payments?page=9", { items: payments }).data.length, 0);
});

test("a filter the offline copy doesn't know is never guessed", () => {
  assert.equal(ask("/supplier-payments?colour=red", { items: payments }), null);
});

test("My tasks follows the user's permissions", () => {
  const mine = ask("/supplier-payments?mine=1", { items: payments }, { permissions: ["supplier-payments.check"] });
  assert.ok(mine.total > 0);
  assert.ok(mine.data.every((p) => p.status === "requested"));
  assert.equal(ask("/supplier-payments?mine=1", { items: payments }).total, 0);
});

test("a store's transfers are the ones out of it or into it", () => {
  const items = [
    { id: 3, from_store_id: 1, to_store_id: 2 },
    { id: 2, from_store_id: 2, to_store_id: 3 },
    { id: 1, from_store_id: 3, to_store_id: 1 },
  ];
  assert.deepEqual(ask("/stock-transfers?store_id=1", { items }).data.map((t) => t.id), [3, 1]);
});

test("follow-up works out its summary for the supplier chosen", () => {
  const items = [
    { id: 1, supplier: { id: 4 }, purchase_type: "standard", stage: { number: 2, label: "B" }, owners: ["procurement"], unpaid: "100.00", payment_overdue: true },
    { id: 2, supplier: { id: 4 }, purchase_type: "standard", stage: { number: 5, label: "E" }, owners: ["senior_accountant"], unpaid: "50.50", payment_overdue: false },
    { id: 3, supplier: { id: 9 }, purchase_type: "sor", stage: { number: 2, label: "B" }, owners: ["procurement"], unpaid: "0.00", payment_overdue: false },
  ];
  const held = { items: [{ status: "held", purchase_order: { id: 2 } }, { status: "held", purchase_order: { id: 3 } }] };
  const answer = ask("/follow-up?supplier_id=4&stage=2", { items, template: { summary: { orders: 3 } } }, { dataset: () => held });

  assert.deepEqual(answer.data.map((r) => r.id), [1]);
  assert.deepEqual(answer.summary, {
    orders: 2, // before the stage filter, like the server
    total_unpaid: "150.50",
    payments_on_hold: 1,
    payments_overdue: 1,
    by_stage: [
      { number: 2, label: "B", count: 1 },
      { number: 5, label: "E", count: 1 },
    ],
  });

  const unfiltered = ask("/follow-up", { items, template: { summary: { orders: 3 } } });
  assert.deepEqual(unfiltered.summary, { orders: 3 }, "the saved summary is exact when nothing is filtered");
  assert.equal(ask("/follow-up?mine=1", { items }, { permissions: ["purchase-orders.manage"] }).total, 2);
});

test("expiry works out what's expired or expiring today", () => {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const items = [
    { id: 1, expiry_date: day(-2), quantity: 3, unit_cost: "10.00", store: { id: 1 } },
    { id: 2, expiry_date: day(5), quantity: 4, unit_cost: "5.00", store: { id: 1 } },
    { id: 3, expiry_date: day(60), quantity: 1, unit_cost: "1.00", store: { id: 2 } },
  ];
  const attention = ask("/stock-batches", { items, template: { summary: { days: 30 } } });
  assert.deepEqual(attention.data.map((b) => [b.id, b.status, b.days_left]), [[1, "expired", -2], [2, "expiring", 5]]);
  assert.deepEqual(attention.summary, {
    days: 30,
    expired: { batches: 1, units: 3, value: "30.00" },
    expiring: { batches: 1, units: 4, value: "20.00" },
  });
  assert.deepEqual(ask("/stock-batches?show=expiring&days=90&store_id=2", { items }).data.map((b) => b.id), [3]);
  assert.equal(ask("/stock-batches?show=all", { items }).data.length, 3);
});

test("bank history pages with per_page and totals what's filtered", () => {
  const items = Array.from({ length: 30 }, (_, i) => ({
    id: 30 - i,
    type: i % 2 ? "debit" : "credit",
    amount: "10.00",
    source: "manual",
    created_at: `2026-11-${String(30 - i).padStart(2, "0")}T09:00:00.000000Z`,
  }));
  const answer = ask("/bank-accounts/3/history?type=credit&from=2026-11-10&per_page=20", { items, template: { bank_account: { id: 3 } } });
  assert.equal(answer.bank_account.id, 3);
  assert.deepEqual(answer.meta, { current_page: 1, last_page: 1, per_page: 20, total: 11 });
  assert.deepEqual(answer.summary, { credits: "110.00", debits: "0.00", count: 11 });
});

test("a customer statement pages with per_page", () => {
  const items = Array.from({ length: 45 }, (_, i) => ({ id: 45 - i }));
  const answer = ask("/customers/12/ledger?page=3&per_page=20", { items, template: { customer: { id: 12 } } });
  assert.deepEqual(answer.meta, { current_page: 3, last_page: 3, per_page: 20, total: 45 });
  assert.equal(answer.data.length, 5);
});
