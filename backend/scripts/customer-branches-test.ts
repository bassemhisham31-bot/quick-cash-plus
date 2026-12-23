/** اختبار تقسيم العملاء على الفروع (QCP_BRANCHES=on) على قاعدة مؤقتة. */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { getDb, initDatabaseAtPath } from '../src/main/db'
import { createBranch } from '../src/main/services/branches'
import { branchScope, type BranchScope } from '../src/main/services/branchScope'
import { createCustomer, getCustomerStatement, listCustomers, recordCustomerPayment, updateCustomer } from '../src/main/services/customers'
import { runReport } from '../src/main/services/reports'
import { ACTOR_META_KEY, type ActorMeta } from '../src/shared/activityActor'

process.env.QCP_BRANCHES = 'on'
const DATA_DIR = join(process.cwd(), 'data', 'customer-branches-test')
process.env.QCP_DATA_DIR = DATA_DIR

let passed = 0
let failed = 0
function assert(cond: boolean, msg: string): void {
  if (cond) passed++
  else failed++
  console.log(`  ${cond ? '✅' : '❌'} ${msg}`)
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
const adminOn = (branchId: number | null): BranchScope => ({ branchId, homeBranchId: 1, isAdmin: true })
const cashierOn = (branchId: number): BranchScope => ({ branchId, homeBranchId: branchId, isAdmin: false })
const run = <T>(scope: BranchScope, fn: () => T): T => branchScope.run(scope, fn)
const names = async (scope: BranchScope): Promise<string> => (await run(scope, () => listCustomers(''))).map((c) => c.name).sort().join(',')
const base = { phone: '', address: '', notes: '', openingBalance: 100 }

async function main(): Promise<void> {
  if (existsSync(DATA_DIR)) rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(join(DATA_DIR, 't.sqlite'))
  const admin = Number(((await getDb().execute("SELECT id FROM users WHERE username = 'admin'")).rows[0] as any).id)
  const b2 = (await run(adminOn(1), () => createBranch({ name: 'فرع 2' }))).id

  const c1 = await run(adminOn(1), () => createCustomer({ ...base, name: 'ا' }))
  const c2 = await run(adminOn(null), () => createCustomer({ ...base, name: 'ب', branchId: b2 }))
  const c3 = await run(cashierOn(b2), () => createCustomer({ ...base, name: 'ج', branchId: 1 }))
  assert(c1.branchId === 1 && c2.branchId === b2 && c3.branchId === b2, 'فرع العميل وقت الإضافة (والكاشير على فرعه بس)')
  assert((await names(adminOn(1))) === 'ا' && (await names(cashierOn(b2))) === 'ب,ج' && (await names(adminOn(null))) === 'ا,ب,ج', 'كل فرع يشوف عملاءه، وكل الفروع تشوف الكل')
  assert((await errorOf(() => run(cashierOn(b2), () => getCustomerStatement(c1.id)))) !== '', 'كشف حساب عميل فرع تاني مرفوض')
  assert((await errorOf(() => run(cashierOn(b2), () => recordCustomerPayment(c1.id, 10, 'cash', '', admin)))) !== '', 'سداد لعميل فرع تاني مرفوض')

  const edit = { name: 'ا معدل', phone: '010', address: '', notes: '', branchId: b2 }
  const moved = await run(adminOn(1), () => updateCustomer(c1.id, edit, actor(admin)))
  assert(moved.branchId === b2 && moved.name === 'ا معدل' && moved.balance === 100, 'الأدمن يعدّل ويغيّر الفرع والرصيد زي ما هو')
  assert((await names(adminOn(1))) === '' && (await names(adminOn(b2))).includes('ا معدل'), 'العميل اتنقل للفرع التاني')
  assert((await errorOf(() => run(adminOn(null), () => updateCustomer(c1.id, edit, actor(999))))) !== '', 'التعديل للأدمن بس')

  const rep = await run(adminOn(1), () => runReport('receivables_payables' as any, {} as any))
  assert(!rep.rows.some((r: any) => String(r.partyType).startsWith('عميل')), 'تقرير المديونيات بفرع 1 من غير عملاء فرع 2')

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
