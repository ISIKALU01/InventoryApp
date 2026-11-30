// Saves the data behind every screen, so filters, pages and detail views all
// work offline, not just each screen's first view. Runs after the pages
// themselves were opened in the background (prefetch.js), in three steps:
//
//  1. Complete lists: every page of each list (payments, receipts, SOR,
//     requisitions, transfers, purchase orders, follow-up, stock ledger,
//     expiry, inbox, bank histories, customer statements). Offline, the
//     service worker answers any filter or page from them
//     (public/offline-data.js).
//  2. Report periods: each dashboard period (today ... this year) for all
//     shops and for each shop, and this month's expense analysis.
//  3. Details: the history/detail views people open from a list, for the
//     most recent DETAIL_LIMIT records of each kind.
//
// Only for screens the user may open. Every request goes through the service
// worker, which keeps a copy. Nothing here changes data.
import BASE_URL from "../../config";
import { canAccessPath } from "../../utils/permissions";

// Must match public/sw.js (API cache name) and public/offline-data.js (sellapadDatasetKey)
const API_CACHE = "sellapad-api-v2";
const datasetKey = (path, variant = {}) => {
  const entries = Object.entries(variant)
    .filter(([, value]) => value !== "" && value != null)
    .map(([key, value]) => [key, String(value)])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `${BASE_URL}/__offline__${path}${entries.length ? `?${new URLSearchParams(entries)}` : ""}`;
};

const DETAIL_LIMIT = 200;
const AT_ONCE = 3;
const MAX_PAGES = 40;

const PERIODS = ["", "this_week", "this_month", "this_quarter", "this_year"];
const NAMED_PERIODS = ["today", "this_week", "this_month", "this_quarter", "this_year"];
const SHORT_PERIODS = ["today", "week", "month", "quarter", "year"];
const REPORT_PAGES = ["/dashboard", "/transaction/sales-summary", "/transaction/payment-analysis"];

class Offline extends Error {}

const listOf = (body) => (Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []);
const recent = (items) => [...items].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, DETAIL_LIMIT);

/**
 * @param {{ user: object, token: string, isCancelled: () => boolean, onProgress: (step: number, done: number, total: number) => void }} options
 */
