import { getStockSource } from './stockSource'
import { getDb } from '../db'
import { getDefaultWarehouseId } from '../db/seed'
import { branchWarehouseFilter, requireBranchId } from './branchScope'
import { assertWarehouseInScope } from './branches'
import type {
  BulkPriceUpdateItem,
  BulkPriceUpdateResult,
  Category,
  Product,
  ProductImportResult,
  ProductInput,
  ProductUpdateInput,
  Unit,
  Warehouse
} from '../../shared/types'

export async function listCategories(): Promise<Category[]> {
  const db = getDb()
  const rs = await db.execute(
    'SELECT id, name, parent_id AS parentId FROM categories WHERE deleted_at IS NULL ORDER BY name'
  )
  return rs.rows.map((r: any) => ({ id: Number(r.id), name: r.name, parentId: r.parentId != null ? Number(r.parentId) : null }))
}

export async function createCategory(name: string, parentId: number | null): Promise<Category> {
  const db = getDb()
  const rs = await db.execute({
    sql: 'INSERT INTO categories (name, parent_id) VALUES (?, ?)',
    args: [name, parentId]
  })
  return { id: Number(rs.lastInsertRowid), name, parentId }
}

export async function listUnits(): Promise<Unit[]> {
  const db = getDb()
  const rs = await db.execute('SELECT id, name, factor FROM units ORDER BY id')
  return rs.rows.map((r: any) => ({ id: Number(r.id), name: r.name, factor: Number(r.factor) }))
}

export async function createUnit(name: string, factor: number): Promise<Unit> {
  const db = getDb()
  const rs = await db.execute({ sql: 'INSERT INTO units (name, factor) VALUES (?, ?)', args: [name, factor] })
  return { id: Number(rs.lastInsertRowid), name, factor }
}

const WAREHOUSE_SELECT = `SELECT w.id, w.name, w.is_default AS isDefault, w.branch_id AS branchId, COALESCE(b.name, 'الفرع الرئيسي') AS branchName
   FROM warehouses w LEFT JOIN branches b ON b.id = w.branch_id`

function mapWarehouse(r: any): Warehouse {
  return { id: Number(r.id), name: r.name, isDefault: !!r.isDefault, branchId: Number(r.branchId), branchName: String(r.branchName) }
}

/** مخازن الفرع الحالي (أو كل المخازن لو من غير نطاق فرع) */
export async function listWarehouses(): Promise<Warehouse[]> {
  const db = getDb()
  const bf = branchWarehouseFilter('w.id')
  const rs = await db.execute({ sql: `${WAREHOUSE_SELECT} WHERE ${bf.sql} ORDER BY w.is_default DESC, w.name`, args: bf.args as any })
  return rs.rows.map(mapWarehouse)
}

/** كل المخازن في كل الفروع — لاختيار مخزن الوجهة في نقل البضاعة بين الفروع */
export async function listAllWarehouses(): Promise<Warehouse[]> {
  const rs = await getDb().execute(`${WAREHOUSE_SELECT} ORDER BY w.branch_id, w.is_default DESC, w.name`)
  return rs.rows.map(mapWarehouse)
}

export async function createWarehouse(name: string): Promise<Warehouse> {
  const db = getDb()
  const branchId = requireBranchId()
  const rs = await db.execute({ sql: 'INSERT INTO warehouses (name, is_default, branch_id) VALUES (?, 0, ?)', args: [name, branchId] })
  return { id: Number(rs.lastInsertRowid), name, isDefault: false, branchId }
}

export async function nextAutoBarcode(): Promise<string> {
  const db = getDb()
  const rs = await db.execute(
    "SELECT MAX(CAST(barcode AS INTEGER)) AS m FROM products WHERE barcode GLOB '[0-9]*'"
  )
  const current = (rs.rows[0] as any)?.m
  const next = (current != null ? Number(current) : 200000000) + 1
  return String(next)
}

