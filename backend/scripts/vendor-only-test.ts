/** خزينة «سداد موردين فقط» (الخصومات): بتخصم بس من سداد الموردين وبره الورديات */
import { existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { initDatabaseAtPath } from '../src/main/db'
import { createVendor, recordVendorPayment } from '../src/main/services/vendors'
import { createTransfer, createTreasury, createVoucher, listTreasuries } from '../src/main/services/treasuries'
import { listCloseTreasuries, openDay } from '../src/main/services/cashSession'
import { recordCustomerPayment, createCustomer } from '../src/main/services/customers'

const DATA_DIR = join(process.cwd(), 'data', 'vendor-only-test')
process.env.QCP_DATA_DIR = DATA_DIR
let failed = 0
const assert = (c: boolean, m: string): void => { if (!c) failed++; console.log(c ? `  ✅ ${m}` : `  ❌ ${m}`) }
const fails = async (f: () => Promise<unknown>): Promise<boolean> => { try { await f(); return false } catch { return true } }

async function main(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true })
  const db = join(DATA_DIR, 't.sqlite')
  for (const s of ['', '-wal', '-shm']) if (existsSync(db + s)) rmSync(db + s)
  await initDatabaseAtPath(db)
  await createTreasury({ name: 'خزينة الخصومات', kind: 'cash', openingBalance: 1000, methods: ['cash'], active: true, vendorOnly: true })
  let ts = await listTreasuries()
  const disc = ts.find((t) => t.name === 'خزينة الخصومات')!
  const main = ts.find((t) => !t.vendorOnly && t.isDefault)!
  assert(disc.vendorOnly === true && disc.balance === 1000, 'الخزينة اتعملت برصيد 1000 ومعلّمة سداد موردين فقط')
  const v = await createVendor({ name: 'مورد', phone: '', address: '', notes: '', openingBalance: 500 } as any)
  await recordVendorPayment(v.id, 200, 'cash' as any, '', 1, null, disc.id)
  ts = await listTreasuries()
  assert(ts.find((t) => t.id === disc.id)!.balance === 800, 'سداد المورد خصم 200 من خزينة الخصومات')
  assert(ts.find((t) => t.id === main.id)!.balance === main.balance, 'الخزينة الرئيسية ماتأثرتش')
  await createVoucher({ type: 'payment', partyType: 'vendor', partyId: v.id, amount: 50, treasuryId: disc.id } as any, 1)
  assert((await listTreasuries()).find((t) => t.id === disc.id)!.balance === 750, 'سند صرف لمورد بيخصم منها')
  assert(await fails(() => createVoucher({ type: 'payment', partyType: 'other', amount: 10, treasuryId: disc.id } as any, 1)), 'مصروف منها مرفوض')
  assert(await fails(() => createVoucher({ type: 'receipt', partyType: 'other', amount: 10, treasuryId: disc.id } as any, 1)), 'سند قبض عليها مرفوض')
  assert(await fails(() => createTransfer({ fromTreasuryId: disc.id, toTreasuryId: main.id, amount: 5 } as any, 1)), 'تحويل منها مرفوض')
  await createTransfer({ fromTreasuryId: main.id, toTreasuryId: disc.id, amount: 0 + 1 } as any, 1).catch(() => {})
  const c = await createCustomer({ name: 'عميل', phone: '', address: '', notes: '', openingBalance: 0 } as any)
  assert(await fails(() => recordCustomerPayment(c.id, 5, 'cash' as any, '', 1, disc.id)), 'تحصيل عميل عليها مرفوض')
  await openDay(1, 0 as any).catch(() => {})
  const close = await listCloseTreasuries().catch(() => [])
  assert(!close.some((t: any) => t.id === disc.id), 'مش بتظهر في اختيار خزينة قفل الوردية')
  console.log(failed ? `FAILED ${failed}` : 'ALL OK')
  process.exit(failed ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
