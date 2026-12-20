import { brandName } from './brand'
import { getDb } from '../db'
import { branchesEnabled } from './branchScope'
import { getInvoiceView, getReceiptQr } from './invoices'
import { getQuotationView } from './quotations'
import { getShiftSummaryReport } from './cashSession'
import { getStockPermitView } from './stockPermits'
import {
  getBarcodeLabelSettings,
  getDeviceSettings,
  getPosUiSettings,
  getPrintSettings,
  getRestaurantSettings,
  getStoreSettings,
  getTaxSettings
} from './settings'
import { getHeldInvoice } from './heldInvoices'
import { getDirectReturn } from './directReturns'
import { getCustomerLedger } from './customers'
import { hasCreditPart } from './salePayments'
import { getVoucher } from './treasuries'
import { getBooking } from './events'
import { generateBarcodeDataUrl } from './barcode'
import { printCapture } from './printContext'
import { utcToLocal } from './timezone'
import type {
  BarcodeLabelSettings,
  InvoiceView,
  KitchenTicketMeta,
  PrintResult,
  PrintSettings,
  QuotationView,
  ShiftSummaryReport,
  StockPermitView,
  StoreSettings,
  HeldPaymentInfo,
  TaxSettings
} from '../../shared/types'

/**
 * نسخة الويب: السيرفر ما بيطبعش ولا بيفتح نوافذ — كل طلب طباعة/معاينة بيتسجّل كـ job داخل printCapture
 * (نفس آلية الجهاز الفرعي في الأوفلاين)، وبيرجع للمتصفح في الرد ينفّذه على طابعات الجهاز نفسه عبر QZ Tray.
 */
async function openPreviewWindow(kind: string, title: string, html: string): Promise<void> {
  printCapture.getStore()?.jobs.push({ kind: 'preview', previewKind: kind, title, html })
}

const numberFormat = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 })
// بيتحدّث لكل استدعاء طباعة قبل بناء الـHTML — Node عملية واحدة متزامنة فبيتقرا بأمان جوه نفس الاستدعاء
let currentCurrencySymbol = 'ج.م'
const currency = { format: (value: number): string => `${numberFormat.format(value)} ${currentCurrencySymbol}` }
const escapeHtml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدًا',
  credit: 'آجل',
  card: 'بنكي',
  wallet: 'محفظة',
  mixed: 'مختلط',
  vodafone_cash: 'فودافون كاش',
  instapay: 'InstaPay'
}

const EXPENSE_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدًا',
  card: 'بنكي',
  wallet: 'محفظة',
  transfer: 'تحويل'
}

/** لو ميزة الفروع مفعّلة: اسم الفرع بيتضاف لاسم المتجر في رأس المستند (من جدول الفروع بالـsql المعطى) */
async function withBranchName<T extends { name: string }>(store: T, sql: string, id: number): Promise<T> {
  if (!branchesEnabled()) return store
  const rs = await getDb().execute({ sql, args: [id] })
  const branch = (rs.rows[0] as any)?.name
  return branch ? { ...store, name: `${store.name} — ${branch}` } : store
}

export async function buildInvoiceHtml(
  invoiceId: number
): Promise<{ html: string; printSettings: PrintSettings } | null> {
  const invoice = await getInvoiceView(invoiceId)
  if (!invoice) return null

  const [printSettings, globalTaxSettings, rawStoreSettings, posUiSettings, restaurantSettings] = await Promise.all([
    getPrintSettings(),
    getTaxSettings(),
    getStoreSettings(),
    getPosUiSettings(),
    getRestaurantSettings()
  ])
  const storeSettings = await withBranchName(
    rawStoreSettings,
    'SELECT b.name FROM sales_invoices i JOIN branches b ON b.id = i.branch_id WHERE i.id = ?',
    invoiceId
  )
  currentCurrencySymbol = posUiSettings.currencySymbol
  // فواتير المطعم مع ضريبة المطعم المفعّلة: اسم/نسبة الضريبة في الفاتورة من إعدادات المطعم مش من الضريبة العامة
  // (rate = 0 معناها قيمة ثابتة → بيظهر الاسم بس من غير %)
  const taxSettings =
    invoice.orderType !== 'retail' && restaurantSettings.taxEnabled
      ? {
          ...globalTaxSettings,
          taxName: restaurantSettings.taxName,
          rate: restaurantSettings.taxType === 'percent' ? restaurantSettings.taxValue : 0
        }
      : globalTaxSettings
  const qr = taxSettings.qrEnabled ? await getReceiptQr(invoiceId) : null
  const invoiceBarcode = await generateBarcodeDataUrl(invoice.number, 'CODE128')
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'

  const html = isThermal
    ? posUiSettings.receiptStyle === 'document'
      ? buildDocumentReceiptHtml(invoiceToDocReceipt(invoice, taxSettings, qr), printSettings, storeSettings, posUiSettings.receiptInk)
      : buildThermalReceiptHtml(invoice, printSettings, storeSettings, taxSettings, qr, invoiceBarcode, posUiSettings.receiptInk)
    : buildFormalInvoiceHtml(invoice, printSettings, storeSettings, taxSettings, qr, invoiceBarcode)

  return { html, printSettings }
}

function taxLabel(tax: { taxName: string; rate: number }): string {
  return tax.rate > 0 ? `${escapeHtml(tax.taxName)} (${tax.rate}%)` : escapeHtml(tax.taxName)
}

function thermalWidthMm(paperSize: PrintSettings['paperSize']): number | undefined {
  if (paperSize === '80mm') return 80
  if (paperSize === '58mm') return 58
  return undefined
}

/** يجمّع أبعاد الورق الحراري ومعايرة المستخدم (عرض المحتوى + الإزاحة الأفقية) في مكان واحد بدل تكرارها في كل قالب. */
function thermalCalibration(printSettings: PrintSettings): { widthMm: number; contentWidthMm: number; offsetMm: number } {
  if (printSettings.paperSize === '80mm') {
    return { widthMm: 80, contentWidthMm: printSettings.thermalContentWidth80mm, offsetMm: printSettings.thermalOffset80mm }
  }
  return { widthMm: 58, contentWidthMm: printSettings.thermalContentWidth58mm, offsetMm: printSettings.thermalOffset58mm }
}

export async function printReceipt(invoiceId: number): Promise<PrintResult> {
  logPrintDebug(`printReceipt called invoiceId=${invoiceId}`)
  const built = await buildInvoiceHtml(invoiceId)
  if (!built) return { ok: false, error: 'الفاتورة غير موجودة' }
  return printHtml(built.html, built.printSettings, thermalWidthMm(built.printSettings.paperSize))
}

const ORDER_TYPE_LABELS: Record<string, string> = {
  retail: 'بيع عادي',
  dine_in: 'صالة',
  takeaway: 'تيك أواي',
  delivery: 'ديلفري'
}

/** أسطر بيانات نوع الطلب (تيك أواي/ديلفري/صالة) اللي بتتضاف لفاتورة العميل الحرارية — مش موجودة على الفاتورة الرسمية العادية. */
function orderTypeInfoLinesHtml(invoice: InvoiceView): string {
  if (invoice.orderType === 'retail') return ''
  const rows: string[] = [
    `<div class="info-line"><span>نوع الطلب</span><span>${ORDER_TYPE_LABELS[invoice.orderType] ?? invoice.orderType}</span></div>`
  ]
  if (invoice.orderType === 'dine_in') {
    if (invoice.tableName) {
      rows.push(`<div class="info-line"><span>الترابيزة</span><span>${escapeHtml(invoice.tableName)}</span></div>`)
    }
    if (invoice.captainName) {
      rows.push(`<div class="info-line"><span>الكابتن</span><span>${escapeHtml(invoice.captainName)}</span></div>`)
    }
  }
  if (invoice.orderType === 'delivery') {
    if (invoice.deliveryDriverName) {
      rows.push(`<div class="info-line"><span>السائق</span><span>${escapeHtml(invoice.deliveryDriverName)}</span></div>`)
    }
    if (invoice.customerPhone) {
      rows.push(`<div class="info-line"><span>هاتف العميل</span><span>${escapeHtml(invoice.customerPhone)}</span></div>`)
    }
    if (invoice.deliveryAddress) {
      rows.push(`<div class="info-line"><span>العنوان</span><span>${escapeHtml(invoice.deliveryAddress)}</span></div>`)
    }
    if (invoice.deliveryMark) {
      rows.push(`<div class="info-line"><span>علامة مميزة</span><span>${escapeHtml(invoice.deliveryMark)}</span></div>`)
    }
  }
  return rows.join('')
}

/**
 * بون تجهيز مطبخ: الصنف والملاحظة والكمية بس، من غير أسعار — مش فاتورة عميل. تفاصيل نوع الطلب بتتغيّر
 * حسب النوع: الصالة بتوضّح رقم الترابيزة، والديلفري بيوضّح اسم السائق وبيانات تواصل العميل.
 */
