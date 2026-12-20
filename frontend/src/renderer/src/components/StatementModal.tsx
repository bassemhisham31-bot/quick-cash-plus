import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatCurrency as currency } from '../lib/currency'
import { alertDialog, confirmDialog } from './ConfirmDialogHost'
import type { CustomerOpenInvoice, PaymentMethod, PurchaseInvoiceListItem, StatementView } from '../../../shared/types'

interface Props {
  partyName: string
  statement: StatementView
  onClose: () => void
  onRecordPayment: (amount: number, method: PaymentMethod, note: string, invoiceId?: number | null) => Promise<void>
  unpaidInvoices?: PurchaseInvoiceListItem[]
  /** فواتير العميل المسجّلة آجل (أو مقسّم) ولسه عليها متبقي — لتصحيح «دي كانت نقدي» (للأدمن بس) */
  openInvoices?: CustomerOpenInvoice[]
  onSettleInvoice?: (invoiceId: number, method: PaymentMethod) => Promise<void>
}

export function StatementModal({
  partyName,
  statement,
  onClose,
  onRecordPayment,
  unpaidInvoices,
  openInvoices,
  onSettleInvoice
}: Props): JSX.Element {
  const { t } = useTranslation()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const [note, setNote] = useState('')
  const [invoiceId, setInvoiceId] = useState<number | ''>('')
  const [saving, setSaving] = useState(false)
  const [fixOpen, setFixOpen] = useState(false)
  const [fixMethod, setFixMethod] = useState<Record<number, PaymentMethod>>({})

  async function handleSettle(inv: CustomerOpenInvoice): Promise<void> {
    if (!onSettleInvoice) return
    const m = fixMethod[inv.id] ?? 'cash'
    const label = m === 'cash' ? 'نقدًا' : m === 'card' ? 'بنكي' : m === 'wallet' ? 'محفظة' : m === 'vodafone_cash' ? 'فودافون كاش' : 'InstaPay'
    const ok = await confirmDialog(
      `تصحيح الفاتورة ${inv.number}؟\nهتتحسب إنها اتدفعت ${label} وقت البيع، وهينزل ${currency(inv.outstanding)} من حساب العميل.\nالتصحيح ده بيغيّر الفاتورة نفسها في التقارير.`,
      { confirmLabel: 'أيوه، اتدفعت' }
    )
    if (!ok) return
    setSaving(true)
    try {
      await onSettleInvoice(inv.id, m)
    } catch (err: any) {
      await alertDialog(err?.message ?? 'تعذر تصحيح الفاتورة')
    } finally {
      setSaving(false)
    }
  }

  async function handleSubmit(): Promise<void> {
    const value = Number(amount)
    if (!value || value <= 0) return
    setSaving(true)
    try {
      await onRecordPayment(value, method, note, invoiceId || null)
      setAmount('')
      setNote('')
      setInvoiceId('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="qcp-modal-backdrop" onClick={onClose}>
      <div className="qcp-modal" style={{ width: 'min(640px, 94vw)' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>{t('parties.statement')}</h2>
          <span style={{ fontWeight: 700 }}>{partyName}</span>
        </div>

        <div
          className="qcp-pill"
          style={{
            marginTop: 8,
            marginBottom: 16,
            fontSize: 14,
            padding: '6px 14px',
            background: statement.balance > 0 ? 'var(--qcp-critical-soft)' : 'var(--qcp-success-soft)',
            color: statement.balance > 0 ? 'var(--qcp-critical)' : 'var(--qcp-success)'
          }}
        >
          {t('parties.balance')}: {currency(statement.balance)}
        </div>

        <div className="qcp-table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
          <table className="qcp-table">
            <thead>
              <tr>
                <th>{t('invoices.date')}</th>
                <th>{t('parties.name')}</th>
                <th>مدين</th>
                <th>دائن</th>
              </tr>
            </thead>
            <tbody>
              {statement.entries.map((e) => (
                <tr key={`${e.type}-${e.id}`}>
                  <td style={{ whiteSpace: 'nowrap' }}>{e.date}</td>
                  <td>{e.description}</td>
                  <td>{e.debit ? currency(e.debit) : '—'}</td>
                  <td>{e.credit ? currency(e.credit) : '—'}</td>
                </tr>
              ))}
              {statement.entries.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ textAlign: 'center', color: 'var(--qcp-ink-faint)' }}>
                    {t('parties.noEntries')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {onSettleInvoice && openInvoices && openInvoices.length > 0 && (
          <div className="qcp-card" style={{ marginTop: 14, padding: 12 }}>
            <button
              className="qcp-btn qcp-btn-secondary"
              style={{ width: '100%', fontSize: 13 }}
              onClick={() => setFixOpen((v) => !v)}
            >
              🛠️ تصحيح فاتورة اتسجلت آجل بالغلط (كانت مدفوعة) {fixOpen ? '▲' : '▼'}
            </button>
            {fixOpen && (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12, color: 'var(--qcp-ink-faint)', marginBottom: 8 }}>
                  اختار الفاتورة ووسيلة الدفع الحقيقية — المتبقي هينزل من حساب العميل والفاتورة تتحسب مدفوعة.
                </div>
                <div className="qcp-table-wrap" style={{ maxHeight: 200, overflowY: 'auto' }}>
                  <table className="qcp-table">
                    <thead>
                      <tr>
                        <th>الفاتورة</th>
                        <th>التاريخ</th>
                        <th>المتبقي</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {openInvoices.map((inv) => (
                        <tr key={inv.id}>
                          <td>
                            {inv.number}
                            {inv.paymentMethod === 'mixed' && (
                              <div style={{ fontSize: 11, color: 'var(--qcp-ink-faint)' }}>مقسّمة (من {currency(inv.total)})</div>
                            )}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>{inv.createdAt}</td>
                          <td>{currency(inv.outstanding)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <select
                              className="qcp-select"
                              style={{ padding: '2px 6px', fontSize: 12 }}
                              value={fixMethod[inv.id] ?? 'cash'}
                              onChange={(e) => setFixMethod((prev) => ({ ...prev, [inv.id]: e.target.value as PaymentMethod }))}
                            >
                              <option value="cash">نقدًا</option>
                              <option value="card">بنكي</option>
                              <option value="wallet">محفظة</option>
                              <option value="vodafone_cash">فودافون كاش</option>
                              <option value="instapay">InstaPay</option>
                            </select>{' '}
                            <button
                              className="qcp-btn qcp-btn-primary"
                              style={{ padding: '2px 10px', fontSize: 12 }}
                              disabled={saving}
                              onClick={() => void handleSettle(inv)}
                            >
                              اتدفعت
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        <h3 style={{ marginTop: 20, marginBottom: 10, fontSize: 15 }}>{t('parties.recordPayment')}</h3>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="qcp-input"
            style={{ flex: 1 }}
            type="number"
            placeholder={t('parties.amount') ?? ''}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <select className="qcp-select" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            <option value="cash">نقدًا</option>
            <option value="card">بنكي</option>
            <option value="wallet">محفظة</option>
            <option value="vodafone_cash">فودافون كاش</option>
            <option value="instapay">InstaPay</option>
          </select>
        </div>
        {unpaidInvoices && unpaidInvoices.length > 0 && (
          <select
            className="qcp-select"
            style={{ width: '100%', marginTop: 8 }}
            value={invoiceId}
            onChange={(e) => setInvoiceId(e.target.value ? Number(e.target.value) : '')}
          >
            <option value="">{t('parties.linkToInvoiceOptional')}</option>
            {unpaidInvoices.map((inv) => (
              <option key={inv.id} value={inv.id}>
                {inv.number} — {t('parties.remaining')}: {currency(inv.total - inv.paid)}
              </option>
            ))}
          </select>
        )}
        <input
          className="qcp-input"
          style={{ width: '100%', marginTop: 8 }}
          placeholder={t('parties.notes') ?? ''}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />

        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          <button className="qcp-btn qcp-btn-primary" disabled={saving} onClick={handleSubmit}>
            {t('parties.save')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  )
}
