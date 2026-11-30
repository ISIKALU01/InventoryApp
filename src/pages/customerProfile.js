import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/router";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CreditCard,
  History,
  Mail,
  MapPin,
  Phone,
  PiggyBank,
  Plus,
  RefreshCw,
  Scale,
  StickyNote,
  UserRound,
  Wallet,
} from "lucide-react";

import { customerAPI } from "../../services/api";
import { useAuth } from "../context/AuthContext";
import {
  Badge,
  EmptyState,
  FormModal,
  LoadingState,
  Pagination,
  PanelHeader,
  StatTiles,
  formatDay,
  formatNaira,
  secondaryButtonClass,
  statLabelClass,
  toDate,
  toolbarButtonClass,
  unwrap,
  useToast,
} from "../components/ui/Boxy";

const RECEIVE_FIELDS = [
  { name: "amount", label: "Amount received", type: "number", required: true, prefix: "₦", placeholder: "0.00" },
  { name: "description", label: "Description", type: "textarea", placeholder: "e.g. Cash paid at the till" },
];

const ADJUST_FIELDS = [
  { name: "balance", label: "Balance should be", type: "number", prefix: "₦", span: "half", hint: "Money they have with you" },
  { name: "debt", label: "Owes should be", type: "number", prefix: "₦", span: "half", hint: "What they owe you" },
  {
    name: "reason",
    label: "Reason",
    type: "textarea",
    required: true,
    placeholder: "e.g. The deposit of 5 Nov was entered twice",
    hint: "Shown on the customer's statement",
  },
];

const formatClock = (value) =>
  toDate(value)?.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) || "";

const capitalize = (value) => (value ? value.charAt(0).toUpperCase() + value.slice(1) : "—");

const num = (value) => parseFloat(value) || 0;

// "+₦2,000.00" / "−₦500.00" for a change on the statement
const signed = (value) => {
  const n = num(value);
  return `${n > 0 ? "+" : "−"}${formatNaira(Math.abs(n))}`;
};

// One statement line's change, in words the cashier reads at a glance
const ChangeCell = ({ entry }) => {
  const balance = num(entry.balance_change);
  const debt = num(entry.debt_change);
  return (
    <div className="space-y-0.5 text-right">
      {balance !== 0 && (
        <div className={`font-semibold ${balance > 0 ? "text-green-700" : "text-gray-900"}`}>
          {signed(balance)} <span className="text-[11px] font-normal text-gray-500">balance</span>
        </div>
      )}
      {debt !== 0 && (
        <div className={`font-semibold ${debt > 0 ? "text-red-600" : "text-green-700"}`}>
          {signed(debt)} <span className="text-[11px] font-normal text-gray-500">owed</span>
        </div>
      )}
    </div>
  );
};

