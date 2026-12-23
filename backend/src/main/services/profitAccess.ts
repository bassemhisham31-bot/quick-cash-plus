import { AsyncLocalStorage } from 'async_hooks'
import { getDb } from '../db'

/** رقم المستخدم صاحب الطلب الحالي (السيرفر بيحطه لكل نداء) */
export const requestUser = new AsyncLocalStorage<number>()

/**
 * صلاحية «رؤية الأرباح»: بتتراجع من القاعدة (مش من التوكن) عشان شيلها يشتغل فورًا من غير ما المستخدم يخرج ويدخل.
 * من غير طلب (مهام داخلية/اختبارات) مفيش تقييد.
 */
export async function canViewProfit(): Promise<boolean> {
  const userId = requestUser.getStore()
  if (userId === undefined) return true
  const rs = await getDb().execute({
    sql: `SELECT 1 FROM users u WHERE u.id = ? AND (u.role = 'admin'
            OR EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id = u.id AND p.permission_code = 'profit.view'))`,
    args: [userId]
  })
  return rs.rows.length > 0
}