/**
 * تعديل سريع لرصيد صنف من شاشة الأصناف: 'add' يزوّد/ينقص الكمية، 'set' يخلّي الرصيد = الكمية (جرد).
 * بيتسجل كحركة 'adjustment' عشان تبان في تقارير حركة الصنف. بيرجع الرصيد الجديد.
 */
export async function adjustProductStock(
  productId: number,
  warehouseId: number,
  mode: 'add' | 'set',
  qty: number,
  userId: number
): Promise<number> {
  if (!Number.isFinite(qty)) throw new Error('الكمية غير صحيحة')
  await assertWarehouseInScope(warehouseId)
  const db = getDb()
  if (await getStockSource(db, productId)) throw new Error('الصنف ده بيتخصم من صنف رئيسي — عدّل رصيد الرئيسي')
  const tx = await db.transaction('write')
  try {
    const rs = await tx.execute({
      sql: 'SELECT quantity FROM stock WHERE product_id = ? AND warehouse_id = ?',
      args: [productId, warehouseId]
    })
    const current = rs.rows[0] ? Number((rs.rows[0] as any).quantity) : 0
    const delta = mode === 'set' ? qty - current : qty
    if (delta !== 0) {
      await tx.execute({
        sql: `INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, ?)
              ON CONFLICT(product_id, warehouse_id) DO UPDATE SET quantity = quantity + ?`,
        args: [productId, warehouseId, delta, delta]
      })
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, user_id)
              VALUES (?, ?, 'adjustment', ?, 'quick_adjust', ?)`,
        args: [productId, warehouseId, delta, userId]
      })
    }
    await tx.commit()
    return current + delta
  } catch (err) {
    await tx.rollback()
    throw err
  }
}

export async function deleteProduct(id: number): Promise<void> {
  const db = getDb()
  const rs = await db.execute({ sql: 'SELECT id FROM products WHERE id = ? AND deleted_at IS NULL', args: [id] })
  if (!rs.rows[0]) throw new Error('الصنف غير موجود')
  await assertNotStockSource(db, [id])
  await db.execute({ sql: "UPDATE products SET deleted_at = datetime('now') WHERE id = ?", args: [id] })
}

export async function deleteProducts(ids: number[]): Promise<number> {
  const list = [...new Set((ids ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (list.length === 0) return 0
  const db = getDb()
  await assertNotStockSource(db, list)
  const ph = list.map(() => '?').join(',')
  const rs = await db.execute({ sql: `UPDATE products SET deleted_at = datetime('now') WHERE deleted_at IS NULL AND id IN (${ph})`, args: list })
  return rs.rowsAffected
}

export async function deleteCategories(ids: number[]): Promise<number> {
  const list = [...new Set((ids ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (list.length === 0) return 0
  const db = getDb()
  const ph = list.map(() => '?').join(',')
  await db.execute({ sql: `UPDATE products SET category_id = NULL WHERE category_id IN (${ph})`, args: list })
  await db.execute({ sql: `UPDATE categories SET parent_id = NULL WHERE parent_id IN (${ph})`, args: list })
  const rs = await db.execute({ sql: `UPDATE categories SET deleted_at = datetime('now') WHERE deleted_at IS NULL AND id IN (${ph})`, args: list })
  return rs.rowsAffected
}

export async function listProducts(search = '', warehouseId?: number): Promise<Product[]> {
  const db = getDb()
  await assertWarehouseInScope(warehouseId)
  const resolvedWarehouseId = warehouseId ?? (await getDefaultWarehouseId(db))
  const term = `%${search.trim()}%`
  const rs = await db.execute({
    sql: `SELECT p.id, p.name, p.barcode, p.category_id AS categoryId, p.unit_id AS unitId, p.vendor_id AS vendorId,
                 p.cost_price AS costPrice, p.retail_price AS retailPrice,
                 p.reorder_point AS reorderPoint, p.is_active AS isActive,
                 p.expiry_date AS expiryDate, p.serial_number AS serialNumber,
                 p.show_in_pos AS showInPos, p.serial_tracking_enabled AS serialTrackingEnabled,
                 p.image_data_url AS imageDataUrl,
                 p.is_service AS isService, p.commission_enabled AS commissionEnabled,
                 p.commission_percent AS commissionPercent, p.commission_min AS commissionMin,
                 p.purchase_mode AS purchaseMode, p.reorder_qty AS reorderQty,
                 p.parent_product_id AS parentProductId, p.units_per_parent AS unitsPerParent,
                 COALESCE((SELECT ps.quantity FROM stock ps WHERE ps.product_id = p.parent_product_id AND ps.warehouse_id = ?), 0) AS parentQuantity,
                 COALESCE(s.quantity, 0) AS quantity,
                 p.stock_source_id AS stockSourceId, p.stock_source_qty AS stockSourceQty,
                 COALESCE((SELECT ms.quantity FROM stock ms WHERE ms.product_id = p.stock_source_id AND ms.warehouse_id = ?), 0) AS sourceQuantity,
                 (SELECT m.cost_price FROM products m WHERE m.id = p.stock_source_id) AS sourceCost,
                 (SELECT price FROM product_prices WHERE product_id = p.id AND tier = 'wholesale') AS wholesalePrice,
                 (SELECT price FROM product_prices WHERE product_id = p.id AND tier = 'wholesale2') AS wholesale2Price,
                 (SELECT price FROM product_prices WHERE product_id = p.id AND tier = 'pack') AS packPrice
          FROM products p
          LEFT JOIN stock s ON s.product_id = p.id AND s.warehouse_id = ?
          WHERE p.deleted_at IS NULL
            AND (? = '%%' OR p.name LIKE ? OR p.barcode LIKE ?)
          ORDER BY p.name`,
    args: [resolvedWarehouseId, resolvedWarehouseId, resolvedWarehouseId, term, term, term]
  })

  return rs.rows.map((r: any) => {
    // الصنف المربوط برئيسي: المتاح = رصيد الرئيسي ÷ المعامل (وحدات كاملة)، والتكلفة = تكلفة الرئيسي × المعامل
    const sourceQty = r.stockSourceId != null ? Number(r.stockSourceQty) || 0 : 0
    const linked = sourceQty > 0
    return {
    id: Number(r.id),
    name: r.name,
    barcode: r.barcode,
    categoryId: r.categoryId != null ? Number(r.categoryId) : null,
    unitId: r.unitId != null ? Number(r.unitId) : null,
    vendorId: r.vendorId != null ? Number(r.vendorId) : null,
    costPrice: linked ? Math.round((Number(r.sourceCost) || 0) * sourceQty * 100) / 100 : Number(r.costPrice),
    retailPrice: Number(r.retailPrice),
    prices: {
      wholesale: r.wholesalePrice != null ? Number(r.wholesalePrice) : null,
      wholesale2: r.wholesale2Price != null ? Number(r.wholesale2Price) : null,
      pack: r.packPrice != null ? Number(r.packPrice) : null
    },
    quantity: linked ? Math.trunc(Number(r.sourceQuantity) / sourceQty + 1e-9) : Number(r.quantity),
    stockSourceId: linked ? Number(r.stockSourceId) : null,
    stockSourceQty: linked ? sourceQty : 0,
    reorderPoint: Number(r.reorderPoint),
    isActive: !!r.isActive,
    expiryDate: r.expiryDate ?? null,
    serialNumber: r.serialNumber ?? null,
    showInPos: !!r.showInPos,
    serialTrackingEnabled: !!r.serialTrackingEnabled,
    imageDataUrl: r.imageDataUrl ?? null,
    isService: !!r.isService,
    commissionEnabled: !!r.isService && !!r.commissionEnabled,
    commissionPercent: Number(r.commissionPercent) || 0,
    commissionMin: Number(r.commissionMin) || 0,
    purchaseMode: (['every_sale', 'min_stock', 'none'].includes(r.purchaseMode) ? r.purchaseMode : 'every_sale') as Product['purchaseMode'],
    reorderQty: Number(r.reorderQty) || 0,
    parentProductId: r.parentProductId != null && Number(r.unitsPerParent) > 0 ? Number(r.parentProductId) : null,
    unitsPerParent: r.parentProductId != null ? Number(r.unitsPerParent) || 0 : 0,
    parentQuantity: r.parentProductId != null ? Number(r.parentQuantity) || 0 : 0
    }
  })
}

/**
 * أعمدة «بيتخصم من صنف رئيسي» (stock_source_id, stock_source_qty) بعد التحقق: مستوى واحد بس، والرئيسي صنف عادي له رصيده.
 * undefined (شاشة تانية بتعدّل من غير الحقل) = نسيب الربط زي ما هو.
 */
async function sourceColumns(
  tx: { execute: (stmt: { sql: string; args: any[] }) => Promise<{ rows: unknown[] }> },
  selfId: number | null,
  input: { isService?: boolean; stockSourceId?: number | null; stockSourceQty?: number }
): Promise<[number | null, number]> {
  if (input.stockSourceId === undefined && selfId != null && !input.isService) {
    const cur = await getStockSource(tx, selfId)
    return cur ? [cur.sourceId, cur.qty] : [null, 0]
  }
  const sourceId = input.stockSourceId ? Number(input.stockSourceId) : null
  if (!sourceId || input.isService) return [null, 0]
  const qty = Number(input.stockSourceQty)
  if (!(qty > 0)) throw new Error('اكتب الوحدة دي بتخصم كام من الصنف الرئيسي (رقم أكبر من صفر)')
  if (selfId != null && sourceId === selfId) throw new Error('الصنف مايتخصمش من نفسه')
  const rs = await tx.execute({
    sql: `SELECT p.is_service, p.stock_source_id,
                 (SELECT 1 FROM products b WHERE b.id = p.parent_product_id AND b.deleted_at IS NULL) AS hasParent
          FROM products p WHERE p.id = ? AND p.deleted_at IS NULL`,
    args: [sourceId]
  })
  const source = rs.rows[0] as any
  if (!source) throw new Error('الصنف الرئيسي غير موجود')
  if (Number(source.is_service)) throw new Error('الصنف الرئيسي مايبقاش خدمة')
  if (source.stock_source_id != null) throw new Error('الصنف الرئيسي نفسه بيتخصم من صنف تاني — اختار الأصلي')
  if (source.hasParent) throw new Error('الصنف الرئيسي نفسه فرعي من وحدة أكبر — شيل الربط ده منه الأول')
  if (selfId != null) {
    const kids = await tx.execute({
      sql: 'SELECT 1 FROM products WHERE (stock_source_id = ? OR parent_product_id = ?) AND id <> ? AND deleted_at IS NULL LIMIT 1',
      args: [selfId, selfId, sourceId]
    })
    if (kids.rows.length) throw new Error('فيه أصناف تانية مربوطة بالصنف ده — مايبقاش هو نفسه مربوط برئيسي')
  }
  return [sourceId, qty]
}

/** ربط صنف له رصيد برئيسي: رصيده الخاص بيتصفّر (بحركة تسوية) قبل الربط — بعد كده المتاح منه من الرئيسي */
async function clearOwnStock(
  tx: { execute: (stmt: { sql: string; args: any[] }) => Promise<{ rows: unknown[] }> },
  productId: number
): Promise<void> {
  const rs = await tx.execute({ sql: 'SELECT warehouse_id, quantity FROM stock WHERE product_id = ? AND quantity <> 0', args: [productId] })
  for (const row of rs.rows as any[]) {
    await tx.execute({
      sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type) VALUES (?, ?, 'adjustment', ?, 'source_link')`,
      args: [productId, Number(row.warehouse_id), -Number(row.quantity)]
    })
  }
  await tx.execute({ sql: 'UPDATE stock SET quantity = 0 WHERE product_id = ?', args: [productId] })
}

