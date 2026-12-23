import express from 'express'
import cors from 'cors'
import { createServer } from 'http'
import { WebSocketServer, WebSocket } from 'ws'
import { buildHandlerMap, MUTATING_CHANNELS } from '../main/handlers'
import { CATALOG_SYNC_CHANNELS, MANUALLY_LOGGED_CHANNELS } from '../shared/mutatingChannels'
import { ACTOR_META_KEY, type ActorMeta } from '../shared/activityActor'
import { login } from '../main/services/auth'
import { logUserActivity } from '../main/services/users'
import { existsSync, statfsSync, unlink } from 'fs'
import { join } from 'path'
import { getDb, getDbPath } from '../main/db'
import { getWebLicenseStatus, setLicenseFromOwner, webLicenseBlockReason } from '../main/services/licenseWeb'
import { editionBlockReason, getEdition } from '../main/services/edition'
import { convertToBaseChart, planBaseChart } from '../main/services/accountsChart'
import { createDownloadSnapshot, runLocalBackup } from '../main/services/backup'
import { branchScope } from '../main/services/branchScope'
import { requestUser } from '../main/services/profitAccess'
import { resolveBranchScope } from '../main/services/branches'
import { timingSafeEqual } from 'crypto'
import { printCapture, type DevicePrintProfile, type PrintJob } from '../main/services/printContext'
import { triggerDebouncedSync } from '../main/services/priceCheckerSync'
import { signToken, requireAuth, verifyToken, type AuthedRequest } from './auth'
import { FORGOT_PASSWORD_REPLY, requestPasswordReset, resetPasswordWithToken } from '../main/services/passwordReset'
import { getQzCredentials, signQzMessage } from '../main/services/qzSigning'
import { isPreviewFetch, parseStatementRange, renderPublicStatementPage } from '../main/services/statementLink'
import { convertTimestampsDeep, shouldConvertChannel } from '../main/services/timezone'

const handlers = buildHandlerMap()

const wsClients = new Set<WebSocket>()

/** حد محاولات بسيط في الذاكرة (بيتصفّر مع إعادة تشغيل السيرفر) — لمسارات استعادة كلمة المرور العامة. */
const rateBuckets = new Map<string, { count: number; resetAt: number }>()
function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now()
  if (rateBuckets.size > 5000) {
    for (const [k, b] of rateBuckets) if (b.resetAt < now) rateBuckets.delete(k)
  }
  const bucket = rateBuckets.get(key)
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs })
    return false
  }
  bucket.count++
  return bucket.count > max
}

function broadcastChanged(channel?: string): void {
  const payload = JSON.stringify({ type: 'changed', channel })
  for (const ws of wsClients) {
    if (ws.readyState === ws.OPEN) ws.send(payload)
  }
}

/** بعد أي عملية ناجحة على قناة "مُغيّرة للبيانات": بث تحديث لحظي + مزامنة الأصناف + تسجيل النشاط — نفس منطق network/server.ts في نسخة الأوفلاين، بدل كود الاتصال المشترك هنا كل ده مبني على مستخدم موثّق فعليًا بـJWT. */
async function afterMutation(channel: string, actor: ActorMeta): Promise<void> {
  broadcastChanged(channel)

  if (CATALOG_SYNC_CHANNELS.has(channel)) {
    triggerDebouncedSync().catch(() => {})
  }

  if (!MANUALLY_LOGGED_CHANNELS.has(channel)) {
    await logUserActivity(actor.userId ?? 0, actor.username ?? 'غير معروف', channel).catch(() => {})
  }
}

