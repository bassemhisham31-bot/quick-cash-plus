import { getDb } from '../db'
import { getTempItemProductId, getWalkInCustomerId } from '../db/seed'
import { branchesEnabled, branchWarehouseFilter, currentBranchId, requireBranchId } from './branchScope'
import { getOpenSession } from './cashSession'
import { getLoyaltySettings, getPosUiSettings, getTaxSettings } from './settings'
import { notifySaleByWhatsApp } from './whatsapp'
import { checkRecipeStock, deductRecipeIfAny } from './recipes'
import { cleanDate } from './salePayments'
import { getStockSource, unitCost } from './stockSource'
import type { CheckoutInput, CheckoutResult, PaymentMethod } from '../../shared/types'

/**
 * بيرفض الخصم لو الكاشير مالوش صلاحية "pos.discount" أو الخصم عدّى أقصى نسبة في الإعدادات — نفس قواعد الشاشة بس هنا
 * مفيش طريقة للتحايل عليها (الأدمن مالوش حد). بيرجع رسالة الخطأ أو null لو كله تمام.
 */
async function validateDiscounts(input: CheckoutInput, cashierId: number, subtotal: number, discountTotal: number): Promise<string | null> {
  const lineDiscounts = input.lines.reduce((s, l) => s + (l.discount > 0 ? l.discount : 0), 0)
  if (lineDiscounts <= 0 && discountTotal <= 0) return null

  const db = getDb()
  const userRs = await db.execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [cashierId] })
  const role = (userRs.rows[0] as any)?.role
  if (role === 'admin') return null

  const permRs = await db.execute({
    sql: "SELECT 1 FROM user_permissions WHERE user_id = ? AND permission_code = 'pos.discount'",
    args: [cashierId]
  })
  if (!permRs.rows.length) return 'مفيش عندك صلاحية عمل خصم'

  const { maxDiscountPercent } = await getPosUiSettings()
  if (maxDiscountPercent >= 100) return null
  const eps = 0.01
  for (const l of input.lines) {
    const gross = l.qty * l.unitPrice
    if (l.discount > gross * (maxDiscountPercent / 100) + eps) {
      return `خصم "${l.name}" أكبر من أقصى نسبة مسموحة (${maxDiscountPercent}%)`
    }
  }
  if (discountTotal > subtotal * (maxDiscountPercent / 100) + eps) {
    return `خصم الفاتورة أكبر من أقصى نسبة مسموحة (${maxDiscountPercent}%)`
  }
  return null
}

/**
 * فكّ وحدات كبيرة (جركن) لصنفها الفرعي (كيلو) جوه نفس معاملة البيع: −n من الكبير، +n×المعامل للفرعي في نفس المخزن.
 * بيفكّ أقل عدد يغطي النقص وبحد أقصى المتاح من الكبير (بعد المحجوز في نفس الفاتورة). بيرجّع الكمية اللي اتضافت للفرعي.
 * تكلفة الفرعي بتتحدّث = تكلفة الكبير ÷ المعامل (لو للكبير تكلفة) عشان قيمة المخزون وتكلفة المبيعات يفضلوا مظبوطين.
 */
