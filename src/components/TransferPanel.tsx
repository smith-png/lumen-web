import { useEffect, useRef, useState } from 'react';
import {
  DownloadSimple,
  ShareNetwork,
  UploadSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import type { TransferItem } from '../lib/fileTransfer';
import { formatBytes, formatDuration } from '../lib/protocol';

interface TransferPanelProps {
  items: TransferItem[];
  disabled: boolean;
  savedIds: ReadonlySet<string>;
  onFilesSelected: (files: FileList | File[]) => void;
  onMarkSaved: (ids: string[]) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
}

function triggerFileDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function extractPastedFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  if (clipboardData.files && clipboardData.files.length > 0) {
    return Array.from(clipboardData.files);
  }
  const files: File[] = [];
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

function formatTimeRemaining(item: TransferItem): string | null {
  if (item.status !== 'sending' && item.status !== 'receiving') return null;
  if (item.size <= 0 || item.transferredBytes >= item.size) return '0.0s left';
  if (item.transferredBytes <= 0 || item.elapsedMs < 200) return 'Estimating...';

  const bytesPerMs = item.transferredBytes / item.elapsedMs;
  if (bytesPerMs <= 0) return 'Estimating...';
  const remainingMs = (item.size - item.transferredBytes) / bytesPerMs;
  return `${formatDuration(remainingMs)} left`;
}

export function TransferPanel({
  items,
  disabled,
  savedIds,
  onFilesSelected,
  onMarkSaved,
  onLog,
}: TransferPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);

  useEffect(() => {
    if (disabled) {
      dragDepthRef.current = 0;
      setIsDragging(false);
      return;
    }

    const onPaste = (e: ClipboardEvent) => {
      const files = extractPastedFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      onLog('info', `Pasted ${files.length} file${files.length === 1 ? '' : 's'}`);
      onFilesSelected(files);
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [disabled, onFilesSelected, onLog]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onFilesSelected(files);
    }
    e.target.value = '';
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      onLog('info', `Dropped ${files.length} file${files.length === 1 ? '' : 's'}`);
      onFilesSelected(files);
    }
  };

  const handleShare = async (item: TransferItem) => {
    if (!item.blob) return;
    setShareError(null);
    try {
      const file = new File([item.blob], item.name, {
        type: item.mime || 'application/octet-stream',
      });
      await navigator.share({ files: [file], title: item.name });
      onMarkSaved([item.id]);
      onLog('info', `Shared "${item.name}" via system share sheet`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Could not open share sheet.';
      setShareError(`Share failed for "${item.name}": ${msg}`);
      onLog('warn', `Share failed for "${item.name}": ${msg}`);
    }
  };

  const outgoing = items.filter((item) => item.direction === 'send').reverse();
  const incoming = items.filter((item) => item.direction === 'receive').reverse();
  const readyReceived = incoming.filter((item) => item.status === 'completed' && item.url);

  const handleSaveAll = () => {
    if (readyReceived.length < 2 || savingAll) return;
    setSavingAll(true);

    const targets = readyReceived.filter((item): item is TransferItem & { url: string } =>
      Boolean(item.url),
    );
    const savedBatchIds: string[] = [];

    targets.forEach((item, index) => {
      const run = () => {
        triggerFileDownload(item.url, item.name);
        savedBatchIds.push(item.id);
        if (index === targets.length - 1) {
          onMarkSaved(savedBatchIds);
          onLog('info', `Saved all ${targets.length} received files`);
          setSavingAll(false);
        }
      };
      if (index === 0) {
        run();
      } else {
        setTimeout(run, index * 160);
      }
    });
  };

  return (
    <div
      className="space-y-4"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        className={
          isDragging
            ? 'rounded-[20px] border border-accent bg-accent-container p-4 transition-colors sm:p-5'
            : 'rounded-[20px] border border-subtle-outline bg-surface-low p-4 transition-colors sm:p-5'
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-heading text-base font-semibold text-ink">
              {isDragging ? 'Drop files to send' : 'Send files'}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {disabled
                ? 'Waiting for connection. Files over 300 MB cannot be sent.'
                : 'Choose, drop, or paste files to send. Max 300 MB per file.'}
            </p>
          </div>
          <div>
            <input
              ref={inputRef}
              type="file"
              multiple
              disabled={disabled}
              onChange={handleChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <UploadSimple size={18} weight="bold" aria-hidden="true" />
              <span>Choose files</span>
            </button>
          </div>
        </div>
      </div>

      {shareError && (
        <div className="flex items-start gap-2.5 rounded-[16px] border border-error bg-error-container p-3.5 text-xs text-error">
          <WarningCircle size={18} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{shareError}</span>
        </div>
      )}

      {incoming.length > 0 && (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle-outline px-4 py-3 sm:px-5">
            <h3 className="font-heading text-sm font-semibold text-ink">
              Received <span className="tabular-nums text-muted">({incoming.length})</span>
            </h3>
            {readyReceived.length >= 2 && (
              <button
                type="button"
                disabled={savingAll}
                onClick={handleSaveAll}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] bg-accent px-3.5 py-2 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <DownloadSimple size={16} weight="bold" aria-hidden="true" />
                <span>{savingAll ? 'Saving...' : 'Save all'}</span>
              </button>
            )}
          </div>
          <ul className="divide-y divide-subtle-outline">
            {incoming.map((item) => (
              <TransferRow
                key={item.id}
                item={item}
                isSaved={savedIds.has(item.id)}
                onSaveClick={() => onMarkSaved([item.id])}
                onShare={handleShare}
              />
            ))}
          </ul>
        </section>
      )}

      {outgoing.length > 0 && (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
          <div className="border-b border-subtle-outline px-4 py-3 sm:px-5">
            <h3 className="font-heading text-sm font-semibold text-ink">
              Sent <span className="tabular-nums text-muted">({outgoing.length})</span>
            </h3>
          </div>
          <ul className="divide-y divide-subtle-outline">
            {outgoing.map((item) => (
              <TransferRow
                key={item.id}
                item={item}
                isSaved={true}
                onSaveClick={() => {}}
                onShare={handleShare}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface TransferRowProps {
  item: TransferItem;
  isSaved: boolean;
  onSaveClick: () => void;
  onShare: (item: TransferItem) => Promise<void>;
}

function activeStatusText(item: TransferItem): string {
  const pct = Math.round(item.percent);
  const eta = formatTimeRemaining(item);

  switch (item.status) {
    case 'queued':
      return `${formatBytes(item.size)} · Queued`;
    case 'sending':
      return `${formatBytes(item.size)} · ${pct}% · ${item.speedMBps}${eta ? ` · ${eta}` : ''}`;
    case 'waiting-ack':
      return `${formatBytes(item.size)} · 100% · ${eta ?? '0.0s left'}`;
    case 'receiving':
      return `${formatBytes(item.size)} · ${pct}% · ${item.speedMBps}${eta ? ` · ${eta}` : ''}`;
    case 'completed':
      return `${formatBytes(item.size)} · ${formatDuration(item.elapsedMs)}`;
    case 'error':
      return `${formatBytes(item.size)} · Failed`;
  }
}

function TransferRow({ item, isSaved, onSaveClick, onShare }: TransferRowProps) {
  const isFinished = item.status === 'completed';

  return (
    <li className="space-y-2.5 p-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink" title={item.name}>
            {item.name}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted">{activeStatusText(item)}</p>
        </div>

        {item.direction === 'receive' && isFinished && item.url && (
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={item.url}
              download={item.name}
              onClick={onSaveClick}
              className={
                isSaved
                  ? 'inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface-high'
                  : 'inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] bg-accent px-3.5 py-2 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90'
              }
            >
              <DownloadSimple size={16} weight="bold" aria-hidden="true" />
              <span>Save</span>
            </a>
            {item.canShare && (
              <button
                type="button"
                onClick={() => void onShare(item)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface-high"
              >
                <ShareNetwork size={16} weight="bold" aria-hidden="true" />
                <span>Share</span>
              </button>
            )}
          </div>
        )}
      </div>

      {!isFinished && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-high">
          <div
            className={
              item.status === 'error'
                ? 'h-full bg-error transition-all duration-100 motion-reduce:transition-none'
                : 'h-full bg-accent transition-all duration-100 motion-reduce:transition-none'
            }
            style={{ width: `${Math.min(100, Math.max(0, item.percent))}%` }}
          />
        </div>
      )}

      {item.error && <p className="text-xs text-error">{item.error}</p>}
    </li>
  );
}
