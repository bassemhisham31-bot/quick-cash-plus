/** جدولة النسخ الاحتياطي التلقائي: مستحقة لو مفيش نسخة أو عدّت الفترة، ومتأخرة بعد إعادة التشغيل تتعمل (مش تستنى فترة كاملة تاني) */
import { existsSync, mkdirSync, rmSync, readdirSync } from 'fs'
import { join } from 'path'
import { initDatabaseAtPath, getDb } from '../src/main/db'
import { isBackupDue, runLocalBackup } from '../src/main/services/backup'
import { getBackupSettings } from '../src/main/services/settings'

const DATA_DIR = join(process.cwd(), 'data', 'backup-schedule-test')
process.env.QCP_DATA_DIR = DATA_DIR
process.env.QCP_BACKUP_DIR = join(DATA_DIR, 'backups')
let failed = 0
const assert = (c: boolean, m: string): void => { if (!c) failed++; console.log(c ? `  ✅ ${m}` : `  ❌ ${m}`) }

const sqliteUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true })
  mkdirSync(DATA_DIR, { recursive: true })
  await initDatabaseAtPath(join(DATA_DIR, 't.sqlite'))

  const now = Date.parse('2026-12-13T06:41:35Z')
  const H = 3600 * 1000
  console.log('1) متى تكون النسخة مستحقة')
  assert(isBackupDue(null, 24, now), 'مفيش نسخة قبل كده → مستحقة')
  assert(isBackupDue('', 24, now), 'نص فاضي → مستحقة')
  assert(isBackupDue('مش تاريخ', 24, now), 'قيمة بايظة → مستحقة (أأمن)')
  assert(!isBackupDue(sqliteUtc(now - 1 * H), 24, now), 'من ساعة → مش مستحقة')
  assert(!isBackupDue('2026-12-12 06:47:25', 24, now - 1000 * 0), 'حالة السيرفر الحقيقية (23س54د) → لسه مش مستحقة، والفحص الدوري هيلقطها بعد 6 دقايق')
  assert(isBackupDue('2026-12-12 06:47:25', 24, now + 7 * 60 * 1000), 'بعد 6 دقايق من حالة السيرفر → مستحقة (كان ينتظر 48 ساعة)')
  assert(isBackupDue(sqliteUtc(now - 24 * H), 24, now), 'بالظبط 24 ساعة → مستحقة')
  assert(isBackupDue(sqliteUtc(now - 7 * H), 6, now), 'الفترة 6 ساعات وعدّى 7 → مستحقة')
  assert(!isBackupDue(sqliteUtc(now - 5 * H), 6, now), 'الفترة 6 ساعات وعدّى 5 → مش مستحقة')

  console.log('2) نسخة حقيقية بتحدّث آخر نسخة')
  const before = await getBackupSettings()
  assert(before.autoBackupEnabled === true && before.lastBackupAt === null, 'النسخ التلقائي شغال ومفيش نسخة قبل كده')
  assert(isBackupDue(before.lastBackupAt, before.frequencyHours), 'مستحقة قبل أول نسخة')
  const r = await runLocalBackup()
  assert(r.ok === true, 'النسخة اتعملت')
  const after = await getBackupSettings()
  assert(!!after.lastBackupAt, 'آخر نسخة اتسجلت')
  assert(!isBackupDue(after.lastBackupAt, after.frequencyHours), 'بعد النسخة مباشرة → مش مستحقة')
  assert(readdirSync(process.env.QCP_BACKUP_DIR!).filter((f) => f.endsWith('.sqlite')).length === 1, 'ملف نسخة واحد في المجلد')
  await getDb().execute("UPDATE backup_settings SET last_backup_at = datetime('now', '-25 hours') WHERE id = 1")
  const old = await getBackupSettings()
  assert(isBackupDue(old.lastBackupAt, old.frequencyHours), 'نسخة عمرها 25 ساعة → مستحقة')

  console.log(`\nالنتيجة: ${failed === 0 ? 'كله نجح' : failed + ' فشل'}`)
  process.exit(failed === 0 ? 0 : 1)
}
main().catch((e) => { console.error(e); process.exit(1) })
