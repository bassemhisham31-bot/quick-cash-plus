/**
 * اختبار حذف العميل (2026-11-29، ElNASR): حذف ناعم، لأي مستخدم، ممنوع لو الرصيد مش صفر أو العميل النقدي،
 * بيختفي من القوايم والتقارير والرصيد الإجمالي، والفواتير القديمة بتفضل محفوظة.
 *   npx tsx scripts/customer-delete-test.ts
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'

const DATA_DIR = join(process.cwd(), 'data', 'customer-delete-test')
process.env.QCP_DATA_DIR = DATA_DIR

import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createCustomer, deleteCustomer, listCustomers, recordCustomerPayment } from '../src/main/services/customers'
import { getPosUiSettings, updatePosUiSettings } from '../src/main/services/settings'
import { ACTOR_META_KEY, type ActorMeta } from '../src/shared/activityActor'
import { buildHandlerMap, MUTATING_CHANNELS } from '../src/main/handlers'

let passed = 0
let failed = 0
function assert(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  ✅ ${msg}`) } else { failed++; console.error(`  ❌ ${msg}`) }
}
const actor = (userId: number | null): ActorMeta => ({ [ACTOR_META_KEY]: true, userId, username: 't' })
const cust = (name: string, openingBalance = 0): Promise<any> => createCustomer({ name, phone: '', address: '', notes: '', openingBalance } as any)

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(join(DATA_DIR, 'customer-delete-test.sqlite'))
  const db = getDb()
  await db.execute({ sql: "INSERT INTO users (username, password_hash, full_name, role) VALUES ('cashier-x', 'x', 'كاشير', 'cashier')", args: [] })
  const cashierId = Number(((await db.execute("SELECT id FROM users WHERE username = 'cashier-x'")).rows[0] as any).id)
  const adminId = Number(((await db.execute("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")).rows[0] as any).id)

  const a = await cust('عميل صفر')
  const b = await cust('عميل عليه رصيد', 500)
  const c = await cust('عميل مربوط بمورد')
  const keep = await cust('عميل يفضل', 100)
  await db.execute({ sql: "INSERT INTO vendors (name, balance) VALUES ('مورد', 0)", args: [] })
  const vid = Number(((await db.execute('SELECT id FROM vendors LIMIT 1')).rows[0] as any).id)
  await db.execute({ sql: 'UPDATE customers SET linked_vendor_id = ? WHERE id = ?', args: [vid, c.id] })
  await db.execute({ sql: "INSERT INTO customer_statement_links (customer_id, token, created_at) VALUES (?, 'tok-test', datetime('now'))", args: [c.id] })

  console.log('1) صلاحيات')
  const denied = [await deleteCustomer(a.id).catch((e) => e), await deleteCustomer(a.id, actor(null)).catch((e) => e), await deleteCustomer(a.id, actor(99999)).catch((e) => e)]
  assert(denied.every((d) => d instanceof Error), 'بدون actor / مجهول / actor مزوّر → مرفوض')
  assert((await listCustomers('')).some((x) => x.id === a.id), 'المرفوض ما حذفش العميل')

  const u = await cust('عميل يحذفه الكاشير')
  await deleteCustomer(u.id, actor(cashierId))
  assert(!(await listCustomers('')).some((x) => x.id === u.id), 'الكاشير يقدر يحذف عميل رصيده صفر')

  console.log('1ب) اختيار «حذف العملاء لكل المستخدمين»')
  const ui = await getPosUiSettings()
  assert(ui.customerDeleteAllUsers === true && ui.receiptInk === 'heavy', 'الافتراضي: الحذف للكل والحبر تقيل')
  const o = await cust('عميل والاختيار مقفول')
  const byCashier = await updatePosUiSettings({ ...ui, customerDeleteAllUsers: false, receiptInk: 'extra' }, actor(cashierId))
  assert(byCashier.customerDeleteAllUsers === true && byCashier.receiptInk === 'extra', 'الكاشير ما يغيّرش صلاحية الحذف، والحبر بيتحفظ')
  const off = await updatePosUiSettings({ ...byCashier, customerDeleteAllUsers: false }, actor(adminId))
  assert(off.customerDeleteAllUsers === false, 'الأدمن قفل الاختيار')
  assert((await deleteCustomer(o.id, actor(cashierId)).catch((e) => e)) instanceof Error, 'مقفول → الكاشير مرفوض')
  await deleteCustomer(o.id, actor(adminId))
  assert(!(await listCustomers('')).some((x) => x.id === o.id), 'مقفول → الأدمن يحذف')
  await updatePosUiSettings({ ...off, customerDeleteAllUsers: true }, actor(adminId))

  console.log('2) قواعد الحذف')
  assert((await deleteCustomer(b.id, actor(cashierId)).catch((e) => e)) instanceof Error, 'الكاشير ما يقدرش يحذف عميل عليه رصيد')
  const e1 = await deleteCustomer(b.id, actor(adminId)).catch((e) => e)
  assert(e1 instanceof Error && /رصيده/.test(e1.message), 'عميل رصيده مش صفر → مرفوض برسالة واضحة')
  const walk = Number(((await db.execute('SELECT id FROM customers WHERE is_walk_in = 1 LIMIT 1')).rows[0] as any).id)
  assert((await deleteCustomer(walk, actor(adminId)).catch((e) => e)) instanceof Error, 'العميل النقدي الافتراضي → مرفوض')
  assert((await deleteCustomer(987654, actor(adminId)).catch((e) => e)) instanceof Error, 'عميل مش موجود → مرفوض')

  console.log('3) الحذف')
  const r = await deleteCustomer(a.id, actor(adminId))
  assert(r.id === a.id && r.name === 'عميل صفر', 'رجّع العميل المحذوف')
  assert(!(await listCustomers('')).some((x) => x.id === a.id), 'اختفى من القايمة')
  assert((await deleteCustomer(a.id, actor(adminId)).catch((e) => e)) instanceof Error, 'حذف مرتين → مرفوض')
  await deleteCustomer(c.id, actor(adminId))
  const cr = (await db.execute({ sql: 'SELECT linked_vendor_id, deleted_at FROM customers WHERE id = ?', args: [c.id] })).rows[0] as any
  assert(cr.linked_vendor_id == null && !!cr.deleted_at, 'فك الربط بالمورد والسجل فضل موجود (حذف ناعم)')
  const links = Number(((await db.execute({ sql: 'SELECT COUNT(*) n FROM customer_statement_links WHERE customer_id = ?', args: [c.id] })).rows[0] as any).n)
  assert(links === 0, 'رابط كشف الحساب اتلغى')

  console.log('4) عميل اتسدد رصيده يتحذف')
  await recordCustomerPayment(b.id, 500, 'cash' as any, 'سداد', adminId, null)
  await deleteCustomer(b.id, actor(adminId))
  assert(!(await listCustomers('')).some((x) => x.id === b.id), 'بعد التسوية اتحذف')
  const sum = Number(((await db.execute('SELECT COALESCE(SUM(balance),0) s FROM customers WHERE deleted_at IS NULL')).rows[0] as any).s)
  assert(sum === 100 && (await listCustomers('')).length === 1 && (await listCustomers(''))[0].id === keep.id, 'إجمالي الأرصدة والقايمة سليمين (العميل التاني فاضل)')

  const h = buildHandlerMap()
  assert(!!h['customers:delete'] && MUTATING_CHANNELS.has('customers:delete'), 'القناة متسجّلة ومتعلّمة mutating')

  console.log(`\n${passed} نجح / ${failed} فشل`)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
