// المرحلة 086 (ويب — فرع elnasr) — خزينة "سداد موردين فقط" (خزينة الخصومات): ماتدخلش في الورديات/المبيعات/المصروفات، بتتصرف على سداد الموردين بس.
export const migration086VendorOnlyTreasury = `
ALTER TABLE treasuries ADD COLUMN vendor_only INTEGER NOT NULL DEFAULT 0;
UPDATE treasuries SET vendor_only = 1 WHERE deleted_at IS NULL AND name LIKE '%خصومات%';
`
