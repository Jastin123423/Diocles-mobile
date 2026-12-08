import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Info,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  SMS_PART_TIERS,
  addSmsCreditsAsync,
  syncSmsQuotaFromServer,
  useSmsQuota,
} from '../../services/smsQuotaService';
import { formatDateTime } from '../../utils/formatters';

interface SmsQuotaPanelProps {
  variant?: 'full' | 'compact';
  className?: string;
  /** Optional external trigger counter to open the Add Messages dialog from a parent action */
  openAddTrigger?: number;
}

const QUICK_AMOUNTS = [50, 100, 250, 500, 1000];

const SOURCE_LABELS: Record<string, string> = {
  BULK_PROJECT: 'Project Broadcast',
  DEBT_MANUAL: 'Debt Reminder',
  DEBT_AUTO: 'Auto-Notify',
};

export const SmsQuotaPanel: React.FC<SmsQuotaPanelProps> = ({
  variant = 'full',
  className = '',
  openAddTrigger,
}) => {
  const { currentUser, addToast } = useApp();
  const quota = useSmsQuota();

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSyncingBalance, setIsSyncingBalance] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [detailsTab, setDetailsTab] = useState<'usage' | 'topups' | 'rules'>('rules');

  useEffect(() => {
    syncSmsQuotaFromServer();
  }, []);

  useEffect(() => {
    if (openAddTrigger && openAddTrigger > 0) {
      setAmountInput('');
      setNoteInput('');
      setIsAddModalOpen(true);
    }
  }, [openAddTrigger]);

  const handleRefreshBalance = async () => {
    if (isSyncingBalance) return;
    setIsSyncingBalance(true);
    try {
      const updated = await syncSmsQuotaFromServer();
      if (updated) {
        addToast({
          type: 'success',
          title: 'SMS balance synced',
          description: `${updated.remaining.toLocaleString()} SMS remaining.`,
        });
      }
    } finally {
      setIsSyncingBalance(false);
    }
  };

  const isExhausted = quota.remaining <= 0;
  const isLow = quota.remaining > 0 && quota.remaining <= 20;
  const remainingPct =
    quota.totalAdded > 0
      ? Math.min(100, Math.max(0, Math.round((quota.remaining / quota.totalAdded) * 100)))
      : 0;

  const parsedAmount = Math.floor(Number(amountInput));
  const isValidAmount = Number.isFinite(parsedAmount) && parsedAmount > 0;

  const openAddModal = () => {
    setAmountInput('');
    setNoteInput('');
    setIsAddModalOpen(true);
  };

  const handleConfirmAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!isValidAmount) {
      addToast({
        type: 'error',
        title: 'Enter a valid number of messages',
        description: 'Type a number greater than 0 (for example, 100).',
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const { quota: updated, syncedToCloud, warning } = await addSmsCreditsAsync(parsedAmount, {
        userId: currentUser?.id,
        userName: currentUser?.name,
        note: noteInput,
      });
      addToast({
        type: syncedToCloud ? 'success' : 'info',
        title: `${parsedAmount.toLocaleString()} messages added`,
        description: syncedToCloud
          ? `Synced across devices — remaining balance is ${updated.remaining.toLocaleString()} SMS.`
          : warning || `Remaining balance is now ${updated.remaining.toLocaleString()} SMS.`,
      });
      setIsAddModalOpen(false);
      setAmountInput('');
      setNoteInput('');
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Could not add messages',
        description: err?.message || 'Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderAddModal = () => {
    if (!isAddModalOpen) return null;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-sms-modal-title"
      >
        <div className="bg-slate-900 border border-slate-800 rounded-xl w-full max-w-md overflow-hidden shadow-2xl">
          <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 id="add-sms-modal-title" className="text-sm font-bold text-white">
                Add SMS Messages
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Top up your messaging balance across Projects &amp; Debt reminders.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAddModalOpen(false)}
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition shrink-0"
              aria-label="Close add messages dialog"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleConfirmAdd} className="p-5 space-y-4">
            {/* Current balance summary line */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80 text-xs tabular-nums">
              <span className="text-slate-400">
                Current Remaining:{' '}
                <strong
                  className={
                    isExhausted
                      ? 'text-rose-400'
                      : isLow
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  }
                >
                  {quota.remaining.toLocaleString()} SMS
                </strong>
              </span>
              <span className="text-slate-400">
                Used:{' '}
                <strong className="text-slate-200">{quota.totalUsed.toLocaleString()}</strong>
              </span>
            </div>

            {/* Number of messages input */}
            <div>
              <label
                htmlFor="sms-credits-input"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Number of Messages to Add
              </label>
              <input
                id="sms-credits-input"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                autoFocus
                required
                value={amountInput}
                onChange={e => setAmountInput(e.target.value)}
                placeholder="e.g. 100"
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-base font-semibold text-white placeholder-slate-500 tabular-nums focus:outline-none focus:border-emerald-500 transition"
              />

              {/* Quick pick amounts */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {QUICK_AMOUNTS.map(qty => (
                  <button
                    key={qty}
                    type="button"
                    onClick={() => setAmountInput(String(qty))}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold tabular-nums whitespace-nowrap transition ${
                      parsedAmount === qty
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                        : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    +{qty.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            {/* Optional note */}
            <div>
              <label
                htmlFor="sms-credits-note"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                Reference Note <span className="text-slate-500 font-normal">(optional)</span>
              </label>
              <input
                id="sms-credits-note"
                type="text"
                maxLength={80}
                value={noteInput}
                onChange={e => setNoteInput(e.target.value)}
                placeholder="e.g. Beem monthly bundle"
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition"
              />
            </div>

            {/* Live balance preview */}
            <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs tabular-nums">
              <span className="text-slate-400">New Remaining Balance</span>
              <span className="text-sm font-bold text-emerald-400">
                {(quota.remaining + (isValidAmount ? parsedAmount : 0)).toLocaleString()} SMS
              </span>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold whitespace-nowrap transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isValidAmount || isSubmitting}
                className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-40"
              >
                {isSubmitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>
                  {isSubmitting
                    ? 'Saving...'
                    : isValidAmount
                    ? `Add ${parsedAmount.toLocaleString()} Messages`
                    : 'Add Messages'}
                </span>
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  };

  // ─────────────────────────────────────────────────────────────
  // COMPACT VARIANT (Debt Management & Message Composer)
  // ─────────────────────────────────────────────────────────────
  if (variant === 'compact') {
    return (
      <>
        <div
          className={`rounded-lg border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5 ${
            isExhausted
              ? 'bg-rose-950/25 border-rose-500/40'
              : isLow
              ? 'bg-amber-950/20 border-amber-500/35'
              : 'bg-slate-900/70 border-slate-800'
          } ${className}`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums min-w-0">
            <div className="inline-flex items-center gap-1.5 font-semibold">
              {isExhausted ? (
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : (
                <MessageSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span className="text-slate-400 font-normal">Remaining:</span>
              <span
                className={
                  isExhausted
                    ? 'text-rose-400 font-bold'
                    : isLow
                    ? 'text-amber-300 font-bold'
                    : 'text-emerald-400 font-bold'
                }
              >
                {quota.remaining.toLocaleString()} SMS
              </span>
            </div>

            <span className="text-slate-700" aria-hidden="true">
              ·
            </span>

            <span className="text-slate-400">
              Used: <strong className="text-slate-200">{quota.totalUsed.toLocaleString()}</strong>
            </span>

            {isExhausted && (
              <>
                <span className="text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-rose-300 font-semibold">
                  All system SMS paused until topped up
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={openAddModal}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Messages</span>
          </button>
        </div>

        {renderAddModal()}
      </>
    );
  }

  // ─────────────────────────────────────────────────────────────
  // FULL VARIANT (Projects & Messaging Dashboard Header Area)
  // ─────────────────────────────────────────────────────────────
  return (
    <>
      <section
        aria-label="SMS Messages Balance"
        className={`rounded-xl border ${
          isExhausted
            ? 'bg-slate-900/90 border-rose-500/40'
            : 'bg-slate-900/70 border-slate-800'
        } ${className}`}
      >
        {/* Top Row: Title + Status + Primary Action */}
        <div className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h2 className="text-sm font-bold text-white">SMS Balance</h2>
              <span className="text-slate-600" aria-hidden="true">
                ·
              </span>
              {isExhausted ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Paused (0 Remaining)</span>
                </span>
              ) : isLow ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Low Balance</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Active</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Counts multi-part SMS across Projects &amp; Debt reminders. Failed messages are never counted.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshBalance}
              disabled={isSyncingBalance}
              className="p-2 rounded-lg bg-slate-800/80 hover:bg-slate-800 text-slate-300 hover:text-white transition disabled:opacity-50"
              title="Refresh SMS balance from database"
              aria-label="Refresh SMS balance"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingBalance ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowDetails(prev => !prev)}
              className="px-3 py-2 rounded-lg bg-slate-800/80 hover:bg-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <History className="w-3.5 h-3.5 text-slate-400" />
              <span>{showDetails ? 'Hide Details' : 'Usage & Rules'}</span>
              {showDetails ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>
            <button
              type="button"
              onClick={openAddModal}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
            >
              <Plus className="w-4 h-4" />
              <span>Add Messages</span>
            </button>
          </div>
        </div>

        {/* Metrics Strip (Hairline-divided flat columns — zero nested cards) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-slate-800/90 divide-y sm:divide-y-0 divide-x divide-slate-800/80">
          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-400">Remaining Messages</div>
            <div
              className={`mt-1 text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                isExhausted
                  ? 'text-rose-400'
                  : isLow
                  ? 'text-amber-300'
                  : 'text-emerald-400'
              }`}
            >
              {quota.remaining.toLocaleString()}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-400">Messages Used</div>
            <div className="mt-1 text-xl sm:text-2xl font-bold text-white tabular-nums tracking-tight">
              {quota.totalUsed.toLocaleString()}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-400">Total Added</div>
            <div className="mt-1 text-xl sm:text-2xl font-bold text-slate-200 tabular-nums tracking-tight">
              {quota.totalAdded.toLocaleString()}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[11px] text-slate-400">Failed (Not Counted)</div>
            <div className="mt-1 text-xl sm:text-2xl font-bold text-slate-300 tabular-nums tracking-tight">
              {quota.failedNotCounted.toLocaleString()}
            </div>
          </div>
        </div>

        {/* Thin Remaining Progress Bar */}
        <div className="px-4 py-2.5 border-t border-slate-800/80 flex items-center gap-3">
          <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                isExhausted
                  ? 'bg-rose-500'
                  : isLow
                  ? 'bg-amber-400'
                  : 'bg-emerald-500'
              }`}
              style={{ width: `${remainingPct}%` }}
            />
          </div>
          <span className="text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
            {quota.totalAdded > 0
              ? `${remainingPct}% remaining`
              : 'Add messages to start sending'}
          </span>
        </div>

        {/* Exhausted Stop Banner */}
        {isExhausted && (
          <div className="px-4 py-3 border-t border-rose-500/30 bg-rose-950/20 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="flex items-start gap-2 text-rose-200 min-w-0">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>
                All SMS sending across the system (Projects broadcasts, Debt reminders &amp;
                Auto-Notify) is stopped at <strong className="text-white">0</strong>. Click{' '}
                <strong className="text-white">Add Messages</strong> to resume.
              </span>
            </div>
          </div>
        )}

        {/* Collapsible Usage History, Top-Ups & SMS Character Counting Guide */}
        {showDetails && (
          <div className="border-t border-slate-800 px-4 py-3.5 space-y-3 bg-slate-950/40">
            {/* Segmented Control Tabs */}
            <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg w-fit">
              <button
                type="button"
                onClick={() => setDetailsTab('rules')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition ${
                  detailsTab === 'rules'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                SMS Counting Rules
              </button>
              <button
                type="button"
                onClick={() => setDetailsTab('usage')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap tabular-nums transition ${
                  detailsTab === 'usage'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Usage ({quota.recentUsage.length})
              </button>
              <button
                type="button"
                onClick={() => setDetailsTab('topups')}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap tabular-nums transition ${
                  detailsTab === 'topups'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Top-Ups ({quota.topUps.length})
              </button>
            </div>

            {detailsTab === 'rules' && (
              <div className="space-y-2.5 text-xs">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                  {SMS_PART_TIERS.map(tier => (
                    <div
                      key={tier.parts}
                      className="px-3 py-2 rounded-lg bg-slate-900/80 border border-slate-800"
                    >
                      <div className="text-slate-400 text-[11px]">{tier.label}</div>
                      <div className="text-white font-semibold mt-0.5">
                        {tier.parts} SMS {tier.parts === 1 ? 'part' : 'parts'}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex items-start gap-2 text-[11px] text-slate-400">
                  <Info className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    Messages above 612 characters count in blocks of 153 characters per part.
                    When sending to multiple recipients, the system sums exact delivered SMS parts
                    per recipient (accounting for <code className="font-mono text-slate-300">{'{name}'}</code>)
                    and never deducts failed deliveries.
                  </span>
                </div>
              </div>
            )}

            {detailsTab === 'usage' && (
              <div>
                {quota.recentUsage.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">
                    No SMS dispatches recorded yet.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
                    {quota.recentUsage.map(entry => (
                      <div
                        key={entry.id}
                        className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-200 truncate">
                            {entry.label}
                          </div>
                          <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2">
                            <span>{SOURCE_LABELS[entry.source] || entry.source}</span>
                            <span className="text-slate-600">·</span>
                            <span>{formatDateTime(entry.createdAt)}</span>
                            <span className="text-slate-600">·</span>
                            <span>
                              {entry.recipientsSent} sent
                              {entry.recipientsFailed > 0
                                ? `, ${entry.recipientsFailed} failed (not counted)`
                                : ''}
                            </span>
                          </div>
                        </div>
                        <div className="font-mono font-semibold shrink-0">
                          {entry.units > 0 ? (
                            <span className="text-rose-300">-{entry.units} SMS</span>
                          ) : (
                            <span className="text-slate-500">0 SMS</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {detailsTab === 'topups' && (
              <div>
                {quota.topUps.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3">
                    No top-ups yet. Click Add Messages to add your first SMS bundle.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-800/70 max-h-56 overflow-y-auto">
                    {quota.topUps.map(item => (
                      <div
                        key={item.id}
                        className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-200 truncate">
                            {item.note || 'SMS Credits Added'}
                          </div>
                          <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2">
                            <span>{formatDateTime(item.addedAt)}</span>
                            {item.addedByName && (
                              <>
                                <span className="text-slate-600">·</span>
                                <span>by {item.addedByName}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="font-mono font-semibold text-emerald-400 shrink-0">
                          +{item.amount.toLocaleString()} SMS
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {renderAddModal()}
    </>
  );
};

interface SmsBalancePageProps {
  onBack: () => void;
  autoOpenAdd?: boolean;
}

export const SmsBalancePage: React.FC<SmsBalancePageProps> = ({ onBack, autoOpenAdd = false }) => {
  const { currentUser, addToast } = useApp();
  const quota = useSmsQuota();

  const [isAddModalOpen, setIsAddModalOpen] = useState(autoOpenAdd);
  const [amountInput, setAmountInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSyncingBalance, setIsSyncingBalance] = useState(false);
  const [historyTab, setHistoryTab] = useState<'usage' | 'topups'>('usage');

  useEffect(() => {
    syncSmsQuotaFromServer();
  }, []);

  useEffect(() => {
    if (autoOpenAdd) {
      setAmountInput('');
      setNoteInput('');
      setIsAddModalOpen(true);
    }
  }, [autoOpenAdd]);

  const isExhausted = quota.remaining <= 0;
  const isLow = quota.remaining > 0 && quota.remaining <= 20;
  const remainingPct =
    quota.totalAdded > 0
      ? Math.min(100, Math.max(0, Math.round((quota.remaining / quota.totalAdded) * 100)))
      : 0;

  const parsedAmount = Math.floor(Number(amountInput));
  const isValidAmount = Number.isFinite(parsedAmount) && parsedAmount > 0;

  const openAddModal = () => {
    setAmountInput('');
    setNoteInput('');
    setIsAddModalOpen(true);
  };

  const handleRefreshBalance = async () => {
    if (isSyncingBalance) return;
    setIsSyncingBalance(true);
    try {
      const updated = await syncSmsQuotaFromServer();
      if (updated) {
        addToast({
          type: 'success',
          title: 'SMS balance synced',
          description: `${updated.remaining.toLocaleString()} SMS remaining.`,
        });
      }
    } finally {
      setIsSyncingBalance(false);
    }
  };

  const handleConfirmAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!isValidAmount) {
      addToast({
        type: 'error',
        title: 'Enter a valid number of messages',
        description: 'Type a number greater than 0 (for example, 100).',
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const { quota: updated, syncedToCloud, warning } = await addSmsCreditsAsync(parsedAmount, {
        userId: currentUser?.id,
        userName: currentUser?.name,
        note: noteInput,
      });
      addToast({
        type: syncedToCloud ? 'success' : 'info',
        title: `${parsedAmount.toLocaleString()} messages added`,
        description: syncedToCloud
          ? `Synced across devices — remaining balance is ${updated.remaining.toLocaleString()} SMS.`
          : warning || `Remaining balance is now ${updated.remaining.toLocaleString()} SMS.`,
      });
      setIsAddModalOpen(false);
      setAmountInput('');
      setNoteInput('');
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Could not add messages',
        description: err?.message || 'Please try again.',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 text-slate-100">
      {/* Full-Screen Top Header */}
      <header className="px-3.5 sm:px-5 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-2 rounded-lg hover:bg-slate-800 text-slate-200 transition shrink-0"
            title="Back to Projects & Messaging"
            aria-label="Back to Projects & Messaging"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <span>Projects &amp; Messaging</span>
              <span className="text-slate-600">/</span>
              <span className="text-slate-300 truncate">SMS Balance</span>
            </div>
            <h1 className="text-sm sm:text-base font-bold text-white truncate">SMS Balance</h1>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRefreshBalance}
            disabled={isSyncingBalance}
            className="p-2 sm:px-3 sm:py-2 rounded-lg hover:bg-slate-800 text-slate-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-50"
            title="Refresh SMS balance from database"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingBalance ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition"
          >
            <Plus className="w-4 h-4" />
            <span>Add Messages</span>
          </button>
        </div>
      </header>

      {/* Full-Screen Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 pb-24 lg:pb-8">
        <div className="max-w-4xl mx-auto space-y-6">
          {/* Primary Balance Summary */}
          <section
            aria-label="SMS Balance Summary"
            className={`rounded-xl border ${
              isExhausted
                ? 'bg-slate-900/90 border-rose-500/40'
                : 'bg-slate-900/70 border-slate-800'
            }`}
          >
            <div className="px-4 sm:px-5 py-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Wallet className="w-4 h-4 text-emerald-400 shrink-0" />
                  <h2 className="text-sm font-bold text-white">System-Wide SMS Credits</h2>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  {isExhausted ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-400">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Paused (0 Remaining)</span>
                    </span>
                  ) : isLow ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-400">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Low Balance</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Active</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">
                  Shared across Projects broadcasts, Debt reminders, and Auto-Notify. Failed deliveries are never deducted.
                </p>
              </div>
            </div>

            {/* 4-Column Flat Metric Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-slate-800/90 divide-y sm:divide-y-0 divide-x divide-slate-800/80">
              <div className="px-4 sm:px-5 py-4">
                <div className="text-xs text-slate-400">Remaining Messages</div>
                <div
                  className={`mt-1.5 text-2xl sm:text-3xl font-bold tabular-nums tracking-tight ${
                    isExhausted
                      ? 'text-rose-400'
                      : isLow
                      ? 'text-amber-300'
                      : 'text-emerald-400'
                  }`}
                >
                  {quota.remaining.toLocaleString()}
                </div>
              </div>

              <div className="px-4 sm:px-5 py-4">
                <div className="text-xs text-slate-400">Messages Used</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold text-white tabular-nums tracking-tight">
                  {quota.totalUsed.toLocaleString()}
                </div>
              </div>

              <div className="px-4 sm:px-5 py-4">
                <div className="text-xs text-slate-400">Total Added</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold text-slate-200 tabular-nums tracking-tight">
                  {quota.totalAdded.toLocaleString()}
                </div>
              </div>

              <div className="px-4 sm:px-5 py-4">
                <div className="text-xs text-slate-400">Failed (Not Counted)</div>
                <div className="mt-1.5 text-2xl sm:text-3xl font-bold text-slate-300 tabular-nums tracking-tight">
                  {quota.failedNotCounted.toLocaleString()}
                </div>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="px-4 sm:px-5 py-3 border-t border-slate-800/80 flex items-center gap-3">
              <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isExhausted
                      ? 'bg-rose-500'
                      : isLow
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                  }`}
                  style={{ width: `${remainingPct}%` }}
                />
              </div>
              <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                {quota.totalAdded > 0
                  ? `${remainingPct}% remaining`
                  : 'Add messages to start sending'}
              </span>
            </div>

            {/* Paused at 0 Alert */}
            {isExhausted && (
              <div className="px-4 sm:px-5 py-3.5 border-t border-rose-500/30 bg-rose-950/20 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2 text-rose-200 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>
                    All SMS sending across the system is paused at{' '}
                    <strong className="text-white">0</strong>. Add messages to resume sending.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={openAddModal}
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Messages</span>
                </button>
              </div>
            )}
          </section>

          {/* SMS Counting Rules */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                SMS Part Counting Rules
              </h2>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 rounded-xl border border-slate-800 bg-slate-900/50 divide-y sm:divide-y-0 divide-x divide-slate-800/80 tabular-nums">
              {SMS_PART_TIERS.map(tier => (
                <div key={tier.parts} className="px-4 py-3">
                  <div className="text-xs text-slate-400">{tier.label}</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    {tier.parts} SMS {tier.parts === 1 ? 'part' : 'parts'}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-start gap-2 text-xs text-slate-400">
              <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <span>
                Messages above 612 characters count in blocks of 153 characters per part. When
                sending to multiple recipients, the system sums exact delivered SMS parts per
                recipient (accounting for{' '}
                <code className="font-mono text-slate-300">{'{name}'}</code>) and never deducts
                failed deliveries.
              </span>
            </div>
          </section>

          {/* Activity Ledger: Usage & Top-Up History */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setHistoryTab('usage')}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap tabular-nums transition ${
                    historyTab === 'usage'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Usage History ({quota.recentUsage.length})
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryTab('topups')}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap tabular-nums transition ${
                    historyTab === 'topups'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Top-Up History ({quota.topUps.length})
                </button>
              </div>
              {quota.updatedAt && (
                <span className="text-[11px] text-slate-500 tabular-nums">
                  Last updated {formatDateTime(quota.updatedAt)}
                </span>
              )}
            </div>

            {historyTab === 'usage' && (
              <div>
                {quota.recentUsage.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                    No SMS dispatches recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80 border-b border-slate-800/80">
                    {quota.recentUsage.map(entry => (
                      <div
                        key={entry.id}
                        className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-slate-100 truncate">
                            {entry.label}
                          </div>
                          <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2">
                            <span>{SOURCE_LABELS[entry.source] || entry.source}</span>
                            <span className="text-slate-600">·</span>
                            <span>{formatDateTime(entry.createdAt)}</span>
                            <span className="text-slate-600">·</span>
                            <span>
                              {entry.recipientsSent} sent
                              {entry.recipientsFailed > 0
                                ? `, ${entry.recipientsFailed} failed (not counted)`
                                : ''}
                            </span>
                          </div>
                        </div>
                        <div className="font-mono font-semibold shrink-0">
                          {entry.units > 0 ? (
                            <span className="text-rose-300">-{entry.units} SMS</span>
                          ) : (
                            <span className="text-slate-500">0 SMS</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {historyTab === 'topups' && (
              <div>
                {quota.topUps.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                    No top-ups yet. Click Add Messages to add your first SMS bundle.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80 border-b border-slate-800/80">
                    {quota.topUps.map(item => (
                      <div
                        key={item.id}
                        className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-semibold text-slate-100 truncate">
                            {item.note || 'SMS Credits Added'}
                          </div>
                          <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2">
                            <span>{formatDateTime(item.addedAt)}</span>
                            {item.addedByName && (
                              <>
                                <span className="text-slate-600">·</span>
                                <span>by {item.addedByName}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="font-mono font-semibold text-emerald-400 shrink-0">
                          +{item.amount.toLocaleString()} SMS
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Add Messages Modal */}
      {isAddModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-sms-page-modal-title"
        >
          <div className="bg-slate-900 border border-slate-800 rounded-xl w-full max-w-md overflow-hidden shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 id="add-sms-page-modal-title" className="text-sm font-bold text-white">
                  Add SMS Messages
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Top up your messaging balance across Projects &amp; Debt reminders.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition shrink-0"
                aria-label="Close add messages dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmAdd} className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80 text-xs tabular-nums">
                <span className="text-slate-400">
                  Current Remaining:{' '}
                  <strong
                    className={
                      isExhausted
                        ? 'text-rose-400'
                        : isLow
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                    }
                  >
                    {quota.remaining.toLocaleString()} SMS
                  </strong>
                </span>
                <span className="text-slate-400">
                  Used:{' '}
                  <strong className="text-slate-200">{quota.totalUsed.toLocaleString()}</strong>
                </span>
              </div>

              <div>
                <label
                  htmlFor="sms-page-credits-input"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Number of Messages to Add
                </label>
                <input
                  id="sms-page-credits-input"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  autoFocus
                  required
                  value={amountInput}
                  onChange={e => setAmountInput(e.target.value)}
                  placeholder="e.g. 100"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-base font-semibold text-white placeholder-slate-500 tabular-nums focus:outline-none focus:border-emerald-500 transition"
                />

                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {QUICK_AMOUNTS.map(qty => (
                    <button
                      key={qty}
                      type="button"
                      onClick={() => setAmountInput(String(qty))}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold tabular-nums whitespace-nowrap transition ${
                        parsedAmount === qty
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      +{qty.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="sms-page-credits-note"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Reference Note <span className="text-slate-500 font-normal">(optional)</span>
                </label>
                <input
                  id="sms-page-credits-note"
                  type="text"
                  maxLength={80}
                  value={noteInput}
                  onChange={e => setNoteInput(e.target.value)}
                  placeholder="e.g. Beem monthly bundle"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 transition"
                />
              </div>

              <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs tabular-nums">
                <span className="text-slate-400">New Remaining Balance</span>
                <span className="text-sm font-bold text-emerald-400">
                  {(quota.remaining + (isValidAmount ? parsedAmount : 0)).toLocaleString()} SMS
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold whitespace-nowrap transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!isValidAmount || isSubmitting}
                  className="px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition disabled:opacity-40"
                >
                  {isSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isSubmitting
                      ? 'Saving...'
                      : isValidAmount
                      ? `Add ${parsedAmount.toLocaleString()} Messages`
                      : 'Add Messages'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

