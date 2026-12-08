import { availableStock, getStockSource } from './stockSource'
import { getDb } from '../db'
import { assertBranchAccess, branchesEnabled, branchFilter, requireBranchId } from './branchScope'
import { cleanDate } from './salePayments'
import type {
  PurchaseInvoiceInput,
  PurchaseInvoiceListItem,
  PurchaseInvoiceResult,
  PurchaseInvoiceView,
  PurchaseReturnListRow,
  ReturnPurchaseLineInput,
  ReturnResult
} from '../../shared/types'

export async function createPurchaseInvoice(
  input: PurchaseInvoiceInput,
  userId: number
): Promise<PurchaseInvoiceResult> {
  if (!input.lines.length) return { ok: false, error: 'أضف صنف واحد على الأقل' }

  const db = getDb()
  const total = input.lines.reduce((sum, l) => sum + l.qty * l.purchasePrice, 0)
  let branchId: number
  try {
    branchId = requireBranchId()
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'اختار فرع محدد' }
  }
  if (branchesEnabled()) {
    const wh = await db.execute({ sql: 'SELECT branch_id FROM warehouses WHERE id = ?', args: [input.warehouseId] })
    if (Number((wh.rows[0] as any)?.branch_id) !== branchId) return { ok: false, error: 'المخزن ده تابع لفرع تاني' }
  }

  const tx = await db.transaction('write')
  try {
    const info = await tx.execute({
      sql: `INSERT INTO purchase_invoices (number, vendor_id, warehouse_id, total, payment_method, paid, user_id, branch_id, due_date, note)
            VALUES ('PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.vendorId,
        input.warehouseId,
        total,
        input.paymentMethod,
        input.paid,
        userId,
        branchId,
        // تاريخ السداد المتوقع بيتسجل بس لو فيه باقي على المورد
        total - input.paid > 0.005 || input.paymentMethod === 'credit' ? cleanDate(input.dueDate) : null,
        input.note?.trim() || null
      ]
    })
    const purchaseId = Number(info.lastInsertRowid)
    const number = `PUR-${String(purchaseId).padStart(6, '0')}`
    await tx.execute({ sql: 'UPDATE purchase_invoices SET number = ? WHERE id = ?', args: [number, purchaseId] })

    for (const line of input.lines) {
      const lineTotal = line.qty * line.purchasePrice
      await tx.execute({
        sql: `INSERT INTO purchase_items (purchase_invoice_id, product_id, product_name, qty, purchase_price, total)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [purchaseId, line.productId, line.name, line.qty, line.purchasePrice, lineTotal]
      })

      await tx.execute({
        sql: `INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, ?)
              ON CONFLICT(product_id, warehouse_id) DO UPDATE SET quantity = quantity + excluded.quantity`,
        args: [line.productId, input.warehouseId, line.qty]
      })
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
              VALUES (?, ?, 'purchase', ?, 'purchase_invoice', ?, ?)`,
        args: [line.productId, input.warehouseId, line.qty, purchaseId, userId]
      })
      await tx.execute({
        sql: 'UPDATE products SET cost_price = ? WHERE id = ?',
        args: [line.purchasePrice, line.productId]
      })
      // شراء صنف مربوط برئيسي (جركن): الكمية بتدخل رصيد الرئيسي (trigger)، وتكلفة الرئيسي = سعر الشراء ÷ المعامل
      const source = await getStockSource(tx, line.productId)
      if (source) {
        await tx.execute({
          sql: 'UPDATE products SET cost_price = ? WHERE id = ?',
          args: [Math.round((line.purchasePrice / source.qty) * 10000) / 10000, source.sourceId]
        })
      }
    }

    // البنود اللي اتشترت من قائمة "مطلوب شراؤه" بتتعلّم "اتشترت" وتتربط بالفاتورة
    const requestIds = (input.purchaseRequestIds ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0)
    if (requestIds.length) {
      await tx.execute({
        sql: `UPDATE purchase_requests SET status = 'purchased', purchase_invoice_id = ?, purchased_at = datetime('now')
              WHERE status = 'pending' AND id IN (${requestIds.map(() => '?').join(',')})`,
        args: [purchaseId, ...requestIds]
      })
    }

    if (input.vendorId && input.paymentMethod === 'credit') {
      const outstanding = total - input.paid
      if (outstanding !== 0) {
        await tx.execute({
          sql: 'UPDATE vendors SET balance = balance + ? WHERE id = ?',
          args: [outstanding, input.vendorId]
        })
      }
    }

    await tx.commit()
    return { ok: true, purchaseId, number, total }
  } catch (err: any) {
    await tx.rollback()
    return { ok: false, error: err?.message ?? 'حدث خطأ أثناء تسجيل فاتورة المشتريات' }
  }
}

export async function listPurchaseInvoices(): Promise<PurchaseInvoiceListItem[]> {
  const db = getDb()
  const bf = branchFilter('pi.branch_id')
  const rs = await db.execute({
    sql: `SELECT pi.id, pi.number, pi.total, pi.paid, pi.payment_method AS paymentMethod, pi.created_at AS createdAt, pi.due_date AS dueDate,
            COALESCE(v.name, 'مورد غير محدد') AS vendorName, COALESCE(br.name, '') AS branchName
     FROM purchase_invoices pi
     LEFT JOIN branches br ON br.id = pi.branch_id
     LEFT JOIN vendors v ON v.id = pi.vendor_id
     WHERE ${bf.sql}
     ORDER BY pi.id DESC
     LIMIT 300`,
    args: bf.args as any
  })
  return rs.rows.map((r: any) => ({
    id: Number(r.id),
    number: r.number,
    vendorName: r.vendorName,
    total: Number(r.total),
    paid: Number(r.paid),
    paymentMethod: r.paymentMethod,
    createdAt: r.createdAt,
    dueDate: r.dueDate ?? null,
    branchName: r.branchName
  }))
}

export async function getPurchaseInvoiceView(purchaseId: number): Promise<PurchaseInvoiceView | null> {
  const db = getDb()
  const headerRs = await db.execute({
    sql: `SELECT pi.id, pi.number, pi.total, pi.paid, pi.payment_method AS paymentMethod, pi.note, pi.status,
                 pi.created_at AS createdAt, COALESCE(v.name, 'مورد غير محدد') AS vendorName,
                 w.name AS warehouseName, u.full_name AS cashierName, pi.branch_id AS branchId, pi.due_date AS dueDate
          FROM purchase_invoices pi
          LEFT JOIN vendors v ON v.id = pi.vendor_id
          JOIN warehouses w ON w.id = pi.warehouse_id
          JOIN users u ON u.id = pi.user_id
          WHERE pi.id = ?`,
    args: [purchaseId]
  })
  const header = headerRs.rows[0] as any
  if (!header) return null
  assertBranchAccess(header.branchId, 'فاتورة المشتريات')

  const linesRs = await db.execute({
    sql: `SELECT id AS purchaseItemId, product_name AS productName, qty, purchase_price AS purchasePrice, total,
                 COALESCE((SELECT SUM(ri.qty) FROM purchase_return_items ri WHERE ri.purchase_item_id = purchase_items.id), 0) AS returnedQty
          FROM purchase_items WHERE purchase_invoice_id = ?`,
    args: [purchaseId]
  })

  return {
    id: Number(header.id),
    number: header.number,
    vendorName: header.vendorName,
    warehouseName: header.warehouseName,
    total: Number(header.total),
    paid: Number(header.paid),
    paymentMethod: header.paymentMethod,
    status: header.status,
    note: header.note,
    createdAt: header.createdAt,
    cashierName: header.cashierName,
    dueDate: header.dueDate ?? null,
    lines: linesRs.rows.map((r: any) => ({
      purchaseItemId: Number(r.purchaseItemId),
      productName: r.productName,
      barcode: '',
      qty: Number(r.qty),
      purchasePrice: Number(r.purchasePrice),
      total: Number(r.total),
      returnedQty: Number(r.returnedQty)
    }))
  }
}

/** يسترجع أصناف من فاتورة مشتريات — عكس تام لـ`returnInvoiceLines` في invoices.ts: بيقلل المخزون
 * بدل ما يزوده (المشتريات أضافت مخزون، فالمرتجع بيشيله)، وبيقلل رصيد المورد المستحق بدل رصيد العميل. */
export async function returnPurchaseLines(
  purchaseId: number,
  lines: ReturnPurchaseLineInput[],
  userId: number
): Promise<ReturnResult> {
  const db = getDb()

  if (!lines.length) return { ok: false, error: 'اختر صنف واحد على الأقل للاسترجاع' }

  const invoiceRs = await db.execute({ sql: 'SELECT * FROM purchase_invoices WHERE id = ?', args: [purchaseId] })
  const invoice = invoiceRs.rows[0] as any
  if (!invoice) return { ok: false, error: 'فاتورة المشتريات غير موجودة' }
  try {
    assertBranchAccess(invoice.branch_id, 'فاتورة المشتريات')
  } catch (err: any) {
    return { ok: false, error: err.message }
  }
  const warehouseId = Number(invoice.warehouse_id)

  const tx = await db.transaction('write')
  try {
    let totalRefund = 0

    const itemsRs = await tx.execute({ sql: 'SELECT * FROM purchase_items WHERE purchase_invoice_id = ?', args: [purchaseId] })
    const itemsById = new Map((itemsRs.rows as any[]).map((r) => [Number(r.id), r]))

    const returnInfo = await tx.execute({
      sql: `INSERT INTO purchase_returns (purchase_invoice_id, type, amount, note, user_id, branch_id) VALUES (?, 'partial', 0, NULL, ?, ?)`,
      args: [purchaseId, userId, Number(invoice.branch_id) || 1]
    })
    const returnId = Number(returnInfo.lastInsertRowid)

    for (const line of lines) {
      const item = itemsById.get(line.purchaseItemId)
      if (!item) throw new Error('صنف غير موجود في فاتورة المشتريات')

      const alreadyReturnedRs = await tx.execute({
        sql: 'SELECT COALESCE(SUM(qty), 0) AS q FROM purchase_return_items WHERE purchase_item_id = ?',
        args: [line.purchaseItemId]
      })
      const alreadyReturned = Number((alreadyReturnedRs.rows[0] as any).q)
      const remaining = Number(item.qty) - alreadyReturned
      if (line.qty <= 0 || line.qty > remaining) {
        throw new Error(`كمية الاسترجاع غير صحيحة للصنف: ${item.product_name}`)
      }

      const unitEffective = Number(item.total) / Number(item.qty)
      const refundAmount = line.qty * unitEffective
      totalRefund += refundAmount

      await tx.execute({
        sql: 'INSERT INTO purchase_return_items (return_id, purchase_item_id, qty, amount) VALUES (?, ?, ?, ?)',
        args: [returnId, line.purchaseItemId, line.qty, refundAmount]
      })

      const available = await availableStock(tx, Number(item.product_id), Number(warehouseId))
      if (available < line.qty) {
        throw new Error(`الكمية غير كافية في المخزون لاسترجاع الصنف: ${item.product_name}`)
      }
      await tx.execute({
        sql: 'UPDATE stock SET quantity = quantity - ? WHERE product_id = ? AND warehouse_id = ?',
        args: [line.qty, item.product_id, warehouseId]
      })
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
              VALUES (?, ?, 'adjustment', ?, 'purchase_return', ?, ?)`,
        args: [item.product_id, warehouseId, -line.qty, returnId, userId]
      })
    }

    const fullyReturnedCheck = await tx.execute({
      sql: `SELECT COUNT(*) AS remaining FROM purchase_items pi
            WHERE pi.purchase_invoice_id = ?
              AND pi.qty > COALESCE((SELECT SUM(ri.qty) FROM purchase_return_items ri WHERE ri.purchase_item_id = pi.id), 0)`,
      args: [purchaseId]
    })
    const stillHasRemaining = Number((fullyReturnedCheck.rows[0] as any).remaining) > 0
    const newStatus: 'returned' | 'partial_return' = stillHasRemaining ? 'partial_return' : 'returned'

    await tx.execute({
      sql: `UPDATE purchase_returns SET type = ?, amount = ? WHERE id = ?`,
      args: [newStatus === 'returned' ? 'full' : 'partial', totalRefund, returnId]
    })
    await tx.execute({ sql: 'UPDATE purchase_invoices SET status = ? WHERE id = ?', args: [newStatus, purchaseId] })

    if (invoice.vendor_id && invoice.payment_method === 'credit' && totalRefund !== 0) {
      await tx.execute({
        sql: 'UPDATE vendors SET balance = balance - ? WHERE id = ?',
        args: [totalRefund, invoice.vendor_id]
      })
    }

    await tx.commit()
    return { ok: true, refundAmount: totalRefund, status: newStatus }
  } catch (err: any) {
    await tx.rollback()
    return { ok: false, error: err?.message ?? 'حدث خطأ أثناء استرجاع المشتريات' }
  }
}

