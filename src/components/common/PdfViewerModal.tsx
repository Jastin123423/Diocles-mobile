import React, { useEffect, useState } from 'react';
import { Download, FileText, X } from 'lucide-react';
import {
  PdfPreviewPayload,
  subscribePdfPreview,
} from '../../services/documentStorageService';

export const PdfViewerModal: React.FC = () => {
  const [preview, setPreview] = useState<PdfPreviewPayload | null>(null);

  useEffect(() => {
    const unsubscribe = subscribePdfPreview(next => {
      setPreview(prev => {
        if (prev?.blobUrl && prev.blobUrl !== next.blobUrl) {
          URL.revokeObjectURL(prev.blobUrl);
        }
        return next;
      });
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const handleClose = () => {
    if (preview?.blobUrl) {
      URL.revokeObjectURL(preview.blobUrl);
    }
    setPreview(null);
  };

  const handleDownloadAgain = () => {
    if (!preview) return;
    const link = document.createElement('a');
    link.href = preview.blobUrl;
    link.download = preview.fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  if (!preview) return null;

  return (
    <div
      id="pdf-viewer-modal"
      className="fixed inset-0 z-[70] flex flex-col bg-slate-950/95 backdrop-blur-sm animate-in fade-in duration-150"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-900 border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-1.5 rounded-lg bg-blue-500/15 text-blue-400 border border-blue-500/30 shrink-0">
            <FileText className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-bold text-white truncate">
              {preview.fileName}
            </h3>
            <p className="text-[10px] text-slate-400">
              PDF Document Ready
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadAgain}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Download</span>
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition"
            aria-label="Close PDF viewer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Embedded PDF Frame */}
      <div className="flex-1 w-full bg-slate-900 p-2 sm:p-4 overflow-hidden">
        <iframe
          src={preview.blobUrl}
          title={preview.fileName}
          className="w-full h-full rounded-xl border border-slate-800 bg-white shadow-2xl"
        />
      </div>
    </div>
  );
};