async function breakParentUnits(
  tx: { execute: (stmt: { sql: string; args: any[] }) => Promise<{ rows: unknown[] }> },
  p: { productId: number; parentId: number; factor: number; warehouseId: number; shortage: number; reservedParent: number; userId: number }
): Promise<number> {
  const parentRs = await tx.execute({
    sql: `SELECT pr.cost_price, COALESCE(s.quantity, 0) AS quantity
          FROM products pr LEFT JOIN stock s ON s.product_id = pr.id AND s.warehouse_id = ?
          WHERE pr.id = ? AND pr.deleted_at IS NULL`,
    args: [p.warehouseId, p.parentId]
  })
  const parent = parentRs.rows[0] as any
  if (!parent) return 0
  const parentAvailable = Math.floor(Number(parent.quantity) - p.reservedParent + 1e-9)
  const needed = Math.ceil(p.shortage / p.factor - 1e-9)
  const count = Math.min(needed, parentAvailable)
  if (!(count > 0)) return 0
  const added = count * p.factor

  await tx.execute({
    sql: 'UPDATE stock SET quantity = quantity - ? WHERE product_id = ? AND warehouse_id = ?',
    args: [count, p.parentId, p.warehouseId]
  })
  await tx.execute({
    sql: `INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, ?)
          ON CONFLICT(product_id, warehouse_id) DO UPDATE SET quantity = quantity + ?`,
    args: [p.productId, p.warehouseId, added, added]
  })
  for (const [productId, qty] of [
    [p.parentId, -count],
    [p.productId, added]
  ]) {
    await tx.execute({
      sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
            VALUES (?, ?, 'adjustment', ?, 'unit_break', ?, ?)`,
      args: [productId, p.warehouseId, qty, p.parentId, p.userId]
    })
  }
  const parentCost = Number(parent.cost_price) || 0
  if (parentCost > 0) {
    await tx.execute({
      sql: 'UPDATE products SET cost_price = ? WHERE id = ?',
      args: [Math.round((parentCost / p.factor) * 10000) / 10000, p.productId]
    })
  }
  return added
}

export async function checkout(
  input: CheckoutInput,
  cashierId: number,
  opts: { skipDiscountCheck?: boolean } = {}
): Promise<CheckoutResult> {
  const db = getDb()

  if (!input.lines.length) return { ok: false, error: 'السلة فارغة' }

  if (branchesEnabled() && currentBranchId() == null) return { ok: false, error: 'اختار فرع محدد من أعلى الشاشة قبل البيع' }
  const session = await getOpenSession()
  if (!session) return { ok: false, error: 'لازم تبدأ اليوم أول من لوحة التحكم قبل البيع' }
  const branchId = requireBranchId()

  const warehouseId = input.warehouseId
  if (branchesEnabled()) {
    // المخازن المستخدمة في الفاتورة لازم تكون تابعة لفرع البيع (مفيش بيع من مخزن فرع تاني)
    const used = [...new Set([warehouseId, ...input.lines.map((l) => l.warehouseId ?? warehouseId)])]
    const rs = await db.execute({
      sql: `SELECT COUNT(*) AS c FROM warehouses WHERE branch_id = ? AND id IN (${used.map(() => '?').join(',')})`,
      args: [branchId, ...used]
    })
    if (Number((rs.rows[0] as any).c) !== used.length) return { ok: false, error: 'مخزن الصنف تابع لفرع تاني' }
  }
  const isWalkInSelection = input.customerId === null
  const customerId = input.customerId ?? (await getWalkInCustomerId(db))

  const subtotal = input.lines.reduce((sum, l) => sum + l.qty * l.unitPrice - l.discount, 0)
  const discountTotal =
    input.discountType === 'percent' ? subtotal * (input.discountValue / 100) : input.discountValue
  const preTaxTotal = Math.max(0, subtotal - discountTotal)

  if (!opts.skipDiscountCheck) {
    const discountError = await validateDiscounts(input, cashierId, subtotal, discountTotal)
    if (discountError) return { ok: false, error: discountError }
  }

  const taxSettings = await getTaxSettings()
  const taxTotal =
    input.taxValue !== undefined
      ? input.taxType === 'value'
        ? input.taxValue
        : preTaxTotal * (input.taxValue / 100)
      : taxSettings.enabled
        ? preTaxTotal * (taxSettings.rate / 100)
        : 0

  const serviceChargeTotal = input.serviceChargeValue
    ? input.serviceChargeType === 'percent'
      ? preTaxTotal * (input.serviceChargeValue / 100)
      : input.serviceChargeValue
    : 0
  const orderType = input.orderType ?? 'retail'
  const deliveryFee = input.deliveryFee ?? 0

  const loyaltySettings = await getLoyaltySettings()
  let customerLoyaltyEnabled = false
  let redeemPoints = 0
  let redeemDiscount = 0
  if (loyaltySettings.enabled && !isWalkInSelection) {
    const customerRs = await db.execute({
      sql: 'SELECT loyalty_enabled, loyalty_points FROM customers WHERE id = ?',
      args: [customerId]
    })
    const row = customerRs.rows[0] as any
    customerLoyaltyEnabled = !!row?.loyalty_enabled
    if (customerLoyaltyEnabled && input.redeemPoints > 0) {
      const available = Number(row?.loyalty_points ?? 0)
      redeemPoints = Math.min(input.redeemPoints, available)
      redeemDiscount = redeemPoints * loyaltySettings.redemptionValue
    }
  }

  const total = Math.max(0, preTaxTotal + taxTotal + serviceChargeTotal + deliveryFee - redeemDiscount)
  const earnedPoints = customerLoyaltyEnabled ? Math.floor(total * loyaltySettings.pointsPerCurrency) : 0

  let salesRepId: number | null = null
  let commissionAmount = 0
  if (input.salesRepId) {
    const repRs = await db.execute({
      sql: 'SELECT id, commission_percent FROM sales_reps WHERE id = ? AND active = 1 AND deleted_at IS NULL',
      args: [input.salesRepId]
    })
    const rep = repRs.rows[0] as any
    if (rep) {
      salesRepId = Number(rep.id)
      commissionAmount = total * (Number(rep.commission_percent) / 100)
    }
  }

  const tempItemProductId = input.lines.some((l) => l.isTemp) ? await getTempItemProductId(db) : null

  // أصناف الخدمات (من غير مخزون) — بنتأكد منها من جدول الأصناف مش من اللي جاي من الواجهة
  const realProductIds = [...new Set(input.lines.filter((l) => !l.isTemp).map((l) => l.productId))]
  const serviceIds = new Set<number>()
  if (realProductIds.length) {
    const svcRs = await db.execute({
      sql: `SELECT id FROM products WHERE is_service = 1 AND id IN (${realProductIds.map(() => '?').join(',')})`,
      args: realProductIds
    })
    for (const r of svcRs.rows as any[]) serviceIds.add(Number(r.id))
  }
  const isServiceLine = (l: { isTemp?: boolean; productId: number }): boolean => !l.isTemp && serviceIds.has(l.productId)

  // الدفع المقسّم: المبالغ بالوسائل غير الآجلة، والباقي من الإجمالي بيتسجل آجل على العميل
  const splitRows = (input.payments ?? [])
    .map((p) => ({ method: p?.method as PaymentMethod, amount: Math.round((Number(p?.amount) || 0) * 100) / 100 }))
    .filter((p) => p.amount > 0 && p.method && p.method !== 'credit' && p.method !== 'mixed')
  const isSplit = input.paymentMethod === 'mixed' && splitRows.length > 0
  const dueDate = cleanDate(input.dueDate)

  const tx = await db.transaction('write')
  try {
    // تأكيد كفاية المخزون قبل أي تعديل — الأصناف المؤقتة (خارج المخزون) مستثناة تمامًا.
    // الصنف اللي ليه وصفة (BOM) بيتفحص من كفاية خاماته، مش من مخزونه هو نفسه (غالبًا مالوش مخزون فعلي).
    // المطعم بيبعت allowNegativeStock بنفسه؛ البيع العادي بيسمح بالسالب بس لو الخيار مفعّل في الإعدادات (بيتفحص هنا مش في الواجهة)
    const allowNegative = input.allowNegativeStock === true || (await getPosUiSettings()).allowNegativeStock
    // الأصناف المربوطة برئيسي (جركن ← كيلو) بتتفحص مجمّعة: كل اللي هيتخصم من الرئيسي في الفاتورة (فروعه + بيعه المباشر)
    if (!allowNegative) {
      const sourceNeeds = new Map<string, { sourceId: number; warehouseId: number; need: number; name: string }>()
      for (const line of input.lines) {
        if (line.isTemp || isServiceLine(line)) continue
        const source = await getStockSource(tx, line.productId)
        if (!source) continue
        const wh = line.warehouseId ?? warehouseId
        const key = `${source.sourceId}:${wh}`
        const entry = sourceNeeds.get(key) ?? { sourceId: source.sourceId, warehouseId: wh, need: 0, name: line.name }
        entry.need += line.qty * source.qty
        sourceNeeds.set(key, entry)
      }
      for (const n of sourceNeeds.values()) {
        const direct = input.lines
          .filter((l) => !l.isTemp && l.productId === n.sourceId && (l.warehouseId ?? warehouseId) === n.warehouseId)
          .reduce((s, l) => s + l.qty, 0)
        const rs = await tx.execute({ sql: 'SELECT quantity FROM stock WHERE product_id = ? AND warehouse_id = ?', args: [n.sourceId, n.warehouseId] })
        const have = rs.rows[0] ? Number((rs.rows[0] as any).quantity) : 0
        if (have + 1e-6 < n.need + direct) throw new Error(`الكمية غير كافية في الصنف الرئيسي للصنف: ${n.name}`)
      }
    }
    for (const line of input.lines) {
      if (line.isTemp || isServiceLine(line)) continue
      if (await getStockSource(tx, line.productId)) continue
      const lineWarehouseId = line.warehouseId ?? warehouseId
      if (!allowNegative) {
        const recipeCheck = await checkRecipeStock(tx, line.productId, line.qty, lineWarehouseId)
        if (recipeCheck.hasRecipe) {
          if (recipeCheck.insufficientMaterial) {
            throw new Error(`الكمية غير كافية في المخزون للخامة: ${recipeCheck.insufficientMaterial}`)
          }
          continue
        }
      }
      // صنف فرعي (كيلو من جركن): لو رصيده مايكفيش بنفكّ وحدات كبيرة تلقائيًا — حتى لو البيع بالسالب مسموح (الجركن موجود فعلًا)
      const linkRs = await tx.execute({
        sql: 'SELECT parent_product_id, units_per_parent FROM products WHERE id = ?',
        args: [line.productId]
      })
      const link = linkRs.rows[0] as any
      const parentId = link?.parent_product_id != null && Number(link.units_per_parent) > 0 ? Number(link.parent_product_id) : null
      if (allowNegative && parentId == null) continue
      const stockRs = await tx.execute({
        sql: 'SELECT quantity FROM stock WHERE product_id = ? AND warehouse_id = ?',
        args: [line.productId, lineWarehouseId]
      })
      let available = stockRs.rows[0] ? Number((stockRs.rows[0] as any).quantity) : 0
      if (available < line.qty && parentId != null) {
        // الوحدات الكبيرة المباعة في نفس الفاتورة من نفس المخزن محجوزة — ماتتفكّش
        const reservedParent = input.lines
          .filter((l) => !l.isTemp && l.productId === parentId && (l.warehouseId ?? warehouseId) === lineWarehouseId)
          .reduce((s, l) => s + l.qty, 0)
        available += await breakParentUnits(tx, {
          productId: line.productId,
          parentId,
          factor: Number(link.units_per_parent),
          warehouseId: lineWarehouseId,
          shortage: line.qty - available,
          reservedParent,
          userId: cashierId
        })
      }
      if (!allowNegative && available < line.qty) {
        throw new Error(`الكمية غير كافية في المخزون للصنف: ${line.name}`)
      }
    }

    // تسوية اختيارية: خصم قيمة من رصيد المورد المرتبط بنفس العميل بدل ما تتحسب دَين عليه
    let settledAmount = 0
    let settlementVendorId: number | null = null
    if (!isWalkInSelection && input.vendorSettlementAmount && input.vendorSettlementAmount > 0) {
      const custRs = await tx.execute({ sql: 'SELECT linked_vendor_id FROM customers WHERE id = ?', args: [customerId] })
      const linkedVendorId = (custRs.rows[0] as any)?.linked_vendor_id
      if (linkedVendorId) {
        const vendorRs = await tx.execute({ sql: 'SELECT balance FROM vendors WHERE id = ?', args: [linkedVendorId] })
        const vendorBalance = vendorRs.rows[0] ? Number((vendorRs.rows[0] as any).balance) : 0
        settledAmount = Math.min(input.vendorSettlementAmount, vendorBalance, total)
        if (settledAmount > 0) settlementVendorId = Number(linkedVendorId)
      }
    }

    // وسيلة الدفع والمدفوع الفعليين + الجزء الآجل (آجل كامل، أو الباقي بعد الدفع المقسّم)
    let methodValue: PaymentMethod = input.paymentMethod
    let paidValue = input.paid + settledAmount
    let creditAmount = input.paymentMethod === 'credit' ? total - settledAmount : 0
    let storedSplitRows: typeof splitRows = []
    if (isSplit) {
      const nonCredit = splitRows.reduce((s, p) => s + p.amount, 0)
      const required = total - settledAmount
      if (nonCredit > required + 0.01) throw new Error('مجموع المبالغ المدفوعة أكبر من المطلوب دفعه')
      creditAmount = required - nonCredit > 0.01 ? required - nonCredit : 0
      if (creditAmount > 0 && isWalkInSelection) throw new Error('فيه باقي آجل — اختار عميل عشان يتسجل عليه')
      paidValue = nonCredit + settledAmount
      if (splitRows.length === 1 && creditAmount === 0) {
        methodValue = splitRows[0].method
      } else {
        methodValue = 'mixed'
        storedSplitRows = splitRows
      }
    }
    const invoiceDueDate = creditAmount > 0.005 ? dueDate : null

    const info = await tx.execute({
      sql: `INSERT INTO sales_invoices
              (number, customer_id, session_id, cashier_id, warehouse_id, subtotal, discount_type, discount_value,
               discount_total, tax_total, total, paid, payment_method, status, loyalty_points_earned, loyalty_points_redeemed,
               sales_rep_id, commission_amount, order_type, table_id, delivery_fee, delivery_driver_id, service_charge_total, captain_id,
               delivery_address, delivery_mark, customer_label, tip_amount, branch_id, due_date)
            VALUES ('PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        customerId,
        session.id,
        cashierId,
        warehouseId,
        subtotal,
        input.discountType,
        input.discountValue,
        discountTotal,
        taxTotal,
        total,
        paidValue,
        methodValue,
        earnedPoints,
        redeemPoints,
        salesRepId,
        commissionAmount,
        orderType,
        input.tableId ?? null,
        deliveryFee,
        input.deliveryDriverId ?? null,
        serviceChargeTotal,
        input.captainId ?? null,
        orderType === 'delivery' ? input.deliveryAddress?.trim() || null : null,
        orderType === 'delivery' ? input.deliveryMark?.trim() || null : null,
        isWalkInSelection ? input.customerLabel?.trim().slice(0, 80) || null : null,
        methodValue !== 'credit' ? Math.max(0, Math.round((Number(input.tipAmount) || 0) * 100) / 100) : 0,
        branchId,
        invoiceDueDate
      ]
    })
    const invoiceId = Number(info.lastInsertRowid)
    const number = `QCP-${String(invoiceId).padStart(6, '0')}`
    await tx.execute({ sql: 'UPDATE sales_invoices SET number = ? WHERE id = ?', args: [number, invoiceId] })

    for (const line of input.lines) {
      const lineTotal = line.qty * line.unitPrice - line.discount
      const lineProductId = line.isTemp ? tempItemProductId : line.productId
      const isService = isServiceLine(line)
      // تكلفة الوحدة وقت البيع — بتتسجّل عشان تكلفة البضاعة المباعة في القيود متتغيّرش لو التكلفة اتعدّلت بعد كده (الخدمة من غير تكلفة بضاعة)
      const lineCost = line.isTemp || isService ? 0 : await unitCost(tx, line.productId)
      const serviceAmount = isService && Number(line.serviceAmount) > 0 ? Number(line.serviceAmount) : null
      await tx.execute({
        sql: `INSERT INTO sales_items (invoice_id, product_id, product_name, barcode, qty, unit_price, discount, total, serial_number, note, warehouse_id, cost_price, service_amount)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          invoiceId,
          lineProductId,
          line.name,
          line.barcode,
          line.qty,
          line.unitPrice,
          line.discount,
          lineTotal,
          line.serialNumber?.trim() || null,
          line.note?.trim() || null,
          line.isTemp ? null : (line.warehouseId ?? null),
          lineCost,
          serviceAmount
        ]
      })
      if (line.isTemp || isService) continue
      const lineWarehouseId = line.warehouseId ?? warehouseId
      const deductedByRecipe = await deductRecipeIfAny(tx, line.productId, line.qty, lineWarehouseId, invoiceId, cashierId)
      if (deductedByRecipe) continue
      await tx.execute({
        // upsert بدل UPDATE: صنف مالوش صف مخزون في المخزن ده (ممكن في المطعم مع البيع بالسالب) لازم يتخصم برضه
        sql: `INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, ?)
              ON CONFLICT(product_id, warehouse_id) DO UPDATE SET quantity = quantity - ?`,
        args: [line.productId, lineWarehouseId, -line.qty, line.qty]
      })
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
              VALUES (?, ?, 'sale', ?, 'sales_invoice', ?, ?)`,
        args: [line.productId, lineWarehouseId, -line.qty, invoiceId, cashierId]
      })
    }

    if (creditAmount !== 0) {
      await tx.execute({
        sql: 'UPDATE customers SET balance = balance + ? WHERE id = ?',
        args: [creditAmount, customerId]
      })
    }

    for (const part of storedSplitRows) {
      await tx.execute({
        sql: 'INSERT INTO sales_invoice_payments (invoice_id, method, amount) VALUES (?, ?, ?)',
        args: [invoiceId, part.method, part.amount]
      })
    }

    // قائمة "مطلوب شراؤه": حسب طريقة كل صنف — كل قطعة تتباع | لما الرصيد يوصل للحد الأدنى | مايتسجلش (الخدمات والمؤقت مستثناة)
    // (شاشة المطعم بتبعت allowNegativeStock وأطباقها مالهاش مشتريات — مستثناة)
    if (input.allowNegativeStock !== true && (await getPosUiSettings()).purchaseListEnabled) {
      for (const line of input.lines) {
        if (line.isTemp || isServiceLine(line)) continue
        const prodRs = await tx.execute({
          sql: 'SELECT name, barcode, cost_price, vendor_id, purchase_mode, reorder_point, reorder_qty FROM products WHERE id = ?',
          args: [line.productId]
        })
        const prod = prodRs.rows[0] as any
        if (!prod) continue
        const mode = String(prod.purchase_mode ?? 'every_sale')
        if (mode === 'none') continue
        if (mode === 'min_stock') {
          // الصنف المربوط برئيسي مالوش رصيد خاص — حد الطلب بيتحدد على الرئيسي
          if (await getStockSource(tx, line.productId)) continue
          // الرصيد بعد البيع (كل مخازن الفرع) وصل للحد الأدنى؟ → طلب شراء واحد بس مفتوح للصنف
          const wf = branchWarehouseFilter('warehouse_id')
          const stockRs = await tx.execute({
            sql: `SELECT COALESCE(SUM(quantity), 0) AS q FROM stock WHERE product_id = ? AND ${wf.sql}`,
            args: [line.productId, ...wf.args] as any
          })
          const remaining = Number((stockRs.rows[0] as any).q)
          const minQty = Number(prod.reorder_point) || 0
          if (remaining > minQty) continue
          const openRs = await tx.execute({
            sql: "SELECT 1 FROM purchase_requests WHERE product_id = ? AND status = 'pending' AND branch_id = ? LIMIT 1",
            args: [line.productId, branchId]
          })
          if (openRs.rows.length) continue
          const reorderQty = Number(prod.reorder_qty) || 0
          const needed = reorderQty > 0 ? reorderQty : Math.max(1, 2 * minQty - remaining)
          await tx.execute({
            sql: `INSERT INTO purchase_requests (product_id, product_name, barcode, qty, unit_cost, vendor_id, sales_invoice_id, branch_id, note)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [line.productId, prod.name, prod.barcode ?? null, needed, Number(prod.cost_price) || 0, prod.vendor_id ?? null, invoiceId, branchId, `وصل للحد الأدنى (الرصيد ${remaining} والحد ${minQty})`]
          })
          continue
        }
        await tx.execute({
          sql: `INSERT INTO purchase_requests (product_id, product_name, barcode, qty, unit_cost, vendor_id, sales_invoice_id, branch_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [line.productId, prod.name, prod.barcode ?? null, line.qty, Number(prod.cost_price) || 0, prod.vendor_id ?? null, invoiceId, branchId]
        })
      }
    }

    if (settlementVendorId && settledAmount > 0) {
      await tx.execute({
        sql: 'UPDATE vendors SET balance = balance - ? WHERE id = ?',
        args: [settledAmount, settlementVendorId]
      })
      await tx.execute({
        sql: `INSERT INTO party_settlements (customer_id, vendor_id, amount, sales_invoice_id, user_id)
              VALUES (?, ?, ?, ?, ?)`,
        args: [customerId, settlementVendorId, settledAmount, invoiceId, cashierId]
      })
    }

    if (!isWalkInSelection && (redeemPoints > 0 || earnedPoints > 0)) {
      await tx.execute({
        sql: 'UPDATE customers SET loyalty_points = loyalty_points - ? + ? WHERE id = ?',
        args: [redeemPoints, earnedPoints, customerId]
      })
    }

    await tx.commit()

    if (!isWalkInSelection && !input.skipWhatsApp) {
      notifySaleByWhatsApp(customerId, invoiceId, number, total).catch(() => {})
    }

    return { ok: true, invoiceId, invoiceNumber: number, total }
  } catch (err: any) {
    await tx.rollback()
    return { ok: false, error: err?.message ?? 'حدث خطأ أثناء إتمام عملية البيع' }
  }
}
