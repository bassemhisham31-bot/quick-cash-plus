/**
 * اختبار «تصحيح فاتورة اتسجلت آجل بالغلط وهي مدفوعة» من كشف حساب العميل (أدمن بس) — قاعدة مؤقتة من غير سيرفر HTTP.
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createProduct } from '../src/main/services/catalog'
import { createCustomer, getCustomerStatement, listCustomerOpenInvoices, listCustomers } from '../src/main/services/customers'
import { openDay } from '../src/main/services/cashSession'
import { checkout } from '../src/main/services/pos'
import { getInvoiceView } from '../src/main/services/invoices'
import { listTreasuries } from '../src/main/services/treasuries'
import { buildLedger } from '../src/main/services/ledger'
import { buildHandlerMap, MUTATING_CHANNELS } from '../src/main/handlers'
import { ACTOR_META_KEY, type ActorMeta } from '../src/shared/activityActor'
import type { CheckoutInput, ProductInput } from '../src/shared/types'

const DATA_DIR = join(process.cwd(), 'data', 'settle-invoice-test')
const DB_PATH = join(DATA_DIR, 'settle-invoice-test.sqlite')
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
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.011
const scalar = async (sql: string, args: unknown[] = []): Promise<any> => ((await getDb().execute({ sql, args: args as any })).rows[0] as any)?.v
async function errorOf(fn: () => unknown): Promise<string> {
  try {
    await fn()
    return ''
  } catch (err: any) {
    return String(err?.message ?? err)
  }
}
const actor = (userId: number): ActorMeta => ({ [ACTOR_META_KEY]: true, userId, username: 'u' })

function productInput(over: Partial<ProductInput>): ProductInput {
  return {
    name: 'صنف', barcode: '', categoryId: null, unitId: null, vendorId: null, costPrice: 0, retailPrice: 0,
    wholesalePrice: 0, wholesale2Price: 0, packPrice: 0, openingQuantity: 0, reorderPoint: 0, warehouseId: 1,
    expiryDate: null, serialNumber: null, showInPos: true, serialTrackingEnabled: false, imageDataUrl: null, ...over
  }
}
function sale(over: Partial<CheckoutInput>): CheckoutInput {
  return {
    customerId: null, warehouseId: 1, lines: [], discountType: 'value', discountValue: 0,
    paymentMethod: 'cash', paid: 0, redeemPoints: 0, ...over
  }
}

async function cashIn(): Promise<number> {
  const t = (await listTreasuries()).find((x: any) => x.kind === 'cash' || x.method === 'cash') as any
  return Number(t?.balance ?? 0)
}

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(DB_PATH)
  const db = getDb()
  const handlers = buildHandlerMap()
  const settle = handlers['customers:settleInvoice']
  const warehouseId = Number(await scalar('SELECT id AS v FROM warehouses WHERE is_default = 1'))
  const admin = Number(await scalar("SELECT id AS v FROM users WHERE username = 'admin'"))
  await db.execute("INSERT INTO users (username, password_hash, full_name, role) VALUES ('cash1', 'x', 'كاشير', 'cashier')")
  const cashier = Number(await scalar("SELECT id AS v FROM users WHERE username = 'cash1'"))

  const cust = await createCustomer({ name: 'عميل غلطة', phone: '', address: '', notes: '', openingBalance: 0, loyaltyEnabled: false })
  const item = await createProduct(productInput({ name: 'منتج', costPrice: 50, retailPrice: 100, openingQuantity: 20, warehouseId }))
  await openDay(admin, 0)
  const line = (qty: number, unitPrice: number) => ({ productId: item.id, name: item.name, barcode: item.barcode, unitPrice, qty, discount: 0 })

  console.log('1) تجهيز: فاتورة آجل (300) وفاتورة مقسّمة (كاش 50 + باقي آجل 100)')
  const a = await checkout(sale({ customerId: cust.id, warehouseId, lines: [line(3, 100)], paymentMethod: 'credit' }), admin)
  const b = await checkout(sale({ customerId: cust.id, warehouseId, lines: [line(1, 100), line(1, 50)], paymentMethod: 'mixed', payments: [{ method: 'cash', amount: 50 }] }), admin)
  assert(a.ok === true && b.ok === true, `البيعتين نجحوا ${a.error ?? ''} ${b.error ?? ''}`)
  assert(near(await scalar('SELECT balance AS v FROM customers WHERE id = ?', [cust.id]), 400), 'رصيد العميل 400')
  const open = await listCustomerOpenInvoices(cust.id)
  assert(open.length === 2 && open.some((o) => near(o.outstanding, 300)) && open.some((o) => near(o.outstanding, 100)), 'فاتورتين مفتوحتين بالمتبقي الصح')

  console.log('\n2) الصلاحيات والمدخلات')
  assert(MUTATING_CHANNELS.has('customers:settleInvoice'), 'القناة متسجلة كعملية تعديل (السيرفر بيضيف هوية المنفّذ)')
  assert((await errorOf(() => settle(a.invoiceId!, 'cash', actor(cashier)))).includes('للأدمن'), 'الكاشير مرفوض')
  assert((await errorOf(() => settle(a.invoiceId!, 'cash'))).includes('للأدمن'), 'من غير هوية مرفوض')
  assert((await errorOf(() => settle(a.invoiceId!, 'cash', actor(admin), actor(cashier)))).includes('للأدمن'), 'كاشير بيبعت هوية أدمن مزيفة مرفوض')
  assert((await errorOf(() => settle(a.invoiceId!, 'credit', actor(admin)))).includes('وسيلة دفع'), 'وسيلة «آجل» مرفوضة')
  assert((await errorOf(() => settle(999999, 'cash', actor(admin)))).includes('غير موجودة'), 'فاتورة مش موجودة مرفوضة')
  assert(near(await scalar('SELECT balance AS v FROM customers WHERE id = ?', [cust.id]), 400), 'الرفض ما غيّرش الرصيد')

  console.log('\n3) تصحيح الفاتورة الآجل الكاملة → نقدي')
  const cashBefore = await cashIn()
  const updated = (await settle(a.invoiceId!, 'cash', actor(admin))) as { balance: number }
  assert(near(updated.balance, 100), 'رصيد العميل نزل 300 (بقى 100)')
  const va = (await getInvoiceView(a.invoiceId!))!
  assert(va.paymentMethod === 'cash' && near(va.paid, 300), 'الفاتورة بقت نقدي ومدفوعة 300')
  assert(/تصحيح/.test(va.note ?? ''), 'ملاحظة التصحيح اتسجلت على الفاتورة للمراجعة')
  assert(near((await cashIn()) - cashBefore, 300), 'الخزينة النقدية زادت 300 (الفاتورة بقت مدفوعة نقدًا)')
  assert((await errorOf(() => settle(a.invoiceId!, 'cash', actor(admin)))).includes('مفيش عليها متبقي'), 'تصحيحها مرتين مرفوض')

  console.log('\n4) تصحيح المتبقي من الفاتورة المقسّمة → فودافون كاش')
  const updated2 = (await settle(b.invoiceId!, 'vodafone_cash', actor(admin))) as { balance: number }
  assert(near(updated2.balance, 0), 'رصيد العميل صفر')
  const vb = (await getInvoiceView(b.invoiceId!))!
  assert(vb.paymentMethod === 'mixed' && near(vb.paid, 150) && vb.payments.length === 2, 'الفاتورة المقسّمة بقت مدفوعة 150 وفيها جزئين')
  assert(vb.payments.some((p) => p.method === 'vodafone_cash' && near(p.amount, 100)), 'جزء فودافون كاش 100 اتضاف')
  assert((await listCustomerOpenInvoices(cust.id)).length === 0, 'مفيش فواتير مفتوحة')

  console.log('\n5) كشف الحساب والقيود')
  const st = await getCustomerStatement(cust.id)
  assert(near(st.balance, 0) && near(st.entries.reduce((s, e) => s + e.debit - e.credit, 0), 0), 'كشف الحساب متطابق مع الرصيد (صفر)')
  const entries = await buildLedger()
  const unbalanced = entries.filter((e) => Math.abs(e.lines.reduce((s, l) => s + l.debit - l.credit, 0)) > 0.01)
  const ar = entries.flatMap((e) => e.lines).filter((l) => l.role === 'ar').reduce((s, l) => s + l.debit - l.credit, 0)
  assert(unbalanced.length === 0 && near(ar, 0), 'القيود متوازنة وحساب العملاء صفر')

  console.log('\n6) خصم يدوي من رصيد العميل من غير خزينة')
  const deduct = handlers['customers:deductBalance']
  const c2 = await createCustomer({ name: 'عميل خصم', phone: '', address: '', notes: '', openingBalance: 0, loyaltyEnabled: false })
  const d1 = await checkout(sale({ customerId: c2.id, warehouseId, lines: [line(2, 100)], paymentMethod: 'credit' }), admin)
  assert(d1.ok === true && near(await scalar('SELECT balance AS v FROM customers WHERE id = ?', [c2.id]), 200), 'عميل عليه 200 آجل')
  assert(MUTATING_CHANNELS.has('customers:deductBalance'), 'القناة متسجلة كعملية تعديل')
  assert((await errorOf(() => deduct(c2.id, 50, 'x', actor(cashier)))).includes('للأدمن'), 'الكاشير مرفوض')
  assert((await errorOf(() => deduct(c2.id, 50, 'x'))).includes('للأدمن'), 'من غير هوية مرفوض')
  assert((await errorOf(() => deduct(c2.id, 0, 'x', actor(admin)))).includes('أكبر من صفر'), 'صفر مرفوض')
  assert((await errorOf(() => deduct(c2.id, -5, 'x', actor(admin)))).includes('أكبر من صفر'), 'سالب مرفوض')
  assert((await errorOf(() => deduct(c2.id, 250, 'x', actor(admin)))).includes('أكبر من رصيد'), 'أكبر من الرصيد مرفوض')
  assert(near(await scalar('SELECT balance AS v FROM customers WHERE id = ?', [c2.id]), 200), 'الرفض ما غيّرش الرصيد')

  const treasBefore = JSON.stringify((await listTreasuries()).map((t: any) => [t.id, t.balance]))
  const payRowsBefore = await scalar('SELECT COUNT(*) AS v FROM payments')
  const after = (await deduct(c2.id, 75.5, 'سماح من المحل', actor(admin))) as { balance: number }
  assert(near(after.balance, 124.5), 'الرصيد نزل 75.5 (بقى 124.5)')
  assert(JSON.stringify((await listTreasuries()).map((t: any) => [t.id, t.balance])) === treasBefore, 'أرصدة كل الخزائن زي ما هي')
  assert((await scalar('SELECT COUNT(*) AS v FROM payments')) === payRowsBefore, 'مفيش حركة اتسجلت في المدفوعات')
  const st2 = await getCustomerStatement(c2.id)
  const adjRow = st2.entries.find((e) => e.type === 'adjustment')
  assert(!!adjRow && near(adjRow.credit, 75.5) && /سماح/.test(adjRow.description), 'الحركة ظاهرة في كشف الحساب دائنة بالسبب')
  assert(near(st2.entries.reduce((s, e) => s + e.debit - e.credit, 0), st2.balance), 'كشف الحساب متطابق مع الرصيد')
  const entries2 = await buildLedger()
  const unbalanced2 = entries2.filter((e) => Math.abs(e.lines.reduce((s, l) => s + l.debit - l.credit, 0)) > 0.01)
  const ar2 = entries2.flatMap((e) => e.lines).filter((l) => l.role === 'ar').reduce((s, l) => s + l.debit - l.credit, 0)
  assert(unbalanced2.length === 0 && near(ar2, 124.5), 'القيود متوازنة وحساب العملاء = 124.5')
  assert(entries2.some((e) => e.ref.startsWith('CA-') && e.lines.some((l) => l.role === 'sales_discounts' && near(l.debit, 75.5))), 'قيد الخصم: خصومات المبيعات مدين / العملاء دائن')
  const full = (await deduct(c2.id, 124.5, '', actor(admin))) as { balance: number }
  assert(near(full.balance, 0), 'خصم باقي الرصيد كله مسموح')
  assert((await errorOf(() => deduct(c2.id, 1, '', actor(admin)))).includes('أكبر من رصيد'), 'مفيش خصم على رصيد صفر')
  assert((await listCustomers()).length > 0, 'قايمة العملاء شغالة')

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
