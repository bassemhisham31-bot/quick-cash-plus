// المرحلة 088 (ويب — فرع elnasr) — صنف «بيتخصم من صنف رئيسي»:
//   - products.stock_source_id = الصنف الرئيسي (زيت أولين بالكيلو)، stock_source_qty = الوحدة بتخصم كام منه (جركن 18 كيلو = 18).
//   - الصنف المربوط مالوش رصيد خاص: أي حركة عليه (بيع/مرتجع/مسح/شراء/إذن/نقل) الـtriggers بتحوّلها للرئيسي × المعامل في نفس المخزن،
//     وبتسجّل حركة مقابلة للرئيسي. (recursive_triggers مقفول افتراضيًا فتصفير رصيد الفرعي جوه الـtrigger مابيلفّش.)
const linked = (id: string): string =>
  `EXISTS (SELECT 1 FROM products WHERE id = ${id} AND stock_source_id IS NOT NULL AND stock_source_qty > 0)`

const redirect = (delta: string): string => `
  INSERT INTO stock (product_id, warehouse_id, quantity)
    SELECT p.stock_source_id, NEW.warehouse_id, 0 FROM products p
    WHERE p.id = NEW.product_id
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.product_id = p.stock_source_id AND s.warehouse_id = NEW.warehouse_id);
  UPDATE stock SET quantity = quantity + (${delta}) * (SELECT stock_source_qty FROM products WHERE id = NEW.product_id)
    WHERE product_id = (SELECT stock_source_id FROM products WHERE id = NEW.product_id) AND warehouse_id = NEW.warehouse_id;
  UPDATE stock SET quantity = 0 WHERE product_id = NEW.product_id AND warehouse_id = NEW.warehouse_id;
`

export const migration088ProductStockSource = `
ALTER TABLE products ADD COLUMN stock_source_id INTEGER;
ALTER TABLE products ADD COLUMN stock_source_qty REAL NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_products_stock_source ON products(stock_source_id);

CREATE TRIGGER trg_stock_source_update AFTER UPDATE OF quantity ON stock
WHEN NEW.quantity <> OLD.quantity AND ${linked('NEW.product_id')}
BEGIN ${redirect('NEW.quantity - OLD.quantity')} END;

CREATE TRIGGER trg_stock_source_insert AFTER INSERT ON stock
WHEN NEW.quantity <> 0 AND ${linked('NEW.product_id')}
BEGIN ${redirect('NEW.quantity')} END;

CREATE TRIGGER trg_stock_source_movement AFTER INSERT ON stock_movements
WHEN ${linked('NEW.product_id')}
BEGIN
  INSERT INTO stock_movements (product_id, warehouse_id, type, qty, ref_type, ref_id, user_id)
    SELECT p.stock_source_id, NEW.warehouse_id, NEW.type, NEW.qty * p.stock_source_qty, NEW.ref_type, NEW.ref_id, NEW.user_id
    FROM products p WHERE p.id = NEW.product_id;
END;
`
