/** صلاحية «رؤية الأرباح»: من غيرها السيرفر مبيرجّعش أرقام الربح أصلًا */
import { mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { initDatabaseAtPath } from '../src/main/db'
import { createUser, updateUser } from '../src/main/services/users'
import { requestUser } from '../src/main/services/profitAccess'
import { getDashboardSummary } from '../src/main/services/dashboard'
import { getOverviewSummary, runReport } from '../src/main/services/reports'

const DATA_DIR = join(process.cwd(), 'data', 'profit-permission-test')
process.env.QCP_DATA_DIR = DATA_DIR
let failed = 0
const F = { dateFrom: '', dateTo: '', warehouseId: null }
const assert = (c: boolean, m: string): void => { if (!c) failed++; console.log(c ? `  ✅ ${m}` : `  ❌ ${m}`) }

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(join(DATA_DIR, 't.sqlite'))

  const base = { password: '1234', role: 'cashier' as const, permissions: ['dashboard.view', 'reports.view'] }
  const u = await createUser({ ...base, username: 'c1', fullName: 'c1' })
  const as = <T>(fn: () => Promise<T>): Promise<T> => requestUser.run(u.id, fn)

  console.log('من غير الصلاحية')
  assert((await as(getDashboardSummary)).todayProfit === null, 'اللوحة: أرباح اليوم مخفية')
  assert((await as(() => getOverviewSummary(F))).netProfitAfterExpenses === null, 'ملخص التقارير: صافي الربح مخفي')
  const blocked = await as(() => runReport('profit_loss', F)).then(() => false, () => true)
  assert(blocked, 'تقرير الأرباح والخسائر مرفوض')
  const perf = await as(() => runReport('product_performance', F))
  assert(!perf.columns.some((c) => c.key === 'profit' || c.key === 'cost'), 'أداء المنتجات من غير تكلفة/ربح')
  const fin = await as(() => runReport('financial_summary', F))
  assert(!fin.rows.some((r) => r.metric === 'صافي (تقديري)'), 'الملخص المالي من غير الصافي')

  console.log('بعد إعطاء الصلاحية (بتشتغل من غير دخول جديد)')
  await updateUser(u.id, { fullName: 'c1', role: 'cashier', active: true, password: null, permissions: [...base.permissions, 'profit.view'] })
  assert((await as(getDashboardSummary)).todayProfit === 0, 'أرباح اليوم ظاهرة')
  assert((await as(() => runReport('profit_loss', F))).columns.some((c) => c.key === 'netProfit'), 'تقرير الأرباح شغال')
  assert((await requestUser.run(1, getDashboardSummary)).todayProfit === 0, 'الأدمن بيشوف دايمًا')

  console.log(failed ? `فشل ${failed}` : 'كله تمام')
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
