import { Capacitor, registerPlugin } from '@capacitor/core';
import type jsPDF from 'jspdf';

interface DiocresMediaSaveOptions {
  fileName: string;
  base64Data: string;
  mimeType: string;
  openAfterSave?: boolean;
}

interface DiocresMediaSaveResponse {
  success: boolean;
  fileName: string;
  folder: string;
  path: string;
  uri: string;
  opened: boolean;
  openError?: string;
}

interface DiocresMediaPluginInterface {
  saveFile(options: DiocresMediaSaveOptions): Promise<DiocresMediaSaveResponse>;
}

const DiocresMedia = registerPlugin<DiocresMediaPluginInterface>('DiocresMedia');

export interface SaveDocumentResult {
  success: boolean;
  fileName: string;
  path: string;
  opened: boolean;
  openError?: string;
  error?: string;
}

export interface PdfPreviewPayload {
  blobUrl: string;
  fileName: string;
}

type PdfPreviewListener = (payload: PdfPreviewPayload) => void;
const previewListeners = new Set<PdfPreviewListener>();

export function subscribePdfPreview(listener: PdfPreviewListener): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

function emitPdfPreview(payload: PdfPreviewPayload): void {
  previewListeners.forEach(listener => {
    try {
      listener(payload);
    } catch {
      // Ignore listener errors
    }
  });
}

export function sanitizeFileName(raw: string, fallbackExt = '.pdf'): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleaned) {
    return `diocres_document_${Date.now()}${fallbackExt}`;
  }
  return cleaned;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

function stringToBase64Utf8(content: string): string {
  const bytes = new TextEncoder().encode(content);
  return uint8ArrayToBase64(bytes);
}

function triggerBrowserDownload(blob: Blob, fileName: string): string {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return url;
}

/**
 * Save a generated jsPDF document and open it immediately.
 * - On Android (Capacitor): saves into Downloads/Diocres Media and launches system PDF viewer.
 * - On Web: downloads the .pdf file and opens it immediately in the in-app PDF viewer modal.
 */
export async function saveAndOpenPdf(
  doc: jsPDF,
  rawFileName: string
): Promise<SaveDocumentResult> {
  const withExt = rawFileName.toLowerCase().endsWith('.pdf')
    ? rawFileName
    : `${rawFileName}.pdf`;
  const fileName = sanitizeFileName(withExt, '.pdf');

  if (Capacitor.isNativePlatform()) {
    try {
      const arrayBuffer = doc.output('arraybuffer');
      const base64Data = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
      const response = await DiocresMedia.saveFile({
        fileName,
        base64Data,
        mimeType: 'application/pdf',
        openAfterSave: true,
      });

      return {
        success: Boolean(response.success),
        fileName: response.fileName || fileName,
        path: response.path || `Downloads/Diocres Media/${fileName}`,
        opened: Boolean(response.opened),
        openError: response.openError,
      };
    } catch (err: any) {
      // Fallback to in-app viewer if native plugin throws unexpectedly
      const pdfBlob = doc.output('blob');
      const previewUrl = URL.createObjectURL(pdfBlob);
      emitPdfPreview({ blobUrl: previewUrl, fileName });
      return {
        success: false,
        fileName,
        path: `Downloads/Diocres Media/${fileName}`,
        opened: true,
        error: err?.message || 'Failed to save PDF to Diocres Media.',
      };
    }
  }

  // Web / Desktop browser: trigger file download AND open in-app PDF viewer directly
  const pdfBlob = doc.output('blob');
  const downloadUrl = triggerBrowserDownload(pdfBlob, fileName);
  setTimeout(() => URL.revokeObjectURL(downloadUrl), 5000);

  const previewUrl = URL.createObjectURL(pdfBlob);
  emitPdfPreview({ blobUrl: previewUrl, fileName });

  return {
    success: true,
    fileName,
    path: fileName,
    opened: true,
  };
}

/**
 * Save any non-PDF document (CSV, TXT, JSON backup, etc.).
 * - On Android (Capacitor): saves into Downloads/Diocres Media.
 * - On Web: triggers standard browser file download.
 */
export async function saveDocumentFile(
  content: string | Uint8Array,
  rawFileName: string,
  mimeType: string,
  openAfterSave = false
): Promise<SaveDocumentResult> {
  const fileName = sanitizeFileName(rawFileName, '');

  if (Capacitor.isNativePlatform()) {
    try {
      const base64Data =
        typeof content === 'string'
          ? stringToBase64Utf8(content)
          : uint8ArrayToBase64(content);

      const response = await DiocresMedia.saveFile({
        fileName,
        base64Data,
        mimeType,
        openAfterSave,
      });

      return {
        success: Boolean(response.success),
        fileName: response.fileName || fileName,
        path: response.path || `Downloads/Diocres Media/${fileName}`,
        opened: Boolean(response.opened),
        openError: response.openError,
      };
    } catch (err: any) {
      return {
        success: false,
        fileName,
        path: `Downloads/Diocres Media/${fileName}`,
        opened: false,
        error: err?.message || 'Failed to save file to Diocres Media.',
      };
    }
  }

  const blobPart: BlobPart =
    typeof content === 'string' ? content : new Uint8Array(content);
  const blob = new Blob([blobPart], { type: mimeType });
  const url = triggerBrowserDownload(blob, fileName);
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  return {
    success: true,
    fileName,
    path: fileName,
    opened: false,
  };
}
