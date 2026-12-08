import React, { useState, useMemo, useEffect } from 'react';
import { useApp } from '../../context/AppContext';
import { DebtService } from '../../services/debtService';
import {
  DebtRecord,
  DebtType,
  BEEM_SENDERS,
  BeemSender,
  DebtReminderLog,
  DebtAutoNotifyFrequency,
  DebtAutoNotifySettings,
} from '../../types';
import { formatCurrency, formatDate, formatDateTime, toEATYMD } from '../../utils/formatters';
import { formatPriceInput, parsePriceInput } from '../../utils/priceInput';
import {
  DollarSign,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Calendar,
  Phone,
  Edit2,
  Trash2,
  Filter,
  FileText,
  ArrowUpRight,
  ArrowDownLeft,
  X,
  Info,
  History,
  Check,
  ChevronDown,
  Loader2,
  Archive,
  CircleDot,
  FileDown,
  Send,
  MessageSquare,
  BellRing,
  BellOff,
  Snowflake,
  RotateCcw,
  ArrowLeft,
  MessageSquareOff,
} from 'lucide-react';
import { downloadDebtsPdf } from '../../services/pdfService';
import { sendDebtReminder, normalizePhone } from '../../services/beemService';
import { useSmsQuota } from '../../services/smsQuotaService';
import { SmsQuotaPanel } from '../common/SmsQuotaPanel';
import {
  AUTO_NOTIFY_OPTIONS,
  evaluateDebtSendWindow,
  getDebtTodaySendInfo,
  getDueOrOverdueNonFrozenDebts,
  getEffectiveAutoNotifyFrequency,
  getEligibleAutoNotifyDebts,
  loadAutoNotifySettings,
  saveAutoNotifySettings,
  runAutoNotifyCheck,
} from '../../services/debtAutoNotify';

const PAGE_SIZE = 10;

