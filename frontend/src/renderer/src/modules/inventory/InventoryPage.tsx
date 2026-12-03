import { ChangeEvent, FormEvent, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  Category,
  PosUiSettings,
  Product,
  ProductImportResult,
  PurchaseLineInput,
  PurchaseMode,
  Unit,
  VendorView,
  Warehouse
} from '../../../../shared/types'
import { PurchaseInvoiceModal } from './PurchaseInvoiceModal'
import { TransferModal } from './TransferModal'
import { RecipeEditorModal } from '../restaurant/RecipeEditorModal'
import { QuickStockModal } from './QuickStockModal'
import { PurchaseListModal } from './PurchaseListModal'
import { PurchaseInvoicesModal } from './PurchaseInvoicesModal'
import { formatCurrency as currency } from '../../lib/currency'
import { playSound } from '../../lib/sounds'
import { isViewLicensed } from '../../lib/permissions'
import { useAppStore } from '../../store/appStore'
import { confirmDialog } from '../../components/ConfirmDialogHost'

const emptyForm = {
  id: null as number | null,
  name: '',
  barcode: '',
  categoryId: '' as number | '',
  unitId: '' as number | '',
  vendorId: '' as number | '',
  costPrice: '0',
  retailPrice: '0',
  wholesalePrice: '',
  wholesale2Price: '',
  packPrice: '',
  openingQuantity: '0',
  reorderPoint: '5',
  expiryDate: '',
  serialNumber: '',
  showInPos: true,
  serialTrackingEnabled: false,
  imageDataUrl: null as string | null,
  isService: false,
  commissionEnabled: false,
  commissionPercent: '0',
  commissionMin: '0',
  purchaseMode: 'every_sale' as PurchaseMode,
  reorderQty: '0',
  parentProductId: '' as number | '',
  unitsPerParent: '',
  stockSourceId: '' as number | '',
  stockSourceQty: ''
}

function daysUntil(dateStr: string): number {
  const ms = new Date(dateStr).getTime() - new Date().setHours(0, 0, 0, 0)
  return Math.ceil(ms / 86400000)
}

