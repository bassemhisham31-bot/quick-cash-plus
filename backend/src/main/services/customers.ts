import { getDb } from '../db'
import { isActorMeta } from '../../shared/activityActor'
import { assertBranchAccess, branchFilter, branchScope, branchesEnabled, requireBranchId } from './branchScope'
import { resolveUserBranchId } from './branches'
import { invoiceOutstanding } from './salePayments'
import type {
  CustomerInput,
  CustomerOpenInvoice,
  CustomerUpdateInput,
  CustomerView,
  PaymentMethod,
  StatementEntry,
  StatementView
} from '../../shared/types'

const CUSTOMER_SELECT = `
  SELECT c.*, v.name AS linkedVendorName, v.balance AS linkedVendorBalance, br.name AS branchName
  FROM customers c
  LEFT JOIN vendors v ON v.id = c.linked_vendor_id
  LEFT JOIN branches br ON br.id = c.branch_id
`

function mapRow(r: any): CustomerView {
  return {
    id: Number(r.id),
    name: r.name,
    phone: r.phone,
    address: r.address ?? null,
    balance: Number(r.balance),
    loyaltyPoints: Number(r.loyalty_points),
    loyaltyEnabled: !!r.loyalty_enabled,
    notes: r.notes,
    isWalkIn: !!r.is_walk_in,
    createdAt: r.created_at,
    linkedVendorId: r.linked_vendor_id != null ? Number(r.linked_vendor_id) : null,
    linkedVendorName: r.linkedVendorName ?? null,
    linkedVendorBalance: r.linkedVendorBalance != null ? Number(r.linkedVendorBalance) : null,
    branchId: Number(r.branch_id),
    branchName: r.branchName ?? null
  }
}

/** العميل لازم يكون تابع لنطاق الفرع الحالي (العميل النقدي الافتراضي مشترك بين كل الفروع) */
export async function assertCustomerInScope(customerId: number): Promise<void> {
  const rs = await getDb().execute({ sql: 'SELECT branch_id, is_walk_in FROM customers WHERE id = ?', args: [customerId] })
  const row = rs.rows[0] as any
  if (row && !row.is_walk_in) assertBranchAccess(row.branch_id, 'العميل')
}

/** فرع العميل عند الإضافة/التعديل: الأدمن يختار أي فرع نشط، وغيره على فرعه بس */
async function customerBranchId(requested: number | undefined): Promise<number> {
  if (!branchesEnabled()) return requireBranchId()
  const store = branchScope.getStore()
  if (store && !store.isAdmin) return store.homeBranchId
  return resolveUserBranchId(requested ?? requireBranchId())
}

export async function getCustomerPhoneAndName(customerId: number): Promise<{ name: string; phone: string | null } | null> {
  const db = getDb()
  const rs = await db.execute({ sql: 'SELECT name, phone FROM customers WHERE id = ?', args: [customerId] })
  const row = rs.rows[0] as any
  if (!row) return null
  return { name: row.name, phone: row.phone }
}

async function fetchCustomerView(customerId: number): Promise<CustomerView> {
  const db = getDb()
  const rs = await db.execute({ sql: `${CUSTOMER_SELECT} WHERE c.id = ?`, args: [customerId] })
  if (!rs.rows[0]) throw new Error('العميل غير موجود')
  return mapRow(rs.rows[0])
}

export async function listCustomers(search = ''): Promise<CustomerView[]> {
  const db = getDb()
  const term = `%${search.trim()}%`
  const bf = branchFilter('c.branch_id')
  const rs = await db.execute({
    sql: `${CUSTOMER_SELECT}
          WHERE c.deleted_at IS NULL AND c.is_walk_in = 0
            AND (? = '%%' OR c.name LIKE ? OR c.phone LIKE ?)
            AND ${bf.sql}
          ORDER BY c.name`,
    args: [term, term, term, ...bf.args] as any
  })
  return rs.rows.map(mapRow)
}

