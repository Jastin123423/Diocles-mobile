import { db } from '../db/storage';
import {
  BEEM_SENDERS,
  BeemSender,
  DebtAutoNotifyFrequency,
  DebtAutoNotifySettings,
  DebtRecord,
  DebtReminderLog,
  User,
} from '../types';
import { generateUUID } from '../utils/crypto';
import { toEATYMD } from '../utils/formatters';
import { buildReminderMessage, normalizePhone, sendDebtReminder } from './beemService';
import { DebtService } from './debtService';
import { calculateSmsParts, checkSmsQuota, getSmsQuotaState } from './smsQuotaService';

const STORAGE_KEY = 'diocres_debt_auto_notify_settings';
const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // Africa/Dar_es_Salaam (UTC+3, no DST)
const MORNING_START_HOUR_EAT = 7; // 7:00 AM EAT
const TWICE_DAILY_MIN_GAP_MS = 9 * 60 * 60 * 1000; // 9 hours (9–10h anti-spam window)
const FAILED_RETRY_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours after a failed SMS

const VALID_FREQUENCIES = new Set<DebtAutoNotifyFrequency>([
  'OFF',
  'TWICE_PER_DAY',
  'ONCE_PER_DAY',
  'ONCE_PER_2_DAYS',
]);

const VALID_SENDERS = new Set<string>(BEEM_SENDERS);

export interface AutoNotifyOptionMeta {
  value: DebtAutoNotifyFrequency;
  label: string;
  shortLabel: string;
  description: string;
}

export const AUTO_NOTIFY_OPTIONS: AutoNotifyOptionMeta[] = [
  {
    value: 'OFF',
    label: 'Off (Manual Only)',
    shortLabel: 'Off',
    description: 'Disable automatic SMS reminders. Send reminders manually only.',
  },
  {
    value: 'TWICE_PER_DAY',
    label: 'Twice per Day (Morning + 9–10h gap)',
    shortLabel: '2x/day',
    description:
      '1st SMS from 7:00 AM EAT, 2nd SMS only after a 9–10 hour gap (strict max 2 SMS/day).',
  },
  {
    value: 'ONCE_PER_DAY',
    label: 'Once per Day (Morning)',
    shortLabel: '1x/day',
    description: 'Sends 1 reminder per day starting from 7:00 AM EAT (max 1 SMS/day).',
  },
  {
    value: 'ONCE_PER_2_DAYS',
    label: 'Once Every 2 Days',
    shortLabel: '1x/2d',
    description: 'Sends 1 reminder every 2 days starting from 7:00 AM EAT.',
  },
];

// ─────────────────────────────────────────────────────────────
// East Africa Time (UTC+3) helpers
// ─────────────────────────────────────────────────────────────
function getEATDateParts(date: Date = new Date()) {
  const shifted = new Date(date.getTime() + EAT_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth(); // 0-indexed
  const day = shifted.getUTCDate();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const ymd = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, ymd };
}

function getEATTimeMs(year: number, month: number, day: number, hour: number, minute = 0): number {
  return Date.UTC(year, month, day, hour, minute, 0, 0) - EAT_OFFSET_MS;
}

function diffEATDays(fromYMD: string, toYMD: string): number {
  const [fy, fm, fd] = fromYMD.split('-').map(Number);
  const [ty, tm, td] = toYMD.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.floor((toUtc - fromUtc) / (24 * 60 * 60 * 1000));
}

// ─────────────────────────────────────────────────────────────
// Load & Save Settings (localStorage + Cloud BusinessSettings)
// ─────────────────────────────────────────────────────────────
export function loadAutoNotifySettings(): DebtAutoNotifySettings {
  let localStored: Partial<DebtAutoNotifySettings> = {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      localStored = JSON.parse(raw);
    }
  } catch {
    localStored = {};
  }

  const businessSettings = db.getSettings();

  const rawFreq =
    businessSettings?.debtAutoNotifyFrequency || localStored.frequency || 'OFF';
  const frequency: DebtAutoNotifyFrequency = VALID_FREQUENCIES.has(
    rawFreq as DebtAutoNotifyFrequency
  )
    ? (rawFreq as DebtAutoNotifyFrequency)
    : 'OFF';

  const rawSender =
    businessSettings?.debtAutoNotifySender || localStored.defaultSender || BEEM_SENDERS[0];
  const defaultSender: BeemSender = VALID_SENDERS.has(rawSender)
    ? (rawSender as BeemSender)
    : BEEM_SENDERS[0];

  const lastRunAt =
    businessSettings?.debtAutoNotifyLastRunAt || localStored.lastRunAt || undefined;

  return { frequency, defaultSender, lastRunAt };
}

