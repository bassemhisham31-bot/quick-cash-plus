import { FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '../../store/appStore'
import { StatementModal } from '../../components/StatementModal'
import { alertDialog, confirmDialog } from '../../components/ConfirmDialogHost'
import { formatCurrency as currency } from '../../lib/currency'
import { playSound } from '../../lib/sounds'
import type { CustomerOpenInvoice, CustomerView, PaymentMethod, StatementView, VendorView } from '../../../../shared/types'

const emptyForm = { name: '', phone: '', address: '', notes: '', openingBalance: '0', loyaltyEnabled: true, branchId: '' }

export function CustomersPage(): JSX.Element {
  const { t } = useTranslation()
  const user = useAppStore((s) => s.user)
  const branchesEnabled = useAppStore((s) => s.branchesEnabled)
  const branches = useAppStore((s) => s.branches)
  const activeBranch = useAppStore((s) => s.activeBranch)
  const isAdmin = user?.role === 'admin'
  const pickBranch = branchesEnabled && isAdmin
  const showBranch = pickBranch && activeBranch === 'all'
  const [editFor, setEditFor] = useState<CustomerView | null>(null)
  const [customers, setCustomers] = useState<CustomerView[]>([])
  const [search, setSearch] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [statementFor, setStatementFor] = useState<CustomerView | null>(null)
  const [statement, setStatement] = useState<StatementView | null>(null)
  const [openInvoices, setOpenInvoices] = useState<CustomerOpenInvoice[]>([])
  const [deductFor, setDeductFor] = useState<CustomerView | null>(null)
  const [deductAmount, setDeductAmount] = useState('')
  const [deductNote, setDeductNote] = useState('')
  const [deductBusy, setDeductBusy] = useState(false)
  const [vendors, setVendors] = useState<VendorView[]>([])
  const [linkChoice, setLinkChoice] = useState<Record<number, string>>({})
  const [allCustomers, setAllCustomers] = useState<CustomerView[]>([])

  async function refresh(): Promise<void> {
    setCustomers(await window.api.customers.list(search))
    setAllCustomers(await window.api.customers.list(''))
  }

  useEffect(() => {
    refresh()
    window.api.vendors.list('').then(setVendors)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totalCustomers = allCustomers.length
  const debtors = allCustomers.filter((c) => c.balance > 0)
  const totalDebt = debtors.reduce((sum, c) => sum + c.balance, 0)

  useEffect(() => {
    const id = setTimeout(() => window.api.customers.list(search).then(setCustomers), 250)
    return () => clearTimeout(id)
  }, [search])

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    await window.api.customers.create({
      name: form.name.trim(),
      phone: form.phone.trim(),
      address: form.address.trim(),
      notes: form.notes.trim(),
      openingBalance: Number(form.openingBalance) || 0,
      loyaltyEnabled: form.loyaltyEnabled,
      branchId: pickBranch ? Number(form.branchId) || undefined : undefined
    })
    playSound('save')
    setForm(emptyForm)
    setShowForm(false)
    refresh()
  }

  function openAdd(): void {
    const current = activeBranch && activeBranch !== 'all' ? activeBranch : activeBranch === 'all' ? '' : String(user?.branchId ?? '')
    setForm({ ...emptyForm, branchId: current })
    setShowForm(true)
  }

  function openEdit(c: CustomerView): void {
    setForm({ ...emptyForm, name: c.name, phone: c.phone ?? '', address: c.address ?? '', notes: c.notes ?? '', branchId: String(c.branchId) })
    setEditFor(c)
  }

  async function handleEdit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!editFor) return
    try {
      await window.api.customers.update(editFor.id, {
        name: form.name.trim(),
        phone: form.phone.trim(),
        address: form.address.trim(),
        notes: form.notes.trim(),
        branchId: pickBranch ? Number(form.branchId) || undefined : undefined
      })
      playSound('save')
      setEditFor(null)
      setForm(emptyForm)
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر تعديل العميل')
    }
    refresh()
  }

  function closeForm(): void {
    setShowForm(false)
    setEditFor(null)
    setForm(emptyForm)
  }

  async function openStatement(customer: CustomerView): Promise<void> {
    setStatementFor(customer)
    setStatement(await window.api.customers.getStatement(customer.id))
    setOpenInvoices(user?.role === 'admin' ? await window.api.customers.listOpenInvoices(customer.id) : [])
  }

  async function handleSettleInvoice(invoiceId: number, method: PaymentMethod): Promise<void> {
    if (!statementFor) return
    const updated = await window.api.customers.settleInvoice(invoiceId, method)
    setStatementFor(updated)
    setStatement(await window.api.customers.getStatement(updated.id))
    setOpenInvoices(await window.api.customers.listOpenInvoices(updated.id))
    refresh()
  }

  async function handleRecordPayment(amount: number, method: PaymentMethod, note: string): Promise<void> {
    if (!statementFor || !user) return
    const updated = await window.api.customers.recordPayment(statementFor.id, amount, method, note, user.id)
    setStatementFor(updated)
    setStatement(await window.api.customers.getStatement(updated.id))
    refresh()
  }

  async function submitDeduct(): Promise<void> {
    if (!deductFor) return
    const value = Number(deductAmount)
    if (!value || value <= 0) return
    const ok = await confirmDialog(
      `خصم ${currency(value)} من رصيد «${deductFor.name}»؟\nمش هيدخل ولا يطلع فلوس من أي خزينة — الرصيد بس هو اللي هينقص.`,
      { confirmLabel: 'أيوه، اخصم' }
    )
    if (!ok) return
    setDeductBusy(true)
    try {
      await window.api.customers.deductBalance(deductFor.id, value, deductNote)
      playSound('save')
      setDeductFor(null)
      setDeductAmount('')
      setDeductNote('')
      refresh()
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر الخصم من الرصيد')
    } finally {
      setDeductBusy(false)
    }
  }

  async function handleToggleLoyalty(customer: CustomerView): Promise<void> {
    await window.api.customers.updateLoyaltyEnabled(customer.id, !customer.loyaltyEnabled)
    refresh()
  }

  async function handleLinkVendor(customer: CustomerView): Promise<void> {
    const vendorId = Number(linkChoice[customer.id])
    if (!vendorId) return
    await window.api.customers.linkVendor(customer.id, vendorId)
    setLinkChoice((prev) => ({ ...prev, [customer.id]: '' }))
    refresh()
  }

  async function handleUnlinkVendor(customer: CustomerView): Promise<void> {
    await window.api.customers.unlinkVendor(customer.id)
    refresh()
  }

  async function handleDeleteCustomer(customer: CustomerView): Promise<void> {
    const balance = Math.round(customer.balance * 100) / 100
    const warning = balance
      ? `\n\n⚠️ ${balance > 0 ? 'العميل لسه عليه' : 'العميل لسه ليه'} ${currency(Math.abs(balance))} — لو مسحته المبلغ هيختفي من إجمالي المديونيات.`
      : ''
    const ok = await confirmDialog(`مسح العميل «${customer.name}»؟\nهيختفي من القوايم والتقارير، وفواتيره القديمة هتفضل محفوظة.${warning}`, {
      confirmLabel: 'امسح العميل',
      danger: true
    })
    if (!ok) return
    try {
      await window.api.customers.delete(customer.id)
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر مسح العميل')
    }
    refresh()
  }

  return (
    <div>
      <div
        className="qcp-page-header"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <h1>{t('parties.customersTitle')}</h1>
        <button className="qcp-btn qcp-btn-primary" onClick={openAdd}>
          + {t('parties.addCustomer')}
        </button>
      </div>

      <div className="qcp-grid qcp-grid-4" style={{ marginBottom: 18 }}>
        <div className="qcp-card">
          <div className="qcp-icon-badge blue">👥</div>
          <div className="qcp-kpi-value">{totalCustomers}</div>
          <div className="qcp-kpi-label">{t('parties.totalCustomers')}</div>
        </div>
        <div className="qcp-card">
          <div className="qcp-icon-badge orange">⚠️</div>
          <div className="qcp-kpi-value">{debtors.length}</div>
          <div className="qcp-kpi-label">{t('parties.debtorCustomers')}</div>
        </div>
        <div className="qcp-card">
          <div className="qcp-icon-badge pink">💰</div>
          <div className="qcp-kpi-value">{currency(totalDebt)}</div>
          <div className="qcp-kpi-label">{t('parties.totalDebt')}</div>
        </div>
      </div>

      <input
        className="qcp-input"
        style={{ width: 320, marginBottom: 16 }}
        placeholder={t('common.search') ?? ''}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />

      <div className="qcp-grid qcp-grid-4">
        {customers.map((c) => (
          <div key={c.id} className="qcp-card" style={{ cursor: 'pointer' }} onClick={() => openStatement(c)}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div className="qcp-icon-badge purple">👤</div>
              <span className={`qcp-pill ${c.balance > 0 ? 'critical' : 'success'}`}>
                {c.balance > 0 ? t('parties.debtor') : t('parties.settled')}
              </span>
            </div>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{c.name}</div>
            <div style={{ color: 'var(--qcp-ink-faint)', fontSize: 12 }}>{c.phone || '—'}</div>
            {c.address && <div style={{ color: 'var(--qcp-ink-faint)', fontSize: 11.5 }}>{c.address}</div>}
            {showBranch && <div style={{ fontSize: 11.5, marginTop: 2 }}>🏬 {c.branchName}</div>}
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: 13 }}>
              <span>{t('parties.balance')}</span>
              <strong>{currency(c.balance)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--qcp-ink-faint)' }}>
              <span>{t('parties.loyaltyPoints')}</span>
              <span>{c.loyaltyPoints}</span>
            </div>
            <label
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, marginTop: 8, cursor: 'pointer' }}
              onClick={(e) => e.stopPropagation()}
            >
              <input type="checkbox" checked={c.loyaltyEnabled} onChange={() => handleToggleLoyalty(c)} />
              {t('parties.loyaltyEnabledForCustomer')}
            </label>

            {isAdmin && (
              <button
                className="qcp-btn qcp-btn-secondary"
                style={{ marginTop: 8, marginInlineEnd: 6, padding: '2px 8px', fontSize: 11 }}
                onClick={(e) => {
                  e.stopPropagation()
                  openEdit(c)
                }}
              >
                ✏️ تعديل
              </button>
            )}

            {user?.role === 'admin' && c.balance > 0 && (
              <button
                className="qcp-btn qcp-btn-secondary"
                style={{ marginTop: 8, marginInlineEnd: 6, padding: '2px 8px', fontSize: 11 }}
                title="خصم من رصيد العميل من غير خزينة"
                onClick={(e) => {
                  e.stopPropagation()
                  setDeductFor(c)
                  setDeductAmount('')
                  setDeductNote('')
                }}
              >
                ➖ خصم من الرصيد
              </button>
            )}

            {user?.role === 'admin' && (
              <button
                className="qcp-btn qcp-btn-secondary"
                style={{ marginTop: 8, padding: '2px 8px', fontSize: 11, color: 'var(--qcp-critical)' }}
                title="مسح العميل"
                onClick={(e) => {
                  e.stopPropagation()
                  void handleDeleteCustomer(c)
                }}
              >
                🗑️ مسح العميل
              </button>
            )}

            <div style={{ marginTop: 8, fontSize: 11.5 }} onClick={(e) => e.stopPropagation()}>
              {c.linkedVendorId ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span>
                    {t('parties.linkedVendor')}: <strong>{c.linkedVendorName}</strong>
                  </span>
                  <button
                    className="qcp-btn qcp-btn-secondary"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => handleUnlinkVendor(c)}
                  >
                    {t('parties.unlink')}
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 4 }}>
                  <select
                    className="qcp-select"
                    style={{ flex: 1, padding: '3px 6px', fontSize: 11 }}
                    value={linkChoice[c.id] ?? ''}
                    onChange={(e) => setLinkChoice((prev) => ({ ...prev, [c.id]: e.target.value }))}
                  >
                    <option value="">{t('parties.linkVendorPlaceholder')}</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="qcp-btn qcp-btn-secondary"
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    disabled={!linkChoice[c.id]}
                    onClick={() => handleLinkVendor(c)}
                  >
                    {t('parties.link')}
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
        {customers.length === 0 && <p style={{ color: 'var(--qcp-ink-faint)' }}>—</p>}
      </div>

      {(showForm || editFor) && (
        <div className="qcp-modal-backdrop">
          <form
            className="qcp-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={editFor ? handleEdit : handleSubmit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
            }}
          >
            <h2 style={{ marginTop: 0 }}>{editFor ? 'تعديل العميل' : t('parties.addCustomer')}</h2>
            {pickBranch && (
              <div className="qcp-field">
                <label>الفرع</label>
                <select
                  className="qcp-select"
                  required
                  value={form.branchId}
                  onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))}
                >
                  <option value="">اختار الفرع</option>
                  {branches
                    .filter((b) => b.active || String(b.id) === form.branchId)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div className="qcp-field">
              <label>{t('parties.name')}</label>
              <input
                className="qcp-input"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="qcp-field">
              <label>{t('parties.phone')}</label>
              <input
                className="qcp-input"
                value={form.phone}
                onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              />
            </div>
            <div className="qcp-field">
              <label>{t('parties.address')}</label>
              <input
                className="qcp-input"
                value={form.address}
                onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
              />
            </div>
            {!editFor && (
              <div className="qcp-field">
                <label>{t('parties.openingBalance')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  value={form.openingBalance}
                  onChange={(e) => setForm((f) => ({ ...f, openingBalance: e.target.value }))}
                />
              </div>
            )}
            <div className="qcp-field">
              <label>{t('parties.notes')}</label>
              <input
                className="qcp-input"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </div>
            {!editFor && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 14 }}>
                <input
                  type="checkbox"
                  checked={form.loyaltyEnabled}
                  onChange={(e) => setForm((f) => ({ ...f, loyaltyEnabled: e.target.checked }))}
                />
                {t('parties.loyaltyEnabledForCustomer')}
              </label>
            )}
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="qcp-btn qcp-btn-primary" type="submit">
                {t('parties.save')}
              </button>
              <button className="qcp-btn qcp-btn-secondary" type="button" onClick={closeForm}>
                {t('parties.cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {deductFor && (
        <div className="qcp-modal-backdrop" onClick={() => setDeductFor(null)}>
          <div className="qcp-modal" style={{ width: 'min(440px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>خصم من رصيد العميل</h2>
            <div style={{ fontWeight: 700 }}>{deductFor.name}</div>
            <div style={{ fontSize: 13, margin: '4px 0 12px' }}>الرصيد الحالي: {currency(deductFor.balance)}</div>
            <div className="qcp-field">
              <label>المبلغ المخصوم</label>
              <input
                className="qcp-input"
                type="number"
                min={0}
                max={deductFor.balance}
                autoFocus
                value={deductAmount}
                onChange={(e) => setDeductAmount(e.target.value)}
              />
            </div>
            <div className="qcp-field">
              <label>السبب (اختياري)</label>
              <input className="qcp-input" value={deductNote} onChange={(e) => setDeductNote(e.target.value)} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--qcp-ink-faint)', marginBottom: 12 }}>
              الخصم بينقص رصيد العميل بس — مفيش أي حركة في الدرج أو الخزائن، وبيظهر في كشف الحساب.
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="qcp-btn qcp-btn-primary" disabled={deductBusy} onClick={() => void submitDeduct()}>
                خصم
              </button>
              <button className="qcp-btn qcp-btn-secondary" onClick={() => setDeductFor(null)}>
                {t('parties.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {statementFor && statement && (
        <StatementModal
          partyName={statementFor.name}
          statement={statement}
          onClose={() => {
            setStatementFor(null)
            setStatement(null)
          }}
          onRecordPayment={handleRecordPayment}
          openInvoices={user?.role === 'admin' ? openInvoices : undefined}
          onSettleInvoice={user?.role === 'admin' ? handleSettleInvoice : undefined}
        />
      )}
    </div>
  )
}