export async function createCustomer(input: CustomerInput): Promise<CustomerView> {
  const db = getDb()
  const branchId = await customerBranchId(input.branchId)
  const rs = await db.execute({
    sql: `INSERT INTO customers (name, phone, address, balance, loyalty_points, notes, loyalty_enabled, branch_id)
          VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    args: [
      input.name.trim(),
      input.phone.trim() || null,
      input.address?.trim() || null,
      input.openingBalance || 0,
      input.notes.trim() || null,
      input.loyaltyEnabled === false ? 0 : 1,
      branchId
    ]
  })
  return fetchCustomerView(Number(rs.lastInsertRowid))
}

/** تعديل بيانات العميل وفرعه (للأدمن بس). الرصيد وكشف الحساب بيتنقلوا مع العميل، والفواتير القديمة بتفضل على فرعها. */
export async function updateCustomer(customerId: number, input: CustomerUpdateInput, actor?: unknown): Promise<CustomerView> {
  const db = getDb()
  const userId = isActorMeta(actor) ? actor.userId : null
  const user = userId ? ((await db.execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [userId] })).rows[0] as any) : null
  if (user?.role !== 'admin') throw new Error('تعديل العميل للأدمن فقط')
  const row = (await db.execute({ sql: 'SELECT branch_id, is_walk_in FROM customers WHERE id = ? AND deleted_at IS NULL', args: [customerId] })).rows[0] as any
  if (!row) throw new Error('العميل غير موجود')
  if (row.is_walk_in) throw new Error('العميل النقدي الافتراضي لا يمكن تعديله')
  assertBranchAccess(row.branch_id, 'العميل')
  const name = (input.name ?? '').trim()
  if (!name) throw new Error('اسم العميل مطلوب')
  const branchId =
    input.branchId === undefined || input.branchId === Number(row.branch_id) ? Number(row.branch_id) : await customerBranchId(input.branchId)
  await db.execute({
    sql: 'UPDATE customers SET name = ?, phone = ?, address = ?, notes = ?, branch_id = ? WHERE id = ?',
    args: [name, input.phone?.trim() || null, input.address?.trim() || null, input.notes?.trim() || null, branchId, customerId]
  })
  return fetchCustomerView(customerId)
}

/**
 * حذف عميل (للأدمن بس): حذف «ناعم» — بيختفي من القوايم وإجماليات المديونية، وفواتيره وحركاته القديمة بتفضل محفوظة.
 * مسموح حتى لو عليه/ليه رصيد (الواجهة بتحذّر بالرصيد قبل التأكيد)، والرصيد بيفضل مكتوب في سجله المحذوف.
 */
export async function deleteCustomer(customerId: number, actor?: unknown): Promise<{ id: number; name: string; balance: number }> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  const userId = isActorMeta(actor) ? actor.userId : null
  const user = userId ? ((await db.execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [userId] })).rows[0] as any) : null
  if (user?.role !== 'admin') throw new Error('حذف العميل للأدمن فقط')
  const row = (await db.execute({ sql: 'SELECT id, name, balance, is_walk_in FROM customers WHERE id = ? AND deleted_at IS NULL', args: [customerId] })).rows[0] as any
  if (!row) throw new Error('العميل غير موجود')
  if (row.is_walk_in) throw new Error('العميل النقدي الافتراضي لا يمكن حذفه')
  await db.execute({ sql: "UPDATE customers SET deleted_at = datetime('now'), linked_vendor_id = NULL WHERE id = ?", args: [customerId] })
  return { id: Number(row.id), name: String(row.name), balance: Number(row.balance) }
}

export async function updateCustomerLoyaltyEnabled(customerId: number, enabled: boolean): Promise<CustomerView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  await db.execute({
    sql: 'UPDATE customers SET loyalty_enabled = ? WHERE id = ?',
    args: [enabled ? 1 : 0, customerId]
  })
  return fetchCustomerView(customerId)
}

/** يربط عميل بمورد باعتبارهما نفس الشخص — للعرض/التقارير وتفعيل خيار التسوية وقت البيع فقط، بدون أي خصم تلقائي بين الرصيدين. */
export async function linkCustomerVendor(customerId: number, vendorId: number): Promise<CustomerView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  const conflictRs = await db.execute({
    sql: 'SELECT id FROM customers WHERE linked_vendor_id = ? AND id != ? AND deleted_at IS NULL',
    args: [vendorId, customerId]
  })
  if (conflictRs.rows[0]) throw new Error('المورد ده مرتبط بعميل تاني بالفعل')

  await db.execute({ sql: 'UPDATE customers SET linked_vendor_id = ? WHERE id = ?', args: [vendorId, customerId] })
  return fetchCustomerView(customerId)
}

export async function unlinkCustomerVendor(customerId: number): Promise<CustomerView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  await db.execute({ sql: 'UPDATE customers SET linked_vendor_id = NULL WHERE id = ?', args: [customerId] })
  return fetchCustomerView(customerId)
}

export async function getCustomerStatement(customerId: number): Promise<StatementView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  const customerRs = await db.execute({ sql: 'SELECT * FROM customers WHERE id = ?', args: [customerId] })
  const customer = customerRs.rows[0] as any
  if (!customer) throw new Error('العميل غير موجود')

  const invoicesRs = await db.execute({
    sql: `SELECT number, total, paid, payment_method AS paymentMethod, created_at AS createdAt
          FROM sales_invoices WHERE customer_id = ? AND deleted_at IS NULL ORDER BY created_at`,
    args: [customerId]
  })
  const paymentsRs = await db.execute({
    sql: `SELECT id, amount, method, note, created_at AS createdAt
          FROM payments WHERE party_type = 'customer' AND party_id = ? ORDER BY created_at`,
    args: [customerId]
  })

  const entries: StatementEntry[] = []
  invoicesRs.rows.forEach((r: any, idx) => {
    entries.push({
      type: 'invoice',
      id: idx,
      date: r.createdAt,
      description: `فاتورة ${r.number} (${paymentMethodLabel(r.paymentMethod)})`,
      debit: r.paymentMethod === 'credit' ? Number(r.total) : r.paymentMethod === 'mixed' ? Math.max(0, Number(r.total) - Number(r.paid)) : 0,
      credit: 0
    })
  })
  paymentsRs.rows.forEach((r: any) => {
    entries.push({
      type: 'payment',
      id: Number(r.id),
      date: r.createdAt,
      description: `سداد (${paymentMethodLabel(r.method)})${r.note ? ' — ' + r.note : ''}`,
      debit: 0,
      credit: Number(r.amount)
    })
  })
  const adjRs = await db.execute({
    sql: 'SELECT id, amount, note, created_at AS createdAt FROM customer_account_entries WHERE customer_id = ? ORDER BY created_at',
    args: [customerId]
  })
  adjRs.rows.forEach((r: any) => {
    entries.push({
      type: 'adjustment',
      id: Number(r.id),
      date: r.createdAt,
      description: `خصم من الرصيد${r.note ? ' — ' + r.note : ''}`,
      debit: 0,
      credit: Number(r.amount)
    })
  })
  entries.sort((a, b) => a.date.localeCompare(b.date))

  return { balance: Number(customer.balance), entries }
}

export async function recordCustomerPayment(
  customerId: number,
  amount: number,
  method: PaymentMethod,
  note: string,
  userId: number
): Promise<CustomerView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  await db.execute({
    sql: `INSERT INTO payments (party_type, party_id, amount, method, note, user_id)
          VALUES ('customer', ?, ?, ?, ?, ?)`,
    args: [customerId, amount, method, note || null, userId]
  })
  await db.execute({
    sql: 'UPDATE customers SET balance = balance - ? WHERE id = ?',
    args: [amount, customerId]
  })
  return fetchCustomerView(customerId)
}

/**
 * خصم يدوي من رصيد العميل (تسوية/سماح) من غير أي حركة في أي خزينة — للأدمن بس.
 * بيتسجل كحركة دائنة في كشف الحساب وكقيد (خصومات المبيعات ← العملاء)، ومابيدخلش ولا بيطلّع فلوس من الدرج أو الخزائن.
 * مسموح بمبلغ لحد رصيد العميل المدين الحالي بس (مفيش تحويل لرصيد دائن).
 */
export async function deductCustomerBalance(customerId: number, amount: number, note: string, actor?: unknown): Promise<CustomerView> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  const userId = isActorMeta(actor) ? actor.userId : null
  const user = userId ? ((await db.execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [userId] })).rows[0] as any) : null
  if (user?.role !== 'admin') throw new Error('الخصم من رصيد العميل للأدمن فقط')

  const value = Math.round(Number(amount) * 100) / 100
  if (!Number.isFinite(value) || value <= 0 || value > 1e12) throw new Error('اكتب مبلغ صحيح أكبر من صفر')
  const row = (await db.execute({ sql: 'SELECT id, balance, is_walk_in FROM customers WHERE id = ? AND deleted_at IS NULL', args: [customerId] })).rows[0] as any
  if (!row) throw new Error('العميل غير موجود')
  if (row.is_walk_in) throw new Error('العميل النقدي الافتراضي ماعندوش رصيد')
  if (value > Number(row.balance) + 0.005) throw new Error('المبلغ أكبر من رصيد العميل الحالي')

  const branchId = requireBranchId()
  const text = (note ?? '').trim().slice(0, 300)
  const tx = await db.transaction('write')
  try {
    await tx.execute({
      sql: 'INSERT INTO customer_account_entries (customer_id, amount, note, user_id, branch_id) VALUES (?, ?, ?, ?, ?)',
      args: [customerId, value, text || null, userId, branchId]
    })
    await tx.execute({ sql: 'UPDATE customers SET balance = balance - ? WHERE id = ?', args: [value, customerId] })
    await tx.commit()
  } catch (err) {
    await tx.rollback()
    throw err
  }
  return fetchCustomerView(customerId)
}

/** فواتير العميل اللي لسه عليها متبقي (آجل / مقسّم) — لشاشة تصحيح «الفاتورة كانت نقدي» */
export async function listCustomerOpenInvoices(customerId: number): Promise<CustomerOpenInvoice[]> {
  await assertCustomerInScope(customerId)
  const db = getDb()
  const rs = await db.execute({
    sql: `SELECT id, number, created_at, total, paid, payment_method FROM sales_invoices
          WHERE customer_id = ? AND deleted_at IS NULL AND payment_method IN ('credit', 'mixed') AND total - paid > 0.005
          ORDER BY created_at DESC, id DESC`,
    args: [customerId]
  })
  return rs.rows.map((r: any) => ({
    id: Number(r.id),
    number: String(r.number),
    createdAt: String(r.created_at),
    total: Number(r.total),
    paid: Number(r.paid),
    outstanding: Math.round((Number(r.total) - Number(r.paid)) * 100) / 100,
    paymentMethod: r.payment_method as PaymentMethod
  }))
}

const SETTLE_METHODS: PaymentMethod[] = ['cash', 'card', 'wallet', 'vodafone_cash', 'instapay']

/**
 * تصحيح غلطة: الفاتورة اتسجلت آجل (أو جزء منها آجل) وهي في الحقيقة اتدفعت وقت البيع.
 * بتشيل المتبقي من رصيد العميل وبتحوّل الفاتورة لمدفوعة بالوسيلة المختارة (الإجمالي كله مدفوع) —
 * يعني التقارير والخزينة بيتعاملوا معاها كأنها اتدفعت من الأول. للأدمن بس، والفاتورة بتتعلّم بملاحظة للمراجعة.
 */
export async function settleCreditInvoice(invoiceId: number, method: PaymentMethod, actor?: unknown): Promise<CustomerView> {
  const db = getDb()
  const userId = isActorMeta(actor) ? actor.userId : null
  const user = userId ? ((await db.execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [userId] })).rows[0] as any) : null
  if (user?.role !== 'admin') throw new Error('تصحيح الفاتورة للأدمن فقط')
  if (!SETTLE_METHODS.includes(method)) throw new Error('اختار وسيلة دفع صحيحة (نقدًا / بنكي / محفظة ...)')

  const invoice = (await db.execute({ sql: 'SELECT * FROM sales_invoices WHERE id = ?', args: [invoiceId] })).rows[0] as any
  if (!invoice) throw new Error('الفاتورة غير موجودة')
  assertBranchAccess(invoice.branch_id, 'الفاتورة')
  if (invoice.deleted_at) throw new Error('الفاتورة محذوفة')
  const outstanding = Math.round(invoiceOutstanding(invoice) * 100) / 100
  if (outstanding <= 0.005) throw new Error('الفاتورة دي مفيش عليها متبقي')

  const partsRs = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM sales_invoice_payments WHERE invoice_id = ?', args: [invoiceId] })
  const hasParts = Number((partsRs.rows[0] as any).n) > 0
  if (invoice.payment_method === 'mixed' && !hasParts) {
    throw new Error('الفاتورة المختلطة القديمة دي عدّلها من شاشة الفواتير')
  }

  const methodLabel = paymentMethodLabel(method)
  const stamp = invoice.payment_method === 'credit' ? `تصحيح: كانت آجل واتدفعت ${methodLabel}` : `تصحيح: المتبقي ${outstanding} اتدفع ${methodLabel}`
  const tx = await db.transaction('write')
  try {
    await tx.execute({ sql: 'UPDATE customers SET balance = balance - ? WHERE id = ?', args: [outstanding, invoice.customer_id] })
    if (invoice.payment_method === 'credit') {
      await tx.execute({
        sql: `UPDATE sales_invoices SET payment_method = ?, paid = total,
                     note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note || ' | ' || ? END WHERE id = ?`,
        args: [method, stamp, stamp, invoiceId]
      })
    } else {
      await tx.execute({ sql: 'INSERT INTO sales_invoice_payments (invoice_id, method, amount) VALUES (?, ?, ?)', args: [invoiceId, method, outstanding] })
      await tx.execute({
        sql: `UPDATE sales_invoices SET paid = total,
                     note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note || ' | ' || ? END WHERE id = ?`,
        args: [stamp, stamp, invoiceId]
      })
    }
    await tx.commit()
  } catch (err) {
    await tx.rollback()
    throw err
  }
  return fetchCustomerView(Number(invoice.customer_id))
}

function paymentMethodLabel(method: string): string {
  const labels: Record<string, string> = {
    cash: 'نقدًا',
    credit: 'آجل',
    card: 'بنكي',
    wallet: 'محفظة',
    mixed: 'مختلط',
    vodafone_cash: 'فودافون كاش',
    instapay: 'InstaPay'
  }
  return labels[method] ?? method
}
