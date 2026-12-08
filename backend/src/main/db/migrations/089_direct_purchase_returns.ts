// المرحلة 089 (ويب — فرع elnasr) — مرتجع مشتريات بدون فاتورة: أصناف + مورد (مطلوب)،
// المخزون بيقل من المخزن المختار والقيمة بتتخصم من حساب المورد (مفيش رد نقدي).
// جداول منفصلة عن purchase_returns (اللي لازم لها فاتورة شراء) — زي direct_sales_returns في 075.

export const migration089DirectPurchaseReturns = `
CREATE TABLE IF NOT EXISTS direct_purchase_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT,
  vendor_id INTEGER NOT NULL REFERENCES vendors(id),
  warehouse_id INTEGER NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  balance_before REAL NOT NULL DEFAULT 0,
  note TEXT,
  user_id INTEGER REFERENCES users(id),
  branch_id INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_direct_purchase_returns_vendor ON direct_purchase_returns(vendor_id);

CREATE TABLE IF NOT EXISTS direct_purchase_return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES direct_purchase_returns(id),
  product_id INTEGER NOT NULL,
  product_name TEXT NOT NULL,
  qty REAL NOT NULL,
  unit_price REAL NOT NULL,
  amount REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_direct_purchase_return_items_return ON direct_purchase_return_items(return_id);
`
