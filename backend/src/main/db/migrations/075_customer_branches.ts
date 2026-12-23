// المرحلة 075 (ويب فقط) — كل عميل تابع لفرع (بيشتغل لما ميزة الفروع تكون مفعّلة).
// العملاء الموجودين بيفضلوا على الفرع الرئيسي (1) والأدمن بينقلهم بنفسه من شاشة العملاء.

export const migration075CustomerBranches = `
ALTER TABLE customers ADD COLUMN branch_id INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_customers_branch ON customers(branch_id);
`
