import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '../../store/appStore'
import { hasPermission, isViewAllowed, isViewLicensed } from '../../lib/permissions'
import { formatCurrency as currency } from '../../lib/currency'
import { playSound } from '../../lib/sounds'
import { colorFor } from '../restaurant/restaurantUi'
import { DeliveryInfoModal } from '../restaurant/OrderScreen'
import { DiscountField } from '../restaurant/DiscountField'
import { InvoicePaymentSummary } from '../../components/InvoicePaymentSummary'
import { discountRules } from '../../lib/discount'
import { confirmDialog } from '../../components/ConfirmDialogHost'
import { lineDiscountAmount } from '../../../../shared/types'
import { SalesReturnFlow } from '../returns/SalesReturnFlow'
import { ensureDeleteAllowed } from '../../lib/deleteGuard'
import { registerPosBridge, type PosBridge } from '../../lib/assistantBridge'
import { bestMatch } from '../../lib/assistantActions'
import '../restaurant/restaurant.css'
import './pos.css'
import type {
  CartLine,
  HeldInvoice,
  HeldInvoiceInput,
  HeldPaymentInfo,
  Category,
  CustomerView,
  DeliveryDriver,
  DeliveryZone,
  InvoiceView,
  LoyaltySettings,
  PaymentMethod,
  PosUiSettings,
  PriceTier,
  PrintSettings,
  Product,
  RestaurantTable,
  SalesRep,
  SplitPaymentInput,
  TaxSettings,
  Warehouse
} from '../../../../shared/types'

/** وسائل الدفع المتاحة لتقسيم الفاتورة (الآجل بيتحسب تلقائيًا من الباقي) */
const SPLIT_METHODS: { value: SplitPaymentInput['method']; label: string }[] = [
  { value: 'cash', label: 'نقدًا' },
  { value: 'vodafone_cash', label: 'فودافون كاش' },
  { value: 'instapay', label: 'InstaPay' },
  { value: 'card', label: 'بنكي / فيزا' },
  { value: 'wallet', label: 'محفظة' }
]

/** عمولة خدمة = نسبة من المبلغ، مع حد أدنى */
function calcCommission(amount: number, percent: number, min: number): number {
  return Math.round(Math.max(min, (amount * percent) / 100) * 100) / 100
}

