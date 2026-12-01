import { FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '../../store/appStore'
import { StatementModal } from '../../components/StatementModal'
import { StatementLinkModal } from '../../components/StatementLinkModal'
import { VendorEntryModal } from '../../components/VendorEntryModal'
import { alertDialog, confirmDialog } from '../../components/ConfirmDialogHost'
import { formatCurrency as currency } from '../../lib/currency'
import type { PaymentMethod, PurchaseInvoiceListItem, StatementEntry, StatementView, Treasury, VendorView } from '../../../../shared/types'

const emptyForm = { name: '', phone: '', address: '', notes: '', openingBalance: '0', vendorType: '', creditLimit: '0' }

export function VendorsPage(): JSX.Element {
  const { t } = useTranslation()
  const user = useAppStore((s) => s.user)
  const [treasuries, setTreasuries] = useState<Treasury[]>([])
  useEffect(() => {
    window.api.treasury.list().then(setTreasuries).catch(() => {})
  }, [])
  const [vendors, setVendors] = useState<VendorView[]>([])
  const [search, setSearch] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [statementFor, setStatementFor] = useState<VendorView | null>(null)
  const [statementLinkFor, setStatementLinkFor] = useState<VendorView | null>(null)
  const [entryFor, setEntryFor] = useState<VendorView | null>(null)
  const [editing, setEditing] = useState<VendorView | null>(null)
  const [editForm, setEditForm] = useState({ name: '', phone: '', address: '', notes: '', vendorType: '', creditLimit: '0' })
  const [savingEdit, setSavingEdit] = useState(false)
  const [statement, setStatement] = useState<StatementView | null>(null)
  const [unpaidInvoices, setUnpaidInvoices] = useState<PurchaseInvoiceListItem[]>([])
  const [allVendors, setAllVendors] = useState<VendorView[]>([])

  async function refresh(): Promise<void> {
    setVendors(await window.api.vendors.list(search))
    setAllVendors(await window.api.vendors.list(''))
  }

  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totalVendors = allVendors.length
  const owedVendors = allVendors.filter((v) => v.balance > 0)
  const totalOwed = owedVendors.reduce((sum, v) => sum + v.balance, 0)

  useEffect(() => {
    const id = setTimeout(() => window.api.vendors.list(search).then(setVendors), 250)
    return () => clearTimeout(id)
  }, [search])

  // الشاشة بتتحدّث لوحدها (مش بتتعمل لها remount لما حاجة تتغيّر) عشان نافذة كشف الحساب المفتوحة ما تتقفلش بعد إضافة/حذف حركة
  const openStatementId = statementFor?.id ?? null
  useEffect(() => {
    return window.api.onDataChanged(() => {
      window.api.vendors.list(search).then(setVendors)
      window.api.vendors.list('').then(setAllVendors)
      if (openStatementId != null) {
        window.api.vendors.getStatement(openStatementId).then(setStatement)
        window.api.vendors.listUnpaidInvoices(openStatementId).then(setUnpaidInvoices)
      }
    })
  }, [search, openStatementId])

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    await window.api.vendors.create({
      name: form.name.trim(),
      phone: form.phone.trim(),
      address: form.address.trim(),
      notes: form.notes.trim(),
      openingBalance: Number(form.openingBalance) || 0,
      vendorType: form.vendorType.trim(),
      creditLimit: Number(form.creditLimit) || 0
    })
    setForm(emptyForm)
    setShowForm(false)
    refresh()
  }

  /** بعد إضافة/حذف حركة: الكشف والأرصدة تتحدّث والنافذة تفضل مفتوحة */
  async function reloadAfterEntryChange(vendorId: number): Promise<void> {
    setStatement(await window.api.vendors.getStatement(vendorId))
    const fresh = (await window.api.vendors.list('')).find((v) => v.id === vendorId)
    if (fresh) setStatementFor(fresh)
    refresh()
  }

  async function handleDeleteEntry(entry: StatementEntry): Promise<void> {
    if (!statementFor) return
    const ok = await confirmDialog(
      `حذف الحركة دي من حساب المورد؟\n${entry.date} — ${entry.description}\n${entry.debit ? 'مدين ' + currency(entry.debit) : 'دائن ' + currency(entry.credit)}\nرصيد المورد هيرجع لما كان قبلها.`,
      { confirmLabel: 'احذف الحركة', danger: true }
    )
    if (!ok) return
    try {
      await window.api.vendors.deleteAccountEntry(entry.id - 2_000_000)
      await reloadAfterEntryChange(statementFor.id)
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر حذف الحركة')
    }
  }

  function openEdit(vendor: VendorView): void {
    setEditing(vendor)
    setEditForm({ name: vendor.name, phone: vendor.phone ?? '', address: vendor.address ?? '', notes: vendor.notes ?? '', vendorType: vendor.vendorType ?? '', creditLimit: String(vendor.creditLimit ?? 0) })
  }

  async function saveEdit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!editing || savingEdit) return
    setSavingEdit(true)
    try {
      await window.api.vendors.update(editing.id, { ...editForm, creditLimit: Number(editForm.creditLimit) || 0 })
      setEditing(null)
      refresh()
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر حفظ بيانات المورد')
    } finally {
      setSavingEdit(false)
    }
  }

  async function openStatement(vendor: VendorView): Promise<void> {
    setStatementFor(vendor)
    setStatement(await window.api.vendors.getStatement(vendor.id))
    setUnpaidInvoices(await window.api.vendors.listUnpaidInvoices(vendor.id))
  }

  async function handleRecordPayment(
    amount: number,
    method: PaymentMethod,
    note: string,
    invoiceId?: number | null,
    treasuryId?: number | null
  ): Promise<void> {
    if (!statementFor || !user) return
    const updated = await window.api.vendors.recordPayment(statementFor.id, amount, method, note, user.id, invoiceId, treasuryId ?? null)
    setStatementFor(updated)
    setStatement(await window.api.vendors.getStatement(updated.id))
    setUnpaidInvoices(await window.api.vendors.listUnpaidInvoices(updated.id))
    refresh()
  }

  return (
    <div>
      <div
        className="qcp-page-header"
        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
      >
        <h1>{t('parties.vendorsTitle')}</h1>
        <button className="qcp-btn qcp-btn-primary" onClick={() => setShowForm(true)}>
          + {t('parties.addVendor')}
        </button>
      </div>

      <div className="qcp-grid qcp-grid-4" style={{ marginBottom: 18 }}>
        <div className="qcp-card">
          <div className="qcp-icon-badge blue">🚚</div>
          <div className="qcp-kpi-value">{totalVendors}</div>
          <div className="qcp-kpi-label">{t('parties.totalVendors')}</div>
        </div>
        <div className="qcp-card">
          <div className="qcp-icon-badge orange">⚠️</div>
          <div className="qcp-kpi-value">{owedVendors.length}</div>
          <div className="qcp-kpi-label">{t('parties.owedVendors')}</div>
        </div>
        <div className="qcp-card">
          <div className="qcp-icon-badge pink">💰</div>
          <div className="qcp-kpi-value">{currency(totalOwed)}</div>
          <div className="qcp-kpi-label">{t('parties.totalOwed')}</div>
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
        {vendors.map((v) => (
          <div key={v.id} className="qcp-card" style={{ cursor: 'pointer' }} onClick={() => openStatement(v)}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div className="qcp-icon-badge orange">🚚</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className="qcp-pill"
                  style={{ cursor: 'pointer', border: 'none' }}
                  title="تعديل بيانات المورد (الاسم والموبايل والعنوان)"
                  onClick={(e) => {
                    e.stopPropagation()
                    openEdit(v)
                  }}
                >
                  ✏️ تعديل
                </button>
                <span className={`qcp-pill ${v.balance > 0 ? 'warn' : 'success'}`}>
                  {v.balance > 0 ? t('parties.owed') : t('parties.settled')}
                </span>
              </div>
            </div>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>{v.name}</div>
            <div style={{ color: 'var(--qcp-ink-faint)', fontSize: 12 }}>{v.phone || '—'}</div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: 13 }}>
              <span>{t('parties.balance')}</span>
              <strong>{currency(v.balance)}</strong>
            </div>
          </div>
        ))}
        {vendors.length === 0 && <p style={{ color: 'var(--qcp-ink-faint)' }}>—</p>}
      </div>

      {showForm && (
        <div className="qcp-modal-backdrop" onClick={() => setShowForm(false)}>
          <form
            className="qcp-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
            }}
          >
            <h2 style={{ marginTop: 0 }}>{t('parties.addVendor')}</h2>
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
            <div className="qcp-field">
              <label>{t('parties.openingBalance')}</label>
              <input
                className="qcp-input"
                type="number"
                value={form.openingBalance}
                onChange={(e) => setForm((f) => ({ ...f, openingBalance: e.target.value }))}
              />
            </div>
            <div className="qcp-field">
              <label>نوع المورد</label>
              <input className="qcp-input" list="qcp-vendor-types" value={form.vendorType} onChange={(e) => setForm((f) => ({ ...f, vendorType: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>حد الائتمان</label>
              <input className="qcp-input" type="number" min="0" value={form.creditLimit} onChange={(e) => setForm((f) => ({ ...f, creditLimit: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>{t('parties.notes')}</label>
              <input
                className="qcp-input"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="qcp-btn qcp-btn-primary" type="submit">
                {t('parties.save')}
              </button>
              <button className="qcp-btn qcp-btn-secondary" type="button" onClick={() => setShowForm(false)}>
                {t('parties.cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {statementFor && statement && (
        <StatementModal
          partyName={statementFor.name}
          statement={statement}
          unpaidInvoices={unpaidInvoices}
          onClose={() => {
            setStatementFor(null)
            setStatement(null)
            setUnpaidInvoices([])
          }}
          onRecordPayment={handleRecordPayment}
          treasuries={treasuries.some((x) => x.vendorOnly && x.active) ? treasuries : undefined}
          onOpenLink={() => setStatementLinkFor(statementFor)}
          onAddEntry={() => setEntryFor(statementFor)}
          onDeleteEntry={user?.role === 'admin' ? handleDeleteEntry : undefined}
        />
      )}

      {entryFor && (
        <VendorEntryModal
          vendorName={entryFor.name}
          onClose={() => setEntryFor(null)}
          onSubmit={async (input) => {
            await window.api.vendors.addAccountEntry(entryFor.id, input)
          }}
          onSaved={() => reloadAfterEntryChange(entryFor.id)}
        />
      )}

      {statementLinkFor && (
        <StatementLinkModal
          kind="vendor"
          party={{ id: statementLinkFor.id, name: statementLinkFor.name, phone: statementLinkFor.phone }}
          onClose={() => setStatementLinkFor(null)}
        />
      )}

      {editing && (
        <div className="qcp-modal-backdrop" onClick={() => setEditing(null)}>
          <form
            className="qcp-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={saveEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
            }}
          >
            <h2 style={{ marginTop: 0 }}>تعديل بيانات المورد</h2>
            <div className="qcp-field">
              <label>{t('parties.name')}</label>
              <input className="qcp-input" required value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>{t('parties.phone')}</label>
              <input className="qcp-input" value={editForm.phone} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>{t('parties.address')}</label>
              <input className="qcp-input" value={editForm.address} onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>نوع المورد</label>
              <input className="qcp-input" list="qcp-vendor-types" value={editForm.vendorType} onChange={(e) => setEditForm((f) => ({ ...f, vendorType: e.target.value }))} />
              <datalist id="qcp-vendor-types"><option value="مصنع" /><option value="تاجر جملة" /><option value="موزع" /><option value="مستورد" /></datalist>
            </div>
            <div className="qcp-field">
              <label>حد الائتمان</label>
              <input className="qcp-input" type="number" min="0" value={editForm.creditLimit} onChange={(e) => setEditForm((f) => ({ ...f, creditLimit: e.target.value }))} />
            </div>
            <div className="qcp-field">
              <label>{t('parties.notes')}</label>
              <input className="qcp-input" value={editForm.notes} onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--qcp-ink-faint)' }}>الرصيد والحركات مابتتغيّرش من هنا.</p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="qcp-btn qcp-btn-primary" type="submit" disabled={savingEdit}>
                {t('parties.save')}
              </button>
              <button className="qcp-btn qcp-btn-secondary" type="button" onClick={() => setEditing(null)}>
                {t('parties.cancel')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
