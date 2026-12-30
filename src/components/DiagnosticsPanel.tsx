import { useEffect, useRef, useState } from 'react';
import { CaretDown, CaretUp, Check, Copy } from '@phosphor-icons/react';
import { formatLogsAsText, type LogEntry } from '../lib/logger';

interface DiagnosticsPanelProps {
  entries: LogEntry[];
}

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function DiagnosticsPanel({ entries }: DiagnosticsPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length, isOpen]);

  const handleCopy = async () => {
    const text = formatLogsAsText(entries);
    const ok = await copyText(text);
    setCopyStatus(ok ? 'copied' : 'failed');
    setTimeout(() => setCopyStatus('idle'), 2000);
  };

  return (
    <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
        <button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          className="flex min-h-[44px] flex-1 items-center justify-between gap-3 rounded-[12px] px-1 text-left text-sm font-semibold text-ink"
        >
          <span className="flex items-center gap-2 font-heading">
            <span>Diagnostics log</span>
            <span className="font-sans text-xs font-medium tabular-nums text-muted">
              · {entries.length} {entries.length === 1 ? 'event' : 'events'}
            </span>
          </span>
          {isOpen ? (
            <CaretUp size={18} weight="bold" className="shrink-0 text-muted" aria-hidden="true" />
          ) : (
            <CaretDown size={18} weight="bold" className="shrink-0 text-muted" aria-hidden="true" />
          )}
        </button>

        {isOpen && (
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={entries.length === 0}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface-high disabled:opacity-50"
          >
            {copyStatus === 'copied' ? (
              <Check size={15} weight="bold" aria-hidden="true" />
            ) : (
              <Copy size={15} weight="bold" aria-hidden="true" />
            )}
            <span>
              {copyStatus === 'copied'
                ? 'Copied'
                : copyStatus === 'failed'
                  ? 'Copy failed'
                  : 'Copy log'}
            </span>
          </button>
        )}
      </div>

      {isOpen && (
        <div
          ref={scrollRef}
          className="max-h-72 overflow-y-auto border-t border-subtle-outline bg-bg p-4 font-mono text-xs leading-relaxed text-ink rounded-b-[20px]"
        >
          {entries.length === 0 ? (
            <p className="text-muted">No events yet.</p>
          ) : (
            <ul className="space-y-1.5">
              {entries.map((entry) => (
                <li
                  key={entry.id}
                  className={
                    entry.level === 'error'
                      ? 'break-words text-error'
                      : entry.level === 'warn'
                        ? 'break-words font-semibold text-ink'
                        : 'break-words text-ink'
                  }
                >
                  <span className="tabular-nums text-muted">[{entry.timestamp}]</span>{' '}
                  <span>{entry.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