export async function listPurchaseReturns(filter: { from?: string; to?: string } = {}): Promise<PurchaseReturnListRow[]> {
  const db = getDb()
  const bf = branchFilter('pr.branch_id')
  const conditions: string[] = [bf.sql]
  const args: unknown[] = [...bf.args]
  if (filter.from) {
    conditions.push("datetime(pr.created_at, 'localtime') >= ?")
    args.push(filter.from)
  }
  if (filter.to) {
    conditions.push("datetime(pr.created_at, 'localtime') <= ?")
    args.push(filter.to)
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

  const rs = await db.execute({
    sql: `SELECT pr.id, pr.purchase_invoice_id AS purchaseInvoiceId, pr.amount, pr.note, pr.created_at AS createdAt,
                 pi.number AS invoiceNumber, COALESCE(v.name, 'مورد غير محدد') AS vendorName, COALESCE(br.name, '') AS branchName
          FROM purchase_returns pr
          LEFT JOIN branches br ON br.id = pr.branch_id
          JOIN purchase_invoices pi ON pi.id = pr.purchase_invoice_id
          LEFT JOIN vendors v ON v.id = pi.vendor_id
          ${where}
          ORDER BY pr.id DESC`,
    args
  })

  const rows: PurchaseReturnListRow[] = rs.rows.map((r: any) => ({
    id: Number(r.id),
    purchaseInvoiceId: Number(r.purchaseInvoiceId),
    invoiceNumber: r.invoiceNumber,
    vendorName: r.vendorName,
    reasonNote: r.note ?? null,
    amount: Number(r.amount),
    createdAt: r.createdAt,
    branchName: r.branchName
  }))

  // مرتجعات بدون فاتورة — نفس الفلاتر على جدولها
  const direct = await db.execute({
    sql: `SELECT pr.id, pr.number, pr.amount, pr.note, pr.created_at AS createdAt,
                 COALESCE(v.name, 'مورد غير محدد') AS vendorName, COALESCE(br.name, '') AS branchName
          FROM direct_purchase_returns pr
          LEFT JOIN branches br ON br.id = pr.branch_id
          LEFT JOIN vendors v ON v.id = pr.vendor_id
          ${where}
          ORDER BY pr.id DESC`,
    args: args as any
  })
  const items = await db.execute({
    sql: `SELECT i.return_id AS returnId, i.product_name AS productName, i.qty, i.unit_price AS unitPrice, i.amount
          FROM direct_purchase_return_items i JOIN direct_purchase_returns pr ON pr.id = i.return_id
          ${where}
          ORDER BY i.id`,
    args: args as any
  })
  for (const r of direct.rows as any[]) {
    rows.push({
      // سالب عشان مايتصادمش مع أرقام مرتجعات الفواتير في مفاتيح القائمة
      id: -Number(r.id),
      directReturnId: Number(r.id),
      purchaseInvoiceId: 0,
      invoiceNumber: r.number,
      vendorName: r.vendorName,
      reasonNote: r.note ?? null,
      amount: Number(r.amount),
      createdAt: r.createdAt,
      branchName: r.branchName,
      lines: (items.rows as any[])
        .filter((i) => Number(i.returnId) === Number(r.id))
        .map((i) => ({ productName: i.productName, qty: Number(i.qty), unitPrice: Number(i.unitPrice), amount: Number(i.amount) }))
    })
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}
