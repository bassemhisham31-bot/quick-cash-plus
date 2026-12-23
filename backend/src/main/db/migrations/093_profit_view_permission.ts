// المرحلة 093 (ويب — فرع elnasr) — صلاحية «رؤية الأرباح» profit.view.
// عشان مفيش حاجة تتغير فجأة، أي مستخدم كان بيشوف اللوحة أو التقارير بياخدها، والأدمن يشيلها من اللي يحب.
export const migration093ProfitViewPermission = `
INSERT OR IGNORE INTO user_permissions (user_id, permission_code)
  SELECT DISTINCT user_id, 'profit.view' FROM user_permissions WHERE permission_code IN ('dashboard.view', 'reports.view');
`