export async function saveDataForOffline({ user, token, isCancelled, onProgress }) {
  const can = (...paths) => paths.some((path) => canAccessPath(user, path));
  const cache = await caches.open(API_CACHE);

  // GET through the service worker (it keeps a copy). null: not allowed or gone
  const get = async (path, params = {}) => {
    if (isCancelled()) throw new Offline();
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => value !== "" && value != null).map(([k, v]) => [k, String(v)])
    ).toString();
    let response;
    try {
      response = await fetch(`${BASE_URL}${path}${query ? `?${query}` : ""}`, {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new Offline();
    }
    // An answer from the saved copies means the server can't be reached
    if (response.headers.get("X-SellaPad-Offline") || response.status >= 500) throw new Offline();
    if (response.status === 401) throw new Offline();
    if (!response.ok) return null;
    return response.json().catch(() => null);
  };

  const put = (key, value) =>
    cache.put(key, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }));

  /** Every page of a list, kept as one dataset for the offline answers */
  const saveList = async (path, { params = {}, variant = {}, perPage, maxPages = MAX_PAGES } = {}) => {
    const items = [];
    let template = null;
    let page = 1;
    let lastPage = 1;
    do {
      const body = await get(path, { ...params, ...variant, page, per_page: perPage });
      if (body === null) return null;
      items.push(...listOf(body));
      if (!template) {
        const { data, ...rest } = Array.isArray(body) ? {} : body;
        template = rest;
      }
      lastPage = Number(body?.last_page ?? body?.meta?.last_page ?? 1) || 1;
      page += 1;
    } while (page <= lastPage && page <= maxPages);

    if (isCancelled()) throw new Offline();
    await put(datasetKey(path, variant), { savedAt: Date.now(), complete: page > lastPage, items, template });
    return items;
  };

  // Run jobs a few at a time, counting progress for this step
  const run = async (step, jobs) => {
    let done = 0;
    onProgress(step, 0, jobs.length);
    const queue = [...jobs];
    const worker = async () => {
      while (queue.length) {
        const job = queue.shift();
        await job();
        done += 1;
        onProgress(step, done, jobs.length);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };

  // Who's signed in: "My tasks" filters offline use their permissions
  await put(datasetKey("/__context__"), { permissions: user.permissions || [], user: user.id });

  // ---- 1. Complete lists ----------------------------------------------------

  const lists = {};
  const keep = (name, promise) => async () => {
    lists[name] = (await promise()) || [];
  };
  const step1 = [];
  if (can("/folio/supplier-payments", "/inventory/follow-up")) step1.push(keep("payments", () => saveList("/supplier-payments")));
  if (can("/inventory/goods-received")) step1.push(keep("receipts", () => saveList("/goods-receipts")));
  if (can("/inventory/sor")) step1.push(keep("sor", () => saveList("/sor-lines")));
  if (can("/inventory/requisitions", "/inventory/purchase-log")) step1.push(keep("requests", () => saveList("/purchase-requests")));
  if (can("/inventory/stock-transfers")) step1.push(keep("transfers", () => saveList("/stock-transfers")));
  if (can("/inventory/purchase-log", "/inventory/goods-received", "/folio/supplier-payments")) {
    step1.push(keep("orders", () => saveList("/purchase-orders")));
  }
  if (can("/inventory/follow-up")) {
    step1.push(() => saveList("/follow-up"));
    step1.push(() => saveList("/follow-up", { variant: { include_closed: 1 } }));
  }
  if (can("/inventory/stock-ledger")) step1.push(() => saveList("/stock-movements"));
  if (can("/inventory/expiry", "/dashboard")) step1.push(() => saveList("/stock-batches", { params: { show: "all" } }));
  step1.push(() => saveList("/inbox", { maxPages: 10 }));
  step1.push(keep("stores", () => get("/stores").then(listOf)));
  if (can("/folio/bank-management")) step1.push(keep("banks", () => get("/bank-accounts").then(listOf)));
  if (can("/folio/customer-management")) step1.push(keep("customers", () => get("/customers").then(listOf)));
  if (can("/transaction/expenses")) {
    step1.push(keep("expenses", () => get("/expenses").then(listOf)));
    step1.push(keep("storeCash", () => get("/store-cash").then(listOf)));
  }
  if (can("/folio/supply-management")) step1.push(keep("suppliers", () => get("/suppliers").then(listOf)));
  await run(1, step1);

  // Per-bank histories and per-customer statements are complete lists too
  const step1b = [
    ...(lists.banks || []).map((bank) => () => saveList(`/bank-accounts/${bank.id}/history`, { perPage: 100 })),
    ...recent(lists.customers || []).map((c) => () => saveList(`/customers/${c.id}/ledger`, { perPage: 100, maxPages: 10 })),
  ];
  await run(2, step1b);

  // ---- 2. Report periods ------------------------------------------------------

  const stores = lists.stores || [];
  const shops = stores.filter((store) => store.type !== "back_store");
  const step2 = [];
  const fetchOnly = (path, params) => () => get(path, params);
  if (can(...REPORT_PAGES)) {
    for (const storeId of ["", ...shops.map((s) => s.id)]) {
      for (const filter of PERIODS) {
        step2.push(fetchOnly("/dashboardCards", { filter, store_id: storeId }));
        step2.push(fetchOnly("/sales-trend", { filter, store_id: storeId }));
      }
    }
    PERIODS.forEach((filter) => step2.push(fetchOnly("/admin-profit-loss", { filter })));
    NAMED_PERIODS.forEach((filter) => {
      step2.push(fetchOnly("/show-method-amount", { filter }));
      step2.push(fetchOnly("/reports/branches", { filter }));
    });
    SHORT_PERIODS.forEach((filter) => {
      step2.push(fetchOnly("/admin-debtors-creditors", { filter }));
      ["debtors", "creditors"].forEach((type) => step2.push(fetchOnly("/view-debtors-creditors", { type, filter })));
    });
  }
  if (can("/transaction/expenses")) {
    const today = new Date().toISOString().slice(0, 10);
    const from = `${today.slice(0, 8)}01`;
    for (const storeId of ["", ...stores.map((s) => s.id)]) step2.push(fetchOnly("/expenses/analysis", { from, to: today, store_id: storeId }));
    (lists.storeCash || []).forEach((row) => {
      const id = row?.store?.id ?? row?.store_id ?? row?.id;
      if (id) step2.push(fetchOnly(`/store-cash/${id}`));
    });
  }

  // ---- 3. Details opened from the lists ------------------------------------------

  const details = (items, pathsFor) => recent(items || []).flatMap((item) => pathsFor(item).map((path) => fetchOnly(path)));
  if (can("/folio/supplier-payments")) {
    step2.push(...details(lists.payments, (p) => [`/supplier-payments/${p.id}/history`]));
    step2.push(...details((lists.orders || []).filter((o) => ["received", "partly_received"].includes(o.status)), (o) => [`/purchase-orders/${o.id}/payable`]));
  }
  if (can("/inventory/goods-received")) {
    step2.push(...details(lists.receipts, (r) => [`/goods-receipts/${r.id}/history`]));
    step2.push(...details((lists.orders || []).filter((o) => ["issued", "partly_received"].includes(o.status)), (o) => [`/purchase-orders/${o.id}`]));
  }
  if (can("/inventory/purchase-log")) step2.push(...details(lists.orders, (o) => [`/purchase-orders/${o.id}/history`]));
  if (can("/inventory/requisitions")) step2.push(...details(lists.requests, (r) => [`/purchase-requests/${r.id}/history`]));
  if (can("/inventory/sor")) step2.push(...details(lists.sor, (l) => [`/sor-lines/${l.id}`, `/sor-lines/${l.id}/history`]));
  if (can("/transaction/expenses")) step2.push(...details(lists.expenses, (e) => [`/expenses/${e.id}/history`]));
  if (can("/folio/supply-management")) step2.push(...details(lists.suppliers, (s) => [`/suppliers/${s.id}/history`]));
  if (can("/folio/customer-management")) step2.push(...details(lists.customers, (c) => [`/customers/${c.id}`]));

  await run(3, step2);
}

export { Offline as OfflineStop };