export function createApp(): express.Express {
  const app = express()
  // Caddy على نفس الجهاز بيبعت IP الزائر الحقيقي في X-Forwarded-For — لازم عشان حد المحاولات يبقى لكل زائر مش للسيرفر كله
  app.set('trust proxy', 'loopback')
  app.use(cors())
  // الواجهة بتبعت undefined كعلامة {__undef:true} (JSON مابيفرّقش بين undefined وnull وقنوات كتير بتعتمد على الفرق، مثلاً LIMIT null بيفشل)
  app.use(express.json({ limit: '25mb', reviver: (_k, v) => (v && typeof v === 'object' && (v as any).__undef === true ? undefined : v) }))

  // فحص صحة للمراقبة الخارجية: القاعدة بترد + مساحة القرص + حداثة آخر نسخة احتياطية (503 لو فيه مشكلة) — من غير بيانات حساسة
  app.get('/api/health', async (_req, res) => {
    const problems: string[] = []
    try {
      const db = getDb()
      await db.execute('SELECT 1')

      try {
        const st = statfsSync(process.env.QCP_DATA_DIR ?? process.cwd())
        const usedPct = Math.round((1 - Number(st.bavail) / Number(st.blocks)) * 100)
        if (usedPct >= Number(process.env.QCP_HEALTH_MAX_DISK_PCT ?? 85)) problems.push('disk ' + usedPct + '% full')
      } catch {
        // statfs مش متاح — مش سبب كافي لإنذار
      }

      // نسخة احتياطية قديمة (SQLite محلية فقط؛ Turso ليه نسخه). نسيب أول 10 دقايق بعد التشغيل عشان النسخة الأولى تتعمل
      const remoteDb = getDbPath().startsWith('libsql:') || getDbPath().startsWith('http')
      if (!remoteDb && process.uptime() > 600) {
        const row = (await db.execute('SELECT last_backup_at FROM backup_settings WHERE id = 1')).rows[0] as any
        const last = row?.last_backup_at ? Date.parse(String(row.last_backup_at).replace(' ', 'T') + 'Z') : NaN
        if (Number.isNaN(last) || Date.now() - last > 30 * 3600 * 1000) problems.push('no backup in the last 30h')
      }
    } catch {
      res.status(503).json({ ok: false, service: 'qcp-web-backend', error: 'database unavailable' })
      return
    }
    if (problems.length) {
      res.status(503).json({ ok: false, service: 'qcp-web-backend', problems })
      return
    }
    res.json({ ok: true, service: 'qcp-web-backend', time: new Date().toISOString() })
  })
  /**
   * ضبط الترخيص بأمر المالك — بيتنادى من السيرفر نفسه بس (deploy/set-license.sh):
   * localhost فقط + سر QCP_INTERNAL_SECRET من .env. Caddy بيوجّه /api و/ws بس، فالمسار ده مش متاح من الإنترنت أصلًا.
   * من غير plan في الجسم بيرجّع الحالة الحالية بس.
   */
  const internalAllowed = (req: express.Request): boolean => {
    const secret = process.env.QCP_INTERNAL_SECRET ?? ''
    const given = String(req.headers['x-qcp-internal'] ?? '')
    const ip = req.socket.remoteAddress ?? ''
    const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
    const a = Buffer.from(given)
    const b = Buffer.from(secret)
    return !!secret && loopback && a.length === b.length && timingSafeEqual(a, b)
  }

  app.post('/internal/license', async (req, res) => {
    if (!internalAllowed(req)) {
      res.status(404).end()
      return
    }
    try {
      const status = req.body?.plan ? await setLicenseFromOwner(req.body) : await getWebLicenseStatus()
      res.json({ ok: true, status })
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message ?? 'خطأ' })
    }
  })

  /**
   * تحويل شجرة الحسابات للنظام المبسّط (7 حسابات أساسية) بأمر المالك — deploy/simplify-chart.sh، نفس حماية /internal/license.
   * بيشتغل جوه السيرفر الحي (مفيش اتصال تاني بملف SQLite). action: plan (يعرض اللي هيتحذف من غير أي تغيير) | apply (نسخة احتياطية الأول ثم التحويل).
   */
  app.post('/internal/chart', async (req, res) => {
    if (!internalAllowed(req)) {
      res.status(404).end()
      return
    }
    try {
      const action = String(req.body?.action ?? 'plan')
      if (action === 'plan') {
        res.json({ ok: true, plan: await planBaseChart() })
        return
      }
      if (action !== 'apply') throw new Error('action لازم يكون plan أو apply')
      const plan = await planBaseChart()
      if (plan.alreadyConverted) throw new Error('الشجرة اتحوّلت للنظام المبسّط قبل كده')
      const backup = await runLocalBackup()
      if (!backup.ok) throw new Error(`فشلت النسخة الاحتياطية قبل التحويل: ${backup.error}`)
      await convertToBaseChart()
      broadcastChanged('ledger:convertChart')
      res.json({ ok: true, plan, backup: backup.filePath })
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message ?? 'خطأ' })
    }
  })

  app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body ?? {}
    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ ok: false, error: 'اسم المستخدم وكلمة المرور مطلوبين' })
      return
    }
    const result = await login(username, password)
    if (!result.ok || !result.user) {
      res.status(401).json(result)
      return
    }
    const token = signToken(result.user)
    res.json({ ok: true, token, user: result.user })
  })

  /** استعادة كلمة المرور بالإيميل — مسارات عامة (قبل بوابة المصادقة). الرد ثابت سواء المستخدم موجود أو لأ، والإرسال في الخلفية. */
  app.post('/api/auth/forgot-password', (req, res) => {
    if (rateLimited(`forgot:${req.ip}`, 5, 15 * 60 * 1000)) {
      res.status(429).json({ ok: false, error: 'محاولات كتير، جرّب بعد شوية' })
      return
    }
    const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier : ''
    requestPasswordReset(identifier).catch((err) => console.error('[password-reset]', err?.message ?? err))
    res.json({ ok: true, message: FORGOT_PASSWORD_REPLY })
  })

  app.post('/api/auth/reset-password', async (req, res) => {
    if (rateLimited(`reset:${req.ip}`, 10, 15 * 60 * 1000)) {
      res.status(429).json({ ok: false, error: 'محاولات كتير، جرّب بعد شوية' })
      return
    }
    try {
      await resetPasswordWithToken(String(req.body?.token ?? ''), String(req.body?.password ?? ''))
      res.json({ ok: true })
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message ?? 'حدث خطأ' })
    }
  })

  /**
   * صفحة كشف حساب العميل العامة (قبل بوابة المصادقة): الرابط اللي بيتبعت للعميل على واتساب. التوكن العشوائي هو الإذن الوحيد،
   * الصفحة قراءة فقط، والرد واحد (404) لأي توكن غلط أو ملغي. مفيش اسم قناة فيها ':' فمفيش خطر تطابق route غلط.
   */
  const STATEMENT_NOT_FOUND = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>الرابط غير صالح</title></head><body style="font-family:Tahoma,Arial,sans-serif;background:#f3f5f9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0"><div style="background:#fff;border-radius:14px;padding:28px;max-width:360px;text-align:center;box-shadow:0 1px 4px rgba(20,30,50,.1)"><div style="font-size:34px">🔒</div><h2 style="margin:8px 0">الرابط غير صالح</h2><p style="color:#667085;margin:0">الرابط ده اتلغى أو مش صحيح. اطلب من المحل يبعتلك رابط جديد.</p></div></body></html>`
  app.get('/api/s/:token', async (req, res) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'"
    })
    if (rateLimited(`stmt:${req.ip}`, 60, 60 * 1000)) {
      res.status(429).type('text/plain').send('محاولات كتير، جرّب بعد شوية')
      return
    }
    try {
      // معاينة واتساب (روبوت) وطلبات HEAD بترد بنفس الصفحة بس من غير ما تتحسب «فتح» في عدّاد العميل
      // ?from=YYYY-MM-DD&to=YYYY-MM-DD: فترة العرض (أي قيمة غلط بتتجاهل). تغيير الفترة مش بيتحسب «فتح» جديد
      const range = parseStatementRange(req.query.from, req.query.to)
      const html = await renderPublicStatementPage(String(req.params.token), !isPreviewFetch(req.get('user-agent'), req.method), range)
      if (!html) {
        res.status(404).type('html').send(STATEMENT_NOT_FOUND)
        return
      }
      res.type('html').send(html)
    } catch (err: any) {
      console.error('[statement-link]', err?.message ?? err)
      res.status(500).type('text/plain').send('حصل خطأ — جرّب تاني بعد شوية')
    }
  })

  /**
   * استثناء واحد قبل بوابة المصادقة: شاشة تسجيل الدخول نفسها محتاجة بيانات المتجر (الاسم/الشعار/الهاتف)
   * للعرض قبل ما يكون فيه توكن أصلاً — نفس القناة (settings:getStore) بترجع بيانات عرض فقط، مش حساسة.
   *
   * ملحوظة مهمة: الاستثناء ده لازم يتعمل بمطابقة نص حرفية لـreq.path، مش بتسجيل route منفصل
   * زي app.post('/api/rpc/settings:getStore', ...) — لأن Express (path-to-regexp) بيفسّر أي ':'
   * جوه نص الـpath كـparameter مش حرف حرفي، فـ'settings:getStore' كانت بتتحول لـ'settings' + parameter
   * اسمه getStore بيطابق أي قناة تانية تبدأ بـ'settings' زي settings:getPosUi أو settings:updateStore —
   * يعني كل قنوات settings:* كانت بتتنفذ من غير مصادقة بالغلط. اتصلح بفحص req.path يدويًا هنا بدل ده.
   */
  app.use('/api', (req: AuthedRequest, res, next) => {
    // قنوات قراءة فقط محتاجها شاشة الدخول/قفل الترخيص قبل ما يبقى فيه توكن (مش بيانات حساسة)
    const publicChannel = req.path === '/rpc/settings:getStore' ? 'settings:getStore' : req.path === '/rpc/license:getStatus' ? 'license:getStatus' : null
    if (publicChannel) {
      handlers[publicChannel]()
        .then((result: unknown) => res.json({ ok: true, result }))
        .catch((err: any) => res.status(500).json({ ok: false, error: err?.message ?? 'حدث خطأ غير متوقع' }))
      return
    }
    requireAuth(req, res, next)
  })

  /** توقيع طلبات QZ Tray عشان رسالة "Untrusted website" متظهرش مع كل طباعة (بعد تسجيل الدخول بس) */
  app.get('/api/qz/certificate', (_req, res) => {
    try {
      res.type('text/plain').send(getQzCredentials().certificatePem)
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message ?? 'تعذر تجهيز شهادة الطباعة' })
    }
  })
  app.post('/api/qz/sign', (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message : ''
    if (!message || message.length > 200000) {
      res.status(400).json({ ok: false, error: 'رسالة غير صالحة' })
      return
    }
    try {
      res.json({ ok: true, signature: signQzMessage(message) })
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message ?? 'تعذر التوقيع' })
    }
  })

  /** تحميل نسخة كاملة من بيانات العميل على جهازه (ملف SQLite) — للأدمن بس، والصلاحية بتتراجع من القاعدة مش من التوكن */
  app.get('/api/backup/download', async (req: AuthedRequest, res) => {
    let filePath: string | null = null
    try {
      const rs = await getDb().execute({ sql: 'SELECT role FROM users WHERE id = ?', args: [req.auth!.userId] })
      if ((rs.rows[0] as any)?.role !== 'admin') {
        res.status(403).json({ ok: false, error: 'تحميل النسخة الاحتياطية للمدير فقط' })
        return
      }
      if (rateLimited(`backup-dl:${req.auth!.userId}`, 6, 60 * 60 * 1000)) {
        res.status(429).json({ ok: false, error: 'حمّلت نسخ كتير في وقت قصير — جرّب بعد شوية' })
        return
      }
      const snap = await createDownloadSnapshot()
      filePath = snap.filePath
      await logUserActivity(req.auth!.userId, req.auth!.username, 'backup:download').catch(() => {})
      res.download(snap.filePath, snap.fileName, () => {
        unlink(snap.filePath, () => {})
      })
    } catch (err: any) {
      if (filePath) unlink(filePath, () => {})
      if (!res.headersSent) res.status(500).json({ ok: false, error: err?.message ?? 'تعذر تجهيز النسخة الاحتياطية' })
    }
  })

  app.get('/api/me', (req: AuthedRequest, res) => {
    res.json({ ok: true, auth: req.auth })
  })

  /**
   * نقطة نهاية عامة واحدة بتنادي نفس جدول القنوات (channel -> handler) المُستخدم أصلاً
   * في نسخة الأوفلاين — بنفس أسماء القنوات، عشان واجهة الويب المستقبلية (المرحلة 3) تقدر
   * تستدعيها بنفس المنطق اللي الـrenderer الحالي بيستخدمه مع window.api.
   */
  app.post('/api/rpc/:channel', async (req: AuthedRequest, res) => {
    const channel = req.params.channel
    const handler = handlers[channel]
    if (!handler) {
      res.status(404).json({ ok: false, error: `قناة غير معروفة: ${channel}` })
      return
    }

    const args: unknown[] = Array.isArray(req.body?.args) ? req.body.args : []
    const isMutating = MUTATING_CHANNELS.has(channel)
    const actor: ActorMeta = {
      [ACTOR_META_KEY]: true,
      userId: req.auth!.userId,
      username: req.auth!.username
    }
    const callArgs = isMutating ? [...args, actor] : args

    try {
      const blocked = editionBlockReason(channel) ?? (await webLicenseBlockReason(channel))
      if (blocked) {
        res.status(403).json({ ok: false, error: blocked })
        return
      }
      // الطباعة بتتم على جهاز المتصفح (QZ Tray): لو الطلب فيه printProfile بنشغّل القناة جوه capture ونرجّع الـjobs في الرد
      const printProfile = req.body?.printProfile as DevicePrintProfile | undefined
      const capture = printProfile ? { profile: printProfile, jobs: [] as PrintJob[] } : null
      // نطاق الفرع (لو ميزة الفروع مفعّلة): المستخدم العادي على فرعه، والأدمن على اللي اختاره في الهيدر x-qcp-branch
      const scope = await resolveBranchScope(req.auth!.userId, req.headers['x-qcp-branch'] as string | undefined)
      const invoke = (): Promise<unknown> => (capture ? printCapture.run(capture, () => handler(...callArgs)) : handler(...callArgs))
      const result = await requestUser.run(req.auth!.userId, () => branchScope.run(scope, invoke))
      if (isMutating) await afterMutation(channel, actor)
      // التواريخ في القاعدة بـUTC — الواجهة بتشوفها بتوقيت العميل (QCP_TIMEZONE)
      res.json({ ok: true, result: shouldConvertChannel(channel) ? convertTimestampsDeep(result) : result, ...(capture ? { printJobs: capture.jobs } : {}) })
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message ?? 'حدث خطأ غير متوقع' })
    }
  })

  // الطقم الاحتياطي (نسخة محلية على جهاز العميل): بيقدّم الواجهة المبنية من نفس الباك إند — على السيرفر Caddy هو اللي بيقدّمها فالمتغير ده مش بيتحط
  const staticDir = process.env.QCP_STATIC_DIR
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir))
    app.get(/^\/(?!api\/|ws).*/, (_req, res) => res.sendFile(join(staticDir, 'index.html')))
  }

  return app
}

/** خادم WebSocket للتحديث اللحظي فقط (بث "changed") — استدعاءات البيانات نفسها بتتم عبر REST أعلاه. الاتصال محتاج JWT صالح كـquery param (?token=...). */
export function attachWebSocketServer(httpServer: ReturnType<typeof createServer>): WebSocketServer {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' })

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const token = url.searchParams.get('token')
    if (!token || !verifyToken(token)) {
      ws.close(4001, 'unauthorized')
      return
    }
    wsClients.add(ws)
    ws.on('close', () => wsClients.delete(ws))
    ws.on('error', () => wsClients.delete(ws))
  })

  return wss
}

export function startHttpServer(port: number): ReturnType<typeof createServer> {
  const app = createApp()
  const httpServer = createServer(app)
  attachWebSocketServer(httpServer)
  httpServer.listen(port, () => {
    console.log(`✅ QCP web backend شغال على المنفذ ${port} (نسخة: ${getEdition()})`)
  })
  return httpServer
}
