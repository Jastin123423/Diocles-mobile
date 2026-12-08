// src/services/beemService.ts
// Client-side SMS service that proxies all SMS sends through the authenticated backend API
// (never embeds Beem credentials in the client bundle) and enforces system-wide SMS credits.
import {
  DebtRecord,
  DebtReminderLog,
  BeemSender,
  BEEM_SENDERS,
  ScheduledMessageResult,
  ScheduledMessageStatus,
  SmsQuotaSource,
} from '../types';
import { CloudflareApi } from './cloudflareApi';
import {
  applyServerSmsQuota,
  calculateDeliveredBulkSmsUnits,
  calculateSmsParts,
  checkSmsQuota,
  estimateBulkSmsUnits,
  recordDeliveredSmsUsage,
} from './smsQuotaService';

// Phone normalizer (Tanzania 255XXXXXXXXX format)
export const normalizePhone = (value: any): string => {
  let v = String(value || '').trim();
  v = v.replace(/[^\d+]/g, '');
  if (!v) return '';
  if (v.startsWith('+')) v = v.slice(1);
  if (v.startsWith('00')) v = v.slice(2);
  if (v.startsWith('0')) v = '255' + v.slice(1);
  if (!v.startsWith('255')) v = '255' + v;
  return v;
};

const isValidSender = (s?: string): s is BeemSender =>
  !!s && (BEEM_SENDERS as readonly string[]).includes(s);

