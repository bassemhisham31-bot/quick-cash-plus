/**
 * مرتجع مشتريات بدون فاتورة (ويب) — أصناف راجعة لمورد مسجّل:
 *  - المخزون بيقل من المخزن المختار (الخدمات مالهاش مخزون)، والرصيد الناقص ممنوع إلا لو «البيع بالسالب» مفعّل.
 *  - القيمة بتتخصم من رصيد المورد (اللي علينا ليه) — مفيش أي حركة خزينة.
 *  - تكلفة الصنف مابتتغيرش.
 */
import { getDb } from '../db'
import { branchesEnabled, currentBranchId, requireBranchId } from './branchScope'
import { getPosUiSettings } from './settings'
import { availableStock } from './stockSource'
import type { DirectPurchaseReturnInput, DirectReturnResult } from '../../shared/types'

const r2 = (n: number): number => Math.round(n * 100) / 100

export async function createDirectPurchaseReturn(input: DirectPurchaseReturnInput, userId: number): Promise<DirectReturnResult> {
  const db = getDb()
  const lines = (input?.lines ?? []).filter((l) => Number(l.qty) > 0)
  if (!lines.length) return { ok: false, error: 'ضيف صنف واحد على الأقل للمرتجع' }
  if (lines.some((l) => !Number.isFinite(Number(l.qty)) || !(Number(l.unitPrice) > 0) || !Number.isFinite(Number(l.unitPrice)))) {
    return { ok: false, error: 'كمية أو سعر الصنف غير صحيح' }
  }
  if (branchesEnabled() && currentBranchId() == null) return { ok: false, error: 'اختار فرع محدد من أعلى الشاشة قبل تسجيل المرتجع' }
  const branchId = requireBranchId()
  const warehouseId = Number(input.warehouseId)
  const wh = (await db.execute({ sql: 'SELECT id, branch_id FROM warehouses WHERE id = ?', args: [warehouseId] })).rows[0] as any
  if (!wh) return { ok: false, error: 'المخزن غير موجود' }
  if (branchesEnabled() && Number(wh.branch_id) !== branchId) return { ok: false, error: 'المخزن تابع لفرع تاني' }

  const vendorId = Number(input.vendorId)
  const vendor = (await db.execute({ sql: 'SELECT id, balance FROM vendors WHERE id = ? AND deleted_at IS NULL', args: [vendorId] }))
    .rows[0] as any
  if (!vendor) return { ok: false, error: 'اختار المورد — المرتجع بيتخصم من حسابه' }

  const allowNegative = (await getPosUiSettings()).allowNegativeStock

  const tx = await db.transaction('write')
  try {
    const head = await tx.execute({
      sql: `INSERT INTO direct_purchase_returns (vendor_id, warehouse_id, amount, balance_before, note, user_id, branch_id)
            VALUES (?, ?, 0, ?, ?, ?, ?)`,
      args: [vendorId, warehouseId, Number(vendor.balance), input.note?.trim() || null, userId, branchId]
    })
    const returnId = Number(head.lastInsertRowid)
    const number = `DPR-${String(returnId).padStart(6, '0')}`

    let total = 0
    for (const line of lines) {
      const product = (
        await tx.execute({ sql: 'SELECT id, name, is_service FROM products WHERE id = ? AND deleted_at IS NULL', args: [line.productId] })
      ).rows[0] as any
      if (!product) throw new Error('صنف غير موجود')
      const qty = Number(line.qty)
      const unitPrice = Number(line.unitPrice)
      const amount = r2(qty * unitPrice)
      total = r2(total + amount)
      await tx.execute({
        sql: `INSERT INTO direct_purchase_return_items (return_id, product_id, product_name, qty, unit_price, amount)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [returnId, product.id, product.name, qty, unitPrice, amount]
      })
      if (Number(product.is_service)) continue
      if (!allowNegative && (await availableStock(tx, Number(product.id), warehouseId)) < qty) {
        throw new Error(`الكمية غير كافية في المخزون لاسترجاع الصنف: ${product.name}`)
      }
      // سطر بصفر لو مش موجود وبعدين خصم (الصنف المربوط برئيسي الـtriggers بتحوّل خصمه للرئيسي)
      await tx.execute({
        sql: 'INSERT OR IGNORE INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, 0)',
        args: [product.id, warehouseId]
      })
      await tx.execute({
        sql: 'UPDATE stock SET quantity = quantity - ? WHERE product_id = ? AND warehouse_id = ?',
        args: [qty, product.id, warehouseId]
      })
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
              VALUES (?, ?, 'adjustment', ?, 'direct_purchase_return', ?, ?)`,
        args: [product.id, warehouseId, -qty, returnId, userId]
      })
    }

    await tx.execute({ sql: 'UPDATE direct_purchase_returns SET number = ?, amount = ? WHERE id = ?', args: [number, total, returnId] })
    await tx.execute({ sql: 'UPDATE vendors SET balance = balance - ? WHERE id = ?', args: [total, vendorId] })
    await tx.commit()
    return { ok: true, returnId, number, amount: total }
  } catch (err: any) {
    await tx.rollback()
    return { ok: false, error: err?.message ?? 'حدث خطأ أثناء تسجيل المرتجع' }
  }
}
