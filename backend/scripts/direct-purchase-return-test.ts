/**
 * اختبار «مرتجع مشتريات بدون فاتورة»: رصيد المورد، المخزون، كشف الحساب، القائمة، التقرير، القيود، على قاعدة مؤقتة.
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createProduct } from '../src/main/services/catalog'
import { createPurchaseInvoice, listPurchaseReturns, returnPurchaseLines } from '../src/main/services/purchases'
import { createDirectPurchaseReturn } from '../src/main/services/directPurchaseReturns'
import { createVendor, getVendorStatement } from '../src/main/services/vendors'
import { runAccountingReport } from '../src/main/services/accountingReports'
import { buildLedger } from '../src/main/services/ledger'
import { resetVendors } from '../src/main/services/dataReset'
import type { ProductInput } from '../src/shared/types'

const DATA_DIR = join(process.cwd(), 'data', 'direct-purchase-return-test')
const DB_PATH = join(DATA_DIR, 'test.sqlite')
process.env.QCP_DATA_DIR = DATA_DIR

let passed = 0
let failed = 0
function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++
    console.log(`  ✅ ${msg}`)
  } else {
    failed++
    console.error(`  ❌ ${msg}`)
  }
}

const one = async (sql: string, args: any[] = []): Promise<any> => (await getDb().execute({ sql, args })).rows[0]

async function product(name: string): Promise<number> {
  const input: ProductInput = {
    name, barcode: '', categoryId: null, unitId: null, vendorId: null, costPrice: 0, retailPrice: 0,
    wholesalePrice: 0, wholesale2Price: 0, packPrice: 0, openingQuantity: 0, reorderPoint: 0, warehouseId: 1,
    expiryDate: null, serialNumber: null, showInPos: true, serialTrackingEnabled: false, imageDataUrl: null
  }
  await createProduct(input)
  return Number((await one('SELECT id FROM products WHERE name = ?', [name])).id)
}

const stock = async (id: number): Promise<number> =>
  Number((await one('SELECT quantity FROM stock WHERE product_id = ? AND warehouse_id = 1', [id]))?.quantity ?? 0)
const balance = async (id: number): Promise<number> => Number((await one('SELECT balance FROM vendors WHERE id = ?', [id])).balance)

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(DB_PATH)
  await getDb().execute('UPDATE pos_ui_settings SET allow_negative_stock = 0')

  const kilo = await product('زيت كيلو')
  const can = await product('جركن 18')
  const rice = await product('رز')
  await createVendor({ name: 'مورد أ', phone: '', address: '', notes: '' } as any)
  const vendorId = Number((await one("SELECT id FROM vendors WHERE name = 'مورد أ'")).id)

  const buy = await createPurchaseInvoice(
    { vendorId, warehouseId: 1, lines: [{ productId: rice, name: 'رز', barcode: '', qty: 10, purchasePrice: 30 }, { productId: kilo, name: 'زيت كيلو', barcode: '', qty: 100, purchasePrice: 50 }], paymentMethod: 'credit', paid: 0, note: '', dueDate: '2030-01-01' },
    1
  )
  assert(buy.ok === true && (await balance(vendorId)) === 5300, 'فاتورة شراء آجل')

  const res = await createDirectPurchaseReturn({ vendorId, warehouseId: 1, note: 'تالف', lines: [{ productId: rice, qty: 4, unitPrice: 31.5 }] }, 1)
  assert(res.ok === true && res.number === 'DPR-000001' && res.amount === 126, 'حفظ المرتجع')
  assert((await balance(vendorId)) === 5174, 'رصيد المورد قلّ بقيمة المرتجع')
  assert((await stock(rice)) === 6, 'المخزون قلّ')

  const short = await createDirectPurchaseReturn({ vendorId, warehouseId: 1, lines: [{ productId: rice, qty: 1, unitPrice: 30 }, { productId: rice, qty: 6, unitPrice: 30 }] }, 1)
  assert(short.ok === false && (await stock(rice)) === 6 && (await balance(vendorId)) === 5174, 'كمية أكبر من الرصيد مرفوضة وكله بيتلغي')
  const bad = await createDirectPurchaseReturn({ vendorId: 9999, warehouseId: 1, lines: [{ productId: rice, qty: 1, unitPrice: 30 }] }, 1)
  const zero = await createDirectPurchaseReturn({ vendorId, warehouseId: 1, lines: [{ productId: rice, qty: 1, unitPrice: 0 }] }, 1)
  assert(!bad.ok && !zero.ok, 'مورد غير موجود أو سعر صفر مرفوض')

  // صنف مربوط برئيسي ومالوش سطر رصيد: الخصم بيروح للرئيسي
  await getDb().execute({ sql: 'UPDATE products SET stock_source_id = ?, stock_source_qty = 18 WHERE id = ?', args: [kilo, can] })
  await getDb().execute({ sql: 'DELETE FROM stock WHERE product_id = ?', args: [can] })
  const jerry = await createDirectPurchaseReturn({ vendorId, warehouseId: 1, lines: [{ productId: can, qty: 2, unitPrice: 900 }] }, 1)
  assert(jerry.ok === true && (await stock(kilo)) === 64 && (await stock(can)) === 0, 'الجركن بيخصم 36 كيلو من الرئيسي')

  await getDb().execute('UPDATE pos_ui_settings SET allow_negative_stock = 1')
  const neg = await createDirectPurchaseReturn({ vendorId, warehouseId: 1, lines: [{ productId: rice, qty: 8, unitPrice: 10 }] }, 1)
  assert(neg.ok === true && (await stock(rice)) === -2, 'البيع بالسالب مفعّل: المرتجع مسموح')

  const st = await getVendorStatement(vendorId)
  const rets = st.entries.filter((e) => e.type === 'return')
  assert(rets.length === 3 && rets[0].credit === 126 && rets[0].description.includes('رز × 4'), 'كشف حساب المورد')
  assert(st.openingBalance === 0 && st.entries.at(-1)?.balance === st.balance, 'الرصيد الجاري مظبوط من غير رصيد سابق وهمي')

  const item = await one("SELECT id FROM purchase_items WHERE product_name = 'زيت كيلو'")
  await returnPurchaseLines(buy.purchaseId!, [{ purchaseItemId: Number(item.id), qty: 1 }], 1)
  const list = await listPurchaseReturns()
  assert(list.length === 4 && list.filter((r) => r.directReturnId).length === 3, 'القائمة فيها النوعين')
  assert(list.find((r) => r.invoiceNumber === 'DPR-000001')?.lines?.[0].qty === 4, 'تفاصيل الأصناف')
  assert(new Set(list.map((r) => r.id)).size === 4, 'مفاتيح الصفوف مش متكررة')

  const report = await runAccountingReport('purchase_returns', { dateFrom: '', dateTo: '' } as any)
  assert(report.rows.length === 4 && report.rows.filter((r) => r.kind === 'بدون فاتورة').length === 3, 'تقرير مرتجعات المشتريات')

  const journal = (await buildLedger()) as any
  const entries = (Array.isArray(journal) ? journal : journal.entries).filter((e: any) => String(e.ref).startsWith('DPR-'))
  assert(entries.length === 3, 'قيود المرتجعات في اليومية')

  const reset = await resetVendors(1)
  assert(reset.ok === true, 'مسح الموردين مايتعطلش بسبب المرتجعات')

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