/** مايتمسحش صنف رئيسي وفيه أصناف بتتخصم منه (إلا لو بتتمسح معاه) */
async function assertNotStockSource(db: ReturnType<typeof getDb>, ids: number[]): Promise<void> {
  const ph = ids.map(() => '?').join(',')
  const rs = await db.execute({
    sql: `SELECT m.name FROM products p JOIN products m ON m.id = p.stock_source_id
          WHERE p.deleted_at IS NULL AND p.stock_source_id IN (${ph}) AND p.id NOT IN (${ph}) LIMIT 1`,
    args: [...ids, ...ids]
  })
  const row = rs.rows[0] as any
  if (row) throw new Error(`«${row.name}» فيه أصناف بتتخصم منه — شيل الربط منها الأول`)
}

/**
 * أعمدة الصنف الفرعي (parent_product_id, units_per_parent) بعد التحقق: مستوى واحد بس (الكبير مايبقاش هو نفسه فرعي،
 * والصنف اللي ليه فروع مايبقاش فرعي)، والخدمة مالهاش وحدة كبيرة.
 */
async function parentColumns(
  tx: { execute: (stmt: { sql: string; args: any[] }) => Promise<{ rows: unknown[] }> },
  selfId: number | null,
  input: { isService?: boolean; parentProductId?: number | null; unitsPerParent?: number }
): Promise<[number | null, number]> {
  // شاشات تانية بتعدّل الصنف من غير الحقل ده (undefined) → نسيب الربط زي ما هو
  if (input.parentProductId === undefined && selfId != null && !input.isService) {
    const cur = await tx.execute({ sql: 'SELECT parent_product_id, units_per_parent FROM products WHERE id = ?', args: [selfId] })
    const row = cur.rows[0] as any
    return [row?.parent_product_id != null ? Number(row.parent_product_id) : null, Number(row?.units_per_parent) || 0]
  }
  const parentId = input.parentProductId ? Number(input.parentProductId) : null
  if (!parentId || input.isService) return [null, 0]
  const factor = Number(input.unitsPerParent)
  if (!(factor > 0)) throw new Error('اكتب الوحدة الكبيرة فيها كام من الصنف ده (رقم أكبر من صفر)')
  if (selfId != null && parentId === selfId) throw new Error('الصنف مايبقاش فرعي من نفسه')
  const rs = await tx.execute({
    sql: 'SELECT id, parent_product_id, is_service, stock_source_id FROM products WHERE id = ? AND deleted_at IS NULL',
    args: [parentId]
  })
  const parent = rs.rows[0] as any
  if (!parent) throw new Error('الصنف الكبير غير موجود')
  if (Number(parent.is_service)) throw new Error('الصنف الكبير مايبقاش خدمة')
  if (parent.stock_source_id != null) throw new Error('الصنف الكبير بيتخصم من صنف رئيسي — مالوش رصيد خاص')
  if (parent.parent_product_id != null) throw new Error('الصنف الكبير نفسه صنف فرعي — اختار الصنف الأصلي')
  if (selfId != null) {
    const kids = await tx.execute({
      sql: 'SELECT 1 FROM products WHERE parent_product_id = ? AND deleted_at IS NULL LIMIT 1',
      args: [selfId]
    })
    if (kids.rows.length) throw new Error('الصنف ده ليه أصناف فرعية — مايبقاش هو نفسه فرعي')
  }
  return [parentId, factor]
}

