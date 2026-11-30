// SellaPad offline data: answering any filter or page with no internet.
//
// Loaded by public/sw.js (importScripts). After sign-in the app saves the
// COMPLETE contents of each list (every page, see src/offline/saveData.js)
// under a dataset key. Offline, a request like
//   /supplier-payments?status=paid&supplier_id=4&page=2
// is answered from that copy: filtered with the same rules the server uses
// (each controller's index()), then paged the way Laravel pages it. Summaries
// that depend on the filter (follow-up, expiry, bank totals) are worked out
// again. A filter this file doesn't know is never guessed: the request falls
// back to an exact saved copy, or "not saved".
//
// Keep the rules here in step with the backend controllers named below.

/* eslint-disable no-restricted-globals */

// ---- Cache keys -----------------------------------------------------------------

// The same request can be written ?a=1&b= or ?b=&a=1, and page=1 is the
// default: one key for all of them.
self.sellapadApiKey = (input) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const entries = [...url.searchParams.entries()]
    .filter(([key, value]) => value !== "" && value != null && !(key === "page" && value === "1"))
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1));
  url.search = entries.length ? `?${new URLSearchParams(entries)}` : "";
  url.hash = "";
  return url.href;
};

// Where a whole list is kept: <api>/__offline__/<path>?<variant params>
self.sellapadDatasetKey = (apiBase, path, variant = {}) => {
  const entries = Object.entries(variant)
    .filter(([, value]) => value !== "" && value != null)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `${apiBase}/__offline__${path}${entries.length ? `?${new URLSearchParams(entries)}` : ""}`;
};

// ---- Filter helpers -------------------------------------------------------------

const same = (a, b) => String(a ?? "") === String(b ?? "");
const field = (name) => (item, value) => same(item?.[name], value);
const nestedId = (name) => (item, value) => same(item?.[name]?.id, value);
const yes = (value) => ["1", "true"].includes(String(value).toLowerCase());
// Server dates are UTC (config/app.php), and so are the timestamps it sends
const dayOf = (value) => String(value || "").slice(0, 10);
const onOrAfter = (name) => (item, value) => dayOf(item?.[name]) >= value;
const onOrBefore = (name) => (item, value) => dayOf(item?.[name]) <= value;
const money = (n) => (Math.round(n * 100) / 100).toFixed(2);
const todayUtc = () => new Date().toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// "My tasks": which statuses / follow-up owners this user acts on
// (SupplierPaymentController::index, FollowUpController::OWNER_PERMISSIONS)
const mySupplierPaymentStatuses = (permissions) =>
  [
    ["requested", "supplier-payments.check"],
    ["junior_checked", "supplier-payments.approve"],
    ["approved", "supplier-payments.pay"],
    ["held", "supplier-payments.request"],
  ]
    .filter(([, permission]) => permissions.includes(permission))
    .map(([status]) => status);

const myFollowUpOwners = (permissions) =>
  [
    ["store_manager", "goods-receipts.store-check"],
    ["inventory_officer", "goods-receipts.post-stock"],
    ["procurement", "purchase-orders.manage"],
    ["junior_accountant", "supplier-payments.check"],
    ["senior_accountant", "supplier-payments.approve"],
    ["admin", "suppliers.approve"],
  ]
    .filter(([, permission]) => permissions.includes(permission))
    .map(([owner]) => owner);

// ---- The lists ------------------------------------------------------------------
//
// path      the API path (a RegExp when it has an id in it)
// perPage   the server's page size; perPageParam: the request may choose it
// style     "laravel" (paginator at the top level) or "meta" ({ data, meta })
// variants  params that change what the server returns in ways rows can't
//           show: each value is saved as its own complete list
// filters   param -> (item, value, ctx) => keep?
// pre       filters applied before a summary is worked out; the rest after
// extra     (rows after `pre`, dataset, params, ctx) => fields to add/replace
// paged     false when the server returns everything at once

