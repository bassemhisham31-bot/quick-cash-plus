/** الأصناف اللي «بتتخصم من صنف رئيسي» (migration 088). التحويل نفسه بيحصل في الـtriggers — هنا القراءة بس. */
type Exec = { execute: (stmt: { sql: string; args: any[] }) => Promise<{ rows: unknown[] }> }

export interface StockSource {
  sourceId: number
  qty: number
}

export async function getStockSource(db: Exec, productId: number): Promise<StockSource | null> {
  const rs = await db.execute({ sql: 'SELECT stock_source_id, stock_source_qty FROM products WHERE id = ?', args: [productId] })
  const row = rs.rows[0] as any
  const qty = Number(row?.stock_source_qty) || 0
  return row?.stock_source_id != null && qty > 0 ? { sourceId: Number(row.stock_source_id), qty } : null
}

/** المتاح من الصنف في المخزن: رصيده، أو (للمربوط) رصيد الرئيسي ÷ المعامل */
export async function availableStock(db: Exec, productId: number, warehouseId: number): Promise<number> {
  const source = await getStockSource(db, productId)
  const rs = await db.execute({
    sql: 'SELECT quantity FROM stock WHERE product_id = ? AND warehouse_id = ?',
    args: [source?.sourceId ?? productId, warehouseId]
  })
  const quantity = rs.rows[0] ? Number((rs.rows[0] as any).quantity) : 0
  return source ? quantity / source.qty + 1e-9 : quantity
}

/** تكلفة الوحدة وقت البيع/المرتجع: للمربوط = تكلفة الرئيسي × المعامل */
export async function unitCost(db: Exec, productId: number): Promise<number> {
  const rs = await db.execute({
    sql: `SELECT CASE WHEN p.stock_source_id IS NOT NULL AND p.stock_source_qty > 0
                      THEN COALESCE(m.cost_price, 0) * p.stock_source_qty ELSE p.cost_price END AS cost
          FROM products p LEFT JOIN products m ON m.id = p.stock_source_id WHERE p.id = ?`,
    args: [productId]
  })
  return Number((rs.rows[0] as any)?.cost) || 0
}
