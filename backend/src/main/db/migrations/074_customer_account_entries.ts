// المرحلة 074 (ويب فقط) — خصم يدوي من رصيد العميل (تسوية/سماح) من غير أي حركة خزينة.
// جدول جديد بس (إضافة) — بيظهر في كشف حساب العميل كحركة دائنة وفي القيود (خصومات المبيعات / العملاء).

export const migration074CustomerAccountEntries = `
CREATE TABLE IF NOT EXISTS customer_account_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  note TEXT,
  user_id INTEGER,
  branch_id INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_customer_account_entries_customer ON customer_account_entries(customer_id);
`
