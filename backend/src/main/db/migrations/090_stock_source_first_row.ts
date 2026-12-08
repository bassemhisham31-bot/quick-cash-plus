// المرحلة 090 (ويب — فرع elnasr) — إصلاح في 088: أول حركة على صنف مربوط مالوش سطر رصيد في المخزن كانت بتتلغي.
// السبب: trigger الإدخال كان بيصفّر السطر بـUPDATE، وده بيشغّل trigger التعديل فيرجّع اللي اتخصم من الرئيسي.
// (recursive_triggers المقفول بيمنع الـtrigger يشغّل نفسه بس، مش يشغّل trigger تاني.)
// الحل: السطر يتمسح ويتعمل من جديد بصفر — لا المسح ولا إدخال الصفر بيشغّلوا أي trigger.
const linked = `EXISTS (SELECT 1 FROM products WHERE id = NEW.product_id AND stock_source_id IS NOT NULL AND stock_source_qty > 0)`

export const migration090StockSourceFirstRow = `
DROP TRIGGER IF EXISTS trg_stock_source_insert;

CREATE TRIGGER trg_stock_source_insert AFTER INSERT ON stock
WHEN NEW.quantity <> 0 AND ${linked}
BEGIN
  INSERT INTO stock (product_id, warehouse_id, quantity)
    SELECT p.stock_source_id, NEW.warehouse_id, 0 FROM products p
    WHERE p.id = NEW.product_id
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.product_id = p.stock_source_id AND s.warehouse_id = NEW.warehouse_id);
  UPDATE stock SET quantity = quantity + NEW.quantity * (SELECT stock_source_qty FROM products WHERE id = NEW.product_id)
    WHERE product_id = (SELECT stock_source_id FROM products WHERE id = NEW.product_id) AND warehouse_id = NEW.warehouse_id;
  DELETE FROM stock WHERE product_id = NEW.product_id AND warehouse_id = NEW.warehouse_id;
  INSERT INTO stock (product_id, warehouse_id, quantity) VALUES (NEW.product_id, NEW.warehouse_id, 0);
END;
`
