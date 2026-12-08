import type { AttendancePayrollApproval, AttendancePayrollRules, AttendanceSettingsInput } from '../shared/types'
import {
  approveAttendancePayroll,
  attendanceReport,
  calculateAttendancePayroll,
  getAttendanceSettings,
  getPayrollRules,
  saveEmployeeShift,
  savePayrollRules,
  linkEmployee,
  listDeviceUsers,
  listEmployeeLinks,
  saveAttendanceSettings,
  syncAttendance,
  testAttendanceDevice
} from './services/attendance'
import { approveWithSupervisorPassword, listLoginUsers, login } from './services/auth'
import {
  bulkCreateProducts,
  bulkUpdatePricesAndImages,
  createCategory,
  createProduct,
  createUnit,
  createWarehouse,
  deleteProduct,
  deleteProducts,
  deleteCategories,
  adjustProductStock,
  listCategories,
  listProducts,
  listUnits,
  listWarehouses,
  listAllWarehouses,
  getStockByWarehouse,
  updateProduct
} from './services/catalog'
import { checkout } from './services/pos'
import {
  deleteDeliveryZone,
  listDeliveryOrders,
  listDeliveryZones,
  reassignDeliveryDriver,
  updateDeliveryStatus,
  upsertDeliveryZone
} from './services/deliveryTracking'
import { createReservation, deleteReservation, listReservations, updateReservationStatus } from './services/reservations'
import {
  createUser,
  deleteUser,
  getUserPermissions,
  listUserActivity,
  listUsers,
  updateUser
} from './services/users'
import { createCustomShortcut, deleteShortcut, listShortcuts, updateShortcut } from './services/shortcuts'
import { testAssistantConnection } from './services/assistant'
import { clearChatHistory, getChatHistory, logAssistantNote, sendAssistantMessage } from './services/assistantChat'
import { transferStock } from './services/stockTransfer'
import {
  createPurchaseInvoice,
  getPurchaseInvoiceView,
  listPurchaseInvoices,
  listPurchaseReturns,
  returnPurchaseLines
} from './services/purchases'
import { createStockPermit, deleteStockPermit, getStockPermitView, listStockPermits } from './services/stockPermits'
import {
  deleteInvoice,
  getInvoiceView,
  getReceiptQr,
  listInvoices,
  listSalesReturns,
  restoreInvoice,
  returnInvoiceLines,
  updateInvoice
} from './services/invoices'
import { getOverviewSummary, runReport } from './services/reports'
import { exportReportToExcel, exportReportToPdf } from './services/exportReport'
import { exportProductsTemplate, exportProductsToExcel, importProductsFromExcel } from './services/catalogImportExport'
import { exportCustomersToExcel, importCustomersFromExcel } from './services/customersImportExport'
import {
  deleteCaptain,
  deleteDeliveryDriver,
  getAssistantSettings,
  getBackupSettings,
  getBarcodeLabelSettings,
  getCategoryPrinters,
  getDeviceSettings,
  getLoyaltySettings,
  getPrintSettings,
  getPosUiSettings,
  getPriceCheckerSyncSettings,
  getRestaurantSettings,
  getStoreSettings,
  getSystemPrinters,
  getTaxSettings,
  listCaptains,
  listDeliveryDrivers,
  setCategoryPrinter,
  updateAssistantSettings,
  updatePosUiSettings,
  updateBackupSettings,
  updateBarcodeLabelSettings,
  updateDeviceSettings,
  updateLoyaltySettings,
  updatePrintSettings,
  updateRestaurantSettings,
  updateStoreSettings,
  updateTaxSettings,
  upsertCaptain,
  upsertDeliveryDriver,
  getWhatsAppSettings,
  updateWhatsAppSettings
} from './services/settings'
import {
  getWhatsAppStatus,
  logoutWhatsApp,
  notifyCustomerPaymentByWhatsApp,
  notifyDirectReturnByWhatsApp,
  notifySalesReturnByWhatsApp,
  sendCustomerStatementByWhatsApp,
  sendHeldInvoiceByWhatsApp,
  sendWhatsAppMessage,
  sendCustomerStatementLinkByWhatsApp,
  sendVendorStatementLinkByWhatsApp,
  startWhatsAppPairing
} from './services/whatsapp'
import {
  createStatementLink,
  createVendorStatementLink,
  getStatementLinkInfo,
  getVendorStatementLinkInfo,
  revokeStatementLink,
  revokeVendorStatementLink
} from './services/statementLink'
import { generateBarcodeDataUrl, decodeWeightBarcode } from './services/barcode'
import {
  openCashDrawer,
  previewQuotation,
  previewReceipt,
  previewShiftSummary,
  previewStockPermit,
  printBarcodeLabels,
  printQuotation,
  printReceipt,
  printShiftSummary,
  printStockPermit
} from './services/print'
import { getWebLicenseStatus } from './services/licenseWeb'
import { createBranch, listBranches, updateBranch } from './services/branches'
import type { BranchInput } from '../shared/types'
import { listBackups, restoreBackup, runLocalBackup, scheduleAutoBackup } from './services/backup'
import {
  saveAndReschedulePriceCheckerSync,
  syncPriceCheckerNow,
  testPriceCheckerConnection
} from './services/priceCheckerSync'
import {
  factoryReset,
  resetAssistantChat,
  resetCategories,
  resetCustomers,
  resetExpenses,
  resetProducts,
  resetSales,
  resetVendors
} from './services/dataReset'
import { closeDay, getCurrentSessionSummary, getOpenSession, listCloseTreasuries, listShifts, openDay } from './services/cashSession'
import {
  getDashboardSummary,
  getExpiringProducts,
  getTopSellingProducts,
  getPaymentMethodsBreakdown,
  getSalesByCategory
} from './services/dashboard'
import { getNotifications } from './services/notifications'
import {
  createCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomerStatement,
  linkCustomerVendor,
  listCustomers,
  recordCustomerPayment,
  unlinkCustomerVendor,
  updateCustomerLoyaltyEnabled
} from './services/customers'
import {
  createVendor,
  getVendorStatement,
  listUnpaidPurchaseInvoices,
  listVendors,
  recordVendorPayment,
  updateVendor,
  addVendorManualEntry,
  deleteVendorAccountEntry,
  type VendorManualEntryInput
} from './services/vendors'
import {
  createExpense,
  createExpenseCategory,
  getExpensesByMethodSummary,
  listExpenseCategories,
  deleteExpense,
  listExpenses
} from './services/expenses'
import {
  createEmployee,
  updateEmployee,
  deleteEmployee,
  deleteEmployeeTransaction,
  getEmployeeLedger,
  getEmployeesSummary,
  listEmployees,
  recordEmployeeTransaction,
  startNewPeriod,
  updateEmployeeTransaction
} from './services/employees'
import { createSalesRep, listSalesReps, setSalesRepActive, updateSalesRep } from './services/salesReps'
// (ويب فقط — مضافة يدويًا، port-handlers.cjs هيمسحها) مرفقات + قائمة مطلوب شراؤه
import { readAttachment, uploadAttachment } from './services/attachments'
import {
  countPendingPurchaseRequests,
  listPurchaseRequests,
  setPurchaseRequestsStatus,
  updatePurchaseRequest
} from './services/purchaseRequests'
import {
  convertQuotationToInvoice,
  createQuotation,
  getQuotationView,
  listQuotations,
  updateQuotationStatus
} from './services/quotations'
import {
  addItemsToOrder,
  cancelOrder,
  closeOrder,
  deleteTable,
  deleteFloorLine,
  getFloor,
  getOrderView,
  saveFloorSettings,
  setTablePositions,
  upsertFloorLine,
  listOpenOrders,
  listTables,
  mergeTables,
  moveOrderItemToGroup,
  openOrder,
  removeOrderItem,
  sendToKitchen,
  printCheck,
  listKitchenNotifications,
  setKitchenStatus,
  transferTable,
  updateOrderItem,
  updateOrderMeta,
  upsertTable
} from './services/restaurant'
import { getRecipe, setRecipe } from './services/recipes'
import { printKitchenTicket, printHeldInvoice, printVoucher, printEventBooking, printDirectReturn, buildCustomerStatementHtml } from './services/print'
import { createDirectReturn } from './services/directReturns'
import { createDirectPurchaseReturn } from './services/directPurchaseReturns'
import { getCustomerLedger } from './services/customers'
import type { DirectPurchaseReturnInput, DirectReturnInput, StatementFilter } from '../shared/types'
import {
  addBookingPayment,
  deletePackage,
  getBooking,
  listBookings,
  listPackages,
  saveBooking,
  setBookingStatus,
  upsertPackage
} from './services/events'
import {
  createTransfer,
  createTreasury,
  createVoucher,
  deleteTransfer,
  deleteTreasury,
  deleteVoucher,
  getTreasuryStatement,
  listCashDifferences,
  listTransfers,
  listTreasuries,
  listVouchers,
  setDefaultTreasury,
  updateTreasury
} from './services/treasuries'
import type { TreasuryInput, TreasuryTransferInput, VoucherInput, EventPackageInput, EventBookingInput, EventBookingStatus } from '../shared/types'
import { createManualEntry, deleteManualEntry, listManualEntries, type ManualEntryInput } from './services/ledger'
import { createAccount, deleteAccount, listAccountRoles, listAccounts, setAccountActive, setAccountRoles, updateAccount, type AccountType } from './services/accountsChart'
import { ACCOUNTING_REPORTS, runAccountingReport, type AccountingReportFilter, type AccountingReportType } from './services/accountingReports'
import { deleteHeldInvoice, getHeldInvoice, holdInvoice, listHeldInvoices } from './services/heldInvoices'
import type { HeldInvoiceInput } from '../shared/types'
import type {
  AssistantSettings,
  BackupSettings,
  BarcodeLabelSettings,
  BarcodeLabelType,
  BulkPriceUpdateItem,
  CheckoutInput,
  CloseRestaurantOrderInput,
  CustomerInput,
  DeviceSettings,
  EmployeeInput,
  EmployeeTransactionInput,
  ExpenseInput,
  InvoiceListFilter,
  KeyboardShortcutInput,
  KeyboardShortcutPatch,
  KitchenTicketMeta,
  LoyaltySettings,
  OpenRestaurantOrderInput,
  PaymentMethod,
  PrintSettings,
  ProductInput,
  ProductUpdateInput,
  PurchaseInvoiceInput,
  RecipeItemInput,
  ReportFilter,
  PosUiSettings,
  PriceCheckerSyncSettings,
  ReportResult,
  ReportType,
  RestaurantOrderItemInput,
  RestaurantSettings,
  QuotationInput,
  DeliveryStatus,
  DeliveryZoneInput,
  ReservationStatus,
  TableReservationInput,
  ReturnLineInput,
  ReturnPurchaseLineInput,
  SalesRepInput,
  StockPermitInput,
  StockPermitType,
  StoreSettings,
  TaxSettings,
  TransferInput,
  UpdateInvoiceInput,
  UserInput,
  UserUpdateInput,
  VendorInput,
  WhatsAppSettings,
  RestaurantFloorLineInput,
  RestaurantFloorSettings,
  RestaurantTableInput
} from '../shared/types'

