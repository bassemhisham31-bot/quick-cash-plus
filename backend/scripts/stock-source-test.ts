/**
 * اختبار «الصنف بيتخصم من صنف رئيسي» (جركن ← زيت بالكيلو) وتقرير مبيعات الجراكن، على قاعدة مؤقتة من غير سيرفر HTTP.
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { adjustProductStock, createProduct, deleteProduct, getStockByWarehouse, listProducts, updateProduct } from '../src/main/services/catalog'
import { openDay } from '../src/main/services/cashSession'
import { checkout } from '../src/main/services/pos'
import { createDirectReturn } from '../src/main/services/directReturns'
import { createPurchaseInvoice } from '../src/main/services/purchases'
import { deleteInvoice, restoreInvoice } from '../src/main/services/invoices'
import { runReport } from '../src/main/services/reports'
import { getPosUiSettings, updatePosUiSettings } from '../src/main/services/settings'
import type { CheckoutInput, Product, ProductInput } from '../src/shared/types'

const DATA_DIR = join(process.cwd(), 'data', 'stock-source-test')
const DB_PATH = join(DATA_DIR, 'stock-source-test.sqlite')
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
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.0011
const scalar = async (sql: string, args: unknown[] = []): Promise<any> => ((await getDb().execute({ sql, args: args as any })).rows[0] as any)?.v

function productInput(over: Partial<ProductInput>): ProductInput {
  return {
    name: 'صنف', barcode: '', categoryId: null, unitId: null, vendorId: null, costPrice: 0, retailPrice: 0,
    wholesalePrice: 0, wholesale2Price: 0, packPrice: 0, openingQuantity: 0, reorderPoint: 0, warehouseId: 1,
    expiryDate: null, serialNumber: null, showInPos: true, serialTrackingEnabled: false, imageDataUrl: null, ...over
  }
}
function sale(over: Partial<CheckoutInput>): CheckoutInput {
  return { customerId: null, warehouseId: 1, lines: [], discountType: 'value', discountValue: 0, paymentMethod: 'cash', paid: 0, redeemPoints: 0, ...over }
}
function updateInput(p: Product, over: Record<string, unknown>): any {
  return {
    name: p.name, barcode: p.barcode, categoryId: p.categoryId, unitId: p.unitId, vendorId: p.vendorId, costPrice: p.costPrice,
    retailPrice: p.retailPrice, wholesalePrice: 0, wholesale2Price: 0, packPrice: 0, reorderPoint: p.reorderPoint, expiryDate: null,
    serialNumber: null, showInPos: true, serialTrackingEnabled: false, imageDataUrl: null, ...over
  }
}
async function throws(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn()
    return false
  } catch {
    return true
  }
}

async function main(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true })
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(DB_PATH + suffix)) rmSync(DB_PATH + suffix)
  await initDatabaseAtPath(DB_PATH)
  const warehouseId = Number(await scalar('SELECT id AS v FROM warehouses WHERE is_default = 1'))
  const adminId = Number(await scalar("SELECT id AS v FROM users WHERE username = 'admin'"))
  const qty = async (id: number): Promise<number> => Number((await scalar('SELECT quantity AS v FROM stock WHERE product_id = ? AND warehouse_id = ?', [id, warehouseId])) ?? 0)
  const get = async (id: number): Promise<Product> => (await listProducts('', warehouseId)).find((p) => p.id === id)!
  const line = (p: { id: number; name: string; barcode: string }, q: number, unitPrice: number) => ({ productId: p.id, name: p.name, barcode: p.barcode, unitPrice, qty: q, discount: 0 })
  await updatePosUiSettings({ ...(await getPosUiSettings()), allowNegativeStock: false })
  await openDay(adminId, 0)

  console.log('1) الربط')
  const main1 = await createProduct(productInput({ name: 'زيت أولين', costPrice: 60, retailPrice: 70, openingQuantity: 1000, warehouseId }))
  const j18 = await createProduct(productInput({ name: 'جركن 18', retailPrice: 1250, openingQuantity: 4, warehouseId }))
  const j17 = await createProduct(productInput({ name: 'جركن 17', retailPrice: 1170, warehouseId, openingQuantity: 50, stockSourceId: main1.id, stockSourceQty: 17 }))
  assert(near(await qty(main1.id), 1000) && near(await qty(j17.id), 0), 'صنف جديد مربوط: رصيد أول المدة بيتجاهل')
  await updateProduct(j18.id, updateInput(j18, { stockSourceId: main1.id, stockSourceQty: 18 }))
  assert(near(await qty(j18.id), 0) && near(await qty(main1.id), 1000), 'ربط صنف قديم: رصيده اتصفّر من غير ما يمس الرئيسي')
  const v = await get(j18.id)
  assert(v.stockSourceId === main1.id && v.stockSourceQty === 18 && v.quantity === 55 && near(v.costPrice, 1080), 'المتاح 55 جركن والتكلفة 1080')
  await updateProduct(j18.id, updateInput(v, {}))
  assert((await get(j18.id)).stockSourceId === main1.id, 'تعديل من غير الحقل بيسيب الربط')
  const byWh = await getStockByWarehouse([j18.id, main1.id])
  assert(byWh.find((r) => r.productId === j18.id)?.quantity === 55 && byWh.find((r) => r.productId === main1.id)?.quantity === 1000, 'رصيد المخازن للمربوط من الرئيسي')

  console.log('\n2) البيع والمرتجع والمسح')
  const r1 = await checkout(sale({ warehouseId, lines: [line(j18, 2, 1250), line(j17, 1, 1170)], paid: 3670 }), adminId)
  assert(r1.ok === true, `البيع نجح (${r1.error ?? ''})`)
  assert(near(await qty(main1.id), 947) && near(await qty(j18.id), 0) && near(await qty(j17.id), 0), 'الرئيسي 1000 − 36 − 17 = 947')
  assert(near(Number(await scalar('SELECT cost_price AS v FROM sales_items WHERE invoice_id = ? AND product_id = ?', [r1.invoiceId, j18.id])), 1080), 'تكلفة الجركن على الفاتورة 1080')
  assert(near(Number(await scalar("SELECT SUM(qty) AS v FROM stock_movements WHERE product_id = ? AND ref_type = 'sales_invoice'", [main1.id])), -53), 'حركة مخزون للرئيسي −53')

  await deleteInvoice(r1.invoiceId!, adminId)
  assert(near(await qty(main1.id), 1000), 'مسح الفاتورة رجّع 53 للرئيسي')
  await restoreInvoice(r1.invoiceId!, adminId)
  assert(near(await qty(main1.id), 947), 'استعادة الفاتورة خصمت تاني')

  await createDirectReturn({ customerId: null, warehouseId, refundMethod: 'cash', lines: [{ productId: j18.id, qty: 1, unitPrice: 1250 }] } as any, adminId)
  assert(near(await qty(main1.id), 965), 'مرتجع جركن 18 رجّع 18 كيلو')

  const big = await checkout(sale({ warehouseId, lines: [line(j18, 30, 1250), line(j17, 27, 1170)], paid: 69090 }), adminId)
  assert(big.ok === false && near(await qty(main1.id), 965), 'الكمية المجمّعة (999) أكبر من الرئيسي → مرفوض')
  const mix = await checkout(sale({ warehouseId, lines: [line(j18, 50, 1250), line(main1, 100, 70)], paid: 69500 }), adminId)
  assert(mix.ok === false && near(await qty(main1.id), 965), 'جركن + بيع مباشر أكبر من الرئيسي → مرفوض')
  const ok2 = await checkout(sale({ warehouseId, lines: [line(main1, 5, 70)], paid: 350 }), adminId)
  assert(ok2.ok === true && near(await qty(main1.id), 960), 'بيع كيلو مباشر 960')

  console.log('\n3) الحماية')
  assert(await throws(() => adjustProductStock(j18.id, warehouseId, 'set', 5, adminId)), 'مايتعدّلش رصيد المربوط')
  assert(await throws(() => deleteProduct(main1.id)), 'مايتمسحش الرئيسي وفيه مربوطين')
  assert(await throws(() => updateProduct(main1.id, updateInput(main1, { stockSourceId: j18.id, stockSourceQty: 2 }))), 'مافيش ربط دائري')

  console.log('\n4) التقرير')
  const rep = await runReport('sub_items_sales', { dateFrom: '', dateTo: '', warehouseId: null })
  const row = (item: string): any => rep.rows.find((r: any) => r.item === item)
  assert(row('جركن 18').soldQty === 2 && row('جركن 18').returnedQty === 1 && row('جركن 18').netQty === 1 && near(row('جركن 18').netKg, 18) && near(row('جركن 18').amount, 1250), 'جركن 18: بيع 2 − مرتجع 1')
  assert(row('جركن 17').netQty === 1 && near(row('جركن 17').netKg, 17), 'جركن 17: 1')
  assert(near(row('إجمالي زيت أولين').netKg, 40) && near(Number(rep.totals!.netKg), 40), 'الإجمالي 18 + 17 + 5 = 40 كيلو')

  console.log('\n5) أول حركة على مربوط مالوش سطر رصيد في المخزن (إصلاح 090)')
  const dropRow = () => getDb().execute({ sql: 'DELETE FROM stock WHERE product_id = ?', args: [j18.id] })
  const rows = async (): Promise<number> => Number(await scalar('SELECT COUNT(*) AS v FROM stock WHERE product_id = ?', [j18.id]))
  await dropRow()
  const first = await checkout(sale({ warehouseId, lines: [line(j18, 2, 1250)], paid: 2500 }), adminId)
  assert(first.ok === true && near(await qty(main1.id), 924) && near(await qty(j18.id), 0) && (await rows()) === 1, 'أول بيع خصم 36 من الرئيسي (960 → 924)')
  await checkout(sale({ warehouseId, lines: [line(j18, 1, 1250)], paid: 1250 }), adminId)
  assert(near(await qty(main1.id), 906) && near(await qty(j18.id), 0), 'تاني بيع خصم 18 مرة واحدة بس')
  await dropRow()
  await createDirectReturn({ customerId: null, warehouseId, refundMethod: 'cash', lines: [{ productId: j18.id, qty: 1, unitPrice: 1250 }] } as any, adminId)
  assert(near(await qty(main1.id), 924) && near(await qty(j18.id), 0), 'أول مرتجع رجّع 18 للرئيسي')
  await dropRow()
  const bought = await createPurchaseInvoice({ vendorId: null, warehouseId, lines: [{ productId: j18.id, name: j18.name, barcode: '', qty: 3, purchasePrice: 1080 }], paymentMethod: 'cash', paid: 3240, note: '', dueDate: null } as any, adminId)
  assert(bought.ok === true && near(await qty(main1.id), 978) && near(await qty(j18.id), 0), 'أول شراء زوّد 54 على الرئيسي')

  console.log(`\nنجح ${passed} / فشل ${failed}`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