export function saveAutoNotifySettings(
  next: DebtAutoNotifySettings,
  options: { syncCloud?: boolean } = { syncCloud: true }
): DebtAutoNotifySettings {
  const sanitized: DebtAutoNotifySettings = {
    frequency: VALID_FREQUENCIES.has(next.frequency) ? next.frequency : 'OFF',
    defaultSender: VALID_SENDERS.has(next.defaultSender)
      ? next.defaultSender
      : BEEM_SENDERS[0],
    ...(next.lastRunAt ? { lastRunAt: next.lastRunAt } : {}),
  };

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }

  const currentSettings = db.getSettings();
  const updatedSettings = {
    ...currentSettings,
    debtAutoNotifyFrequency: sanitized.frequency,
    debtAutoNotifySender: sanitized.defaultSender,
    debtAutoNotifyLastRunAt: sanitized.lastRunAt,
  };
  db.saveSettings(updatedSettings);

  if (options.syncCloud !== false) {
    db.enqueueSync({
      id: generateUUID(),
      operation: 'UPDATE_SETTINGS',
      entityType: 'SETTINGS',
      entityId: 'global',
      payload: updatedSettings,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    });
  }

  return sanitized;
}

// ─────────────────────────────────────────────────────────────
// Eligibility & Window Evaluation (Strict Anti-Spam)
// ─────────────────────────────────────────────────────────────
export function getEffectiveAutoNotifyFrequency(
  debt: DebtRecord,
  globalSettings: DebtAutoNotifySettings
): DebtAutoNotifyFrequency {
  if (debt.isFrozen) return 'OFF';
  if (debt.autoNotifyFrequency !== undefined) {
    return VALID_FREQUENCIES.has(debt.autoNotifyFrequency)
      ? debt.autoNotifyFrequency
      : 'OFF';
  }
  return globalSettings.frequency;
}

export interface DebtTodaySendInfo {
  sentToday: number;
  failedToday: number;
  lastSentAt?: string;
  lastFailedAt?: string;
}

export function getDebtTodaySendInfo(
  debt: DebtRecord,
  now: Date = new Date()
): DebtTodaySendInfo {
  const todayYMD = toEATYMD(now);
  const reminders: DebtReminderLog[] = Array.isArray(debt.reminders) ? debt.reminders : [];

  let sentToday = 0;
  let failedToday = 0;
  let lastSentMs = 0;
  let lastSentAt: string | undefined;
  let lastFailedMs = 0;
  let lastFailedAt: string | undefined;

  for (const r of reminders) {
    if (!r?.sentAt) continue;
    const ts = new Date(r.sentAt).getTime();
    if (!Number.isFinite(ts)) continue;
    const isToday = toEATYMD(new Date(ts)) === todayYMD;

    if (r.success) {
      if (isToday) sentToday += 1;
      if (ts > lastSentMs) {
        lastSentMs = ts;
        lastSentAt = r.sentAt;
      }
    } else {
      if (isToday) failedToday += 1;
      if (ts > lastFailedMs) {
        lastFailedMs = ts;
        lastFailedAt = r.sentAt;
      }
    }
  }

  // Fallback if only lastReminderSentAt was recorded (e.g., synced from older payload)
  if (!lastSentAt && debt.lastReminderSentAt) {
    const ts = new Date(debt.lastReminderSentAt).getTime();
    if (Number.isFinite(ts)) {
      lastSentAt = debt.lastReminderSentAt;
      if (toEATYMD(new Date(ts)) === todayYMD && sentToday === 0) {
        sentToday = 1;
      }
    }
  }

  return { sentToday, failedToday, lastSentAt, lastFailedAt };
}

export type DebtSendWindowReason =
  | 'OFF'
  | 'BEFORE_MORNING'
  | 'GAP_NOT_ELAPSED'
  | 'DAILY_LIMIT_REACHED'
  | 'FAILED_COOLDOWN';

