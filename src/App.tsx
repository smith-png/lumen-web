import { useEffect, useState } from 'react';
import { Check, Copy, Lock } from '@phosphor-icons/react';
import { LumenEmblem } from './components/LumenEmblem';

// The Lumen app's project. A publishable key is safe to ship in a page.
const SUPABASE_URL = 'https://phlxguksbibwshimslhi.supabase.co';
const SUPABASE_KEY = 'sb_publishable_UM-ZiO8TOcNuJ2uG2SSZLQ_xxrntm-Q';

interface RoomLink {
  id: number;
  code: string;
  created_at: string;
}

const STEPS = [
  ['Start', 'Long-press a video in Lumen and choose Watch together, or use the button in the player.'],
  ['Share', 'Lumen makes a 6-character code and a link to this site, and records it in the room link log.'],
  ['Open', 'On Android the link opens Lumen directly. Otherwise a page here offers Open in Lumen or the download.'],
  ['Match', 'Lumen looks for the same video on your device. Each person plays their own copy.'],
  ['Watch', 'Play, pause, seek, chat and reactions travel through Supabase. The video is never uploaded.'],
];

const link = (code: string) => `${window.location.origin}/watch/?room=${code}`;

function stamp(value: string) {
  const d = new Date(value);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function LinkLog() {
  const [links, setLinks] = useState<RoomLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pass, setPass] = useState(() => {
    try { return localStorage.getItem('lumen-log-pass') ?? ''; } catch { return ''; }
  });
  const [draft, setDraft] = useState('');

  const unlock = (value: string) => {
    try { localStorage.setItem('lumen-log-pass', value); } catch { /* storage blocked */ }
    setFailed(false);
    setLinks(null);
    setDraft('');
    setPass(value);
  };

  useEffect(() => {
    if (!pass) return;
    let live = true;
    const load = async () => {
      try {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_watch_links`, {
          method: 'POST',
          headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ pass }),
        });
        if (!response.ok) throw new Error(String(response.status));
        const data: RoomLink[] = await response.json();
        if (!live) return;
        setLinks(data);
        setFailed(false);
      } catch {
        if (live) setFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [pass]);

  const copy = async () => {
    const text = (links ?? []).map((l) => `[${stamp(l.created_at)}] ${link(l.code)}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="flex min-h-[60vh] flex-col rounded-[20px] border border-subtle-outline bg-surface-low">
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <h2 className="font-heading text-sm font-semibold">
          Room link log
          <span className="font-sans text-xs font-medium tabular-nums text-muted"> · {links?.length ?? 0}</span>
        </h2>
        <div className="flex gap-2">
        {pass && (
          <button
            type="button"
            onClick={() => unlock('')}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold"
          >
            <Lock size={15} weight="bold" />
            Lock
          </button>
        )}
        <button
          type="button"
          onClick={() => void copy()}
          disabled={!pass || !links?.length}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold disabled:opacity-50"
        >
          {copied ? <Check size={15} weight="bold" /> : <Copy size={15} weight="bold" />}
          {copied ? 'Copied' : 'Copy log'}
        </button>
        </div>
      </div>
      <div className="h-0 flex-1 overflow-y-auto rounded-b-[20px] border-t border-subtle-outline bg-bg p-4 font-mono text-xs leading-relaxed">
        {!pass && (
          <form
            className="flex gap-2 font-sans"
            onSubmit={(e) => { e.preventDefault(); if (draft) unlock(draft); }}
          >
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Passcode"
              aria-label="Log passcode"
              className="min-h-[44px] min-w-0 flex-1 rounded-[12px] border border-subtle-outline bg-surface px-3 text-sm"
            />
            <button type="submit" className="min-h-[44px] rounded-[12px] border border-subtle-outline bg-surface px-4 text-sm font-semibold">
              Unlock
            </button>
          </form>
        )}
        {pass && failed && <p className="text-error">Wrong passcode, or the log could not load.</p>}
        {pass && !failed && links === null && <p className="text-muted">Loading…</p>}
        {pass && links?.length === 0 && <p className="text-muted">No links yet.</p>}
        <ul className="space-y-1.5">
          {pass && links?.map((l) => (
            <li key={l.id} className="break-all">
              <span className="tabular-nums text-muted">[{stamp(l.created_at)}]</span>{' '}
              <a href={link(l.code)} className="hover:text-accent">{link(l.code)}</a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export default function App() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-bg lg:grid lg:max-w-6xl lg:grid-cols-[2fr_3fr] lg:content-start lg:items-stretch lg:gap-x-6 px-5 py-10 font-sans text-ink">
      <header className="flex items-center gap-3 lg:col-span-2">
        <LumenEmblem />
        <span className="font-brand text-2xl lowercase">lumen</span>
      </header>
      <div className="lg:col-span-2">
        <h1 className="font-heading text-3xl font-bold">Watch together</h1>
        <p className="mt-2 text-muted">Watch the same video in sync with friends, using Lumen on Android.</p>
      </div>
      <ol className="divide-y divide-subtle-outline rounded-[20px] border border-subtle-outline bg-surface-low">
        {STEPS.map(([title, text], index) => (
          <li key={title} className="flex gap-3 px-4 py-3">
            <span className="font-mono text-sm text-accent">{index + 1}</span>
            <div>
              <h3 className="font-heading font-semibold">{title}</h3>
              <p className="text-sm text-muted">{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <LinkLog />
    </main>
  );
}
