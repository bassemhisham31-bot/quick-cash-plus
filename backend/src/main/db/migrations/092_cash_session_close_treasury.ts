// المرحلة 092 (ويب — فرع elnasr) — الخزينة اللي اتقفلت عليها الوردية، عشان ورقة الإقفال المطبوعة
// تعرض نفس سطور شاشة الإقفال (حركات نفس الخزينة) حتى بعد الإقفال.
export const migration092CashSessionCloseTreasury = `
ALTER TABLE cash_sessions ADD COLUMN close_treasury_id INTEGER;
`
