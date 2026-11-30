// pages/transaction/sales-invoice.js
import TransactionNav from "../../components/TransactionNav";
import ProductPicker from "../../components/ProductPicker";
import { useAuth } from "../../context/AuthContext";
import { storesFor } from "../../../utils/permissions";
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import http from "../../../services/http";
import { isOnline, useConnection } from "../../offline/connection";
import { pendingQuantities, saveOfflineSale, useOfflineSales } from "../../offline/salesQueue";
import { loadReceiptSettings, printReceipt } from "../../../utils/receipt";
import { BARCODE_PATTERN, createScanBuffer, findProductByCode } from "../../../utils/barcode";
import {
	AlertTriangle,
	CheckCircle2,
	ChevronDown,
	Loader2,
	Minus,
	Package,
	Plus,
	Printer,
	Search,
	ShoppingCart,
	Trash2,
	X,
	XCircle,
	History,
	Info,
	List,
} from "lucide-react";

const PAYMENT_METHODS = [
	{ value: "cash", label: "Cash" },
	{ value: "card", label: "Card" },
	{ value: "bank_transfer", label: "Bank Transfer" },
	{ value: "customer_balance", label: "Customer Balance" },
	{ value: "credit_limit", label: "Credit Limit" },
	{ value: "complimentary", label: "Complimentary" },
	{ value: "loyalty", label: "Loyalty" },
];

const CUSTOMER_METHODS = ["customer_balance", "credit_limit"];

// Card and transfer money settles into one of the business's bank accounts,
// so the cashier picks which one and its balance is credited with the sale
const BANK_METHODS = ["card", "bank_transfer"];

const bankLabel = (bank) =>
	[bank?.bank_name, bank?.account_number, bank?.account_name].filter(Boolean).join(" · ");

const toKobo = (amount) => Math.round((parseFloat(amount) || 0) * 100);

const TOAST_DURATION = { success: 3000, error: 5000 };

// Queued (parked) orders live in this browser; the nav allows up to three
const MAX_QUEUED_ORDERS = 3;
const QUEUE_STORAGE_KEY = "salesPoint.queuedOrders";

const loadQueuedOrders = () => {
	try {
		const saved = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY));
		return Array.isArray(saved) ? saved : [];
	} catch {
		return [];
	}
};

const saveQueuedOrders = (orders) => {
	try {
		localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(orders));
	} catch {
		// Storage blocked or full: the queue still works for this session
	}
};

// What we keep of a cart to rebuild it later
const snapshotCart = (cart) => ({
	id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
	createdAt: new Date().toISOString(),
	items: cart.map((item) => ({
		product_id: item.product_id,
		product_name: item.product_name,
		product_price: item.product_price,
		quantity: Number(item.default_quantity_added) || 1,
	})),
});

const queuedTotal = (order) =>
	order.items.reduce((sum, item) => sum + item.quantity * parseFloat(item.product_price || 0), 0);

const queuedCount = (order) => order.items.reduce((sum, item) => sum + item.quantity, 0);

const formatTime = (iso) =>
	new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// Safety stop for the paginated product fetch
const MAX_PRODUCT_PAGES = 100;

// API responses may be a bare array, { data: [...] } (Laravel paginator)
// or { [key]: [...] }
const toList = (body, key) => {
	if (Array.isArray(body)) return body;
	if (Array.isArray(body?.data)) return body.data;
	if (Array.isArray(body?.[key])) return body[key];
	return [];
};

// A product's store comes back as a name or as a { name } object
const storeNameOf = (store) =>
	(store && typeof store === "object" ? store.name : store)?.toString().trim() || "";

// Only shops sell; stock in a back store has to be moved to a shop first.
// Entries without a type come from before stores had types: they are shops.
const isBackStore = (store) => (store?.type ?? store?.store_type) === "back_store";
const shopStock = (stores) => (stores || []).filter((s) => !isBackStore(s));
const totalStock = (stores) => stores.reduce((sum, s) => sum + (Number(s.stock) || 0), 0);

const formatNaira = (value) =>
	`₦${Number(value || 0).toLocaleString("en-NG", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}`;

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const fieldClass =
	"block w-full px-3 py-2.5 text-sm text-gray-800 bg-gray-100 border-0 rounded-none outline-none transition-colors placeholder:text-gray-400 focus:bg-white focus:ring-2 focus:ring-blue-600";

// Slim, flat filter field: square corners, no border or focus ring; the
// fill lightens on focus instead
const filterFieldClass =
	"block w-full h-8 px-2.5 text-xs text-gray-800 bg-gray-100 border-0 rounded-none outline-none shadow-none appearance-none transition-colors placeholder:text-gray-400 focus:bg-gray-50 focus:outline-none focus:ring-0";

const labelClass =
	"block mb-1.5 text-xs font-semibold tracking-wide text-gray-600 uppercase";

const primaryButtonClass =
	"flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-none transition-colors hover:bg-blue-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed";

const secondaryButtonClass =
	"flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-none transition-colors hover:bg-gray-100 disabled:opacity-50 disabled:cursor-not-allowed";

// Borderless dropdown with its own chevron in place of the browser arrow;
// `slim` gives the compact filter-bar version
const Select = ({ className = "", slim = false, children, ...props }) => (
	<div className={`relative ${className}`}>
		<select
			{...props}
			className={`${slim ? `${filterFieldClass} pr-7` : `${fieldClass} pr-9`} appearance-none cursor-pointer`}
		>
			{children}
		</select>
		<ChevronDown
			size={slim ? 13 : 16}
			className={`absolute -translate-y-1/2 pointer-events-none top-1/2 ${
				slim ? "text-gray-400 right-2.5" : "text-gray-500 right-3"
			}`}
		/>
	</div>
);

const PanelHeader = ({ title, meta, action }) => (
	<div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-gray-200">
		<div className="flex items-baseline min-w-0 gap-2">
			<h2 className="text-base font-semibold text-gray-900">{title}</h2>
			{meta && <span className="text-xs text-gray-500 truncate">{meta}</span>}
		</div>
		{action}
	</div>
);

