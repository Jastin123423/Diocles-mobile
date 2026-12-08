// src/services/smsQuotaService.ts
// Centralized SMS character-part calculation, quota tracking, and system-wide send guard.
import { useEffect, useState } from 'react';
import { db } from '../db/storage';
import {
  SmsQuotaSource,
  SmsQuotaState,
  SmsQuotaTopUp,
  SmsQuotaUsageEntry,
} from '../types';
import { generateUUID } from '../utils/crypto';
import { CloudflareApi } from './cloudflareApi';

const SMS_QUOTA_STORAGE_KEY = 'diocres_sms_quota_v1';
const SMS_QUOTA_EVENT = 'diocres:sms-quota-updated';
const MAX_HISTORY_ENTRIES = 40;

export const SMS_PART_TIERS = [
  { parts: 1, min: 1, max: 160, label: '1–160 chars' },
  { parts: 2, min: 161, max: 306, label: '161–306 chars' },
  { parts: 3, min: 307, max: 459, label: '307–459 chars' },
  { parts: 4, min: 460, max: 612, label: '460–612 chars' },
] as const;

/**
 * Standard GSM-7 SMS part calculation:
 * - 0 characters       -> 0 SMS parts
 * - 1–160 characters   -> 1 SMS part
 * - 161–306 characters -> 2 SMS parts (2 × 153)
 * - 307–459 characters -> 3 SMS parts (3 × 153)
 * - 460–612 characters -> 4 SMS parts (4 × 153)
 * - >612 characters    -> Math.ceil(length / 153) parts
 */
export function calculateSmsParts(message: string): number {
  const len = String(message || '').length;
  if (len === 0) return 0;
  if (len <= 160) return 1;
  return Math.ceil(len / 153);
}

export interface SmsPartBreakdown {
  chars: number;
  parts: number;
  currentTierMax: number;
  charsLeftInTier: number;
}

export function getSmsPartBreakdown(message: string): SmsPartBreakdown {
  const chars = String(message || '').length;
  if (chars === 0) {
    return { chars: 0, parts: 0, currentTierMax: 160, charsLeftInTier: 160 };
  }
  const parts = calculateSmsParts(message);
  const currentTierMax = parts === 1 ? 160 : parts * 153;
  return {
    chars,
    parts,
    currentTierMax,
    charsLeftInTier: Math.max(0, currentTierMax - chars),
  };
}

/**
 * Mirrors backend `{name}` substitution (first name of contact).
 */