self.SELLAPAD_LISTS = [
  {
    // SupplierPaymentController::index
    path: "/supplier-payments",
    perPage: 25,
    filters: {
      status: field("status"),
      supplier_id: nestedId("supplier"),
      purchase_order_id: nestedId("purchase_order"),
      mine: (item, value, ctx) => !yes(value) || mySupplierPaymentStatuses(ctx.permissions).includes(item.status),
    },
  },
  {
    // GoodsReceiptController::index
    path: "/goods-receipts",
    perPage: 25,
    filters: {
      status: field("status"),
      purchase_order_id: nestedId("purchase_order"),
      store_id: nestedId("store"),
      supplier_id: nestedId("supplier"),
    },
  },
  {
    // SorController::index
    path: "/sor-lines",
    perPage: 25,
    filters: { status: field("status"), purchase_order_id: nestedId("purchase_order"), supplier_id: nestedId("supplier") },
  },
  {
    // PurchaseRequestController::index
    path: "/purchase-requests",
    perPage: 25,
    filters: { status: field("status"), store_id: nestedId("store") },
  },
  {
    // StockTransferController::index: a store matches transfers out of it or into it
    path: "/stock-transfers",
    perPage: 25,
    filters: { store_id: (item, value) => same(item.from_store_id, value) || same(item.to_store_id, value) },
  },
  {
    // PurchaseOrderController::index
    path: "/purchase-orders",
    perPage: 25,
    filters: { status: field("status"), supplier_id: nestedId("supplier"), purchase_type: field("purchase_type") },
  },
  {
    // FollowUpController::index. The summary counts orders after the supplier
    // and type filters, before stage/owner/mine.
    path: "/follow-up",
    perPage: 25,
    variants: ["include_closed"],
    pre: ["supplier_id", "purchase_type"],
    filters: {
      supplier_id: nestedId("supplier"),
      purchase_type: field("purchase_type"),
      stage: (item, value) => same(item.stage?.number, value),
      owner: (item, value) => (item.owners || []).includes(value),
      mine: (item, value, ctx) => !yes(value) || (item.owners || []).some((o) => myFollowUpOwners(ctx.permissions).includes(o)),
    },
    extra: (rows, dataset, params, ctx) => {
      if (!params.has("supplier_id") && !params.has("purchase_type")) return { summary: dataset.template.summary };
      const ids = new Set(rows.map((row) => String(row.id)));
      const held = ctx.dataset("/supplier-payments");
      const stages = {};
      rows.forEach((row) => {
        const n = row.stage?.number;
        stages[n] = stages[n] || { number: Number(n), label: row.stage?.label, count: 0 };
        stages[n].count += 1;
      });
      return {
        summary: {
          orders: rows.length,
          total_unpaid: money(rows.reduce((sum, row) => sum + (parseFloat(row.unpaid) || 0), 0)),
          payments_on_hold: held
            ? held.items.filter((p) => p.status === "held" && ids.has(String(p.purchase_order?.id))).length
            : dataset.template.summary?.payments_on_hold ?? 0,
          payments_overdue: rows.filter((row) => row.payment_overdue).length,
          by_stage: Object.values(stages).sort((a, b) => a.number - b.number),
        },
      };
    },
  },
  {
    // StockMovementController::index
    path: "/stock-movements",
    perPage: 50,
    filters: {
      product_id: nestedId("product"),
      store_id: nestedId("store"),
      reason: field("reason"),
      from: onOrAfter("at"),
      to: onOrBefore("at"),
    },
  },
  {
    // StockBatchController::index: saved once with show=all; which batches are
    // expired/expiring, and the summary, depend on today and `days`
    path: "/stock-batches",
    paged: false,
    pre: ["store_id"],
    filters: {
      store_id: nestedId("store"),
      days: () => true,
      show: (item, value, ctx, params) => {
        const status = batchStatus(item, params);
        if (value === "expired") return status === "expired";
        if (value === "expiring") return status === "expiring";
        if (value === "all") return true;
        return status !== "ok"; // attention (the default)
      },
    },
    defaults: { show: "attention" },
    map: (item, params) => {
      const daysLeft = daysBetween(todayUtc(), item.expiry_date);
      return { ...item, days_left: daysLeft, status: batchStatus(item, params) };
    },
    extra: (rows, dataset, params) => {
      const days = Number(params.get("days")) || dataset.template.summary?.days || 30;
      const sum = (list) => ({
        batches: list.length,
        units: list.reduce((n, b) => n + (Number(b.quantity) || 0), 0),
        value: money(list.reduce((n, b) => n + (Number(b.quantity) || 0) * (parseFloat(b.unit_cost) || 0), 0)),
      });
      return {
        summary: {
          days,
          expired: sum(rows.filter((b) => batchStatus(b, params) === "expired")),
          expiring: sum(rows.filter((b) => batchStatus(b, params) === "expiring")),
        },
      };
    },
  },
  {
    // InboxController::index
    path: "/inbox",
    perPage: 30,
    filters: {
      filter: (item, value) => (value === "unread" ? !item.read_at : value === "action" ? Boolean(item.needs_action) : true),
      category: field("category"),
    },
  },
  {
    // BankAccountController::history: one list per bank
    path: /^\/bank-accounts\/(\d+)\/history$/,
    perPage: 25,
    perPageParam: true,
    style: "meta",
    filters: {
      type: field("type"),
      source: field("source"),
      store_id: nestedId("store"),
      from: onOrAfter("created_at"),
      to: onOrBefore("created_at"),
    },
    extra: (rows) => ({
      summary: {
        credits: money(rows.filter((t) => t.type === "credit").reduce((n, t) => n + (parseFloat(t.amount) || 0), 0)),
        debits: money(rows.filter((t) => t.type === "debit").reduce((n, t) => n + (parseFloat(t.amount) || 0), 0)),
        count: rows.length,
      },
    }),
    afterFilters: true,
  },
  {
    // CustomerController::ledger: one statement per customer
    path: /^\/customers\/(\d+)\/ledger$/,
    perPage: 20,
    perPageParam: true,
    style: "meta",
    filters: {},
  },
];