export interface DebtSendWindowResult {
  canSend: boolean;
  reason?: DebtSendWindowReason;
  nextEligibleAt?: string;
}

export function evaluateDebtSendWindow(
  debt: DebtRecord,
  frequency: DebtAutoNotifyFrequency,
  now: Date = new Date()
): DebtSendWindowResult {
  if (debt.isFrozen || frequency === 'OFF') {
    return { canSend: false, reason: 'OFF' };
  }

  const nowMs = now.getTime();
  const eat = getEATDateParts(now);
  const todayInfo = getDebtTodaySendInfo(debt, now);

  const lastSentMs = todayInfo.lastSentAt ? new Date(todayInfo.lastSentAt).getTime() : 0;
  const lastFailedMs = todayInfo.lastFailedAt ? new Date(todayInfo.lastFailedAt).getTime() : 0;

  // 1. Failed send cooldown (2 hours) if most recent attempt failed
  if (lastFailedMs > lastSentMs && nowMs - lastFailedMs < FAILED_RETRY_COOLDOWN_MS) {
    return {
      canSend: false,
      reason: 'FAILED_COOLDOWN',
      nextEligibleAt: new Date(lastFailedMs + FAILED_RETRY_COOLDOWN_MS).toISOString(),
    };
  }

  // 2. Morning window check (from 7:00 AM EAT)
  if (eat.hour < MORNING_START_HOUR_EAT) {
    const todayMorningMs = getEATTimeMs(eat.year, eat.month, eat.day, MORNING_START_HOUR_EAT);
    return {
      canSend: false,
      reason: 'BEFORE_MORNING',
      nextEligibleAt: new Date(todayMorningMs).toISOString(),
    };
  }

  const tomorrowMorningIso = new Date(
    getEATTimeMs(eat.year, eat.month, eat.day + 1, MORNING_START_HOUR_EAT)
  ).toISOString();

  // 3. Frequency-specific anti-spam checks
  if (frequency === 'TWICE_PER_DAY') {
    if (todayInfo.sentToday >= 2) {
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: tomorrowMorningIso,
      };
    }
    if (todayInfo.sentToday === 1 && lastSentMs > 0) {
      const nextSlotMs = lastSentMs + TWICE_DAILY_MIN_GAP_MS;
      if (nowMs < nextSlotMs) {
        return {
          canSend: false,
          reason: 'GAP_NOT_ELAPSED',
          nextEligibleAt: new Date(nextSlotMs).toISOString(),
        };
      }
    }
    return { canSend: true };
  }

  if (frequency === 'ONCE_PER_DAY') {
    if (todayInfo.sentToday >= 1) {
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: tomorrowMorningIso,
      };
    }
    return { canSend: true };
  }

  if (frequency === 'ONCE_PER_2_DAYS') {
    if (todayInfo.sentToday >= 1) {
      const inTwoDaysMorningIso = new Date(
        getEATTimeMs(eat.year, eat.month, eat.day + 2, MORNING_START_HOUR_EAT)
      ).toISOString();
      return {
        canSend: false,
        reason: 'DAILY_LIMIT_REACHED',
        nextEligibleAt: inTwoDaysMorningIso,
      };
    }
    if (lastSentMs > 0) {
      const lastSentYMD = toEATYMD(new Date(lastSentMs));
      const daysElapsed = diffEATDays(lastSentYMD, eat.ymd);
      if (daysElapsed < 2) {
        const [ly, lm, ld] = lastSentYMD.split('-').map(Number);
        const nextEligibleMs = getEATTimeMs(ly, lm - 1, ld + 2, MORNING_START_HOUR_EAT);
        return {
          canSend: false,
          reason: 'GAP_NOT_ELAPSED',
          nextEligibleAt: new Date(nextEligibleMs).toISOString(),
        };
      }
    }
    return { canSend: true };
  }

  return { canSend: false, reason: 'OFF' };
}

export function getDueOrOverdueNonFrozenDebts(debts: DebtRecord[]): DebtRecord[] {
  return debts.filter(d => {
    if (d.isFrozen) return false;
    if (d.type !== 'WE_DEMAND') return false;
    if (d.status !== 'DUE_TODAY' && d.status !== 'OVERDUE') return false;
    const remaining =
      d.remainingAmount !== undefined
        ? d.remainingAmount
        : Math.max(0, d.amount - (d.paidAmount || 0));
    return remaining > 0;
  });
}