/** أعمدة الخدمة (isService, commissionEnabled, commissionPercent, commissionMin): العمولة مش بتتفعّل إلا لو الصنف خدمة */
function serviceColumns(input: { isService?: boolean; commissionEnabled?: boolean; commissionPercent?: number; commissionMin?: number }): [number, number, number, number] {
  const isService = !!input.isService
  const commission = isService && !!input.commissionEnabled
  const percent = commission ? Math.min(100, Math.max(0, Number(input.commissionPercent) || 0)) : 0
  const min = commission ? Math.max(0, Number(input.commissionMin) || 0) : 0
  return [isService ? 1 : 0, commission ? 1 : 0, percent, min]
}

/** طريقة "مطلوب شراؤه" وكمية الشراء (الخدمة مالهاش مشتريات دايمًا) */
function purchaseColumns(input: { isService?: boolean; purchaseMode?: string; reorderQty?: number }): [string, number] {
  const mode = input.isService ? 'none' : ['every_sale', 'min_stock', 'none'].includes(String(input.purchaseMode)) ? String(input.purchaseMode) : 'every_sale'
  return [mode, Math.max(0, Number(input.reorderQty) || 0)]
}

export async function createProduct(input: ProductInput): Promise<Product> {
  const db = getDb()
  const warehouseId = input.warehouseId ?? (await getDefaultWarehouseId(db))
  const barcode = input.barcode.trim() || (await nextAutoBarcode())

  const tx = await db.transaction('write')
  let productId: number
  try {
    const source = await sourceColumns(tx, null, input)
    const openingQuantity = source[0] != null ? 0 : input.openingQuantity
    const info = await tx.execute({
      sql: `INSERT INTO products
              (name, barcode, category_id, unit_id, vendor_id, cost_price, retail_price, reorder_point, expiry_date, serial_number, show_in_pos, serial_tracking_enabled, image_data_url,
               is_service, commission_enabled, commission_percent, commission_min, purchase_mode, reorder_qty,
               parent_product_id, units_per_parent, stock_source_id, stock_source_qty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        input.name.trim(),
        barcode,
        input.categoryId,
        input.unitId,
        input.vendorId,
        input.costPrice,
        input.retailPrice,
        input.reorderPoint,
        input.expiryDate || null,
        input.serialNumber?.trim() || null,
        input.showInPos ? 1 : 0,
        input.serialTrackingEnabled ? 1 : 0,
        input.imageDataUrl || null,
        ...serviceColumns(input),
        ...purchaseColumns(input),
        ...(await parentColumns(tx, null, source[0] != null ? { ...input, parentProductId: null } : input)),
        ...source
      ]
    })
    productId = Number(info.lastInsertRowid)

    const tierPrices: Array<[string, number]> = [
      ['wholesale', input.wholesalePrice],
      ['wholesale2', input.wholesale2Price],
      ['pack', input.packPrice]
    ]
    for (const [tier, price] of tierPrices) {
      if (price && price > 0) {
        await tx.execute({
          sql: 'INSERT INTO product_prices (product_id, tier, price) VALUES (?, ?, ?)',
          args: [productId, tier, price]
        })
      }
    }

    await tx.execute({
      sql: 'INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (?, ?, ?)',
      args: [productId, warehouseId, openingQuantity]
    })

    if (openingQuantity !== 0) {
      await tx.execute({
        sql: `INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type)
              VALUES (?, ?, 'opening', ?, 'opening_balance')`,
        args: [productId, warehouseId, openingQuantity]
      })
    }

    await tx.commit()
  } catch (err) {
    await tx.rollback()
    throw err
  }

  const created = (await listProducts('', warehouseId)).find((p) => p.id === productId)
  if (!created) throw new Error('تعذر إنشاء المنتج')
  return created
}

export async function updateProduct(id: number, input: ProductUpdateInput): Promise<Product> {
  const db = getDb()
  const warehouseId = await getDefaultWarehouseId(db)

  const tx = await db.transaction('write')
  try {
    const source = await sourceColumns(tx, id, input)
    if (source[0] != null && !(await getStockSource(tx, id))) await clearOwnStock(tx, id)
    await tx.execute({
      sql: `UPDATE products
            SET name = ?, barcode = ?, category_id = ?, unit_id = ?, vendor_id = ?, cost_price = ?, retail_price = ?,
                reorder_point = ?, expiry_date = ?, serial_number = ?, show_in_pos = ?, serial_tracking_enabled = ?,
                image_data_url = ?, is_service = ?, commission_enabled = ?, commission_percent = ?, commission_min = ?,
                purchase_mode = ?, reorder_qty = ?, parent_product_id = ?, units_per_parent = ?, stock_source_id = ?, stock_source_qty = ?, updated_at = datetime('now')
            WHERE id = ?`,
      args: [
        input.name.trim(),
        input.barcode.trim(),
        input.categoryId,
        input.unitId,
        input.vendorId,
        input.costPrice,
        input.retailPrice,
        input.reorderPoint,
        input.expiryDate || null,
        input.serialNumber?.trim() || null,
        input.showInPos ? 1 : 0,
        input.serialTrackingEnabled ? 1 : 0,
        input.imageDataUrl || null,
        ...serviceColumns(input),
        ...purchaseColumns(input),
        ...(await parentColumns(tx, id, source[0] != null ? { ...input, parentProductId: null } : input)),
        ...source,
        id
      ]
    })

    await tx.execute({ sql: 'DELETE FROM product_prices WHERE product_id = ?', args: [id] })
    const tierPrices: Array<[string, number]> = [
      ['wholesale', input.wholesalePrice],
      ['wholesale2', input.wholesale2Price],
      ['pack', input.packPrice]
    ]
    for (const [tier, price] of tierPrices) {
      if (price && price > 0) {
        await tx.execute({
          sql: 'INSERT INTO product_prices (product_id, tier, price) VALUES (?, ?, ?)',
          args: [id, tier, price]
        })
      }
    }

    await tx.commit()
  } catch (err) {
    await tx.rollback()
    throw err
  }

  const updated = (await listProducts('', warehouseId)).find((p) => p.id === id)
  if (!updated) throw new Error('تعذر تحديث المنتج')
  return updated
}

export async function bulkUpdatePricesAndImages(items: BulkPriceUpdateItem[]): Promise<BulkPriceUpdateResult> {
  const db = getDb()
  const tx = await db.transaction('write')
  try {
    for (const item of items) {
      await tx.execute({
        sql: `UPDATE products
              SET cost_price = ?, retail_price = ?, image_data_url = ?, updated_at = datetime('now')
              WHERE id = ? AND deleted_at IS NULL`,
        args: [item.costPrice, item.retailPrice, item.imageDataUrl, item.id]
      })
    }
    await tx.commit()
  } catch (err) {
    await tx.rollback()
    throw err
  }
  return { updated: items.length }
}

export async function bulkCreateProducts(inputs: ProductInput[]): Promise<ProductImportResult> {
  let created = 0
  const rowErrors: { row: number; message: string }[] = []

  for (let i = 0; i < inputs.length; i++) {
    try {
      if (!inputs[i].name.trim()) throw new Error('اسم الصنف مطلوب')
      await createProduct(inputs[i])
      created++
    } catch (err: any) {
      rowErrors.push({ row: i + 1, message: err?.message ?? 'خطأ غير معروف' })
    }
  }

  return { ok: true, created, updated: 0, rowErrors }
}

/** رصيد الأصناف في كل المخازن (لاختيار مخزن البيع لكل صنف في شاشة البيع) */
export async function getStockByWarehouse(productIds: number[]): Promise<{ productId: number; warehouseId: number; quantity: number }[]> {
  if (!productIds.length) return []
  const db = getDb()
  const bf = branchWarehouseFilter('warehouse_id')
  const ph = productIds.map(() => '?').join(',')
  // الصنف المربوط برئيسي: المتاح في كل مخزن = رصيد الرئيسي فيه ÷ المعامل
  const rs = await db.execute({
    sql: `SELECT productId, warehouseId, quantity FROM (
            SELECT product_id AS productId, warehouse_id AS warehouseId, quantity FROM stock
            WHERE product_id IN (${ph})
              AND product_id NOT IN (SELECT id FROM products WHERE stock_source_id IS NOT NULL AND stock_source_qty > 0)
            UNION ALL
            SELECT p.id, s.warehouse_id, CAST(s.quantity / p.stock_source_qty + 0.000001 AS INTEGER)
            FROM products p JOIN stock s ON s.product_id = p.stock_source_id
            WHERE p.id IN (${ph}) AND p.stock_source_qty > 0
          ) WHERE ${bf.sql.replace(/warehouse_id/g, 'warehouseId')}`,
    args: [...productIds, ...productIds, ...bf.args] as any
  })
  return (rs.rows as any[]).map((r) => ({ productId: Number(r.productId), warehouseId: Number(r.warehouseId), quantity: Number(r.quantity) }))
}
