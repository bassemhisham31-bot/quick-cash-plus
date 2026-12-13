import { copyFile, mkdir, readdir, stat, unlink } from 'fs/promises'
import { existsSync } from 'fs'
import { join, resolve, sep } from 'path'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import { getDb, getDbPath } from '../db'
import { getBackupSettings } from './settings'
import type { BackupFileInfo, BackupResult } from '../../shared/types'

/**
 * على الويب مسار النسخ الاحتياطي بيحدده السيرفر (QCP_BACKUP_DIR) — مش مسار بيتكتب من الواجهة. قبل كده إعداد "backupFolder"
 * والاسترجاع كانوا بيقبلوا أي مسار على السيرفر (يعني أدمن عميل كان يقدر يقرأ/يكتب ملفات عميل تاني).
 */
async function resolveBackupFolder(): Promise<string> {
  return join(process.env.QCP_BACKUP_DIR ?? join(process.cwd(), 'data', 'backups'))
}

/** النسخ الاحتياطي بنسخ ملف حاليًا بيشتغل بس لما قاعدة البيانات ملف SQLite محلي (وضع التطوير) — لو متصلة بـTurso (سيرفر بعيد)، Turso نفسه بيوفر نسخ احتياطي/point-in-time recovery، والنسخ اليدوي ده هيتصمم من جديد في مرحلة لاحقة (Cloudflare R2). */
export async function runLocalBackup(): Promise<BackupResult> {
  const db = getDb()
  try {
    const dbPathCheck = getDbPath()
    if (/^(libsql|https?):\/\//.test(dbPathCheck)) {
      return { ok: false, error: 'قاعدة البيانات متصلة بسيرفر بعيد (Turso) — النسخ الاحتياطي المحلي غير مدعوم في هذه الحالة بعد' }
    }

    const folder = await resolveBackupFolder()
    if (!existsSync(folder)) await mkdir(folder, { recursive: true })

    const dbPath = getDbPath()
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const destPath = join(folder, `quick-cash-plus-backup-${timestamp}.sqlite`)
    // VACUUM INTO بيعمل نسخة متسقة وذرّية من نفس الاتصال الحي (مفيش اتصال تاني بالملف ولا نسخ ملف شغال فيه كتابة)
    await db.execute(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`)

    const info = await stat(destPath)
    await db.execute({
      sql: `INSERT INTO backup_log (type, file_path, size_bytes, status) VALUES ('local', ?, ?, 'success')`,
      args: [destPath, info.size]
    })
    await db.execute("UPDATE backup_settings SET last_backup_at = datetime('now') WHERE id = 1")

    await pruneOldBackups(folder)

    return { ok: true, filePath: destPath }
  } catch (err: any) {
    const message = err?.message ?? 'تعذر إنشاء النسخة الاحتياطية'
    try {
      await db.execute({
        sql: `INSERT INTO backup_log (type, status, error) VALUES ('local', 'failed', ?)`,
        args: [message]
      })
    } catch {
      // تجاهل فشل تسجيل الخطأ نفسه
    }
    return { ok: false, error: message }
  }
}

/**
 * نسخة كاملة لحظية من قاعدة البيانات في ملف مؤقت — للتحميل على جهاز العميل (الأدمن بس، من server.ts).
 * نفس طريقة النسخ الدوري (VACUUM INTO من الاتصال الحي). اللي بينادي مسؤول يمسح الملف بعد الإرسال.
 */
export async function createDownloadSnapshot(): Promise<{ filePath: string; fileName: string }> {
  if (/^(libsql|https?):\/\//.test(getDbPath())) throw new Error('قاعدة البيانات على سيرفر بعيد — التحميل غير مدعوم')
  const dir = join(tmpdir(), 'qcp-download')
  if (!existsSync(dir)) await mkdir(dir, { recursive: true })
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const fileName = `quick-cash-plus-backup-${stamp}.sqlite`
  const filePath = join(dir, `${randomBytes(8).toString('hex')}-${fileName}`)
  await getDb().execute(`VACUUM INTO '${filePath.replace(/'/g, "''")}'`)
  return { filePath, fileName }
}

async function pruneOldBackups(folder: string): Promise<void> {
  const settings = await getBackupSettings()
  const files = await listBackups(folder)
  const excess = files.slice(settings.keepCount)
  for (const f of excess) {
    await unlink(f.filePath).catch(() => {})
  }
}