const EmptyState = ({ icon: Icon, title, hint, tone = "gray" }) => (
	<div className="flex flex-col items-center justify-center px-5 py-12 text-center">
		<div
			className={`flex items-center justify-center w-12 h-12 mb-3 ${
				tone === "red" ? "bg-red-50 text-red-500" : "bg-gray-100 text-gray-400"
			}`}
		>
			<Icon size={22} />
		</div>
		<p className="text-sm font-medium text-gray-700">{title}</p>
		{hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
	</div>
);

const STOCK_BADGE = {
	"in-stock": "bg-green-50 text-green-700",
	"low-stock": "bg-amber-50 text-amber-700",
	"out-of-stock": "bg-red-50 text-red-700",
};

// Toast for quick confirmations and failures; the bar shows time left
const Toast = ({ toast, onClose }) => {
	const isError = toast.type === "error";
	const Icon = isError ? XCircle : CheckCircle2;

	return (
		<div
			role={isError ? "alert" : "status"}
			className="fixed z-[60] top-4 right-4 left-4 sm:left-auto sm:w-96 toast-in"
		>
			<div
				className={`relative overflow-hidden bg-white border border-gray-200 border-l-4 shadow-xl ${
					isError ? "border-l-red-600" : "border-l-green-600"
				}`}
			>
				<div className="flex items-start gap-3 px-4 py-3.5">
					<Icon
						size={20}
						className={`mt-0.5 shrink-0 ${isError ? "text-red-600" : "text-green-600"}`}
					/>
					<div className="flex-1 min-w-0">
						<p className="text-sm font-semibold text-gray-900">
							{toast.title || (isError ? "Something went wrong" : "Done")}
						</p>
						<p className="mt-0.5 text-sm text-gray-600 break-words">{toast.message}</p>
					</div>
					<button
						type="button"
						onClick={onClose}
						aria-label="Dismiss"
						className="flex items-center justify-center w-7 h-7 -mr-1 text-gray-400 transition-colors shrink-0 hover:bg-gray-100 hover:text-gray-700"
					>
						<X size={16} />
					</button>
				</div>
				<div
					className={`h-1 toast-progress ${isError ? "bg-red-600/30" : "bg-green-600/30"}`}
					style={{ animationDuration: `${TOAST_DURATION[toast.type]}ms` }}
				/>
			</div>
		</div>
	);
};

// Floating panel over a lightly blurred page, matching the inventory modals
const ModalShell = ({ title, subtitle, icon: Icon, iconClass, onClose, busy = false, children }) => (
	<div
		className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-20 overflow-y-auto bg-gray-900/20 backdrop-blur-[2px]"
		onClick={(e) => {
			if (e.target === e.currentTarget && !busy) onClose();
		}}
	>
		<div
			role="dialog"
			aria-modal="true"
			className="relative w-full max-w-md bg-white border border-gray-300 rounded-none shadow-2xl modal-in"
		>
			<div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-gray-200">
				<div className="flex items-center gap-3">
					<div className={`flex items-center justify-center w-10 h-10 text-white ${iconClass}`}>
						<Icon size={20} />
					</div>
					<div>
						<h2 className="text-lg font-semibold leading-tight text-gray-900">{title}</h2>
						{subtitle && <p className="text-xs text-gray-500">{subtitle}</p>}
					</div>
				</div>
				<button
					type="button"
					onClick={onClose}
					disabled={busy}
					aria-label="Close"
					className="flex items-center justify-center w-8 h-8 text-gray-400 transition-colors border border-transparent hover:border-gray-300 hover:bg-gray-50 hover:text-gray-700 disabled:opacity-50"
				>
					<X size={16} />
				</button>
			</div>
			{children}
		</div>
	</div>
);

const ModalFooter = ({ children }) => (
	<div className="flex justify-end gap-3 px-6 py-4 border-t border-gray-200 bg-gray-50">
		{children}
	</div>
);

const SummaryRow = ({ label, value, strong = false, valueClass = "" }) => (
	<div className="flex items-center justify-between px-4 py-2.5 bg-white">
		<span className={strong ? "text-sm font-semibold text-gray-900" : "text-sm text-gray-600"}>
			{label}
		</span>
		<span
			className={`${
				strong ? "text-base font-bold text-gray-900" : "text-sm font-medium text-gray-900"
			} ${valueClass}`}
		>
			{value}
		</span>
	</div>
);

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function SalesInvoice() {
	const [inventory, setInventory] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState(null);
	const { user } = useAuth();
	const [stores, setStores] = useState([]);
	const [selectedStore, setSelectedStore] = useState(""); // store id, "" = all stores
	const [orderStore, setOrderStore] = useState(""); // store the order is sold from
	// The shops this person sells from: their assigned shops, or every shop for
	// admins and people with all stores. With exactly one, it's fixed.
	const myShops = storesFor(user, stores).filter((store) => !isBackStore(store));
	const limitedToSome = user?.store_access && !user.store_access.all;
	const fixedShop = limitedToSome && myShops.length === 1 ? myShops[0] : null;
	const noShop = limitedToSome && stores.length > 0 && myShops.length === 0;
	const [searchTerm, setSearchTerm] = useState("");
	const [filteredInventory, setFilteredInventory] = useState([]);
	const [addingId, setAddingId] = useState(null);
	const [browsing, setBrowsing] = useState(false);
	const [cart, setCart] = useState([]);
	// The latest cart, readable from scans queued before React re-renders
	const cartRef = useRef([]);
	const [showOrderModal, setShowOrderModal] = useState(false);
	const [paymentMethod, setPaymentMethod] = useState("");
	// Customer balance and credit need the live balance, so not offline
	const { online } = useConnection();
	const offlineBlocked = (method) => !online && CUSTOMER_METHODS.includes(method);
	// Sales made offline and not synced yet still take stock off what's shown
	const { sales: offlineSales } = useOfflineSales();
	const pending = useMemo(() => pendingQuantities(offlineSales), [offlineSales]);
	const sellable = useMemo(
		() =>
			pending.size === 0
				? inventory
				: inventory.map((product) => ({
						...product,
						stores: (product.stores || []).map((s) => {
							const sold = pending.get(`${s.store_id}:${product.id}`);
							return sold ? { ...s, stock: (Number(s.stock) || 0) - sold } : s;
						}),
				  })),
		[inventory, pending]
	);
	const [paymentReference, setPaymentReference] = useState("");
	const [inventoryReload, setInventoryReload] = useState(0);
	// Synced offline sales: load the stock again
	useEffect(() => {
		const onSynced = () => setInventoryReload((n) => n + 1);
		window.addEventListener("sellapad:sales-synced", onSynced);
		return () => window.removeEventListener("sellapad:sales-synced", onSynced);
	}, []);
	const [selectedCustomer, setSelectedCustomer] = useState("");
	const [customers, setCustomers] = useState([]);
	const [bankAccounts, setBankAccounts] = useState(null); // null = not loaded yet
	const [bankLoadError, setBankLoadError] = useState("");
	const [receivingBank, setReceivingBank] = useState(""); // bank account id
	// Card sales on the store's card machine: the amount is sent to it, and the
	// sale is recorded once the card is paid
	const [terminals, setTerminals] = useState([]);
	const [terminalId, setTerminalId] = useState("");
	const [posPayment, setPosPayment] = useState(null);
	const [processing, setProcessing] = useState(false);
	const [orderError, setOrderError] = useState("");
	useEffect(() => {
		if (!online && CUSTOMER_METHODS.includes(paymentMethod)) {
			setPaymentMethod("");
			setOrderError("You're offline. Customer balance and credit need the internet, so choose another payment method.");
		}
	}, [online, paymentMethod]);
	const [completedOrder, setCompletedOrder] = useState(null);
	const [queuedOrders, setQueuedOrders] = useState([]);
	const [queueLoaded, setQueueLoaded] = useState(false);
	const [queueBusy, setQueueBusy] = useState(false);
	const [showRecallModal, setShowRecallModal] = useState(false);

	const [toast, setToast] = useState(null);
	const toastTimer = useRef(null);

	const notify = (type, message, title) => {
		clearTimeout(toastTimer.current);
		setToast({ id: Date.now(), type, message, title });
		toastTimer.current = setTimeout(() => setToast(null), TOAST_DURATION[type]);
	};

	const closeToast = () => {
		clearTimeout(toastTimer.current);
		setToast(null);
	};

	useEffect(() => () => clearTimeout(toastTimer.current), []);

	useEffect(() => {
		cartRef.current = cart;
	}, [cart]);

	const needsCustomer = CUSTOMER_METHODS.includes(paymentMethod);
	const needsBank = BANK_METHODS.includes(paymentMethod);

	const fetchBankAccounts = useCallback(async () => {
		setBankLoadError("");
		try {
			const response = await http.get("/bank-accounts");
			setBankAccounts(toList(response.data, "bank_accounts"));
		} catch (err) {
			console.error("Error fetching bank accounts:", err);
			setBankAccounts(null);
			setBankLoadError(
				err.response?.data?.message || "Could not load bank accounts. Please try again."
			);
		}
	}, []);

	// Load the accounts the first time a card or transfer payment is chosen
	useEffect(() => {
		if (needsBank && bankAccounts === null && !bankLoadError) fetchBankAccounts();
	}, [needsBank, bankAccounts, bankLoadError, fetchBankAccounts]);

	useEffect(() => {
		// A customer picked for one method may not qualify for another
		setSelectedCustomer("");
		setCustomers([]);

		const fetchCustomers = async () => {
			try {
				let url = "";

				// Choose endpoint based on payment method
				if (paymentMethod === "customer_balance") {
					url = "/customers";
				} else if (paymentMethod === "credit_limit") {
					url = "/reports/customer-credit";
				} else {
					return; // no fetch needed
				}

				const response = await http.get(url);

				setCustomers(response.data);
			} catch (error) {
				console.error("Error fetching customers:", error);
				setOrderError("Could not load customers. Please try again.");
			}
		};

		fetchCustomers();
	}, [paymentMethod]);

	// Fetch every product once and filter on the client. /products can be
	// paginated, so follow last_page; reading only page one hid whole stores
	// whose products sat on later pages.
	useEffect(() => {
		let cancelled = false;

		const fetchInventory = async () => {
			try {
				setLoading(true);
				const allProducts = [];
				let page = 1;
				let lastPage = 1;

				do {
					const response = await http.get("/products", { params: { page } });
					const body = response.data;
					allProducts.push(...toList(body, "products"));
					lastPage = Number(body?.last_page ?? body?.meta?.last_page ?? 1);
					page += 1;
				} while (page <= lastPage && page <= MAX_PRODUCT_PAGES);

				if (cancelled) return;
				setInventory(allProducts);
				setError(null);
			} catch (err) {
				console.error("Failed to fetch inventory:", err);
				if (!cancelled) setError(err.message);
			} finally {
				if (!cancelled) setLoading(false);
			}
		};

		fetchInventory();
		return () => {
			cancelled = true;
		};
	}, [inventoryReload]);

	// The filter lists every store from /stores. A product stocked in several
	// stores is listed under each of them.
	useEffect(() => {
		const fetchStores = async () => {
			try {
				const response = await http.get("/stores");
				setStores(
					toList(response.data, "stores")
						.filter((store) => store?.id !== undefined && storeNameOf(store))
						.sort((a, b) => storeNameOf(a).localeCompare(storeNameOf(b)))
				);
			} catch (err) {
				console.error("Failed to fetch stores:", err);
			}
		};

		fetchStores();
	}, []);

	// Someone who works at one shop always sells from it
	useEffect(() => {
		if (fixedShop) {
			setSelectedStore(String(fixedShop.id));
			setOrderStore(String(fixedShop.id));
		}
	}, [fixedShop?.id]); // eslint-disable-line react-hooks/exhaustive-deps

	const storeName = (id) =>
		storeNameOf(stores.find((store) => String(store.id) === String(id)));

	// Filter inventory based on store and search term
	useEffect(() => {
		// The list shows what can be sold: shop stock only, and only products a shop holds
		let filtered = sellable.flatMap((item) => {
			const shops = shopStock(item.stores);
			if (shops.length === 0) return [];
			return [{ ...item, stores: shops, stock: totalStock(shops), store: shops.map((s) => s.store).join(", ") }];
		});

		// Filter by store: keep products stocked there and show that store's stock
		if (selectedStore) {
			filtered = filtered.flatMap((item) => {
				const entry = (item.stores || []).find(
					(s) => String(s.store_id) === String(selectedStore)
				);
				return entry ? [{ ...item, stock: entry.stock, store: entry.store }] : [];
			});
		}

		// Filter by search term
		if (searchTerm) {
			const term = searchTerm.toLowerCase();
			filtered = filtered.filter((item) => {
				const productName = item.name || "";
				const productSku = item.sku || "";
				const productBarcode = item.barcode || "";
				const storeName = storeNameOf(item.store) || "";

				return (
					productName.toLowerCase().includes(term) ||
					productSku.toLowerCase().includes(term) ||
					productBarcode.toLowerCase().includes(term) ||
					storeName.toLowerCase().includes(term) ||
					(item.id && item.id.toString().includes(term)) ||
					(item._id && item._id.toString().includes(term))
				);
			});
		}

		setFilteredInventory(filtered);
	}, [selectedStore, searchTerm, sellable]);

	// Handle store filter change; the order is sold from the filtered store by default
	const handleStoreChange = (e) => {
		setSelectedStore(e.target.value);
		setOrderStore(e.target.value);
	};

	// Stock a cart item can sell: the order store's stock, or the total across shops
	// if no store is chosen. Back store stock never counts.
	const availableStock = (item) => {
		const shops = shopStock(item.product_stores);
		if (!Array.isArray(item.product_stores)) return Number(item.product_stock);
		if (orderStore) {
			const entry = shops.find((s) => String(s.store_id) === String(orderStore));
			return entry ? Number(entry.stock) : 0;
		}
		return totalStock(shops);
	};

	// Products stocked in more than one shop need a store to sell from
	const needsOrderStore =
		!orderStore && cart.some((item) => shopStock(item.product_stores).length > 1);

	// Helper function to determine stock status
	const getStockStatus = (stock) => {
		const stockNum = parseInt(stock) || 0;
		if (stockNum === 0) return "out-of-stock";
		if (stockNum <= 10) return "low-stock";
		return "in-stock";
	};

	const stockLabel = (stockStatus, stock) =>
		({
			"in-stock": "In Stock",
			"low-stock": `Low Stock (${stock})`,
			"out-of-stock": "Out of Stock",
		}[stockStatus]);

	// Fetch all cart items (kept off the product list's loading flag so the
	// list doesn't flash a spinner every time an item is added)
	const fetchCart = async () => {
		// Offline the order lives on this computer only
		if (!isOnline()) return;
		try {
			const response = await http.get("/cart");
			const items = response.data.data || [];
			// Keep anything added while offline
			const local = cartRef.current.filter((item) => item.local);
			const merged = [...items, ...local.filter((l) => !items.some((i) => String(i.product_id) === String(l.product_id)))];
			cartRef.current = merged;
			setCart(merged);
		} catch (error) {
			console.error("Error fetching cart:", error);
			if (isOnline()) notify("error", "Could not load the current order.");
		}
	};

	// An order line kept on this computer (offline), shaped like a /cart row
	const localCartItem = (product, quantity = 1) => {
		const shops = shopStock(product.stores);
		return {
			id: `local-${product.id}`,
			local: true,
			product_id: product.id,
			product_name: product.name,
			product_sku: product.sku,
			product_price: product.price,
			product_stock: totalStock(shops),
			product_stores: product.stores || [],
			default_quantity_added: quantity,
		};
	};

	const addLocally = (product, quantity = 1) => {
		if (cartRef.current.some((item) => String(item.product_id) === String(product.id))) return;
		const next = [...cartRef.current, localCartItem(product, quantity)];
		cartRef.current = next;
		setCart(next);
	};

	// Add a product to the order (POST /cart/{id} adds it, or removes it if it is already there)
	const addToCart = async (item, successTitle = "Item added") => {
		if (!isOnline()) {
			addLocally(item);
			notify("success", `${item.name} added to the order.`, successTitle);
			return;
		}
		try {
			setAddingId(item.id);
			await http.post(`/cart/${item.id}`, {});
			notify("success", `${item.name} added to the order.`, successTitle);
			await fetchCart();
		} catch (error) {
			console.error("Error adding cart item:", error);
			// The connection dropped just now: keep the item on this computer
			if (!isOnline()) {
				addLocally(item);
				notify("success", `${item.name} added to the order (offline).`, successTitle);
				return;
			}
			notify(
				"error",
				error.response?.data?.message || `Could not add ${item.name} to the order.`,
				"Item not added"
			);
		} finally {
			setAddingId(null);
		}
	};

	// Several products ticked in "Browse products", added one after another
	// (POST /cart/{id} would remove a product already in the order, so those
	// can't be ticked)
	const addManyToCart = async (products) => {
		setBrowsing(false);
		if (!isOnline()) {
			products.forEach((product) => addLocally(product));
			notify("success", `${products.length} ${products.length === 1 ? "product" : "products"} added to the order.`, "Items added");
			return;
		}
		let added = 0;
		const failed = [];
		for (const product of products) {
			try {
				setAddingId(product.id);
				await http.post(`/cart/${product.id}`, {});
				added += 1;
			} catch (error) {
				failed.push(product.name);
			}
		}
		setAddingId(null);
		await fetchCart();
		if (added) notify("success", `${added} ${added === 1 ? "product" : "products"} added to the order.`, "Items added");
		if (failed.length) notify("error", `Could not add ${failed.join(", ")}.`, "Not added");
	};

	// Why a product can't be sold from here right now, for "Browse products"
	const browseReason = (product) => {
		const shops = shopStock(product.stores);
		if (shops.length === 0) return (product.stores || []).length ? "only in the back store" : "not stocked in any shop";
		const sellingStore = orderStore || selectedStore;
		if (sellingStore) {
			const entry = shops.find((s) => String(s.store_id) === String(sellingStore));
			if (!entry) return `not stocked in ${storeName(sellingStore) || "this shop"}`;
			if ((Number(entry.stock) || 0) <= 0) return "out of stock";
		} else if (totalStock(shops) <= 0) {
			return "out of stock";
		}
		return null;
	};

	// One more of a product already in the order, up to the stock there is.
	// (Posting it to /cart again would take it out of the order instead.)
	const addOneMore = (inCart, product, successTitle) => {
		const quantity = Number(inCart.default_quantity_added) || 1;
		const max = availableStock(inCart);
		if (quantity >= max) {
			notify("error", `Only ${max} ${product.name} in stock.`, "Not added");
			return;
		}

		const addOne = (items) =>
			items.map((item) =>
				item.id === inCart.id
					? { ...item, default_quantity_added: (Number(item.default_quantity_added) || 1) + 1 }
					: item
			);
		cartRef.current = addOne(cartRef.current);
		setCart(addOne);
		notify("success", `${product.name} × ${quantity + 1}`, successTitle);
	};

	// Tapping a product adds it, or one more if it is already in the order
	const handleItemClick = async (item) => {
		if (addingId) return;
		const inCart = cartRef.current.find((cartItem) => String(cartItem.product_id) === String(item.id));
		if (inCart) {
			addOneMore(inCart, item, "Item added");
			return;
		}
		await addToCart(item);
	};

	// ---- Barcode scanning ----------------------------------------------------
	// A scan adds the product, or adds one more if it is already in the order.
	// Scans run one after another, so fast scanning never loses an item or
	// removes one by adding it twice at the same moment.
	const processScanRef = useRef(null);
	processScanRef.current = async (code) => {
		// Don't add items behind an open payment, receipt or recall window
		if (showOrderModal || completedOrder || showRecallModal || browsing) return;

		if (loading) {
			notify("error", "Products are still loading. Scan again in a moment.", "Not added");
			return;
		}

		const product = findProductByCode(sellable, code);
		if (!product) {
			notify("error", `No product has barcode ${code}. Check it on the Manage Products page.`, "Not found");
			return;
		}

		// Stock in the shop this order sells from, or across all shops
		const shops = shopStock(product.stores);
		if (shops.length === 0) {
			notify(
				"error",
				(product.stores || []).length
					? `${product.name} is only in the back store. Move it to a shop first.`
					: `${product.name} isn't stocked in any shop.`,
				"Not added"
			);
			return;
		}
		const sellingStore = orderStore || selectedStore;
		let stock = totalStock(shops);
		if (sellingStore) {
			const entry = shops.find((s) => String(s.store_id) === String(sellingStore));
			if (!entry) {
				notify("error", `${product.name} isn't stocked in ${storeName(sellingStore) || "this store"}.`, "Not added");
				return;
			}
			stock = Number(entry.stock) || 0;
		}
		if (stock <= 0) {
			notify("error", `${product.name} is out of stock.`, "Not added");
			return;
		}

		const inCart = cartRef.current.find((item) => String(item.product_id) === String(product.id));
		if (!inCart) {
			await addToCart(product, "Scanned");
			return;
		}

		addOneMore(inCart, product, "Scanned");
	};

	const scanQueue = useRef(Promise.resolve());
	const queueScan = useCallback((code) => {
		scanQueue.current = scanQueue.current
			.then(() => processScanRef.current?.(code))
			.catch((error) => console.error("Scan failed:", error));
	}, []);

	// Scans made while no text box has focus (the search box handles its own)
	useEffect(() => {
		const buffer = createScanBuffer();
		const onKeyDown = (e) => {
			const target = e.target;
			if (target?.closest?.("input, textarea, select, [contenteditable='true']")) {
				buffer.reset();
				return;
			}
			const code = buffer.push(e.key, e.timeStamp);
			if (code) {
				e.preventDefault();
				queueScan(code);
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [queueScan]);

	// Enter in the search box: an exact barcode or SKU goes straight into the order
	const handleSearchKeyDown = (e) => {
		if (e.key !== "Enter") return;
		const code = searchTerm.trim();
		if (!code) return;

		if (findProductByCode(sellable, code)) {
			e.preventDefault();
			setSearchTerm("");
			queueScan(code);
		} else if (BARCODE_PATTERN.test(code) && /\d{6,}/.test(code)) {
			// Looks like a scanned barcode nobody has registered
			e.preventDefault();
			setSearchTerm("");
			notify("error", `No product has barcode ${code}. Check it on the Manage Products page.`, "Not found");
		}
	};

	// 🗑️ Delete cart item
	const handleDelete = async (item) => {
		try {
			if (!item.local && isOnline()) await http.delete(`/cart/${item.id}`);
			setCart((prev) => prev.filter((cartItem) => cartItem.id !== item.id));
			notify("success", `${item.product_name} removed from the order.`, "Item removed");
		} catch (err) {
			console.error("Error deleting cart item:", err);
			notify("error", `Could not remove ${item.product_name}.`, "Item not removed");
		}
	};

	const handleIncrease = (id) => {
		setCart((prev) =>
			prev.map((item) => {
				if (item.id === id) {
					const currentQty = Number(item.default_quantity_added);
					const maxStock = availableStock(item);
					return {
						...item,
						default_quantity_added: currentQty < maxStock ? currentQty + 1 : currentQty,
					};
				}
				return item;
			})
		);
	};

	// ➖ Decrease quantity
	const handleDecrease = (id) => {
		setCart((prev) =>
			prev.map((item) =>
				item.id === id
					? {
							...item,
							default_quantity_added:
								item.default_quantity_added > 1
									? item.default_quantity_added - 1
									: 1,
					  }
					: item
			)
		);
	};

	const openOrderModal = () => {
		setOrderError("");
		setShowOrderModal(true);
	};

	const closeOrderModal = () => {
		if (processing) return;
		// Closing while the card machine waits cancels the payment on it
		if (posPayment?.status === "pending") http.post(`/pos-payments/${posPayment.id}/cancel`).catch(() => {});
		if (posPayment?.status !== "approved") setPosPayment(null);
		setShowOrderModal(false);
	};

	const findBank = (list, id) => list.find((bank) => String(bank.id) === String(id));

	// Add the sale to the receiving account's balance. The order already carries
	// bank_account_id, so if the server credited the account itself (the balance
	// moved by the sale amount) nothing more is done here; that keeps the money
	// from being counted twice. Returns the account as it now stands.
	const creditReceivingBank = async (bankId, balanceBefore, amount) => {
		const response = await http.get("/bank-accounts");
		const bank = findBank(toList(response.data, "bank_accounts"), bankId);
		if (!bank) throw new Error("The bank account no longer exists.");

		const current = toKobo(bank.balance);
		if (current - balanceBefore >= toKobo(amount)) return bank;

		const balance = (current + toKobo(amount)) / 100;
		await http.put(`/bank-accounts/${bankId}`, {
			bank_name: bank.bank_name,
			account_number: bank.account_number,
			account_name: bank.account_name,
			account_type: bank.account_type,
			branch: bank.branch ?? "",
			description: bank.description ?? "",
			balance,
		});
		return { ...bank, balance };
	};

	// Process the order
	// posPaymentId: the card machine payment that paid this sale (card sales only).
	// Called from a click too, so anything that isn't a number is ignored.
	// Receipt: the shop's name, address and phone from /stores
	const shopFor = (storeId) => {
		const store = stores.find((s) => String(s.id) === String(storeId));
		return store ? { name: storeNameOf(store), address: store.address || "", phone: store.phone || "" } : null;
	};

	// Print the customer's receipt if this computer prints after every sale
	const finishWithReceipt = (receipt) => {
		if (loadReceiptSettings().autoPrint) printReceipt(receipt).catch(() => {});
	};

	// The shop an offline sale comes from: the chosen one, or the only shop
	// every item is stocked in
	const offlineSaleStore = () => {
		const chosen = orderStore || selectedStore || (fixedShop ? String(fixedShop.id) : "");
		if (chosen) return chosen;
		const shopsPerItem = cart.map((item) => shopStock(item.product_stores).map((s) => String(s.store_id)));
		const common = (shopsPerItem[0] || []).filter((id) => shopsPerItem.every((ids) => ids.includes(id)));
		return common.length === 1 ? common[0] : "";
	};

	// Offline: keep the sale on this computer; it syncs when the internet is back
	const saveSaleOffline = async () => {
		const storeId = offlineSaleStore();
		if (!storeId) {
			setOrderError("Choose the shop you're selling from (top of the page) before taking the payment.");
			return;
		}
		if (CUSTOMER_METHODS.includes(paymentMethod)) {
			setOrderError("Customer balance and credit need the internet. Choose another payment method.");
			return;
		}
		const bankId = needsBank ? receivingBank : "";
		const bank = bankId ? findBank(bankAccounts || [], bankId) : null;
		const method = PAYMENT_METHODS.find((m) => m.value === paymentMethod)?.label || paymentMethod;
		const saved = await saveOfflineSale({
			store_id: storeId,
			store_name: storeName(storeId),
			payment_method: paymentMethod,
			payment_label: method,
			payment_reference: paymentReference.trim() || null,
			bank_account_id: bankId || null,
			bank_label: bank ? bankLabel(bank) : null,
			cashier_name: user?.name || null,
			items: cart.map((item) => ({
				product_id: item.product_id,
				name: item.product_name,
				quantity: Number(item.default_quantity_added),
				unit_price: Number(item.product_price),
			})),
		});
		await clearServerCart(cart).catch(() => {});
		const receipt = {
			number: saved.client_ref,
			date: saved.sold_at,
			shop: shopFor(storeId),
			cashier: user?.name,
			items: saved.items.map((item) => ({ name: item.name, quantity: item.quantity, unit_price: item.unit_price })),
			total: saved.total,
			payment: method,
			bank: bank ? bankLabel(bank) : null,
			reference: saved.payment_reference,
			offline: true,
		};
		setCompletedOrder({
			total,
			itemCount,
			method,
			bank: bank ? bankLabel(bank) : null,
			offline: true,
			reference: saved.client_ref,
			receipt,
		});
		finishWithReceipt(receipt);
		cartRef.current = [];
		setCart([]);
		setShowOrderModal(false);
		setPaymentMethod("");
		setPaymentReference("");
	};

	const handleProcessOrder = async (posPaymentId) => {
		const posId = typeof posPaymentId === "number" ? posPaymentId : null;
		if (!isOnline() && !posId) {
			try {
				setProcessing(true);
				setOrderError("");
				await saveSaleOffline();
			} catch (error) {
				console.error("Error saving offline sale:", error);
				setOrderError("Couldn't save the sale on this computer. Try again.");
			} finally {
				setProcessing(false);
			}
			return;
		}
		try {
			setProcessing(true);
			setOrderError("");

			const orderItems = cart.map((item) => ({
				product_id: item.product_id,
				quantity: item.default_quantity_added,
			}));

			const bankId = needsBank ? receivingBank : "";

			// Read the balance just before the sale, to tell afterwards
			// whether the server has already credited it
			let balanceBefore = 0;
			if (bankId) {
				const banks = toList((await http.get("/bank-accounts")).data, "bank_accounts");
				const bank = findBank(banks, bankId);
				if (!bank) {
					setBankAccounts(banks);
					setReceivingBank("");
					setOrderError("That bank account no longer exists. Choose another one.");
					return;
				}
				balanceBefore = toKobo(bank.balance);
			}

			const orderData = {
				customer_id: selectedCustomer || null,
				store_id: orderStore || undefined,
				items: orderItems,
				payment_method: paymentMethod,
				bank_account_id: bankId ? Number(bankId) : null,
				payment_reference: paymentReference.trim() || undefined,
				pos_payment_id: posId || undefined,
			};

			const response = await http.post("/orders", orderData);

			if (response.data) {
				const bank = bankId ? findBank(bankAccounts || [], bankId) : null;
				let bankNotCredited = false;
				if (bankId) {
					try {
						const credited = await creditReceivingBank(bankId, balanceBefore, total);
						setBankAccounts((prev) =>
							(prev || []).map((b) => (String(b.id) === String(bankId) ? { ...b, ...credited } : b))
						);
					} catch (err) {
						// The sale is recorded either way; flag the balance for an accountant
						console.error("Error crediting bank account:", err);
						bankNotCredited = true;
					}
				}

				const sold = response.data;
				const method = PAYMENT_METHODS.find((m) => m.value === paymentMethod)?.label || paymentMethod;
				const soldItems = Array.isArray(sold.items) && sold.items.length
					? sold.items.map((item) => ({
							name: item.product?.name || item.product_name || "Item",
							quantity: Number(item.quantity),
							unit_price: Number(item.unit_price),
					  }))
					: cart.map((item) => ({ name: item.product_name, quantity: Number(item.default_quantity_added), unit_price: Number(item.product_price) }));
				const receipt = {
					number: `#${sold.id}`,
					date: sold.created_at,
					shop: shopFor(sold.items?.[0]?.store_id || orderStore || selectedStore),
					cashier: sold.processed_by || user?.name,
					customer: sold.customer?.name,
					items: soldItems,
					total: Number(sold.total_amount ?? total),
					payment: method,
					bank: bank ? bankLabel(bank) : null,
					reference: paymentReference.trim() || sold.pos_payment?.card || null,
				};
				finishWithReceipt(receipt);

				setPosPayment(null);
				setCompletedOrder({
					receipt,
					total,
					itemCount,
					method:
						PAYMENT_METHODS.find((m) => m.value === paymentMethod)?.label || paymentMethod,
					customer: customers.find((c) => String(c.id) === String(selectedCustomer))?.name,
					bank: bank ? bankLabel(bank) : null,
					bankNotCredited,
				});
				setCart([]);
				setShowOrderModal(false);
				setPaymentMethod("");
				setPaymentReference("");
			}
		} catch (error) {
			console.error("Error processing order:", error);

			if (error.response && error.response.data) {
				console.log("Error details:", error.response.data);
				setOrderError(
					error.response.data.message || "Failed to process order. Please try again."
				);
			} else {
				setOrderError("Could not reach the server. Check your connection and try again.");
			}
		} finally {
			setProcessing(false);
		}
	};

	// Lines kept on this computer (offline) aren't on the server
	const clearServerCart = (items) => {
		const serverIds = items.filter((item) => !item.local).map((item) => item.id);
		if (serverIds.length === 0 || !isOnline()) return Promise.resolve();
		return http.delete("/clear-selected-cart", { data: { cart_ids: serverIds } });
	};

	// Clear all items from cart
	const handleClearOrder = async () => {
		try {
			await clearServerCart(cart);
			setCart([]);
			notify("success", "All items were removed from the order.", "Order cleared");
		} catch (err) {
			console.error("Error clearing cart:", err);
			notify("error", "Could not clear the order.", "Order not cleared");
		}
	};

	// Restore the queue after mount (localStorage isn't available during SSR)
	useEffect(() => {
		setQueuedOrders(loadQueuedOrders());
		setQueueLoaded(true);
	}, []);

	useEffect(() => {
		if (queueLoaded) saveQueuedOrders(queuedOrders);
	}, [queuedOrders, queueLoaded]);

	// Park the current cart so another customer can be served
	const handleQueueOrder = async () => {
		if (queueBusy) return;
		if (cart.length === 0) {
			notify("error", "Add items to the order before queuing it.", "Nothing to queue");
			return;
		}
		if (queuedOrders.length >= MAX_QUEUED_ORDERS) {
			notify(
				"error",
				`Up to ${MAX_QUEUED_ORDERS} orders can be queued. Recall or discard one first.`,
				"Queue is full"
			);
			return;
		}

		try {
			setQueueBusy(true);
			const snapshot = snapshotCart(cart);
			await clearServerCart(cart);
			setQueuedOrders((prev) => [...prev, snapshot]);
			setCart([]);
			notify(
				"success",
				`${queuedCount(snapshot)} item${queuedCount(snapshot) === 1 ? "" : "s"} · ${formatNaira(
					queuedTotal(snapshot)
				)} saved. Recall it from the nav when ready.`,
				"Order queued"
			);
		} catch (err) {
			console.error("Error queuing order:", err);
			notify("error", "Could not queue the order. Please try again.", "Order not queued");
		} finally {
			setQueueBusy(false);
		}
	};

	// Rebuild a queued order in the cart. If the cart already has items they
	// take the recalled order's place in the queue, so nothing is lost.
	const handleRecallOrder = async (order) => {
		if (queueBusy) return;

		try {
			setQueueBusy(true);

			const parked = cart.length > 0 ? snapshotCart(cart) : null;
			if (parked) await clearServerCart(cart);

			// Offline: rebuild it on this computer from the saved product list
			if (!isOnline()) {
				const rows = [];
				const missing = [];
				for (const item of order.items) {
					const product = sellable.find((p) => String(p.id) === String(item.product_id));
					if (product) rows.push(localCartItem(product, item.quantity));
					else missing.push(item.product_name);
				}
				cartRef.current = rows;
				setCart(rows);
				setQueuedOrders((prev) => [...prev.filter((queued) => queued.id !== order.id), ...(parked ? [parked] : [])]);
				setShowRecallModal(false);
				notify(
					missing.length ? "error" : "success",
					missing.length ? `Recalled, but ${missing.join(", ")} isn't in the saved product list.` : "Order recalled.",
					"Order recalled"
				);
				return;
			}

			const failed = [];
			for (const item of order.items) {
				try {
					await http.post(`/cart/${item.product_id}`, {});
				} catch (err) {
					console.error(`Error re-adding ${item.product_name}:`, err);
					failed.push(item.product_name);
				}
			}

			// Quantities are kept on the client, so put them back on the fresh rows
			const response = await http.get("/cart");
			const wanted = new Map(order.items.map((item) => [String(item.product_id), item.quantity]));
			setCart(
				(response.data.data || []).map((row) => {
					const qty = wanted.get(String(row.product_id));
					if (!qty) return row;
					const stock = availableStock(row);
					return {
						...row,
						default_quantity_added: stock > 0 ? Math.min(qty, stock) : qty,
					};
				})
			);

			setQueuedOrders((prev) => [
				...prev.filter((queued) => queued.id !== order.id),
				...(parked ? [parked] : []),
			]);
			setShowRecallModal(false);

			if (failed.length > 0) {
				notify(
					"error",
					`Recalled, but ${failed.join(", ")} could not be added back. ${
						failed.length === 1 ? "It may" : "They may"
					} be out of stock.`,
					"Order partly recalled"
				);
			} else {
				notify(
					"success",
					parked
						? "Your previous order was queued in its place."
						: `${queuedCount(order)} item${queuedCount(order) === 1 ? "" : "s"} back in the order.`,
					"Order recalled"
				);
			}
		} catch (err) {
			console.error("Error recalling order:", err);
			notify("error", "Could not recall the order. Please try again.", "Order not recalled");
			fetchCart();
		} finally {
			setQueueBusy(false);
		}
	};

	const handleDiscardQueued = (order) => {
		setQueuedOrders((prev) => prev.filter((queued) => queued.id !== order.id));
		notify("success", "The queued order was discarded.", "Order discarded");
	};

	// 💰 Calculate totals
	const subtotal = cart.reduce(
		(sum, item) =>
			sum + item.default_quantity_added * parseFloat(item.product_price),
		0
	);
	const discount = 0; // or calculate dynamically
	const total = subtotal - discount;
	const itemCount = cart.reduce((sum, item) => sum + Number(item.default_quantity_added), 0);

	// The shop's card machines, when paying by card
	const cardStore = orderStore || selectedStore;
	const storeTerminals = terminals.filter((t) => !cardStore || String(t.store?.id) === String(cardStore));
	// Offline the card machine can't be reached: the customer pays on it on
	// its own and the cashier types the slip reference
	const usesTerminal = online && paymentMethod === "card" && storeTerminals.length > 0;
	const waitingForCard = posPayment?.status === "pending";

	const chooseTerminal = (id) => {
		setTerminalId(id);
		try {
			if (cardStore) window.localStorage.setItem(`sellapad.terminal.${cardStore}`, id);
		} catch {
			// Not remembered on this device; fine
		}
		const terminal = terminals.find((t) => String(t.id) === String(id));
		if (terminal?.bank_account_id) setReceivingBank(String(terminal.bank_account_id));
	};

	const startCardPayment = async () => {
		setOrderError("");
		setProcessing(true);
		try {
			const { data } = await http.post("/pos-payments", {
				pos_terminal_id: Number(terminalId),
				items: cart.map((item) => ({ product_id: item.product_id, quantity: Number(item.default_quantity_added) })),
			});
			setPosPayment(data);
		} catch (err) {
			const errors = err.response?.data?.errors;
			setOrderError((errors && Object.values(errors)[0]?.[0]) || err.response?.data?.message || "Could not send the amount to the card machine.");
		} finally {
			setProcessing(false);
		}
	};

	const canConfirm =
		Boolean(paymentMethod) &&
		(!usesTerminal || terminalId) &&
		!waitingForCard &&
		(!needsCustomer || selectedCustomer) &&
		(!needsBank || receivingBank) &&
		!needsOrderStore &&
		!processing;

	useEffect(() => {
		fetchCart();
	}, []);

	// Card machines are loaded when paying by card
	useEffect(() => {
		if (paymentMethod !== "card") return;
		http
			.get("/pos-terminals")
			.then(({ data }) => setTerminals(toList(data, "data")))
			.catch(() => setTerminals([]));
	}, [paymentMethod]);

	// Pick the till's card machine: the one used last on this device, or the only one
	useEffect(() => {
		if (!usesTerminal || storeTerminals.some((t) => String(t.id) === terminalId)) return;
		let remembered = "";
		try {
			remembered = window.localStorage.getItem(`sellapad.terminal.${cardStore}`) || "";
		} catch {
			remembered = "";
		}
		const pick = storeTerminals.find((t) => String(t.id) === remembered) || (storeTerminals.length === 1 ? storeTerminals[0] : null);
		if (pick) chooseTerminal(String(pick.id));
	}, [usesTerminal, terminalId, cardStore, terminals]); // eslint-disable-line react-hooks/exhaustive-deps

	// Ask every 1.5 s whether the customer has paid
	useEffect(() => {
		if (posPayment?.status !== "pending") return undefined;
		const timer = window.setInterval(async () => {
			try {
				const { data } = await http.get(`/pos-payments/${posPayment.id}`);
				if (data.status !== "pending") setPosPayment(data);
			} catch {
				// Try again next time
			}
		}, 1500);
		return () => window.clearInterval(timer);
	}, [posPayment?.id, posPayment?.status]);

	// Paid: record the sale with that payment
	useEffect(() => {
		if (posPayment?.status === "approved" && !processing) handleProcessOrder(posPayment.id);
	}, [posPayment?.status]); // eslint-disable-line react-hooks/exhaustive-deps

	// Escape closes whichever dialog is open
	useEffect(() => {
		if (!showOrderModal && !completedOrder && !showRecallModal) return;
		const onKey = (e) => {
			if (e.key !== "Escape") return;
			if (completedOrder) setCompletedOrder(null);
			else if (showRecallModal) {
				if (!queueBusy) setShowRecallModal(false);
			} else closeOrderModal();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const listMeta = [
		loading ? "Loading…" : `${filteredInventory.length} available`,
		selectedStore && storeName(selectedStore),
		searchTerm && `“${searchTerm}”`,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="pt-0 mt-0 font-raleway">
			{toast && <Toast key={toast.id} toast={toast} onClose={closeToast} />}

			{/* Order Modal */}
			{showOrderModal && (
				<ModalShell
					title="Process Order"
					subtitle={`${itemCount} item${itemCount === 1 ? "" : "s"} · ${formatNaira(total)}`}
					icon={ShoppingCart}
					iconClass="bg-blue-600"
					onClose={closeOrderModal}
					busy={processing}
				>
					<div className="px-6 py-5 space-y-5">
						{orderError && (
							<div
								role="alert"
								className="flex items-start gap-3 px-4 py-3 text-sm text-red-800 border border-red-200 bg-red-50"
							>
								<AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-600" />
								<div>
									<p className="font-semibold">Order not processed</p>
									<p className="mt-0.5 text-red-700">{orderError}</p>
								</div>
							</div>
						)}

						{fixedShop ? (
							<p className="px-3 py-2 text-sm text-gray-700 border border-gray-200 bg-gray-50">
								Selling from <span className="font-semibold">{storeNameOf(fixedShop)}</span>, your store.
							</p>
						) : (
						<div>
							<label htmlFor="order-store" className={labelClass}>
								Sell From Store
							</label>
							<Select
								id="order-store"
								value={orderStore}
								onChange={(e) => {
									setOrderError("");
									setOrderStore(e.target.value);
								}}
								disabled={processing}
							>
								<option value="">Select store</option>
								{myShops.map((store) => (
									<option key={store.id} value={store.id}>
										{storeNameOf(store)}
									</option>
								))}
							</Select>
							{needsOrderStore && (
								<p className="mt-1.5 text-xs text-red-600">
									Some items are stocked in more than one store. Choose the store you are
									selling from.
								</p>
							)}
						</div>
						)}

						<div>
							<label htmlFor="payment-method" className={labelClass}>
								Payment Method
							</label>
							<Select
								id="payment-method"
								value={paymentMethod}
								onChange={(e) => {
									setOrderError("");
									setPaymentMethod(e.target.value);
								}}
								disabled={processing}
							>
								<option value="">Select payment method</option>
								{PAYMENT_METHODS.map((method) => (
									<option key={method.value} value={method.value} disabled={offlineBlocked(method.value)}>
										{method.label}
										{offlineBlocked(method.value) ? " (needs internet)" : ""}
									</option>
								))}
							</Select>
						</div>

						{needsBank && (
							<div>
								<label htmlFor="receiving-bank" className={labelClass}>
									Receiving Bank Account
								</label>
								{bankLoadError ? (
									<div className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-red-700 border border-red-200 bg-red-50">
										<span>{bankLoadError}</span>
										<button
											type="button"
											onClick={fetchBankAccounts}
											className="font-semibold underline shrink-0"
										>
											Try again
										</button>
									</div>
								) : (
									<>
										<Select
											id="receiving-bank"
											value={receivingBank}
											onChange={(e) => {
												setOrderError("");
												setReceivingBank(e.target.value);
											}}
											disabled={processing || bankAccounts === null}
										>
											<option value="">
												{bankAccounts === null ? "Loading accounts…" : "Select the account paid into"}
											</option>
											{(bankAccounts || []).map((bank) => (
												<option key={bank.id} value={bank.id}>
													{bankLabel(bank)}
												</option>
											))}
										</Select>
										<p className="mt-1.5 text-xs text-gray-500">
											{bankAccounts?.length === 0
												? "No bank accounts yet. An accountant can add them in Bank Management."
												: `The ${
														paymentMethod === "card" ? "card payment" : "transfer"
												  } is added to this account's balance.`}
										</p>
									</>
								)}
							</div>
						)}

						{needsBank && !usesTerminal && (
							<div>
								<label htmlFor="payment-reference" className={labelClass}>
									{paymentMethod === "card" ? "Card slip reference" : "Transfer reference"}{" "}
									<span className="font-normal text-gray-400">(optional)</span>
								</label>
								<input
									id="payment-reference"
									value={paymentReference}
									onChange={(e) => setPaymentReference(e.target.value)}
									maxLength={100}
									disabled={processing}
									placeholder={paymentMethod === "card" ? "From the card machine's slip" : "From the customer's transfer"}
									className="w-full px-3 py-2 text-sm border border-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
								/>
								{!online && paymentMethod === "card" && (
									<p className="mt-1.5 text-xs text-gray-500">
										Offline: take the payment on the card machine on its own, then type the slip&apos;s reference so it can be matched later.
									</p>
								)}
							</div>
						)}

						{needsCustomer && (
							<div>
								<label htmlFor="customer" className={labelClass}>
									Customer
								</label>
								<Select
									id="customer"
									value={selectedCustomer}
									onChange={(e) => setSelectedCustomer(e.target.value)}
									disabled={processing}
								>
									<option value="">Select customer</option>
									{customers.map((cust) => (
										<option
											key={cust.id}
											value={cust.id}
											// No credit left (limit reached, or no limit): can't buy on credit
											disabled={
												paymentMethod === "credit_limit" &&
												Number(cust.available_credit ?? cust.credit_limit) <= 0
											}
										>
											{cust.name} —{" "}
											{paymentMethod === "customer_balance"
												? `Balance ${formatNaira(cust.balance)}`
												: `${formatNaira(cust.available_credit ?? cust.credit_limit)} credit left`}
										</option>
									))}
								</Select>
								{paymentMethod === "credit_limit" && (
									<p className="mt-1.5 text-xs text-gray-500">
										Customers with no credit left can&apos;t be selected.
									</p>
								)}
							</div>
						)}

						{usesTerminal && !posPayment && (
							<div>
								<label htmlFor="pos-terminal" className={labelClass}>
									Card Machine
								</label>
								<Select id="pos-terminal" value={terminalId} onChange={(e) => chooseTerminal(e.target.value)} disabled={processing}>
									<option value="">Choose the card machine</option>
									{storeTerminals.map((t) => (
										<option key={t.id} value={t.id}>
											{t.name}{t.online === false ? " (screen not open)" : ""}
										</option>
									))}
								</Select>
								<p className="mt-1.5 text-xs text-gray-500">The order total is sent to this machine; the sale is recorded once the card is paid.</p>
							</div>
						)}

						{posPayment && (
							<div
								role="status"
								className={`px-4 py-4 text-sm border ${
									posPayment.status === "pending"
										? "border-blue-200 bg-blue-50 text-blue-900"
										: posPayment.status === "approved"
										? "border-green-200 bg-green-50 text-green-900"
										: "border-red-200 bg-red-50 text-red-800"
								}`}
							>
								{posPayment.status === "pending" ? (
									<div className="flex items-start gap-3">
										<Loader2 size={20} className="mt-0.5 animate-spin shrink-0" />
										<div className="flex-1">
											<p className="font-semibold">{formatNaira(Number(posPayment.amount))} sent to {posPayment.terminal?.name}</p>
											<p>Ask the customer to tap or insert their card and enter their PIN.</p>
											<button
												type="button"
												onClick={() => http.post(`/pos-payments/${posPayment.id}/cancel`).then(({ data }) => setPosPayment(data)).catch(() => {})}
												className="mt-2 text-xs font-semibold underline"
											>
												Cancel the card payment
											</button>
										</div>
									</div>
								) : posPayment.status === "approved" ? (
									<p className="font-semibold">Paid{posPayment.card ? ` (${posPayment.card})` : ""}. {processing ? "Recording the sale…" : "Record the sale to finish."}</p>
								) : (
									<div>
										<p className="font-semibold">{posPayment.status_label}{posPayment.message ? `: ${posPayment.message}` : ""}</p>
										<p>Nothing was sold. Send it again, or choose another payment method.</p>
										<button type="button" onClick={() => setPosPayment(null)} className="mt-2 text-xs font-semibold underline">
											Try again
										</button>
									</div>
								)}
							</div>
						)}

						<div className="grid gap-px bg-gray-200 border border-gray-200">
							<SummaryRow label="Subtotal" value={formatNaira(subtotal)} />
							<SummaryRow
								label="Discount"
								value={formatNaira(discount)}
								valueClass="text-green-700"
							/>
							<SummaryRow label="Total" value={formatNaira(total)} strong />
						</div>
					</div>

					<ModalFooter>
						<button
							type="button"
							onClick={closeOrderModal}
							disabled={processing}
							className={secondaryButtonClass}
						>
							Cancel
						</button>
						<button
							type="button"
							onClick={() =>
								posPayment?.status === "approved"
									? handleProcessOrder(posPayment.id)
									: usesTerminal
									? startCardPayment()
									: handleProcessOrder()
							}
							disabled={!canConfirm || (posPayment && !["approved"].includes(posPayment.status))}
							className={primaryButtonClass}
						>
							{(processing || waitingForCard) && <Loader2 size={16} className="animate-spin" />}
							{waitingForCard
								? "Waiting for the card…"
								: processing
								? "Processing…"
								: posPayment?.status === "approved"
								? "Record the sale"
								: usesTerminal
								? `Send ${formatNaira(total)} to card machine`
								: online
								? "Confirm Order"
								: "Save sale offline"}
						</button>
					</ModalFooter>
				</ModalShell>
			)}

			{/* Recall Order Modal */}
			{browsing && (
				<ProductPicker
					title="Add products to the order"
					products={sellable.map((p) => {
						const shops = shopStock(p.stores);
						return { ...p, stores: shops, stock: totalStock(shops) };
					})}
					stores={myShops}
					storeId={orderStore || selectedStore}
					disabledReason={browseReason}
					addedIds={cart.map((item) => item.product_id)}
					onAdd={addManyToCart}
					onClose={() => setBrowsing(false)}
				/>
			)}

			{showRecallModal && (
				<ModalShell
					title="Recall Order"
					subtitle={`${queuedOrders.length} of ${MAX_QUEUED_ORDERS} queued`}
					icon={History}
					iconClass="bg-blue-600"
					onClose={() => setShowRecallModal(false)}
					busy={queueBusy}
				>
					<div className="px-6 py-5 space-y-4">
						{cart.length > 0 && queuedOrders.length > 0 && (
							<div className="flex items-start gap-3 px-4 py-3 text-sm text-blue-800 border border-blue-200 bg-blue-50">
								<Info size={18} className="mt-0.5 shrink-0 text-blue-600" />
								<p>
									Your current order ({itemCount} item{itemCount === 1 ? "" : "s"}) will be
									queued in place of the one you recall.
								</p>
							</div>
						)}

						{queuedOrders.length === 0 ? (
							<EmptyState icon={History} title="No queued orders" hint="Queue an order to see it here" />
						) : (
							<ul className="border border-gray-200 divide-y divide-gray-200">
								{queuedOrders.map((order, index) => (
									<li key={order.id} className="px-4 py-3.5">
										<div className="flex items-start justify-between gap-3">
											<div className="min-w-0">
												<p className="text-sm font-semibold text-gray-900">
													Order {index + 1}
													<span className="ml-2 text-xs font-normal text-gray-500">
														Queued {formatTime(order.createdAt)}
													</span>
												</p>
												<p className="mt-0.5 text-xs text-gray-500 truncate">
													{order.items
														.map((item) => `${item.quantity}× ${item.product_name}`)
														.join(", ")}
												</p>
											</div>
											<p className="text-sm font-semibold text-gray-900 shrink-0">
												{formatNaira(queuedTotal(order))}
											</p>
										</div>
										<div className="flex items-center justify-between mt-3">
											<span className="text-xs text-gray-500">
												{queuedCount(order)} item{queuedCount(order) === 1 ? "" : "s"}
											</span>
											<div className="flex gap-2">
												<button
													type="button"
													onClick={() => handleDiscardQueued(order)}
													disabled={queueBusy}
													className="flex items-center justify-center px-3 py-1.5 text-xs font-medium text-red-600 transition-colors border border-gray-300 hover:bg-red-50 hover:border-red-200 disabled:opacity-50 disabled:cursor-not-allowed"
												>
													Discard
												</button>
												<button
													type="button"
													onClick={() => handleRecallOrder(order)}
													disabled={queueBusy}
													className="flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white transition-colors bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed"
												>
													{queueBusy && <Loader2 size={12} className="animate-spin" />}
													Recall
												</button>
											</div>
										</div>
									</li>
								))}
							</ul>
						)}
					</div>
					<ModalFooter>
						<button
							type="button"
							onClick={() => setShowRecallModal(false)}
							disabled={queueBusy}
							className={secondaryButtonClass}
						>
							Close
						</button>
					</ModalFooter>
				</ModalShell>
			)}

			{/* Order Success Modal */}
			{completedOrder && (
				<ModalShell
					title={completedOrder.offline ? "Sale saved offline" : "Order Processed"}
					subtitle={
						completedOrder.offline
							? "Kept on this computer; it syncs when the internet is back"
							: "The sale has been recorded"
					}
					icon={CheckCircle2}
					iconClass={completedOrder.offline ? "bg-amber-600" : "bg-green-600"}
					onClose={() => setCompletedOrder(null)}
				>
					<div className="px-6 py-5">
						<div className="px-4 py-5 mb-4 text-center border border-green-200 bg-green-50">
							<p className="text-xs font-semibold tracking-wide text-green-700 uppercase">
								Amount
							</p>
							<p className="mt-1 text-3xl font-bold text-gray-900">
								{formatNaira(completedOrder.total)}
							</p>
						</div>
						<div className="grid gap-px bg-gray-200 border border-gray-200">
							<SummaryRow label="Items" value={completedOrder.itemCount} />
							<SummaryRow label="Payment" value={completedOrder.method} />
							{completedOrder.bank && <SummaryRow label="Paid into" value={completedOrder.bank} />}
							{completedOrder.customer && (
								<SummaryRow label="Customer" value={completedOrder.customer} />
							)}
						</div>
						{completedOrder.offline && (
							<p className="mt-4 text-xs text-gray-600">
								Offline sale <span className="font-mono">{completedOrder.reference}</span>. It shows under{" "}
								<span className="font-semibold">Sync</span> in the top bar until it reaches SellaPad.
							</p>
						)}
						{completedOrder.bankNotCredited && (
							<div
								role="alert"
								className="flex items-start gap-3 px-4 py-3 mt-4 text-sm border text-amber-900 border-amber-300 bg-amber-50"
							>
								<AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
								<p>
									The sale is recorded, but the bank balance wasn&apos;t updated. Ask an accountant
									to add {formatNaira(completedOrder.total)} to {completedOrder.bank} in Bank
									Management.
								</p>
							</div>
						)}
					</div>
					<ModalFooter>
						{completedOrder.receipt && (
							<button
								type="button"
								onClick={() =>
									printReceipt({ ...completedOrder.receipt, copy: loadReceiptSettings().autoPrint }).catch(() => {})
								}
								className={secondaryButtonClass}
							>
								<Printer size={16} />
								Print receipt
							</button>
						)}
						<button
							type="button"
							autoFocus
							onClick={() => setCompletedOrder(null)}
							className={primaryButtonClass}
						>
							Start New Sale
						</button>
					</ModalFooter>
				</ModalShell>
			)}

			<h1 className="hidden mb-2 text-xl font-normal text-gray-800 md:block">
				Sales Point
			</h1>
			<TransactionNav
				onQueueOrder={handleQueueOrder}
				onRecallOrder={() => setShowRecallModal(true)}
				queuedOrdersCount={queuedOrders.length}
				queueDisabled={cart.length === 0 || queueBusy}
			/>

			<div className="flex flex-col gap-5 mt-5 lg:flex-row lg:items-start">
				{/* Products Section */}
				<section className="flex-1 min-w-0 bg-white border border-gray-200">
					<PanelHeader title="Products" meta={listMeta} />

					{noShop && (
						<p className="px-5 py-3 text-sm border-b text-amber-900 border-amber-200 bg-amber-50">
							You aren&apos;t assigned to a store yet, so you can&apos;t sell. Ask an admin to assign you to your shop.
						</p>
					)}
					<div className="grid gap-2 px-5 py-3 border-b border-gray-200 sm:grid-cols-[minmax(0,12rem)_1fr]">
						{fixedShop ? (
							<p className={`${filterFieldClass} flex items-center font-medium`} title="Your store">
								{storeNameOf(fixedShop)}
							</p>
						) : (
						<Select
							slim
							value={selectedStore}
							onChange={handleStoreChange}
							aria-label="Filter by store"
						>
							<option value="">{limitedToSome ? "All my shops" : "All Shops"}</option>
							{myShops.map((store) => (
								<option key={store.id} value={store.id}>
									{storeNameOf(store)}
								</option>
							))}
						</Select>
						)}

						<div>
							<div className="flex gap-2">
							<div className="relative flex-1">
							<Search
								size={13}
								className="absolute text-gray-400 -translate-y-1/2 pointer-events-none left-2.5 top-1/2"
							/>
							<input
								type="search"
								placeholder="Scan a barcode, or search by name or SKU"
								aria-label="Scan a barcode or search products"
								value={searchTerm}
								onChange={(e) => setSearchTerm(e.target.value)}
								onKeyDown={handleSearchKeyDown}
								autoFocus
								autoComplete="off"
								className={`${filterFieldClass} pl-8`}
							/>
							</div>
							<button
								type="button"
								onClick={() => setBrowsing(true)}
								disabled={loading || Boolean(addingId)}
								title="Browse products"
								aria-label="Browse products"
								className="flex items-center justify-center w-9 shrink-0 text-gray-600 bg-white border border-gray-300 hover:bg-gray-50 hover:text-blue-700 disabled:opacity-50"
							>
								<List size={15} />
							</button>
							</div>
						</div>
					</div>

					{loading ? (
						<div className="flex items-center justify-center gap-3 py-12 text-sm text-gray-500">
							<Loader2 size={20} className="text-blue-600 animate-spin" />
							Loading products…
						</div>
					) : error ? (
						<EmptyState
							icon={AlertTriangle}
							tone="red"
							title="Couldn't load products"
							hint={error}
						/>
					) : filteredInventory.length === 0 ? (
						<EmptyState
							icon={Package}
							title="No products found"
							hint={
								selectedStore || searchTerm
									? "Try a different store or search term"
									: "Add products to your inventory to see them here"
							}
						/>
					) : (
						<ul className="divide-y divide-gray-100">
							{filteredInventory.map((item) => {
								const stockStatus = getStockStatus(item.stock);
								const outOfStock = stockStatus === "out-of-stock";
								const isAdding = addingId === item.id;

								return (
									<li key={item.id}>
										<button
											type="button"
											onClick={() => handleItemClick(item)}
											disabled={outOfStock || Boolean(addingId)}
											className="flex items-center w-full gap-4 px-5 py-3.5 text-left transition-colors hover:bg-blue-50/60 focus:outline-none focus-visible:bg-blue-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
										>
											<div className={`flex-1 min-w-0 ${outOfStock ? "opacity-50" : ""}`}>
												<div className="flex items-center gap-2">
													<span className="text-sm font-medium text-gray-900 truncate">
														{item.name}
													</span>
													<span
														className={`shrink-0 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STOCK_BADGE[stockStatus]}`}
													>
														{stockLabel(stockStatus, item.stock)}
													</span>
												</div>
												<div className="flex flex-wrap mt-1 text-xs text-gray-500 gap-x-3 gap-y-0.5">
													<span>SKU {item.sku || "—"}</span>
													<span>{storeNameOf(item.store)}</span>
													<span>ID {item.id}</span>
													{item.description && (
														<span className="capitalize truncate">{item.description}</span>
													)}
												</div>
											</div>

											<div className={`text-right shrink-0 ${outOfStock ? "opacity-50" : ""}`}>
												<div className="text-sm font-semibold text-gray-900">
													{formatNaira(item.price)}
												</div>
												<div className="mt-0.5 text-xs text-gray-500">{item.stock} in stock</div>
											</div>

											<span
												className={`flex items-center justify-center w-8 h-8 shrink-0 ${
													outOfStock ? "bg-gray-100 text-gray-300" : "bg-blue-600 text-white"
												}`}
												aria-hidden="true"
											>
												{isAdding ? (
													<Loader2 size={16} className="animate-spin" />
												) : (
													<Plus size={16} />
												)}
											</span>
										</button>
									</li>
								);
							})}
						</ul>
					)}
				</section>

				{/* Order Preview Section */}
				<aside className="bg-white border border-gray-200 lg:w-96 lg:shrink-0 lg:sticky lg:top-4">
					<PanelHeader
						title="Order Preview"
						meta={cart.length > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : null}
						action={
							cart.length > 0 && (
								<button
									type="button"
									onClick={handleClearOrder}
									className="text-xs font-medium text-red-600 transition-colors hover:text-red-700"
								>
									Clear all
								</button>
							)
						}
					/>

					{cart.length === 0 ? (
						<EmptyState
							icon={ShoppingCart}
							title="No items in order"
							hint="Select products on the left to add them"
						/>
					) : (
						<ul className="divide-y divide-gray-100">
							{cart.map((item) => {
								const qty = Number(item.default_quantity_added);
								const atMax = qty >= availableStock(item);

								return (
									<li key={item.id} className="px-5 py-3.5">
										<div className="flex items-start justify-between gap-3">
											<div className="min-w-0">
												<p className="text-sm font-medium text-gray-900 truncate">
													{item.product_name}
												</p>
												<p className="mt-0.5 text-xs text-gray-500">
													{formatNaira(item.product_price)} each
												</p>
											</div>
											<p className="text-sm font-semibold text-gray-900 shrink-0">
												{formatNaira(parseFloat(item.product_price) * qty)}
											</p>
										</div>

										<div className="flex items-center justify-between mt-2.5">
											<div className="flex items-stretch border border-gray-300">
												<button
													type="button"
													onClick={() => handleDecrease(item.id)}
													disabled={qty <= 1}
													aria-label={`Decrease quantity for ${item.product_name}`}
													className="flex items-center justify-center w-8 h-8 text-gray-600 transition-colors hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed"
												>
													<Minus size={14} />
												</button>
												<span
													className="flex items-center justify-center w-10 h-8 text-sm font-semibold text-gray-900 border-gray-300 border-x"
													aria-live="polite"
												>
													{qty}
												</span>
												<button
													type="button"
													onClick={() => handleIncrease(item.id)}
													disabled={atMax}
													aria-label={`Increase quantity for ${item.product_name}`}
													title={atMax ? "No more stock available" : undefined}
													className="flex items-center justify-center w-8 h-8 text-gray-600 transition-colors hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed"
												>
													<Plus size={14} />
												</button>
											</div>

											<button
												type="button"
												onClick={() => handleDelete(item)}
												title="Remove item"
												aria-label={`Remove ${item.product_name}`}
												className="flex items-center justify-center w-8 h-8 text-gray-400 transition-colors hover:bg-red-50 hover:text-red-600"
											>
												<Trash2 size={16} />
											</button>
										</div>
									</li>
								);
							})}
						</ul>
					)}

					{/* Totals */}
					<div className="grid gap-px bg-gray-200 border-t border-gray-200">
						<SummaryRow label="Subtotal" value={formatNaira(subtotal)} />
						<SummaryRow
							label="Discount"
							value={formatNaira(discount)}
							valueClass="text-green-700"
						/>
						<SummaryRow label="Total" value={formatNaira(total)} strong />
					</div>

					<div className="px-5 py-4 border-t border-gray-200 bg-gray-50">
						<button
							type="button"
							disabled={cart.length === 0}
							onClick={openOrderModal}
							className={`${primaryButtonClass} w-full py-3`}
						>
							<ShoppingCart size={16} />
							Process Order
						</button>
					</div>
				</aside>
			</div>

			<style jsx global>{`
				@keyframes toast-in {
					from {
						opacity: 0;
						transform: translateY(-8px);
					}
					to {
						opacity: 1;
						transform: translateY(0);
					}
				}
				@keyframes toast-progress {
					from {
						width: 100%;
					}
					to {
						width: 0%;
					}
				}
				@keyframes modal-in {
					from {
						opacity: 0;
						transform: translateY(8px) scale(0.98);
					}
					to {
						opacity: 1;
						transform: translateY(0) scale(1);
					}
				}
				.toast-in {
					animation: toast-in 0.2s ease-out;
				}
				.toast-progress {
					animation-name: toast-progress;
					animation-timing-function: linear;
					animation-fill-mode: forwards;
				}
				.modal-in {
					animation: modal-in 0.18s ease-out;
				}
			`}</style>
		</div>
	);
}
