import { useEffect, useRef, useState } from 'react';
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
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [entries.length]);

  const handleCopy = async () => {
    const text = formatLogsAsText(entries);
    const ok = await copyText(text);
    setCopyStatus(ok ? 'copied' : 'failed');
    setTimeout(() => setCopyStatus('idle'), 2000);
  };

  return (
    <section className="mt-6 rounded border border-neutral-300 bg-white">
      <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-neutral-900">Diagnostics log</h2>
        <button
          type="button"
          onClick={() => void handleCopy()}
          disabled={entries.length === 0}
          className="rounded border border-neutral-300 bg-neutral-50 px-2.5 py-1 text-xs font-medium text-neutral-800 hover:bg-neutral-100 disabled:opacity-50"
        >
          {copyStatus === 'copied'
            ? 'Copied'
            : copyStatus === 'failed'
              ? 'Copy failed'
              : 'Copy log'}
        </button>
      </div>
      <div
        ref={scrollRef}
        className="max-h-72 overflow-y-auto bg-neutral-50 p-3 font-mono text-xs leading-relaxed text-neutral-800"
      >
        {entries.length === 0 ? (
          <p className="text-neutral-500">No events yet.</p>
        ) : (
          <ul className="space-y-1">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className={
                  entry.level === 'error'
                    ? 'break-words text-red-700'
                    : entry.level === 'warn'
                      ? 'break-words text-amber-800'
                      : 'break-words text-neutral-800'
                }
              >
                <span className="text-neutral-500">[{entry.timestamp}]</span>{' '}
                <span>{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