export async function listBackups(folderOverride?: string): Promise<BackupFileInfo[]> {
  const folder = folderOverride ?? (await resolveBackupFolder())
  if (!existsSync(folder)) return []

  const names = await readdir(folder)
  const sqliteFiles = names.filter((n) => n.endsWith('.sqlite'))
  const infos = await Promise.all(
    sqliteFiles.map(async (name) => {
      const filePath = join(folder, name)
      const info = await stat(filePath)
      return { fileName: name, filePath, sizeBytes: info.size, createdAt: info.mtime.toISOString() }
    })
  )
  return infos.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** يستبدل ملف قاعدة البيانات الحالي بنسخة احتياطية، ثم ينهي عملية السيرفر — متوقَّع أن يكون مُدار بـPM2 (أو مشابه) عشان يعيد تشغيلها تلقائيًا. */
export async function restoreBackup(filePath: string): Promise<BackupResult> {
  try {
    const folder = resolve(await resolveBackupFolder())
    const target = resolve(String(filePath ?? ''))
    if (!target.startsWith(folder + sep) || !target.endsWith('.sqlite')) return { ok: false, error: 'مسار النسخة الاحتياطية غير مسموح' }
    if (!existsSync(target)) return { ok: false, error: 'الملف غير موجود' }

    const dbPath = getDbPath()
    if (/^(libsql|https?):\/\//.test(dbPath)) {
      return { ok: false, error: 'قاعدة البيانات متصلة بسيرفر بعيد (Turso) — الاسترجاع من ملف محلي غير مدعوم في هذه الحالة بعد' }
    }
    const db = getDb()
    await (db as any).close?.()

    await copyFile(target, dbPath)
    for (const suffix of ['-wal', '-shm']) {
      const p = `${dbPath}${suffix}`
      if (existsSync(p)) await unlink(p).catch(() => {})
    }

    setTimeout(() => process.exit(0), 200)
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'تعذر استرجاع النسخة الاحتياطية' }
  }
}

let scheduledTimer: ReturnType<typeof setInterval> | null = null
let backupRunning = false

/** كل قد إيه نفحص لو النسخة الاحتياطية مستحقة (ملّي ثانية) */
const BACKUP_CHECK_MS = 15 * 60 * 1000

/** آخر نسخة بتتسجل في SQLite بتوقيت UTC بصيغة "YYYY-MM-DD HH:MM:SS" — مستحقة لو مفيش نسخة أو عدّى عليها فترة النسخ */
export function isBackupDue(lastBackupAt: string | null | undefined, frequencyHours: number, now: number = Date.now()): boolean {
  const last = lastBackupAt ? Date.parse(String(lastBackupAt).replace(' ', 'T') + 'Z') : NaN
  if (Number.isNaN(last)) return true
  return now - last >= frequencyHours * 3600 * 1000
}

async function runBackupIfDue(): Promise<void> {
  if (backupRunning) return
  backupRunning = true
  try {
    // الإعدادات بتتقرا في كل فحص — تغيير الفترة أو إيقاف النسخ من الإعدادات بيسري من غير إعادة تشغيل
    const settings = await getBackupSettings()
    if (!settings.autoBackupEnabled) return
    if (isBackupDue(settings.lastBackupAt, settings.frequencyHours)) await runLocalBackup()
  } catch {
    // فحص الجدولة ما يوقّعش السيرفر — هيتكرر في الفحص الجاي
  } finally {
    backupRunning = false
  }
}

/**
 * النسخ التلقائي: فحص كل ربع ساعة بيعمل نسخة لو آخر نسخة أقدم من الفترة المحددة.
 * قبل كده كان setInterval لوحده بالفترة كلها (24 ساعة) — والسيرفر بيتعاد تشغيله كل يوم (تحديثات الأمان) فالمؤقت كان
 * بيتصفّر ومايوصلش لميعاده، والنسخة اللي بعد التشغيل كانت بتتعمل بس لو عدّت 24 ساعة بالظبط، فالنسخ اليومية كانت بتتعمل كل ~48 ساعة.
 */
export async function scheduleAutoBackup(): Promise<void> {
  if (scheduledTimer) {
    clearInterval(scheduledTimer)
    scheduledTimer = null
  }
  const settings = await getBackupSettings()
  if (!settings.autoBackupEnabled) return

  scheduledTimer = setInterval(() => {
    void runBackupIfDue()
  }, BACKUP_CHECK_MS)
  scheduledTimer.unref?.()

  // فحص أول بعد دقيقة من التشغيل (لو النسخة متأخرة بسبب إعادة التشغيل)
  setTimeout(() => {
    void runBackupIfDue()
  }, 60_000).unref?.()
}