export type ChannelHandler = (...args: any[]) => Promise<any> | any

/**
 * جدول موحّد لكل عمليات البرنامج: channel -> دالة تنفيذ.
 * يُستخدم من طبقتين مختلفتين: ipcMain.handle على الجهاز نفسه، وخادم WebSocket
 * عند تلقّي طلب من جهاز فرعي — بدون ازدواج أي منطق.
 */
export function buildHandlerMap(): Record<string, ChannelHandler> {
  return {
    'auth:login': (username: string, password: string) => login(username, password),
    'auth:listLoginUsers': () => listLoginUsers(),
    'auth:approveWithSupervisorPassword': (password: string, detail: string, requestedBy: string | null) =>
      approveWithSupervisorPassword(password, detail, requestedBy),

    'catalog:listCategories': () => listCategories(),
    'catalog:createCategory': (name: string, parentId: number | null) => createCategory(name, parentId),
    'catalog:listUnits': () => listUnits(),
    'catalog:createUnit': (name: string, factor: number) => createUnit(name, factor),
    'catalog:listProducts': (search: string, warehouseId?: number) => listProducts(search, warehouseId),
    'catalog:createProduct': (input: ProductInput) => createProduct(input),
    'catalog:updateProduct': (id: number, input: ProductUpdateInput) => updateProduct(id, input),
    'catalog:deleteProduct': (id: number) => deleteProduct(id),
    'catalog:deleteProducts': (ids: number[]) => deleteProducts(ids),
    'catalog:deleteCategories': (ids: number[]) => deleteCategories(ids),
    'catalog:adjustStock': (productId: number, warehouseId: number, mode: 'add' | 'set', qty: number, userId: number) =>
      adjustProductStock(productId, warehouseId, mode, qty, userId),
    'catalog:listWarehouses': () => listWarehouses(),
    'catalog:listAllWarehouses': () => listAllWarehouses(),
    'catalog:stockByWarehouse': (productIds: number[]) => getStockByWarehouse(productIds),
    'catalog:createWarehouse': (name: string) => createWarehouse(name),
    'catalog:exportProducts': () => exportProductsToExcel(),
    'catalog:exportProductsTemplate': () => exportProductsTemplate(),
    'catalog:importProducts': (dataBase64: string) => importProductsFromExcel(dataBase64),
    'catalog:bulkUpdatePricesAndImages': (items: BulkPriceUpdateItem[]) => bulkUpdatePricesAndImages(items),
    'catalog:bulkCreateProducts': (inputs: ProductInput[]) => bulkCreateProducts(inputs),

    'users:list': () => listUsers(),
    'users:getPermissions': (id: number) => getUserPermissions(id),
    'users:create': (input: UserInput) => createUser(input),
    'users:update': (id: number, input: UserUpdateInput) => updateUser(id, input),
    'users:delete': (id: number, currentUserId: number) => deleteUser(id, currentUserId),
    'users:listActivity': (limit?: number) => listUserActivity(limit),

    'branches:list': () => listBranches(),
    'branches:create': (input: BranchInput) => createBranch(input),
    'branches:update': (id: number, input: BranchInput) => updateBranch(id, input),

    'shortcuts:list': () => listShortcuts(),
    'shortcuts:update': (id: number, patch: KeyboardShortcutPatch) => updateShortcut(id, patch),
    'shortcuts:create': (input: KeyboardShortcutInput) => createCustomShortcut(input),
    'shortcuts:delete': (id: number) => deleteShortcut(id),

    'pos:checkout': (input: CheckoutInput, cashierId: number) => checkout(input, cashierId),

    'invoices:getView': (invoiceId: number) => getInvoiceView(invoiceId),
    'invoices:list': (filter: InvoiceListFilter) => listInvoices(filter),
    'invoices:delete': (invoiceId: number, userId: number) => deleteInvoice(invoiceId, userId),
    'invoices:restore': (invoiceId: number, userId: number) => restoreInvoice(invoiceId, userId),
    'invoices:update': (invoiceId: number, input: UpdateInvoiceInput, userId: number) =>
      updateInvoice(invoiceId, input, userId),
    'invoices:returnLines': async (invoiceId: number, lines: ReturnLineInput[], userId: number) => {
      const result = await returnInvoiceLines(invoiceId, lines, userId)
      if (result.ok) notifySalesReturnByWhatsApp(invoiceId, lines, result.refundAmount ?? 0).catch(() => {})
      return result
    },
    'invoices:getReceiptQr': (invoiceId: number) => getReceiptQr(invoiceId),
    'invoices:listReturns': (filter?: { from?: string; to?: string }) => listSalesReturns(filter ?? {}),
    'returns:createDirect': async (input: DirectReturnInput, userId: number) => {
      const result = await createDirectReturn(input, userId)
      if (result.ok && result.returnId) notifyDirectReturnByWhatsApp(result.returnId).catch(() => {})
      return result
    },
    'returns:createDirectPurchase': (input: DirectPurchaseReturnInput, userId: number) => createDirectPurchaseReturn(input, userId),
    'print:directReturn': (id: number, preview?: boolean) => printDirectReturn(id, preview === true),

    'cash:getOpenSession': () => getOpenSession(),
    'cash:openDay': (userId: number, openingBalance: number) => openDay(userId, openingBalance),
    // treasuryId: الخزينة اللي الوردية بتتقفل عليها (null = الخزينة النقدية الافتراضية) — الواجهة بتبعتها دايمًا عشان الـactor بيتضاف في الآخر
    'cash:closeDay': (userId: number, actualCash: number, treasuryId?: unknown) =>
      closeDay(userId, actualCash, typeof treasuryId === 'number' ? treasuryId : null),
    'cash:getSummary': (treasuryId?: unknown) => getCurrentSessionSummary(typeof treasuryId === 'number' ? treasuryId : null),
    'cash:listCloseTreasuries': () => listCloseTreasuries(),
    'cash:listShifts': (filter?: { from?: string; to?: string }) => listShifts(filter ?? {}),

    'dashboard:getSummary': () => getDashboardSummary(),
    'dashboard:getExpiringSoon': (limit?: number) => getExpiringProducts(limit),
    'dashboard:getTopProducts': (limit?: number) => getTopSellingProducts(limit),
    'dashboard:getPaymentMethodsBreakdown': () => getPaymentMethodsBreakdown(),
    'dashboard:getSalesByCategory': () => getSalesByCategory(),

    'notifications:list': () => getNotifications(),

    'customers:list': (search: string) => listCustomers(search),
    'customers:create': (input: CustomerInput) => createCustomer(input),
    'customers:update': (customerId: number, input: { name: string; phone: string; address?: string; notes?: string; customerType?: string; creditLimit?: number }) =>
      updateCustomer(customerId, input),
    'customers:delete': (customerId: number, actor?: unknown) => deleteCustomer(customerId, actor),
    'customers:exportExcel': () => exportCustomersToExcel(),
    'customers:importExcel': (dataBase64: string) => importCustomersFromExcel(dataBase64),
    'customers:sendStatementWhatsApp': (customerId: number, filter?: StatementFilter) =>
      sendCustomerStatementByWhatsApp(customerId, filter ?? {}),
    // رابط كشف الحساب (ويب فقط): الواجهة بتبعت origin الموقع. مقصود إنها مش في MUTATING_CHANNELS — الـmutating بيبث «تم التغيير» فبتتعمل
    // remount لشاشة العملاء وتتقفل نافذة الرابط وهي مفتوحة (والرابط نفسه مش بيغيّر أي بيانات بتظهر في شاشات تانية).
    'customers:getStatementLink': (customerId: number, origin?: string) =>
      getStatementLinkInfo(customerId, typeof origin === 'string' ? origin : undefined),
    'customers:createStatementLink': (customerId: number, origin?: string, regenerate?: boolean) =>
      createStatementLink(customerId, typeof origin === 'string' ? origin : undefined, regenerate === true),
    'customers:revokeStatementLink': (customerId: number) => revokeStatementLink(customerId),
    'customers:sendStatementLinkWhatsApp': (customerId: number, origin?: string) =>
      sendCustomerStatementLinkByWhatsApp(customerId, typeof origin === 'string' ? origin : undefined),
    'customers:getStatement': (customerId: number) => getCustomerStatement(customerId),
    'customers:getLedger': (customerId: number, filter?: StatementFilter) => getCustomerLedger(customerId, filter ?? {}),
    'customers:statementHtml': (customerId: number, filter?: StatementFilter) => buildCustomerStatementHtml(customerId, filter ?? {}),
    // treasuryId لازم يتبعت دايمًا (null = بوسيلة الدفع): السيرفر بيضيف بيانات المنفّذ كآخر باراميتر
    'customers:recordPayment': async (customerId: number, amount: number, method: PaymentMethod, note: string, userId: number, treasuryId?: number | null) => {
      const tId = typeof treasuryId === 'number' ? treasuryId : null
      const result = await recordCustomerPayment(customerId, amount, method, note, userId, tId)
      notifyCustomerPaymentByWhatsApp(customerId, amount, tId ? null : method, note).catch(() => {})
      return result
    },
    'customers:updateLoyaltyEnabled': (customerId: number, enabled: boolean) =>
      updateCustomerLoyaltyEnabled(customerId, enabled),
    'customers:linkVendor': (customerId: number, vendorId: number) => linkCustomerVendor(customerId, vendorId),
    'customers:unlinkVendor': (customerId: number) => unlinkCustomerVendor(customerId),

    'vendors:list': (search: string) => listVendors(search),
    'vendors:create': (input: VendorInput) => createVendor(input),
    'vendors:update': (vendorId: number, input: { name: string; phone: string; address?: string; notes?: string; vendorType?: string; creditLimit?: number }) => updateVendor(vendorId, input),
    // رابط كشف حساب المورد (ويب فقط) — زي رابط العميل: مقصود إنها مش في MUTATING_CHANNELS (الـbroadcast بيعمل remount ويقفل النافذة)
    'vendors:getStatementLink': (vendorId: number, origin?: string) => getVendorStatementLinkInfo(vendorId, typeof origin === 'string' ? origin : undefined),
    'vendors:createStatementLink': (vendorId: number, origin?: string, regenerate?: boolean) =>
      createVendorStatementLink(vendorId, typeof origin === 'string' ? origin : undefined, regenerate === true),
    'vendors:revokeStatementLink': (vendorId: number) => revokeVendorStatementLink(vendorId),
    'vendors:sendStatementLinkWhatsApp': (vendorId: number, origin?: string) =>
      sendVendorStatementLinkByWhatsApp(vendorId, typeof origin === 'string' ? origin : undefined),
    // حركة يدوية على حساب المورد (مبلغ وتاريخ وبيان — من غير فاتورة/مخزون/خزنة) وحذفها (للأدمن بس، الـactor بيتضاف في آخر الـargs)
    'vendors:addAccountEntry': (vendorId: number, input: VendorManualEntryInput) => addVendorManualEntry(vendorId, input),
    'vendors:deleteAccountEntry': (entryId: number, actor?: unknown) => deleteVendorAccountEntry(entryId, actor),
    'vendors:getStatement': (vendorId: number) => getVendorStatement(vendorId),
    'vendors:recordPayment': (
      vendorId: number,
      amount: number,
      method: PaymentMethod,
      note: string,
      userId: number,
      invoiceId?: number | null,
      treasuryId?: number | null
    ) => recordVendorPayment(vendorId, amount, method, note, userId, invoiceId, typeof treasuryId === 'number' ? treasuryId : null),
    'vendors:listUnpaidInvoices': (vendorId: number) => listUnpaidPurchaseInvoices(vendorId),

    'stock:transfer': (input: TransferInput, userId: number) => transferStock(input, userId),

    'purchases:create': (input: PurchaseInvoiceInput, userId: number) => createPurchaseInvoice(input, userId),
    'purchases:list': () => listPurchaseInvoices(),
    'purchases:getView': (purchaseId: number) => getPurchaseInvoiceView(purchaseId),
    'purchases:returnLines': (purchaseId: number, lines: ReturnPurchaseLineInput[], userId: number) =>
      returnPurchaseLines(purchaseId, lines, userId),
    'purchases:listReturns': (filter?: { from?: string; to?: string }) => listPurchaseReturns(filter ?? {}),

    'stockPermits:create': (input: StockPermitInput, userId: number) => createStockPermit(input, userId),
    'stockPermits:list': (type?: StockPermitType) => listStockPermits(type),
    'stockPermits:getView': (permitId: number) => getStockPermitView(permitId),
    'stockPermits:delete': (permitId: number, userId: number) => deleteStockPermit(permitId, userId),

    'expenses:listCategories': () => listExpenseCategories(),
    // القنوات المعدِّلة بتاخد actor كآخر argument تلقائي (server.ts) — فالعلامة لازم تتقارن بـ true بالظبط
    'expenses:createCategory': (name: string, isFixedAsset?: unknown) => createExpenseCategory(name, isFixedAsset === true),
    'expenses:list': (limit?: number) => listExpenses(limit),
    'expenses:create': (input: ExpenseInput, userId: number) => createExpense(input, userId),
    'expenses:delete': (expenseId: number) => deleteExpense(expenseId),
    'expenses:byMethodSummary': () => getExpensesByMethodSummary(),

    'employees:list': () => listEmployees(),
    'employees:create': (input: EmployeeInput) => createEmployee(input),
    'employees:update': (employeeId: number, input: EmployeeInput) => updateEmployee(employeeId, input),
    'employees:delete': (employeeId: number) => deleteEmployee(employeeId),
    'employees:recordTransaction': (input: EmployeeTransactionInput, userId: number) =>
      recordEmployeeTransaction(input, userId),
    'employees:updateTransaction': (transactionId: number, input: { amount: number; note: string }) =>
      updateEmployeeTransaction(transactionId, input),
    'employees:deleteTransaction': (transactionId: number) => deleteEmployeeTransaction(transactionId),
    'employees:startNewPeriod': (employeeId: number, note?: string) => startNewPeriod(employeeId, note),
    'employees:getLedger': (employeeId: number) => getEmployeeLedger(employeeId),
    'employees:getSummary': () => getEmployeesSummary(),


    'salesReps:list': (includeInactive: boolean) => listSalesReps(includeInactive),
    'salesReps:create': (input: SalesRepInput) => createSalesRep(input),
    'salesReps:update': (id: number, input: SalesRepInput) => updateSalesRep(id, input),
    'salesReps:setActive': (id: number, active: boolean) => setSalesRepActive(id, active),

    // ويب فقط: مرفقات المصروفات/الموظفين (رفع base64 وقراءة) وقائمة مطلوب شراؤه
    'attachments:upload': (file: import('../shared/types').AttachmentFile) => uploadAttachment(file),
    'attachments:read': (path: string) => readAttachment(path),
    'purchaseRequests:list': (filter: import('../shared/types').PurchaseRequestFilter) => listPurchaseRequests(filter),
    'purchaseRequests:pendingCount': () => countPendingPurchaseRequests(),
    'purchaseRequests:update': (id: number, patch: { qty?: number; unitCost?: number; vendorId?: number | null; note?: string | null }) =>
      updatePurchaseRequest(id, patch),
    'purchaseRequests:setStatus': (ids: number[], status: 'pending' | 'cancelled') => setPurchaseRequestsStatus(ids, status),

    'quotations:create': (input: QuotationInput, userId: number) => createQuotation(input, userId),
    'quotations:list': () => listQuotations(),
    'quotations:getView': (quotationId: number) => getQuotationView(quotationId),
    'quotations:updateStatus': (quotationId: number, status: 'draft' | 'sent' | 'expired') =>
      updateQuotationStatus(quotationId, status),
    'quotations:convertToInvoice': (
      quotationId: number,
      options: { warehouseId: number; paymentMethod: PaymentMethod; paid: number },
      userId: number
    ) => convertQuotationToInvoice(quotationId, options, userId),

    'restaurant:listTables': () => listTables(),
    'restaurant:upsertTable': (input: RestaurantTableInput) => upsertTable(input),
    'restaurant:deleteTable': (id: number) => deleteTable(id),
    'restaurant:getFloor': () => getFloor(),
    'restaurant:saveFloorSettings': (input: RestaurantFloorSettings) => saveFloorSettings(input),
    'restaurant:upsertFloorLine': (input: RestaurantFloorLineInput) => upsertFloorLine(input),
    'restaurant:deleteFloorLine': (id: number) => deleteFloorLine(id),
    'restaurant:setTablePositions': (positions: { id: number; posX: number; posY: number }[]) => setTablePositions(positions),
    'restaurant:mergeTables': (orderId: number, tableIds: number[]) => mergeTables(orderId, tableIds),
    'restaurant:transferTable': (orderId: number, newTableId: number) => transferTable(orderId, newTableId),
    'restaurant:openOrder': (input: OpenRestaurantOrderInput, userId: number) => openOrder(input, userId),
    'restaurant:addItems': (orderId: number, items: RestaurantOrderItemInput[]) => addItemsToOrder(orderId, items),
    'restaurant:updateItem': (itemId: number, patch: { qty?: number; note?: string; splitGroup?: number; discountType?: 'percent' | 'value'; discountValue?: number }) =>
      updateOrderItem(itemId, patch),
    'restaurant:moveItem': (itemId: number, group: number, qty?: number) => moveOrderItemToGroup(itemId, group, qty),
    'restaurant:updateOrderMeta': (
      orderId: number,
      patch: {
        customerId?: number | null
        deliveryDriverId?: number | null
        deliveryAddress?: string
        deliveryFee?: number
        specialMark?: string
        guestCount?: number | null
        orderNote?: string
        captainId?: number | null
        discountType?: 'percent' | 'value'
        discountValue?: number
        customerLabel?: string
      }
    ) => updateOrderMeta(orderId, patch),
    'restaurant:removeItem': (itemId: number) => removeOrderItem(itemId),
    'restaurant:sendToKitchen': (orderId: number, actor?: unknown) => sendToKitchen(orderId, actor),
    'restaurant:reprintKitchen': (orderId: number) => sendToKitchen(orderId, undefined, true),
    'restaurant:printCheck': (orderId: number, preview?: boolean, splitGroup?: number) =>
      printCheck(orderId, preview === true, splitGroup),
    'restaurant:listKitchenNotifications': (limit?: number) => listKitchenNotifications(typeof limit === 'number' ? limit : 30),
    'restaurant:setKitchenStatus': (orderId: number, status: string) => setKitchenStatus(orderId, status),
    'restaurant:listOpenOrders': () => listOpenOrders(),
    'restaurant:getOrderView': (orderId: number) => getOrderView(orderId),
    'restaurant:closeOrder': (input: CloseRestaurantOrderInput, userId: number) => closeOrder(input, userId),
    'restaurant:cancelOrder': (orderId: number) => cancelOrder(orderId),

    'recipes:get': (productId: number) => getRecipe(productId),
    'recipes:set': (productId: number, items: RecipeItemInput[]) => setRecipe(productId, items),

    'reports:run': (type: ReportType, filter: ReportFilter) => runReport(type, filter),
    'reports:overview': (filter: ReportFilter) => getOverviewSummary(filter),
    'reports:exportExcel': (report: ReportResult) => exportReportToExcel(report),
    'reports:exportPdf': (report: ReportResult) => exportReportToPdf(report),

    'settings:getTax': () => getTaxSettings(),
    'settings:updateTax': (input: TaxSettings) => updateTaxSettings(input),
    'settings:getPrint': () => getPrintSettings(),
    'settings:updatePrint': (input: PrintSettings) => updatePrintSettings(input),
    'settings:getBarcodeLabel': () => getBarcodeLabelSettings(),
    'settings:updateBarcodeLabel': (input: BarcodeLabelSettings) => updateBarcodeLabelSettings(input),
    'settings:getDevice': () => getDeviceSettings(),
    'settings:updateDevice': (input: DeviceSettings) => updateDeviceSettings(input),
    'settings:getPrinters': () => getSystemPrinters(),
    // الجهاز الفرعي بيسجّل طابعاته عند الرئيسي ويجيب منه قائمة الطابعات البعيدة
    'settings:getStore': () => getStoreSettings(),
    'settings:updateStore': (input: StoreSettings) => updateStoreSettings(input),
    'settings:getLoyalty': () => getLoyaltySettings(),
    'settings:updateLoyalty': (input: LoyaltySettings) => updateLoyaltySettings(input),
    'settings:getAssistant': () => getAssistantSettings(),
    'settings:updateAssistant': (input: AssistantSettings) => updateAssistantSettings(input),
    'settings:getPosUi': () => getPosUiSettings(),
    'settings:updatePosUi': (input: PosUiSettings, actor?: unknown) => updatePosUiSettings(input, actor),
    'settings:getRestaurant': () => getRestaurantSettings(),
    'settings:updateRestaurant': (input: RestaurantSettings) => updateRestaurantSettings(input),
    'settings:getCategoryPrinters': () => getCategoryPrinters(),
    'settings:setCategoryPrinter': (categoryId: number, printerName: string | null) => setCategoryPrinter(categoryId, printerName),
    'settings:listDeliveryDrivers': (includeInactive?: boolean) => listDeliveryDrivers(includeInactive),
    'settings:upsertDeliveryDriver': (input: { id?: number; name: string; phone: string; active: boolean }) =>
      upsertDeliveryDriver(input),
    'settings:deleteDeliveryDriver': (id: number) => deleteDeliveryDriver(id),
    'settings:listCaptains': (includeInactive?: boolean) => listCaptains(includeInactive),
    'settings:upsertCaptain': (input: { id?: number; name: string; phone: string; active: boolean }) => upsertCaptain(input),
    'settings:deleteCaptain': (id: number) => deleteCaptain(id),

    'delivery:listZones': (includeInactive?: boolean) => listDeliveryZones(includeInactive),
    'delivery:upsertZone': (input: DeliveryZoneInput) => upsertDeliveryZone(input),
    'delivery:deleteZone': (id: number) => deleteDeliveryZone(id),
    'delivery:listOrders': (filter?: { from?: string; to?: string }) => listDeliveryOrders(filter ?? {}),
    'delivery:updateStatus': (invoiceId: number, status: DeliveryStatus) => updateDeliveryStatus(invoiceId, status),
    'delivery:reassignDriver': (invoiceId: number, driverId: number | null) => reassignDeliveryDriver(invoiceId, driverId),

    'reservations:list': (filter?: { from?: string; to?: string }) => listReservations(filter ?? {}),
    'reservations:create': (input: TableReservationInput) => createReservation(input),
    'reservations:updateStatus': (id: number, status: ReservationStatus) => updateReservationStatus(id, status),
    'reservations:delete': (id: number) => deleteReservation(id),

    'assistant:testConnection': () => testAssistantConnection(),
    'assistant:sendMessage': (userId: number, message: string) => sendAssistantMessage(userId, message),
    'assistant:getHistory': (userId: number) => getChatHistory(userId),
    'assistant:logNote': (userId: number, text: string) => logAssistantNote(userId, text),
    'assistant:clearHistory': (userId: number) => clearChatHistory(userId),

    'settings:getWhatsApp': () => getWhatsAppSettings(),
    'settings:updateWhatsApp': (input: WhatsAppSettings) => updateWhatsAppSettings(input),
    'whatsapp:getStatus': () => getWhatsAppStatus(),
    'whatsapp:startPairing': () => startWhatsAppPairing(),
    'whatsapp:logout': () => logoutWhatsApp(),
    'whatsapp:sendTest': (phone: string, message: string) => sendWhatsAppMessage(phone, message),

    'barcode:generate': (value: string, type?: BarcodeLabelType) => generateBarcodeDataUrl(value, type),
    'barcode:decodeWeight': async (barcode: string) => decodeWeightBarcode(barcode, await getDeviceSettings()),

    'ledger:listAccounts': () => listAccounts(),
    'ledger:createAccount': (input: { code: string; name: string; type: AccountType }) => createAccount(input),
    'ledger:setAccountActive': (code: string, active: boolean) => setAccountActive(code, active),
    'ledger:updateAccount': (code: string, input: { code?: string; name: string; type: AccountType }) => updateAccount(code, input),
    'ledger:deleteAccount': (code: string) => deleteAccount(code),
    'ledger:listAccountRoles': () => listAccountRoles(),
    'ledger:setAccountRoles': (input: Record<string, string>) => setAccountRoles(input),
    'ledger:listEntries': () => listManualEntries(),
    'ledger:createEntry': (input: ManualEntryInput, userId: number) => createManualEntry(input, userId),
    'ledger:deleteEntry': (id: number) => deleteManualEntry(id),
    'accounting:listReports': () => ACCOUNTING_REPORTS,
    'accounting:run': (type: AccountingReportType, filter: AccountingReportFilter) => runAccountingReport(type, filter ?? {}),
    'treasury:list': () => listTreasuries(),
    'treasury:create': (input: TreasuryInput) => createTreasury(input),
    'treasury:update': (id: number, input: TreasuryInput) => updateTreasury(id, input),
    'treasury:setDefault': (id: number) => setDefaultTreasury(id),
    'treasury:delete': (id: number) => deleteTreasury(id),
    'treasury:listVouchers': (filter?: { type?: 'receipt' | 'payment'; from?: string; to?: string }) => listVouchers(filter ?? {}),
    'treasury:createVoucher': async (input: VoucherInput, userId: number) => {
      const result = await createVoucher(input, userId)
      // سند قبض من عميل = سداد → نفس رسالة السداد
      if (input.type === 'receipt' && input.partyType === 'customer' && input.partyId) {
        notifyCustomerPaymentByWhatsApp(Number(input.partyId), Number(input.amount), null, input.note).catch(() => {})
      }
      return result
    },
    'treasury:deleteVoucher': (id: number) => deleteVoucher(id),
    'treasury:listTransfers': () => listTransfers(),
    'treasury:createTransfer': (input: TreasuryTransferInput, userId: number) => createTransfer(input, userId),
    'treasury:deleteTransfer': (id: number) => deleteTransfer(id),
    'treasury:listDifferences': (filter?: { from?: string; to?: string }) => listCashDifferences(filter ?? {}),
    'treasury:statement': (treasuryId: number | null, from?: string, to?: string) => getTreasuryStatement(treasuryId, from, to),
    'attendance:getSettings': () => getAttendanceSettings(),
    'attendance:saveSettings': (input: AttendanceSettingsInput) => saveAttendanceSettings(input),
    'attendance:test': () => testAttendanceDevice(),
    'attendance:deviceUsers': () => listDeviceUsers(),
    'attendance:sync': () => syncAttendance(),
    'attendance:employees': () => listEmployeeLinks(),
    'attendance:linkEmployee': (employeeId: number, deviceUserId: string | null) => linkEmployee(employeeId, deviceUserId),
    'attendance:report': (from: string, to: string) => attendanceReport(from, to),
    'attendance:getPayrollRules': () => getPayrollRules(),
    'attendance:savePayrollRules': (input: AttendancePayrollRules) => savePayrollRules(input),
    'attendance:saveEmployeeShift': (employeeId: number, shiftStart: string | null, shiftEnd: string | null, weeklyOff: string) =>
      saveEmployeeShift(employeeId, shiftStart, shiftEnd, weeklyOff),
    'attendance:calculatePayroll': (from: string, to: string) => calculateAttendancePayroll(from, to),
    'attendance:approvePayroll': (from: string, to: string, items: AttendancePayrollApproval[], userId: number) =>
      approveAttendancePayroll(from, to, items, userId),
    'events:listPackages': (includeInactive?: boolean) => listPackages(includeInactive !== false),
    'events:upsertPackage': (input: EventPackageInput) => upsertPackage(input),
    'events:deletePackage': (id: number) => deletePackage(id),
    'events:listBookings': (filter?: { status?: EventBookingStatus; from?: string; to?: string }) => listBookings(filter ?? {}),
    'events:getBooking': (id: number) => getBooking(id),
    'events:saveBooking': (input: EventBookingInput, userId: number) => saveBooking(input, userId),
    'events:addPayment': (bookingId: number, amount: number, method: PaymentMethod, note: string | null, userId: number) =>
      addBookingPayment(bookingId, amount, method, note, userId),
    'events:setStatus': (bookingId: number, status: EventBookingStatus) => setBookingStatus(bookingId, status),
    'print:eventBooking': (id: number, preview?: boolean) => printEventBooking(id, preview === true),
    'held:hold': (input: HeldInvoiceInput, userId: number | null) => holdInvoice(input, userId),
    'held:list': () => listHeldInvoices(),
    'held:get': (id: number) => getHeldInvoice(id),
    'held:delete': (id: number) => deleteHeldInvoice(id),
    'held:sendWhatsApp': (id: number) => sendHeldInvoiceByWhatsApp(id),
    'print:voucher': (id: number, preview?: boolean) => printVoucher(id, preview === true),
    'print:heldInvoice': (id: number, preview?: boolean, copies?: number) => printHeldInvoice(id, preview === true, copies ?? 1),
    'print:receipt': (invoiceId: number) => printReceipt(invoiceId),
    'print:previewReceipt': (invoiceId: number) => previewReceipt(invoiceId),
    'print:labels': (items: { barcode: string; name: string; price: number }[]) => printBarcodeLabels(items),
    'print:quotation': (quotationId: number) => printQuotation(quotationId),
    'print:previewQuotation': (quotationId: number) => previewQuotation(quotationId),
    'print:shiftSummary': (sessionId: number, detailed?: boolean) => printShiftSummary(sessionId, detailed === true),
    'print:previewShiftSummary': (sessionId: number, detailed?: boolean) => previewShiftSummary(sessionId, detailed === true),
    'print:stockPermit': (permitId: number) => printStockPermit(permitId),
    'print:previewStockPermit': (permitId: number) => previewStockPermit(permitId),
    'print:openDrawer': () => openCashDrawer(),
    'print:kitchenTicket': (
      meta: KitchenTicketMeta,
      printerName: string | null,
      items: { name: string; qty: number; note: string | null }[]
    ) => printKitchenTicket(meta, printerName, items),

    'license:getStatus': () => getWebLicenseStatus(),
    'license:activate': async () => ({ ok: false, error: 'التفعيل بيتم من مزوّد الخدمة — تواصل معاه للتجديد' }),

    'backup:getSettings': () => getBackupSettings(),
    'backup:updateSettings': async (
      input: Pick<BackupSettings, 'autoBackupEnabled' | 'backupFolder' | 'frequencyHours' | 'keepCount'>
    ) => {
      const result = await updateBackupSettings(input)
      scheduleAutoBackup()
      return result
    },
    'backup:runNow': () => runLocalBackup(),
    'backup:list': () => listBackups(),
    'backup:restore': (filePath: string) => restoreBackup(filePath),

    'priceCheckerSync:get': () => getPriceCheckerSyncSettings(),
    'priceCheckerSync:update': (
      input: Pick<PriceCheckerSyncSettings, 'enabled' | 'server' | 'port' | 'databaseName' | 'username' | 'password'>
    ) => saveAndReschedulePriceCheckerSync(input),
    'priceCheckerSync:test': (
      input: Pick<PriceCheckerSyncSettings, 'server' | 'port' | 'databaseName' | 'username' | 'password'>
    ) => testPriceCheckerConnection(input),
    'priceCheckerSync:syncNow': () => syncPriceCheckerNow(),

    'dataReset:customers': (userId: number) => resetCustomers(userId),
    'dataReset:products': (userId: number) => resetProducts(userId),
    'dataReset:sales': (userId: number) => resetSales(userId),
    'dataReset:vendors': (userId: number) => resetVendors(userId),
    'dataReset:categories': (userId: number) => resetCategories(userId),
    'dataReset:expenses': (userId: number) => resetExpenses(userId),
    'dataReset:assistantChat': (userId: number) => resetAssistantChat(userId),
    'dataReset:factoryReset': (userId: number) => factoryReset(userId),

  }
}

/** القنوات اللي بتغيّر بيانات فعليًا — منقولة لملف مشترك عشان preload يقدر يستخدمها كمان (بدون استيراد كود main). */
export { MUTATING_CHANNELS } from '../shared/mutatingChannels'