function buildKitchenTicketHtml(
  meta: KitchenTicketMeta,
  items: { name: string; qty: number; note: string | null }[],
  printSettings: PrintSettings
): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)
  const itemsHtml = items
    .map(
      (i) => `
      <div class="k-item">
        <div class="k-item-row"><span class="k-item-name">${escapeHtml(i.name)}</span><span class="k-qty">×${i.qty}</span></div>
        ${i.note ? `<div class="k-note">${escapeHtml(i.note)}</div>` : ''}
      </div>`
    )
    .join('')

  const metaLines: string[] = [`<div class="k-type">${ORDER_TYPE_LABELS[meta.orderType] ?? meta.orderType}</div>`]
  if (meta.reprint) metaLines.push('<div style="font-weight:800;border:1px dashed #000;margin:2px 0">★ إعادة طباعة ★</div>')
  if (meta.orderType === 'dine_in') {
    if (meta.tableLabel) metaLines.push(`<div>ترابيزة: ${escapeHtml(meta.tableLabel)}</div>`)
    if (meta.captainName) metaLines.push(`<div>الكابتن: ${escapeHtml(meta.captainName)}</div>`)
  }
  if (meta.orderType === 'delivery') {
    if (meta.driverName) metaLines.push(`<div>السائق: ${escapeHtml(meta.driverName)}</div>`)
    if (meta.customerName) metaLines.push(`<div>العميل: ${escapeHtml(meta.customerName)}</div>`)
    if (meta.customerPhone) metaLines.push(`<div>هاتف: ${escapeHtml(meta.customerPhone)}</div>`)
    if (meta.deliveryAddress) metaLines.push(`<div>العنوان: ${escapeHtml(meta.deliveryAddress)}</div>`)
  }

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  @page { size: ${widthMm}mm auto; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; }
  .ticket { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; }
  h1 { font-size: 16px; margin: 0 0 4px; text-align: center; }
  .k-meta { font-size: 12px; text-align: center; margin-bottom: 6px; }
  .k-type { font-size: 17px; font-weight: 800; margin-bottom: 2px; }
  hr { border: none; border-top: 2px dashed #000; margin: 6px 0; }
  .k-item { margin-bottom: 8px; }
  .k-item-row { display: flex; justify-content: space-between; font-size: 15px; font-weight: 800; }
  .k-note { font-size: 13px; color: #000; margin-top: 2px; padding-inline-start: 6px; }
  .k-qty { font-weight: 800; }
</style>
</head>
<body>
  <div class="ticket">
    <h1>بون تجهيز</h1>
    <div class="k-meta">
      <div>${escapeHtml(meta.orderNumber)}</div>
      ${metaLines.join('')}
      <div>${new Date().toLocaleString('ar-EG')}</div>
    </div>
    <hr />
    ${itemsHtml}
  </div>
</body>
</html>`
}

export async function printKitchenTicket(
  meta: KitchenTicketMeta,
  printerName: string | null,
  items: { name: string; qty: number; note: string | null }[]
): Promise<PrintResult> {
  const printSettings = await getPrintSettings()
  const html = buildKitchenTicketHtml(meta, items, printSettings)
  const effectiveSettings: PrintSettings = {
    ...printSettings,
    defaultPrinter: printerName ?? printSettings.defaultPrinter,
    copies: 1
  }
  return printHtml(html, effectiveSettings, thermalWidthMm(printSettings.paperSize))
}

/* ---------------------------- الشيك (حساب الترابيزة قبل الدفع) ---------------------------- */

export interface OrderCheckData {
  orderNumber: string
  orderType: string
  tableLabel: string | null
  /** لو الشيك لمجموعة تقسيم فاتورة (مثلاً "فاتورة 2") */
  splitLabel?: string | null
  captainName: string | null
  guestCount: number | null
  customerName: string | null
  items: { name: string; qty: number; unitPrice: number; discount: number }[]
  subtotal: number
  /** مجموع خصومات الأصناف + خصم الطلب كله (بالجنيه) — بتظهر في الشيك لو أكبر من صفر */
  itemsDiscount: number
  orderDiscount: number
  taxName: string
  tax: number
  service: number
  delivery: number
  total: number
}

/** شيك للزبون يعرف منه حسابه قبل الدفع — مش فاتورة نهائية (مفيش رقم فاتورة ولا خصم مخزون) */
export function buildOrderCheckHtml(data: OrderCheckData, printSettings: PrintSettings, store: StoreSettings): string {
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'
  const { widthMm, contentWidthMm, offsetMm } = isThermal
    ? thermalCalibration(printSettings)
    : { widthMm: 80, contentWidthMm: 72, offsetMm: 4 }
  const lines = data.items
    .map(
      (i) =>
        `<tr><td class="n">${escapeHtml(i.name)}</td><td class="q">${i.qty}</td><td class="t">${currency.format(i.qty * i.unitPrice)}</td></tr>${i.discount > 0 ? `<tr><td class="n" colspan="3" style="font-size:10px">خصم -${currency.format(i.discount)}</td></tr>` : ''}`
    )
    .join('')
  const info: string[] = [`<div class="info-line"><span>الطلب</span><span>${escapeHtml(data.orderNumber)}</span></div>`]
  info.push(`<div class="info-line"><span>النوع</span><span>${ORDER_TYPE_LABELS[data.orderType] ?? data.orderType}</span></div>`)
  if (data.tableLabel) info.push(`<div class="info-line"><span>الترابيزة</span><span>${escapeHtml(data.tableLabel)}</span></div>`)
  if (data.splitLabel) info.push(`<div class="info-line"><span>تقسيم</span><span>${escapeHtml(data.splitLabel)}</span></div>`)
  if (data.captainName) info.push(`<div class="info-line"><span>الكابتن</span><span>${escapeHtml(data.captainName)}</span></div>`)
  if (data.guestCount) info.push(`<div class="info-line"><span>عدد الضيوف</span><span>${data.guestCount}</span></div>`)
  if (data.customerName) info.push(`<div class="info-line"><span>العميل</span><span>${escapeHtml(data.customerName)}</span></div>`)
  info.push(`<div class="info-line"><span>التاريخ</span><span>${new Date().toLocaleString('ar-EG')}</span></div>`)

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  @page { size: ${isThermal ? widthMm + 'mm auto' : printSettings.paperSize}; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  .logo { max-width: 55mm; max-height: 20mm; margin-bottom: 4px; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  .check-title { font-size: 16px; font-weight: 800; border: 1.5px solid #000; border-radius: 4px; padding: 3px 0; margin: 4px 0; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .info-line { display: flex; justify-content: space-between; font-size: 11px; margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  th { border-bottom: 1px solid #000; padding: 2px 0; }
  td { padding: 2px 0; }
  .n { text-align: start; } .q { text-align: center; width: 14%; } .t { text-align: end; width: 32%; }
  .totals-row { display: flex; justify-content: space-between; font-size: 12px; padding: 1px 0; }
  .grand-total { display: flex; justify-content: space-between; font-weight: bold; font-size: 17px; margin-top: 4px; }
  .note { font-size: 10.5px; margin-top: 8px; }
</style>
</head>
<body>
  <div class="receipt">
    ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
    <h1>${escapeHtml(store.name)}</h1>
    <div class="check-title">الشيك — الحساب</div>
    ${info.join('')}
    <hr />
    <table>
      <thead><tr><th class="n">الصنف</th><th class="q">الكمية</th><th class="t">القيمة</th></tr></thead>
      <tbody>${lines}</tbody>
    </table>
    <hr />
    <div class="totals-row"><span>المجموع</span><span>${currency.format(data.subtotal)}</span></div>
    ${data.itemsDiscount > 0 ? `<div class="totals-row"><span>خصم الأصناف</span><span>-${currency.format(data.itemsDiscount)}</span></div>` : ''}
    ${data.orderDiscount > 0 ? `<div class="totals-row"><span>خصم الفاتورة</span><span>-${currency.format(data.orderDiscount)}</span></div>` : ''}
    ${data.tax > 0 ? `<div class="totals-row"><span>${escapeHtml(data.taxName)}</span><span>${currency.format(data.tax)}</span></div>` : ''}
    ${data.service > 0 ? `<div class="totals-row"><span>خدمة</span><span>${currency.format(data.service)}</span></div>` : ''}
    ${data.delivery > 0 ? `<div class="totals-row"><span>رسوم التوصيل</span><span>${currency.format(data.delivery)}</span></div>` : ''}
    <div class="grand-total"><span>المطلوب</span><span>${currency.format(data.total)}</span></div>
    <div class="note">ده شيك بالحساب وليس فاتورة نهائية — الفاتورة بتطلع بعد الدفع</div>
  </div>
</body>
</html>`
}

export async function printOrderCheck(data: OrderCheckData, preview = false, copies = 1): Promise<PrintResult> {
  const [printSettings, storeSettings, posUiSettings] = await Promise.all([
    getPrintSettings(),
    getStoreSettings(),
    getPosUiSettings()
  ])
  currentCurrencySymbol = posUiSettings.currencySymbol
  const html = buildOrderCheckHtml(data, printSettings, storeSettings)
  if (preview) {
    await openPreviewWindow('orderCheck', 'معاينة الشيك', html)
    return { ok: true }
  }
  return printHtml(html, { ...printSettings, copies: clampPrintCopies(copies) }, thermalWidthMm(printSettings.paperSize))
}

/** عدد نسخ مطلوب من الواجهة (1–9) — أي قيمة غريبة = نسخة واحدة */
function clampPrintCopies(copies: unknown): number {
  const n = Math.round(Number(copies))
  return Number.isFinite(n) ? Math.min(9, Math.max(1, n)) : 1
}

/** إيصال حجز مناسبة (عيد ميلاد…) — بيانات الحجز + الدفعات + المتبقي */
export async function printEventBooking(id: number, preview = false): Promise<PrintResult> {
  const booking = await getBooking(id)
  if (!booking) return { ok: false, error: 'الحجز غير موجود' }
  const [printSettings, storeSettings, posUiSettings] = await Promise.all([getPrintSettings(), getStoreSettings(), getPosUiSettings()])
  currentCurrencySymbol = posUiSettings.currencySymbol
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'
  const { widthMm, contentWidthMm, offsetMm } = isThermal
    ? thermalCalibration(printSettings)
    : { widthMm: 80, contentWidthMm: 72, offsetMm: 4 }
  const payRows = booking.payments
    .map(
      (p) =>
        `<div class="line"><span>${escapeHtml(utcToLocal(p.createdAt).slice(0, 16))} — ${p.amount < 0 ? 'استرداد' : escapeHtml(p.note || 'دفعة')}</span><span>${currency.format(p.amount)}</span></div>`
    )
    .join('')
  const html = `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  @page { size: ${isThermal ? widthMm + 'mm auto' : printSettings.paperSize}; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  .title { font-size: 16px; font-weight: 800; border: 1.5px solid #000; border-radius: 4px; padding: 3px 0; margin: 4px 0; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .line { display: flex; justify-content: space-between; font-size: 12px; margin: 3px 0; text-align: start; gap: 8px; }
  .big { font-size: 15px; font-weight: 800; }
</style>
</head>
<body>
  <div class="receipt">
    <h1>${escapeHtml(storeSettings.name)}</h1>
    <div class="title">حجز ${escapeHtml(booking.eventType)}</div>
    <div class="line"><span>رقم الحجز</span><span>${escapeHtml(booking.number)}</span></div>
    <div class="line"><span>العميل</span><span>${escapeHtml(booking.customerName)}</span></div>
    ${booking.customerPhone ? `<div class="line"><span>الموبايل</span><span>${escapeHtml(booking.customerPhone)}</span></div>` : ''}
    ${booking.honoree ? `<div class="line"><span>صاحب المناسبة</span><span>${escapeHtml(booking.honoree)}</span></div>` : ''}
    <div class="line"><span>الموعد</span><span>${escapeHtml(booking.eventDate)} ${escapeHtml(booking.eventTime ?? '')}</span></div>
    <div class="line"><span>عدد الأفراد</span><span>${booking.guests}</span></div>
    ${booking.packageName ? `<div class="line"><span>الباكدج</span><span>${escapeHtml(booking.packageName)}</span></div>` : ''}
    <hr />
    <div class="line"><span>السعر</span><span>${currency.format(booking.basePrice)}</span></div>
    ${booking.discount > 0 ? `<div class="line"><span>خصم</span><span>-${currency.format(booking.discount)}</span></div>` : ''}
    <div class="line big"><span>الإجمالي</span><span>${currency.format(booking.total)}</span></div>
    <hr />
    ${payRows || '<div class="line"><span>لا توجد دفعات</span><span></span></div>'}
    <div class="line"><span>المدفوع</span><span>${currency.format(booking.paid)}</span></div>
    <div class="line big"><span>المتبقي</span><span>${currency.format(booking.remaining)}</span></div>
    ${booking.notes ? `<hr /><div class="line"><span>ملاحظات</span><span>${escapeHtml(booking.notes)}</span></div>` : ''}
  </div>
</body>
</html>`
  if (preview) {
    await openPreviewWindow('eventBooking', 'معاينة إيصال الحجز', html)
    return { ok: true }
  }
  return printHtml(html, { ...printSettings, copies: 1 }, thermalWidthMm(printSettings.paperSize))
}

/** سند قبض/صرف (إيصال حراري) */
export async function printVoucher(id: number, preview = false): Promise<PrintResult> {
  const voucher = await getVoucher(id)
  if (!voucher) return { ok: false, error: 'السند غير موجود' }
  const [printSettings, storeSettings, posUiSettings] = await Promise.all([getPrintSettings(), getStoreSettings(), getPosUiSettings()])
  currentCurrencySymbol = posUiSettings.currencySymbol
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'
  const { widthMm, contentWidthMm, offsetMm } = isThermal
    ? thermalCalibration(printSettings)
    : { widthMm: 80, contentWidthMm: 72, offsetMm: 4 }
  const isReceipt = voucher.type === 'receipt'
  const html = `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  @page { size: ${isThermal ? widthMm + 'mm auto' : printSettings.paperSize}; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  .title { font-size: 16px; font-weight: 800; border: 1.5px solid #000; border-radius: 4px; padding: 3px 0; margin: 4px 0; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .line { display: flex; justify-content: space-between; font-size: 12px; margin: 3px 0; text-align: start; gap: 8px; }
  .amount { font-size: 20px; font-weight: 800; margin: 6px 0; }
  .sign { display: flex; justify-content: space-between; margin-top: 18px; font-size: 11px; }
</style>
</head>
<body>
  <div class="receipt">
    <h1>${escapeHtml(storeSettings.name)}</h1>
    <div class="title">${isReceipt ? 'سند قبض' : 'سند صرف'}</div>
    <div class="line"><span>رقم السند</span><span>${escapeHtml(voucher.number)}</span></div>
    <div class="line"><span>التاريخ</span><span>${escapeHtml(utcToLocal(voucher.createdAt))}</span></div>
    <div class="line"><span>الخزينة</span><span>${escapeHtml(voucher.treasuryName)}</span></div>
    <div class="line"><span>${isReceipt ? 'استلمنا من' : 'صرفنا إلى'}</span><span>${escapeHtml(voucher.partyName)}</span></div>
    <hr />
    <div class="amount">${currency.format(voucher.amount)}</div>
    ${voucher.note ? `<div class="line"><span>البيان</span><span>${escapeHtml(voucher.note)}</span></div>` : ''}
    <hr />
    <div class="sign"><span>المستلم: ........</span><span>أمين الخزينة: ${escapeHtml(voucher.userName ?? '........')}</span></div>
  </div>
</body>
</html>`
  if (preview) {
    await openPreviewWindow('voucher', 'معاينة السند', html)
    return { ok: true }
  }
  return printHtml(html, { ...printSettings, copies: 1 }, thermalWidthMm(printSettings.paperSize))
}

// تشخيص مؤقت لمشكلة "الفاتورة بتطبع مرتين" — بيسجّل كل نداء طباعة فعلي في ملف
// عشان نتأكد هل السبب استدعاء مكرر من الكود، ولا تكرار على مستوى الطابعة/الدرايفر نفسه.
// ينفع تتشال بعد ما تتحل المشكلة.
function logPrintDebug(_message: string): void {}

/** طباعة/معاينة مسودة فاتورة معلّقة (لسه ما اتدفعتش) — بنفس تصميم الشيك */
export async function printHeldInvoice(id: number, preview = false, copies = 1): Promise<PrintResult> {
  const held = await getHeldInvoice(id)
  if (!held) return { ok: false, error: 'الفاتورة المعلّقة غير موجودة' }
  const taxSettings = await getTaxSettings()
  const [posUi, printSettingsForStyle] = await Promise.all([getPosUiSettings(), getPrintSettings()])
  if (posUi.receiptStyle === 'document' && thermalWidthMm(printSettingsForStyle.paperSize)) {
    return printUnpostedDocument(held, taxSettings, preview, copies)
  }
  const lines = held.payload.lines.map((l) => ({
    name: l.name,
    qty: l.qty,
    unitPrice: l.unitPrice,
    discount: l.discount || 0
  }))
  const gross = lines.reduce((s, l) => s + l.qty * l.unitPrice, 0)
  const itemsDiscount = lines.reduce((s, l) => s + l.discount, 0)
  const net = gross - itemsDiscount
  const orderDiscount = Math.min(
    net,
    held.payload.discountType === 'percent' ? net * (held.payload.discountValue / 100) : held.payload.discountValue
  )
  const preTax = Math.max(0, net - orderDiscount)
  const tax = taxSettings.enabled ? preTax * (taxSettings.rate / 100) : 0
  return printOrderCheck(
    {
      orderNumber: `معلّقة #${held.id}`,
      orderType: 'retail',
      tableLabel: null,
      captainName: null,
      guestCount: null,
      customerName: held.customerLabel || null,
      items: lines,
      subtotal: gross,
      itemsDiscount,
      orderDiscount,
      taxName: `${taxSettings.taxName} (${taxSettings.rate}%)`,
      tax,
      service: 0,
      delivery: 0,
      total: preTax + tax
    },
    preview,
    copies
  )
}

/** يفتح نافذة معاينة مرئية للفاتورة بنفس تصميم الطباعة دون إرسالها لطابعة فعليًا. */
export async function previewReceipt(invoiceId: number): Promise<PrintResult> {
  const built = await buildInvoiceHtml(invoiceId)
  if (!built) return { ok: false, error: 'الفاتورة غير موجودة' }

  await openPreviewWindow('receipt', 'معاينة الفاتورة', built.html)
  return { ok: true }
}

export async function buildQuotationHtml(
  quotationId: number
): Promise<{ html: string; printSettings: PrintSettings } | null> {
  const quotation = await getQuotationView(quotationId)
  if (!quotation) return null

  const [printSettings, storeSettings, posUiSettings] = await Promise.all([
    getPrintSettings(),
    getStoreSettings(),
    getPosUiSettings()
  ])
  currentCurrencySymbol = posUiSettings.currencySymbol
  const quotationBarcode = await generateBarcodeDataUrl(quotation.number, 'CODE128')
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'

  const html = isThermal
    ? buildThermalQuotationHtml(quotation, printSettings, storeSettings, quotationBarcode)
    : buildFormalQuotationHtml(quotation, printSettings, storeSettings, quotationBarcode)

  return { html, printSettings }
}

export async function printQuotation(quotationId: number): Promise<PrintResult> {
  const built = await buildQuotationHtml(quotationId)
  if (!built) return { ok: false, error: 'عرض السعر غير موجود' }
  return printHtml(built.html, built.printSettings, thermalWidthMm(built.printSettings.paperSize))
}

export async function previewQuotation(quotationId: number): Promise<PrintResult> {
  const built = await buildQuotationHtml(quotationId)
  if (!built) return { ok: false, error: 'عرض السعر غير موجود' }

  await openPreviewWindow('quotation', 'معاينة عرض السعر', built.html)
  return { ok: true }
}

const QUOTATION_STATUS_LABELS: Record<QuotationView['status'], string> = {
  draft: 'مسودة',
  sent: 'مُرسل',
  accepted: 'تم التحويل لفاتورة',
  expired: 'منتهي'
}

function buildThermalQuotationHtml(
  quotation: QuotationView,
  printSettings: PrintSettings,
  store: StoreSettings,
  quotationBarcode: string
): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)

  const linesHtml = quotation.lines
    .map(
      (l) => `
      <div class="item">
        <div class="item-name">${escapeHtml(l.productName)}</div>
        <div class="item-row">
          <span>${l.qty} × ${currency.format(l.unitPrice)}</span>
          <span>${currency.format(l.total)}</span>
        </div>
      </div>`
    )
    .join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${widthMm}mm auto; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  .logo { max-width: 55mm; max-height: 20mm; margin-bottom: 4px; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  p.store-meta { margin: 0 0 2px; font-size: 10.5px; color: #333; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .info-line { display: flex; justify-content: space-between; font-size: 10.5px; text-align: start; margin: 2px 0; }
  .item { text-align: start; margin-bottom: 3px; }
  .item-name { font-weight: bold; }
  .item-row { display: flex; justify-content: space-between; color: #333; }
  .totals-row { display: flex; justify-content: space-between; font-size: 11.5px; padding: 1px 0; }
  .grand-total { display: flex; justify-content: space-between; font-weight: bold; font-size: 15px; margin-top: 4px; }
  .invoice-barcode { margin: 4px 0; max-width: 100%; max-height: 15mm; }
  .quote-title { font-weight: 800; font-size: 13px; margin: 4px 0; }
</style>
</head>
<body>
  <div class="receipt">
    ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
    <h1>${escapeHtml(store.name)}</h1>
    ${store.address ? `<p class="store-meta">${escapeHtml(store.address)}</p>` : ''}
    ${store.phone ? `<p class="store-meta">${escapeHtml(store.phone)}</p>` : ''}
    <div class="quote-title">عرض سعر</div>
    <img class="invoice-barcode" src="${quotationBarcode}" />
    <hr />
    <div class="info-line"><span>الرقم</span><span>${escapeHtml(quotation.number)}</span></div>
    <div class="info-line"><span>التاريخ</span><span>${escapeHtml(utcToLocal(quotation.createdAt))}</span></div>
    <div class="info-line"><span>العميل</span><span>${escapeHtml(quotation.customerName)}</span></div>
    ${quotation.validUntil ? `<div class="info-line"><span>صالح حتى</span><span>${escapeHtml(quotation.validUntil)}</span></div>` : ''}
    <div class="info-line"><span>الحالة</span><span>${QUOTATION_STATUS_LABELS[quotation.status]}</span></div>
    <hr />
    ${linesHtml}
    <hr />
    <div class="totals-row"><span>الإجمالي الفرعي</span><span>${currency.format(quotation.subtotal)}</span></div>
    ${quotation.discountTotal > 0 ? `<div class="totals-row"><span>الخصم</span><span>-${currency.format(quotation.discountTotal)}</span></div>` : ''}
    <div class="grand-total"><span>الإجمالي</span><span>${currency.format(quotation.total)}</span></div>
    ${quotation.note ? `<p class="store-meta">${escapeHtml(quotation.note)}</p>` : ''}
    <div class="thanks">${escapeHtml(store.thankYouMessage)}</div>
  </div>
</body>
</html>`
}

function buildFormalQuotationHtml(
  quotation: QuotationView,
  printSettings: PrintSettings,
  store: StoreSettings,
  quotationBarcode: string
): string {
  const rowsHtml = quotation.lines
    .map(
      (l, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(l.productName)}</td>
        <td>${escapeHtml(l.barcode)}</td>
        <td>${l.qty}</td>
        <td>${currency.format(l.unitPrice)}</td>
        <td>${l.discount > 0 ? currency.format(l.discount) : '—'}</td>
        <td>${currency.format(l.total)}</td>
      </tr>`
    )
    .join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${printSettings.paperSize}; margin: 14mm 12mm; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; color: #16211c; font-size: 13px; }
  .letterhead { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #146356; padding-bottom: 12px; margin-bottom: 16px; }
  .store-block { display: flex; gap: 12px; align-items: center; }
  .logo { max-width: 60px; max-height: 60px; }
  .store-name { font-size: 19px; font-weight: 800; margin: 0; }
  .store-meta { font-size: 11.5px; color: #555; margin: 2px 0 0; line-height: 1.5; }
  .invoice-title { text-align: end; }
  .invoice-title h2 { margin: 0; font-size: 20px; color: #146356; }
  .invoice-meta { margin-top: 6px; font-size: 12px; color: #444; }
  .invoice-meta div { margin-bottom: 2px; }
  .invoice-barcode { max-width: 170px; max-height: 18mm; margin-bottom: 4px; }

  .parties { display: flex; justify-content: space-between; margin-bottom: 16px; font-size: 12.5px; }
  .parties .box { background: #f4f6f2; border-radius: 8px; padding: 8px 14px; }
  .parties .label { color: #6b7280; font-size: 11px; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 12.5px; }
  th, td { border: 1px solid #d9ded7; padding: 7px 9px; text-align: center; }
  th { background: #eef0f6; font-size: 11.5px; }
  td:nth-child(2) { text-align: start; }

  .totals-wrap { display: flex; justify-content: flex-end; margin-bottom: 20px; }
  .totals-box { width: 280px; font-size: 13px; }
  .totals-box .row { display: flex; justify-content: space-between; padding: 4px 0; }
  .totals-box .grand { border-top: 2px solid #146356; margin-top: 4px; padding-top: 6px; font-weight: 800; font-size: 17px; color: #146356; }

  .note-box { background: #f4f6f2; border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 16px; }
  .footer { display: flex; justify-content: space-between; align-items: flex-end; border-top: 1px dashed #c3cdc0; padding-top: 14px; }
  .thanks { font-size: 13px; font-weight: bold; }
</style>
</head>
<body>
  <div class="letterhead">
    <div class="store-block">
      ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
      <div>
        <p class="store-name">${escapeHtml(store.name)}</p>
        <p class="store-meta">
          ${store.address ? escapeHtml(store.address) + '<br/>' : ''}
          ${store.phone ? 'ت: ' + escapeHtml(store.phone) : ''}
          ${store.website ? ' — ' + escapeHtml(store.website) : ''}
        </p>
      </div>
    </div>
    <div class="invoice-title">
      <h2>عرض سعر</h2>
      <img class="invoice-barcode" src="${quotationBarcode}" />
      <span class="status-badge">${QUOTATION_STATUS_LABELS[quotation.status]}</span>
      <div class="invoice-meta">
        <div>الرقم: <b>${escapeHtml(quotation.number)}</b></div>
        <div>التاريخ: ${escapeHtml(utcToLocal(quotation.createdAt))}</div>
        ${quotation.validUntil ? `<div>صالح حتى: ${escapeHtml(quotation.validUntil)}</div>` : ''}
        <div>أعدّه: ${escapeHtml(quotation.cashierName)}</div>
      </div>
    </div>
  </div>

  <div class="parties">
    <div class="box">
      <div class="label">العميل</div>
      <div><b>${escapeHtml(quotation.customerName)}</b></div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>م</th><th>الصنف</th><th>الباركود</th><th>الكمية</th><th>السعر</th><th>الخصم</th><th>الإجمالي</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="totals-wrap">
    <div class="totals-box">
      <div class="row"><span>الإجمالي الفرعي</span><span>${currency.format(quotation.subtotal)}</span></div>
      ${quotation.discountTotal > 0 ? `<div class="row"><span>الخصم</span><span>-${currency.format(quotation.discountTotal)}</span></div>` : ''}
      <div class="row grand"><span>الإجمالي</span><span>${currency.format(quotation.total)}</span></div>
    </div>
  </div>

  ${quotation.note ? `<div class="note-box"><b>ملاحظات:</b> ${escapeHtml(quotation.note)}</div>` : ''}

  <div class="footer">
    <div class="thanks">${escapeHtml(store.thankYouMessage)}</div>
  </div>
</body>
</html>`
}

/* ---------------------------- إذن إضافة / إذن خصم ---------------------------- */

const STOCK_PERMIT_TITLE: Record<StockPermitView['type'], string> = {
  addition: 'إذن إضافة مخزون',
  deduction: 'إذن خصم مخزون'
}

export async function buildStockPermitHtml(
  permitId: number
): Promise<{ html: string; printSettings: PrintSettings } | null> {
  const permit = await getStockPermitView(permitId)
  if (!permit) return null

  const [printSettings, storeSettings, posUiSettings] = await Promise.all([
    getPrintSettings(),
    getStoreSettings(),
    getPosUiSettings()
  ])
  currentCurrencySymbol = posUiSettings.currencySymbol
  const permitBarcode = await generateBarcodeDataUrl(permit.number, 'CODE128')
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'

  const html = isThermal
    ? buildThermalStockPermitHtml(permit, printSettings, storeSettings, permitBarcode)
    : buildFormalStockPermitHtml(permit, printSettings, storeSettings, permitBarcode)

  return { html, printSettings }
}

export async function printStockPermit(permitId: number): Promise<PrintResult> {
  const built = await buildStockPermitHtml(permitId)
  if (!built) return { ok: false, error: 'الإذن غير موجود' }
  return printHtml(built.html, built.printSettings, thermalWidthMm(built.printSettings.paperSize))
}

export async function previewStockPermit(permitId: number): Promise<PrintResult> {
  const built = await buildStockPermitHtml(permitId)
  if (!built) return { ok: false, error: 'الإذن غير موجود' }

  await openPreviewWindow('stockPermit', 'معاينة الإذن', built.html)
  return { ok: true }
}

function buildThermalStockPermitHtml(
  permit: StockPermitView,
  printSettings: PrintSettings,
  store: StoreSettings,
  permitBarcode: string
): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)

  const linesHtml = permit.lines
    .map(
      (l) => `
      <div class="item">
        <div class="item-name">${escapeHtml(l.productName)}</div>
        <div class="item-row">
          <span>${escapeHtml(l.barcode)}</span>
          <span>${l.qty}</span>
        </div>
        ${l.serialNumber ? `<div class="item-row"><span>سيريال</span><span>${escapeHtml(l.serialNumber)}</span></div>` : ''}
        ${l.unitPrice != null ? `<div class="item-row"><span>السعر</span><span>${currency.format(l.unitPrice)}</span></div>` : ''}
      </div>`
    )
    .join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${widthMm}mm auto; margin: 0; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  .logo { max-width: 55mm; max-height: 20mm; margin-bottom: 4px; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .info-line { display: flex; justify-content: space-between; font-size: 10.5px; text-align: start; margin: 2px 0; }
  .item { text-align: start; margin-bottom: 3px; }
  .item-name { font-weight: bold; }
  .item-row { display: flex; justify-content: space-between; color: #333; }
  .grand-total { display: flex; justify-content: space-between; font-weight: bold; font-size: 15px; margin-top: 4px; }
  .invoice-barcode { margin: 4px 0; max-width: 100%; max-height: 15mm; }
  .quote-title { font-weight: 800; font-size: 13px; margin: 4px 0; }
</style>
</head>
<body>
  <div class="receipt">
    ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
    <h1>${escapeHtml(store.name)}</h1>
    <div class="quote-title">${STOCK_PERMIT_TITLE[permit.type]}</div>
    <img class="invoice-barcode" src="${permitBarcode}" />
    <hr />
    <div class="info-line"><span>الرقم</span><span>${escapeHtml(permit.number)}</span></div>
    <div class="info-line"><span>التاريخ</span><span>${escapeHtml(utcToLocal(permit.createdAt))}</span></div>
    <div class="info-line"><span>المخزن</span><span>${escapeHtml(permit.warehouseName)}</span></div>
    <div class="info-line"><span>السبب</span><span>${escapeHtml(permit.reason ?? '—')}</span></div>
    <div class="info-line"><span>بواسطة</span><span>${escapeHtml(permit.userName)}</span></div>
    <hr />
    ${linesHtml}
    <hr />
    <div class="grand-total"><span>إجمالي الكمية</span><span>${permit.totalQty}</span></div>
    ${permit.note ? `<p class="info-line">${escapeHtml(permit.note)}</p>` : ''}
  </div>
</body>
</html>`
}

function buildFormalStockPermitHtml(
  permit: StockPermitView,
  printSettings: PrintSettings,
  store: StoreSettings,
  permitBarcode: string
): string {
  const rowsHtml = permit.lines
    .map(
      (l, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(l.productName)}</td>
        <td>${escapeHtml(l.barcode)}</td>
        <td>${l.qty}</td>
        <td>${l.unitPrice != null ? currency.format(l.unitPrice) : '—'}</td>
        <td>${l.serialNumber ? escapeHtml(l.serialNumber) : '—'}</td>
        <td>${l.note ? escapeHtml(l.note) : '—'}</td>
      </tr>`
    )
    .join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${printSettings.paperSize}; margin: 14mm 12mm; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; color: #16211c; font-size: 13px; }
  .letterhead { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #146356; padding-bottom: 12px; margin-bottom: 16px; }
  .store-block { display: flex; gap: 12px; align-items: center; }
  .logo { max-width: 60px; max-height: 60px; }
  .store-name { font-size: 19px; font-weight: 800; margin: 0; }
  .invoice-title { text-align: end; }
  .invoice-title h2 { margin: 0; font-size: 20px; color: #146356; }
  .invoice-meta { margin-top: 6px; font-size: 12px; color: #444; }
  .invoice-meta div { margin-bottom: 2px; }
  .invoice-barcode { max-width: 170px; max-height: 18mm; margin-bottom: 4px; }

  .meta { display: flex; justify-content: space-between; margin-bottom: 16px; font-size: 12.5px; }
  .meta .box { background: #f4f6f2; border-radius: 8px; padding: 8px 14px; }
  .meta .label { color: #6b7280; font-size: 11px; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 12.5px; }
  th, td { border: 1px solid #d9ded7; padding: 7px 9px; text-align: center; }
  th { background: #eef0f6; font-size: 11.5px; }
  td:nth-child(2) { text-align: start; }

  .totals-wrap { display: flex; justify-content: flex-end; margin-bottom: 20px; }
  .totals-box { width: 240px; font-size: 13px; }
  .totals-box .row { display: flex; justify-content: space-between; padding: 4px 0; }
  .totals-box .grand { border-top: 2px solid #146356; margin-top: 4px; padding-top: 6px; font-weight: 800; font-size: 17px; color: #146356; }

  .note-box { background: #f4f6f2; border-radius: 8px; padding: 10px 14px; font-size: 12px; margin-bottom: 16px; }
</style>
</head>
<body>
  <div class="letterhead">
    <div class="store-block">
      ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
      <p class="store-name">${escapeHtml(store.name)}</p>
    </div>
    <div class="invoice-title">
      <h2>${STOCK_PERMIT_TITLE[permit.type]}</h2>
      <img class="invoice-barcode" src="${permitBarcode}" />
      <div class="invoice-meta">
        <div>الرقم: <b>${escapeHtml(permit.number)}</b></div>
        <div>التاريخ: ${escapeHtml(utcToLocal(permit.createdAt))}</div>
        <div>بواسطة: ${escapeHtml(permit.userName)}</div>
      </div>
    </div>
  </div>

  <div class="meta">
    <div class="box"><span class="label">المخزن</span><br/>${escapeHtml(permit.warehouseName)}</div>
    <div class="box"><span class="label">السبب</span><br/>${escapeHtml(permit.reason ?? '—')}</div>
  </div>

  <table>
    <thead>
      <tr><th>م</th><th>الصنف</th><th>الباركود</th><th>الكمية</th><th>السعر</th><th>السيريال</th><th>ملاحظة</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="totals-wrap">
    <div class="totals-box">
      <div class="row grand"><span>إجمالي الكمية</span><span>${permit.totalQty}</span></div>
    </div>
  </div>

  ${permit.note ? `<div class="note-box"><b>ملاحظات:</b> ${escapeHtml(permit.note)}</div>` : ''}
</body>
</html>`
}

export async function printBarcodeLabels(
  items: { barcode: string; name: string; price: number }[]
): Promise<PrintResult> {
  if (!items.length) return { ok: false, error: 'اختر صنف واحد على الأقل' }

  const labelSettings = await getBarcodeLabelSettings()
  const printSettings = await getPrintSettings()

  const labelsHtml = await Promise.all(
    items.map(async (item) => {
      const img = await generateBarcodeDataUrl(item.barcode, labelSettings.labelType)
      return buildLabelHtml(item, img, labelSettings)
    })
  )

  const html = wrapLabelsHtml(labelsHtml.join(''), labelSettings)
  // مقاس الصفحة = مقاس الملصق الفعلي (مع مراعاة الاتجاه)، مش مقاس ورق الإيصالات. ده بيخلي كل صفحة
  // تساوي ملصق واحد بالمقاس الصحيح، وبالتالي طابعة الملصقات (زي Zebra ZD100) بتفهرس صح وتقص عند
  // نهاية كل ملصق بدل ما تغذّي ورق زيادة أو ترصّ أكتر من ملصق في صفحة واحدة.
  const pageWidthMm = labelSettings.orientation === 'vertical' ? labelSettings.labelWidthMm : labelSettings.labelHeightMm
  const pageHeightMm = labelSettings.orientation === 'vertical' ? labelSettings.labelHeightMm : labelSettings.labelWidthMm
  return printHtml(html, printSettings, undefined, { width: pageWidthMm, height: pageHeightMm })
}

/* ---------------------------- ملخص إقفال الوردية ---------------------------- */

export async function buildShiftSummaryHtml(
  sessionId: number,
  detailed = false
): Promise<{ html: string; printSettings: PrintSettings } | null> {
  const report = await getShiftSummaryReport(sessionId)
  if (!report) return null

  const [printSettings, rawStoreSettings, posUiSettings] = await Promise.all([
    getPrintSettings(),
    getStoreSettings(),
    getPosUiSettings()
  ])
  const storeSettings = await withBranchName(
    rawStoreSettings,
    'SELECT b.name FROM cash_sessions cs JOIN branches b ON b.id = cs.branch_id WHERE cs.id = ?',
    sessionId
  )
  currentCurrencySymbol = posUiSettings.currencySymbol
  const isThermal = printSettings.paperSize === '80mm' || printSettings.paperSize === '58mm'

  const html = isThermal
    ? buildThermalShiftSummaryHtml(report, printSettings, storeSettings, detailed)
    : buildFormalShiftSummaryHtml(report, printSettings, storeSettings, detailed)

  return { html, printSettings }
}

export async function printShiftSummary(sessionId: number, detailed = false): Promise<PrintResult> {
  const built = await buildShiftSummaryHtml(sessionId, detailed)
  if (!built) return { ok: false, error: 'الوردية غير موجودة' }
  return printHtml(built.html, built.printSettings, thermalWidthMm(built.printSettings.paperSize))
}

export async function previewShiftSummary(sessionId: number, detailed = false): Promise<PrintResult> {
  const built = await buildShiftSummaryHtml(sessionId, detailed)
  if (!built) return { ok: false, error: 'الوردية غير موجودة' }

  await openPreviewWindow('shiftSummary', 'معاينة ملخص الوردية', built.html)
  return { ok: true }
}

function shiftSummaryRowsHtml(report: ShiftSummaryReport): string {
  const rows: string[] = []
  for (const m of report.salesByMethod) {
    rows.push(
      `<div class="totals-row"><span>مبيعات ${escapeHtml(PAYMENT_METHOD_LABELS[m.method] ?? m.method)}</span><span>${currency.format(m.total)}</span></div>`
    )
  }
  for (const m of report.expensesByMethod) {
    rows.push(
      `<div class="totals-row"><span>مصروفات ${escapeHtml(EXPENSE_METHOD_LABELS[m.method] ?? m.method)}</span><span>-${currency.format(m.total)}</span></div>`
    )
  }
  return rows.join('')
}

const qtyFormat = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 3 })

/** الطباعة التفصيلية للوردية: جدول بكل صنف اتباع (الكمية + الإجمالي) */
function shiftItemsTableHtml(report: ShiftSummaryReport): string {
  if (!report.itemsSold.length) return '<p style="text-align:center;font-size:11px">لا توجد أصناف مباعة في الوردية</p>'
  const rows = report.itemsSold
    .map(
      (i) =>
        `<tr><td class="n">${escapeHtml(i.name)}</td><td class="q">${qtyFormat.format(i.qty)}</td><td class="t">${currency.format(i.total)}</td></tr>`
    )
    .join('')
  const totalQty = report.itemsSold.reduce((s, i) => s + i.qty, 0)
  const total = report.itemsSold.reduce((s, i) => s + i.total, 0)
  return `<table class="items-sold">
    <thead><tr><th class="n">الصنف</th><th class="q">الكمية</th><th class="t">الإجمالي</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td class="n">الإجمالي (${report.itemsSold.length} صنف)</td><td class="q">${qtyFormat.format(totalQty)}</td><td class="t">${currency.format(total)}</td></tr></tfoot>
  </table>`
}

/** أرقام إنجليزي ثابتة لورقة إقفال الوردية الحرارية (بتظهر أوضح لما تتطبع كصورة) */
const shiftNum = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const shiftQty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })

/** 'YYYY-MM-DD HH:MM[:SS]' → 'DD/MM/YYYY HH:MM' (لو الشكل مختلف بيرجع زي ما هو) */
function shiftDateTime(value: string | null): string {
  if (!value) return '—'
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(value)
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : value
}

function shiftItemsTableLatinHtml(report: ShiftSummaryReport): string {
  if (!report.itemsSold.length) return '<p style="text-align:center">لا توجد أصناف مباعة في الوردية</p>'
  const rows = report.itemsSold
    .map(
      (i) =>
        `<tr><td class="n">${escapeHtml(i.name)}</td><td class="q">${shiftQty.format(i.qty)}</td><td class="t">${shiftNum.format(i.total)}</td></tr>`
    )
    .join('')
  const totalQty = report.itemsSold.reduce((s, i) => s + i.qty, 0)
  const total = report.itemsSold.reduce((s, i) => s + i.total, 0)
  return `<table class="items-sold">
    <thead><tr><th class="n">الصنف</th><th class="q">الكمية</th><th class="t">الإجمالي</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td class="n">الإجمالي (${report.itemsSold.length})</td><td class="q">${shiftQty.format(totalQty)}</td><td class="t">${shiftNum.format(total)}</td></tr></tfoot>
  </table>`
}

/** أسماء أنواع حركات الخزينة في ورقة الإقفال — نفس تسميات شاشة الإقفال (من غير إيموجي) */
const SHIFT_LINE_LABELS: Record<string, string> = {
  مبيعات: 'مبيعات نقدية',
  إكرامية: 'إكراميات (تيبس)',
  'عربون حجز': 'عربون/دفعات الحجوزات',
  'استرداد حجز': 'استرداد حجوزات',
  'مرتجع مبيعات': 'مرتجعات مبيعات (مردود نقدي)',
  'تحصيل عميل': 'تحصيلات من العملاء',
  'سداد مورد': 'سداد للموردين',
  مشتريات: 'مشتريات نقدية',
  'مرتجع مشتريات': 'مرتجع مشتريات (مسترد من المورد)',
  مصروف: 'مصروفات',
  'شراء أصول ثابتة': 'شراء أصول ثابتة',
  'سند قبض': 'سندات قبض',
  'سند صرف': 'سندات صرف',
  تحويل: 'تحويلات بين الخزائن'
}

export function buildThermalShiftSummaryHtml(
  report: ShiftSummaryReport,
  printSettings: PrintSettings,
  store: StoreSettings,
  detailed = false
): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)
  const sumBy = (m: string): number => report.salesByMethod.filter((x) => x.method === m).reduce((s, x) => s + x.total, 0)
  const cashSales = sumBy('cash')
  const cardSales = sumBy('card')
  // باقي الطرق (آجل/محفظة/فودافون…) بتتعرض كل واحدة في سطر لو ليها قيمة
  const otherMethods = report.salesByMethod.filter((x) => x.method !== 'cash' && x.method !== 'card' && x.total !== 0)
  const net = cashSales - report.totalExpenses
  const phones = (store.phone ?? '')
    .split(/[\n,،;/|]+|\s+-\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const row = (label: string, value: string, big = false): string =>
    `<div class="r${big ? ' big' : ''}"><span class="v" dir="ltr">${value}</span><span class="l">${label}</span></div>`
  const expectedStr = report.expectedCash != null ? shiftNum.format(report.expectedCash) : '—'
  // نفس سطور شاشة الإقفال: رصيد البداية + حركات الخزينة اللي اتقفلت عليها الوردية = المتوقع
  // (ورديات قديمة من غير سطور محفوظة بترجع للعرض القديم: نقدى/مصروفات)
  const cashBlock = report.closeLines.length
    ? [
        report.closeTreasuryName ? row('الخزينة', escapeHtml(report.closeTreasuryName)) : '',
        row('رصيد بداية اليوم', shiftNum.format(report.openingBalance)),
        ...report.closeLines.map((l) =>
          row(`${escapeHtml(SHIFT_LINE_LABELS[l.kind] ?? l.kind)} (${l.count})`, (l.amount < 0 ? '-' : '+') + shiftNum.format(Math.abs(l.amount)))
        ),
        '<div class="line"></div>',
        row('رصيد الدرج', expectedStr, true)
      ].join('')
    : [
        row('الاجمالى', expectedStr),
        row('نقدى', shiftNum.format(cashSales)),
        row('مصروفات', '-' + shiftNum.format(report.totalExpenses)),
        row('&nbsp;', shiftNum.format(net))
      ].join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${widthMm}mm auto; margin: 0; }
  * { color: #000 !important; font-weight: 700 !important; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 14px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; padding: 2mm 1mm; }
  .head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }
  .head .title { font-size: 17px; }
  .head .store { font-size: 14px; }
  .meta { font-size: 14px; margin: 3px 0; }
  .meta2 { display: flex; justify-content: space-between; font-size: 14px; margin: 3px 0; white-space: nowrap; }
  .dt { font-size: 12.5px; }
  .line { border-top: 2px solid #000; margin: 6px 0 10px; }
  .r { display: flex; justify-content: space-between; align-items: baseline; font-size: 15px; margin: 7px 0; }
  .r .v { text-align: left; font-size: 16px; }
  .r .l { text-align: right; }
  .r.big { font-size: 20px; border: 3px solid #000; padding: 5px 4px; margin: 10px 0; }
  .r.big .v { font-size: 22px; }
  .sign { font-size: 14px; margin: 10px 0 4px; }
  .foot { text-align: center; margin-top: 12px; font-size: 14px; }
  .items-sold { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 2px; }
  .items-sold th { border-bottom: 2px solid #000; padding: 2px 0; }
  .items-sold td { padding: 2px 0; border-bottom: 1px dotted #000; }
  .items-sold tfoot td { border-top: 2px solid #000; border-bottom: none; }
  .items-sold .n { text-align: right; }
  .items-sold .q { text-align: center; width: 18%; }
  .items-sold .t { text-align: left; width: 30%; }
</style>
</head>
<body>
  <div class="receipt">
    <div class="head"><span class="title">اقفال وردية كاشير</span><span class="store">${escapeHtml(store.name)}</span></div>
    <div class="meta">الكاشير : ${escapeHtml(report.cashierName)}</div>
    ${report.closedByName && report.closedByName !== report.cashierName ? `<div class="meta">أغلقها : ${escapeHtml(report.closedByName)}</div>` : ''}
    <div class="meta2"><span>حالة الوردية ${report.closedAt ? 'مغلقة' : 'مفتوحة'}</span><span dir="ltr">${report.sessionId}</span><span>الرقم</span></div>
    <div class="meta2"><span class="dt" dir="ltr">${shiftDateTime(report.openedAt)}</span><span class="dt" dir="ltr">${shiftDateTime(report.closedAt)}</span></div>
    <div class="line"></div>
    ${cashBlock}
    ${row('الفعلى', report.actualCash != null ? shiftNum.format(report.actualCash) : '—')}
    ${row('الفرق', report.cashDifference != null ? shiftNum.format(report.cashDifference) : '—')}
    ${row('فيزا', shiftNum.format(cardSales))}
    ${otherMethods.map((m) => row(escapeHtml(PAYMENT_METHOD_LABELS[m.method] ?? m.method), shiftNum.format(m.total))).join('')}
    ${report.totalPurchases > 0 ? row(`مشتريات (${report.purchaseInvoiceCount})`, shiftNum.format(report.totalPurchases)) : ''}
    ${report.totalReturns > 0 ? row(`مرتجعات (${report.returnCount})`, shiftNum.format(report.totalReturns)) : ''}
    ${report.totalTips > 0 ? row('إكراميات', shiftNum.format(report.totalTips)) : ''}
    ${row('عدد الفواتير', String(report.invoiceCount))}
    ${thermalTreasuryBalancesHtml(report)}
    <div class="sign">استلمت انا: ........................................</div>
    <div class="sign">من الكاشير: ........................................</div>
    <div class="foot">
      <div>${escapeHtml(store.name)}</div>
      ${phones.map((p) => `<div dir="ltr">${escapeHtml(p)}</div>`).join('')}
    </div>
    ${detailed ? `<div class="line"></div><div class="meta" style="text-align:center">مبيعات الوردية تفصيلي</div>${shiftItemsTableLatinHtml(report)}` : ''}
  </div>
</body>
</html>`
}

/** أرصدة كل الخزائن في ورقة الإقفال الحرارية (أرقام إنجليزي، سطر لكل خزينة) */
function thermalTreasuryBalancesHtml(report: ShiftSummaryReport): string {
  const list = report.treasuryBalances ?? []
  if (!list.length) return ''
  return `<div class="line"></div><div class="meta" style="text-align:center">أرصدة الخزائن${report.closedAt ? ' عند الإقفال' : ''}</div>${list
    .map(
      (t) =>
        `<div class="r"><span class="v" dir="ltr">${shiftNum.format(t.balance)}</span><span class="l">${escapeHtml(t.name)}</span></div>`
    )
    .join('')}`
}

function formalTreasuryBalancesHtml(report: ShiftSummaryReport): string {
  const list = report.treasuryBalances ?? []
  if (!list.length) return ''
  const rows = list
    .map(
      (t) =>
        `<tr><td class="n">${escapeHtml(t.name)}</td><td class="q">${currency.format(t.openingAtShift)}</td><td class="q">${currency.format(t.movement)}</td><td class="t">${currency.format(t.balance)}</td></tr>`
    )
    .join('')
  return `<h3 class="items-title">أرصدة الخزائن خلال الوردية</h3><table class="items-sold"><thead><tr><th class="n">الخزينة</th><th class="q">رصيد أول الوردية</th><th class="q">حركة الوردية</th><th class="t">الرصيد${report.closedAt ? ' عند الإقفال' : ''}</th></tr></thead><tbody>${rows}</tbody></table>`
}

function buildFormalShiftSummaryHtml(
  report: ShiftSummaryReport,
  printSettings: PrintSettings,
  store: StoreSettings,
  detailed = false
): string {
  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${printSettings.paperSize}; margin: 14mm 12mm; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; color: #16211c; font-size: 13px; }
  .letterhead { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #146356; padding-bottom: 12px; margin-bottom: 16px; }
  .store-block { display: flex; gap: 12px; align-items: center; }
  .logo { max-width: 60px; max-height: 60px; }
  .store-name { font-size: 19px; font-weight: 800; margin: 0; }
  .title { text-align: end; }
  .title h2 { margin: 0; font-size: 20px; color: #146356; }

  .meta { display: flex; justify-content: space-between; margin-bottom: 16px; font-size: 12.5px; }
  .meta .box { background: #f4f6f2; border-radius: 8px; padding: 8px 14px; }
  .meta .label { color: #6b7280; font-size: 11px; }

  .totals-wrap { display: flex; justify-content: center; margin-top: 10px; }
  .totals-box { width: 360px; font-size: 13px; }
  .totals-box .row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px dashed #e2e6de; }
  .totals-box .grand { border-top: 2px solid #146356; margin-top: 6px; padding-top: 8px; font-weight: 800; font-size: 16px; color: #146356; }
  .totals-box .diff-ok { color: #146356; font-weight: bold; }
  .totals-box .diff-bad { color: #a23a2e; font-weight: bold; }
  .items-title { margin: 22px 0 8px; font-size: 15px; color: #146356; }
  .items-sold { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .items-sold th { background: #146356; color: #fff; padding: 6px 8px; }
  .items-sold td { padding: 5px 8px; border-bottom: 1px solid #e2e6de; }
  .items-sold tfoot td { font-weight: 800; background: #f4f6f2; }
  .items-sold .n { text-align: start; }
  .items-sold .q { text-align: center; width: 18%; }
  .items-sold .t { text-align: end; width: 26%; }
</style>
</head>
<body>
  <div class="letterhead">
    <div class="store-block">
      ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
      <p class="store-name">${escapeHtml(store.name)}</p>
    </div>
    <div class="title"><h2>ملخص إقفال الوردية</h2></div>
  </div>

  <div class="meta">
    <div class="box"><span class="label">بداية الوردية</span><br/>${escapeHtml(report.openedAt)}</div>
    <div class="box"><span class="label">نهاية الوردية</span><br/>${escapeHtml(report.closedAt ?? '—')}</div>
    <div class="box"><span class="label">فتح الوردية</span><br/>${escapeHtml(report.cashierName)}</div>
    <div class="box"><span class="label">أغلق الوردية</span><br/>${escapeHtml(report.closedByName ?? '—')}</div>
  </div>

  <div class="totals-wrap">
    <div class="totals-box">
      <div class="row"><span>عدد الفواتير</span><span>${report.invoiceCount}</span></div>
      <div class="row"><span>إجمالي الأصناف المباعة</span><span>${report.totalItemsSold}</span></div>
      <div class="row"><span>الرصيد الافتتاحي</span><span>${currency.format(report.openingBalance)}</span></div>
      ${report.salesByMethod
        .map(
          (m) =>
            `<div class="row"><span>مبيعات ${escapeHtml(PAYMENT_METHOD_LABELS[m.method] ?? m.method)}</span><span>${currency.format(m.total)}</span></div>`
        )
        .join('')}
      <div class="row"><span>إجمالي المبيعات</span><span>${currency.format(report.totalSales)}</span></div>
      ${report.totalTips > 0 ? `<div class="row"><span>إكراميات (تيبس)</span><span>${currency.format(report.totalTips)}</span></div>` : ''}
      ${report.eventPaymentCount > 0 ? `<div class="row"><span>تحصيلات الحجوزات (${report.eventPaymentCount})</span><span>${currency.format(report.totalEventPayments)}</span></div>` : ''}
      ${report.expensesByMethod
        .map(
          (m) =>
            `<div class="row"><span>مصروفات ${escapeHtml(EXPENSE_METHOD_LABELS[m.method] ?? m.method)}</span><span>-${currency.format(m.total)}</span></div>`
        )
        .join('')}
      <div class="row"><span>إجمالي المصروفات</span><span>-${currency.format(report.totalExpenses)}</span></div>
      ${report.fixedAssetExpenses > 0 ? `<div class="row"><span>منها شراء أصول ثابتة</span><span>-${currency.format(report.fixedAssetExpenses)}</span></div>` : ''}
      <div class="row"><span>إجمالي المشتريات (${report.purchaseInvoiceCount})</span><span>-${currency.format(report.totalPurchases)}</span></div>
      <div class="row"><span>إجمالي المرتجعات (${report.returnCount})</span><span>-${currency.format(report.totalReturns)}</span></div>
      ${report.closeLines.length
        ? `<div class="row"><span>حركات الخزينة${report.closeTreasuryName ? ' (' + escapeHtml(report.closeTreasuryName) + ')' : ''} من فتح الوردية</span><span></span></div>` +
          report.closeLines
            .map(
              (l) =>
                `<div class="row"><span>${escapeHtml(SHIFT_LINE_LABELS[l.kind] ?? l.kind)} (${l.count})</span><span>${l.amount < 0 ? '-' : '+'}${currency.format(Math.abs(l.amount))}</span></div>`
            )
            .join('')
        : ''}
      <div class="row grand"><span>رصيد الدرج (المتوقع)</span><span>${report.expectedCash != null ? currency.format(report.expectedCash) : '—'}</span></div>
      <div class="row"><span>رصيد الدرج الفعلي (المُعدود)</span><span>${report.actualCash != null ? currency.format(report.actualCash) : '—'}</span></div>
      <div class="row grand ${report.cashDifference != null && report.cashDifference !== 0 ? (report.cashDifference > 0 ? 'diff-ok' : 'diff-bad') : ''}">
        <span>الفرق</span><span>${report.cashDifference != null ? currency.format(report.cashDifference) : '—'}</span>
      </div>
    </div>
  </div>
  ${formalTreasuryBalancesHtml(report)}
  ${detailed ? `<h3 class="items-title">مبيعات الوردية تفصيلي (إجمالي الأصناف)</h3>${shiftItemsTableHtml(report)}` : ''}
</body>
</html>`
}

export async function openCashDrawer(): Promise<PrintResult> {
  const [printSettings, deviceSettings] = await Promise.all([getPrintSettings(), getDeviceSettings()])
  if (!printSettings.defaultPrinter) {
    return { ok: false, error: 'حدد طابعة افتراضية من إعدادات الطباعة أولًا' }
  }
  const pin = deviceSettings.drawerPin === 'pin5' ? 'pin5' : 'pin2'
  printCapture.getStore()?.jobs.push({ kind: 'drawer', printer: printSettings.defaultPrinter, pin })
  return { ok: true }
}

async function printHtml(
  html: string,
  printSettings: PrintSettings,
  thermalWidthMm?: number,
  explicitPageSizeMm?: { width: number; height: number }
): Promise<PrintResult> {
  const capture = printCapture.getStore()
  if (!capture) return { ok: false, error: 'الطباعة بتتم من المتصفح — الطلب لازم يوصل ببيانات طابعة الجهاز' }
  capture.jobs.push({ kind: 'print', html, printSettings, thermalWidthMm, pageSizeMm: explicitPageSizeMm })
  return { ok: true }
}

function loyaltyLinesHtml(invoice: InvoiceView): string {
  if (invoice.customerLoyaltyBalance === null) return ''
  if (invoice.loyaltyPointsEarned <= 0 && invoice.loyaltyPointsRedeemed <= 0) return ''
  const rows: string[] = []
  if (invoice.loyaltyPointsRedeemed > 0) {
    rows.push(`<div class="totals-row"><span>نقاط مستبدلة</span><span>-${invoice.loyaltyPointsRedeemed} ⭐</span></div>`)
  }
  if (invoice.loyaltyPointsEarned > 0) {
    rows.push(`<div class="totals-row"><span>نقاط مكتسبة</span><span>+${invoice.loyaltyPointsEarned} ⭐</span></div>`)
  }
  rows.push(`<div class="totals-row"><span>رصيد النقاط الحالي</span><span>${invoice.customerLoyaltyBalance} ⭐</span></div>`)
  return rows.join('')
}

function loyaltyRowsFormalHtml(invoice: InvoiceView): string {
  if (invoice.customerLoyaltyBalance === null) return ''
  if (invoice.loyaltyPointsEarned <= 0 && invoice.loyaltyPointsRedeemed <= 0) return ''
  const rows: string[] = []
  if (invoice.loyaltyPointsRedeemed > 0) {
    rows.push(`<div class="row"><span>نقاط مستبدلة</span><span>-${invoice.loyaltyPointsRedeemed} ⭐</span></div>`)
  }
  if (invoice.loyaltyPointsEarned > 0) {
    rows.push(`<div class="row"><span>نقاط مكتسبة</span><span>+${invoice.loyaltyPointsEarned} ⭐</span></div>`)
  }
  rows.push(`<div class="row"><span>رصيد النقاط الحالي</span><span>${invoice.customerLoyaltyBalance} ⭐</span></div>`)
  return rows.join('')
}

/** (ويب فقط) تفاصيل الدفع المقسّم + تاريخ استحقاق الباقي الآجل على الفاتورة المطبوعة */
function paymentDetailsHtml(invoice: InvoiceView, cls: 'totals-row' | 'row', withCreditRow = true): string {
  const parts = invoice.payments
    .map((p) => `<div class="${cls}"><span>${escapeHtml(PAYMENT_METHOD_LABELS[p.method] ?? p.method)}</span><span>${currency.format(p.amount)}</span></div>`)
    .join('')
  const outstanding = invoice.total - invoice.paid
  const credit =
    withCreditRow && invoice.payments.length && outstanding > 0.005
      ? `<div class="${cls}"><span>آجل</span><span>${currency.format(outstanding)}</span></div>`
      : ''
  const due =
    invoice.dueDate && outstanding > 0.005
      ? `<div class="${cls}"><span>تاريخ الاستحقاق</span><span>${escapeHtml(invoice.dueDate)}</span></div>`
      : ''
  return parts + credit + due
}

/** بيظهر بس في فواتير البيع الآجل — رصيد العميل قبل الفاتورة وبعدها (بعد إضافة قيمة الفاتورة كدين). */
function balanceLinesHtml(invoice: InvoiceView): string {
  if (invoice.customerBalanceBefore === null || invoice.customerBalanceAfter === null) return ''
  return `
    <div class="totals-row"><span>الرصيد السابق</span><span>${currency.format(invoice.customerBalanceBefore)}</span></div>
    <div class="totals-row"><span>الرصيد الحالي</span><span>${currency.format(invoice.customerBalanceAfter)}</span></div>`
}

function balanceRowsFormalHtml(invoice: InvoiceView): string {
  if (invoice.customerBalanceBefore === null || invoice.customerBalanceAfter === null) return ''
  return `
    <div class="row"><span>الرصيد السابق</span><span>${currency.format(invoice.customerBalanceBefore)}</span></div>
    <div class="row"><span>الرصيد الحالي</span><span>${currency.format(invoice.customerBalanceAfter)}</span></div>`
}

function statusBadge(status: InvoiceView['status']): string {
  if (status === 'returned') return '<div class="status-badge status-returned">فاتورة مرتجعة بالكامل</div>'
  if (status === 'partial_return') return '<div class="status-badge status-partial">مرتجع جزئي</div>'
  return ''
}

const BASE_STYLE = `
  * { box-sizing: border-box; }
  .status-badge {
    display: inline-block; font-weight: bold; padding: 3px 10px; border-radius: 5px;
    border: 1.5px solid currentColor; margin-bottom: 8px;
  }
  .status-returned { color: #a23a2e; }
  .status-partial { color: #a8701e; }
`

/* ---------------------------- إيصال حراري (80mm / 58mm) ---------------------------- */

/** سُمك خط الإيصال الحراري حسب اختيار «تقل الحبر» في إعدادات شاشة البيع */
const INK_STROKE_PX = { normal: 0.45, heavy: 0.65, extra: 0.85 } as const
type ReceiptInk = keyof typeof INK_STROKE_PX

export function buildThermalReceiptHtml(
  invoice: InvoiceView,
  printSettings: PrintSettings,
  store: StoreSettings,
  tax: TaxSettings,
  qr: string | null,
  invoiceBarcode: string,
  ink: ReceiptInk = 'heavy'
): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)

  const linesHtml = invoice.lines
    .map(
      (l) => `
      <div class="item">
        <div class="item-name">${escapeHtml(l.productName)}</div>
        ${l.serialNumber ? `<div class="item-serial">S/N: ${escapeHtml(l.serialNumber)}</div>` : ''}
        ${l.serviceAmount ? `<div class="item-serial">مبلغ العملية: ${currency.format(l.serviceAmount)} — العمولة</div>` : ''}
        <div class="item-row">
          <span>${l.qty} × ${currency.format(l.unitPrice)}</span>
          <span>${currency.format(l.total)}</span>
        </div>
        ${l.discount > 0 ? `<div class="item-serial">خصم الصنف -${currency.format(l.discount)}</div>` : ''}
      </div>`
    )
    .join('')

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${widthMm}mm auto; margin: 0; }
  * { color: #000 !important; -webkit-text-stroke: ${INK_STROKE_PX[ink]}px #000; }
  body { line-height: 1.7; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: 12px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; text-align: center; }
  .logo { max-width: 55mm; max-height: 20mm; margin-bottom: 4px; }
  h1 { font-size: 15px; margin: 0 0 2px; }
  p.store-meta { margin: 0 0 2px; font-size: 10.5px; color: #333; }
  hr { border: none; border-top: 1px dashed #666; margin: 6px 0; }
  .info-line { display: flex; justify-content: space-between; font-size: 10.5px; text-align: start; margin: 2px 0; }
  .item { text-align: start; margin-bottom: 3px; }
  .item-name { font-weight: bold; }
  .item-serial { font-size: 10px; color: #555; }
  .item-row { display: flex; justify-content: space-between; color: #333; }
  .totals-row { display: flex; justify-content: space-between; font-size: 11.5px; padding: 1px 0; }
  .grand-total { display: flex; justify-content: space-between; font-weight: bold; font-size: 15px; margin-top: 4px; }
  .qr { margin-top: 8px; }
  .thanks { margin-top: 10px; font-size: 11px; font-weight: bold; }
  .invoice-barcode { margin: 4px 0; max-width: 100%; max-height: 15mm; }
</style>
</head>
<body>
  <div class="receipt">
    ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
    <h1>${escapeHtml(store.name)}</h1>
    ${store.address ? `<p class="store-meta">${escapeHtml(store.address)}</p>` : ''}
    ${store.phone ? `<p class="store-meta">${escapeHtml(store.phone)}</p>` : ''}
    <img class="invoice-barcode" src="${invoiceBarcode}" />
    <hr />
    ${statusBadge(invoice.status)}
    <div class="info-line"><span>رقم الفاتورة</span><span>${escapeHtml(invoice.number)}</span></div>
    <div class="info-line"><span>التاريخ</span><span>${escapeHtml(utcToLocal(invoice.createdAt))}</span></div>
    <div class="info-line"><span>العميل</span><span>${escapeHtml(invoice.customerName)}</span></div>
    <div class="info-line"><span>الكاشير</span><span>${escapeHtml(invoice.cashierName)}</span></div>
    ${orderTypeInfoLinesHtml(invoice)}
    <hr />
    ${linesHtml}
    <hr />
    <div class="totals-row"><span>الإجمالي الفرعي</span><span>${currency.format(invoice.subtotal)}</span></div>
    ${invoice.discountTotal > 0 ? `<div class="totals-row"><span>الخصم</span><span>-${currency.format(invoice.discountTotal)}</span></div>` : ''}
    ${invoice.taxTotal > 0 ? `<div class="totals-row"><span>${taxLabel(tax)}</span><span>${currency.format(invoice.taxTotal)}</span></div>` : ''}
    ${invoice.serviceChargeTotal > 0 ? `<div class="totals-row"><span>خدمة</span><span>${currency.format(invoice.serviceChargeTotal)}</span></div>` : ''}
    ${invoice.deliveryFee > 0 ? `<div class="totals-row"><span>رسوم التوصيل</span><span>${currency.format(invoice.deliveryFee)}</span></div>` : ''}
    <div class="grand-total"><span>الإجمالي</span><span>${currency.format(invoice.total)}</span></div>
    <div class="totals-row"><span>طريقة الدفع</span><span>${PAYMENT_METHOD_LABELS[invoice.paymentMethod] ?? invoice.paymentMethod}</span></div>
    ${paymentDetailsHtml(invoice, 'totals-row')}
    ${balanceLinesHtml(invoice)}
    ${loyaltyLinesHtml(invoice)}
    ${qr ? `<div class="qr"><img src="${qr}" width="100" height="100" /></div>` : ''}
    <div class="thanks">${escapeHtml(store.thankYouMessage)}</div>
  </div>
</body>
</html>`
}

/* ---------------------------- فاتورة رسمية (A4 / A5) ---------------------------- */

function buildFormalInvoiceHtml(
  invoice: InvoiceView,
  printSettings: PrintSettings,
  store: StoreSettings,
  tax: TaxSettings,
  qr: string | null,
  invoiceBarcode: string
): string {
  const rowsHtml = invoice.lines
    .map(
      (l, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(l.productName)}${l.serialNumber ? `<br/><span class="serial">S/N: ${escapeHtml(l.serialNumber)}</span>` : ''}${l.serviceAmount ? `<br/><span class="serial">مبلغ العملية: ${currency.format(l.serviceAmount)}</span>` : ''}</td>
        <td>${escapeHtml(l.barcode)}</td>
        <td>${l.qty}</td>
        <td>${currency.format(l.unitPrice)}</td>
        <td>${l.discount > 0 ? currency.format(l.discount) : '—'}</td>
        <td>${currency.format(l.total)}</td>
      </tr>`
    )
    .join('')

  const outstanding = invoice.total - invoice.paid

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  ${BASE_STYLE}
  @page { size: ${printSettings.paperSize}; margin: 14mm 12mm; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; color: #16211c; font-size: 13px; }
  .letterhead { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #146356; padding-bottom: 12px; margin-bottom: 16px; }
  .store-block { display: flex; gap: 12px; align-items: center; }
  .logo { max-width: 60px; max-height: 60px; }
  .store-name { font-size: 19px; font-weight: 800; margin: 0; }
  .store-meta { font-size: 11.5px; color: #555; margin: 2px 0 0; line-height: 1.5; }
  .invoice-title { text-align: end; }
  .invoice-title h2 { margin: 0; font-size: 20px; color: #146356; }
  .invoice-meta { margin-top: 6px; font-size: 12px; color: #444; }
  .invoice-meta div { margin-bottom: 2px; }

  .parties { display: flex; justify-content: space-between; margin-bottom: 16px; font-size: 12.5px; }
  .parties .box { background: #f4f6f2; border-radius: 8px; padding: 8px 14px; }
  .parties .label { color: #6b7280; font-size: 11px; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 12.5px; }
  th, td { border: 1px solid #d9ded7; padding: 7px 9px; text-align: center; }
  th { background: #eef0f6; font-size: 11.5px; }
  td:nth-child(2) { text-align: start; }
  .serial { font-size: 10.5px; color: #6b7280; }

  .totals-wrap { display: flex; justify-content: flex-end; margin-bottom: 20px; }
  .totals-box { width: 280px; font-size: 13px; }
  .totals-box .row { display: flex; justify-content: space-between; padding: 4px 0; }
  .totals-box .grand { border-top: 2px solid #146356; margin-top: 4px; padding-top: 6px; font-weight: 800; font-size: 17px; color: #146356; }
  .totals-box .due { color: #a23a2e; font-weight: bold; }

  .footer { display: flex; justify-content: space-between; align-items: flex-end; border-top: 1px dashed #c3cdc0; padding-top: 14px; }
  .thanks { font-size: 13px; font-weight: bold; }
  .qr { text-align: center; }
  .qr p { font-size: 10px; color: #777; margin: 4px 0 0; }
  .invoice-barcode { max-width: 170px; max-height: 18mm; margin-bottom: 4px; }
</style>
</head>
<body>
  <div class="letterhead">
    <div class="store-block">
      ${store.logoDataUrl ? `<img class="logo" src="${store.logoDataUrl}" />` : ''}
      <div>
        <p class="store-name">${escapeHtml(store.name)}</p>
        <p class="store-meta">
          ${store.address ? escapeHtml(store.address) + '<br/>' : ''}
          ${store.phone ? 'ت: ' + escapeHtml(store.phone) : ''}
          ${store.website ? ' — ' + escapeHtml(store.website) : ''}
        </p>
        ${tax.enabled && tax.taxNumber ? `<p class="store-meta">الرقم الضريبي: ${escapeHtml(tax.taxNumber)}</p>` : ''}
      </div>
    </div>
    <div class="invoice-title">
      <h2>${tax.eInvoiceEnabled ? 'فاتورة ضريبية' : 'فاتورة مبيعات'}</h2>
      <img class="invoice-barcode" src="${invoiceBarcode}" />
      ${statusBadge(invoice.status)}
      <div class="invoice-meta">
        <div>رقم الفاتورة: <b>${escapeHtml(invoice.number)}</b></div>
        <div>التاريخ: ${escapeHtml(utcToLocal(invoice.createdAt))}</div>
        <div>الكاشير: ${escapeHtml(invoice.cashierName)}</div>
      </div>
    </div>
  </div>

  <div class="parties">
    <div class="box">
      <div class="label">العميل</div>
      <div><b>${escapeHtml(invoice.customerName)}</b></div>
      ${invoice.orderType === 'delivery' && invoice.customerPhone ? `<div>${escapeHtml(invoice.customerPhone)}</div>` : ''}
      ${invoice.orderType === 'delivery' && invoice.deliveryAddress ? `<div>${escapeHtml(invoice.deliveryAddress)}</div>` : ''}
    </div>
    <div class="box">
      <div class="label">طريقة الدفع</div>
      <div><b>${PAYMENT_METHOD_LABELS[invoice.paymentMethod] ?? invoice.paymentMethod}</b></div>
    </div>
    ${invoice.orderType !== 'retail' ? `<div class="box">
      <div class="label">نوع الطلب</div>
      <div><b>${ORDER_TYPE_LABELS[invoice.orderType] ?? invoice.orderType}</b></div>
      ${invoice.orderType === 'dine_in' && invoice.tableName ? `<div>ترابيزة: ${escapeHtml(invoice.tableName)}</div>` : ''}
      ${invoice.orderType === 'dine_in' && invoice.captainName ? `<div>الكابتن: ${escapeHtml(invoice.captainName)}</div>` : ''}
      ${invoice.orderType === 'delivery' && invoice.deliveryDriverName ? `<div>السائق: ${escapeHtml(invoice.deliveryDriverName)}</div>` : ''}
    </div>` : ''}
  </div>

  <table>
    <thead>
      <tr>
        <th>م</th><th>الصنف</th><th>الباركود</th><th>الكمية</th><th>السعر</th><th>الخصم</th><th>الإجمالي</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="totals-wrap">
    <div class="totals-box">
      <div class="row"><span>الإجمالي الفرعي</span><span>${currency.format(invoice.subtotal)}</span></div>
      ${invoice.discountTotal > 0 ? `<div class="row"><span>الخصم</span><span>-${currency.format(invoice.discountTotal)}</span></div>` : ''}
      ${invoice.taxTotal > 0 ? `<div class="row"><span>${taxLabel(tax)}</span><span>${currency.format(invoice.taxTotal)}</span></div>` : ''}
      ${invoice.serviceChargeTotal > 0 ? `<div class="row"><span>خدمة</span><span>${currency.format(invoice.serviceChargeTotal)}</span></div>` : ''}
      ${invoice.deliveryFee > 0 ? `<div class="row"><span>رسوم التوصيل</span><span>${currency.format(invoice.deliveryFee)}</span></div>` : ''}
      <div class="row grand"><span>الإجمالي</span><span>${currency.format(invoice.total)}</span></div>
      <div class="row"><span>المدفوع</span><span>${currency.format(invoice.paid)}</span></div>
      ${outstanding > 0.01 ? `<div class="row due"><span>المتبقي</span><span>${currency.format(outstanding)}</span></div>` : ''}
      ${paymentDetailsHtml(invoice, 'row', false)}
      ${balanceRowsFormalHtml(invoice)}
      ${loyaltyRowsFormalHtml(invoice)}
    </div>
  </div>

  <div class="footer">
    <div class="thanks">${escapeHtml(store.thankYouMessage)}</div>
    ${qr ? `<div class="qr"><img src="${qr}" width="90" height="90" /><p>${escapeHtml(brandName())}</p></div>` : ''}
  </div>
</body>
</html>`
}

function buildLabelHtml(
  item: { barcode: string; name: string; price: number },
  img: string,
  settings: BarcodeLabelSettings
): string {
  return `<div class="label">
    ${settings.showName ? `<div class="name">${escapeHtml(item.name)}</div>` : ''}
    <img src="${img}" class="barcode-img" />
    ${settings.showBarcodeNumber ? `<div class="code">${escapeHtml(item.barcode)}</div>` : ''}
    ${settings.showPrice ? `<div class="price">${new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 }).format(item.price)}</div>` : ''}
  </div>`
}

function wrapLabelsHtml(labelsHtml: string, settings: BarcodeLabelSettings): string {
  const pageW = settings.orientation === 'vertical' ? settings.labelWidthMm : settings.labelHeightMm
  const pageH = settings.orientation === 'vertical' ? settings.labelHeightMm : settings.labelWidthMm
  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  /* مقاس صفحة صريح = مقاس الملصق الواحد + هوامش صفر: ضروري لطابعات الملصقات المخصصة زي Zebra ZD100.
     كل ملصق يبدأ في صفحة جديدة (page-break-after) عشان الطابعة تفهرس للملصق التالي صح. */
  @page { size: ${pageW}mm ${pageH}mm; margin: 0; }
  html, body { margin: 0; padding: 0; font-family: Tahoma, Arial, sans-serif; }
  .label {
    width: ${pageW}mm;
    height: ${pageH}mm;
    box-sizing: border-box;
    padding: 1mm;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    overflow: hidden;
    page-break-inside: avoid;
    page-break-after: always;
  }
  .label:last-child { page-break-after: auto; }
  .name { font-size: 8px; font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .barcode-img { max-width: 100%; max-height: 60%; }
  .code { font-size: 7px; }
  .price { font-size: 9px; font-weight: bold; }
</style>
</head>
<body>${labelsHtml}</body>
</html>`
}

/* ---------------------------- إيصال حراري بشكل «مستند» (ويب — receipt_style = document) ---------------------------- */

interface DocReceiptData {
  title?: string
  number: string
  userName: string
  statusLabel: string
  date: string
  customerName: string
  customerAddress: string | null
  lines: { name: string; qty: number; unitPrice: number; value: number; discount: number; extra?: string }[]
  gross: number
  discountTotal: number
  extras: { label: string; value: number }[]
  net: number
  netLabel: string
  balanceBefore: number | null
  balanceAfter: number | null
  extraHtml?: string
  qr?: string | null
}

const docNum = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const docQty = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })
const docPlain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function invoiceToDocReceipt(invoice: InvoiceView, tax: TaxSettings, qr: string | null): DocReceiptData {
  const gross = invoice.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0)
  const lineDiscounts = invoice.lines.reduce((s, l) => s + (l.discount || 0), 0)
  const discountTotal = lineDiscounts + invoice.discountTotal
  const extras: { label: string; value: number }[] = []
  if (invoice.taxTotal > 0) extras.push({ label: taxLabel(tax), value: invoice.taxTotal })
  if (invoice.serviceChargeTotal > 0) extras.push({ label: 'خدمة', value: invoice.serviceChargeTotal })
  if (invoice.deliveryFee > 0) extras.push({ label: 'رسوم التوصيل', value: invoice.deliveryFee })
  const other = invoice.total - (gross - discountTotal + extras.reduce((s, e) => s + e.value, 0))
  if (Math.abs(other) > 0.005) extras.push({ label: other < 0 ? 'استبدال نقاط / تسوية' : 'تسوية', value: other })
  const current = invoice.customerCurrentBalance ?? null
  const outstanding = hasCreditPart(invoice.paymentMethod) ? Math.max(0, invoice.total - invoice.paid) : 0
  const status =
    invoice.status === 'returned' ? 'مرتجعة بالكامل' : invoice.status === 'partial_return' ? 'تم ترحيله (مرتجع جزئي)' : 'تم ترحيله'
  return {
    number: invoice.number,
    userName: invoice.cashierName,
    statusLabel: status,
    date: utcToLocal(invoice.createdAt),
    customerName: invoice.customerName,
    customerAddress: invoice.customerAddress ?? null,
    lines: invoice.lines.map((l) => ({
      name: l.productName,
      qty: l.qty,
      unitPrice: l.unitPrice,
      value: l.qty * l.unitPrice,
      discount: l.discount || 0,
      extra: l.serialNumber ? `S/N: ${l.serialNumber}` : undefined
    })),
    gross,
    discountTotal,
    extras,
    net: invoice.total,
    netLabel: 'صافي الفاتورة',
    balanceBefore: current != null ? current - outstanding : null,
    balanceAfter: current,
    extraHtml: paymentDetailsHtml(invoice, 'totals-row') + orderTypeInfoLinesHtml(invoice),
    qr
  }
}

export function buildDocumentReceiptHtml(d: DocReceiptData, printSettings: PrintSettings, store: StoreSettings, ink: ReceiptInk = 'heavy'): string {
  const { widthMm, contentWidthMm, offsetMm } = thermalCalibration(printSettings)
  const narrow = widthMm < 70
  const linesHtml = d.lines
    .map(
      (l) => `
      <div class="item">
        <div class="item-name">${escapeHtml(l.name)}</div>
        ${l.extra ? `<div class="item-extra">${escapeHtml(l.extra)}</div>` : ''}
        <div class="cols">
          <span class="c-qty"><b class="shade">${docQty.format(l.qty)}</b></span>
          <span class="c-price">${docPlain.format(l.unitPrice)}</span>
          <span class="c-val">${docPlain.format(l.value)}</span>
          <span class="c-disc">${docPlain.format(l.discount)}</span>
        </div>
      </div>`
    )
    .join('')
  const row = (label: string, value: string, shade = false): string =>
    `<div class="t-row"><span class="t-label">${label} :</span><span class="t-val${shade ? ' shade big' : ''}">${value}</span></div>`
  const phones = (store.phone ?? '')
    .split(/[\n,،;/|]+|\s+-\s+/)
    .map((p) => p.trim())
    .filter(Boolean)

  return `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @page { size: ${widthMm}mm auto; margin: 0; }
  * { color: #000 !important; -webkit-text-stroke: ${INK_STROKE_PX[ink]}px #000; }
  body { line-height: 1.7; }
  body { font-family: Tahoma, Arial, sans-serif; margin: 0; padding: 0; color: #000; font-size: ${narrow ? 10.5 : 12}px; }
  .receipt { width: ${contentWidthMm}mm; margin-left: ${offsetMm}mm; margin-right: auto; padding-left: ${narrow ? 4 : 6}mm; padding-right: 1.5mm; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 4px; }
  .fields { flex: 1; min-width: 0; }
  .f-row { display: flex; gap: 4px; margin: 4px 0; }
  .f-label { white-space: nowrap; }
  .f-val { font-weight: normal; word-break: break-word; }
  .brand { text-align: center; max-width: 38%; }
  .brand img { max-width: 100%; max-height: 16mm; }
  .brand .b-name { font-weight: bold; font-size: ${narrow ? 11 : 13}px; }
  .doc-title { text-align: center; font-weight: bold; font-size: ${narrow ? 13 : 15}px; border: 1.5px solid #000; padding: 2px 0; margin: 3px 0; }
  .line { border-top: 1.5px solid #000; margin: 4px 0; }
  .cols { display: flex; align-items: center; }
  .c-qty { width: 28%; text-align: start; }
  .c-price { width: 22%; text-align: center; }
  .c-val { width: 28%; text-align: center; }
  .c-disc { width: 22%; text-align: end; }
  .th { font-size: ${narrow ? 9.5 : 11}px; font-weight: normal; }
  .item { margin: 9px 0; }
  .item-name { font-weight: normal; }
  .item-extra { font-size: 10px; }
  .shade { background: #c8c8c8; padding: 0 6px; display: inline-block; }
  .c-qty .shade { font-size: ${narrow ? 14 : 17}px; min-width: 60%; text-align: center; }
  .t-row { display: flex; justify-content: space-between; align-items: center; margin: 5px 0; font-size: ${narrow ? 11.5 : 13.5}px; }
  .t-label { font-weight: normal; }
  .t-val { direction: ltr; }
  .t-val.big { font-size: ${narrow ? 15 : 18}px; font-weight: bold; }
  .totals-row, .info-line { display: flex; justify-content: space-between; font-size: 11px; margin: 1.5px 0; }
  .foot { text-align: center; margin-top: 8px; font-size: ${narrow ? 11 : 12.5}px; }
  .foot .f-name { font-weight: normal; }
  .foot .f-last { font-size: ${narrow ? 14 : 17}px; font-weight: bold; }
  .qr { text-align: center; margin-top: 6px; }
</style>
</head>
<body>
  <div class="receipt">
    ${d.title ? `<div class="doc-title">${escapeHtml(d.title)}</div>` : ''}
    <div class="head">
      <div class="fields">
        <div class="f-row"><span class="f-label">رقم المستند :</span><span class="f-val">${escapeHtml(d.number)}</span></div>
        <div class="f-row"><span class="f-label">المستخدم :</span><span class="f-val">${escapeHtml(d.userName)}</span></div>
        <div class="f-row"><span class="f-label">الحالة :</span><span class="f-val">${escapeHtml(d.statusLabel)}</span></div>
        <div class="f-row"><span class="f-label">تاريخ المستند :</span><span class="f-val">${escapeHtml(d.date)}</span></div>
      </div>
      <div class="brand">
        ${printSettings.showLogo !== false && store.logoDataUrl ? `<img src="${store.logoDataUrl}" />` : ''}
        <div class="b-name">${escapeHtml(store.name)}</div>
      </div>
    </div>
    <div class="f-row"><span class="f-label">العميل :</span><span class="f-val">${escapeHtml(d.customerName)}</span></div>
    <div class="f-row"><span class="f-label">العنوان :</span><span class="f-val">${escapeHtml(d.customerAddress ?? '')}</span></div>
    <div class="line"></div>
    <div class="cols th"><span class="c-qty">الكمية</span><span class="c-price">السعر</span><span class="c-val">القيمة</span><span class="c-disc">خصم قيمة</span></div>
    <div class="line"></div>
    ${linesHtml}
    <div class="line"></div>
    ${row('الإجمالي', docNum.format(d.gross))}
    ${row('إجمالي الخصم', docNum.format(d.discountTotal))}
    ${d.extras.map((e) => row(e.label, docNum.format(e.value))).join('')}
    ${row(d.netLabel, docNum.format(d.net), true)}
    ${d.balanceBefore != null && d.balanceAfter != null ? row('رصيد العميل السابق', docNum.format(d.balanceBefore)) + row('إجمالي رصيد العميل', docNum.format(d.balanceAfter), true) : ''}
    ${d.extraHtml ?? ''}
    ${d.qr ? `<div class="qr"><img src="${d.qr}" width="100" height="100" /></div>` : ''}
    <div class="foot">
      <div class="f-name">${escapeHtml(store.name)}</div>
      ${store.address ? `<div>${escapeHtml(store.address)}</div>` : ''}
      ${phones.map((p, i) => `<div class="${i === phones.length - 1 && phones.length > 1 ? 'f-last' : ''}">${escapeHtml(p)}</div>`).join('')}
      ${store.thankYouMessage ? `<div>${escapeHtml(store.thankYouMessage)}</div>` : ''}
    </div>
  </div>
</body>
</html>`
}

async function emitDocumentReceipt(d: DocReceiptData, kind: string, title: string, preview: boolean, copies = 1): Promise<PrintResult> {
  const [printSettings, storeSettings, posUi] = await Promise.all([getPrintSettings(), getStoreSettings(), getPosUiSettings()])
  // المستند ده حراري بس — لو إعداد الورق A4/A5 بنطبعه بعرض 80مم
  const thermalSettings: PrintSettings = thermalWidthMm(printSettings.paperSize) ? printSettings : { ...printSettings, paperSize: '80mm' }
  const html = buildDocumentReceiptHtml(d, thermalSettings, storeSettings, posUi.receiptInk)
  if (preview) {
    await openPreviewWindow(kind, title, html)
    return { ok: true }
  }
  return printHtml(html, { ...thermalSettings, copies: clampPrintCopies(copies) }, thermalWidthMm(thermalSettings.paperSize))
}

/** فاتورة «غير مرحّلة» (محفوظة بدون ترحيل) بتصميم المستند — مابتأثرش على المخزون ولا الرصيد */
async function printUnpostedDocument(
  held: NonNullable<Awaited<ReturnType<typeof getHeldInvoice>>>,
  taxSettings: TaxSettings,
  preview: boolean,
  copies = 1
): Promise<PrintResult> {
  const lines = held.payload.lines.map((l) => ({
    name: l.name,
    qty: l.qty,
    unitPrice: l.unitPrice,
    value: l.qty * l.unitPrice,
    discount: l.discount || 0
  }))
  const gross = lines.reduce((s, l) => s + l.value, 0)
  const itemsDiscount = lines.reduce((s, l) => s + l.discount, 0)
  const afterItems = gross - itemsDiscount
  const orderDiscount = Math.min(
    afterItems,
    held.payload.discountType === 'percent' ? afterItems * (held.payload.discountValue / 100) : held.payload.discountValue
  )
  const preTax = Math.max(0, afterItems - orderDiscount)
  const tax = taxSettings.enabled ? preTax * (taxSettings.rate / 100) : 0
  const net = preTax + tax
  let customerName = held.customerLabel || 'عميل نقدي'
  let customerAddress: string | null = null
  let balanceBefore: number | null = null
  if (held.payload.customerId != null) {
    const rs = await getDb().execute({ sql: 'SELECT name, address, balance FROM customers WHERE id = ?', args: [held.payload.customerId] })
    const c = rs.rows[0] as any
    if (c) {
      customerName = c.name
      customerAddress = c.address ?? null
      balanceBefore = Number(c.balance)
    }
  }
  return emitDocumentReceipt(
    {
      number: String(held.id),
      userName: held.userName ?? '',
      statusLabel: 'لم يتم الترحيل',
      date: utcToLocal(held.createdAt),
      customerName,
      customerAddress,
      lines,
      gross,
      discountTotal: itemsDiscount + orderDiscount,
      extras: tax > 0 ? [{ label: taxLabel(taxSettings), value: tax }] : [],
      net,
      netLabel: 'صافي الفاتورة',
      balanceBefore,
      balanceAfter: balanceBefore != null ? balanceBefore + net : null,
      extraHtml: unpostedPaymentHtml(held.payload.payment, net)
    },
    'orderCheck',
    'معاينة فاتورة غير مرحّلة',
    preview,
    copies
  )
}

/** اختيارات شاشة الدفع المحفوظة مع الفاتورة غير المرحّلة (طريقة الدفع/المدفوع/الباقي) */
function unpostedPaymentHtml(payment: HeldPaymentInfo | undefined, net: number): string {
  if (!payment) return ''
  const labels: Record<string, string> = {
    cash: 'نقدًا',
    credit: 'آجل',
    card: 'بنكي',
    wallet: 'محفظة',
    mixed: 'تقسيم الدفع',
    vodafone_cash: 'فودافون كاش',
    instapay: 'InstaPay'
  }
  const line = (label: string, value: string): string =>
    `<div class="info-line"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`
  let html = line('طريقة الدفع', labels[payment.method] ?? payment.method)
  if (payment.method === 'cash') {
    const received = Number(payment.received) || 0
    if (received > net + 0.001) html += line('المستلم', docNum.format(received)) + line('الباقي للعميل', docNum.format(received - net))
  } else if (payment.method === 'mixed') {
    let paidSum = 0
    for (const r of payment.splitRows ?? []) {
      const amount = Number(r.amount) || 0
      if (amount <= 0) continue
      paidSum += amount
      html += line(labels[r.method] ?? r.method, docNum.format(amount))
    }
    if (net - paidSum > 0.01) html += line('الباقي آجل', docNum.format(net - paidSum))
  }
  if ((payment.method === 'credit' || payment.method === 'mixed') && payment.dueDate) html += line('تاريخ الاستحقاق', payment.dueDate)
  return html
}

/** طباعة/معاينة مرتجع مبيعات بدون فاتورة */
export async function printDirectReturn(id: number, preview = false): Promise<PrintResult> {
  const r = await getDirectReturn(id)
  if (!r) return { ok: false, error: 'المرتجع غير موجود' }
  const after = r.balanceBefore != null ? r.balanceBefore - (r.refundMethod === 'credit' ? r.amount : 0) : null
  return emitDocumentReceipt(
    {
      title: 'مرتجع مبيعات',
      number: r.number,
      userName: r.userName,
      statusLabel: r.refundMethod === 'credit' ? 'خصم من رصيد العميل' : 'رد نقدي',
      date: utcToLocal(r.createdAt),
      customerName: r.customerName,
      customerAddress: r.customerAddress,
      lines: r.lines.map((l) => ({ name: l.productName, qty: l.qty, unitPrice: l.unitPrice, value: l.amount, discount: 0 })),
      gross: r.amount,
      discountTotal: 0,
      extras: [],
      net: r.amount,
      netLabel: 'صافي المرتجع',
      balanceBefore: r.isWalkIn ? null : r.balanceBefore,
      balanceAfter: r.isWalkIn ? null : after,
      extraHtml: r.note ? `<div class="info-line"><span>ملاحظات</span><span>${escapeHtml(r.note)}</span></div>` : ''
    },
    'receipt',
    'معاينة المرتجع',
    preview
  )
}

/** كشف حساب عميل للطباعة (A4) — بيرجع HTML والمتصفح بيفتحه ويشغّل نافذة الطباعة */
export async function buildCustomerStatementHtml(
  customerId: number,
  filter: { from?: string; to?: string } = {}
): Promise<{ ok: boolean; html?: string; error?: string }> {
  const [ledger, store] = await Promise.all([getCustomerLedger(customerId, filter), getStoreSettings()])
  const n = (v: number): string => docNum.format(v)
  const rows = ledger.entries
    .map(
      (e) =>
        `<tr><td class="d">${escapeHtml(utcToLocal(e.date))}</td><td>${escapeHtml(e.description)}</td><td class="n">${e.debit ? n(e.debit) : ''}</td><td class="n">${e.credit ? n(e.credit) : ''}</td><td class="n b">${n(e.balance ?? 0)}</td></tr>`
    )
    .join('')
  const period =
    filter.from || filter.to
      ? `الفترة: ${filter.from ? 'من ' + escapeHtml(filter.from) : ''} ${filter.to ? 'إلى ' + escapeHtml(filter.to) : ''}`
      : 'كل الحركات'
  const closing = ledger.entries.length ? (ledger.entries[ledger.entries.length - 1].balance ?? 0) : (ledger.openingBalance ?? 0)
  const html = `<!doctype html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8" />
<title>كشف حساب — ${escapeHtml(ledger.customerName)}</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { font-family: Tahoma, Arial, sans-serif; color: #000; font-size: 12px; margin: 0; padding: 12px; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 10px; }
  .top img { max-height: 60px; max-width: 160px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 6px; text-align: center; }
  .meta { font-size: 12px; margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #555; padding: 4px 6px; text-align: start; }
  th { background: #e5e5e5; }
  td.n, th.n { text-align: end; white-space: nowrap; direction: ltr; }
  td.d { white-space: nowrap; }
  td.b { font-weight: bold; }
  tr.sum td { font-weight: bold; background: #f1f1f1; }
  .final { margin-top: 10px; font-size: 15px; font-weight: bold; text-align: end; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <div class="top">
    <div>
      <h1>${escapeHtml(store.name)}</h1>
      ${store.address ? `<div class="meta">${escapeHtml(store.address)}</div>` : ''}
      ${store.phone ? `<div class="meta">${escapeHtml(store.phone)}</div>` : ''}
    </div>
    ${store.logoDataUrl ? `<img src="${store.logoDataUrl}" />` : ''}
  </div>
  <h2>كشف حساب عميل</h2>
  <div class="meta"><b>العميل:</b> ${escapeHtml(ledger.customerName)}${ledger.customerPhone ? ' — ' + escapeHtml(ledger.customerPhone) : ''}</div>
  ${ledger.customerAddress ? `<div class="meta"><b>العنوان:</b> ${escapeHtml(ledger.customerAddress)}</div>` : ''}
  <div class="meta">${period} — تاريخ الطباعة: ${new Date().toLocaleString('ar-EG')}</div>
  <table>
    <thead><tr><th>التاريخ</th><th>البيان</th><th class="n">مدين</th><th class="n">دائن</th><th class="n">الرصيد</th></tr></thead>
    <tbody>
      <tr class="sum"><td></td><td>رصيد سابق</td><td class="n"></td><td class="n"></td><td class="n">${n(ledger.openingBalance ?? 0)}</td></tr>
      ${rows}
      <tr class="sum"><td></td><td>الإجمالي</td><td class="n">${n(ledger.totalDebit ?? 0)}</td><td class="n">${n(ledger.totalCredit ?? 0)}</td><td class="n">${n(closing)}</td></tr>
    </tbody>
  </table>
  <div class="final">الرصيد ${filter.to ? 'في نهاية الفترة' : 'الحالي'}: ${n(closing)}</div>
</body>
</html>`
  return { ok: true, html }
}