function buildAuthHeaders(): Record<string, string> {
  const token = CloudflareApi.getToken();
  const deviceId =
    typeof localStorage !== 'undefined' ? localStorage.getItem('omnibiz_device_id') || '' : '';
  return {
    'Content-Type': 'application/json',
    ...(deviceId ? { 'X-Device-ID': deviceId } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

// Single SMS send via backend proxy (/api/send-debt-reminder)
export async function sendBeemSMS(params: {
  phone: string;
  message: string;
  sourceAddr: BeemSender;
  debtId?: string;
  quotaSource?: SmsQuotaSource;
  recipientLabel?: string;
  byUserName?: string;
}): Promise<{
  success: boolean;
  error?: string;
  data?: any;
  quotaBlocked?: boolean;
  smsParts?: number;
}> {
  const phone = normalizePhone(params.phone);
  if (!phone) return { success: false, error: 'Namba ya simu si sahihi' };

  if (!isValidSender(params.sourceAddr)) {
    return { success: false, error: `Sender "${params.sourceAddr}" si sahihi` };
  }

  const smsParts = calculateSmsParts(params.message);
  if (smsParts <= 0) {
    return { success: false, error: 'Ujumbe hauwezi kuwa mtupu' };
  }

  // System-wide SMS quota enforcement (stops immediately at 0 or insufficient credits)
  const quotaCheck = checkSmsQuota(smsParts);
  if (!quotaCheck.allowed) {
    return {
      success: false,
      quotaBlocked: true,
      smsParts,
      error: quotaCheck.reason,
    };
  }

  try {
    const res = await fetch(`${CloudflareApi.getBaseUrl()}/api/send-debt-reminder`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: JSON.stringify({
        phone,
        message: params.message,
        sender: params.sourceAddr,
        source: params.quotaSource || 'DEBT_MANUAL',
        ...(params.recipientLabel ? { recipientLabel: params.recipientLabel } : {}),
        ...(params.byUserName ? { byUserName: params.byUserName } : {}),
        ...(params.debtId ? { debtId: params.debtId } : {}),
      }),
    });

    const parsed: any = await res.json().catch(() => null);

    if (parsed?.quota) {
      applyServerSmsQuota(parsed.quota);
    }

    if (res.status === 402 || parsed?.quotaBlocked) {
      return {
        success: false,
        quotaBlocked: true,
        smsParts,
        error:
          parsed?.error ||
          'Remaining SMS messages reached 0. Click Add Messages to continue.',
      };
    }

    if (!res.ok || !parsed?.success) {
      // Failed message -> strictly 0 SMS units deducted (skip local record if server already updated D1)
      if (!parsed?.quota) {
        recordDeliveredSmsUsage({
          units: 0,
          recipientsSent: 0,
          recipientsFailed: 1,
          partsPerMessage: smsParts,
          source: params.quotaSource || 'DEBT_MANUAL',
          label: params.recipientLabel || phone,
          byUserName: params.byUserName,
        });
      }

      return {
        success: false,
        error: parsed?.error || `API Error: ${res.status}`,
        data: parsed,
        smsParts,
      };
    }

    // Delivered -> if server didn't return D1 quota yet, record locally
    if (!parsed?.quota) {
      recordDeliveredSmsUsage({
        units: smsParts,
        recipientsSent: 1,
        recipientsFailed: 0,
        partsPerMessage: smsParts,
        source: params.quotaSource || 'DEBT_MANUAL',
        label: params.recipientLabel || phone,
        byUserName: params.byUserName,
      });
    }

    return {
      success: true,
      data: parsed?.data ?? parsed,
      smsParts,
    };
  } catch (err: any) {
    // Network failure -> strictly 0 SMS units deducted
    recordDeliveredSmsUsage({
      units: 0,
      recipientsSent: 0,
      recipientsFailed: 1,
      partsPerMessage: smsParts,
      source: params.quotaSource || 'DEBT_MANUAL',
      label: params.recipientLabel || phone,
      byUserName: params.byUserName,
    });
    return { success: false, error: err?.message || 'Mtandao umeshindikana', smsParts };
  }
}

// Bulk SMS broadcast via backend proxy (/api/send-bulk-sms)
export async function sendBulkSms(params: {
  projectId: string;
  sender: BeemSender;
  body: string;
  onlyContactIds?: string[];
  onlyPhones?: string[];
  contactsPreview?: Array<{ name?: string; phone?: string }>;
  projectName?: string;
  byUserName?: string;
}): Promise<{
  success: boolean;
  status?: ScheduledMessageStatus;
  stats?: { total: number; sent: number; failed: number };
  results?: ScheduledMessageResult[];
  message?: string;
  error?: string;
  quotaBlocked?: boolean;
  smsUnitsUsed?: number;
}> {
  if (!isValidSender(params.sender)) {
    return { success: false, error: `Sender "${params.sender}" si sahihi` };
  }

  const baseParts = calculateSmsParts(params.body);
  if (baseParts <= 0) {
    return { success: false, error: 'Message body is empty' };
  }

  // Smartly estimate required SMS units across all recipients (accounting for {name} + multi-part rules)
  const requiredUnits =
    params.contactsPreview && params.contactsPreview.length > 0
      ? Math.max(baseParts, estimateBulkSmsUnits(params.body, params.contactsPreview).totalUnits)
      : baseParts;

  const quotaCheck = checkSmsQuota(requiredUnits);
  if (!quotaCheck.allowed) {
    return {
      success: false,
      quotaBlocked: true,
      error: quotaCheck.reason,
    };
  }

  try {
    const payload: Record<string, unknown> = {
      projectId: params.projectId,
      sender: params.sender,
      body: params.body,
      ...(params.byUserName ? { byUserName: params.byUserName } : {}),
    };
    if (params.onlyContactIds && params.onlyContactIds.length > 0) {
      payload.onlyContactIds = params.onlyContactIds;
    }
    if (params.onlyPhones && params.onlyPhones.length > 0) {
      payload.onlyPhones = params.onlyPhones;
    }

    const res = await fetch(`${CloudflareApi.getBaseUrl()}/api/send-bulk-sms`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: JSON.stringify(payload),
    });

    const parsed: any = await res.json().catch(() => null);

    if (parsed?.quota) {
      applyServerSmsQuota(parsed.quota);
    }

    if (res.status === 402 || parsed?.quotaBlocked) {
      return {
        success: false,
        quotaBlocked: true,
        error:
          parsed?.error ||
          'Remaining SMS messages reached 0. Click Add Messages to continue.',
      };
    }

    if (!res.ok || !parsed?.success) {
      // Request-level error: 0 messages counted
      return {
        success: false,
        error: parsed?.error || `API Error: ${res.status}`,
      };
    }

    const mappedResults: ScheduledMessageResult[] = (parsed.results || []).map((r: any) => ({
      contactId: r.contactId,
      name: r.name,
      phone: r.phone,
      success: Boolean(r.success ?? r.ok),
      ok: Boolean(r.ok ?? r.success),
      error: r.error,
    }));

    // Smartly count ONLY successfully delivered recipients × exact personalized SMS parts.
    // Failed recipients contribute 0 units.
    const delivered = calculateDeliveredBulkSmsUnits(
      params.body,
      (parsed.results || []).map((r: any) => ({
        name: r.name,
        success: Boolean(r.success ?? r.ok),
        ok: Boolean(r.ok ?? r.success),
        smsParts: typeof r.smsParts === 'number' ? r.smsParts : undefined,
      }))
    );

    // If server already updated D1 and returned `parsed.quota`, don't double-deduct locally
    if (!parsed?.quota) {
      recordDeliveredSmsUsage({
        units: delivered.deliveredUnits,
        recipientsSent: delivered.deliveredRecipients,
        recipientsFailed: delivered.failedRecipients,
        partsPerMessage: delivered.maxPartsDelivered || baseParts,
        source: 'BULK_PROJECT',
        label: params.projectName || 'Project Broadcast',
        byUserName: params.byUserName,
      });
    }

    return {
      success: true,
      status: parsed.status,
      stats: parsed.stats,
      results: mappedResults,
      message: parsed.message,
      smsUnitsUsed:
        typeof parsed.stats?.deliveredSmsUnits === 'number'
          ? parsed.stats.deliveredSmsUnits
          : delivered.deliveredUnits,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Mtandao umeshindikana' };
  }
}

// Build Swahili reminder message
export function buildReminderMessage(debt: DebtRecord, currencySymbol = 'TSh'): string {
  const firstName = (debt.debtorName || '').trim().split(' ')[0] || 'Mteja';
  const item = debt.productDescription?.trim() || 'Bidhaa';
  const remaining =
    debt.remainingAmount !== undefined
      ? debt.remainingAmount
      : Math.max(0, debt.amount - (debt.paidAmount || 0));

  const amount = Math.round(remaining).toLocaleString();

  return (
    `Habari ${firstName}, Tungependa kukumbusha Juu ya Deni la ${item}, ` +
    `${currencySymbol} ${amount}.\n\nAsante`
  );
}

// Send reminder for ONE debt record (manual or auto)
export async function sendDebtReminder(
  debt: DebtRecord,
  opts: {
    currencySymbol?: string;
    senderOverride?: BeemSender;
    sentById?: string;
    sentByName?: string;
    source?: 'MANUAL' | 'AUTO';
  } = {}
): Promise<{
  success: boolean;
  log?: DebtReminderLog;
  error?: string;
  quotaBlocked?: boolean;
  smsParts?: number;
}> {
  if (debt.isFrozen) {
    return {
      success: false,
      error: 'Mteja huyu amesitishwa (Frozen) — huduma za ujumbe zimezimwa.',
    };
  }

  const sender = (opts.senderOverride || debt.preferredSender) as BeemSender;

  if (!isValidSender(sender)) {
    return { success: false, error: 'Chagua sender kabla ya kutuma ujumbe' };
  }

  if (!debt.contact || !normalizePhone(debt.contact)) {
    return { success: false, error: 'Deni hili halina namba ya simu' };
  }

  const remaining =
    debt.remainingAmount !== undefined
      ? debt.remainingAmount
      : Math.max(0, debt.amount - (debt.paidAmount || 0));

  if (remaining <= 0) {
    return { success: false, error: 'Deni tayari limelipwa kikamilifu' };
  }

  const message = buildReminderMessage(debt, opts.currencySymbol);
  const smsParts = calculateSmsParts(message);

  // Block before dispatching if system SMS balance is 0 or insufficient
  const quotaCheck = checkSmsQuota(smsParts);
  if (!quotaCheck.allowed) {
    return {
      success: false,
      quotaBlocked: true,
      smsParts,
      error: quotaCheck.reason,
    };
  }

  const res = await sendBeemSMS({
    phone: debt.contact,
    message,
    sourceAddr: sender,
    debtId: debt.id,
    quotaSource: opts.source === 'AUTO' ? 'DEBT_AUTO' : 'DEBT_MANUAL',
    recipientLabel: debt.debtorName || normalizePhone(debt.contact),
    byUserName: opts.sentByName,
  });

  if (res.quotaBlocked) {
    return {
      success: false,
      quotaBlocked: true,
      smsParts,
      error: res.error,
    };
  }

  const log: DebtReminderLog = {
    id: `rem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    sentAt: new Date().toISOString(),
    sender,
    phone: normalizePhone(debt.contact),
    message,
    success: res.success,
    error: res.error,
    sentBy: opts.sentById || '',
    source: opts.source || 'MANUAL',
    smsParts: res.success ? smsParts : 0,
  };

  return { success: res.success, log, error: res.error, smsParts };
}
