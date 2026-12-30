import { useRef, useState } from 'react';
import { DownloadSimple, ShareNetwork, UploadSimple, WarningCircle } from '@phosphor-icons/react';
import type { TransferItem } from '../lib/fileTransfer';
import { formatBytes, formatDuration } from '../lib/protocol';

interface TransferPanelProps {
  items: TransferItem[];
  disabled: boolean;
  onFilesSelected: (files: FileList) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export function TransferPanel({ items, disabled, onFilesSelected, onLog }: TransferPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onFilesSelected(files);
    }
    e.target.value = '';
  };

  const handleShare = async (item: TransferItem) => {
    if (!item.blob) return;
    setShareError(null);
    try {
      const file = new File([item.blob], item.name, {
        type: item.mime || 'application/octet-stream',
      });
      await navigator.share({ files: [file], title: item.name });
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

  const outgoing = items.filter((item) => item.direction === 'send');
  const incoming = items.filter((item) => item.direction === 'receive');

  return (
    <div className="space-y-4">
      <div className="rounded-[20px] border border-subtle-outline bg-surface-low p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-heading text-base font-semibold text-ink">Send files</h2>
            <p className="mt-1 text-xs text-muted">
              Max <span className="tabular-nums">300 MB</span> per file. Multiple files are sent one at a time in{' '}
              <span className="tabular-nums">16 KB</span> chunks.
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

      {outgoing.length > 0 && (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
          <div className="border-b border-subtle-outline px-4 py-3 sm:px-5">
            <h3 className="font-heading text-sm font-semibold text-ink">
              Sent <span className="tabular-nums text-muted">({outgoing.length})</span>
            </h3>
          </div>
          <ul className="divide-y divide-subtle-outline">
            {outgoing.map((item) => (
              <TransferRow key={item.id} item={item} onShare={handleShare} />
            ))}
          </ul>
        </section>
      )}

      {incoming.length > 0 && (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
          <div className="border-b border-subtle-outline px-4 py-3 sm:px-5">
            <h3 className="font-heading text-sm font-semibold text-ink">
              Received <span className="tabular-nums text-muted">({incoming.length})</span>
            </h3>
          </div>
          <ul className="divide-y divide-subtle-outline">
            {incoming.map((item) => (
              <TransferRow key={item.id} item={item} onShare={handleShare} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface TransferRowProps {
  item: TransferItem;
  onShare: (item: TransferItem) => Promise<void>;
}

function statusLabel(status: TransferItem['status']): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'sending':
      return 'Sending';
    case 'waiting-ack':
      return 'Verifying';
    case 'receiving':
      return 'Receiving';
    case 'completed':
      return 'Done';
    case 'error':
      return 'Failed';
  }
}

function TransferRow({ item, onShare }: TransferRowProps) {
  const pct = Math.round(item.percent);

  return (
    <li className="space-y-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink" title={item.name}>
            {item.name}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted">
            {formatBytes(item.size)} · {statusLabel(item.status)} · {pct}% · {item.speedMBps} ·{' '}
            {formatDuration(item.elapsedMs)}
          </p>
        </div>

        {item.direction === 'receive' && item.status === 'completed' && item.url && (
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={item.url}
              download={item.name}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] bg-accent px-3.5 py-2 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90"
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

      {item.error && <p className="text-xs text-error">{item.error}</p>}
    </li>
  );
}