// Rendered inside Customer Management (with customerId/onBack), or on its own
// at /customerProfile?id=123
const CustomerProfile = ({ customerId: customerIdProp, onBack: onBackProp }) => {
  const router = useRouter();
  const customerId = customerIdProp ?? router.query.id;
  const onBack = onBackProp || (() => router.push("/folio/customer-management"));
  // Money in: accountants and admins. Corrections: admins (customers.manage)
  const { can } = useAuth();
  const canReceive = can("customers.deposit");
  const canAdjust = can("customers.manage");

  const [customer, setCustomer] = useState(null);
  const [statement, setStatement] = useState({ data: [], meta: { current_page: 1, last_page: 1, per_page: 20, total: 0 } });
  const [statementPage, setStatementPage] = useState(1);
  const [statementLoading, setStatementLoading] = useState(false);
  const [showReceive, setShowReceive] = useState(false);
  const [showAdjust, setShowAdjust] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const { notify, toastElement } = useToast();

  const fetchStatement = useCallback(
    async (page) => {
      setStatementLoading(true);
      try {
        const result = await customerAPI.getLedger(customerId, page);
        setStatement({ data: Array.isArray(result?.data) ? result.data : [], meta: result?.meta || {} });
        if (result?.customer) setCustomer((prev) => (prev ? { ...prev, ...result.customer } : prev));
      } catch (err) {
        console.error("Error loading the statement:", err);
        setStatement((prev) => ({ ...prev, error: err.message }));
      } finally {
        setStatementLoading(false);
      }
    },
    [customerId]
  );

  // Customer details, and the newest page of their statement
  const fetchCustomerData = async () => {
    setLoading(true);
    setError("");
    try {
      setCustomer(unwrap(await customerAPI.getCustomerById(customerId), "customer"));
      setStatementPage(1);
      await fetchStatement(1);
    } catch (err) {
      setError(err.message);
      console.error("Error loading customer profile:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (customerId) fetchCustomerData();
    else if (router.isReady) setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, router.isReady]);

  const goToStatementPage = (page) => {
    setStatementPage(page);
    fetchStatement(page);
  };

  const handleReceive = async (values) => {
    const amount = parseFloat(values.amount);
    if (!(amount > 0)) throw new Error("Enter an amount greater than zero.");

    const result = await customerAPI.addDeposit(customerId, { ...values, amount });
    await fetchCustomerData();
    setShowReceive(false);
    notify("success", result?.message || `${formatNaira(amount)} received from ${customer?.name || "the customer"}.`, "Money received");
  };

  const handleAdjust = async (values) => {
    if (values.balance === "" && values.debt === "") throw new Error("Enter what the balance or the amount owed should be.");
    const result = await customerAPI.adjust(customerId, values);
    await fetchCustomerData();
    setShowAdjust(false);
    notify("success", result?.message || "Account corrected.", "Account corrected");
  };

  // ---- Loading / missing states -------------------------------------------

  const backButton = (
    <button onClick={onBack} className={toolbarButtonClass.secondary}>
      <ArrowLeft size={14} />
      Back to Customers
    </button>
  );

  if (loading && !customer) {
    return (
      <div className="pt-0 mt-0 font-raleway">
        <div className="mb-5">{backButton}</div>
        <section className="bg-white border border-gray-200">
          <LoadingState label="Loading customer profile…" />
        </section>
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="pt-0 mt-0 font-raleway">
        <div className="mb-5">{backButton}</div>
        <section className="bg-white border border-gray-200">
          <EmptyState
            icon={error ? AlertTriangle : UserRound}
            tone={error ? "red" : "gray"}
            title={!customerId ? "No customer selected" : error ? "Couldn't load this customer" : "Customer not found"}
            hint={!customerId ? "Open a customer from Customer Management" : error || "They may have been deleted"}
            action={
              customerId && error ? (
                <button onClick={fetchCustomerData} className={secondaryButtonClass}>
                  Try again
                </button>
              ) : null
            }
          />
        </section>
      </div>
    );
  }

  // ---- Figures --------------------------------------------------------------

  const balance = num(customer.balance);
  const debt = num(customer.limit_amount_order);
  const creditLimit = num(customer.credit_limit);
  const availableCredit = customer.available_credit != null ? num(customer.available_credit) : Math.max(0, creditLimit - debt);
  const owing = debt > 0;

  const tiles = [
    {
      icon: Wallet,
      iconClass: "bg-green-50 text-green-700",
      label: "On Account",
      value: formatNaira(balance),
      hint: balance > 0 ? "Can be spent at the till" : "No money on account",
      hintClass: balance > 0 ? "text-green-700" : "text-gray-500",
    },
    {
      icon: Scale,
      iconClass: owing ? "bg-red-50 text-red-700" : "bg-gray-100 text-gray-600",
      label: "Owes You",
      value: formatNaira(debt),
      hint: owing ? "From sales on credit" : "Nothing owed",
      hintClass: owing ? "text-red-600" : "text-gray-500",
    },
    {
      icon: CreditCard,
      iconClass: "bg-purple-50 text-purple-700",
      label: "Credit Available",
      value: formatNaira(availableCredit),
      hint: creditLimit > 0 ? `of a ${formatNaira(creditLimit)} limit` : "No credit allowed",
    },
  ];

  const details = [
    { icon: Phone, label: "Phone", value: customer.phone, href: customer.phone && `tel:${customer.phone}` },
    { icon: Mail, label: "Email", value: customer.email, href: customer.email && `mailto:${customer.email}` },
    { icon: UserRound, label: "Gender", value: capitalize(customer.gender) },
    { icon: CalendarDays, label: "Birthday", value: customer.birthday ? formatDay(customer.birthday) : null },
    { icon: MapPin, label: "Address", value: customer.address, wide: true },
  ];

  const initial = (customer.name || "?").charAt(0).toUpperCase();
  const meta = statement.meta || {};
  const perPage = meta.per_page || 20;

  // ---- Render ---------------------------------------------------------------

  return (
    <div className="pt-0 mt-0 font-raleway">
      {toastElement}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        {backButton}
        <div className="flex flex-wrap gap-2">
          <button onClick={fetchCustomerData} className={toolbarButtonClass.secondary}>
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
          {canAdjust && (
            <button onClick={() => setShowAdjust(true)} className={toolbarButtonClass.secondary}>
              <Scale size={13} />
              Correct Account
            </button>
          )}
          {canReceive && (
            <button onClick={() => setShowReceive(true)} className={toolbarButtonClass.primary}>
              <Plus size={14} />
              Receive Money
            </button>
          )}
        </div>
      </div>

      <div className="space-y-5">
        {/* Identity */}
        <section className="flex items-center gap-4 px-5 py-4 bg-white border border-gray-200">
          <div className="flex items-center justify-center w-12 h-12 text-lg font-semibold text-blue-700 shrink-0 bg-blue-50">
            {initial}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-gray-900 truncate">{customer.name}</h1>
            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-gray-500">
              <span>Customer ID {customer.id}</span>
              <Badge
                className={
                  owing ? "bg-red-50 text-red-700" : balance > 0 ? "bg-green-50 text-green-700" : "bg-gray-100 text-gray-600"
                }
              >
                {owing ? "Debtor" : balance > 0 ? "Money on account" : "Settled"}
              </Badge>
            </div>
          </div>
        </section>

        <StatTiles tiles={tiles} />

        <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
          <div className="space-y-5 lg:col-span-2">
            {/* Statement */}
            <section className="bg-white border border-gray-200">
              <PanelHeader
                title="Statement"
                meta={meta.total ? `${meta.total} line${meta.total === 1 ? "" : "s"} · newest first` : null}
              >
                {canReceive && (
                  <button onClick={() => setShowReceive(true)} className={toolbarButtonClass.secondary}>
                    <PiggyBank size={13} />
                    Receive Money
                  </button>
                )}
              </PanelHeader>

              {statement.data.length === 0 ? (
                statementLoading ? (
                  <LoadingState label="Loading statement…" />
                ) : (
                  <EmptyState
                    icon={History}
                    tone={statement.error ? "red" : "gray"}
                    title={statement.error ? "Couldn't load the statement" : "No money movements yet"}
                    hint={statement.error || "Money received, sales from their balance or on credit, and corrections appear here"}
                  />
                )
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className={`w-full min-w-[36rem] text-sm table-fixed ${statementLoading ? "opacity-60" : ""}`}>
                      <colgroup>
                        <col className="w-[22%]" />
                        <col />
                        <col className="w-[22%]" />
                        <col className="w-[20%]" />
                      </colgroup>
                      <thead className="border-b border-gray-200 bg-gray-50">
                        <tr className="text-left">
                          <th className={`px-5 py-2.5 ${statLabelClass}`}>Date</th>
                          <th className={`px-3 py-2.5 ${statLabelClass}`}>What</th>
                          <th className={`px-3 py-2.5 text-right ${statLabelClass}`}>Change</th>
                          <th className={`px-5 py-2.5 text-right ${statLabelClass}`}>After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {statement.data.map((entry) => (
                          <tr key={entry.id} className="align-top">
                            <td className="px-5 py-3">
                              <div className="text-gray-900 truncate">{formatDay(entry.created_at)}</div>
                              <div className="text-xs text-gray-500">{formatClock(entry.created_at)}</div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-medium text-gray-900">
                                {entry.reason_label}
                                {entry.reference_label && <span className="font-normal text-gray-500"> · {entry.reference_label}</span>}
                              </div>
                              {entry.note && <div className="text-xs text-gray-600 break-words">{entry.note}</div>}
                              {entry.user?.name && <div className="text-[11px] text-gray-400">by {entry.user.name}</div>}
                            </td>
                            <td className="px-3 py-3">
                              <ChangeCell entry={entry} />
                            </td>
                            <td className="px-5 py-3 text-right">
                              <div className="text-gray-900">{formatNaira(entry.balance_after)}</div>
                              <div className={`text-[11px] ${num(entry.debt_after) > 0 ? "text-red-600" : "text-gray-500"}`}>
                                owes {formatNaira(entry.debt_after)}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pagination
                    page={statementPage}
                    pageCount={meta.last_page || 1}
                    start={(statementPage - 1) * perPage}
                    shown={statement.data.length}
                    total={meta.total || 0}
                    setPage={goToStatementPage}
                  />
                </>
              )}
            </section>

            {/* Details */}
            <section className="bg-white border border-gray-200">
              <PanelHeader title="Details" />
              <dl className="grid gap-px bg-gray-200 sm:grid-cols-2">
                {details.map(({ icon: Icon, label, value, href, wide }) => (
                  <div key={label} className={`px-5 py-3.5 bg-white ${wide ? "sm:col-span-2" : ""}`}>
                    <dt className={`flex items-center gap-1.5 ${statLabelClass}`}>
                      <Icon size={11} />
                      {label}
                    </dt>
                    <dd className="mt-0.5 text-sm font-medium text-gray-900 break-words">
                      {value ? (
                        href ? (
                          <a href={href} className="text-blue-600 hover:underline">
                            {value}
                          </a>
                        ) : (
                          value
                        )
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          {/* Notes */}
          <section className="bg-white border border-gray-200">
            <PanelHeader title="Notes" />
            <div className="px-5 py-4">
              {customer.notes ? (
                <p className="text-sm text-gray-700 whitespace-pre-wrap">{customer.notes}</p>
              ) : (
                <p className="flex items-center gap-2 text-sm text-gray-400">
                  <StickyNote size={14} />
                  No notes for this customer. Add them from Edit in Customer Management.
                </p>
              )}
            </div>
          </section>
        </div>
      </div>

      {canReceive && showReceive && (
        <FormModal
          title="Receive Money"
          subtitle={
            owing
              ? `${customer.name} owes ${formatNaira(debt)}: this pays that off first, the rest goes to their balance`
              : `Goes to ${customer.name}'s balance, to spend at the till`
          }
          icon={PiggyBank}
          fields={RECEIVE_FIELDS}
          initialValues={{ amount: "", description: "" }}
          submitLabel="Record Payment"
          busyLabel="Recording…"
          errorTitle="Payment not recorded"
          onSubmit={handleReceive}
          onClose={() => setShowReceive(false)}
        />
      )}

      {canAdjust && showAdjust && (
        <FormModal
          title="Correct Account"
          subtitle="Enter what the balance and amount owed should be. The difference goes on the statement with your reason."
          icon={Scale}
          fields={ADJUST_FIELDS}
          initialValues={{ balance: String(balance.toFixed(2)), debt: String(debt.toFixed(2)), reason: "" }}
          submitLabel="Save Correction"
          busyLabel="Saving…"
          errorTitle="Account not corrected"
          onSubmit={handleAdjust}
          onClose={() => setShowAdjust(false)}
        />
      )}
    </div>
  );
};

export default CustomerProfile;