/** تاريخ بعد عدد أيام من النهارده بصيغة YYYY-MM-DD (بالتوقيت المحلي) */
function datePlusDays(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const TIER_LABELS: Record<PriceTier, string> = {
  retail: 'قطاعي',
  wholesale: 'جملة',
  wholesale2: 'جملة الجملة',
  pack: 'عبوة'
}

const PAYMENT_ICONS: Record<string, string> = {
  cash: '💵',
  card: '💳',
  wallet: '👛',
  vodafone_cash: '📱',
  instapay: '⚡',
  mixed: '🔀',
  credit: '📒'
}

/** الكمية اللي تحتها الصنف يتعلّم "قرب يخلص" على كارت البيع */
const LOW_STOCK = 5

/** المتاح للبيع: رصيد الصنف + اللي ممكن يتفكّ من الصنف الكبير (جركن ← كيلو) — السيرفر بيفكّ تلقائيًا وقت البيع */
function sellableQty(product: Product): number {
  const fromParent = product.parentProductId && product.unitsPerParent > 0 ? Math.max(0, Math.floor(product.parentQuantity)) * product.unitsPerParent : 0
  return product.quantity + fromParent
}

function priceForTier(product: Product, tier: PriceTier): number {
  if (tier === 'retail') return product.retailPrice
  return product.prices[tier] ?? product.retailPrice
}

function formatQty(q: number): string {
  return Number.isInteger(q) ? String(q) : q.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

/**
 * تسريع فتح شاشة البيع: آخر قائمة أصناف ومخازن (في الذاكرة + المتصفح من غير الصور) بتظهر فورًا،
 * وبعدها بتتحدّث من السيرفر.
 */
const POS_CACHE_KEY = 'qcp.pos.catalog.v1'
// شاشة «المنفذ» ليها كاش لوحدها عشان مخزنها الافتراضي (القطاعي) ما يتخلطش مع مخزن شاشة البيع
const OUTLET_CACHE_KEY = 'qcp.outlet.catalog.v1'
interface PosCache {
  warehouses: Warehouse[]
  warehouseId: number
  products: Product[]
}
const posMemoryCaches: Record<string, PosCache | null> = {}
function readPosCache(key: string): PosCache | null {
  if (posMemoryCaches[key]) return posMemoryCaches[key]
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null')
    return parsed && Array.isArray(parsed.products) && Array.isArray(parsed.warehouses) ? parsed : null
  } catch {
    return null
  }
}
function writePosCache(key: string, cache: PosCache): void {
  posMemoryCaches[key] = cache
  try {
    localStorage.setItem(key, JSON.stringify({ ...cache, products: cache.products.map((p) => ({ ...p, imageDataUrl: null })) }))
  } catch {
    /* مساحة المتصفح مليانة — الذاكرة كفاية */
  }
}

/** مخزن القطاعي: أول مخزن اسمه فيه «قطاع» (قطاعى/قطاعي) — بيتطابق من غير حساسية للألف والياء */
function findRetailWarehouse(list: Warehouse[]): Warehouse | undefined {
  const norm = (s: string): string => s.replace(/[يى]/g, 'ي').replace(/[أإآ]/g, 'ا')
  return list.find((w) => norm(w.name).includes('قطاع'))
}

/**
 * شاشة البيع. بـ outlet=true بتبقى «المنفذ»: نفس الشاشة بالظبط لكن مفتوحة على مخزن القطاعي،
 * واختيار أي مخزن متاح دايمًا، وكل وسائل الدفع ظاهرة (حتى لو شاشة البيع العادية على «آجل» بس).
 */
export function PosPage({ outlet = false }: { outlet?: boolean } = {}): JSX.Element {
  const { t } = useTranslation()
  const cacheKey = outlet ? OUTLET_CACHE_KEY : POS_CACHE_KEY
  const user = useAppStore((s) => s.user)
  const disabledFeatures = useAppStore((s) => s.disabledFeatures)
  const setView = useAppStore((s) => s.setView)
  const outletAllowed = isViewAllowed(user, 'outlet', disabledFeatures)

  const [cached] = useState(() => readPosCache(cacheKey))
  const [products, setProducts] = useState<Product[]>(cached?.products ?? [])
  // آخر قائمة كاملة (من غير بحث) — بنطابق منها الكود فورًا وإحنا بنكتب، من غير ما نستنى رد السيرفر
  const catalogRef = useRef<Product[]>(cached?.products ?? [])
  // البحث اللي القائمة المعروضة (products) اتجابت بيه — لو نفس اللي اتكتب لما الكاشير يدوس Enter بنضيف من غير ما نستنى السيرفر
  const productsTermRef = useRef('')
  function applyProducts(term: string, list: Product[]): void {
    if (!term.trim()) catalogRef.current = list
    productsTermRef.current = term.trim()
    setProducts(list)
  }
  const [search, setSearch] = useState('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [discountType, setDiscountType] = useState<'percent' | 'value'>('value')
  const [discountValue, setDiscountValue] = useState('')
  const [customerLabel, setCustomerLabel] = useState('')
  /** رصيد كل صنف في السلة في كل مخزن (productId → warehouseId → qty) */
  const dataVersion = useAppStore((s) => s.dataVersion)
  const [lineStocks, setLineStocks] = useState<Record<number, Record<number, number>>>({})
  const [heldList, setHeldList] = useState<HeldInvoice[]>([])
  const [heldSearch, setHeldSearch] = useState('')
  const heldQuery = heldSearch.trim().toLowerCase()
  const filteredHeld = heldQuery
    ? heldList.filter((h) => `${h.customerLabel ?? ''} ${h.customerName ?? ''} ${h.id} ${h.userName ?? ''}`.toLowerCase().includes(heldQuery))
    : heldList
  const [showHeld, setShowHeld] = useState(false)
  useEffect(() => {
    if (!showHeld) {
      setHeldSearch('')
      setHeldSelected(new Set())
    }
  }, [showHeld])
  const [heldMessage, setHeldMessage] = useState<string | null>(null)
  const [heldSelected, setHeldSelected] = useState<Set<number>>(new Set())
  const [bulkPosting, setBulkPosting] = useState(false)
  const posOpenHeld = useAppStore((s) => s.posOpenHeld)
  const setPosOpenHeld = useAppStore((s) => s.setPosOpenHeld)
  /** السطور اللي خانة الخصم بتاعتها مفتوحة (productId) */
  const [discountOpen, setDiscountOpen] = useState<Set<number>>(new Set())
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash')
  const [paid, setPaid] = useState('')
  /** الدفع المقسّم: كل صف وسيلة + مبلغ (الباقي من الإجمالي بيتسجل آجل على العميل) */
  const [splitRows, setSplitRows] = useState<{ method: SplitPaymentInput['method']; amount: string }[]>([])
  const [dueDate, setDueDate] = useState('')
  /** نافذة مبلغ الخدمة اللي ليها عمولة (سحب فودافون كاش مثلًا) */
  const [servicePrompt, setServicePrompt] = useState<Product | null>(null)
  const [serviceAmountStr, setServiceAmountStr] = useState('')
  /** العمولة بيكتبها الكاشير بإيده (ممكن تتقترح من النسبة) — مش كل العمليات عمولتها واحدة */
  const [serviceCommissionStr, setServiceCommissionStr] = useState('')
  const [commissionTouched, setCommissionTouched] = useState(false)
  /** إضافة محل مسوّق جديد من شاشة البيع */
  const [showAddShop, setShowAddShop] = useState(false)
  const [newShopName, setNewShopName] = useState('')
  const [newShopPercent, setNewShopPercent] = useState('10')
  const [shopError, setShopError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<InvoiceView | null>(null)
  const [lastChange, setLastChange] = useState(0)
  const [lastTip, setLastTip] = useState(0)
  const [tipMode, setTipMode] = useState<'return' | 'tip'>('return')
  const [tipStr, setTipStr] = useState('')
  const [checkingOut, setCheckingOut] = useState(false)
  const [dayOpen, setDayOpen] = useState(true)
  const [customers, setCustomers] = useState<CustomerView[]>([])
  const [customerId, setCustomerId] = useState<number | null>(null)
  const [warehouses, setWarehouses] = useState<Warehouse[]>(cached?.warehouses ?? [])
  const [warehouseId, setWarehouseId] = useState<number | null>(cached?.warehouseId ?? null)
  // بيحفظ القائمة الكاملة للفتحة الجاية
  useEffect(() => {
    if (warehouseId && warehouses.length && !search.trim() && !productsTermRef.current && products.length) {
      writePosCache(cacheKey, { warehouses, warehouseId, products })
    }
  }, [products, warehouses, warehouseId])
  const [priceTier, setPriceTier] = useState<PriceTier>('retail')
  const [taxSettings, setTaxSettings] = useState<TaxSettings | null>(null)
  const [printSettings, setPrintSettings] = useState<PrintSettings | null>(null)
  const [loyaltySettings, setLoyaltySettings] = useState<LoyaltySettings | null>(null)
  const [redeemPoints, setRedeemPoints] = useState('0')
  const [showAddCustomer, setShowAddCustomer] = useState(false)
  const [salesReps, setSalesReps] = useState<SalesRep[]>([])
  const [salesRepId, setSalesRepId] = useState<number | null>(null)
  const [vendorSettlement, setVendorSettlement] = useState('0')
  const [phoneSearch, setPhoneSearch] = useState('')
  const [posUiSettings, setPosUiSettings] = useState<PosUiSettings | null>(null)
  const [showTempItem, setShowTempItem] = useState(false)
  const [categories, setCategories] = useState<Category[]>([])
  const [categoryFilter, setCategoryFilter] = useState<number | null>(null)
  const [drawerMessage, setDrawerMessage] = useState<string | null>(null)
  const [openingDrawer, setOpeningDrawer] = useState(false)
  const [restaurantTables, setRestaurantTables] = useState<RestaurantTable[]>([])
  const [dineInEnabled, setDineInEnabled] = useState(false)
  const [tableId, setTableId] = useState<number | null>(null)
  const [showPayment, setShowPayment] = useState(false)
  const [notFound, setNotFound] = useState<string | null>(null)
  // ديلفري من شاشة البيع العادية: null = بيع عادي
  const [delivery, setDelivery] = useState<{ address: string; mark: string; fee: string; driverId: number | null } | null>(null)
  const [showDelivery, setShowDelivery] = useState(false)
  const [drivers, setDrivers] = useState<DeliveryDriver[]>([])
  const [zones, setZones] = useState<DeliveryZone[]>([])
  const licenseLoaded = useAppStore((s) => s.licenseLoaded)
  const deliveryAllowed = licenseLoaded && isViewLicensed('delivery', disabledFeatures)
  // الإكرامية (تيبس) شبه مطاعم — موقوفة في نسخة retail (مفتاح feature:tips)
  const tipsAllowed = !disabledFeatures.includes('feature:tips')
  const allBranchesMode = useAppStore((s) => s.branchesEnabled && s.user?.role === 'admin' && s.activeBranch === 'all')
  const [showReturn, setShowReturn] = useState(false)
  const canReturn = hasPermission(user, 'pos.return') || hasPermission(user, 'invoices.manage')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    window.api.cash.getOpenSession().then((s) => setDayOpen(!!s))
    window.api.customers.list('').then(setCustomers)
    window.api.settings.getTax().then(setTaxSettings)
    window.api.settings.getPrint().then(setPrintSettings)
    window.api.settings.getLoyalty().then(setLoyaltySettings)
    window.api.settings.getPosUi().then(setPosUiSettings)
    window.api.salesReps.list(false).then(setSalesReps)
    window.api.catalog.listCategories().then(setCategories)
    window.api.catalog.listWarehouses().then((list) => {
      setWarehouses(list)
      const defaultId = (outlet ? findRetailWarehouse(list)?.id : undefined) ?? list.find((w) => w.isDefault)?.id ?? list[0]?.id ?? null
      setWarehouseId(defaultId)
    })
  }, [])

  // الطاولات ومناطق التوصيل مش موجودة في النسخ اللي من غير مطاعم (السيرفر بيرفض قنواتها) — منناديهاش أصلًا هناك
  const tablesAllowed = licenseLoaded && isViewLicensed('restaurantTables', disabledFeatures)
  useEffect(() => {
    if (tablesAllowed) {
      window.api.settings.getRestaurant().then((s) => setDineInEnabled(s.dineInEnabled)).catch(() => {})
      window.api.restaurant.listTables().then(setRestaurantTables).catch(() => {})
    } else {
      setDineInEnabled(false)
      setRestaurantTables([])
    }
  }, [tablesAllowed])
  useEffect(() => {
    if (deliveryAllowed) {
      window.api.delivery.listZones().then(setZones).catch(() => {})
      window.api.settings.listDeliveryDrivers().then(setDrivers).catch(() => {})
    } else {
      setZones([])
      setDrivers([])
    }
  }, [deliveryAllowed])

  useEffect(() => {
    // يحدّث كميات المخزون المعروضة فورًا لو جهاز تاني باع نفس الصنف، من غير ما يمس السلة الحالية
    return window.api.onDataChanged(() => {
      if (warehouseId) window.api.catalog.listProducts(search, warehouseId).then((l) => applyProducts(search, l))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouseId, search])

  useEffect(() => {
    if (!warehouseId) return
    const id = setTimeout(() => {
      window.api.catalog.listProducts(search, warehouseId).then((l) => applyProducts(search, l))
    }, search ? 200 : 0)
    return () => clearTimeout(id)
  }, [search, warehouseId])

  useEffect(() => {
    if (!notFound) return
    const id = setTimeout(() => setNotFound(null), 3500)
    return () => clearTimeout(id)
  }, [notFound])

  const subtotal = useMemo(
    () => cart.reduce((sum, l) => sum + l.qty * l.unitPrice - l.discount, 0),
    [cart]
  )
  const discountTotal = useMemo(
    () => (discountType === 'percent' ? subtotal * (Number(discountValue) / 100) : Number(discountValue) || 0),
    [discountType, discountValue, subtotal]
  )
  const preTaxTotal = Math.max(0, subtotal - discountTotal)
  const taxTotal = taxSettings?.enabled ? preTaxTotal * (taxSettings.rate / 100) : 0

  const selectedCustomer = customers.find((c) => c.id === customerId) ?? null
  const selectedShop = salesReps.find((r) => r.id === salesRepId) ?? null
  const phoneMatches =
    phoneSearch.trim().length >= 2
      ? customers
          .filter((c) => {
            const q = phoneSearch.trim()
            return (c.phone && c.phone.replace(/\s/g, '').includes(q)) || c.name.toLowerCase().includes(q.toLowerCase())
          })
          .slice(0, 8)
      : []
  const loyaltyActive = !!loyaltySettings?.enabled && !!selectedCustomer && selectedCustomer.loyaltyEnabled
  const maxRedeemablePoints = selectedCustomer ? Math.floor(selectedCustomer.loyaltyPoints) : 0
  const redeemPointsUsed = loyaltyActive ? Math.min(Number(redeemPoints) || 0, maxRedeemablePoints) : 0
  const redeemDiscount = redeemPointsUsed * (loyaltySettings?.redemptionValue ?? 0)

  const deliveryFee = delivery ? Math.max(0, Number(delivery.fee) || 0) : 0
  const total = Math.max(0, preTaxTotal + taxTotal + deliveryFee - redeemDiscount)
  const paidNum = paid === '' ? total : Number(paid) || 0
  const change = Math.max(0, paidNum - total)
  // الباقي إما يتردّ للعميل أو كله/جزء منه إكرامية (تيبس) بتدخل الدرج
  const tipAmount =
    paymentMethod === 'credit' || !tipsAllowed
      ? 0
      : paymentMethod !== 'cash'
        ? Math.max(0, Number(tipStr) || 0)
        : tipMode === 'tip'
          ? Math.min(change, tipStr === '' ? change : Math.max(0, Number(tipStr) || 0))
          : 0
  const changeToReturn = Math.max(0, change - tipAmount)
  const earnedPointsPreview =
    loyaltyActive && loyaltySettings ? Math.floor(total * loyaltySettings.pointsPerCurrency) : 0

  const maxVendorSettlement =
    selectedCustomer?.linkedVendorId && selectedCustomer.linkedVendorBalance
      ? Math.min(selectedCustomer.linkedVendorBalance, total)
      : 0
  const vendorSettlementUsed = maxVendorSettlement > 0 ? Math.min(Number(vendorSettlement) || 0, maxVendorSettlement) : 0

  // الدفع المقسّم: المطلوب دفعه = الإجمالي - تسوية المورد، والباقي بعد المبالغ المكتوبة بيتسجل آجل
  const requiredToPay = Math.max(0, total - vendorSettlementUsed)
  const splitPaid = splitRows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const splitRemaining = Math.round((requiredToPay - splitPaid) * 100) / 100
  const needsDueDate = paymentMethod === 'credit' || (paymentMethod === 'mixed' && splitRemaining > 0.01)

  function updateSplitRow(idx: number, patch: Partial<{ method: SplitPaymentInput['method']; amount: string }>): void {
    setSplitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }
  function addSplitRow(): void {
    setSplitRows((prev) => {
      const used = new Set(prev.map((r) => r.method))
      const method = SPLIT_METHODS.find((m) => !used.has(m.value))?.value ?? 'cash'
      return [...prev, { method, amount: splitRemaining > 0.01 ? String(splitRemaining) : '' }]
    })
  }
  function selectPaymentMethod(method: PaymentMethod): void {
    setPaymentMethod(method)
    if (method === 'mixed' && splitRows.length === 0) {
      setSplitRows([{ method: 'cash', amount: String(Math.round(requiredToPay * 100) / 100) }])
    }
  }

  const itemsCount = cart.reduce((s, l) => s + l.qty, 0)
  const qtyInCart = useMemo(() => {
    const map = new Map<number, number>()
    for (const l of cart) map.set(l.productId, (map.get(l.productId) ?? 0) + l.qty)
    return map
  }, [cart])
  // لو اللي اتكتب هو كود صنف بالظبط (مش جزء من كود صنف تاني) يظهر الصنف ده لوحده — من القائمة الطازة لو وصلت، وإلا من القائمة الكاملة المحفوظة
  const typedCode = search.trim()
  const exactCodeMatches = typedCode
    ? (() => {
        const fresh = products.filter((p) => p.barcode === typedCode && p.showInPos)
        return fresh.length ? fresh : catalogRef.current.filter((p) => p.barcode === typedCode && p.showInPos)
      })()
    : []
  const visibleProducts = exactCodeMatches.length
    ? exactCodeMatches
    : products.filter((p) => p.showInPos && (categoryFilter === null || p.categoryId === categoryFilter))
  const { allowed: canDiscount, maxPercent: maxDiscountPercent } = discountRules(user, posUiSettings)
  const canEditPrice = !!posUiSettings?.priceEditEnabled && hasPermission(user, 'pos.editPrice')

  /* ------------------------------ الفواتير المعلّقة ------------------------------ */

  const holdEnabled = posUiSettings?.holdInvoicesEnabled !== false
  // (ويب) وضع «حفظ بدون ترحيل»: الفاتورة بتتحفظ وتتطبع من غير ما تأثر على المخزون/الرصيد، وبعدين «حفظ نهائي» من قايمة غير المرحّلة
  const unpostedMode = posUiSettings?.unpostedMode !== false && !!posUiSettings
  // «الترحيل الجماعي» (تحديد + ترحيل المحدد) اختياري من الإعدادات — بيظهر بس في وضع «حفظ بدون ترحيل»
  const bulkPostEnabled = unpostedMode && posUiSettings?.bulkPostEnabled !== false
  // اختيار «المحل المسوّق» في شاشة البيع (بيتقفل من الإعدادات)
  const salesRepPosEnabled = posUiSettings?.salesRepPosEnabled !== false
  // شاشة الدفع على «آجل» بس (وسائل الدفع التانية مخفية) — اختياري من الإعدادات
  const creditOnlyPay = !outlet && !!posUiSettings && posUiSettings.creditOnlyPayment !== false
  const defaultPaymentMethod: PaymentMethod = creditOnlyPay ? 'credit' : 'cash'
  // الصنف بيتضاف بكمية صفر وسعر صفر والمؤشر على الكمية — بيشتغل بس لو تعديل السعر مسموح
  const blankLineMode = !!posUiSettings && posUiSettings.blankLineOnAdd !== false && canEditPrice
  // بعد إضافة صنف في الوضع ده: المؤشر ينط على خانة كميته
  const focusLineRef = useRef<number | null>(null)
  // وقت فتح شاشة الدفع — الـEnter اللي فتحها ممكن «يكبس» زرار التأكيد (بياخد الفوكس أوتوماتيك)، فبنتجاهل أي تأكيد في أول نص ثانية
  const paymentOpenedAtRef = useRef(0)
  useEffect(() => {
    const id = focusLineRef.current
    if (id == null) return
    focusLineRef.current = null
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(`[data-qty-input="${id}"]`)
      input?.focus()
      input?.select()
    }, 0)
  }, [cart])
  // الفاتورة غير المرحّلة اللي اتفتحت للحفظ النهائي — بتفضل محفوظة لحد ما الدفع ينجح (عشان ما تضيعش لو اتقفلت الشاشة)
  const [finalizingHeldId, setFinalizingHeldId] = useState<number | null>(null)
  const finalizingHeldRef = useRef<number | null>(null)
  finalizingHeldRef.current = finalizingHeldId
  const [pendingFinalize, setPendingFinalize] = useState(false)
  const cartRef = useRef({ cart, discountType, discountValue, customerId, customerLabel, warehouseId, total: 0 })
  cartRef.current = { cart, discountType, discountValue, customerId, customerLabel, warehouseId, total }
  // شاشة الدفع مفتوحة لـ«حفظ بدون ترحيل» (نفس الشاشة بالظبط، بس التأكيد بيحفظ من غير ترحيل)
  const [unpostedPay, setUnpostedPay] = useState(false)
  // «اطبع الفاتورة» في شاشة الدفع: الحفظ النهائي لفاتورة غير مرحّلة مابيطبعش إلا لو اتعلّمت (اتطبعت وقت الحفظ بدون ترحيل)
  const [printAfterPost, setPrintAfterPost] = useState(false)
  // اختيارات الدفع المحفوظة مع الفاتورة غير المرحّلة — بترجع في شاشة الدفع وقت الحفظ النهائي
  const pendingPaymentRef = useRef<HeldPaymentInfo | null>(null)
  const finalizingWhatsAppSentRef = useRef(false)
  const autoHoldRef = useRef(false)
  autoHoldRef.current = !!posUiSettings && posUiSettings.holdInvoicesEnabled && posUiSettings.autoHoldOnLeave

  const cartProductKey = cart.filter((l) => !l.isTemp).map((l) => l.productId).join(',')
  useEffect(() => {
    if (!cartProductKey) {
      setLineStocks({})
      return
    }
    window.api.catalog.stockByWarehouse(cartProductKey.split(',').map(Number)).then((rows) => {
      const map: Record<number, Record<number, number>> = {}
      for (const r of rows) (map[r.productId] ??= {})[r.warehouseId] = r.quantity
      setLineStocks(map)
    })
  }, [cartProductKey, dataVersion])

  function refreshHeld(): void {
    window.api.held.list().then(setHeldList).catch(() => {})
  }

  function buildHeldInput(payment?: HeldPaymentInfo): HeldInvoiceInput {
    const c = cartRef.current
    return {
      payload: {
        lines: c.cart,
        discountType: c.discountType,
        discountValue: Number(c.discountValue) || 0,
        customerId: c.customerId,
        customerLabel: c.customerLabel,
        warehouseId: c.warehouseId,
        ...(payment ? { payment } : {})
      },
      total: c.total
    }
  }

  function resetCart(): void {
    setFinalizingHeldId(null)
    finalizingWhatsAppSentRef.current = false
    pendingPaymentRef.current = null
    setCart([])
    setDiscountValue('')
    setCustomerLabel('')
    setDiscountOpen(new Set())
    setCustomerId(null)
  }

  /** «حفظ بدون ترحيل»: بتفتح شاشة الدفع زي الترحيل بالظبط، والحفظ الفعلي في saveUnposted بعد التأكيد */
  function startUnpostedSave(): void {
    if (!user || !cart.length) return
    setUnpostedPay(true)
    openPayment()
  }

  async function saveUnposted(): Promise<void> {
    if (!user || !cart.length || checkingOut) return
    setError(null)
    if (!validatePayment()) return
    setCheckingOut(true)
    try {
      const payment: HeldPaymentInfo = {
        method: paymentMethod,
        received: paid,
        splitRows: paymentMethod === 'mixed' ? splitRows : [],
        dueDate: needsDueDate ? dueDate : ''
      }
      const newId = await window.api.held.hold(buildHeldInput(payment), user.id)
      // لو دي فاتورة غير مرحّلة اتفتحت واتعدّلت: النسخة الجديدة بتحل محل القديمة
      const oldId = finalizingHeldRef.current
      if (oldId != null) await window.api.held.delete(oldId).catch(() => {})
      playSound('save')
      setShowPayment(false)
      setUnpostedPay(false)
      resetCart()
      setPaid('')
      setSplitRows([])
      setDueDate('')
      setPaymentMethod(defaultPaymentMethod)
      setHeldMessage(`💾 الفاتورة اتحفظت بدون ترحيل (رقم ${newId}) — بعد التحصيل افتح «غير مرحّلة» واعمل حفظ نهائي`)
      refreshHeld()
      // رسالة واتساب للعميل زي البيع بالظبط (لو واتساب مفعّل والعميل له رقم) — فشلها مابيأثرش على الحفظ
      void window.api.held.sendWhatsApp(newId).catch(() => {})
      // الطباعة في الخلفية — ما تقفلش شاشة البيع لو الطابعة/QZ Tray اتأخروا
      void window.api.held
        .print(newId, false, posUiSettings?.unpostedCopies ?? 3)
        .then((pr) => {
          if (pr && !pr.ok && pr.error) setHeldMessage(`💾 اتحفظت بدون ترحيل (رقم ${newId}) — الطباعة فشلت: ${pr.error}`)
        })
        .catch(() => {})
    } catch (err: any) {
      setError(err?.message ?? 'تعذر حفظ الفاتورة')
    } finally {
      setCheckingOut(false)
    }
  }

  async function holdCurrent(): Promise<void> {
    if (!user || !cart.length) return
    if (unpostedMode) {
      startUnpostedSave()
      return
    }
    await window.api.held.hold(buildHeldInput(), user.id)
    resetCart()
    setHeldMessage('⏸ الفاتورة اتعلّقت — ترجعلها من زرار "معلّقة"')
    refreshHeld()
  }

  /** openForEdit: فتح الفاتورة غير المرحّلة في السلة للتعديل بس (من غير شاشة الدفع) — بعد التعديل «حفظ بدون ترحيل» بيحل محلها أو «دفع» بيرحّلها */
  async function recallHeld(held: HeldInvoice, openForEdit = false): Promise<void> {
    if (!user) return
    if (unpostedMode) {
      // السلة الحالية (لو مش هي نفسها فاتورة غير مرحّلة مفتوحة) تتحفظ بدون ترحيل الأول عشان ما تضيعش
      if (cart.length && finalizingHeldRef.current == null) await window.api.held.hold(buildHeldInput(), user.id)
      const p = held.payload
      setCart(p.lines)
      setDiscountType(p.discountType)
      setDiscountValue(p.discountValue ? String(p.discountValue) : '')
      setCustomerId(p.customerId)
      setCustomerLabel(p.customerLabel ?? '')
      if (p.warehouseId) setWarehouseId(p.warehouseId)
      setFinalizingHeldId(held.id)
      pendingPaymentRef.current = p.payment ?? null
      // لو اتفتحت للتعديل فالفاتورة ممكن تتغير → رسالة الترحيل تتبعت عادي
      finalizingWhatsAppSentRef.current = !openForEdit && !!p.whatsappSent
      setShowHeld(false)
      if (openForEdit) {
        setHeldMessage(null)
        setTimeout(() => searchRef.current?.focus(), 0)
      } else setPendingFinalize(true)
      refreshHeld()
      return
    }
    // اللي في السلة دلوقتي يتعلّق الأول عشان ما يضيعش
    if (cart.length) await window.api.held.hold(buildHeldInput(), user.id)
    const p = held.payload
    setCart(p.lines)
    setDiscountType(p.discountType)
    setDiscountValue(p.discountValue ? String(p.discountValue) : '')
    setCustomerId(p.customerId)
    setCustomerLabel(p.customerLabel ?? '')
    if (p.warehouseId) setWarehouseId(p.warehouseId)
    await window.api.held.delete(held.id)
    setShowHeld(false)
    refreshHeld()
  }

  /** ترحيل جماعي: بيرحّل كل الفواتير غير المرحّلة المحددة بنفس اختيارات الدفع المحفوظة معاها (من غير ما يفتح شاشة الدفع لكل واحدة) */
  async function postSelectedHeld(): Promise<void> {
    if (!user || bulkPosting) return
    const targets = heldList.filter((h) => heldSelected.has(h.id)).sort((a, b) => a.id - b.id)
    if (!targets.length) return
    const totalSum = targets.reduce((s, h) => s + h.total, 0)
    if (!(await confirmDialog(`ترحيل ${targets.length} فاتورة بإجمالي ${currency(totalSum)}؟ هتترحّل بنفس طريقة الدفع المحفوظة مع كل فاتورة.`, { confirmLabel: 'ترحيل' }))) return
    setBulkPosting(true)
    const failed: string[] = []
    let ok = 0
    try {
      for (const h of targets) {
        try {
          const p = h.payload
          const pay = p.payment
          const method: PaymentMethod = pay?.method ?? 'cash'
          const wh = p.warehouseId ?? warehouseId
          if (!wh || !p.lines.length) throw new Error('بيانات الفاتورة ناقصة')
          const rows = (pay?.splitRows ?? []).map((r) => ({ method: r.method, amount: Number(r.amount) || 0 })).filter((r) => r.amount > 0)
          const splitPaidSum = rows.reduce((s, r) => s + r.amount, 0)
          const result = await window.api.pos.checkout(
            {
              skipWhatsApp: !!p.whatsappSent,
              customerId: p.customerId,
              customerLabel: p.customerLabel ?? '',
              warehouseId: wh,
              lines: p.lines,
              discountType: p.discountType,
              discountValue: Number(p.discountValue) || 0,
              paymentMethod: method,
              paid: method === 'credit' ? 0 : method === 'mixed' ? splitPaidSum : h.total,
              ...(method === 'mixed' ? { payments: rows } : {}),
              dueDate: pay?.dueDate || null,
              tipAmount: 0,
              redeemPoints: 0,
              salesRepId: null,
              vendorSettlementAmount: 0,
              orderType: 'retail',
              tableId: null
            },
            user.id
          )
          if (!result.ok || !result.invoiceId) throw new Error(result.error ?? 'حدث خطأ')
          await window.api.held.delete(h.id).catch(() => {})
          if (finalizingHeldRef.current === h.id) setFinalizingHeldId(null)
          ok++
        } catch (err: any) {
          failed.push(`#${h.id}: ${err?.message ?? 'تعذر الترحيل'}`)
        }
      }
    } finally {
      setBulkPosting(false)
      setHeldSelected(new Set())
      refreshHeld()
      window.api.catalog.listProducts(search, warehouseId).then((l) => applyProducts(search, l))
      window.api.customers.list('').then(setCustomers)
      playSound('sell')
      setHeldMessage(
        `✓ اترحّل ${ok} فاتورة${failed.length ? ` — فشل ${failed.length}: ${failed.join(' | ')}` : ''}`
      )
    }
  }

  async function deleteHeld(held: HeldInvoice): Promise<void> {
    if (!(await confirmDialog(`مسح الفاتورة ${unpostedMode ? 'غير المرحّلة' : 'المعلّقة'} #${held.id}؟`, { danger: true, confirmLabel: 'مسح' }))) return
    await window.api.held.delete(held.id)
    if (finalizingHeldRef.current === held.id) setFinalizingHeldId(null)
    refreshHeld()
  }

  // بعد فتح فاتورة غير مرحّلة للحفظ النهائي: شاشة الدفع بتفتح أول ما السلة تتحمّل
  useEffect(() => {
    if (pendingFinalize && cart.length) {
      setPendingFinalize(false)
      setUnpostedPay(false)
      openPayment()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFinalize, cart])

  useEffect(() => {
    refreshHeld()
    // خرج من الشاشة وفيها فاتورة ما اتحفظتش → تتعلّق تلقائيًا (لو الخيار مفعّل)
    return () => {
      const c = cartRef.current
      if (autoHoldRef.current && c.cart.length && user && finalizingHeldRef.current == null) {
        window.api.held
          .hold(
            {
              payload: {
                lines: c.cart,
                discountType: c.discountType,
                discountValue: Number(c.discountValue) || 0,
                customerId: c.customerId,
                customerLabel: c.customerLabel,
                warehouseId: c.warehouseId
              },
              total: c.total
            },
            user.id
          )
          .catch(() => {})
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (posOpenHeld) {
      setShowHeld(true)
      setPosOpenHeld(false)
      refreshHeld()
    }
  }, [posOpenHeld, setPosOpenHeld])

  function selectCustomer(id: number | null): void {
    setCustomerId(id)
    setPhoneSearch('')
    setRedeemPoints('0')
    setVendorSettlement('0')
  }

  /** بيعيد حساب قيمة خصم السطر بالجنيه بعد أي تغيير في الكمية أو السعر أو الخصم نفسه */
  function withDiscount(l: CartLine): CartLine {
    return { ...l, discount: lineDiscountAmount(l.qty, l.unitPrice, l.discountType, l.discountValue) }
  }

  /** إضافة عملية خدمة ليها عمولة: سعر السطر = العمولة اللي الكاشير كتبها، والمبلغ الأساسي (اختياري) بيتسجل معاه (ولو الخدمة موجودة بالفعل بيتجمع عليها) */
  function addServiceCommissionLine(product: Product, amount: number, fee: number): void {
    const cleanFee = Math.round(fee * 100) / 100
    const noteFor = (a: number): string | null => (a > 0 ? `مبلغ العملية: ${a}` : null)
    setCart((prev) => {
      const existing = prev.find((l) => l.productId === product.id)
      if (existing) {
        const newAmount = (existing.serviceAmount ?? 0) + amount
        return prev.map((l) =>
          l.productId === product.id
            ? withDiscount({ ...l, unitPrice: Math.round((l.unitPrice + cleanFee) * 100) / 100, serviceAmount: newAmount > 0 ? newAmount : null, note: noteFor(newAmount) })
            : l
        )
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: product.name,
          barcode: product.barcode,
          unitPrice: cleanFee,
          qty: 1,
          discount: 0,
          isService: true,
          isCommission: true,
          serviceAmount: amount > 0 ? amount : null,
          note: noteFor(amount)
        }
      ]
    })
    playSound('save')
  }

  function confirmServicePrompt(): void {
    if (!servicePrompt) return
    const fee = Number(serviceCommissionStr)
    if (!(fee > 0)) return
    addServiceCommissionLine(servicePrompt, Number(serviceAmountStr) || 0, fee)
    setServicePrompt(null)
  }

  async function saveNewShop(): Promise<void> {
    const name = newShopName.trim()
    if (!name) {
      setShopError('اكتب اسم المحل')
      return
    }
    try {
      const created = await window.api.salesReps.create({ name, phone: '', commissionPercent: Math.max(0, Number(newShopPercent) || 0) })
      setSalesReps((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
      setSalesRepId(created.id)
      setShowAddShop(false)
      setNewShopName('')
      setShopError(null)
    } catch (err: any) {
      setShopError(err?.message ?? 'تعذر إضافة المحل')
    }
  }

  function addToCart(product: Product, qty = 1): void {
    if (product.isService && product.commissionEnabled) {
      setServiceAmountStr('')
      setServiceCommissionStr('')
      setCommissionTouched(false)
      setServicePrompt(product)
      return
    }
    if (!product.isService && sellableQty(product) <= 0 && !posUiSettings?.allowNegativeStock) return
    // وضع الكتابة اليدوية: صنف جديد بكمية صفر وسعر صفر (وباركود الميزان بوزنه بيفضل زي ما هو)
    const blank = blankLineMode && qty === 1 && !product.isService
    if (blank) focusLineRef.current = product.id
    setCart((prev) => {
      const existing = prev.find((l) => l.productId === product.id)
      if (existing) {
        // الصنف موجود: في الوضع اليدوي مابنزوّدش 1 — بس المؤشر بيروح على كميته
        if (blank) return [...prev]
        return prev.map((l) => (l.productId === product.id ? withDiscount({ ...l, qty: l.qty + qty }) : l))
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: product.name,
          barcode: product.barcode,
          unitPrice: blank ? 0 : priceForTier(product, priceTier),
          qty: blank ? 0 : qty,
          discount: 0,
          ...(product.isService ? { isService: true } : {})
        }
      ]
    })
    playSound('save')
  }

  async function updateQty(productId: number, qty: number): Promise<void> {
    if (qty <= 0) {
      await removeLine(productId)
      return
    }
    const line = cart.find((l) => l.productId === productId)
    if (!line) return
    // تقليل الكمية = حذف جزء من الصنف → نفس صلاحية الحذف (أو باسورد الأدمن)
    if (qty < line.qty) {
      const ok = await ensureDeleteAllowed(
        user,
        `تقليل كمية "${line.name}" من ${formatQty(line.qty)} إلى ${formatQty(qty)}`,
        `شاشة البيع: تقليل ${line.name} من ${formatQty(line.qty)} إلى ${formatQty(qty)}`
      )
      if (!ok) return
    }
    setCart((prev) => prev.map((l) => (l.productId === productId ? withDiscount({ ...l, qty }) : l)))
  }

  function updateLinePrice(productId: number, unitPrice: number): void {
    setCart((prev) => prev.map((l) => (l.productId === productId ? withDiscount({ ...l, unitPrice }) : l)))
  }

  function updateLineDiscount(productId: number, discountType: 'percent' | 'value', value: string): void {
    setCart((prev) =>
      prev.map((l) => (l.productId === productId ? withDiscount({ ...l, discountType, discountValue: Number(value) || 0 }) : l))
    )
  }

  function toggleLineDiscount(productId: number): void {
    setDiscountOpen((prev) => {
      const next = new Set(prev)
      if (next.has(productId)) next.delete(productId)
      else next.add(productId)
      return next
    })
  }

  function setLineWarehouse(productId: number, lineWarehouseId: number): void {
    setCart((prev) => prev.map((l) => (l.productId === productId ? { ...l, warehouseId: lineWarehouseId } : l)))
  }

  function updateLineSerial(productId: number, serialNumber: string): void {
    setCart((prev) => prev.map((l) => (l.productId === productId ? { ...l, serialNumber } : l)))
  }

  async function removeLine(productId: number): Promise<void> {
    const line = cart.find((l) => l.productId === productId)
    if (!line) return
    const ok = await ensureDeleteAllowed(
      user,
      `حذف "${line.name}" من الفاتورة`,
      `شاشة البيع: حذف ${line.name} × ${formatQty(line.qty)} (${currency(line.qty * line.unitPrice)})`
    )
    if (!ok) return
    setCart((prev) => prev.filter((l) => l.productId !== productId))
    playSound('delete')
  }

  async function clearCart(): Promise<void> {
    if (!cart.length) return
    const ok = await ensureDeleteAllowed(
      user,
      'مسح كل الأصناف من الفاتورة؟',
      `شاشة البيع: مسح الفاتورة كلها (${cart.length} صنف، ${currency(subtotal)})`,
      { confirmIfAllowed: true }
    )
    if (!ok) return
    setCart([])
    setDiscountValue('')
    setDiscountOpen(new Set())
    playSound('delete')
    searchRef.current?.focus()
  }

  function addTempItem(name: string, price: number, qty: number): void {
    setCart((prev) => [
      ...prev,
      { productId: -Date.now(), name, barcode: '', unitPrice: price, qty, discount: 0, isTemp: true }
    ])
    setShowTempItem(false)
  }

  async function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>): Promise<void> {
    if (e.key !== 'Enter') return
    const term = search.trim()
    if (!term) {
      // Enter في خانة بحث فاضية = افتح الدفع على طول (أسرع للكاشير اللي شغال بالباركود)
      if (cart.length) {
        setUnpostedPay(false)
        openPayment()
      }
      return
    }

    // القائمة المعروضة بتتحدّث بعد 200ms من الكتابة — الباركود سكانر بيكتب ويدوس Enter أسرع من كده،
    // فبنجيب نتيجة البحث طازة هنا بدل ما نطابق على قائمة قديمة (ممكن تضيف صنف غلط)
    // وضع الكتابة اليدوية: لو القائمة المعروضة هي نتيجة نفس البحث نضيف فورًا — الكاشير بيبدأ يكتب الكمية على طول بعد Enter
    // وأي تأخير في رد السيرفر كان هيخلّي الأرقام تقع في خانة البحث
    const fresh =
      blankLineMode && productsTermRef.current === term
        ? products
        : warehouseId
          ? await window.api.catalog.listProducts(term, warehouseId)
          : products
    const exact = fresh.find((p) => p.barcode === term)
    if (exact) {
      addToCart(exact)
      setSearch('')
      return
    }

    // باركود ميزان (وزن): {بادئة}{كود الصنف}{الوزن بالجرام}{رقم تحقق}
    if (/^\d{13}$/.test(term)) {
      const decoded = await window.api.barcode.decodeWeight(term)
      if (decoded.matched && decoded.productCode) {
        const byCode = await window.api.catalog.listProducts(decoded.productCode, warehouseId!)
        const product = byCode.find((p) => p.barcode === decoded.productCode)
        if (product) {
          addToCart(product, (decoded.weightGrams ?? 0) / 1000)
          setSearch('')
          return
        }
      }
    }

    // نتيجة بحث وحيدة بالاسم → نضيفها على طول
    const matches = fresh.filter((p) => p.showInPos)
    if (matches.length === 1) {
      addToCart(matches[0])
      setSearch('')
      return
    }
    if (!matches.length) {
      setNotFound(term)
      playSound('delete')
    }
  }

  async function handleOpenDrawer(): Promise<void> {
    setOpeningDrawer(true)
    setDrawerMessage(null)
    try {
      const result = await window.api.print.openDrawer()
      setDrawerMessage(result.ok ? null : (result.error ?? 'تعذر فتح الدرج'))
    } finally {
      setOpeningDrawer(false)
    }
  }

  function openPayment(): void {
    if (!cart.length) return
    setError(null)
    // وضع الكتابة اليدوية: ماينفعش الفاتورة تتدفع وفيها صنف كميته أو سعره صفر
    if (blankLineMode) {
      const incomplete = cart.find((l) => !l.isCommission && (!(l.qty > 0) || !(l.unitPrice > 0)))
      if (incomplete) {
        setError(`اكتب الكمية والسعر لصنف "${incomplete.name}" قبل الدفع`)
        const field = incomplete.qty > 0 ? 'data-price-input' : 'data-qty-input'
        document.querySelector<HTMLInputElement>(`[${field}="${incomplete.productId}"]`)?.focus()
        return
      }
    }
    paymentOpenedAtRef.current = Date.now()
    setPrintAfterPost(finalizingHeldRef.current == null && !!printSettings?.autoPrintAfterSale)
    if (creditOnlyPay) setPaymentMethod('credit')
    setPaid('')
    setSplitRows([])
    setDueDate(datePlusDays(30))
    setTipMode('return')
    setTipStr('')
    // فاتورة غير مرحّلة مفتوحة: نفس اختيارات الدفع اللي اتحفظت معاها (تتعدّل عادي قبل التأكيد)
    const saved = pendingPaymentRef.current
    pendingPaymentRef.current = null
    if (saved) {
      setPaymentMethod(saved.method)
      setPaid(saved.received ?? '')
      setSplitRows(saved.splitRows ?? [])
      if (saved.dueDate) setDueDate(saved.dueDate)
    }
    setShowPayment(true)
  }

  /** نفس شروط شاشة الدفع للترحيل والحفظ بدون ترحيل — بترجّع false وتعرض الخطأ لو فيه حاجة ناقصة */
  function validatePayment(): boolean {
    if (paymentMethod === 'credit' && customerId === null) {
      setError('لازم تختار عميل حقيقي عشان تسجل بيع آجل')
      return false
    }
    if (paymentMethod === 'cash' && paidNum < total - 0.001) {
      setError('المبلغ المستلم أقل من الصافي — لو العميل هيدفع الباقي بعدين اختار "آجل"')
      return false
    }
    if (paymentMethod === 'mixed') {
      if (splitPaid <= 0) {
        setError('اكتب المبالغ المدفوعة لكل وسيلة')
        return false
      }
      if (splitRemaining < -0.01) {
        setError('مجموع المبالغ أكبر من المطلوب دفعه')
        return false
      }
      if (splitRemaining > 0.01 && customerId === null) {
        setError('لسه فيه باقي ' + currency(splitRemaining) + ' — كمّل الدفع أو اختار عميل عشان يتسجل عليه آجل')
        return false
      }
    }
    if (needsDueDate && !dueDate) {
      setError('اختار تاريخ الاستحقاق للجزء الآجل')
      return false
    }
    return true
  }

  /** زرار التأكيد في شاشة الدفع (و Enter): ترحيل عادي أو حفظ بدون ترحيل حسب اللي فتح الشاشة */
  function confirmPayment(): void {
    if (Date.now() - paymentOpenedAtRef.current < 600) return
    if (unpostedPay) void saveUnposted()
    else void handleCheckout()
  }

  // ───────── جسر المساعد الذكي: بينفّذ على السلة والدفع بنفس دوال الشاشة (راجع lib/assistantBridge.ts) ─────────
  const assistantAutoConfirmRef = useRef(false)
  const assistantRef = useRef<PosBridge>(null as unknown as PosBridge)
  assistantRef.current = {
    cartCount: () => cart.length,
    setCustomer: (id) => selectCustomer(id),
    addByQuery: async (query, qty, price) => {
      const term = query.trim()
      if (!warehouseId) return { ok: false, message: '⚠️ المخزن لسه بيتحمّل — جرّب تاني' }
      const list = await window.api.catalog.listProducts(term, warehouseId)
      const exact = list.find((p) => p.barcode === term)
      const m = exact ? { item: exact, ties: 1 } : bestMatch(list.filter((p) => p.showInPos), term, (p) => p.name)
      const product = m?.item
      if (!product) return { ok: false, message: `⚠️ ما لقيتش صنف «${term}»` }
      if (product.isService && product.commissionEnabled) return { ok: false, message: `⚠️ «${product.name}» خدمة بعمولة — ضيفها يدوي من الشاشة` }
      const available = sellableQty(product)
      if (!product.isService && available <= 0 && !posUiSettings?.allowNegativeStock) return { ok: false, message: `⚠️ «${product.name}» مفيش منه رصيد` }
      const useCustomPrice = price != null && canEditPrice
      const unitPrice = useCustomPrice ? (price as number) : priceForTier(product, priceTier)
      setCart((prev) => {
        const existing = prev.find((l) => l.productId === product.id)
        if (existing) {
          return prev.map((l) => (l.productId === product.id ? withDiscount({ ...l, qty: l.qty + qty, ...(useCustomPrice ? { unitPrice } : {}) }) : l))
        }
        return [
          ...prev,
          { productId: product.id, name: product.name, barcode: product.barcode, unitPrice, qty, discount: 0, ...(product.isService ? { isService: true } : {}) }
        ]
      })
      playSound('save')
      const notes: string[] = []
      if (m && m.ties > 1) notes.push(`فيه ${m.ties} أصناف مشابهة — راجع الاختيار`)
      if (price != null && !canEditPrice) notes.push('السعر ما اتغيّرش — مفيش صلاحية تعديل سعر')
      if (!product.isService && qty > available && !posUiSettings?.allowNegativeStock) notes.push(`المتاح ${formatQty(available)} بس`)
      return { ok: true, message: `✅ ${product.name} × ${formatQty(qty)} بسعر ${currency(unitPrice)}${notes.length ? ` (${notes.join('، ')})` : ''}` }
    },
    startPayment: (method, autoConfirm) => {
      // بعد ما React يرسم السلة الجديدة (الأصناف اتضافت بـsetCart) نفتح الدفع بالقيم المحدّثة
      setTimeout(() => {
        setUnpostedPay(false)
        if (autoConfirm) assistantAutoConfirmRef.current = true
        openPaymentRef.current(method)
      }, 80)
      return { ok: true, message: '💳 فتحت شاشة الدفع' }
    }
  }
  const openPaymentRef = useRef<(method: string | null) => void>(() => {})
  openPaymentRef.current = (method) => {
    openPayment()
    if (method) setPaymentMethod(method as PaymentMethod)
  }
  useEffect(() => registerPosBridge({
    cartCount: () => assistantRef.current.cartCount(),
    setCustomer: (id) => assistantRef.current.setCustomer(id),
    addByQuery: (q, qty, price) => assistantRef.current.addByQuery(q, qty, price),
    startPayment: (method, auto) => assistantRef.current.startPayment(method, auto)
  }), [])
  // لو المساعد طلب «حفظ نهائي» من غير تأكيد: بعد ما شاشة الدفع تفتح (وبعد حارس الـ600ms) نأكّد الحفظ
  const confirmPaymentRef = useRef<() => void>(() => {})
  confirmPaymentRef.current = confirmPayment
  useEffect(() => {
    if (!showPayment || !assistantAutoConfirmRef.current) return
    assistantAutoConfirmRef.current = false
    const id = setTimeout(() => confirmPaymentRef.current(), 750)
    return () => clearTimeout(id)
  }, [showPayment])

  async function handleCheckout(): Promise<void> {
    if (!user || !warehouseId || checkingOut) return
    setError(null)
    if (!validatePayment()) return

    setCheckingOut(true)
    try {
      const result = await window.api.pos.checkout(
        {
          // الفاتورة كانت محفوظة بدون ترحيل ورسالتها اتبعتت وقت الحفظ → ماتتبعتش تاني
          skipWhatsApp: finalizingHeldRef.current != null && finalizingWhatsAppSentRef.current,
          customerId,
          customerLabel,
          warehouseId,
          lines: cart,
          discountType,
          discountValue: Number(discountValue) || 0,
          paymentMethod,
          // المدفوع = قيمة الفاتورة، مش المبلغ اللي العميل ادّاه — الفكة بترجع له، ودرج الوردية
          // بيجمع "paid" كفلوس داخلة فعلًا (قبل كده الفكة كانت بتتحسب زيادة في الدرج)
          paid: paymentMethod === 'credit' ? 0 : paymentMethod === 'mixed' ? splitPaid : total,
          ...(paymentMethod === 'mixed'
            ? {
                payments: splitRows
                  .map((r) => ({ method: r.method, amount: Number(r.amount) || 0 }))
                  .filter((r) => r.amount > 0)
              }
            : {}),
          dueDate: needsDueDate ? dueDate : null,
          tipAmount,
          redeemPoints: redeemPointsUsed,
          salesRepId: salesRepPosEnabled ? salesRepId : null,
          vendorSettlementAmount: vendorSettlementUsed,
          orderType: delivery ? 'delivery' : tableId ? 'dine_in' : 'retail',
          tableId: delivery ? null : tableId,
          ...(delivery
            ? {
                deliveryFee,
                deliveryDriverId: delivery.driverId,
                deliveryAddress: delivery.address,
                deliveryMark: delivery.mark
              }
            : {})
        },
        user.id
      )

      if (!result.ok || !result.invoiceId) {
        setError(result.error ?? 'حدث خطأ')
        return
      }

      playSound('sell')
      setLastChange(paymentMethod === 'cash' ? changeToReturn : 0)
      setLastTip(tipAmount)
      setShowPayment(false)
      const view = await window.api.invoices.getView(result.invoiceId)
      setReceipt(view)
      if (printAfterPost) {
        window.api.print.receipt(result.invoiceId)
      }
      // الحفظ النهائي نجح → الفاتورة غير المرحّلة تتشال من القايمة
      if (finalizingHeldRef.current != null) {
        await window.api.held.delete(finalizingHeldRef.current).catch(() => {})
        setFinalizingHeldId(null)
        finalizingWhatsAppSentRef.current = false
        refreshHeld()
      }
      setCart([])
      setDiscountValue('')
      setCustomerLabel('')
      setDiscountOpen(new Set())
      setPaid('')
      setSplitRows([])
      setDueDate('')
      setPaymentMethod(defaultPaymentMethod)
      setCustomerId(null)
      setRedeemPoints('0')
      setSalesRepId(null)
      setVendorSettlement('0')
      setPhoneSearch('')
      setTableId(null)
      setDelivery(null)
      window.api.customers.list('').then(setCustomers)
      window.api.catalog.listProducts(search, warehouseId).then((l) => applyProducts(search, l))
    } finally {
      setCheckingOut(false)
    }
  }

  const sidebarEnabled = !!posUiSettings?.categorySidebarEnabled
  const quickCash = Array.from(
    new Set([total, Math.ceil(total / 5) * 5, Math.ceil(total / 10) * 10, Math.ceil(total / 50) * 50, Math.ceil(total / 100) * 100, Math.ceil(total / 200) * 200])
  )
    .filter((v) => v >= total && v > 0)
    .slice(0, 5)

  const paymentMethods: { value: PaymentMethod; label: string }[] = [
    { value: 'cash', label: t('pos.cash') },
    { value: 'card', label: t('pos.card') },
    { value: 'wallet', label: t('pos.wallet') },
    { value: 'vodafone_cash', label: t('pos.vodafoneCash') },
    { value: 'instapay', label: t('pos.instapay') },
    { value: 'mixed', label: 'تقسيم الدفع' },
    { value: 'credit', label: t('pos.credit') }
  ].filter((m) => !creditOnlyPay || m.value === 'credit' || m.value === paymentMethod) as { value: PaymentMethod; label: string }[]

  return (
    <div
      className="rst-root rst-order"
      style={{
        gridTemplateColumns: sidebarEnabled
          ? '170px minmax(0, 1fr) clamp(460px, 34vw, 560px)'
          : 'minmax(0, 1fr) clamp(460px, 34vw, 560px)',
        overflow: 'hidden'
      }}
    >
      {sidebarEnabled && (
        <div className="rst-cats-side">
          <button type="button" className={`rst-cat ${categoryFilter === null ? 'active' : ''}`} onClick={() => setCategoryFilter(null)}>
            {t('posUi.allCategories')}
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`rst-cat ${categoryFilter === c.id ? 'active' : ''}`}
              onClick={() => setCategoryFilter(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {/* ------------------------------ الأصناف ------------------------------ */}
      <div className="rst-menu">
        <div className="pos-topbar">
          <h1 className="pos-title">{outlet ? `🏪 ${t('nav.outlet')}` : `🛒 ${t('pos.title')}`}</h1>
          <div className="pos-tools">
            {(outlet || posUiSettings?.multiWarehouseEnabled !== false) && warehouses.length > 1 && (
              <select className="qcp-select" value={warehouseId ?? ''} onChange={(e) => setWarehouseId(Number(e.target.value))} title="المخزن">
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    🏬 {w.name}
                  </option>
                ))}
              </select>
            )}
            <div className="rst-seg" title="شريحة السعر">
              {(Object.keys(TIER_LABELS) as PriceTier[]).map((tier) => (
                <button key={tier} type="button" className={priceTier === tier ? 'active' : ''} onClick={() => setPriceTier(tier)}>
                  {TIER_LABELS[tier]}
                </button>
              ))}
            </div>
            {deliveryAllowed && (
              <button
                type="button"
                className={`pos-tool-btn ${delivery ? 'active' : ''}`}
                onClick={() => setShowDelivery(true)}
                title="بيع ديلفري: عميل + عنوان + رسوم توصيل + طيار"
              >
                🛵 ديلفري
              </button>
            )}
            {canReturn && (
              <button type="button" className="pos-tool-btn" onClick={() => setShowReturn(true)} title="مرتجع من فاتورة بيع سابقة">
                ↩️ مرتجع
              </button>
            )}
            {!delivery && dineInEnabled && restaurantTables.length > 0 && (
              <select className="qcp-select" value={tableId ?? ''} onChange={(e) => setTableId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">🪑 بدون ترابيزة</option>
                {restaurantTables
                  .filter((tb) => tb.status === 'available' || tb.id === tableId)
                  .map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      🪑 {tb.name}
                    </option>
                  ))}
              </select>
            )}
            {posUiSettings?.allowTempItem && (
              <button type="button" className="pos-tool-btn" onClick={() => setShowTempItem(true)}>
                ✚ {t('posUi.tempItemButton')}
              </button>
            )}
            {outlet && (
              <button type="button" className="pos-tool-btn" onClick={() => setView('pos')} title="الرجوع لشاشة البيع العادية">
                🛒 {t('pos.title')}
              </button>
            )}
            {!outlet && outletAllowed ? (
              // زرار «المنفذ» مكان «فتح الدرج» في شاشة البيع — بيفتح نفس الشاشة على مخزن القطاعي
              <button type="button" className="pos-tool-btn" onClick={() => setView('outlet')} title="شاشة المنفذ (مخزن القطاعي)">
                🏪 {t('nav.outlet')}
              </button>
            ) : (
              <button type="button" className="pos-tool-btn" disabled={openingDrawer} onClick={handleOpenDrawer}>
                🗄️ {t('pos.openDrawer')}
              </button>
            )}
          </div>
        </div>

        {allBranchesMode && <div className="rst-error">🏬 اختار فرع محدد من أعلى الشاشة قبل البيع (أنت على "كل الفروع")</div>}
        {!allBranchesMode && !dayOpen && <div className="rst-error">⚠️ {t('pos.dayNotStarted')}</div>}
        {drawerMessage && <div className="rst-error">{drawerMessage}</div>}

        <div className="pos-search">
          <span className="ic">🔍</span>
          <input
            ref={searchRef}
            placeholder={t('pos.searchPlaceholder') ?? ''}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => void handleSearchKeyDown(e)}
            autoFocus
          />
          <span className="hint">{search ? 'Enter = إضافة' : cart.length ? 'Enter = دفع' : 'باركود / اسم'}</span>
        </div>
        {notFound && <div className="rst-error">مفيش صنف بالكود/الاسم "{notFound}"</div>}

        {!sidebarEnabled && categories.length > 0 && (
          <div className="rst-cats">
            <button type="button" className={`rst-cat ${categoryFilter === null ? 'active' : ''}`} onClick={() => setCategoryFilter(null)}>
              {t('posUi.allCategories')}
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`rst-cat ${categoryFilter === c.id ? 'active' : ''}`}
                onClick={() => setCategoryFilter(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>
        )}

        <div className="rst-products">
          {visibleProducts.map((p) => {
            const sellable = sellableQty(p)
            const out = !p.isService && sellable <= 0 && !posUiSettings?.allowNegativeStock
            const inCart = qtyInCart.get(p.id)
            return (
              <button
                key={p.id}
                type="button"
                className={`rst-product ${out ? 'out' : ''}`}
                onClick={() => addToCart(p)}
                disabled={out}
                title={p.barcode}
              >
                <div className="rst-product-img" style={{ background: p.imageDataUrl ? 'var(--qcp-bg-sunken)' : colorFor(p.name) }}>
                  {p.imageDataUrl ? <img src={p.imageDataUrl} alt="" /> : p.name.trim().charAt(0)}
                </div>
                <div className="rst-product-body">
                  <div className="rst-product-name">{p.name}</div>
                  <div className="rst-product-price">
                    {p.isService && p.commissionEnabled ? (p.commissionPercent > 0 ? `عمولة ${p.commissionPercent}%` : 'اكتب العمولة') : currency(priceForTier(p, priceTier))}
                  </div>
                  {p.isService ? (
                    <span className="pos-stock">🛠 خدمة</span>
                  ) : (
                    <span className={`pos-stock ${out ? 'out' : sellable <= LOW_STOCK ? 'low' : ''}`}>
                      {out ? 'نفذ' : sellable <= 0 ? `رصيد ${formatQty(p.quantity)} (بالسالب)` : `متاح ${formatQty(sellable)}`}
                    </span>
                  )}
                </div>
                {inCart ? <span className="rst-product-qty">{formatQty(inCart)}</span> : null}
              </button>
            )
          })}
          {!visibleProducts.length && (
            <div className="rst-empty" style={{ gridColumn: '1 / -1' }}>
              <span className="big">📦</span>
              {search ? 'مفيش أصناف مطابقة للبحث' : 'مفيش أصناف في التصنيف ده'}
            </div>
          )}
        </div>
      </div>

      {/* ------------------------------ الفاتورة ------------------------------ */}
      <div className="rst-cart">
        <div className="rst-cart-head">
          <div className="rst-cart-title">
            <span>🧾 الفاتورة ({formatQty(itemsCount)})</span>
            {cart.length > 0 && (
              <button type="button" className="rst-icon-btn danger" title="مسح الفاتورة" onClick={clearCart}>
                🗑 مسح
              </button>
            )}
          </div>

          {selectedCustomer ? (
            <div className="rst-info-card" style={{ cursor: 'default' }}>
              <span style={{ fontSize: 18 }}>👤</span>
              <div className="grow">
                <div className="line">
                  <strong>{selectedCustomer.name}</strong>
                  {selectedCustomer.phone ? ` — ${selectedCustomer.phone}` : ''}
                </div>
                <div className="pos-badges">
                  {selectedCustomer.balance !== 0 && (
                    <span className={`pos-badge ${selectedCustomer.balance > 0 ? 'due' : ''}`}>
                      {selectedCustomer.balance > 0 ? 'عليه' : 'له'} {currency(Math.abs(selectedCustomer.balance))}
                    </span>
                  )}
                  {loyaltyActive && <span className="pos-badge gold">⭐ {maxRedeemablePoints} نقطة</span>}
                  {selectedCustomer.linkedVendorId && maxVendorSettlement > 0 && (
                    <span className="pos-badge">🔁 مورد: {currency(selectedCustomer.linkedVendorBalance ?? 0)}</span>
                  )}
                </div>
              </div>
              <button type="button" className="rst-icon-btn" title="إزالة العميل" onClick={() => selectCustomer(null)}>
                ✕
              </button>
            </div>
          ) : (
            <div className="pos-customer-search">
              <input
                className="qcp-input"
                type="text"
                placeholder={`👤 ${t('pos.walkInCustomer')} — ابحث بالاسم أو الموبايل`}
                value={phoneSearch}
                onChange={(e) => setPhoneSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && phoneMatches.length >= 1) selectCustomer(phoneMatches[0].id)
                  if (e.key === 'Escape') setPhoneSearch('')
                }}
              />
              <button type="button" className="pos-tool-btn" style={{ padding: '6px 10px' }} onClick={() => setShowAddCustomer(true)}>
                ✚ عميل
              </button>
              {phoneMatches.length > 0 && (
                <div className="pos-dropdown">
                  {phoneMatches.map((c) => (
                    <button key={c.id} type="button" onClick={() => selectCustomer(c.id)}>
                      <strong>{c.name}</strong> — {c.phone || '—'}
                      {c.balance !== 0 && (
                        <span style={{ fontSize: 11, color: c.balance > 0 ? 'var(--qcp-critical)' : 'var(--qcp-success)', marginInlineStart: 6 }}>
                          ({c.balance > 0 ? 'عليه' : 'له'} {currency(Math.abs(c.balance))})
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ display: salesRepPosEnabled ? 'flex' : 'none', gap: 6, alignItems: 'center', marginTop: 6 }}>
            <select
              className="qcp-select"
              style={{ flex: 1, minWidth: 0 }}
              title="المحل اللي سوّقلك العميل (للعمولة)"
              value={salesRepId ?? ''}
              onChange={(e) => setSalesRepId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">🏪 المحل المسوّق — بدون</option>
              {salesReps.map((r) => (
                <option key={r.id} value={r.id}>
                  🏪 {r.name} ({r.commissionPercent}%)
                </option>
              ))}
            </select>
            <button
              type="button"
              className="pos-tool-btn"
              style={{ padding: '6px 10px' }}
              title="إضافة محل مسوّق جديد"
              onClick={() => {
                setShopError(null)
                setShowAddShop(true)
              }}
            >
              ✚ محل
            </button>
          </div>

          {delivery && (
            <div className="rst-info-card" onClick={() => setShowDelivery(true)} title="تعديل بيانات التوصيل">
              <span style={{ fontSize: 18 }}>🛵</span>
              <div className="grow">
                <div className="line">
                  <strong>ديلفري</strong>
                  {delivery.driverId ? ` — ${drivers.find((d) => d.id === delivery.driverId)?.name ?? ''}` : ' — الطيار لاحقًا'}
                </div>
                <div className="line" style={{ color: 'var(--qcp-ink-muted)', fontSize: 12 }}>
                  📍 {delivery.address || selectedCustomer?.address || 'من غير عنوان'}
                  {delivery.mark ? ` (${delivery.mark})` : ''}
                </div>
              </div>
              <button
                type="button"
                className="rst-icon-btn"
                title="إلغاء الديلفري (بيع عادي)"
                onClick={(e) => {
                  e.stopPropagation()
                  setDelivery(null)
                }}
              >
                ✕
              </button>
            </div>
          )}
        </div>

        <div className="rst-items">
          {cart.length === 0 && (
            <div className="rst-empty">
              <span className="big">🛒</span>
              {t('pos.emptyCart')}
              <div style={{ fontSize: 12, marginTop: 6 }}>امسح باركود أو دوس على أي صنف</div>
            </div>
          )}
          {cart.map((line) => (
            <div key={line.productId} className="rst-item">
              <div className="rst-item-row">
                <div className="rst-item-name">
                  {line.name}
                  {line.isTemp && (
                    <span className="rst-sent" style={{ color: 'var(--qcp-accent)' }}>
                      {t('posUi.tempItemBadge')}
                    </span>
                  )}
                  {line.isCommission ? (
                    <small>
                      💰 {line.serviceAmount ? `مبلغ العملية ${currency(line.serviceAmount)} — ` : ''}العمولة {currency(line.unitPrice)}
                    </small>
                  ) : canEditPrice ? (
                    <input
                      className="qcp-input pos-price-edit"
                      type="number"
                      title="سعر الوحدة"
                      value={line.unitPrice}
                      data-price-input={line.productId}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => {
                        // Enter بعد كتابة السعر: ارجع لخانة البحث عشان الصنف اللي بعده
                        if (blankLineMode && e.key === 'Enter') {
                          e.preventDefault()
                          searchRef.current?.focus()
                        }
                      }}
                      onChange={(e) => updateLinePrice(line.productId, Number(e.target.value))}
                    />
                  ) : (
                    <small>{currency(line.unitPrice)}</small>
                  )}
                </div>
                {line.isCommission ? (
                  <div className="rst-qty" />
                ) : (
                  <div className="rst-qty">
                    <button type="button" onClick={() => updateQty(line.productId, line.qty + 1)}>
                      +
                    </button>
                    <QtyInput
                      qty={line.qty}
                      lineId={line.productId}
                      onCommit={(v) => updateQty(line.productId, v)}
                      onEnterNext={
                        blankLineMode
                          ? () => document.querySelector<HTMLInputElement>(`[data-price-input="${line.productId}"]`)?.focus()
                          : undefined
                      }
                    />
                    <button type="button" onClick={() => updateQty(line.productId, line.qty - 1)}>
                      −
                    </button>
                  </div>
                )}
                <div className="rst-item-total" style={{ minWidth: 72, textAlign: 'end' }}>
                  {currency(line.qty * line.unitPrice - line.discount)}
                </div>
                {canDiscount && (
                  <button
                    type="button"
                    className="rst-icon-btn"
                    title="خصم على الصنف"
                    style={{ color: line.discount > 0 ? 'var(--qcp-critical)' : undefined }}
                    onClick={() => toggleLineDiscount(line.productId)}
                  >
                    🏷
                  </button>
                )}
                <button type="button" className="rst-icon-btn danger" title="حذف" onClick={() => removeLine(line.productId)}>
                  🗑
                </button>
              </div>
              {!line.isTemp && (outlet || posUiSettings?.multiWarehouseEnabled !== false) && warehouses.length > 1 && (
                <div className="rst-item-disc" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className="rst-disc-label">🏬 مخزن</span>
                  <select
                    className="qcp-select"
                    style={{ padding: '3px 6px', fontSize: 12 }}
                    value={line.warehouseId ?? warehouseId ?? ''}
                    onChange={(e) => setLineWarehouse(line.productId, Number(e.target.value))}
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({formatQty(lineStocks[line.productId]?.[w.id] ?? 0)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {line.discount > 0 && !discountOpen.has(line.productId) && (
                <div className="rst-disc-tag">
                  🏷 خصم -{currency(line.discount)}
                  {line.discountType === 'percent' ? ` (${line.discountValue}%)` : ''}
                </div>
              )}
              {canDiscount && discountOpen.has(line.productId) && (
                <div className="rst-item-disc">
                  <DiscountField
                    label="خصم الصنف"
                    autoFocus
                    base={line.qty * line.unitPrice}
                    maxPercent={maxDiscountPercent}
                    type={line.discountType ?? 'value'}
                    value={line.discountValue ? String(line.discountValue) : ''}
                    onChange={(type, v) => updateLineDiscount(line.productId, type, v)}
                  />
                </div>
              )}
              {!line.isTemp && products.find((p) => p.id === line.productId)?.serialTrackingEnabled && (
                <input
                  className="qcp-input rst-item-note"
                  placeholder={t('pos.serialNumberPlaceholder') ?? ''}
                  value={line.serialNumber ?? ''}
                  onChange={(e) => updateLineSerial(line.productId, e.target.value)}
                />
              )}
            </div>
          ))}
        </div>

        <div className="rst-totals">
          <div className="row">
            <span>{t('pos.subtotal')}</span>
            <span>{currency(subtotal)}</span>
          </div>
          {selectedShop && selectedShop.commissionPercent > 0 && (
            <div className="row" style={{ color: 'var(--qcp-ink-muted)', fontSize: 12.5 }}>
              <span>
                🏪 عمولة {selectedShop.name} ({selectedShop.commissionPercent}%)
              </span>
              <span>{currency((total * selectedShop.commissionPercent) / 100)}</span>
            </div>
          )}
          {canDiscount && (
          <div className="row disc-row">
            <span>خصم الفاتورة</span>
            <DiscountField
              base={subtotal}
              maxPercent={maxDiscountPercent}
              type={discountType}
              value={discountValue}
              onChange={(type, v) => {
                setDiscountType(type)
                setDiscountValue(v)
              }}
            />
          </div>
          )}
          {discountTotal > 0 && (
            <div className="row" style={{ color: 'var(--qcp-critical)' }}>
              <span>{t('pos.discount')}</span>
              <span>-{currency(discountTotal)}</span>
            </div>
          )}
          {taxSettings?.enabled && (
            <div className="row">
              <span>
                {taxSettings.taxName} ({taxSettings.rate}%)
              </span>
              <span>+{currency(taxTotal)}</span>
            </div>
          )}
          {delivery && (
            <div className="row">
              <span>🛵 رسوم التوصيل</span>
              <span>+{currency(deliveryFee)}</span>
            </div>
          )}
          {redeemDiscount > 0 && (
            <div className="row" style={{ color: 'var(--qcp-critical)' }}>
              <span>
                {t('pos.redeemedPointsDiscount')} ({redeemPointsUsed} ⭐)
              </span>
              <span>-{currency(redeemDiscount)}</span>
            </div>
          )}
          <div className="row grand">
            <span>{t('pos.total')}</span>
            <span>{currency(total)}</span>
          </div>
          {loyaltyActive && earnedPointsPreview > 0 && (
            <div className="row" style={{ fontSize: 12 }}>
              <span>{t('pos.earnedPointsPreview')}</span>
              <span>+{earnedPointsPreview} ⭐</span>
            </div>
          )}
        </div>

        <div className="rst-actions" style={{ gridTemplateColumns: '1fr' }}>
          {error && !showPayment && <div className="rst-error" style={{ margin: 0 }}>⚠️ {error}</div>}
          <button type="button" className="rst-big-btn pay pos-pay-btn" disabled={cart.length === 0 || checkingOut}
            onClick={() => {
              setUnpostedPay(false)
              openPayment()
            }}
          >
            <span>💳 دفع</span>
            <span>{currency(total)}</span>
            <kbd>Enter</kbd>
          </button>
          {holdEnabled && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="qcp-btn qcp-btn-secondary" style={{ flex: 1 }} disabled={!cart.length} onClick={holdCurrent}>
                {unpostedMode ? '💾 حفظ بدون ترحيل وطباعة' : '⏸ تعليق'}
              </button>
              <button
                type="button"
                className="qcp-btn qcp-btn-secondary"
                style={{ flex: 1 }}
                onClick={() => {
                  refreshHeld()
                  setShowHeld(true)
                }}
              >
                📋 {unpostedMode ? 'غير مرحّلة' : 'معلّقة'} ({heldList.length})
              </button>
            </div>
          )}
          {unpostedMode && finalizingHeldId != null && (
            <div style={{ fontSize: 12, color: 'var(--qcp-warning, #a8701e)', fontWeight: 700 }}>
              ✍️ فاتورة غير مرحّلة رقم {finalizingHeldId} مفتوحة — عدّل براحتك، وبعدها «حفظ بدون ترحيل» يحفظ التعديل أو «دفع» يرحّلها
            </div>
          )}
          {heldMessage && <div style={{ fontSize: 12, color: 'var(--qcp-ink-muted)' }}>{heldMessage}</div>}
        </div>
      </div>

      {showHeld && (
        <div className="qcp-modal-backdrop" onClick={() => setShowHeld(false)}>
          <div className="qcp-modal" style={{ width: 'min(640px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>📋 {unpostedMode ? 'فواتير غير مرحّلة (محفوظة بدون ترحيل)' : 'الفواتير المعلّقة'}</h3>
            {heldList.length > 0 && (
              <div style={{ position: 'relative', marginBottom: 10 }}>
                <span style={{ position: 'absolute', insetInlineStart: 10, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}>🔍</span>
                <input
                  className="qcp-input"
                  style={{ width: '100%', paddingInlineStart: 34 }}
                  autoFocus
                  placeholder="بحث باسم العميل أو رقم الفاتورة..."
                  value={heldSearch}
                  onChange={(e) => setHeldSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && filteredHeld.length === 1) void recallHeld(filteredHeld[0])
                  }}
                />
              </div>
            )}
            {bulkPostEnabled && filteredHeld.length > 0 && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={filteredHeld.length > 0 && filteredHeld.every((h) => heldSelected.has(h.id))}
                    onChange={(e) => setHeldSelected(e.target.checked ? new Set(filteredHeld.map((h) => h.id)) : new Set())}
                  />
                  تحديد الكل
                </label>
                <button
                  type="button"
                  className="qcp-btn qcp-btn-primary"
                  disabled={!heldSelected.size || bulkPosting}
                  onClick={() => void postSelectedHeld()}
                >
                  {bulkPosting ? '...جاري الترحيل' : `✓ ترحيل المحدد (${heldSelected.size})`}
                </button>
              </div>
            )}
            {heldList.length === 0 && <div className="rst-empty">{unpostedMode ? 'مفيش فواتير غير مرحّلة' : 'مفيش فواتير معلّقة'}</div>}
            {heldList.length > 0 && filteredHeld.length === 0 && <div className="rst-empty">مفيش نتائج للبحث</div>}
            <div style={{ display: 'grid', gap: 8, maxHeight: '60vh', overflow: 'auto' }}>
              {filteredHeld.map((h) => (
                <div key={h.id} className="qcp-card" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
                  {bulkPostEnabled && (
                    <input
                      type="checkbox"
                      checked={heldSelected.has(h.id)}
                      onChange={(e) =>
                        setHeldSelected((prev) => {
                          const n = new Set(prev)
                          if (e.target.checked) n.add(h.id)
                          else n.delete(h.id)
                          return n
                        })
                      }
                    />
                  )}
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700 }}>
                      #{h.id}
                      {h.customerName || h.customerLabel ? ` · ${h.customerName || h.customerLabel}` : ''} · {formatQty(h.itemsCount)} صنف · {currency(h.total)}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)' }}>
                      {h.createdAt}
                      {h.userName ? ` · ${h.userName}` : ''}
                      {h.customerName && h.customerLabel ? ` · ${h.customerLabel}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="qcp-btn qcp-btn-primary" onClick={() => recallHeld(h)}>
                      {unpostedMode ? '✓ حفظ نهائي' : 'استرجاع'}
                    </button>
                    {unpostedMode && (
                      <button type="button" className="qcp-btn qcp-btn-secondary" title="فتح الفاتورة للتعديل" onClick={() => recallHeld(h, true)}>
                        ✏️ فتح
                      </button>
                    )}
                    <button type="button" className="qcp-btn qcp-btn-secondary" title="طباعة" onClick={() => window.api.held.print(h.id, false)}>
                      🖨
                    </button>
                    <button type="button" className="qcp-btn qcp-btn-secondary" title="معاينة" onClick={() => window.api.held.print(h.id, true)}>
                      👁
                    </button>
                    <button type="button" className="qcp-btn qcp-btn-secondary" title="مسح" onClick={() => deleteHeld(h)}>
                      🗑
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <button type="button" className="qcp-btn qcp-btn-secondary" style={{ width: '100%', marginTop: 12 }} onClick={() => setShowHeld(false)}>
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* ------------------------------ إضافة محل مسوّق ------------------------------ */}
      {showAddShop && (
        <div className="qcp-modal-backdrop" onClick={() => setShowAddShop(false)}>
          <div className="qcp-modal" style={{ width: 'min(400px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>🏪 محل مسوّق جديد</h3>
            <div className="qcp-field">
              <label>اسم المحل</label>
              <input
                className="qcp-input"
                autoFocus
                value={newShopName}
                onChange={(e) => setNewShopName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void saveNewShop()
                }}
              />
            </div>
            <div className="qcp-field" style={{ marginTop: 8 }}>
              <label>نسبة العمولة % من الفاتورة</label>
              <input className="qcp-input" type="number" min={0} value={newShopPercent} onChange={(e) => setNewShopPercent(e.target.value)} />
            </div>
            {shopError && <div className="rst-error" style={{ marginTop: 8 }}>⚠️ {shopError}</div>}
            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button type="button" className="rst-big-btn pay" style={{ flex: 2 }} onClick={() => void saveNewShop()}>
                حفظ واختيار المحل
              </button>
              <button type="button" className="qcp-btn qcp-btn-secondary" style={{ flex: 1 }} onClick={() => setShowAddShop(false)}>
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------ مبلغ الخدمة اللي ليها عمولة ------------------------------ */}
      {servicePrompt && (
        <div className="qcp-modal-backdrop" onClick={() => setServicePrompt(null)}>
          <div className="qcp-modal" style={{ width: 'min(420px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>🛠 {servicePrompt.name}</h3>
            <div className="qcp-field">
              <label>المبلغ (اللي العميل بيسحبه أو بيحوّله) — اختياري</label>
              <input
                className="qcp-input"
                type="number"
                min={0}
                autoFocus={servicePrompt.commissionPercent > 0}
                style={{ fontSize: 20, fontWeight: 800 }}
                value={serviceAmountStr}
                onChange={(e) => {
                  const v = e.target.value
                  setServiceAmountStr(v)
                  // العمولة بتتقترح من النسبة (لو متحدّدة) طول ما الكاشير ما كتبهاش بإيده
                  if (!commissionTouched && servicePrompt.commissionPercent > 0) {
                    setServiceCommissionStr(Number(v) > 0 ? String(calcCommission(Number(v), servicePrompt.commissionPercent, servicePrompt.commissionMin)) : '')
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') confirmServicePrompt()
                  if (e.key === 'Escape') setServicePrompt(null)
                }}
              />
            </div>
            <div className="qcp-field" style={{ marginTop: 8 }}>
              <label>
                💰 العمولة — اكتبها
                {servicePrompt.commissionPercent > 0 && (
                  <span style={{ color: 'var(--qcp-ink-faint)', fontWeight: 400 }}>
                    {' '}
                    (مقترحة {servicePrompt.commissionPercent}%{servicePrompt.commissionMin > 0 ? `، حد أدنى ${currency(servicePrompt.commissionMin)}` : ''} — تقدر تغيّرها)
                  </span>
                )}
              </label>
              <input
                className="qcp-input"
                type="number"
                min={0}
                autoFocus={!(servicePrompt.commissionPercent > 0)}
                style={{ fontSize: 22, fontWeight: 800 }}
                value={serviceCommissionStr}
                onChange={(e) => {
                  setCommissionTouched(true)
                  setServiceCommissionStr(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') confirmServicePrompt()
                  if (e.key === 'Escape') setServicePrompt(null)
                }}
              />
            </div>
            <div className="rst-change" style={{ marginTop: 8 }}>
              <span>اللي هيتضاف على الفاتورة</span>
              <span>{Number(serviceCommissionStr) > 0 ? currency(Number(serviceCommissionStr)) : '—'}</span>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button type="button" className="rst-big-btn pay" style={{ flex: 2 }} disabled={!(Number(serviceCommissionStr) > 0)} onClick={confirmServicePrompt}>
                إضافة للفاتورة
              </button>
              <button type="button" className="qcp-btn qcp-btn-secondary" style={{ flex: 1 }} onClick={() => setServicePrompt(null)}>
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------ نافذة الدفع ------------------------------ */}
      {showPayment && (
        <div className="qcp-modal-backdrop" onClick={() => !checkingOut && setShowPayment(false)}>
          <div
            className="qcp-modal"
            style={{ width: 'min(600px, 94vw)' }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setShowPayment(false)
            }}
          >
            <h3 style={{ marginTop: 0 }}>{unpostedPay ? '💾 الدفع — حفظ بدون ترحيل' : '💳 الدفع'}</h3>
            {unpostedPay && (
              <div style={{ fontSize: 12.5, color: 'var(--qcp-warning, #a8701e)', fontWeight: 700, marginBottom: 8 }}>
                الفاتورة هتتحفظ وتتطبع من غير ترحيل (المخزون والرصيد مش هيتأثروا) — الترحيل من «غير مرحّلة» ← حفظ نهائي
              </div>
            )}

            <div className="rst-pay-total">
              <div className="label">المطلوب</div>
              <div className="value">{currency(total)}</div>
              <div style={{ fontSize: 12, color: 'var(--qcp-ink-muted)' }}>
                {formatQty(itemsCount)} صنف · المجموع {currency(subtotal)}
                {discountTotal > 0 && ` − خصم ${currency(discountTotal)}`}
                {taxTotal > 0 && ` + ${taxSettings?.taxName ?? 'ضريبة'} ${currency(taxTotal)}`}
                {deliveryFee > 0 && ` + توصيل ${currency(deliveryFee)}`}
                {redeemDiscount > 0 && ` − نقاط ${currency(redeemDiscount)}`}
              </div>
            </div>

            <div className="rst-methods" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, paymentMethods.length))}, 1fr)` }}>
              {paymentMethods.map((m) => (
                <button key={m.value} type="button" className={paymentMethod === m.value ? 'active' : ''} onClick={() => selectPaymentMethod(m.value)}>
                  {PAYMENT_ICONS[m.value]} {m.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
              <div className="qcp-field">
                <label>{t('pos.customer')}</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    className="qcp-select"
                    style={{ flex: 1, minWidth: 0 }}
                    value={customerId ?? ''}
                    autoFocus={creditOnlyPay && customerId === null}
                    onChange={(e) => selectCustomer(e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">{t('pos.walkInCustomer')}</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.phone ? ` — ${c.phone}` : ''}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="pos-tool-btn" style={{ padding: '6px 10px' }} onClick={() => setShowAddCustomer(true)}>
                    ✚
                  </button>
                </div>
                {customerId === null && (
                  <input
                    className="qcp-input"
                    style={{ marginTop: 6 }}
                    maxLength={80}
                    placeholder="اكتب اسم العميل (اختياري)"
                    value={customerLabel}
                    onChange={(e) => setCustomerLabel(e.target.value)}
                  />
                )}
              </div>
            </div>

            {salesRepPosEnabled && selectedShop && (
              <div style={{ fontSize: 12.5, color: 'var(--qcp-ink-muted)', margin: '4px 0' }}>
                🏪 المحل المسوّق: <strong>{selectedShop.name}</strong>
              </div>
            )}
            {(loyaltyActive || maxVendorSettlement > 0) && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                {loyaltyActive && (
                  <div className="qcp-field">
                    <label>
                      ⭐ {t('pos.loyaltyPointsAvailable')}: {maxRedeemablePoints}
                    </label>
                    <input
                      className="qcp-input"
                      type="number"
                      min={0}
                      max={maxRedeemablePoints}
                      value={redeemPoints}
                      onChange={(e) => setRedeemPoints(e.target.value)}
                      placeholder={t('pos.redeemPointsPlaceholder') ?? ''}
                    />
                  </div>
                )}
                {maxVendorSettlement > 0 && (
                  <div className="qcp-field">
                    <label>
                      {t('parties.settleFromVendorLabel')} ({currency(maxVendorSettlement)})
                    </label>
                    <input
                      className="qcp-input"
                      type="number"
                      min={0}
                      max={maxVendorSettlement}
                      value={vendorSettlement}
                      onChange={(e) => setVendorSettlement(e.target.value)}
                    />
                  </div>
                )}
              </div>
            )}

            {paymentMethod === 'cash' && (
              <div className="qcp-field">
                <label>المبلغ المستلم من العميل</label>
                <input
                  className="qcp-input"
                  type="number"
                  min={0}
                  autoFocus
                  value={paid}
                  placeholder={String(Math.round(total * 100) / 100)}
                  onChange={(e) => setPaid(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') confirmPayment()
                  }}
                  style={{ fontSize: 20, fontWeight: 800 }}
                />
                <div className="rst-quick-cash">
                  {quickCash.map((v) => (
                    <button key={v} type="button" onClick={() => setPaid(String(v))}>
                      {currency(v)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {tipsAllowed && paymentMethod !== 'cash' && paymentMethod !== 'credit' && (
              <div className="qcp-field" style={{ marginTop: 8 }}>
                <label>🎁 إكرامية (تيبس) — اختياري</label>
                <input className="qcp-input" type="number" min={0} value={tipStr} onChange={(e) => setTipStr(e.target.value)} />
              </div>
            )}
            {paymentMethod === 'cash' && change > 0.001 && (
              <>
                <div className="rst-change">
                  <span>{t('pos.change')}</span>
                  <span>{currency(change)}</span>
                </div>
                {tipsAllowed && (
                  <div className="rst-methods" style={{ marginTop: 8 }}>
                    <button type="button" className={tipMode === 'return' ? 'active' : ''} onClick={() => setTipMode('return')}>
                      ↩️ رد الباقي للعميل
                    </button>
                    <button type="button" className={tipMode === 'tip' ? 'active' : ''} onClick={() => setTipMode('tip')}>
                      🎁 إكرامية (تيبس)
                    </button>
                  </div>
                )}
                {tipsAllowed && tipMode === 'tip' && (
                  <div className="qcp-field" style={{ marginTop: 8 }}>
                    <label>قيمة الإكرامية (الباقي يتردّ للعميل: {currency(changeToReturn)})</label>
                    <input
                      className="qcp-input"
                      type="number"
                      min={0}
                      max={change}
                      value={tipStr}
                      placeholder={String(Math.round(change * 100) / 100)}
                      onChange={(e) => setTipStr(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}
            {paymentMethod === 'cash' && paidNum < total - 0.001 && (
              <div className="rst-change due">
                <span>ناقص</span>
                <span>{currency(total - paidNum)}</span>
              </div>
            )}
            {paymentMethod === 'credit' && (
              <div className="rst-change due">
                <span>هيتسجل على حساب {selectedCustomer?.name ?? 'العميل'}</span>
                <span>{currency(total - vendorSettlementUsed)}</span>
              </div>
            )}

            {paymentMethod === 'mixed' && (
              <div className="qcp-field" style={{ marginTop: 8 }}>
                <label>تقسيم الدفع على أكتر من وسيلة</label>
                {splitRows.map((row, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <select
                      className="qcp-select"
                      style={{ flex: 1, minWidth: 0 }}
                      value={row.method}
                      onChange={(e) => updateSplitRow(idx, { method: e.target.value as SplitPaymentInput['method'] })}
                    >
                      {SPLIT_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    <input
                      className="qcp-input"
                      type="number"
                      min={0}
                      style={{ width: 130, fontWeight: 800 }}
                      value={row.amount}
                      placeholder="المبلغ"
                      onChange={(e) => updateSplitRow(idx, { amount: e.target.value })}
                    />
                    {splitRows.length > 1 && (
                      <button type="button" className="rst-icon-btn danger" title="حذف" onClick={() => setSplitRows((prev) => prev.filter((_, i) => i !== idx))}>
                        🗑
                      </button>
                    )}
                  </div>
                ))}
                <button type="button" className="qcp-btn qcp-btn-secondary" onClick={addSplitRow}>
                  ＋ وسيلة دفع تانية
                </button>
                <div className={`rst-change ${splitRemaining > 0.01 || splitRemaining < -0.01 ? 'due' : ''}`} style={{ marginTop: 8 }}>
                  <span>المدفوع {currency(splitPaid)}</span>
                  <span>
                    {splitRemaining > 0.01
                      ? `الباقي آجل على ${selectedCustomer?.name ?? 'العميل (اختار عميل)'}: ${currency(splitRemaining)}`
                      : splitRemaining < -0.01
                        ? `زيادة عن المطلوب: ${currency(-splitRemaining)}`
                        : '✓ مكتمل'}
                  </span>
                </div>
              </div>
            )}
            {needsDueDate && (
              <div className="qcp-field" style={{ marginTop: 8 }}>
                <label>📅 تاريخ الاستحقاق (الجزء الآجل)</label>
                <input className="qcp-input" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </div>
            )}

            {error && <div className="rst-error" style={{ marginTop: 8 }}>⚠️ {error}</div>}

            {!unpostedPay && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, cursor: 'pointer', fontWeight: 600 }}>
                <input type="checkbox" checked={printAfterPost} onChange={(e) => setPrintAfterPost(e.target.checked)} />
                🖨️ اطبع الفاتورة بعد الحفظ
              </label>
            )}

            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button
                type="button"
                className="rst-big-btn pay"
                style={{ flex: 2 }}
                autoFocus={paymentMethod !== 'cash' && !(creditOnlyPay && customerId === null)}
                disabled={checkingOut}
                onClick={confirmPayment}
              >
                {checkingOut ? '...جاري التسجيل' : unpostedPay ? `💾 حفظ بدون ترحيل وطباعة ${currency(total)}` : `✓ ${t('pos.checkout')} ${currency(total)}`}
              </button>
              <button type="button" className="qcp-btn qcp-btn-secondary" style={{ flex: 1 }} disabled={checkingOut} onClick={() => setShowPayment(false)}>
                رجوع
              </button>
            </div>
          </div>
        </div>
      )}

      {receipt && (
        <ReceiptModal
          invoice={receipt}
          change={lastChange}
          tip={lastTip}
          qrEnabled={!!taxSettings?.qrEnabled}
          onClose={() => {
            setReceipt(null)
            setTimeout(() => searchRef.current?.focus(), 0)
          }}
        />
      )}

      {showAddCustomer && (
        <QuickAddCustomerModal
          onClose={() => setShowAddCustomer(false)}
          onCreated={(customer) => {
            setCustomers((prev) => [...prev, customer].sort((a, b) => a.name.localeCompare(b.name)))
            setCustomerId(customer.id)
            setShowAddCustomer(false)
          }}
        />
      )}

      {showDelivery && (
        <DeliveryInfoModal
          customers={customers}
          drivers={drivers}
          zones={zones}
          initial={{
            customerId,
            address: delivery?.address ?? '',
            mark: delivery?.mark ?? '',
            fee: delivery?.fee ?? '0',
            driverId: delivery?.driverId ?? null
          }}
          onCustomerCreated={(c) => setCustomers((prev) => [...prev, c].sort((a, b) => a.name.localeCompare(b.name)))}
          onCancel={() => setShowDelivery(false)}
          onSave={(info) => {
            if (info.customerId !== customerId) selectCustomer(info.customerId)
            setDelivery({ address: info.address.trim(), mark: info.mark.trim(), fee: info.fee, driverId: info.driverId })
            setTableId(null)
            setShowDelivery(false)
            setTimeout(() => searchRef.current?.focus(), 0)
          }}
        />
      )}

      {showReturn && (
        <SalesReturnFlow
          allowEdit={hasPermission(user, 'invoices.manage')}
          onClose={() => {
            setShowReturn(false)
            setTimeout(() => searchRef.current?.focus(), 0)
          }}
          onReturned={() => {
            // المخزون ورصيد العميل اتغيروا
            if (warehouseId) window.api.catalog.listProducts(search, warehouseId).then((l) => applyProducts(search, l))
            window.api.customers.list('').then(setCustomers)
          }}
        />
      )}

      {showTempItem && <TempItemModal onClose={() => setShowTempItem(false)} onAdd={addTempItem} />}
    </div>
  )
}

/**
 * خانة الكمية: الرقم بيتسجل لما تدوس Enter أو تسيب الخانة — مش مع كل حرف. كده تعديل 5 لـ 12 مش بيعدّي
 * على "1" (تقليل = يطلب موافقة الأدمن)، ومسح الرقم أثناء الكتابة مش بيحذف الصنف.
 */
function QtyInput({
  qty,
  lineId,
  onCommit,
  onEnterNext
}: {
  qty: number
  lineId: number
  onCommit: (qty: number) => Promise<void>
  /** بعد Enter: ينقل المؤشر لخانة تانية (السعر) — بيتبعت بس في وضع الكتابة اليدوية */
  onEnterNext?: () => void
}): JSX.Element {
  const [text, setText] = useState(String(qty))
  const skipCommit = useRef(false)
  // أحدث كمية فعلية — بعد الحفظ أو الرفض الخانة بترجع تعرضها (مش القيمة القديمة وقت الدوسة)
  const qtyRef = useRef(qty)
  qtyRef.current = qty
  useEffect(() => setText(String(qty)), [qty])

  function commit(): void {
    if (skipCommit.current) {
      skipCommit.current = false
      setText(String(qty))
      return
    }
    const v = Number(text.replace(/[٫,]/g, '.'))
    if (text.trim() === '' || !Number.isFinite(v) || v <= 0 || v === qty) {
      setText(String(qty))
      return
    }
    // لو التقليل اترفض الكمية بترجع زي ما كانت
    void onCommit(v).finally(() => setText(String(qtyRef.current)))
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      data-qty-input={lineId}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          ;(e.target as HTMLInputElement).blur()
          onEnterNext?.()
        }
        if (e.key === 'Escape') {
          skipCommit.current = true
          ;(e.target as HTMLInputElement).blur()
        }
      }}
      style={{
        width: 42,
        border: 'none',
        textAlign: 'center',
        fontWeight: 800,
        fontSize: 13,
        background: 'transparent',
        color: 'var(--qcp-ink)'
      }}
    />
  )
}

function TempItemModal({
  onClose,
  onAdd
}: {
  onClose: () => void
  onAdd: (name: string, price: number, qty: number) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [price, setPrice] = useState('0')
  const [qty, setQty] = useState('1')

  function handleSubmit(e: FormEvent): void {
    e.preventDefault()
    if (!name.trim()) return
    onAdd(name.trim(), Number(price) || 0, Number(qty) || 1)
  }

  return (
    <div className="qcp-modal-backdrop" onClick={onClose}>
      <form
        className="qcp-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
        }}
      >
        <h2 style={{ marginTop: 0 }}>{t('posUi.tempItemButton')}</h2>
        <div className="qcp-field">
          <label>{t('posUi.tempItemName')}</label>
          <input className="qcp-input" required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="qcp-field">
          <label>{t('posUi.tempItemPrice')}</label>
          <input className="qcp-input" type="number" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div className="qcp-field">
          <label>{t('posUi.tempItemQty')}</label>
          <input className="qcp-input" type="number" value={qty} onChange={(e) => setQty(e.target.value)} />
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="qcp-btn qcp-btn-primary" type="submit">
            {t('posUi.tempItemAdd')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" type="button" onClick={onClose}>
            {t('parties.cancel')}
          </button>
        </div>
      </form>
    </div>
  )
}

function QuickAddCustomerModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (customer: CustomerView) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!name.trim()) {
      setError(t('parties.name') ?? '')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const customer = await window.api.customers.create({
        name: name.trim(),
        phone: phone.trim(),
        notes: '',
        openingBalance: 0
      })
      onCreated(customer)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="qcp-modal-backdrop" onClick={onClose}>
      <form
        className="qcp-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
        }}
      >
        <h2 style={{ marginTop: 0 }}>{t('pos.addCustomer')}</h2>
        <div className="qcp-field">
          <label>{t('parties.name')}</label>
          <input className="qcp-input" required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="qcp-field">
          <label>{t('parties.phone')}</label>
          <input className="qcp-input" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        {error && (
          <div className="qcp-pill critical" style={{ marginBottom: 10 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="qcp-btn qcp-btn-primary" type="submit" disabled={saving}>
            {t('parties.save')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" type="button" onClick={onClose}>
            {t('parties.cancel')}
          </button>
        </div>
      </form>
    </div>
  )
}

function ReceiptModal({
  invoice,
  change,
  tip,
  qrEnabled,
  onClose
}: {
  invoice: InvoiceView
  change: number
  tip: number
  qrEnabled: boolean
  onClose: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const [qr, setQr] = useState<string | null>(null)

  useEffect(() => {
    if (qrEnabled) window.api.invoices.getReceiptQr(invoice.id).then(setQr)
  }, [invoice.id, qrEnabled])

  return (
    <div className="qcp-modal-backdrop" onClick={onClose}>
      <div
        className="qcp-modal"
        style={{ width: 'min(430px, 94vw)' }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
        }}
      >
        <div className="pos-success-head">
          <div className="ok">✓</div>
          <h2 style={{ margin: '0 0 2px' }}>{t('pos.checkoutSuccess')} {invoice.number}</h2>
          <div style={{ color: 'var(--qcp-ink-faint)', fontSize: 12 }}>{invoice.createdAt}</div>
        </div>

        {change > 0.001 && (
          <div className="rst-change" style={{ fontSize: 20, margin: '0 0 12px' }}>
            <span>{t('pos.change')}</span>
            <span>{currency(change)}</span>
          </div>
        )}

        {tip > 0.001 && (
          <div className="rst-change" style={{ fontSize: 16, margin: '0 0 12px' }}>
            <span>🎁 إكرامية</span>
            <span>{currency(tip)}</span>
          </div>
        )}

        <div className="pos-paper">
          {invoice.lines.map((l, idx) => (
            <div key={idx} className="row">
              <span>
                {l.productName} × {l.qty}
              </span>
              <span>{currency(l.total)}</span>
            </div>
          ))}
          <hr />
          {invoice.taxTotal > 0 && (
            <div className="row">
              <span>الضريبة</span>
              <span>{currency(invoice.taxTotal)}</span>
            </div>
          )}
          <div className="row" style={{ fontWeight: 800, fontSize: 14 }}>
            <span>{t('pos.total')}</span>
            <span>{currency(invoice.total)}</span>
          </div>
          {invoice.customerLoyaltyBalance !== null &&
            (invoice.loyaltyPointsEarned > 0 || invoice.loyaltyPointsRedeemed > 0) && (
              <>
                {invoice.loyaltyPointsRedeemed > 0 && (
                  <div className="row">
                    <span>{t('pos.redeemedPoints')}</span>
                    <span>-{invoice.loyaltyPointsRedeemed} ⭐</span>
                  </div>
                )}
                {invoice.loyaltyPointsEarned > 0 && (
                  <div className="row">
                    <span>{t('pos.earnedPoints')}</span>
                    <span>+{invoice.loyaltyPointsEarned} ⭐</span>
                  </div>
                )}
                <div className="row" style={{ fontWeight: 700 }}>
                  <span>{t('pos.currentPointsBalance')}</span>
                  <span>{invoice.customerLoyaltyBalance} ⭐</span>
                </div>
              </>
            )}
          {qr && (
            <div style={{ textAlign: 'center', marginTop: 10 }}>
              <img src={qr} alt="QR" width={110} height={110} />
            </div>
          )}
        </div>

        <div style={{ marginTop: 10 }}>
          <InvoicePaymentSummary invoice={invoice} />
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
          <button className="qcp-btn qcp-btn-primary" style={{ flex: 1 }} onClick={() => window.api.print.receipt(invoice.id)}>
            🖨️ {t('common.print')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" style={{ flex: 1 }} onClick={() => window.api.print.previewReceipt(invoice.id)}>
            👁️ {t('common.preview')}
          </button>
        </div>
        <button className="rst-big-btn pay" style={{ width: '100%', marginTop: 10 }} autoFocus onClick={onClose}>
          ✚ فاتورة جديدة
        </button>
      </div>
    </div>
  )
}
