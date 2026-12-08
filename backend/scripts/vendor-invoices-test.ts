/**
 * اختبار «فواتير المورد بالأصناف» في تقرير الموردين (وتصديره)، على قاعدة مؤقتة من غير سيرفر HTTP.
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import ExcelJS from 'exceljs'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createProduct } from '../src/main/services/catalog'
import { createPurchaseInvoice, returnPurchaseLines } from '../src/main/services/purchases'
import { createVendor } from '../src/main/services/vendors'
import { runReport } from '../src/main/services/reports'
import { exportReportToExcel, exportReportToPdf } from '../src/main/services/exportReport'
import type { ProductInput, PurchaseLineInput } from '../src/shared/types'

const DATA_DIR = join(process.cwd(), 'data', 'vendor-invoices-test')
const DB_PATH = join(DATA_DIR, 'vendor-invoices-test.sqlite')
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

async function product(name: string): Promise<number> {
  const input: ProductInput = {
    name, barcode: '', categoryId: null, unitId: null, vendorId: null, costPrice: 0, retailPrice: 0,
    wholesalePrice: 0, wholesale2Price: 0, packPrice: 0, openingQuantity: 0, reorderPoint: 0, warehouseId: 1,
    expiryDate: null, serialNumber: null, showInPos: true, serialTrackingEnabled: false, imageDataUrl: null
  }
  await createProduct(input)
  const rs = await getDb().execute({ sql: 'SELECT id FROM products WHERE name = ?', args: [name] })
  return Number((rs.rows[0] as any).id)
}

async function vendor(name: string): Promise<number> {
  await createVendor({ name, phone: '', address: '', notes: '' } as any)
  const rs = await getDb().execute({ sql: 'SELECT id FROM vendors WHERE name = ?', args: [name] })
  return Number((rs.rows[0] as any).id)
}

const line = (productId: number, name: string, qty: number, purchasePrice: number): PurchaseLineInput => ({ productId, name, barcode: '', qty, purchasePrice })

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(DB_PATH)

  const rice = await product('رز')
  const sugar = await product('سكر')
  const v1 = await vendor('مورد أ / فرع [1]')
  const v2 = await vendor('مورد ب')

  const buy = (vendorId: number, lines: PurchaseLineInput[]) =>
    createPurchaseInvoice({ vendorId, warehouseId: 1, lines, paymentMethod: 'credit', paid: 0, note: '', dueDate: '2030-01-01' }, 1)
  const a = await buy(v1, [line(rice, 'رز', 10, 30), line(sugar, 'سكر', 2.5, 20)])
  const b = await buy(v1, [line(rice, 'رز', 4, 31)])
  await buy(v2, [line(sugar, 'سكر', 100, 19)])
  assert(a.ok === true && b.ok === true, 'تسجيل فواتير الشراء')

  const item = await getDb().execute({ sql: "SELECT id FROM purchase_items WHERE purchase_invoice_id = ? AND product_name = 'رز'", args: [a.purchaseId!] })
  await returnPurchaseLines(a.purchaseId!, [{ purchaseItemId: Number((item.rows[0] as any).id), qty: 3 }], 1)

  const filter = { dateFrom: '', dateTo: '', warehouseId: null }
  const summary = await runReport('vendors_report', filter)
  assert(summary.rows.length === 2 && summary.columns[0].key === 'name', 'من غير اختيار مورد: الملخص زي ما هو')

  const rep = await runReport('vendors_report', { ...filter, partyId: v1 })
  const items = rep.rows.filter((r) => !r._subtotal)
  const subs = rep.rows.filter((r) => r._subtotal)
  assert(items.length === 3 && subs.length === 2, 'فاتورتين بتلات سطور للمورد المختار بس')
  assert(items[0].number === b.number && items[1].number === a.number, 'الأحدث فوق')
  assert(items[1].product === 'رز' && items[1].qty === 10 && items[1].returnedQty === 3, 'كمية الصنف ومرتجعه')
  assert(items[2].product === 'سكر' && items[2].qty === 2.5 && items[2].returnedQty === '', 'كمية كسرية من غير مرتجع')
  assert(subs[0].total === 124 && subs[1].total === 350, 'إجمالي كل فاتورة')
  assert(rep.totals?.total === 474, 'الإجمالي العام')

  const old = await runReport('vendors_report', { ...filter, partyId: v1, dateTo: '2000-01-01' })
  assert(old.rows.length === 0, 'فلتر التاريخ')

  const xlsx = await exportReportToExcel(rep)
  assert(xlsx.ok === true, 'تصدير Excel باسم مورد فيه رموز ممنوعة في اسم الشيت')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(xlsx.dataBase64 ?? '', 'base64') as any)
  assert(wb.worksheets[0].rowCount === 1 + rep.rows.length + 1, 'عدد صفوف ملف Excel')
  const pdf = await exportReportToPdf(rep)
  assert((pdf.html ?? '').split('class="totals"').length - 1 === 3, 'سطور الإجمالي مميزة في PDF')

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