export function InventoryPage(): JSX.Element {
  const { t } = useTranslation()
  const [products, setProducts] = useState<Product[]>([])
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [units, setUnits] = useState<Unit[]>([])
  const [vendors, setVendors] = useState<VendorView[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [warehouseId, setWarehouseId] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  /** كل الأصناف (من غير فلتر البحث) — لاختيار «الصنف الكبير» في فورم الصنف */
  const [allProducts, setAllProducts] = useState<Product[]>([])
  const [formError, setFormError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [newWarehouseName, setNewWarehouseName] = useState('')
  const [showPurchase, setShowPurchase] = useState(false)
  /** قائمة مطلوب شراؤه وقائمة فواتير المشتريات */
  const [showPurchaseList, setShowPurchaseList] = useState(false)
  const [showPurchasesList, setShowPurchasesList] = useState(false)
  const [pendingCount, setPendingCount] = useState(0)
  /** فاتورة شراء متجهزة من قائمة مطلوب شراؤه (مورد + بنود + أرقام الطلبات) */
  const [purchaseInit, setPurchaseInit] = useState<{ vendorId: number | null; lines: PurchaseLineInput[]; requestIds: number[] } | null>(null)
  const [showTransfer, setShowTransfer] = useState(false)
  const [showWarehouses, setShowWarehouses] = useState(false)
  const [showCategories, setShowCategories] = useState(false)
  const [catSelected, setCatSelected] = useState<number[]>([])
  const [importResult, setImportResult] = useState<ProductImportResult | null>(null)
  const [importing, setImporting] = useState(false)
  const [posUiSettings, setPosUiSettings] = useState<PosUiSettings | null>(null)
  const [recipeProduct, setRecipeProduct] = useState<Product | null>(null)
  // الوصفات خاصة بالمطاعم — مخفية في النسخ اللي من غيرها
  const disabledFeatures = useAppStore((s) => s.disabledFeatures)
  const recipesAllowed = isViewLicensed('restaurant', disabledFeatures)
  const [stockProduct, setStockProduct] = useState<Product | null>(null)

  useEffect(() => {
    window.api.settings.getPosUi().then(setPosUiSettings)
    window.api.vendors.list('').then(setVendors)
  }, [])

  async function refreshProducts(wId: number): Promise<void> {
    const list = await window.api.catalog.listProducts(search, wId)
    setProducts(list)
    // القائمة الكاملة: عشان اسم الصنف الرئيسي يظهر حتى لو البحث مخفيه
    setAllProducts(search.trim() ? await window.api.catalog.listProducts('', wId) : list)
  }

  async function refreshAll(): Promise<void> {
    const [c, u, w] = await Promise.all([
      window.api.catalog.listCategories(),
      window.api.catalog.listUnits(),
      window.api.catalog.listWarehouses()
    ])
    setCategories(c)
    setUnits(u)
    setWarehouses(w)
    const activeWarehouseId = warehouseId ?? w.find((x) => x.isDefault)?.id ?? w[0]?.id
    if (activeWarehouseId) {
      setWarehouseId(activeWarehouseId)
      await refreshProducts(activeWarehouseId)
    }
  }

  useEffect(() => {
    refreshAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!showForm || !warehouseId) return
    setFormError(null)
    window.api.catalog
      .listProducts('', warehouseId)
      .then(setAllProducts)
      .catch(() => {})
  }, [showForm, warehouseId])

  useEffect(() => {
    if (!warehouseId) return
    const id = setTimeout(() => refreshProducts(warehouseId), 250)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, warehouseId])

  function handleImageChange(e: ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setForm((f) => ({ ...f, imageDataUrl: String(reader.result) }))
    reader.readAsDataURL(file)
  }

  async function handleAddCategory(): Promise<void> {
    if (!newCategoryName.trim()) return
    const cat = await window.api.catalog.createCategory(newCategoryName.trim(), null)
    setCategories((prev) => [...prev, cat])
    setForm((f) => ({ ...f, categoryId: cat.id }))
    setNewCategoryName('')
  }

  async function handleAddWarehouse(): Promise<void> {
    if (!newWarehouseName.trim()) return
    const wh = await window.api.catalog.createWarehouse(newWarehouseName.trim())
    setWarehouses((prev) => [...prev, wh])
    setNewWarehouseName('')
  }

  async function handleExportProducts(): Promise<void> {
    await window.api.catalog.exportProducts()
  }

  async function handleDownloadTemplate(): Promise<void> {
    await window.api.catalog.exportProductsTemplate()
  }

  async function handleImportProducts(): Promise<void> {
    setImporting(true)
    try {
      const result = await window.api.catalog.importProducts()
      if (result.canceled) return
      setImportResult(result)
      if (warehouseId) await refreshProducts(warehouseId)
    } finally {
      setImporting(false)
    }
  }

  function refreshPendingCount(): void {
    window.api.purchaseRequests.pendingCount().then(setPendingCount).catch(() => {})
  }

  useEffect(() => {
    refreshPendingCount()
    return window.api.onDataChanged(refreshPendingCount)
  }, [])

  function startEdit(p: Product): void {
    setForm({
      id: p.id,
      name: p.name,
      barcode: p.barcode,
      categoryId: p.categoryId ?? '',
      unitId: p.unitId ?? '',
      vendorId: p.vendorId ?? '',
      costPrice: String(p.costPrice),
      retailPrice: String(p.retailPrice),
      wholesalePrice: p.prices.wholesale != null ? String(p.prices.wholesale) : '',
      wholesale2Price: p.prices.wholesale2 != null ? String(p.prices.wholesale2) : '',
      packPrice: p.prices.pack != null ? String(p.prices.pack) : '',
      openingQuantity: '0',
      reorderPoint: String(p.reorderPoint),
      expiryDate: p.expiryDate ?? '',
      serialNumber: p.serialNumber ?? '',
      showInPos: p.showInPos,
      serialTrackingEnabled: p.serialTrackingEnabled,
      imageDataUrl: p.imageDataUrl,
      isService: p.isService,
      commissionEnabled: p.commissionEnabled,
      commissionPercent: String(p.commissionPercent),
      commissionMin: String(p.commissionMin),
      purchaseMode: p.purchaseMode,
      reorderQty: String(p.reorderQty),
      parentProductId: p.parentProductId ?? '',
      unitsPerParent: p.parentProductId ? String(p.unitsPerParent) : '',
      stockSourceId: p.stockSourceId ?? '',
      stockSourceQty: p.stockSourceId ? String(p.stockSourceQty) : ''
    })
    setShowForm(true)
  }

  async function handleDeleteProduct(p: Product): Promise<void> {
    if (!warehouseId) return
    if (!await confirmDialog(t('inventory.confirmDeleteProduct', { name: p.name }) ?? '')) return
    await window.api.catalog.deleteProduct(p.id)
    playSound('delete')
    await refreshProducts(warehouseId)
  }

  function toggleSelect(id: number): void {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const allSelected = products.length > 0 && selectedIds.length === products.length

  function toggleSelectAll(): void {
    setSelectedIds(allSelected ? [] : products.map((p) => p.id))
  }

  async function deleteSelectedProducts(): Promise<void> {
    if (!warehouseId || selectedIds.length === 0) return
    if (!await confirmDialog(`هل أنت متأكد من حذف ${selectedIds.length} صنف؟`)) return
    await window.api.catalog.deleteProducts(selectedIds)
    playSound('delete')
    setSelectedIds([])
    await refreshProducts(warehouseId)
  }

  async function deleteSelectedCategories(): Promise<void> {
    if (catSelected.length === 0) return
    if (!await confirmDialog(`هل أنت متأكد من حذف ${catSelected.length} تصنيف؟ (الأصناف المرتبطة بيهم هتفضل من غير تصنيف)`)) return
    await window.api.catalog.deleteCategories(catSelected)
    playSound('delete')
    setCatSelected([])
    await refreshAll()
  }

  async function printSelectedLabels(): Promise<void> {
    const items = products
      .filter((p) => selectedIds.includes(p.id))
      .map((p) => ({ barcode: p.barcode, name: p.name, price: p.retailPrice }))
    if (items.length) await window.api.print.labels(items)
  }

  /** حقول الخدمة/العمولة (العمولة مش بتتفعّل إلا لو الصنف خدمة) */
  function servicePayload(): {
    isService: boolean
    commissionEnabled: boolean
    commissionPercent: number
    commissionMin: number
    purchaseMode: PurchaseMode
    reorderQty: number
    parentProductId: number | null
    unitsPerParent: number
    stockSourceId: number | null
    stockSourceQty: number
  } {
    const commission = form.isService && form.commissionEnabled
    const linked = !form.isService && form.stockSourceId !== ''
    return {
      stockSourceId: linked ? Number(form.stockSourceId) : null,
      stockSourceQty: linked ? Number(form.stockSourceQty) || 0 : 0,
      purchaseMode: form.isService ? 'none' : form.purchaseMode,
      reorderQty: form.purchaseMode === 'min_stock' ? Number(form.reorderQty) || 0 : 0,
      parentProductId: linked || form.isService || form.parentProductId === '' ? null : Number(form.parentProductId),
      unitsPerParent: linked || form.isService || form.parentProductId === '' ? 0 : Number(form.unitsPerParent) || 0,
      isService: form.isService,
      commissionEnabled: commission,
      commissionPercent: commission ? Number(form.commissionPercent) || 0 : 0,
      commissionMin: commission ? Number(form.commissionMin) || 0 : 0
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!warehouseId) return
    setFormError(null)
    if (!form.isService && form.stockSourceId !== '' && !(Number(form.stockSourceQty) > 0)) {
      setFormError('اكتب الوحدة دي بتخصم كام من الصنف الرئيسي')
      return
    }
    if (!form.isService && form.stockSourceId === '' && form.parentProductId !== '' && !(Number(form.unitsPerParent) > 0)) {
      setFormError('اكتب الوحدة الكبيرة فيها كام من الصنف ده')
      return
    }

    try {
    if (form.id === null) {
      await window.api.catalog.createProduct({
        name: form.name.trim(),
        barcode: form.barcode.trim(),
        categoryId: form.categoryId === '' ? null : Number(form.categoryId),
        unitId: form.unitId === '' ? null : Number(form.unitId),
        vendorId: form.vendorId === '' ? null : Number(form.vendorId),
        costPrice: Number(form.costPrice) || 0,
        retailPrice: Number(form.retailPrice) || 0,
        wholesalePrice: Number(form.wholesalePrice) || 0,
        wholesale2Price: Number(form.wholesale2Price) || 0,
        packPrice: Number(form.packPrice) || 0,
        openingQuantity: Number(form.openingQuantity) || 0,
        reorderPoint: Number(form.reorderPoint) || 0,
        warehouseId,
        expiryDate: form.expiryDate || null,
        serialNumber: form.serialNumber.trim() || null,
        showInPos: form.showInPos,
        serialTrackingEnabled: form.serialTrackingEnabled,
        imageDataUrl: form.imageDataUrl,
        ...servicePayload()
      })
    } else {
      await window.api.catalog.updateProduct(form.id, {
        name: form.name.trim(),
        barcode: form.barcode.trim(),
        categoryId: form.categoryId === '' ? null : Number(form.categoryId),
        unitId: form.unitId === '' ? null : Number(form.unitId),
        vendorId: form.vendorId === '' ? null : Number(form.vendorId),
        costPrice: Number(form.costPrice) || 0,
        retailPrice: Number(form.retailPrice) || 0,
        wholesalePrice: Number(form.wholesalePrice) || 0,
        wholesale2Price: Number(form.wholesale2Price) || 0,
        packPrice: Number(form.packPrice) || 0,
        reorderPoint: Number(form.reorderPoint) || 0,
        expiryDate: form.expiryDate || null,
        serialNumber: form.serialNumber.trim() || null,
        showInPos: form.showInPos,
        serialTrackingEnabled: form.serialTrackingEnabled,
        imageDataUrl: form.imageDataUrl,
        ...servicePayload()
      })
    }
    } catch (err: any) {
      setFormError(err?.message ?? 'تعذر حفظ الصنف')
      return
    }
    playSound('save')
    setForm(emptyForm)
    setShowForm(false)
    refreshProducts(warehouseId)
  }

  return (
    <div>
      <div className="qcp-page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <h1>{t('inventory.title')}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="qcp-btn qcp-btn-secondary" onClick={() => { setCatSelected([]); setShowCategories(true) }}>
            🏷️ التصنيفات
          </button>
          <button className="qcp-btn qcp-btn-secondary" onClick={() => setShowWarehouses(true)}>
            🏬 {t('inventory.warehouse')}
          </button>
          {posUiSettings?.multiWarehouseEnabled !== false && (
            <button className="qcp-btn qcp-btn-secondary" onClick={() => setShowTransfer(true)}>
              🔁 {t('inventory.transferStock')}
            </button>
          )}
          <button className="qcp-btn qcp-btn-secondary" onClick={() => setShowPurchaseList(true)}>
            📝 مطلوب شراؤه{pendingCount > 0 ? ` (${pendingCount})` : ''}
          </button>
          <button className="qcp-btn qcp-btn-secondary" onClick={() => setShowPurchasesList(true)}>
            🧾 فواتير المشتريات
          </button>
          <button
            className="qcp-btn qcp-btn-secondary"
            onClick={() => {
              setPurchaseInit(null)
              setShowPurchase(true)
            }}
          >
            📥 {t('inventory.purchaseInvoice')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" onClick={handleDownloadTemplate}>
            📋 {t('inventory.downloadImportTemplate')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" onClick={handleExportProducts}>
            ⬇️ {t('inventory.exportProducts')}
          </button>
          <button className="qcp-btn qcp-btn-secondary" disabled={importing} onClick={handleImportProducts}>
            ⬆️ {t('inventory.importProducts')}
          </button>
          <button
            className="qcp-btn qcp-btn-secondary"
            disabled={selectedIds.length === 0}
            onClick={printSelectedLabels}
          >
            🏷️ {t('inventory.printSelectedBarcodes')} {selectedIds.length > 0 ? `(${selectedIds.length})` : ''}
          </button>
          <button
            className="qcp-btn qcp-btn-danger"
            disabled={selectedIds.length === 0}
            onClick={deleteSelectedProducts}
          >
            🗑️ حذف المحدد {selectedIds.length > 0 ? `(${selectedIds.length})` : ''}
          </button>
          <button
            className="qcp-btn qcp-btn-primary"
            onClick={() => {
              setForm(emptyForm)
              setShowForm(true)
            }}
          >
            + {t('inventory.addProduct')}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        {posUiSettings?.multiWarehouseEnabled !== false && (
          <select
            className="qcp-select"
            value={warehouseId ?? ''}
            onChange={(e) => setWarehouseId(Number(e.target.value))}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        )}
        <input
          className="qcp-input"
          style={{ width: 320 }}
          placeholder={t('common.search') ?? ''}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="qcp-table-wrap">
        <table className="qcp-table">
          <thead>
            <tr>
              <th style={{ width: 32 }}>
                <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} title={t('inventory.selectAll') ?? ''} />
              </th>
              <th>{t('inventory.name')}</th>
              <th>{t('inventory.barcodeColumn')}</th>
              <th>{t('inventory.costPrice')}</th>
              <th>{t('inventory.retailPrice')}</th>
              <th>{t('inventory.wholesalePrice')}</th>
              <th>{t('inventory.quantity')}</th>
              <th>{t('inventory.expiryDate')}</th>
              <th>{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td style={{ textAlign: 'center' }}>
                  <input type="checkbox" checked={selectedIds.includes(p.id)} onChange={() => toggleSelect(p.id)} />
                </td>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 6,
                        overflow: 'hidden',
                        flexShrink: 0,
                        background: 'var(--qcp-bg-sunken)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center'
                      }}
                    >
                      {p.imageDataUrl ? (
                        <img src={p.imageDataUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <span style={{ fontSize: 13 }}>📦</span>
                      )}
                    </div>
                    <span>
                      {p.name}
                      {p.stockSourceId != null && (
                        <span style={{ display: 'block', fontSize: 11, color: 'var(--qcp-ink-faint)' }}>
                          🛢️ بيتخصم من: {allProducts.find((m) => m.id === p.stockSourceId)?.name ?? 'صنف رئيسي'} ({p.stockSourceQty})
                        </span>
                      )}
                      {allProducts.some((c) => c.stockSourceId === p.id) && (
                        <span style={{ display: 'block', fontSize: 11, color: 'var(--qcp-ink-faint)' }}>
                          🛢️ صنف رئيسي — عدد الأصناف المربوطة بيه: {allProducts.filter((c) => c.stockSourceId === p.id).length}
                        </span>
                      )}
                      {!p.showInPos && (
                        <span className="qcp-pill" style={{ marginInlineStart: 6, fontSize: 10 }}>
                          {t('inventory.hiddenFromPos')}
                        </span>
                      )}
                    </span>
                  </div>
                </td>
                <td style={{ fontFamily: 'var(--qcp-mono)' }}>{p.barcode}</td>
                <td>{currency(p.costPrice)}</td>
                <td>{currency(p.retailPrice)}</td>
                <td>{p.prices.wholesale != null ? currency(p.prices.wholesale) : '—'}</td>
                <td>
                  {p.isService ? (
                    <span className="qcp-pill">🛠 خدمة</span>
                  ) : (
                    <span className={`qcp-pill ${p.quantity <= p.reorderPoint ? 'critical' : 'accent'}`}>
                      {p.quantity}
                    </span>
                  )}
                </td>
                <td>
                  {p.expiryDate ? (
                    <span className={`qcp-pill ${daysUntil(p.expiryDate) <= 30 ? 'critical' : ''}`}>
                      {p.expiryDate}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  <div className="qcp-row-actions">
                    <button
                      className="qcp-btn qcp-btn-secondary"
                      title={t('inventory.editProduct') ?? ''}
                      onClick={() => startEdit(p)}
                    >
                      ✏️ <span className="qcp-btn-label">{t('inventory.editProduct')}</span>
                    </button>
                    <button
                      className="qcp-btn qcp-btn-secondary"
                      title={t('inventory.printBarcode') ?? ''}
                      onClick={() => window.api.print.labels([{ barcode: p.barcode, name: p.name, price: p.retailPrice }])}
                    >
                      🏷️ <span className="qcp-btn-label">{t('inventory.printBarcode')}</span>
                    </button>
                    {recipesAllowed && (
                      <button className="qcp-btn qcp-btn-secondary" title="الوصفة" onClick={() => setRecipeProduct(p)}>
                        🧾 <span className="qcp-btn-label">الوصفة</span>
                      </button>
                    )}
                    <button className="qcp-btn qcp-btn-secondary" title="الكمية" onClick={() => setStockProduct(p)}>
                      🔢 <span className="qcp-btn-label">الكمية</span>
                    </button>
                    <button
                      className="qcp-btn qcp-btn-secondary"
                      style={{ color: 'var(--qcp-critical)' }}
                      title={t('inventory.deleteProduct') ?? ''}
                      onClick={() => handleDeleteProduct(p)}
                    >
                      🗑️ <span className="qcp-btn-label">{t('inventory.deleteProduct')}</span>
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {products.length === 0 && (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', color: 'var(--qcp-ink-faint)' }}>
                  —
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <div className="qcp-modal-backdrop">
          <form
            className="qcp-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault()
            }}
          >
            <h2 style={{ marginTop: 0 }}>{form.id === null ? t('inventory.addProduct') : t('inventory.editProduct')}</h2>

            <div className="qcp-field">
              <label>{t('inventory.image')}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <div
                  style={{
                    width: 64,
                    height: 64,
                    borderRadius: 10,
                    border: '1px dashed var(--qcp-border-strong)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    overflow: 'hidden',
                    background: 'var(--qcp-bg-sunken)',
                    flexShrink: 0
                  }}
                >
                  {form.imageDataUrl ? (
                    <img src={form.imageDataUrl} alt="" style={{ maxWidth: '100%', maxHeight: '100%' }} />
                  ) : (
                    <span style={{ fontSize: 22 }}>📦</span>
                  )}
                </div>
                <label className="qcp-btn qcp-btn-secondary" style={{ cursor: 'pointer' }}>
                  {t('inventory.uploadImage')}
                  <input type="file" accept="image/*" onChange={handleImageChange} style={{ display: 'none' }} />
                </label>
                {form.imageDataUrl && (
                  <button
                    type="button"
                    className="qcp-btn qcp-btn-secondary"
                    onClick={() => setForm((f) => ({ ...f, imageDataUrl: null }))}
                  >
                    {t('inventory.removeImage')}
                  </button>
                )}
              </div>
            </div>

            <div className="qcp-field">
              <label>{t('inventory.name')}</label>
              <input
                className="qcp-input"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>

            <div className="qcp-field">
              <label>{t('inventory.barcode')}</label>
              <input
                className="qcp-input"
                value={form.barcode}
                onChange={(e) => setForm((f) => ({ ...f, barcode: e.target.value }))}
              />
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.category')}</label>
                <select
                  className="qcp-select"
                  value={form.categoryId}
                  onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value ? Number(e.target.value) : '' }))}
                >
                  <option value="">—</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.unit')}</label>
                <select
                  className="qcp-select"
                  value={form.unitId}
                  onChange={(e) => setForm((f) => ({ ...f, unitId: e.target.value ? Number(e.target.value) : '' }))}
                >
                  <option value="">—</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="qcp-field">
              <label>{t('inventory.vendor')}</label>
              <select
                className="qcp-select"
                value={form.vendorId}
                onChange={(e) => setForm((f) => ({ ...f, vendorId: e.target.value ? Number(e.target.value) : '' }))}
              >
                <option value="">—</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <input
                className="qcp-input"
                style={{ flex: 1 }}
                placeholder={t('inventory.newCategory') ?? ''}
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
              />
              <button type="button" className="qcp-btn qcp-btn-secondary" onClick={handleAddCategory}>
                +
              </button>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.costPrice')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  step="0.01"
                  value={form.costPrice}
                  onChange={(e) => setForm((f) => ({ ...f, costPrice: e.target.value }))}
                />
              </div>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.retailPrice')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  step="0.01"
                  value={form.retailPrice}
                  onChange={(e) => setForm((f) => ({ ...f, retailPrice: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.wholesalePrice')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  step="0.01"
                  value={form.wholesalePrice}
                  onChange={(e) => setForm((f) => ({ ...f, wholesalePrice: e.target.value }))}
                />
              </div>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.wholesale2Price')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  step="0.01"
                  value={form.wholesale2Price}
                  onChange={(e) => setForm((f) => ({ ...f, wholesale2Price: e.target.value }))}
                />
              </div>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.packPrice')}</label>
                <input
                  className="qcp-input"
                  type="number"
                  step="0.01"
                  value={form.packPrice}
                  onChange={(e) => setForm((f) => ({ ...f, packPrice: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10 }}>
              {form.id === null && form.stockSourceId === '' && (
                <div className="qcp-field" style={{ flex: 1 }}>
                  <label>{t('inventory.openingQuantity')}</label>
                  <input
                    className="qcp-input"
                    type="number"
                    value={form.openingQuantity}
                    onChange={(e) => setForm((f) => ({ ...f, openingQuantity: e.target.value }))}
                  />
                </div>
              )}
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.reorderPoint')} (الحد الأدنى)</label>
                <input
                  className="qcp-input"
                  type="number"
                  value={form.reorderPoint}
                  onChange={(e) => setForm((f) => ({ ...f, reorderPoint: e.target.value }))}
                />
              </div>
            </div>

            {form.id !== null && allProducts.some((c) => c.stockSourceId === form.id) && (
              <div className="qcp-card" style={{ padding: 10, marginBottom: 10, background: 'var(--qcp-bg-sunken)' }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>🛢️ ده صنف رئيسي — الأصناف دي بتتخصم منه:</div>
                {allProducts
                  .filter((c) => c.stockSourceId === form.id)
                  .map((c) => (
                    <div key={c.id} style={{ fontSize: 13, padding: '2px 0' }}>
                      {c.barcode} — {c.name}: الوحدة تخصم <b>{c.stockSourceQty}</b>
                    </div>
                  ))}
                <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)', marginTop: 4 }}>لتغيير الربط افتح الصنف الفرعي نفسه.</div>
              </div>
            )}

            {!form.isService && form.parentProductId === '' && !allProducts.some((c) => form.id !== null && c.stockSourceId === form.id) && (
              <div className="qcp-card" style={{ padding: 10, marginBottom: 10, background: 'var(--qcp-bg-sunken)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <div className="qcp-field" style={{ flex: 2 }}>
                    <label>🛢️ بيتخصم من صنف رئيسي (جركن من زيت بالكيلو)</label>
                    <select
                      className="qcp-select"
                      value={form.stockSourceId}
                      onChange={(e) => setForm((f) => ({ ...f, stockSourceId: e.target.value === '' ? '' : Number(e.target.value) }))}
                    >
                      <option value="">— لا، له رصيد خاص بيه —</option>
                      {allProducts
                        .filter((p) => !p.isService && p.id !== form.id && p.stockSourceId == null)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.barcode} — {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  {form.stockSourceId !== '' && (
                    <div className="qcp-field" style={{ flex: 1 }}>
                      <label>الوحدة تخصم كام؟</label>
                      <input
                        className="qcp-input"
                        type="number"
                        min={0}
                        step="any"
                        placeholder="مثال: 18"
                        value={form.stockSourceQty}
                        onChange={(e) => setForm((f) => ({ ...f, stockSourceQty: e.target.value }))}
                      />
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)', marginTop: 4 }}>
                  مثال: «جركن أولين 18 كيلو» بيتخصم من «زيت أولين» والوحدة تخصم 18. الصنف ده مالوش رصيد خاص: بيع جركن بينقص 18 كيلو من
                  الرئيسي (ولو كان له رصيد قديم بيتصفّر).
                </div>
              </div>
            )}

            {!form.isService && form.stockSourceId === '' && !allProducts.some((c) => form.id !== null && c.stockSourceId === form.id) && (
              <div className="qcp-card" style={{ padding: 10, marginBottom: 10, background: 'var(--qcp-bg-sunken)' }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <div className="qcp-field" style={{ flex: 2 }}>
                    <label>📦 صنف فرعي من وحدة أكبر (اختياري)</label>
                    <select
                      className="qcp-select"
                      value={form.parentProductId}
                      onChange={(e) => setForm((f) => ({ ...f, parentProductId: e.target.value === '' ? '' : Number(e.target.value) }))}
                    >
                      <option value="">— مش فرعي (صنف عادي) —</option>
                      {allProducts
                        .filter((p) => !p.isService && p.id !== form.id && (p.parentProductId == null || p.id === form.parentProductId))
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  {form.parentProductId !== '' && (
                    <div className="qcp-field" style={{ flex: 1 }}>
                      <label>الوحدة الكبيرة فيها كام؟</label>
                      <input
                        className="qcp-input"
                        type="number"
                        min={0}
                        step="any"
                        placeholder="مثال: 100"
                        value={form.unitsPerParent}
                        onChange={(e) => setForm((f) => ({ ...f, unitsPerParent: e.target.value }))}
                      />
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)', marginTop: 4 }}>
                  مثال: «زيت كيلو» فرعي من «زيت جركن» والجركن فيه 100. بتبيع الجركن بسعره والكيلو بسعره، ولما رصيد الكيلو يخلص البرنامج بيفتح جركن
                  تلقائيًا (ينقص جركن ويزوّد 100 كيلو).
                </div>
              </div>
            )}

            {!form.isService && (
              <div className="qcp-card" style={{ padding: 10, marginBottom: 10, background: 'var(--qcp-bg-sunken)' }}>
                <div className="qcp-field">
                  <label>📝 قائمة «مطلوب شراؤه»</label>
                  <select
                    className="qcp-select"
                    value={form.purchaseMode}
                    onChange={(e) => setForm((f) => ({ ...f, purchaseMode: e.target.value as PurchaseMode }))}
                  >
                    <option value="every_sale">كل قطعة تتباع تتسجل</option>
                    <option value="min_stock">لما الرصيد يوصل للحد الأدنى (حد التنبيه)</option>
                    <option value="none">ماتتسجلش</option>
                  </select>
                </div>
                {form.purchaseMode === 'min_stock' && (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 8 }}>
                    <div className="qcp-field" style={{ flex: 1 }}>
                      <label>الكمية المطلوب شراؤها (اختياري)</label>
                      <input
                        className="qcp-input"
                        type="number"
                        min={0}
                        value={form.reorderQty}
                        onChange={(e) => setForm((f) => ({ ...f, reorderQty: e.target.value }))}
                      />
                    </div>
                    <div style={{ flex: 1.6, fontSize: 11.5, color: 'var(--qcp-ink-faint)' }}>
                      لما رصيد الصنف بعد البيع يوصل لـ {Number(form.reorderPoint) || 0} أو أقل بيتضاف لقائمة مطلوب شراؤه مرة واحدة. لو سبت الكمية 0 بيطلب
                      اللي يكمّل لضعف الحد الأدنى، وتقدر تعدّلها من القائمة.
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10 }}>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.expiryDate')}</label>
                <input
                  className="qcp-input"
                  type="date"
                  value={form.expiryDate}
                  onChange={(e) => setForm((f) => ({ ...f, expiryDate: e.target.value }))}
                />
              </div>
              <div className="qcp-field" style={{ flex: 1 }}>
                <label>{t('inventory.serialNumber')}</label>
                <input
                  className="qcp-input"
                  placeholder="SN-2026-001"
                  value={form.serialNumber}
                  onChange={(e) => setForm((f) => ({ ...f, serialNumber: e.target.value }))}
                />
              </div>
            </div>

            <div className="qcp-card" style={{ marginTop: 10, padding: 10, background: 'var(--qcp-bg-sunken)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={form.isService}
                  onChange={(e) => setForm((f) => ({ ...f, isService: e.target.checked, commissionEnabled: e.target.checked ? f.commissionEnabled : false }))}
                />
                🛠 خدمة
              </label>
              <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)', marginTop: 2 }}>
                مثال: تركيب فيميه، كشف أعطال، سحب فودافون كاش. الخدمة من غير مخزون وبتتباع بدون تحقق كمية.
              </div>
              {form.isService && (
                <>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={form.commissionEnabled}
                      onChange={(e) => setForm((f) => ({ ...f, commissionEnabled: e.target.checked }))}
                    />
                    💰 عمولة على مبلغ العملية (اختياري)
                  </label>
                  {form.commissionEnabled && (
                    <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                      <div className="qcp-field" style={{ flex: 1 }}>
                        <label>نسبة العمولة المقترحة % (اختياري)</label>
                        <input
                          className="qcp-input"
                          type="number"
                          min={0}
                          step="0.01"
                          value={form.commissionPercent}
                          onChange={(e) => setForm((f) => ({ ...f, commissionPercent: e.target.value }))}
                        />
                      </div>
                      <div className="qcp-field" style={{ flex: 1 }}>
                        <label>حد أدنى للعمولة (اختياري)</label>
                        <input
                          className="qcp-input"
                          type="number"
                          min={0}
                          value={form.commissionMin}
                          onChange={(e) => setForm((f) => ({ ...f, commissionMin: e.target.value }))}
                        />
                      </div>
                      <div style={{ flex: 1.2, fontSize: 11.5, color: 'var(--qcp-ink-faint)', alignSelf: 'center' }}>
                        وقت البيع بتكتب العمولة بإيدك (لأنها مش واحدة كل مرة). لو حطيت نسبة، بتتقترح لك من المبلغ وتقدر تغيّرها.
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.showInPos}
                onChange={(e) => setForm((f) => ({ ...f, showInPos: e.target.checked }))}
              />
              {t('inventory.showInPos')}
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={form.serialTrackingEnabled}
                onChange={(e) => setForm((f) => ({ ...f, serialTrackingEnabled: e.target.checked }))}
              />
              {t('inventory.serialTrackingEnabled')}
            </label>
            <div style={{ fontSize: 11.5, color: 'var(--qcp-ink-faint)', marginTop: 2 }}>
              {t('inventory.serialTrackingEnabledHint')}
            </div>

            {formError && (
              <div className="qcp-pill critical" style={{ marginTop: 10 }}>
                {formError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
              <button className="qcp-btn qcp-btn-primary" type="submit">
                {t('inventory.save')}
              </button>
              <button
                className="qcp-btn qcp-btn-secondary"
                type="button"
                onClick={() => {
                  setForm(emptyForm)
                  setShowForm(false)
                }}
              >
                {t('inventory.cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCategories && (
        <div className="qcp-modal-backdrop" onClick={() => setShowCategories(false)}>
          <div className="qcp-modal" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>التصنيفات</h2>
            <div className="qcp-table-wrap" style={{ marginBottom: 14, maxHeight: '50vh', overflow: 'auto' }}>
              <table className="qcp-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        checked={categories.length > 0 && catSelected.length === categories.length}
                        onChange={() => setCatSelected(catSelected.length === categories.length ? [] : categories.map((c) => c.id))}
                        title="تحديد الكل"
                      />
                    </th>
                    <th>التصنيف</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={catSelected.includes(c.id)}
                          onChange={() => setCatSelected((prev) => (prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id]))}
                        />
                      </td>
                      <td>{c.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="qcp-btn qcp-btn-danger" disabled={catSelected.length === 0} onClick={deleteSelectedCategories}>
                🗑️ حذف المحدد {catSelected.length > 0 ? `(${catSelected.length})` : ''}
              </button>
              <button className="qcp-btn qcp-btn-secondary" onClick={() => setShowCategories(false)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {showWarehouses && (
        <div className="qcp-modal-backdrop" onClick={() => setShowWarehouses(false)}>
          <div className="qcp-modal" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>{t('inventory.warehouse')}</h2>
            <div className="qcp-table-wrap" style={{ marginBottom: 14 }}>
              <table className="qcp-table">
                <tbody>
                  {warehouses.map((w) => (
                    <tr key={w.id}>
                      <td>{w.name}</td>
                      <td>{w.isDefault && <span className="qcp-pill accent">افتراضي</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="qcp-input"
                style={{ flex: 1 }}
                placeholder={t('inventory.newWarehouse') ?? ''}
                value={newWarehouseName}
                onChange={(e) => setNewWarehouseName(e.target.value)}
              />
              <button className="qcp-btn qcp-btn-primary" onClick={handleAddWarehouse}>
                + {t('inventory.newWarehouse')}
              </button>
            </div>
            <button className="qcp-btn qcp-btn-secondary" style={{ marginTop: 14 }} onClick={() => setShowWarehouses(false)}>
              {t('common.close')}
            </button>
          </div>
        </div>
      )}

      {showTransfer && warehouseId && (
        <TransferModal
          warehouses={warehouses}
          defaultWarehouseId={warehouseId}
          onClose={() => setShowTransfer(false)}
          onSaved={() => refreshProducts(warehouseId)}
        />
      )}

      {recipeProduct && <RecipeEditorModal product={recipeProduct} onClose={() => setRecipeProduct(null)} />}

      {stockProduct && warehouseId && (
        <QuickStockModal
          product={stockProduct}
          warehouseId={warehouseId}
          onClose={() => setStockProduct(null)}
          onSaved={() => refreshProducts(warehouseId)}
        />
      )}

      {showPurchase && warehouseId && (
        <PurchaseInvoiceModal
          warehouses={warehouses}
          defaultWarehouseId={warehouseId}
          initial={purchaseInit ?? undefined}
          onClose={() => {
            setShowPurchase(false)
            setPurchaseInit(null)
          }}
          onSaved={() => {
            refreshProducts(warehouseId)
            refreshPendingCount()
          }}
        />
      )}

      {showPurchaseList && (
        <PurchaseListModal
          onClose={() => {
            setShowPurchaseList(false)
            refreshPendingCount()
          }}
          onBuy={(init) => {
            setPurchaseInit(init)
            setShowPurchaseList(false)
            setShowPurchase(true)
          }}
        />
      )}

      {showPurchasesList && <PurchaseInvoicesModal onClose={() => setShowPurchasesList(false)} />}

      {importResult && (
        <div className="qcp-modal-backdrop" onClick={() => setImportResult(null)}>
          <div className="qcp-modal" onClick={(e) => e.stopPropagation()}>
            <h2 style={{ marginTop: 0 }}>{t('inventory.importSummaryTitle')}</h2>
            {!importResult.ok && (
              <div className="qcp-pill critical" style={{ marginBottom: 12 }}>
                {importResult.error}
              </div>
            )}
            {importResult.ok && (
              <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
                <span className="qcp-pill success">
                  {t('inventory.importCreatedCount')}: {importResult.created}
                </span>
                <span className="qcp-pill accent">
                  {t('inventory.importUpdatedCount')}: {importResult.updated}
                </span>
                <span className={`qcp-pill ${importResult.rowErrors.length ? 'critical' : ''}`}>
                  {t('inventory.importErrorsCount')}: {importResult.rowErrors.length}
                </span>
              </div>
            )}
            {importResult.rowErrors.length > 0 && (
              <div style={{ maxHeight: 220, overflowY: 'auto', fontSize: 12.5 }}>
                {importResult.rowErrors.map((e, idx) => (
                  <div key={idx} style={{ padding: '4px 0', borderBottom: '1px solid var(--qcp-border)' }}>
                    {t('inventory.importRowError')} {e.row}: {e.message}
                  </div>
                ))}
              </div>
            )}
            <button
              className="qcp-btn qcp-btn-secondary"
              style={{ marginTop: 14, width: '100%' }}
              onClick={() => setImportResult(null)}
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
