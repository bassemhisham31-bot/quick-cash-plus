/**
 * اختبار مسح العميل (للأدمن بس، ومسموح حتى لو عليه رصيد) على قاعدة مؤقتة من غير سيرفر HTTP.
 */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createCustomer, listCustomers } from '../src/main/services/customers'
import { buildHandlerMap, MUTATING_CHANNELS } from '../src/main/handlers'
import { buildLedger } from '../src/main/services/ledger'
import { runReport } from '../src/main/services/reports'
import { ACTOR_META_KEY, type ActorMeta } from '../src/shared/activityActor'

const DATA_DIR = join(process.cwd(), 'data', 'customer-delete-test')
const DB_PATH = join(DATA_DIR, 'customer-delete-test.sqlite')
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
async function errorOf(fn: () => unknown): Promise<string> {
  try {
    await fn()
    return ''
  } catch (err: any) {
    return String(err?.message ?? err)
  }
}
const actor = (userId: number): ActorMeta => ({ [ACTOR_META_KEY]: true, userId, username: 'u' })

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(DB_PATH)
  const db = getDb()
  const handlers = buildHandlerMap()
  const del = handlers['customers:delete']

  const admin = Number(((await db.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1")).rows[0] as any).id)
  await db.execute("INSERT INTO users (username, password_hash, full_name, role) VALUES ('cash1', 'x', 'كاشير', 'cashier')")
  const cashier = Number(((await db.execute("SELECT id FROM users WHERE username = 'cash1'")).rows[0] as any).id)

  const make = (name: string, openingBalance: number) =>
    createCustomer({ name, phone: '', address: '', notes: '', openingBalance, loyaltyEnabled: true })
  const settled = await make('عميل خالص', 0)
  const debtor = await make('عميل عليه', 500)
  const other = await make('عميل باقي', 70)

  assert(MUTATING_CHANNELS.has('customers:delete'), 'القناة متسجلة كعملية تعديل (السيرفر بيضيف هوية المنفّذ)')
  assert((await errorOf(() => del(debtor.id, actor(cashier)))).includes('للأدمن'), 'الكاشير مرفوض')
  assert((await errorOf(() => del(debtor.id))).includes('للأدمن'), 'من غير هوية مرفوض')
  assert((await errorOf(() => del(debtor.id, actor(admin), actor(cashier)))).includes('للأدمن'), 'كاشير بيبعت هوية أدمن مزيفة مرفوض')

  await del(settled.id, actor(admin))
  const gone = (await del(debtor.id, actor(admin))) as { balance: number }
  assert(gone.balance === 500, 'عميل عليه رصيد بيتمسح')
  const names = (await listCustomers()).map((c) => c.name)
  assert(names.length === 1 && names[0] === other.name, 'الممسوحين مش في القايمة والباقي زي ما هو')
  const kept = (await db.execute({ sql: 'SELECT balance, deleted_at FROM customers WHERE id = ?', args: [debtor.id] })).rows[0] as any
  assert(!!kept.deleted_at && Number(kept.balance) === 500, 'السجل ورصيده محفوظين')
  assert((await errorOf(() => del(debtor.id, actor(admin)))).includes('غير موجود'), 'المسح مرتين مرفوض')

  const walkIn = (await db.execute('SELECT id FROM customers WHERE is_walk_in = 1 LIMIT 1')).rows[0] as any
  if (walkIn) assert((await errorOf(() => del(Number(walkIn.id), actor(admin)))).includes('النقدي'), 'العميل النقدي مايتمسحش')

  const summary = await runReport('customers_analysis', { dateFrom: '', dateTo: '', warehouseId: null })
  assert(summary.rows.length === 1, 'تقرير العملاء من غير الممسوحين')
  const entries = await buildLedger()
  const unbalanced = entries.filter((e) => Math.abs(e.lines.reduce((s, l) => s + l.debit - l.credit, 0)) > 0.01)
  const ar = entries.flatMap((e) => e.lines).filter((l) => l.role === 'ar').reduce((s, l) => s + l.debit - l.credit, 0)
  assert(unbalanced.length === 0 && Math.abs(ar - 70) < 0.01, 'القيود متوازنة ورصيد العملاء = الباقيين بس')

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
