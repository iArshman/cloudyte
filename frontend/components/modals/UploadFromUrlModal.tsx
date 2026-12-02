import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Globe,
  X,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  ArrowUpRight,
  FileText,
} from 'lucide-react';

export interface UploadFromUrlModalProps {
  isOpen: boolean;
  accountId: string | null;
  accountName: string;
  folderId: string | null;
  folderLabel: string;
  getAuthHeaders: () => Record<string, string>;
  onClose: () => void;
  onToast: (msg: string, type?: 'success' | 'error') => void;
  onCompleted?: () => void;
  onOpenTransfers?: () => void;
}

function formatBytes(bytes: number | null | undefined): string {
  const n = Number(bytes || 0);
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatStageLabel(status?: string, stage?: string): string {
  if (status === 'completed') return 'Saved to drive';
  if (status === 'failed') return 'Upload failed';
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'queued') return 'Queued';
  switch (stage) {
    case 'downloading':
      return 'Downloading from URL';
    case 'uploading':
      return 'Uploading to drive';
    case 'finalizing':
      return 'Finalizing file';
    default:
      return 'Starting transfer';
  }
}

export default function UploadFromUrlModal({
  isOpen,
  accountId,
  accountName,
  folderId,
  folderLabel,
  getAuthHeaders,
  onClose,
  onToast,
  onCompleted,
  onOpenTransfers,
}: UploadFromUrlModalProps) {
  const [url, setUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<any | null>(null);
  const completedNotifiedRef = useRef<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setSubmitting(false);
      setCancelling(false);
    }
  }, [isOpen]);

  // Poll job status while modal is open and job is running/queued
  useEffect(() => {
    if (!isOpen || !activeJob?.id) return;
    const isTerminal =
      activeJob.status === 'completed' ||
      activeJob.status === 'failed' ||
      activeJob.status === 'cancelled';

    if (isTerminal) {
      if (activeJob.status === 'completed' && completedNotifiedRef.current !== activeJob.id) {
        completedNotifiedRef.current = activeJob.id;
        onToast(`Uploaded ${activeJob.payload?.fileName || activeJob.result?.name || 'file'} from URL`);
        onCompleted?.();
      }
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}`, {
          headers: getAuthHeaders(),
        });
        if (!res.ok || cancelled) return;
        const nextJob = await res.json();
        if (!cancelled && nextJob?.id) {
          setActiveJob(nextJob);
        }
      } catch {
        // transient network error; retry on next interval
      }
    };

    const timer = setInterval(poll, 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isOpen, activeJob?.id, activeJob?.status, getAuthHeaders, onCompleted, onToast]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId) {
      setError('Select a connected drive first.');
      return;
    }
    const trimmedUrl = url.trim();
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      setError('Enter a valid public http:// or https:// file URL.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const body: Record<string, any> = {
        accountId,
        url: trimmedUrl,
      };
      if (fileName.trim()) body.fileName = fileName.trim();
      if (folderId) body.folderId = folderId;

      const res = await fetch('/api/upload-from-url', {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.jobId) {
        throw new Error(data.error || 'Could not queue remote URL upload');
      }

      completedNotifiedRef.current = null;
      setActiveJob(
        data.job || {
          id: data.jobId,
          status: data.status || 'queued',
          stage: 'queued',
          progressPct: 0,
          bytesProcessed: 0,
          totalBytes: 0,
          payload: { fileName: fileName.trim() || '' },
        }
      );
    } catch (err: any) {
      setError(err?.message || 'Remote URL upload failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelJob = async () => {
    if (!activeJob?.id) return;
    setCancelling(true);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(activeJob.id)}/cancel`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      if (!res.ok) throw new Error('Cancel failed');
      setActiveJob((prev: any) => (prev ? { ...prev, status: 'cancelled' } : prev));
      onToast('URL upload cancelled');
    } catch (err: any) {
      onToast(err?.message || 'Cancel failed', 'error');
    } finally {
      setCancelling(false);
    }
  };

  const resetForAnother = () => {
    setActiveJob(null);
    setUrl('');
    setFileName('');
    setError(null);
  };

  const handleClose = () => {
    const isTerminal =
      !activeJob ||
      activeJob.status === 'completed' ||
      activeJob.status === 'failed' ||
      activeJob.status === 'cancelled';
    if (isTerminal) {
      setActiveJob(null);
      setUrl('');
      setFileName('');
      setError(null);
    }
    onClose();
  };

  const pct = Math.min(100, Math.max(0, Number(activeJob?.progressPct ?? 0)));
  const isCompleted = activeJob?.status === 'completed';
  const isFailed = activeJob?.status === 'failed' || activeJob?.status === 'cancelled';
  const isRunning = Boolean(activeJob) && !isCompleted && !isFailed;
  const displayFileName =
    activeJob?.result?.name ||
    activeJob?.payload?.fileName ||
    fileName.trim() ||
    'Remote file';

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[170] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
          />
          <motion.div
            initial={{ scale: 0.94, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.94, opacity: 0, y: 12 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="relative z-10 bg-[var(--sf)] text-[var(--tx)] border border-[var(--bd)] rounded-[28px] shadow-2xl w-full max-w-md overflow-hidden"
          >
            <div className="px-6 pt-6 pb-4 border-b border-[var(--bd)] flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-[var(--pi)] text-[var(--pit)] flex items-center justify-center shrink-0">
                  <Globe size={18} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-extrabold text-[var(--tx)] tracking-tight">
                    Upload from URL
                  </h2>
                  <p className="text-xs text-[var(--sub)] truncate mt-0.5">
                    {accountName} · {folderLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="p-2 rounded-full text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)] transition-colors"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6">
              {activeJob ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-2xl bg-[var(--bg)] border border-[var(--bd)] space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                            isCompleted
                              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                              : isFailed
                              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                              : 'bg-[var(--pi)] text-[var(--pit)]'
                          }`}
                        >
                          {isCompleted ? (
                            <CheckCircle2 size={18} />
                          ) : isFailed ? (
                            <XCircle size={18} />
                          ) : (
                            <Loader2 size={17} className="animate-spin" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[var(--tx)] truncate">
                            {displayFileName}
                          </p>
                          <p className="text-xs text-[var(--sub)] mt-0.5 tabular-nums">
                            {formatStageLabel(activeJob.status, activeJob.stage)}
                            {Number(activeJob.totalBytes || 0) > 0
                              ? ` · ${formatBytes(activeJob.bytesProcessed)} / ${formatBytes(activeJob.totalBytes)}`
                              : Number(activeJob.bytesProcessed || 0) > 0
                              ? ` · ${formatBytes(activeJob.bytesProcessed)}`
                              : ''}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-mono font-semibold text-[var(--tx)] shrink-0 tabular-nums pt-0.5">
                        {pct}%
                      </span>
                    </div>

                    <div className="h-2 w-full rounded-full bg-[var(--sf)] overflow-hidden border border-[var(--bd)]/60">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isCompleted
                            ? 'bg-emerald-500'
                            : isFailed
                            ? 'bg-rose-500'
                            : 'bg-[var(--primary)]'
                        }`}
                        style={{ width: `${Math.max(isRunning ? 4 : 0, pct)}%` }}
                      />
                    </div>

                    {activeJob.error && (
                      <div className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400">
                        <AlertCircle size={14} className="shrink-0 mt-0.5" />
                        <span className="break-words">{activeJob.error}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    {isRunning ? (
                      <>
                        <button
                          type="button"
                          disabled={cancelling}
                          onClick={handleCancelJob}
                          className="px-4 h-10 rounded-full border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
                        >
                          {cancelling ? 'Cancelling...' : 'Cancel'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenTransfers?.();
                          }}
                          className="px-4 h-10 rounded-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap"
                        >
                          <span>Run in background</span>
                          <ArrowUpRight size={14} />
                        </button>
                      </>
                    ) : isCompleted ? (
                      <>
                        <button
                          type="button"
                          onClick={resetForAnother}
                          className="px-4 h-10 rounded-full border border-[var(--bd)] text-xs font-semibold text-[var(--tx)] hover:bg-[var(--bg)] transition-colors whitespace-nowrap"
                        >
                          Upload another
                        </button>
                        <button
                          type="button"
                          onClick={handleClose}
                          className="px-5 h-10 rounded-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold transition-all whitespace-nowrap"
                        >
                          Done
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => setActiveJob(null)}
                          className="px-4 h-10 rounded-full border border-[var(--bd)] text-xs font-semibold text-[var(--tx)] hover:bg-[var(--bg)] transition-colors whitespace-nowrap"
                        >
                          Try again
                        </button>
                        <button
                          type="button"
                          onClick={handleClose}
                          className="px-5 h-10 rounded-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold transition-all whitespace-nowrap"
                        >
                          Close
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="remote-upload-url"
                      className="text-xs font-semibold text-[var(--sub)] flex items-center gap-1.5"
                    >
                      <Globe size={12} />
                      <span>Direct File URL</span>
                    </label>
                    <input
                      id="remote-upload-url"
                      type="url"
                      required
                      autoFocus
                      placeholder="https://example.com/archive.zip"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      className="w-full h-11 px-3.5 rounded-2xl bg-[var(--bg)] border border-[var(--bd)] text-xs font-medium text-[var(--tx)] outline-none focus:border-[var(--primary)] transition-colors"
                    />
                    <p className="text-[11px] text-[var(--sub)] leading-relaxed">
                      Cloudyte fetches the file server-side and saves it directly into this folder without using your device bandwidth.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="remote-upload-name"
                      className="text-xs font-semibold text-[var(--sub)] flex items-center gap-1.5"
                    >
                      <FileText size={12} />
                      <span>Save As (optional)</span>
                    </label>
                    <input
                      id="remote-upload-name"
                      type="text"
                      maxLength={240}
                      placeholder="Auto-detect filename from URL"
                      value={fileName}
                      onChange={(e) => setFileName(e.target.value)}
                      className="w-full h-10 px-3.5 rounded-2xl bg-[var(--bg)] border border-[var(--bd)] text-xs font-medium text-[var(--tx)] outline-none focus:border-[var(--primary)] transition-colors"
                    />
                  </div>

                  {error && (
                    <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs font-medium text-rose-600 dark:text-rose-400 flex items-start gap-2">
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <span className="break-words">{error}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="px-5 h-10 rounded-full text-xs font-semibold text-[var(--sub)] hover:text-[var(--tx)] hover:bg-[var(--bg)] transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting || !url.trim()}
                      className="px-6 h-10 rounded-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--on-primary)] text-xs font-semibold transition-all active:scale-[0.97] disabled:opacity-50 whitespace-nowrap"
                    >
                      {submitting ? 'Starting...' : 'Upload from URL'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
