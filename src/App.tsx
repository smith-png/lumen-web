import { useEffect, useState } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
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
  ['Share', 'Lumen makes a 6-character code and a link to this site, and records it in the log below.'],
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

  useEffect(() => {
    const load = async () => {
      try {
        const response = await fetch(
          `${SUPABASE_URL}/rest/v1/watch_links?select=id,code,created_at&order=created_at.desc&limit=200`,
          { headers: { apikey: SUPABASE_KEY } },
        );
        if (!response.ok) throw new Error(String(response.status));
        setLinks(await response.json());
        setFailed(false);
      } catch {
        setFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(timer);
  }, []);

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
    <section className="rounded-[20px] border border-subtle-outline bg-surface-low">
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <h2 className="font-heading text-sm font-semibold">
          Room link log
          <span className="font-sans text-xs font-medium tabular-nums text-muted"> · {links?.length ?? 0}</span>
        </h2>
        <button
          type="button"
          onClick={() => void copy()}
          disabled={!links?.length}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold disabled:opacity-50"
        >
          {copied ? <Check size={15} weight="bold" /> : <Copy size={15} weight="bold" />}
          {copied ? 'Copied' : 'Copy log'}
        </button>
      </div>
      <div className="max-h-96 overflow-y-auto rounded-b-[20px] border-t border-subtle-outline bg-bg p-4 font-mono text-xs leading-relaxed">
        {failed && <p className="text-error">Could not load the log. Trying again.</p>}
        {!failed && links === null && <p className="text-muted">Loading…</p>}
        {links?.length === 0 && <p className="text-muted">No links yet.</p>}
        <ul className="space-y-1.5">
          {links?.map((l) => (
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
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-bg px-5 py-10 font-sans text-ink">
      <header className="flex items-center gap-3">
        <LumenEmblem />
        <span className="font-brand text-2xl lowercase">lumen</span>
      </header>
      <div>
        <h1 className="font-heading text-3xl font-bold">Watch together</h1>
        <p className="mt-2 text-muted">Watch the same video in sync with friends, using Lumen on Android.</p>
      </div>
      <ol className="space-y-3">
        {STEPS.map(([title, text], index) => (
          <li key={title} className="flex gap-3 rounded-[16px] border border-subtle-outline bg-surface-low p-4">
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