export function getEligibleAutoNotifyDebts(
  debts: DebtRecord[],
  globalSettings: DebtAutoNotifySettings
): DebtRecord[] {
  return getDueOrOverdueNonFrozenDebts(debts).filter(d => {
    const freq = getEffectiveAutoNotifyFrequency(d, globalSettings);
    if (freq === 'OFF') return false;
    if (!normalizePhone(d.contact)) return false;
    const sender = (d.preferredSender || globalSettings.defaultSender || '').trim();
    return VALID_SENDERS.has(sender);
  });
}

// ─────────────────────────────────────────────────────────────
// Execution Runner (with concurrency lock)
// ─────────────────────────────────────────────────────────────
let isAutoNotifyRunInProgress = false;

export interface RunAutoNotifyParams {
  currentUser: User;
  currencySymbol?: string;
  settingsOverride?: DebtAutoNotifySettings;
  onlyDebtId?: string;
}

export interface RunAutoNotifyResult {
  skippedReason?: 'IN_PROGRESS' | 'NO_SMS_CREDITS';
  eligibleCount: number;
  sent: number;
  failed: number;
  waitingForWindow: number;
}

export async function runAutoNotifyCheck({
  currentUser,
  currencySymbol = 'TSh',
  settingsOverride,
  onlyDebtId,
}: RunAutoNotifyParams): Promise<RunAutoNotifyResult> {
  if (isAutoNotifyRunInProgress) {
    return {
      skippedReason: 'IN_PROGRESS',
      eligibleCount: 0,
      sent: 0,
      failed: 0,
      waitingForWindow: 0,
    };
  }

  if (getSmsQuotaState().remaining <= 0) {
    return {
      skippedReason: 'NO_SMS_CREDITS',
      eligibleCount: 0,
      sent: 0,
      failed: 0,
      waitingForWindow: 0,
    };
  }

  isAutoNotifyRunInProgress = true;
  try {
    const config = settingsOverride || loadAutoNotifySettings();
    const allDebts = DebtService.getAllDebts(currentUser);

    let candidates = getEligibleAutoNotifyDebts(allDebts, config);
    if (onlyDebtId) {
      candidates = candidates.filter(d => d.id === onlyDebtId);
    }

    let sent = 0;
    let failed = 0;
    let waitingForWindow = 0;
    let stoppedByQuota = false;

    for (const debt of candidates) {
      const effectiveFreq = getEffectiveAutoNotifyFrequency(debt, config);
      const windowEval = evaluateDebtSendWindow(debt, effectiveFreq);

      if (!windowEval.canSend) {
        waitingForWindow += 1;
        continue;
      }

      const nextParts = calculateSmsParts(buildReminderMessage(debt, currencySymbol));
      if (!checkSmsQuota(nextParts).allowed) {
        stoppedByQuota = true;
        break;
      }

      const senderToUse = (debt.preferredSender || config.defaultSender) as BeemSender;
      const result = await sendDebtReminder(debt, {
        currencySymbol,
        sentById: currentUser.id,
        sentByName: currentUser.name,
        senderOverride: senderToUse,
        source: 'AUTO',
      });

      if (result.quotaBlocked) {
        stoppedByQuota = true;
        break;
      }

      if (result.log) {
        const existingLogs = Array.isArray(debt.reminders) ? debt.reminders : [];
        const updatedLogs = [...existingLogs, result.log];
        DebtService.updateDebt(
          debt.id,
          {
            reminders: updatedLogs,
            ...(result.success ? { lastReminderSentAt: result.log.sentAt } : {}),
          },
          currentUser
        );
      }

      if (result.success) {
        sent += 1;
      } else {
        failed += 1;
      }
    }

    const updatedConfig: DebtAutoNotifySettings = {
      ...config,
      lastRunAt: new Date().toISOString(),
    };
    saveAutoNotifySettings(updatedConfig, { syncCloud: sent > 0 });

    return {
      ...(stoppedByQuota ? { skippedReason: 'NO_SMS_CREDITS' as const } : {}),
      eligibleCount: candidates.length,
      sent,
      failed,
      waitingForWindow,
    };
  } finally {
    isAutoNotifyRunInProgress = false;
  }
}