export function personalizeSmsBody(template: string, recipientName?: string): string {
  const cleanTemplate = String(template || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const firstName = String(recipientName || '').trim().split(' ')[0] || '';
  return cleanTemplate.replace(/\{name\}/gi, firstName);
}

export interface BulkSmsEstimate {
  recipientCount: number;
  totalUnits: number;
  minParts: number;
  maxParts: number;
  baseParts: number;
}

/**
 * Smartly computes total SMS units across multiple recipients, accounting for
 * exact per-recipient `{name}` substitution and multi-part character thresholds.
 */
export function estimateBulkSmsUnits(
  template: string,
  contacts: Array<{ name?: string }>
): BulkSmsEstimate {
  const cleanTemplate = String(template || '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const baseParts = calculateSmsParts(cleanTemplate);

  if (!cleanTemplate.trim() || contacts.length === 0) {
    return {
      recipientCount: contacts.length,
      totalUnits: 0,
      minParts: baseParts,
      maxParts: baseParts,
      baseParts,
    };
  }

  let totalUnits = 0;
  let minParts = Number.POSITIVE_INFINITY;
  let maxParts = 0;

  for (const contact of contacts) {
    const personalized = personalizeSmsBody(cleanTemplate, contact?.name);
    const parts = calculateSmsParts(personalized);
    totalUnits += parts;
    if (parts < minParts) minParts = parts;
    if (parts > maxParts) maxParts = parts;
  }

  return {
    recipientCount: contacts.length,
    totalUnits,
    minParts: Number.isFinite(minParts) ? minParts : baseParts,
    maxParts,
    baseParts,
  };
}

export interface DeliveredBulkSmsSummary {
  deliveredRecipients: number;
  failedRecipients: number;
  deliveredUnits: number;
  maxPartsDelivered: number;
}

/**
 * Counts SMS units ONLY for successfully delivered recipients.
 * Failed recipients strictly contribute 0 units.
 */
export function calculateDeliveredBulkSmsUnits(
  template: string,
  results: Array<{ name?: string; success?: boolean; ok?: boolean; smsParts?: number }>
): DeliveredBulkSmsSummary {
  let deliveredRecipients = 0;
  let failedRecipients = 0;
  let deliveredUnits = 0;
  let maxPartsDelivered = 0;

  for (const r of results || []) {
    const isSuccess = Boolean(r?.success ?? r?.ok);
    if (!isSuccess) {
      failedRecipients += 1;
      continue;
    }

    deliveredRecipients += 1;
    const parts =
      typeof r.smsParts === 'number' && r.smsParts > 0
        ? Math.floor(r.smsParts)
        : calculateSmsParts(personalizeSmsBody(template, r.name));
    deliveredUnits += parts;
    if (parts > maxPartsDelivered) maxPartsDelivered = parts;
  }

  return {
    deliveredRecipients,
    failedRecipients,
    deliveredUnits,
    maxPartsDelivered,
  };
}

// ─────────────────────────────────────────────────────────────
// Persistent Quota Store (localStorage + BusinessSettings sync)
// ─────────────────────────────────────────────────────────────
const DEFAULT_QUOTA_STATE: SmsQuotaState = {
  totalAdded: 0,
  totalUsed: 0,
  remaining: 0,
  failedNotCounted: 0,
  updatedAt: '',
  topUps: [],
  recentUsage: [],
};

function sanitizeQuotaState(raw: Partial<SmsQuotaState> | null | undefined): SmsQuotaState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_QUOTA_STATE };
  }
  const totalAdded = Math.max(0, Math.floor(Number(raw.totalAdded) || 0));
  const totalUsed = Math.max(0, Math.floor(Number(raw.totalUsed) || 0));
  const remaining = Math.max(0, totalAdded - totalUsed);
  const failedNotCounted = Math.max(0, Math.floor(Number(raw.failedNotCounted) || 0));
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : '';
  const topUps = Array.isArray(raw.topUps) ? raw.topUps.slice(0, MAX_HISTORY_ENTRIES) : [];
  const recentUsage = Array.isArray(raw.recentUsage)
    ? raw.recentUsage.slice(0, MAX_HISTORY_ENTRIES)
    : [];

  return {
    totalAdded,
    totalUsed,
    remaining,
    failedNotCounted,
    updatedAt,
    topUps,
    recentUsage,
  };
}

function readLocalQuota(): SmsQuotaState | null {
  try {
    const raw = localStorage.getItem(SMS_QUOTA_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeQuotaState(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function getSmsQuotaState(): SmsQuotaState {
  const local = readLocalQuota();
  const fromSettings = db.getSettings()?.smsQuota
    ? sanitizeQuotaState(db.getSettings().smsQuota)
    : null;

  if (local && fromSettings) {
    const localTs = local.updatedAt ? new Date(local.updatedAt).getTime() : 0;
    const settingsTs = fromSettings.updatedAt ? new Date(fromSettings.updatedAt).getTime() : 0;
    if (settingsTs > localTs) {
      try {
        localStorage.setItem(SMS_QUOTA_STORAGE_KEY, JSON.stringify(fromSettings));
      } catch {
        /* ignore */
      }
      return fromSettings;
    }
    return local;
  }

  return local || fromSettings || { ...DEFAULT_QUOTA_STATE };
}

function emitQuotaChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SMS_QUOTA_EVENT));
  }
}