function batchStatus(item, params) {
  const days = Number(params.get("days")) || 30;
  const left = daysBetween(todayUtc(), item.expiry_date);
  return left < 0 ? "expired" : left <= days ? "expiring" : "ok";
}

self.sellapadFindList = (pathname) =>
  self.SELLAPAD_LISTS.find((spec) => (spec.path instanceof RegExp ? spec.path.test(pathname) : spec.path === pathname));

// ---- Answering a request from a saved list -------------------------------------

const PAGING = ["page", "per_page"];

/**
 * @returns {object|null} the response body, or null when this request can't be
 * answered from the saved list (a filter this file doesn't know)
 */
self.sellapadAnswer = (spec, dataset, url, ctx) => {
  const params = new URLSearchParams(url.search);
  Object.entries(spec.defaults || {}).forEach(([key, value]) => {
    if (!params.get(key)) params.set(key, value);
  });

  for (const [key, value] of params) {
    if (value === "" || PAGING.includes(key) || (spec.variants || []).includes(key)) continue;
    if (!spec.filters[key]) return null;
  }

  const active = [...params.entries()].filter(
    ([key, value]) => value !== "" && spec.filters[key] && !(spec.variants || []).includes(key)
  );
  const keep = (list, entries) => list.filter((item) => entries.every(([key, value]) => spec.filters[key](item, value, ctx, params)));

  const pre = spec.pre ? keep(dataset.items, active.filter(([key]) => spec.pre.includes(key))) : null;
  let rows = keep(pre || dataset.items, spec.pre ? active.filter(([key]) => !spec.pre.includes(key)) : active);
  if (spec.map) rows = rows.map((item) => spec.map(item, params));
  const extra = spec.extra ? spec.extra(spec.afterFilters ? rows : pre || rows, dataset, params, ctx) : {};

  if (spec.paged === false) return { ...dataset.template, ...extra, data: rows };

  const perPage = (spec.perPageParam && Number(params.get("per_page"))) || spec.perPage;
  const total = rows.length;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const page = Math.max(1, Number(params.get("page")) || 1);
  const data = rows.slice((page - 1) * perPage, page * perPage);

  if (spec.style === "meta") {
    return { ...dataset.template, ...extra, data, meta: { current_page: page, last_page: lastPage, per_page: perPage, total } };
  }
  const from = data.length ? (page - 1) * perPage + 1 : null;
  return {
    ...dataset.template,
    ...extra,
    current_page: page,
    data,
    from,
    to: from === null ? null : from + data.length - 1,
    last_page: lastPage,
    per_page: perPage,
    total,
    prev_page_url: page > 1 ? "offline" : null,
    next_page_url: page < lastPage ? "offline" : null,
  };
};