export const DebtManagement: React.FC = () => {
  const { currentUser, dbState, addToast } = useApp();
  const settings = dbState.settings;
  const isAdmin = currentUser?.role === 'ADMIN';

  // Existing filters
  const [activeTypeTab, setActiveTypeTab] = useState<'ALL' | DebtType>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // Pagination
  const [activeVisible, setActiveVisible] = useState(PAGE_SIZE);
  const [completedVisible, setCompletedVisible] = useState(PAGE_SIZE);
  const [loadingActive, setLoadingActive] = useState(false);
  const [loadingCompleted, setLoadingCompleted] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  // Modals
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingDebt, setEditingDebt] = useState<DebtRecord | null>(null);
  const [payingDebt, setPayingDebt] = useState<DebtRecord | null>(null);
  const [viewingHistoryDebt, setViewingHistoryDebt] = useState<DebtRecord | null>(null);
  const [deletingDebt, setDeletingDebt] = useState<DebtRecord | null>(null);

  // Sending state per debt id
  const [sendingDebtId, setSendingDebtId] = useState<string | null>(null);

  // Frozen Users view & Auto-Notify state
  const [showFrozenPage, setShowFrozenPage] = useState(false);
  const [frozenSearch, setFrozenSearch] = useState('');
  const [isAutoNotifyModalOpen, setIsAutoNotifyModalOpen] = useState(false);
  const [customerAutoNotifyDebtId, setCustomerAutoNotifyDebtId] = useState<string | null>(null);
  const [autoNotifySettings, setAutoNotifySettings] = useState<DebtAutoNotifySettings>(() =>
    loadAutoNotifySettings()
  );
  const [isRunningAutoNotify, setIsRunningAutoNotify] = useState(false);
  const [freezeRefreshTick, setFreezeRefreshTick] = useState(0);
  const smsQuota = useSmsQuota();
  const [openAddSmsTrigger, setOpenAddSmsTrigger] = useState(0);

  // Sync UI state when cloud-pulled settings arrive after refresh
  useEffect(() => {
    const cloudFreq = settings?.debtAutoNotifyFrequency;
    const cloudSender = settings?.debtAutoNotifySender;
    if (!cloudFreq && !cloudSender) return;
    setAutoNotifySettings(prev => {
      const nextFreq = cloudFreq || prev.frequency;
      const nextSender = cloudSender || prev.defaultSender;
      const nextLastRun = settings?.debtAutoNotifyLastRunAt || prev.lastRunAt;
      if (
        prev.frequency === nextFreq &&
        prev.defaultSender === nextSender &&
        prev.lastRunAt === nextLastRun
      ) {
        return prev;
      }
      return {
        ...prev,
        frequency: nextFreq,
        defaultSender: nextSender,
        lastRunAt: nextLastRun,
      };
    });
  }, [
    settings?.debtAutoNotifyFrequency,
    settings?.debtAutoNotifySender,
    settings?.debtAutoNotifyLastRunAt,
  ]);

  // Form state
  const [formType, setFormType] = useState<DebtType>('WE_DEMAND');
  const [formName, setFormName] = useState('');
  const [formProduct, setFormProduct] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formDueDate, setFormDueDate] = useState('');
  const [formContact, setFormContact] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formSender, setFormSender] = useState<string>('');

  // Payment form
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('CASH');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => toEATYMD());

  // Compute live debts (split Demanded vs Frozen)
  const allDebts = useMemo(
    () => DebtService.getAllDebts(currentUser),
    [dbState.debts, currentUser, freezeRefreshTick]
  );
  const debts = useMemo(() => allDebts.filter(d => !d.isFrozen), [allDebts]);
  const frozenDebts = useMemo(
    () =>
      allDebts
        .filter(d => d.isFrozen)
        .sort(
          (a, b) =>
            new Date(b.frozenAt || b.updatedAt || b.createdAt).getTime() -
            new Date(a.frozenAt || a.updatedAt || a.createdAt).getTime()
        ),
    [allDebts]
  );

  const filteredFrozenDebts = useMemo(() => {
    const q = frozenSearch.trim().toLowerCase();
    if (!q) return frozenDebts;
    return frozenDebts.filter(
      d =>
        d.debtorName.toLowerCase().includes(q) ||
        (d.productDescription || '').toLowerCase().includes(q) ||
        (d.contact || '').toLowerCase().includes(q) ||
        (d.notes || '').toLowerCase().includes(q)
    );
  }, [frozenDebts, frozenSearch]);

  const frozenTotalRemaining = useMemo(
    () =>
      frozenDebts.reduce((sum, d) => {
        const rem =
          d.remainingAmount !== undefined
            ? d.remainingAmount
            : d.status === 'PAID'
            ? 0
            : Math.max(0, d.amount - (d.paidAmount || 0));
        return sum + rem;
      }, 0),
    [frozenDebts]
  );

  const eligibleAutoNotifyDebts = useMemo(
    () => getEligibleAutoNotifyDebts(allDebts, autoNotifySettings),
    [allDebts, autoNotifySettings]
  );

  const dueOrOverdueNonFrozenCount = useMemo(
    () => getDueOrOverdueNonFrozenDebts(allDebts).length,
    [allDebts]
  );

  const customAutoNotifyCount = useMemo(
    () =>
      debts.filter(
        d =>
          d.type === 'WE_DEMAND' &&
          d.status !== 'PAID' &&
          d.autoNotifyFrequency !== undefined &&
          d.autoNotifyFrequency !== 'OFF'
      ).length,
    [debts]
  );

  const customerAutoNotifyDebt = useMemo(
    () =>
      customerAutoNotifyDebtId
        ? allDebts.find(d => d.id === customerAutoNotifyDebtId) || null
        : null,
    [allDebts, customerAutoNotifyDebtId]
  );

  const summary = useMemo(
    () => DebtService.getSummary(currentUser),
    [dbState.debts, currentUser, freezeRefreshTick]
  );

  const filteredDebts = useMemo(() => {
    return debts.filter(d => {
      if (activeTypeTab !== 'ALL' && d.type !== activeTypeTab) return false;
      if (statusFilter !== 'ALL' && d.status !== statusFilter) return false;
      if (startDate) {
        const compareDate = (d.dueDate || d.createdAt).slice(0, 10);
        if (compareDate < startDate) return false;
      }
      if (endDate) {
        const compareDate = (d.dueDate || d.createdAt).slice(0, 10);
        if (compareDate > endDate) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return (
          d.debtorName.toLowerCase().includes(q) ||
          (d.productDescription || '').toLowerCase().includes(q) ||
          (d.contact || '').toLowerCase().includes(q) ||
          (d.notes || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [debts, activeTypeTab, statusFilter, startDate, endDate, searchQuery]);

  const activeDebts = useMemo(
    () =>
      filteredDebts
        .filter(d => d.status !== 'PAID' && d.status !== 'CANCELLED' && d.status !== 'ARCHIVED')
        .sort((a, b) => {
          const order: Record<string, number> = {
            OVERDUE: 0,
            DUE_TODAY: 1,
            PARTIALLY_PAID: 2,
            PENDING: 3,
          };
          const oa = order[a.status] ?? 99;
          const ob = order[b.status] ?? 99;
          if (oa !== ob) return oa - ob;
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        }),
    [filteredDebts]
  );

  const completedDebts = useMemo(
    () =>
      filteredDebts
        .filter(d => d.status === 'PAID' || d.status === 'CANCELLED' || d.status === 'ARCHIVED')
        .sort(
          (a, b) =>
            new Date(b.updatedAt || b.createdAt).getTime() -
            new Date(a.updatedAt || a.createdAt).getTime()
        ),
    [filteredDebts]
  );

  useEffect(() => {
    setActiveVisible(PAGE_SIZE);
    setCompletedVisible(PAGE_SIZE);
  }, [activeTypeTab, statusFilter, searchQuery, startDate, endDate]);

  const visibleActive = activeDebts.slice(0, activeVisible);
  const visibleCompleted = completedDebts.slice(0, completedVisible);
  const hasMoreActive = activeDebts.length > activeVisible;
  const hasMoreCompleted = completedDebts.length > completedVisible;
  const remainingActive = activeDebts.length - activeVisible;
  const remainingCompleted = completedDebts.length - completedVisible;

  const handleSeeMoreActive = () => {
    setLoadingActive(true);
    setTimeout(() => {
      setActiveVisible(p => p + PAGE_SIZE);
      setLoadingActive(false);
    }, 300);
  };
  const handleSeeMoreCompleted = () => {
    setLoadingCompleted(true);
    setTimeout(() => {
      setCompletedVisible(p => p + PAGE_SIZE);
      setLoadingCompleted(false);
    }, 300);
  };
  const handleSeeLessActive = () => setActiveVisible(PAGE_SIZE);
  const handleSeeLessCompleted = () => setCompletedVisible(PAGE_SIZE);

  // ─── PDF (saves to Diocres Media and opens directly) ──────
  const handleDownloadPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      const orderedDebts = [...activeDebts, ...completedDebts];
      const result = await downloadDebtsPdf({
        debts: orderedDebts,
        activeTypeTab,
        statusFilter,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        settings,
      });
      const scopeLabel =
        activeTypeTab === 'WE_DEMAND'
          ? 'Tunadai'
          : activeTypeTab === 'THEY_DEMAND'
          ? 'Wanatudai'
          : 'Zote';
      addToast({
        type: result.success ? 'success' : 'error',
        title: result.success
          ? `PDF ya Madeni (${scopeLabel}) Imepakuliwa`
          : 'Imeshindikana Kupakua PDF',
        description: result.success
          ? result.openError
            ? `Imehifadhiwa: ${result.path}. (${result.openError})`
            : `Imehifadhiwa: ${result.path} na imefunguliwa.`
          : result.error || 'Imeshindikana kutengeneza PDF ya madeni.',
      });
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  // ─── Create / Edit ────────────────────────────────────────
  const openCreateModal = (type: DebtType = 'WE_DEMAND') => {
    setEditingDebt(null);
    setFormType(type);
    setFormName('');
    setFormProduct('');
    setFormAmount('');
    setFormDueDate('');
    setFormContact('');
    setFormNotes('');
    setFormSender(type === 'WE_DEMAND' ? BEEM_SENDERS[0] : '');
    setIsCreateModalOpen(true);
  };

  const openEditModal = (debt: DebtRecord) => {
    setEditingDebt(debt);
    setFormType(debt.type);
    setFormName(debt.debtorName);
    setFormProduct(debt.productDescription || '');
    setFormAmount(formatPriceInput(debt.amount.toString()));
    setFormDueDate(debt.dueDate ? debt.dueDate.slice(0, 10) : '');
    setFormContact(debt.contact || '');
    setFormNotes(debt.notes || '');
    setFormSender(debt.preferredSender || (debt.type === 'WE_DEMAND' ? BEEM_SENDERS[0] : ''));
    setIsCreateModalOpen(true);
  };

  // ─── Save ────────────────────────────────────────────────
  const handleSaveDebt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;

    if (!formName.trim()) {
      addToast({ type: 'error', title: 'Tafadhali weka jina / Name is required' });
      return;
    }
    const amt = parsePriceInput(formAmount);
    if (isNaN(amt) || amt <= 0) {
      addToast({ type: 'error', title: 'Weka kiasi sahihi / Enter a valid amount' });
      return;
    }
    if (formType === 'WE_DEMAND' && !formSender) {
      addToast({ type: 'error', title: 'Chagua Sender wa Beem kwa deni la Tunadai' });
      return;
    }

    if (editingDebt) {
      const currentPaid = editingDebt.paidAmount || 0;
      const newRemaining = Math.max(0, amt - currentPaid);
      DebtService.updateDebt(
        editingDebt.id,
        {
          type: formType,
          debtorName: formName.trim(),
          productDescription: formProduct.trim() || undefined,
          amount: amt,
          paidAmount: currentPaid,
          remainingAmount: newRemaining,
          dueDate: formDueDate || undefined,
          contact: formContact.trim() || undefined,
          notes: formNotes.trim() || undefined,
          preferredSender: formType === 'WE_DEMAND' ? formSender : undefined,
          status:
            newRemaining <= 0
              ? 'PAID'
              : currentPaid > 0
              ? 'PARTIALLY_PAID'
              : DebtService.calculateStatus({
                  ...editingDebt,
                  amount: amt,
                  paidAmount: currentPaid,
                  remainingAmount: newRemaining,
                  dueDate: formDueDate,
                }),
        },
        currentUser
      );
      addToast({
        type: 'success',
        title: 'Deni Limesasishwa / Debt Updated',
        description: `Rekodi ya ${formName} imesasishwa kwa mafanikio.`,
      });
    } else {
      DebtService.createDebt(
        {
          type: formType,
          debtorName: formName.trim(),
          productDescription: formProduct.trim() || undefined,
          amount: amt,
          dueDate: formDueDate || undefined,
          contact: formContact.trim() || undefined,
          notes: formNotes.trim() || undefined,
          preferredSender: formType === 'WE_DEMAND' ? formSender : undefined,
        },
        currentUser
      );
      addToast({
        type: 'success',
        title: formType === 'WE_DEMAND' ? 'Deni la Mteja Limehifadhiwa' : 'Deni la Kampuni Limehifadhiwa',
        description: `Rekodi ya ${formName} (${formatCurrency(amt, settings.currencySymbol)}) imehifadhiwa.`,
      });
    }

    setIsCreateModalOpen(false);
    setEditingDebt(null);
  };

  // ─── Payment ──────────────────────────────────────────────
  const openPaymentModal = (debt: DebtRecord) => {
    setPayingDebt(debt);
    const remaining =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : debt.status === 'PAID'
        ? 0
        : debt.amount;
    setPaymentAmountInput(formatPriceInput((remaining > 0 ? remaining : debt.amount).toString()));
    setPaymentMethod('CASH');
    setPaymentNote('');
    setPaymentDate(toEATYMD());
  };

  const handleConfirmPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingDebt || !currentUser) return;
    const paymentAmt = parsePriceInput(paymentAmountInput);
    if (isNaN(paymentAmt) || paymentAmt <= 0) {
      addToast({
        type: 'error',
        title: 'Kiasi Batili',
        description: 'Tafadhali weka kiasi halali cha malipo.',
      });
      return;
    }
    const currentRemaining =
      payingDebt.remainingAmount !== undefined
        ? payingDebt.remainingAmount
        : payingDebt.amount - (payingDebt.paidAmount || 0);
    if (paymentAmt > currentRemaining && currentRemaining > 0) {
      addToast({
        type: 'error',
        title: 'Kiasi Kimezidi Salio',
        description: `Kiasi (${formatCurrency(paymentAmt, settings.currencySymbol)}) kinazidi salio (${formatCurrency(currentRemaining, settings.currencySymbol)}).`,
      });
      return;
    }
    const res = DebtService.recordPayment(payingDebt.id, paymentAmt, currentUser, {
      paymentDate,
      paymentMethod,
      notes: paymentNote,
    });
    if (res.success && res.debt) {
      const remainingAfter = res.debt.remainingAmount ?? 0;
      const isComplete = remainingAfter <= 0;
      addToast({
        type: 'success',
        title: isComplete ? 'Malipo Yamekamilika!' : 'Malipo ya Awamu Yamepokelewa',
        description: isComplete
          ? `Deni la ${payingDebt.debtorName} limelipwa kikamilifu.`
          : `Imelipwa ${formatCurrency(paymentAmt, settings.currencySymbol)}. Baki: ${formatCurrency(remainingAfter, settings.currencySymbol)}.`,
      });
      setPayingDebt(null);
      setPaymentAmountInput('');
      setPaymentNote('');
    } else {
      addToast({
        type: 'error',
        title: 'Hitilafu ya Malipo',
        description: res.error || 'Imeshindikana kurekodi malipo.',
      });
    }
  };

  // ─── Delete (Admin only) ──────────────────────────────────
  const handleConfirmDelete = () => {
    if (!deletingDebt || !currentUser) return;
    if (currentUser.role !== 'ADMIN') {
      addToast({
        type: 'error',
        title: 'Imeshindikana Kufuta',
        description: 'Ni Admin pekee anaweza kufuta rekodi za madeni.',
      });
      setDeletingDebt(null);
      return;
    }
    const result = DebtService.deleteDebt(deletingDebt.id, currentUser);
    if (result) {
      addToast({
        type: 'success',
        title: 'Deni Limefutwa',
        description: `Rekodi ya ${deletingDebt.debtorName} imefutwa kwa mafanikio.`,
      });
    } else {
      addToast({
        type: 'error',
        title: 'Imeshindikana Kufuta',
        description: 'Rekodi haikupatikana.',
      });
    }
    setDeletingDebt(null);
  };

  // ─────────────────────────────────────────────────────────
  // Freeze / Unfreeze & Auto-Notify handlers
  // ─────────────────────────────────────────────────────────
  const handleFreezeDebt = (debt: DebtRecord) => {
    if (!currentUser) return;
    const ok = DebtService.freezeDebt(debt.id, currentUser);
    if (ok) {
      setFreezeRefreshTick(t => t + 1);
      addToast({
        type: 'info',
        title: `${debt.debtorName} amesitishwa (Frozen)`,
        description:
          'Amehamishiwa kwenye ukurasa wa Frozen Users na huduma za ujumbe zimezimwa.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Imeshindikana kusitisha',
        description: 'Huna ruhusa au rekodi haikupatikana.',
      });
    }
  };

  const handleUnfreezeDebt = (debt: DebtRecord) => {
    if (!currentUser) return;
    const ok = DebtService.unfreezeDebt(debt.id, currentUser);
    if (ok) {
      setFreezeRefreshTick(t => t + 1);
      addToast({
        type: 'success',
        title: `${debt.debtorName} amerudishwa kwenye orodha`,
        description: 'Amerudi kwenye orodha ya wanaodaiwa na huduma za ujumbe zimewashwa tena.',
      });
    } else {
      addToast({
        type: 'error',
        title: 'Imeshindikana kurudisha',
        description: 'Huna ruhusa au rekodi haikupatikana.',
      });
    }
  };

  const triggerAutoNotifyRun = async (
    config: DebtAutoNotifySettings,
    onlyDebtId?: string
  ) => {
    if (!currentUser) return;
    if (!onlyDebtId && config.frequency === 'OFF' && customAutoNotifyCount === 0) return;

    setIsRunningAutoNotify(true);
    try {
      const result = await runAutoNotifyCheck({
        currentUser,
        currencySymbol: settings.currencySymbol,
        settingsOverride: config,
        onlyDebtId,
      });
      setAutoNotifySettings(loadAutoNotifySettings());
      setFreezeRefreshTick(t => t + 1);

      if (result.skippedReason === 'IN_PROGRESS') {
        addToast({ type: 'info', title: 'Auto-Notify tayari inaendelea kutuma...' });
        return;
      }

      if (result.skippedReason === 'NO_SMS_CREDITS') {
        addToast({
          type: 'error',
          title: 'SMS Credits Zimeisha (0)',
          description:
            result.sent > 0
              ? `Ujumbe ${result.sent} umetumwa kabla ya salio kuisha. Bonyeza Add Messages ili kuendelea.`
              : 'Salio la SMS ni 0. Bonyeza Add Messages ili kuwasha tena huduma ya SMS.',
        });
        setOpenAddSmsTrigger(t => t + 1);
        return;
      }

      if (result.eligibleCount === 0) {
        addToast({
          type: 'info',
          title: 'Auto-Notify imehifadhiwa',
          description: onlyDebtId
            ? 'Mteja huyu bado hajafika tarehe ya kulipa leo au kuchelewa (ujumbe utatumwa siku ikifika).'
            : 'Hakuna mteja anayetakiwa kulipa leo au aliyechelewa (wateja waliositishwa hawatumwi ujumbe).',
        });
      } else if (result.sent > 0) {
        addToast({
          type: 'success',
          title: `Auto-Notify: Ujumbe ${result.sent} umetumwa`,
          description:
            result.failed > 0
              ? `${result.sent} wamepokea, ${result.failed} wameshindikana.`
              : result.waitingForWindow > 0
              ? `Ujumbe ${result.sent} umetumwa; wateja ${result.waitingForWindow} wanasubiri muda wao (asubuhi au baada ya masaa 9–10).`
              : `Wateja ${result.sent} wanaotakiwa kulipa leo/waliochelewa wametumiwa kikumbusho.`,
        });
      } else if (result.failed > 0) {
        addToast({
          type: 'error',
          title: 'Auto-Notify: Ujumbe umeshindikana',
          description: `Ujumbe ${result.failed} umeshindwa kutumwa. Itajaribu tena baada ya masaa 2 ili kuzuia kurudia mara nyingi.`,
        });
      } else if (result.waitingForWindow > 0) {
        addToast({
          type: 'info',
          title: 'Auto-Notify imehifadhiwa (Muda unasubiriwa)',
          description: onlyDebtId
            ? 'Mteja huyu tayari ametumiwa ujumbe hivi karibuni au bado hajafika muda wa asubuhi / pengo la masaa 9–10.'
            : `Wateja ${result.waitingForWindow} tayari wametumiwa ndani ya muda au wanasubiri dirisha la asubuhi / masaa 9–10.`,
        });
      }
    } finally {
      setIsRunningAutoNotify(false);
    }
  };

  const handleSelectAutoNotifyFrequency = async (frequency: DebtAutoNotifyFrequency) => {
    const saved = saveAutoNotifySettings({
      ...autoNotifySettings,
      frequency,
    });
    setAutoNotifySettings(saved);

    if (frequency === 'OFF') {
      addToast({
        type: 'info',
        title: 'Auto-Notify ya jumla imezimwa',
        description:
          customAutoNotifyCount > 0
            ? `Wateja ${customAutoNotifyCount} wenye ratiba maalum wataendelea kufuata ratiba zao.`
            : 'Vikumbusho vya SMS vitatumwa kwa mkono pekee.',
      });
      return;
    }

    await triggerAutoNotifyRun(saved);
  };

  const handleSelectCustomerAutoNotify = async (
    debt: DebtRecord,
    frequency: DebtAutoNotifyFrequency | null
  ) => {
    if (!currentUser || debt.isFrozen) return;
    DebtService.setCustomerAutoNotify(debt.id, frequency, currentUser);
    setFreezeRefreshTick(t => t + 1);

    const effectiveFreq: DebtAutoNotifyFrequency =
      frequency === null ? autoNotifySettings.frequency : frequency;
    const optLabel =
      AUTO_NOTIFY_OPTIONS.find(o => o.value === effectiveFreq)?.label || effectiveFreq;

    if (frequency === null) {
      addToast({
        type: 'info',
        title: `${debt.debtorName}: Inafuata mpangilio wa jumla`,
        description: `Hali ya sasa: ${optLabel}.`,
      });
      if (effectiveFreq !== 'OFF' && (debt.status === 'DUE_TODAY' || debt.status === 'OVERDUE')) {
        await triggerAutoNotifyRun(autoNotifySettings, debt.id);
      }
      return;
    }

    if (frequency === 'OFF') {
      addToast({
        type: 'info',
        title: `Auto-Notify imezimwa kwa ${debt.debtorName}`,
        description: 'Mteja huyu hatapokea vikumbusho vya kiotomatiki.',
      });
      return;
    }

    if (debt.status === 'DUE_TODAY' || debt.status === 'OVERDUE') {
      await triggerAutoNotifyRun(autoNotifySettings, debt.id);
    } else {
      addToast({
        type: 'success',
        title: `Auto-Notify imewekwa: ${debt.debtorName}`,
        description: `Ratiba: ${optLabel}. Ujumbe utaanza kutumwa siku ya kulipa ikifika au ikipita.`,
      });
    }
  };

  const handleChangeAutoNotifySender = (defaultSender: BeemSender) => {
    const saved = saveAutoNotifySettings({
      ...autoNotifySettings,
      defaultSender,
    });
    setAutoNotifySettings(saved);
  };

  // ─────────────────────────────────────────────────────────
  // Manual send reminder
  // ─────────────────────────────────────────────────────────
  const handleSendReminder = async (debt: DebtRecord) => {
    if (!currentUser) return;

    if (debt.isFrozen) {
      addToast({
        type: 'info',
        title: 'Huduma za ujumbe zimezimwa',
        description:
          'Mteja huyu yupo kwenye Frozen Users. Mrudishe kwenye orodha ya madeni kwanza ili kutuma ujumbe.',
      });
      return;
    }

    if (debt.type !== 'WE_DEMAND') {
      addToast({
        type: 'info',
        title: 'Vikumbusho ni vya Tunadai tu',
        description: 'Unaweza kutuma vikumbusho kwa madeni unayodai (Tunadai) tu.',
      });
      return;
    }

    if (!debt.contact || !normalizePhone(debt.contact)) {
      addToast({
        type: 'error',
        title: 'Hakuna Namba ya Simu',
        description: 'Ongeza namba ya simu kwenye deni hili kwanza.',
      });
      return;
    }

    const sender = debt.preferredSender;
    if (!sender) {
      addToast({
        type: 'error',
        title: 'Sender Hajachaguliwa',
        description: 'Hariri deni na uchague sender wa Beem kwanza.',
      });
      return;
    }

    const remaining =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : Math.max(0, debt.amount - (debt.paidAmount || 0));
    if (remaining <= 0) {
      addToast({ type: 'info', title: 'Deni Limelipwa', description: 'Hakuna haja ya vikumbusho.' });
      return;
    }

    if (smsQuota.remaining <= 0) {
      addToast({
        type: 'error',
        title: 'Salio la SMS Limeisha (0)',
        description: 'Ongeza SMS kwa kubonyeza Add Messages ili kutuma vikumbusho.',
      });
      setOpenAddSmsTrigger(t => t + 1);
      return;
    }

    setSendingDebtId(debt.id);

    try {
      const result = await sendDebtReminder(debt, {
        currencySymbol: settings.currencySymbol,
        sentById: currentUser.id,
        sentByName: currentUser.name,
        source: 'MANUAL',
      });

      if (result.quotaBlocked) {
        addToast({
          type: 'error',
          title: 'Salio la SMS Halitoshi',
          description:
            result.error ||
            'Ongeza ujumbe zaidi (Add Messages) ili kuendelea kutuma SMS.',
        });
        setOpenAddSmsTrigger(t => t + 1);
        return;
      }

      const log: DebtReminderLog | undefined = result.log
        ? { ...result.log, sentBy: currentUser.id || '' }
        : undefined;

      if (log) {
        const existing = debt.reminders || [];
        DebtService.updateDebt(
          debt.id,
          {
            reminders: [...existing, log],
            ...(result.success ? { lastReminderSentAt: log.sentAt } : {}),
          },
          currentUser
        );
      }

      if (result.success) {
        const partsLabel = result.smsParts ? ` (${result.smsParts} SMS)` : '';
        addToast({
          type: 'success',
          title: 'Ujumbe Umetumwa',
          description: `Kikumbusho kwa ${debt.debtorName} (${debt.contact}) kimetumwa kupitia "${sender}"${partsLabel}.`,
        });
      } else {
        addToast({
          type: 'error',
          title: 'Imeshindikana Kutuma (0 SMS zimekatwa)',
          description: result.error || 'Hitilafu ya Beem API. Salio lako halijapunguzwa.',
        });
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Hitilafu ya Mtandao',
        description: err?.message || 'Imeshindikana kuwasiliana na Beem.',
      });
    } finally {
      setSendingDebtId(null);
    }
  };

  const activeAutoNotifyOption =
    AUTO_NOTIFY_OPTIONS.find(o => o.value === autoNotifySettings.frequency) ||
    AUTO_NOTIFY_OPTIONS[0];
  const isAutoNotifyOn = autoNotifySettings.frequency !== 'OFF';

  // ─────────────────────────────────────────────────────────
  // ACTIVE / COMPLETED CARD RENDERER (Mobile-first)
  // ─────────────────────────────────────────────────────────
  const renderDebtCard = (debt: DebtRecord) => {
    const isPaid = debt.status === 'PAID';
    const isPartiallyPaid = debt.status === 'PARTIALLY_PAID';
    const isOverdue = debt.status === 'OVERDUE';
    const isDueToday = debt.status === 'DUE_TODAY';
    const overdueDays = isOverdue ? DebtService.getOverdueDays(debt.dueDate) : 0;
    const paidAmount = debt.paidAmount || (isPaid ? debt.amount : 0);
    const remainingAmount =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : isPaid
        ? 0
        : Math.max(0, debt.amount - paidAmount);
    const paymentsCount = debt.payments?.length || (paidAmount > 0 ? 1 : 0);

    const sender = debt.preferredSender;
    const lastReminder = debt.lastReminderSentAt;
    const isSendingThis = sendingDebtId === debt.id;
    const hasPhone = !!debt.contact && !!normalizePhone(debt.contact);
    const canSend =
      debt.type === 'WE_DEMAND' && !isPaid && remainingAmount > 0 && hasPhone && !!sender;

    const effectiveAutoFreq = getEffectiveAutoNotifyFrequency(debt, autoNotifySettings);
    const hasCustomAutoNotify = debt.autoNotifyFrequency !== undefined;
    const effectiveAutoOpt =
      AUTO_NOTIFY_OPTIONS.find(o => o.value === effectiveAutoFreq) || AUTO_NOTIFY_OPTIONS[0];

    return (
      <div key={debt.id} className={`p-3.5 space-y-2.5 ${isOverdue && !isPaid ? 'bg-rose-950/10' : ''}`}>
        {/* Header Row */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              {debt.type === 'WE_DEMAND' ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] font-semibold">
                  <ArrowDownLeft className="w-2.5 h-2.5" /> Tunadai
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[9px] font-semibold">
                  <ArrowUpRight className="w-2.5 h-2.5" /> Wanatudai
                </span>
              )}
              {sender && debt.type === 'WE_DEMAND' && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-500/10 text-blue-300 border border-blue-500/20 text-[9px] font-semibold">
                  <MessageSquare className="w-2.5 h-2.5" /> {sender}
                </span>
              )}
              <h4 className="font-bold text-xs text-white truncate">{debt.debtorName}</h4>
            </div>
            {debt.contact && (
              <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400 mt-0.5">
                <Phone className="w-3 h-3 text-slate-500" />
                <span>{debt.contact}</span>
                {!hasPhone && (
                  <span className="text-rose-400 text-[9px] font-semibold ml-1">(namba batili)</span>
                )}
              </div>
            )}
          </div>

          <div className="shrink-0">
            {isPaid ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-950/80 text-emerald-300 border border-emerald-700/80 text-[9px] font-bold">
                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400" /> Imelipwa
              </span>
            ) : isPartiallyPaid ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-950/80 text-blue-300 border border-blue-700/80 text-[9px] font-bold">
                <Clock className="w-2.5 h-2.5 text-blue-400" /> Sehemu
              </span>
            ) : isOverdue ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-950/80 text-rose-300 border border-rose-800 text-[9px] font-semibold">
                <AlertTriangle className="w-2.5 h-2.5" /> Imechelewa
              </span>
            ) : isDueToday ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-950/80 text-amber-300 border border-amber-800 text-[9px] font-semibold">
                <Clock className="w-2.5 h-2.5" /> Leo
              </span>
            ) : (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[9px] font-semibold">
                Inasubiri
              </span>
            )}
          </div>
        </div>

        {/* Product + Notes */}
        {debt.productDescription && (
          <div className="text-xs text-slate-300 bg-slate-950/60 p-2 rounded-lg border border-slate-800 space-y-0.5">
            <div className="font-medium truncate">{debt.productDescription}</div>
            {debt.notes && <div className="text-[10px] text-slate-500 truncate">{debt.notes}</div>}
          </div>
        )}

        {/* Amounts */}
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div className="bg-slate-950/60 p-1.5 rounded-lg border border-slate-800">
            <div className="text-[9px] text-slate-400">Jumla</div>
            <div className="font-mono text-[11px] font-semibold text-slate-300 mt-0.5 truncate">
              {formatCurrency(debt.amount, settings.currencySymbol)}
            </div>
          </div>
          <div className="bg-slate-950/60 p-1.5 rounded-lg border border-slate-800">
            <div className="text-[9px] text-slate-400">Zilizolipwa</div>
            <div className="font-mono text-[11px] font-bold text-emerald-400 mt-0.5 truncate">
              {formatCurrency(paidAmount, settings.currencySymbol)}
            </div>
            {paymentsCount > 1 && (
              <button
                onClick={() => setViewingHistoryDebt(debt)}
                className="text-[9px] text-blue-400 hover:underline mt-0.5"
              >
                ({paymentsCount} awamu)
              </button>
            )}
          </div>
          <div
            className={`p-1.5 rounded-lg border ${
              debt.type === 'WE_DEMAND'
                ? 'bg-emerald-950/30 border-emerald-800/50'
                : 'bg-amber-950/30 border-amber-800/50'
            }`}
          >
            <div className="text-[9px] text-amber-400 font-semibold">Baki</div>
            {remainingAmount <= 0 ? (
              <div className="font-mono text-[11px] font-bold text-emerald-400 mt-0.5">
                <Check className="w-3 h-3 inline" /> 0
              </div>
            ) : (
              <div
                className={`font-mono text-[11px] font-extrabold mt-0.5 truncate ${
                  debt.type === 'WE_DEMAND' ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {formatCurrency(remainingAmount, settings.currencySymbol)}
              </div>
            )}
          </div>
        </div>

        {/* Due date row */}
        {debt.dueDate && (
          <div className="flex items-center justify-between text-[10px] pt-1">
            <div className="flex items-center gap-1 text-slate-400">
              <Calendar className="w-3 h-3 text-slate-500" />
              <span className="font-mono">{formatDate(debt.dueDate)}</span>
            </div>
            {isOverdue && !isPaid && (
              <span className="font-semibold text-rose-400 flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> Zimepita siku {overdueDays}
              </span>
            )}
            {isDueToday && !isPaid && (
              <span className="font-semibold text-amber-400 flex items-center gap-1">
                <Clock className="w-3 h-3" /> Inatakiwa leo
              </span>
            )}
          </div>
        )}

        {/* Last reminder & custom Auto-Notify meta */}
        {(lastReminder || (debt.type === 'WE_DEMAND' && !isPaid && hasCustomAutoNotify)) && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px]">
            {lastReminder && (
              <div className="flex items-center gap-1 text-slate-500">
                <Send className="w-3 h-3 text-blue-400 shrink-0" />
                <span>Ujumbe wa mwisho: {formatDateTime(lastReminder)}</span>
              </div>
            )}
            {debt.type === 'WE_DEMAND' && !isPaid && hasCustomAutoNotify && (
              <div
                className={`flex items-center gap-1 font-medium ${
                  debt.autoNotifyFrequency === 'OFF' ? 'text-amber-400/90' : 'text-blue-400'
                }`}
              >
                {debt.autoNotifyFrequency === 'OFF' ? (
                  <BellOff className="w-3 h-3 shrink-0" />
                ) : (
                  <BellRing className="w-3 h-3 shrink-0" />
                )}
                <span>
                  Auto-Notify:{' '}
                  {debt.autoNotifyFrequency === 'OFF'
                    ? 'Off (Custom)'
                    : effectiveAutoOpt.shortLabel}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-800/60 flex-wrap">
          {!isPaid && (
            <button
              onClick={() => openPaymentModal(debt)}
              className={`flex-1 min-w-[76px] flex items-center justify-center gap-1 py-2 rounded-lg text-white font-semibold text-[11px] shadow-sm transition ${
                debt.type === 'WE_DEMAND'
                  ? 'bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700'
                  : 'bg-amber-600 hover:bg-amber-500 active:bg-amber-700'
              }`}
            >
              <DollarSign className="w-3.5 h-3.5" />
              <span>Lipa</span>
            </button>
          )}

          {/* Manual send SMS */}
          {debt.type === 'WE_DEMAND' && !isPaid && (
            <button
              onClick={() => handleSendReminder(debt)}
              disabled={!canSend || isSendingThis}
              title={
                !hasPhone
                  ? 'Hakuna namba ya simu'
                  : !sender
                  ? 'Chagua sender kwanza'
                  : 'Tuma ujumbe wa kikumbusho'
              }
              className="p-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              {isSendingThis ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </button>
          )}

          {/* Per-Customer Auto-Notify */}
          {debt.type === 'WE_DEMAND' && !isPaid && !debt.isFrozen && (
            <button
              type="button"
              onClick={() => setCustomerAutoNotifyDebtId(debt.id)}
              className={`p-2 rounded-lg transition ${
                hasCustomAutoNotify && effectiveAutoFreq !== 'OFF'
                  ? 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                  : hasCustomAutoNotify && effectiveAutoFreq === 'OFF'
                  ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                  : effectiveAutoFreq !== 'OFF'
                  ? 'bg-slate-800 text-blue-400 hover:bg-slate-700'
                  : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
              }`}
              title={
                hasCustomAutoNotify
                  ? `Auto-Notify ya Mteja: ${effectiveAutoOpt.label}`
                  : `Auto-Notify (Global: ${effectiveAutoOpt.shortLabel})`
              }
            >
              {effectiveAutoFreq !== 'OFF' ? (
                <BellRing className="w-4 h-4" />
              ) : (
                <BellOff className="w-4 h-4" />
              )}
            </button>
          )}

          {/* Freeze user (disables SMS & moves to Frozen Users) */}
          {!isPaid && !debt.isFrozen && (
            <button
              type="button"
              onClick={() => handleFreezeDebt(debt)}
              className="p-2 rounded-lg bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-500/30 text-cyan-400 transition"
              title="Freeze / Hamishia kwenye Wateja Waliositishwa (SMS Zitazimwa)"
            >
              <Snowflake className="w-4 h-4" />
            </button>
          )}

          {debt.payments && debt.payments.length > 0 && (
            <button
              onClick={() => setViewingHistoryDebt(debt)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-blue-400"
              title="Historia ya Malipo"
            >
              <History className="w-4 h-4" />
            </button>
          )}

          <button
            onClick={() => openEditModal(debt)}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 active:bg-slate-600 text-slate-400"
            title="Hariri"
          >
            <Edit2 className="w-4 h-4" />
          </button>

          {isAdmin && (
            <button
              onClick={() => setDeletingDebt(debt)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600 active:bg-rose-700 text-slate-400 hover:text-white"
              title="Futa (Admin only)"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    );
  };

  // ─────────────────────────────────────────────────────────
  // FROZEN USER CARD RENDERER (Mobile-first)
  // ─────────────────────────────────────────────────────────
  const renderFrozenCard = (debt: DebtRecord) => {
    const paidAmt = debt.paidAmount || 0;
    const remainingAmt =
      debt.remainingAmount !== undefined
        ? debt.remainingAmount
        : Math.max(0, debt.amount - paidAmt);

    return (
      <div key={debt.id} className="p-3.5 space-y-2.5 bg-cyan-950/10">
        {/* Top Row */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              {debt.type === 'WE_DEMAND' ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] font-semibold">
                  <ArrowDownLeft className="w-2.5 h-2.5" /> Tunadai
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[9px] font-semibold">
                  <ArrowUpRight className="w-2.5 h-2.5" /> Wanatudai
                </span>
              )}
              <h4 className="font-bold text-xs text-white truncate">{debt.debtorName}</h4>
            </div>
            {debt.contact && (
              <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400 mt-0.5">
                <Phone className="w-3 h-3 text-slate-500" />
                <span>{debt.contact}</span>
              </div>
            )}
          </div>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-950/80 text-cyan-300 border border-cyan-500/40 text-[9px] font-bold shrink-0">
            <MessageSquareOff className="w-2.5 h-2.5" /> SMS OFF
          </span>
        </div>

        {/* Product + Notes */}
        {debt.productDescription && (
          <div className="text-xs text-slate-300 bg-slate-950/60 p-2 rounded-lg border border-slate-800 space-y-0.5">
            <div className="font-medium truncate">{debt.productDescription}</div>
            {debt.notes && <div className="text-[10px] text-slate-500 truncate">{debt.notes}</div>}
          </div>
        )}

        {/* Amounts */}
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div className="bg-slate-950/60 p-1.5 rounded-lg border border-slate-800">
            <div className="text-[9px] text-slate-400">Jumla</div>
            <div className="font-mono text-[11px] font-semibold text-slate-300 mt-0.5 truncate">
              {formatCurrency(debt.amount, settings.currencySymbol)}
            </div>
          </div>
          <div className="bg-slate-950/60 p-1.5 rounded-lg border border-slate-800">
            <div className="text-[9px] text-slate-400">Zilizolipwa</div>
            <div className="font-mono text-[11px] font-bold text-emerald-400 mt-0.5 truncate">
              {formatCurrency(paidAmt, settings.currencySymbol)}
            </div>
          </div>
          <div className="p-1.5 rounded-lg border bg-cyan-950/30 border-cyan-800/50">
            <div className="text-[9px] text-cyan-400 font-semibold">Salio</div>
            <div className="font-mono text-[11px] font-extrabold text-cyan-300 mt-0.5 truncate">
              {formatCurrency(remainingAmt, settings.currencySymbol)}
            </div>
          </div>
        </div>

        {/* Dates */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
          <div className="flex items-center gap-1">
            <Calendar className="w-3 h-3 text-slate-500" />
            <span className="font-mono">
              {debt.dueDate ? formatDate(debt.dueDate) : 'Haina tarehe'}
            </span>
          </div>
          {debt.frozenAt && (
            <div className="flex items-center gap-1 text-cyan-300/80">
              <Snowflake className="w-3 h-3" />
              <span>{formatDateTime(debt.frozenAt)}</span>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1.5 pt-1.5 border-t border-slate-800/60">
          <button
            type="button"
            onClick={() => handleUnfreezeDebt(debt)}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-[11px] font-semibold shadow-sm transition"
            title="Rudisha kwenye orodha ya wanaodaiwa na uwashe SMS"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Return to Demanded</span>
          </button>

          {debt.payments && debt.payments.length > 0 && (
            <button
              type="button"
              onClick={() => setViewingHistoryDebt(debt)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-400"
              title="Historia ya Malipo"
            >
              <History className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => openEditModal(debt)}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400"
            title="Hariri"
          >
            <Edit2 className="w-4 h-4" />
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setDeletingDebt(debt)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-400 hover:text-white"
              title="Futa (Admin only)"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      id="debt-management-page"
      className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100"
    >
      {/* Header */}
      <header className="p-3.5 bg-slate-900/90 border-b border-slate-800 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          {showFrozenPage ? (
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setShowFrozenPage(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition shrink-0"
                title="Rudi kwenye Orodha ya Madeni"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="p-1.5 rounded-lg bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 shrink-0">
                <Snowflake className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm font-bold text-white flex items-center gap-1.5 truncate">
                  <span className="truncate">Frozen Users</span>
                  <span className="text-xs font-mono font-normal text-cyan-300 tabular-nums shrink-0">
                    ({frozenDebts.length})
                  </span>
                </h1>
                <p className="text-[11px] text-slate-400 truncate">
                  SMS na Auto-Notify zimezimwa hapa
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0">
                <FileText className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm font-bold text-white truncate">Usimamizi wa Madeni</h1>
                <p className="text-[11px] text-slate-400 truncate">
                  Daftari la madeni ya Tunadai & Wanatudai
                </p>
              </div>
            </div>
          )}

          {!showFrozenPage && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() => openCreateModal('WE_DEMAND')}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-[11px] font-semibold flex items-center gap-1 shadow-sm transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tunadai</span>
              </button>
              <button
                onClick={() => openCreateModal('THEY_DEMAND')}
                className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white text-[11px] font-semibold flex items-center gap-1 shadow-sm transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Wanatudai</span>
              </button>
            </div>
          )}
        </div>

        {/* Auto-Notify & Frozen Users Control Row */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setIsAutoNotifyModalOpen(true)}
            className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 shadow-sm whitespace-nowrap transition-colors ${
              isAutoNotifyOn || customAutoNotifyCount > 0
                ? 'bg-blue-600/20 hover:bg-blue-600/30 border-blue-500/50 text-blue-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
            }`}
            title="Mipangilio ya Auto-Notify SMS"
          >
            {isRunningAutoNotify ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
            ) : isAutoNotifyOn || customAutoNotifyCount > 0 ? (
              <BellRing className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            ) : (
              <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span className="tabular-nums truncate">
              {isAutoNotifyOn
                ? `Auto-Notify: ${activeAutoNotifyOption.shortLabel}`
                : customAutoNotifyCount > 0
                ? `Auto-Notify: ${customAutoNotifyCount} Custom`
                : 'Auto-Notify: Off'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowFrozenPage(v => !v)}
            className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 shadow-sm whitespace-nowrap transition ${
              showFrozenPage
                ? 'bg-cyan-600 hover:bg-cyan-500 border-cyan-500 text-white'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-cyan-300'
            }`}
            title="Fungua ukurasa wa Wateja Waliositishwa (Frozen Users)"
          >
            <Snowflake className="w-3.5 h-3.5 shrink-0" />
            <span className="tabular-nums truncate">
              {showFrozenPage ? 'Back to Demanded' : `Frozen (${frozenDebts.length})`}
            </span>
          </button>
        </div>
      </header>

      {showFrozenPage ? (
        /* ═══════════════════════════════════════════════════════════
           FROZEN USERS PAGE (Messaging Services strictly OFF)
           ═══════════════════════════════════════════════════════════ */
        <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-24">
          {/* Messaging OFF Banner + Frozen Balance */}
          <div className="p-3.5 rounded-xl bg-cyan-950/30 border border-cyan-500/30 space-y-3">
            <div className="flex items-start gap-2.5 text-xs">
              <MessageSquareOff className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-cyan-200">
                  Messaging Services OFF for Frozen Customers
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Customers listed here are removed from the demanded list and will NOT receive
                  Auto-Notify or manual SMS reminders until returned to the demanded list.
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between pt-2.5 border-t border-cyan-500/20 text-xs">
              <span className="text-slate-400">Frozen Outstanding Balance</span>
              <span className="font-mono font-bold text-cyan-300 text-sm tabular-nums">
                {formatCurrency(frozenTotalRemaining, settings.currencySymbol)}
              </span>
            </div>
          </div>

          {/* Search Bar + Return Button */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Tafuta mteja aliyesitishwa kwa jina, simu, bidhaa..."
                value={frozenSearch}
                onChange={e => setFrozenSearch(e.target.value)}
                className="w-full bg-slate-900 text-xs text-white pl-9 pr-8 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-cyan-500"
              />
              {frozenSearch && (
                <button
                  type="button"
                  onClick={() => setFrozenSearch('')}
                  className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowFrozenPage(false)}
              className="w-full px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Return to Demanded List</span>
            </button>
          </div>

          {/* Frozen Users List */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            {filteredFrozenDebts.length === 0 ? (
              <div className="py-12 px-4 text-center text-slate-500">
                <Snowflake className="w-8 h-8 mx-auto mb-2 opacity-30 text-cyan-400" />
                <div className="font-medium text-slate-300 text-xs">
                  {frozenDebts.length === 0
                    ? 'Hakuna wateja waliositishwa (No Frozen Users)'
                    : 'Hakuna mteja aliyepatikana kwa utafutaji huo'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1">
                  Bonyeza alama ya barafu (Snowflake) kwenye kadi ya deni ili kumhamishia mteja
                  hapa.
                </div>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {filteredFrozenDebts.map(renderFrozenCard)}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-24">
          {/* System-wide SMS Balance & Add Messages Bar */}
          <SmsQuotaPanel variant="compact" openAddTrigger={openAddSmsTrigger} />

          {/* Summary KPI cards */}
          <div className="grid grid-cols-1 gap-4">
            {/* TUNADAI */}
            <div className="bg-slate-900/80 border border-emerald-500/30 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
                  <ArrowDownLeft className="w-4 h-4" />
                  <span>Tunadai</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px] font-mono font-bold">
                  {summary.weDemand.totalCount}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 font-medium uppercase">Kinachodaiwa</div>
                  <div className="text-sm font-bold font-mono text-emerald-400 mt-0.5">
                    {formatCurrency(summary.weDemand.totalOutstanding, settings.currencySymbol)}
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-amber-400 font-medium uppercase flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Leo
                  </div>
                  <div className="text-sm font-bold font-mono text-amber-300 mt-0.5">
                    {formatCurrency(summary.weDemand.dueTodayAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {summary.weDemand.dueTodayCount} wateja
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-rose-900/40 rounded-lg p-2.5 bg-rose-950/10">
                  <div className="text-[10px] text-rose-400 font-medium uppercase flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Zimechelewa
                  </div>
                  <div className="text-sm font-bold font-mono text-rose-400 mt-0.5">
                    {formatCurrency(summary.weDemand.overdueAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-rose-300/70 mt-0.5">
                    {summary.weDemand.overdueCount}
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 font-medium uppercase flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Zimelipwa
                  </div>
                  <div className="text-sm font-bold font-mono text-slate-300 mt-0.5">
                    {formatCurrency(summary.weDemand.paidAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {summary.weDemand.paidCount}
                  </div>
                </div>
              </div>
            </div>

            {/* WANATUDAI */}
            <div className="bg-slate-900/80 border border-amber-500/30 rounded-xl p-4 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 text-amber-400 font-bold text-sm">
                  <ArrowUpRight className="w-4 h-4" />
                  <span>Wanatudai</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[10px] font-mono font-bold">
                  {summary.theyDemand.totalCount}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 font-medium uppercase">Wanachotudai</div>
                  <div className="text-sm font-bold font-mono text-amber-400 mt-0.5">
                    {formatCurrency(summary.theyDemand.totalOutstanding, settings.currencySymbol)}
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-amber-400 font-medium uppercase flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Leo
                  </div>
                  <div className="text-sm font-bold font-mono text-amber-300 mt-0.5">
                    {formatCurrency(summary.theyDemand.dueTodayAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {summary.theyDemand.dueTodayCount} watoa huduma
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-rose-900/40 rounded-lg p-2.5 bg-rose-950/10">
                  <div className="text-[10px] text-rose-400 font-medium uppercase flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Zimechelewa
                  </div>
                  <div className="text-sm font-bold font-mono text-rose-400 mt-0.5">
                    {formatCurrency(summary.theyDemand.overdueAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-rose-300/70 mt-0.5">
                    {summary.theyDemand.overdueCount}
                  </div>
                </div>
                <div className="bg-slate-950/80 border border-slate-800 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 font-medium uppercase flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Tumeshalipa
                  </div>
                  <div className="text-sm font-bold font-mono text-slate-300 mt-0.5">
                    {formatCurrency(summary.theyDemand.paidAmount, settings.currencySymbol)}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {summary.theyDemand.paidCount}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Filters */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex items-center gap-1.5 p-1 bg-slate-950 rounded-lg border border-slate-800 text-xs overflow-x-auto flex-1">
                <button
                  onClick={() => setActiveTypeTab('ALL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition whitespace-nowrap ${
                    activeTypeTab === 'ALL'
                      ? 'bg-slate-800 text-white shadow-xs'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Zote ({debts.length})
                </button>
                <button
                  onClick={() => setActiveTypeTab('WE_DEMAND')}
                  className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition whitespace-nowrap ${
                    activeTypeTab === 'WE_DEMAND'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-emerald-400 hover:bg-slate-900'
                  }`}
                >
                  <ArrowDownLeft className="w-3.5 h-3.5" /> Tunadai ({summary.weDemand.totalCount})
                </button>
                <button
                  onClick={() => setActiveTypeTab('THEY_DEMAND')}
                  className={`px-3 py-1.5 rounded-md font-medium flex items-center gap-1.5 transition whitespace-nowrap ${
                    activeTypeTab === 'THEY_DEMAND'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'text-amber-400 hover:bg-slate-900'
                  }`}
                >
                  <ArrowUpRight className="w-3.5 h-3.5" /> Wanatudai ({summary.theyDemand.totalCount})
                </button>
              </div>

              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={isGeneratingPdf}
                className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white text-xs font-semibold shadow-sm transition disabled:opacity-50 shrink-0"
              >
                {isGeneratingPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                <span>
                  {isGeneratingPdf
                    ? 'Inatengeneza PDF...'
                    : activeTypeTab === 'WE_DEMAND'
                    ? 'PDF (Tunadai)'
                    : activeTypeTab === 'THEY_DEMAND'
                    ? 'PDF (Wanatudai)'
                    : 'PDF (Zote)'}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400 flex items-center gap-1 shrink-0">
                <Filter className="w-3.5 h-3.5" /> Hali:
              </span>
              <select
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="flex-1 bg-slate-950 text-xs text-white px-2.5 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              >
                <option value="ALL">Hali Zote</option>
                <option value="PENDING">Inasubiri</option>
                <option value="PARTIALLY_PAID">Imelipwa Sehemu</option>
                <option value="DUE_TODAY">Inatakiwa Leo</option>
                <option value="OVERDUE">Imechelewa</option>
                <option value="PAID">Imelipwa Kamili</option>
              </select>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Tafuta jina, bidhaa, simu..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full bg-slate-950 text-xs text-white pl-9 pr-3 py-2 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-slate-500 whitespace-nowrap">Kuanzia:</span>
                <input
                  type="date"
                  value={startDate}
                  onChange={e => setStartDate(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-2 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-slate-500 whitespace-nowrap">Mpaka:</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={e => setEndDate(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-2 py-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-blue-500"
                />
                {(startDate || endDate) && (
                  <button
                    onClick={() => {
                      setStartDate('');
                      setEndDate('');
                    }}
                    className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Active Debts */}
          <div>
            <div className="flex items-center justify-between mb-2 px-1">
              <div className="flex items-center gap-2">
                <div className="p-1 rounded-md bg-amber-500/10 border border-amber-500/20">
                  <CircleDot className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <h2 className="text-xs font-bold text-white">Madeni Yanayoendelea</h2>
                <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                  {activeDebts.length}
                </span>
              </div>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
              {activeDebts.length === 0 ? (
                <div className="py-10 text-center text-slate-500">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-2 opacity-30 text-emerald-500" />
                  <div className="font-medium text-slate-400 text-xs">
                    Hakuna madeni yanayoendelea
                  </div>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-slate-800/80">
                    {visibleActive.map(renderDebtCard)}
                  </div>
                  {activeDebts.length > PAGE_SIZE && (
                    <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 space-y-2">
                      <div className="text-[10px] text-slate-500 text-center">
                        Showing{' '}
                        <span className="text-slate-300 font-semibold">
                          {Math.min(activeVisible, activeDebts.length)}
                        </span>{' '}
                        of{' '}
                        <span className="text-slate-300 font-semibold">{activeDebts.length}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {activeVisible > PAGE_SIZE && (
                          <button
                            onClick={handleSeeLessActive}
                            className="flex-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold transition"
                          >
                            Show Less
                          </button>
                        )}
                        {hasMoreActive && (
                          <button
                            onClick={handleSeeMoreActive}
                            disabled={loadingActive}
                            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                          >
                            {loadingActive ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Loading...</span>
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" />
                                <span>See More ({Math.min(PAGE_SIZE, remainingActive)})</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Completed Debts */}
          <div>
            <div className="flex items-center justify-between mb-2 px-1">
              <div className="flex items-center gap-2">
                <div className="p-1 rounded-md bg-emerald-500/10 border border-emerald-500/20">
                  <Archive className="w-3.5 h-3.5 text-emerald-400" />
                </div>
                <h2 className="text-xs font-bold text-white">Yaliyokamilika</h2>
                <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                  {completedDebts.length}
                </span>
              </div>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
              {completedDebts.length === 0 ? (
                <div className="py-10 text-center text-slate-500">
                  <Archive className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <div className="font-medium text-slate-400 text-xs">
                    Hakuna madeni yaliyokamilika bado
                  </div>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-slate-800/80">
                    {visibleCompleted.map(renderDebtCard)}
                  </div>
                  {completedDebts.length > PAGE_SIZE && (
                    <div className="p-3 bg-slate-950/40 border-t border-slate-800/80 space-y-2">
                      <div className="text-[10px] text-slate-500 text-center">
                        Showing{' '}
                        <span className="text-slate-300 font-semibold">
                          {Math.min(completedVisible, completedDebts.length)}
                        </span>{' '}
                        of{' '}
                        <span className="text-slate-300 font-semibold">
                          {completedDebts.length}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {completedVisible > PAGE_SIZE && (
                          <button
                            onClick={handleSeeLessCompleted}
                            className="flex-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold transition"
                          >
                            Show Less
                          </button>
                        )}
                        {hasMoreCompleted && (
                          <button
                            onClick={handleSeeMoreCompleted}
                            disabled={loadingCompleted}
                            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold shadow transition disabled:opacity-60 disabled:cursor-wait"
                          >
                            {loadingCompleted ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Loading...</span>
                              </>
                            ) : (
                              <>
                                <ChevronDown className="w-3.5 h-3.5" />
                                <span>See More ({Math.min(PAGE_SIZE, remainingCompleted)})</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== GLOBAL AUTO-NOTIFY SETTINGS MODAL ===== */}
      {isAutoNotifyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 sm:p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-t-2xl sm:rounded-xl shadow-2xl w-full max-w-lg overflow-hidden max-h-[92vh] flex flex-col">
            <div className="p-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <BellRing className="w-4 h-4 text-blue-400 shrink-0" />
                <div className="min-w-0">
                  <h3 className="font-bold text-sm text-white truncate">Auto-Notify SMS Settings</h3>
                  <p className="text-[11px] text-slate-400 truncate">
                    Global schedule for due-today & overdue customers
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAutoNotifyModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4 text-xs overflow-y-auto flex-1">
              {smsQuota.remaining <= 0 && (
                <div className="p-3 rounded-lg bg-rose-950/30 border border-rose-500/40 text-[11px] text-rose-200 flex items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                    <span>
                      Remaining SMS balance is <strong className="text-white">0</strong>. Auto-Notify
                      is paused until you add messages.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOpenAddSmsTrigger(t => t + 1)}
                    className="px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold whitespace-nowrap shrink-0"
                  >
                    Add Messages
                  </button>
                </div>
              )}

              {/* Strict Anti-Spam Schedule Rule Notice */}
              <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/20 text-[11px] text-blue-200 flex items-start gap-2">
                <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                <span>
                  Twice per day sends the 1st SMS in the morning (from 7:00 AM EAT) and the 2nd SMS
                  only after a <strong className="text-white">9–10 hour gap</strong> (max 2
                  SMS/day). Frozen customers stay strictly OFF.
                </span>
              </div>

              {/* Frequency Options */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-300">
                  Global Automatic Reminder Frequency
                </label>
                <div className="space-y-2">
                  {AUTO_NOTIFY_OPTIONS.map(opt => {
                    const selected = autoNotifySettings.frequency === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={isRunningAutoNotify}
                        onClick={() => handleSelectAutoNotifyFrequency(opt.value)}
                        className={`w-full text-left p-3 rounded-lg border flex items-start justify-between gap-3 transition-colors disabled:opacity-60 ${
                          selected
                            ? 'bg-blue-600/15 border-blue-500 text-white'
                            : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div>
                          <div className="font-semibold text-xs text-white flex items-center gap-2 flex-wrap">
                            <span>{opt.label}</span>
                            {selected && (
                              <span className="text-[10px] font-semibold text-blue-300">
                                · Active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{opt.description}</div>
                        </div>
                        <div
                          className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                            selected ? 'border-blue-400 bg-blue-500 text-white' : 'border-slate-600'
                          }`}
                        >
                          {selected && <Check className="w-2.5 h-2.5" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Default Sender Fallback */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-300">
                  Default Beem Sender (used if a debt has no sender set)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {BEEM_SENDERS.map(senderName => {
                    const active = autoNotifySettings.defaultSender === senderName;
                    return (
                      <button
                        key={senderName}
                        type="button"
                        onClick={() => handleChangeAutoNotifySender(senderName)}
                        className={`py-2 px-2 rounded-lg border text-[10px] font-semibold transition-colors ${
                          active
                            ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                        }`}
                      >
                        {senderName}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live Eligible Summary */}
              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Due Today / Overdue Customers:</span>
                  <span className="font-mono font-bold text-slate-200 tabular-nums">
                    {dueOrOverdueNonFrozenCount}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Active Auto-Notify (Due/Overdue):</span>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    {eligibleAutoNotifyDebts.length}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Custom Per-Customer Schedules:</span>
                  <span className="font-mono font-bold text-blue-400 tabular-nums">
                    {customAutoNotifyCount}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Frozen Customers (SMS OFF):</span>
                  <span className="font-mono font-bold text-cyan-400 tabular-nums">
                    {frozenDebts.length}
                  </span>
                </div>
                {autoNotifySettings.lastRunAt && (
                  <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                    <span className="text-slate-500">Last Auto-Send Check:</span>
                    <span className="font-mono text-slate-300 tabular-nums text-[10px]">
                      {formatDateTime(autoNotifySettings.lastRunAt)}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  disabled={
                    (!isAutoNotifyOn && customAutoNotifyCount === 0) ||
                    isRunningAutoNotify ||
                    eligibleAutoNotifyDebts.length === 0
                  }
                  onClick={() => triggerAutoNotifyRun(autoNotifySettings)}
                  className="flex-1 py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
                >
                  {isRunningAutoNotify ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{isRunningAutoNotify ? 'Checking...' : 'Check & Send Due Now'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAutoNotifyModalOpen(false)}
                  className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== PER-CUSTOMER AUTO-NOTIFY MODAL ===== */}
      {customerAutoNotifyDebt && (() => {
        const effectiveFreq = getEffectiveAutoNotifyFrequency(
          customerAutoNotifyDebt,
          autoNotifySettings
        );
        const todayInfo = getDebtTodaySendInfo(customerAutoNotifyDebt);
        const windowEval = evaluateDebtSendWindow(customerAutoNotifyDebt, effectiveFreq);
        const isFollowingGlobal = customerAutoNotifyDebt.autoNotifyFrequency === undefined;
        const isCustomerDueOrOverdue =
          customerAutoNotifyDebt.status === 'DUE_TODAY' ||
          customerAutoNotifyDebt.status === 'OVERDUE';

        const windowStatusText =
          effectiveFreq === 'OFF'
            ? 'Auto-Notify is OFF for this customer.'
            : !isCustomerDueOrOverdue
            ? 'Waiting until due date arrives or passes.'
            : windowEval.canSend
            ? 'Inside send window (ready to send on next check).'
            : windowEval.reason === 'BEFORE_MORNING'
            ? `Waiting for morning window (from 7:00 AM EAT)${
                windowEval.nextEligibleAt
                  ? ` — Next: ${formatDateTime(windowEval.nextEligibleAt)}`
                  : ''
              }`
            : windowEval.reason === 'GAP_NOT_ELAPSED'
            ? `Waiting for required time gap (9–10h for twice/day)${
                windowEval.nextEligibleAt
                  ? ` — Next: ${formatDateTime(windowEval.nextEligibleAt)}`
                  : ''
              }`
            : windowEval.reason === 'DAILY_LIMIT_REACHED'
            ? `Today's limit reached (${todayInfo.sentToday} sent today)${
                windowEval.nextEligibleAt
                  ? ` — Next: ${formatDateTime(windowEval.nextEligibleAt)}`
                  : ''
              }`
            : windowEval.reason === 'FAILED_COOLDOWN'
            ? `Cooling down after failed send${
                windowEval.nextEligibleAt
                  ? ` — Retry after: ${formatDateTime(windowEval.nextEligibleAt)}`
                  : ''
              }`
            : 'Scheduled.';

        return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 sm:p-4">
            <div className="bg-slate-900 border border-slate-700 rounded-t-2xl sm:rounded-xl shadow-2xl w-full max-w-lg overflow-hidden max-h-[92vh] flex flex-col">
              <div className="p-4 bg-slate-950/60 border-b border-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <BellRing className="w-4 h-4 text-blue-400 shrink-0" />
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-white truncate">
                      Auto-Notify: {customerAutoNotifyDebt.debtorName}
                    </h3>
                    <p className="text-[11px] text-slate-400 truncate">
                      {customerAutoNotifyDebt.contact || 'No phone number'} ·{' '}
                      {customerAutoNotifyDebt.status === 'OVERDUE'
                        ? 'Overdue'
                        : customerAutoNotifyDebt.status === 'DUE_TODAY'
                        ? 'Due Today'
                        : 'Pending / Active'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomerAutoNotifyDebtId(null)}
                  className="text-slate-400 hover:text-white p-1 rounded shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4 space-y-4 text-xs overflow-y-auto flex-1">
                {/* Customer Current Status Box */}
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">SMS Sent Today:</span>
                    <span className="font-mono font-bold text-white tabular-nums">
                      {todayInfo.sentToday}
                      {effectiveFreq === 'TWICE_PER_DAY'
                        ? ' / 2 max'
                        : effectiveFreq === 'ONCE_PER_DAY' || effectiveFreq === 'ONCE_PER_2_DAYS'
                        ? ' / 1 max'
                        : ''}
                    </span>
                  </div>
                  {customerAutoNotifyDebt.lastReminderSentAt && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Last SMS Sent:</span>
                      <span className="font-mono text-slate-300 tabular-nums text-[10px]">
                        {formatDateTime(customerAutoNotifyDebt.lastReminderSentAt)}
                      </span>
                    </div>
                  )}
                  <div className="pt-1 border-t border-slate-800/80 text-[11px] text-blue-300">
                    {windowStatusText}
                  </div>
                </div>

                {/* Follow Global + Individual Options */}
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-300">
                    Choose Auto-Notify Schedule for This Customer
                  </label>

                  <button
                    type="button"
                    disabled={isRunningAutoNotify}
                    onClick={() => handleSelectCustomerAutoNotify(customerAutoNotifyDebt, null)}
                    className={`w-full text-left p-3 rounded-lg border flex items-start justify-between gap-3 transition-colors disabled:opacity-60 ${
                      isFollowingGlobal
                        ? 'bg-emerald-600/15 border-emerald-500 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div>
                      <div className="font-semibold text-xs text-white flex items-center gap-2 flex-wrap">
                        <span>Follow Global Setting ({activeAutoNotifyOption.shortLabel})</span>
                        {isFollowingGlobal && (
                          <span className="text-[10px] font-semibold text-emerald-300">
                            · Active
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Uses the global Auto-Notify setting configured in the top bar.
                      </div>
                    </div>
                    <div
                      className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                        isFollowingGlobal
                          ? 'border-emerald-400 bg-emerald-500 text-white'
                          : 'border-slate-600'
                      }`}
                    >
                      {isFollowingGlobal && <Check className="w-2.5 h-2.5" />}
                    </div>
                  </button>

                  {AUTO_NOTIFY_OPTIONS.map(opt => {
                    const selected =
                      !isFollowingGlobal &&
                      customerAutoNotifyDebt.autoNotifyFrequency === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={isRunningAutoNotify}
                        onClick={() =>
                          handleSelectCustomerAutoNotify(customerAutoNotifyDebt, opt.value)
                        }
                        className={`w-full text-left p-3 rounded-lg border flex items-start justify-between gap-3 transition-colors disabled:opacity-60 ${
                          selected
                            ? 'bg-blue-600/15 border-blue-500 text-white'
                            : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div>
                          <div className="font-semibold text-xs text-white flex items-center gap-2 flex-wrap">
                            <span>{opt.label}</span>
                            {selected && (
                              <span className="text-[10px] font-semibold text-blue-300">
                                · Custom Active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{opt.description}</div>
                        </div>
                        <div
                          className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                            selected ? 'border-blue-400 bg-blue-500 text-white' : 'border-slate-600'
                          }`}
                        >
                          {selected && <Check className="w-2.5 h-2.5" />}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    disabled={
                      effectiveFreq === 'OFF' ||
                      !isCustomerDueOrOverdue ||
                      !windowEval.canSend ||
                      isRunningAutoNotify
                    }
                    onClick={() =>
                      triggerAutoNotifyRun(autoNotifySettings, customerAutoNotifyDebt.id)
                    }
                    className="flex-1 py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
                  >
                    {isRunningAutoNotify ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>{isRunningAutoNotify ? 'Sending...' : 'Send Now (If In Window)'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomerAutoNotifyDebtId(null)}
                    className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition-colors"
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ===== CREATE / EDIT MODAL ===== */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-xs sm:p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700 rounded-t-2xl sm:rounded-xl shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-150 max-h-[95vh] overflow-y-auto">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between sticky top-0 z-10">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <FileText className="w-4 h-4 text-emerald-400" />
                <span>
                  {editingDebt
                    ? 'Hariri Deni'
                    : formType === 'WE_DEMAND'
                    ? 'Deni Jipya (Tunadai)'
                    : 'Deni Jipya (Wanatudai)'}
                </span>
              </h3>
              <button
                onClick={() => setIsCreateModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveDebt} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                  Aina ya Deni <span className="text-rose-400">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormType('WE_DEMAND');
                      if (!formSender) setFormSender(BEEM_SENDERS[0]);
                    }}
                    className={`py-2.5 px-3 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition ${
                      formType === 'WE_DEMAND'
                        ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Tunadai</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormType('THEY_DEMAND')}
                    className={`py-2.5 px-3 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 transition ${
                      formType === 'THEY_DEMAND'
                        ? 'bg-amber-600/20 border-amber-500 text-amber-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 text-amber-400" />
                    <span>Wanatudai</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Jina <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder={
                    formType === 'WE_DEMAND'
                      ? 'Mfano: Juma, Mama Amina...'
                      : 'Mfano: ABC Supplier...'
                  }
                  value={formName}
                  onChange={e => setFormName(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* Beem Sender Selector — WE_DEMAND only */}
              {formType === 'WE_DEMAND' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Sender wa Beem (Kwa Vikumbusho) <span className="text-rose-400">*</span>
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {BEEM_SENDERS.map(name => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setFormSender(name)}
                        className={`py-2 px-2 rounded-lg border text-[10px] font-semibold transition text-center ${
                          formSender === name
                            ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:bg-slate-900'
                        }`}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                    <Info className="w-3 h-3" /> Jina hili litaonekana kwa mteja anayepokea ujumbe.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Bidhaa / Maelezo
                </label>
                <input
                  type="text"
                  placeholder="Mfano: Daftari, Simenti..."
                  value={formProduct}
                  onChange={e => setFormProduct(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Jumla ya Deni (TSh) <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    placeholder="10,000"
                    value={formAmount}
                    onChange={e => setFormAmount(formatPriceInput(e.target.value))}
                    className="w-full bg-slate-950 text-sm font-mono font-bold text-emerald-400 px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Siku ya Kulipa
                  </label>
                  <input
                    type="date"
                    value={formDueDate}
                    onChange={e => setFormDueDate(e.target.value)}
                    className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Namba ya Simu
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="0712345678"
                  value={formContact}
                  onChange={e => setFormContact(e.target.value)}
                  className="w-full bg-slate-950 text-xs font-mono text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                />
                {formType === 'WE_DEMAND' && (
                  <p className="text-[10px] text-slate-500 mt-1">
                    Namba hii itatumika kutuma vikumbusho vya malipo.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Maelezo ya Ziada (Hiari)
                </label>
                <textarea
                  rows={2}
                  placeholder="Maelezo mengine..."
                  value={formNotes}
                  onChange={e => setFormNotes(e.target.value)}
                  className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500 resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-4 py-2.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  Ghairi
                </button>
                <button
                  type="submit"
                  className={`px-5 py-2.5 rounded-lg text-white text-xs font-semibold shadow-sm transition ${
                    formType === 'WE_DEMAND'
                      ? 'bg-emerald-600 hover:bg-emerald-500'
                      : 'bg-amber-600 hover:bg-amber-500'
                  }`}
                >
                  {editingDebt ? 'Hifadhi' : 'Hifadhi Deni'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ===== PAYMENT MODAL ===== */}
      {payingDebt && (() => {
        const totalDebt = payingDebt.amount;
        const currentPaid = payingDebt.paidAmount || (payingDebt.status === 'PAID' ? totalDebt : 0);
        const currentRemaining =
          payingDebt.remainingAmount !== undefined
            ? payingDebt.remainingAmount
            : Math.max(0, totalDebt - currentPaid);
        const typedPayAmt = parsePriceInput(paymentAmountInput) || 0;
        const calculatedRemainder = Math.max(0, currentRemaining - typedPayAmt);
        const isPayingFull = calculatedRemainder <= 0 && typedPayAmt >= currentRemaining;

        return (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs sm:p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-700 rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-150 my-auto max-h-[95vh] overflow-y-auto">
              <div
                className={`p-4 border-b flex items-center justify-between sticky top-0 z-10 ${
                  payingDebt.type === 'WE_DEMAND'
                    ? 'bg-emerald-950/60 border-emerald-800/60 text-emerald-300'
                    : 'bg-amber-950/60 border-amber-800/60 text-amber-300'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="p-1.5 rounded-lg bg-black/40 shrink-0">
                    <DollarSign className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-xs text-white truncate">
                      {payingDebt.type === 'WE_DEMAND' ? 'Pokea Malipo' : 'Lipa Deni'}
                    </h3>
                    <p className="text-[10px] text-slate-300">Kiasi chote au sehemu</p>
                  </div>
                </div>
                <button
                  onClick={() => setPayingDebt(null)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleConfirmPayment} className="p-4 space-y-4 text-xs">
                <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-2">
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 text-[11px]">Jina:</span>
                    <span className="font-bold text-white text-sm truncate max-w-[60%]">
                      {payingDebt.debtorName}
                    </span>
                  </div>
                  {payingDebt.productDescription && (
                    <div className="flex justify-between items-center">
                      <span className="text-slate-400 text-[11px]">Bidhaa:</span>
                      <span className="text-slate-300 text-xs truncate max-w-[60%]">
                        {payingDebt.productDescription}
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800/80 text-center">
                    <div className="p-2 rounded bg-slate-900 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Jumla</div>
                      <div className="font-mono font-bold text-white text-[11px] mt-0.5 truncate">
                        {formatCurrency(totalDebt, settings.currencySymbol)}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-slate-900 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Zilizolipwa</div>
                      <div className="font-mono font-bold text-emerald-400 text-[11px] mt-0.5 truncate">
                        {formatCurrency(currentPaid, settings.currencySymbol)}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-slate-900 border border-emerald-500/30">
                      <div className="text-[9px] text-amber-400 uppercase font-semibold">Baki</div>
                      <div className="font-mono font-extrabold text-amber-300 text-xs mt-0.5 truncate">
                        {formatCurrency(currentRemaining, settings.currencySymbol)}
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
                    <label className="block text-xs font-bold text-slate-200">
                      Kiasi Kinacholipwa *
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setPaymentAmountInput(formatPriceInput(currentRemaining.toString()))
                        }
                        className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10px] font-bold border border-emerald-500/40"
                      >
                        Lipa Yote
                      </button>
                      {currentRemaining > 100 && (
                        <button
                          type="button"
                          onClick={() =>
                            setPaymentAmountInput(
                              formatPriceInput(Math.floor(currentRemaining / 2).toString())
                            )
                          }
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-semibold"
                        >
                          50%
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="relative">
                    <span className="absolute left-3.5 top-2.5 font-mono font-bold text-emerald-400 text-sm">
                      {settings.currencySymbol}
                    </span>
                    <input
                      type="text"
                      required
                      inputMode="decimal"
                      placeholder="Weka kiasi..."
                      value={paymentAmountInput}
                      onChange={e => setPaymentAmountInput(formatPriceInput(e.target.value))}
                      className="w-full bg-slate-950 text-base font-mono font-extrabold text-white pl-12 pr-3 py-2.5 rounded-xl border-2 border-emerald-500/50 focus:outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>

                <div
                  className={`p-3 rounded-xl border flex items-center justify-between ${
                    isPayingFull
                      ? 'bg-emerald-950/40 border-emerald-600/40'
                      : 'bg-blue-950/40 border-blue-600/40'
                  }`}
                >
                  <div>
                    <span className="text-[10px] block text-slate-400">Salio baada ya malipo:</span>
                    <span className="font-mono text-sm font-extrabold text-white">
                      {formatCurrency(calculatedRemainder, settings.currencySymbol)}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-1 rounded-full text-[9px] font-bold uppercase ${
                      isPayingFull
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                        : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                    }`}
                  >
                    {isPayingFull ? 'Kamili' : 'Sehemu'}
                  </span>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Njia ya Malipo
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={e => setPaymentMethod(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="CASH">Taslimu (Cash)</option>
                      <option value="MOBILE_MONEY">Simu (M-Pesa / Tigo / Airtel)</option>
                      <option value="BANK">Benki</option>
                      <option value="OTHER">Nyingine</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Tarehe ya Malipo
                    </label>
                    <input
                      type="date"
                      value={paymentDate}
                      onChange={e => setPaymentDate(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Maelezo (Hiari)
                    </label>
                    <input
                      type="text"
                      placeholder="Mfano: Awamu ya kwanza..."
                      value={paymentNote}
                      onChange={e => setPaymentNote(e.target.value)}
                      className="w-full bg-slate-950 text-xs text-white px-3 py-2.5 rounded-lg border border-slate-800 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                {payingDebt.payments && payingDebt.payments.length > 0 && (
                  <div className="pt-2 border-t border-slate-800">
                    <div className="text-[10px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1">
                      <History className="w-3 h-3 text-blue-400" />
                      <span>Awamu zilizolipwa kabla:</span>
                    </div>
                    <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
                      {payingDebt.payments.map((p, idx) => (
                        <div
                          key={p.id || idx}
                          className="flex justify-between items-center p-1.5 rounded bg-slate-950 border border-slate-800 text-[10px]"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-mono text-slate-400">{p.paymentDate}</span>
                            <span className="text-slate-500 ml-1">({p.paymentMethod})</span>
                          </div>
                          <span className="font-mono font-bold text-emerald-400 shrink-0 ml-2">
                            +{formatCurrency(p.amount, settings.currencySymbol)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setPayingDebt(null)}
                    className="px-4 py-2.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  >
                    Ghairi
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md transition flex items-center gap-2"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Hifadhi ({formatCurrency(typedPayAmt || 0, settings.currencySymbol)})</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* ===== PAYMENT HISTORY MODAL ===== */}
      {viewingHistoryDebt && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs sm:p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700 rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 max-h-[95vh] overflow-y-auto">
            <div className="p-4 bg-slate-850 border-b border-slate-800 flex items-center justify-between sticky top-0 z-10">
              <div className="flex items-center gap-2 text-blue-400 font-bold text-sm min-w-0">
                <History className="w-5 h-5 shrink-0" />
                <span className="truncate">Historia: {viewingHistoryDebt.debtorName}</span>
              </div>
              <button
                onClick={() => setViewingHistoryDebt(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[10px] text-slate-400">Jumla</div>
                  <div className="text-xs font-bold font-mono text-white mt-0.5 truncate">
                    {formatCurrency(viewingHistoryDebt.amount, settings.currencySymbol)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Zilizolipwa</div>
                  <div className="text-xs font-bold font-mono text-emerald-400 mt-0.5 truncate">
                    {formatCurrency(viewingHistoryDebt.paidAmount || 0, settings.currencySymbol)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400">Baki</div>
                  <div className="text-xs font-bold font-mono text-amber-400 mt-0.5 truncate">
                    {formatCurrency(
                      viewingHistoryDebt.remainingAmount !== undefined
                        ? viewingHistoryDebt.remainingAmount
                        : viewingHistoryDebt.status === 'PAID'
                        ? 0
                        : viewingHistoryDebt.amount,
                      settings.currencySymbol
                    )}
                  </div>
                </div>
              </div>
              <div>
                <h4 className="font-bold text-slate-300 mb-2 text-xs">Awamu za Malipo</h4>
                {!viewingHistoryDebt.payments || viewingHistoryDebt.payments.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 bg-slate-950 rounded-lg border border-slate-800 text-xs">
                    Hakuna malipo yaliyorekodiwa bado.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {viewingHistoryDebt.payments.map((payment, idx) => (
                      <div
                        key={payment.id || idx}
                        className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[11px] text-slate-400">
                            {payment.paymentDate}
                          </span>
                          <span className="font-mono font-bold text-emerald-400 text-sm">
                            +{formatCurrency(payment.amount, settings.currencySymbol)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-slate-500">
                          <span>Njia: {payment.paymentMethod}</span>
                          <span>
                            Baki:{' '}
                            {payment.remainingAfter !== undefined
                              ? formatCurrency(payment.remainingAfter, settings.currencySymbol)
                              : '—'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          Mpokeaji: {payment.paidByName || 'Cashier'}
                        </div>
                        {payment.notes && (
                          <div className="text-[10px] text-slate-400 italic pt-1 border-t border-slate-800/80">
                            {payment.notes}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex justify-end pt-2">
                <button
                  onClick={() => setViewingHistoryDebt(null)}
                  className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition"
                >
                  Funga
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== DELETE MODAL (Admin only) ===== */}
      {deletingDebt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5">
              <div className="flex items-center gap-3 mb-3 text-rose-400">
                <AlertTriangle className="w-6 h-6 shrink-0" />
                <h3 className="font-bold text-sm text-white">
                  Futa Deni la &quot;{deletingDebt.debtorName}&quot;?
                </h3>
              </div>
              <p className="text-xs text-slate-300 mb-4">
                Una uhakika unataka kufuta rekodi hii ya deni la{' '}
                {formatCurrency(deletingDebt.amount, settings.currencySymbol)} (
                {deletingDebt.productDescription || 'bidhaa'})?
                <br />
                <br />
                <strong className="text-rose-400">Onyo:</strong> Ufutaji huu hauwezi kutenduliwa.
              </p>
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setDeletingDebt(null)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  Ghairi
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm transition"
                >
                  Futa Deni
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