function persistQuotaState(next: SmsQuotaState, syncCloud = true): SmsQuotaState {
  const sanitized = sanitizeQuotaState(next);
  try {
    localStorage.setItem(SMS_QUOTA_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    /* ignore storage quota errors */
  }

  try {
    const currentSettings = db.getSettings();
    const updatedSettings = {
      ...currentSettings,
      smsQuota: sanitized,
    };
    db.saveSettings(updatedSettings);

    if (syncCloud) {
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
  } catch {
    /* ignore if db unavailable */
  }

  emitQuotaChange();
  return sanitized;
}

export function subscribeSmsQuota(listener: () => void): () => void {
  const onCustom = () => listener();
  const onStorage = (e: StorageEvent) => {
    if (e.key === SMS_QUOTA_STORAGE_KEY) {
      listener();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener(SMS_QUOTA_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
  }
  const unsubDb = db.subscribe(listener);

  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener(SMS_QUOTA_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    }
    unsubDb();
  };
}

export function useSmsQuota(): SmsQuotaState {
  const [quota, setQuota] = useState<SmsQuotaState>(() => getSmsQuotaState());

  useEffect(() => {
    const refresh = () => setQuota(getSmsQuotaState());
    refresh();
    return subscribeSmsQuota(refresh);
  }, []);

  return quota;
}

/**
 * Add SMS message credits to the system balance (e.g. +100).
 */
export function addSmsCredits(
  amount: number,
  opts: { userId?: string; userName?: string; note?: string } = {}
): SmsQuotaState {
  const cleanAmount = Math.floor(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Enter a valid positive number of messages to add.');
  }

  const current = getSmsQuotaState();
  const now = new Date().toISOString();
  const topUp: SmsQuotaTopUp = {
    id: `topup_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    amount: cleanAmount,
    addedAt: now,
    addedById: opts.userId,
    addedByName: opts.userName,
    note: opts.note?.trim() || undefined,
  };

  // If totalUsed somehow drifted above totalAdded previously, rebase so adding 100 from 0 gives exact 100 remaining.
  const effectiveAdded = Math.max(current.totalAdded, current.totalUsed) + cleanAmount;

  const next: SmsQuotaState = {
    totalAdded: effectiveAdded,
    totalUsed: current.totalUsed,
    remaining: Math.max(0, effectiveAdded - current.totalUsed),
    failedNotCounted: current.failedNotCounted,
    updatedAt: now,
    topUps: [topUp, ...current.topUps].slice(0, MAX_HISTORY_ENTRIES),
    recentUsage: current.recentUsage,
  };

  return persistQuotaState(next, true);
}

/**
 * Applies the authoritative SMS quota state returned by the Cloudflare D1 API.
 */
export function applyServerSmsQuota(
  serverQuota: Partial<SmsQuotaState> | null | undefined
): SmsQuotaState {
  if (!serverQuota || typeof serverQuota !== 'object') {
    return getSmsQuotaState();
  }
  const sanitized = sanitizeQuotaState(serverQuota);
  return persistQuotaState(sanitized, false);
}

let inFlightQuotaSync: Promise<SmsQuotaState | null> | null = null;

/**
 * Fetches the shared global SMS balance from D1 (/api/sms-quota) and updates local state.
 * Fails silently and keeps local state if offline, unauthenticated, or not yet deployed.
 */
export async function syncSmsQuotaFromServer(): Promise<SmsQuotaState | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  if (!CloudflareApi.getToken()) return null;

  if (inFlightQuotaSync) return inFlightQuotaSync;

  inFlightQuotaSync = (async () => {
    try {
      const res = await CloudflareApi.getSmsQuota();
      if (res?.success && res.quota) {
        return applyServerSmsQuota(res.quota);
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightQuotaSync = null;
    }
  })();

  return inFlightQuotaSync;
}

/**
 * Adds SMS credits on the D1 server first so all devices immediately share the new balance,
 * falling back to local persistence if offline or if the backend migration isn't deployed yet.
 */
export async function addSmsCreditsAsync(
  amount: number,
  opts: { userId?: string; userName?: string; note?: string } = {}
): Promise<{ quota: SmsQuotaState; syncedToCloud: boolean; warning?: string }> {
  const cleanAmount = Math.floor(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Enter a valid positive number of messages to add.');
  }

  const canSyncCloud =
    (typeof navigator === 'undefined' || navigator.onLine) && Boolean(CloudflareApi.getToken());

  if (canSyncCloud) {
    try {
      const res = await CloudflareApi.addSmsQuota({
        amount: cleanAmount,
        note: opts.note?.trim() || undefined,
        userName: opts.userName,
      });
      if (res?.success && res.quota) {
        const synced = applyServerSmsQuota(res.quota);
        return { quota: synced, syncedToCloud: true };
      }
    } catch (err: any) {
      // If server returned a validation error (400/401/403), surface it rather than silently diverging
      if (err?.status === 400 || err?.status === 401 || err?.status === 403) {
        throw err;
      }
      const localQuota = addSmsCredits(cleanAmount, opts);
      return {
        quota: localQuota,
        syncedToCloud: false,
        warning: err?.message || 'Saved locally — cloud SMS balance endpoint unreachable.',
      };
    }
  }

  const localQuota = addSmsCredits(cleanAmount, opts);
  return {
    quota: localQuota,
    syncedToCloud: false,
    warning: canSyncCloud ? undefined : 'Saved locally (offline or sign-in required for cloud sync).',
  };
}

export interface SmsQuotaCheckResult {
  allowed: boolean;
  remaining: number;
  required: number;
  shortfall: number;
  reason?: string;
}

/**
 * Checks whether the system has enough remaining SMS credits to send `unitsNeeded`.
 * Strictly blocks all sending when remaining === 0 or remaining < unitsNeeded.
 */
export function checkSmsQuota(unitsNeeded: number): SmsQuotaCheckResult {
  const required = Math.max(1, Math.floor(Number(unitsNeeded) || 1));
  const { remaining } = getSmsQuotaState();

  if (remaining <= 0) {
    return {
      allowed: false,
      remaining: 0,
      required,
      shortfall: required,
      reason:
        'Remaining SMS messages reached 0. All system messaging is paused until you click Add Messages.',
    };
  }

  if (remaining < required) {
    const shortfall = required - remaining;
    return {
      allowed: false,
      remaining,
      required,
      shortfall,
      reason: `Not enough SMS credits: this send needs ${required.toLocaleString()} SMS ${
        required === 1 ? 'unit' : 'units'
      }, but only ${remaining.toLocaleString()} remain. Add at least ${shortfall.toLocaleString()} more messages.`,
    };
  }

  return {
    allowed: true,
    remaining,
    required,
    shortfall: 0,
  };
}

/**
 * Records delivered SMS units after a send completes.
 * Failed deliveries are tracked in `failedNotCounted` and NEVER deducted from `remaining`.
 */
export function recordDeliveredSmsUsage(params: {
  units: number;
  recipientsSent: number;
  recipientsFailed: number;
  partsPerMessage: number;
  source: SmsQuotaSource;
  label: string;
  byUserName?: string;
}): SmsQuotaState {
  const deliveredUnits = Math.max(0, Math.floor(Number(params.units) || 0));
  const recipientsSent = Math.max(0, Math.floor(Number(params.recipientsSent) || 0));
  const recipientsFailed = Math.max(0, Math.floor(Number(params.recipientsFailed) || 0));

  if (deliveredUnits === 0 && recipientsFailed === 0) {
    return getSmsQuotaState();
  }

  const current = getSmsQuotaState();
  const now = new Date().toISOString();

  // Only delivered units consume credits. Failed sends deduct 0.
  const nextTotalUsed = current.totalUsed + deliveredUnits;
  const nextRemaining = Math.max(0, current.totalAdded - nextTotalUsed);
  const nextFailedNotCounted = current.failedNotCounted + recipientsFailed;

  const entry: SmsQuotaUsageEntry = {
    id: `usage_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    units: deliveredUnits,
    recipientsSent,
    recipientsFailed,
    partsPerMessage: Math.max(0, Math.floor(Number(params.partsPerMessage) || 0)),
    source: params.source,
    label: params.label || 'SMS',
    createdAt: now,
    byUserName: params.byUserName,
  };

  const next: SmsQuotaState = {
    totalAdded: current.totalAdded,
    totalUsed: nextTotalUsed,
    remaining: nextRemaining,
    failedNotCounted: nextFailedNotCounted,
    updatedAt: now,
    topUps: current.topUps,
    recentUsage: [entry, ...current.recentUsage].slice(0, MAX_HISTORY_ENTRIES),
  };

  return persistQuotaState(next, deliveredUnits > 0);
}
