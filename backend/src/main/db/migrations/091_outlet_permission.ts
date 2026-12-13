// المرحلة 091 (ويب — فرع elnasr) — شاشة «المنفذ»: صلاحية مستقلة outlet.sell.
// عشان محدش يفقد شاشة كان بيشوفها، أي مستخدم معاه pos.sell بياخد outlet.sell كمان (الأدمن بياخد كل الصلاحيات أصلًا).
export const migration091OutletPermission = `
INSERT OR IGNORE INTO user_permissions (user_id, permission_code)
  SELECT user_id, 'outlet.sell' FROM user_permissions WHERE permission_code = 'pos.sell';
`
