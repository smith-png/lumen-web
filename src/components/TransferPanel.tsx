import { useRef, useState } from 'react';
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
    <div className="space-y-5">
      <div className="rounded border border-neutral-300 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">Send files</h2>
            <p className="text-xs text-neutral-600">
              Max 300 MB per file. Multiple files are sent one at a time in 16 KB chunks.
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
              className="rounded border border-neutral-900 bg-neutral-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Choose files
            </button>
          </div>
        </div>
      </div>

      {shareError && (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          {shareError}
        </div>
      )}

      {outgoing.length > 0 && (
        <section className="rounded border border-neutral-300 bg-white">
          <div className="border-b border-neutral-200 px-4 py-2.5">
            <h3 className="text-sm font-semibold text-neutral-900">Sent ({outgoing.length})</h3>
          </div>
          <ul className="divide-y divide-neutral-200">
            {outgoing.map((item) => (
              <TransferRow key={item.id} item={item} onShare={handleShare} />
            ))}
          </ul>
        </section>
      )}

      {incoming.length > 0 && (
        <section className="rounded border border-neutral-300 bg-white">
          <div className="border-b border-neutral-200 px-4 py-2.5">
            <h3 className="text-sm font-semibold text-neutral-900">Received ({incoming.length})</h3>
          </div>
          <ul className="divide-y divide-neutral-200">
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
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-neutral-900" title={item.name}>
            {item.name}
          </p>
          <p className="text-xs text-neutral-600">
            {formatBytes(item.size)} · {statusLabel(item.status)} · {pct}% · {item.speedMBps} ·{' '}
            {formatDuration(item.elapsedMs)}
          </p>
        </div>

        {item.direction === 'receive' && item.status === 'completed' && item.url && (
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={item.url}
              download={item.name}
              className="rounded border border-neutral-900 bg-neutral-900 px-3 py-1 text-xs font-medium text-white hover:bg-neutral-800"
            >
              Save
            </a>
            {item.canShare && (
              <button
                type="button"
                onClick={() => void onShare(item)}
                className="rounded border border-neutral-300 bg-white px-3 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-100"
              >
                Share
              </button>
            )}
          </div>
        )}
      </div>

      <div className="h-2 w-full overflow-hidden rounded bg-neutral-200">
        <div
          className={
            item.status === 'error'
              ? 'h-full bg-red-600 transition-all duration-100'
              : item.status === 'completed'
                ? 'h-full bg-neutral-900 transition-all duration-100'
                : 'h-full bg-neutral-600 transition-all duration-100'
          }
          style={{ width: `${Math.min(100, Math.max(0, item.percent))}%` }}
        />
      </div>

      {item.error && <p className="text-xs text-red-700">{item.error}</p>}
    </li>
  );
}
