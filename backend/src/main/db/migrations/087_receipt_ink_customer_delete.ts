// المرحلة 087 (ويب — فرع elnasr) — اختيارين في إعدادات شاشة البيع:
//   - receipt_ink: تقل حبر الإيصال الحراري (normal / heavy / extra) — الافتراضي heavy (الشكل الحالي).
//   - customer_delete_all_users: حذف العملاء (رصيد صفر) لأي مستخدم = 1 (الافتراضي)، 0 = للأدمن بس.
export const migration087ReceiptInkCustomerDelete = `
ALTER TABLE pos_ui_settings ADD COLUMN receipt_ink TEXT NOT NULL DEFAULT 'heavy';
ALTER TABLE pos_ui_settings ADD COLUMN customer_delete_all_users INTEGER NOT NULL DEFAULT 1;
`
