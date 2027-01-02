import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowSquareOut,
  Check,
  Copy,
  FileVideo,
  Lock,
  PlayCircle,
  ShareNetwork,
  UsersThree,
  Warning,
} from '@phosphor-icons/react';
import { LumenEmblem } from './components/LumenEmblem';

// The Lumen app's project. A publishable key is safe to ship in a page.
const SUPABASE_URL = 'https://phlxguksbibwshimslhi.supabase.co';
const SUPABASE_KEY = 'sb_publishable_UM-ZiO8TOcNuJ2uG2SSZLQ_xxrntm-Q';

interface RoomLink {
  id: number;
  code: string;
  created_at: string;
  creator: string | null;
  seen_at: string | null;
  ended_at: string | null;
}

const TWELVE_MINUTES_MS = 12 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

function linkStatus(room: RoomLink, now: number): 'Active' | 'Ended' | null {
  if (!room.seen_at && !room.ended_at) return null;
  if (room.ended_at) return 'Ended';
  if (room.seen_at && now - new Date(room.seen_at).getTime() > TWELVE_MINUTES_MS) return 'Ended';
  if (now - new Date(room.created_at).getTime() > TWELVE_HOURS_MS) return 'Ended';
  return 'Active';
}

const STEP_ICONS = [PlayCircle, ShareNetwork, ArrowSquareOut, FileVideo, UsersThree] as const;

const STEPS: ReadonlyArray<readonly [string, string]> = [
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

function relativeTime(value: string, now: number): string {
  const ms = now - new Date(value).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'Just now';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const d = new Date(value);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

function dateGroupLabel(value: string, now: number): string {
  const d = new Date(value);
  const ref = new Date(now);
  const startOfDay = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const diffDays = Math.round((startOfDay(ref) - startOfDay(d)) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  const sameYear = d.getFullYear() === ref.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

function syncSystemTheme() {
  const apply = () => {
    let saved = 'system';
    try {
      const raw = localStorage.getItem('lumen.theme');
      if (raw === 'light' || raw === 'dark' || raw === 'system') saved = raw;
    } catch {
      /* storage blocked */
    }
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = saved === 'dark' || (saved === 'system' && prefersDark);
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#000000' : '#FFFFFF');
  };
  apply();
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (!mq) return () => {};
  const onChange = () => apply();
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

type LogFilter = 'all' | 'live';

function LinkLog() {
  const [links, setLinks] = useState<RoomLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedCardId, setCopiedCardId] = useState<number | null>(null);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [newIds, setNewIds] = useState<Set<number>>(() => new Set());
  const [pass, setPass] = useState(() => {
    try {
      return localStorage.getItem('lumen-log-pass') ?? '';
    } catch {
      return '';
    }
  });
  const [draft, setDraft] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef(0);
  const seenIdsRef = useRef<Set<number>>(new Set());
  const hasLoadedOnceRef = useRef(false);
  const cardCopyTimerRef = useRef<number | null>(null);

  const unlock = (value: string) => {
    try {
      localStorage.setItem('lumen-log-pass', value);
    } catch {
      /* storage blocked */
    }
    seenIdsRef.current.clear();
    hasLoadedOnceRef.current = false;
    savedScrollTopRef.current = 0;
    setNewIds(new Set());
    setFailed(false);
    setLinks(null);
    setDraft('');
    setPass(value);
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      if (cardCopyTimerRef.current !== null) {
        window.clearTimeout(cardCopyTimerRef.current);
      }
    };
  }, []);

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

        if (listScrollRef.current) {
          savedScrollTopRef.current = listScrollRef.current.scrollTop;
        }
        if (hasLoadedOnceRef.current) {
          const arrived = new Set<number>();
          for (const item of data) {
            if (!seenIdsRef.current.has(item.id)) arrived.add(item.id);
          }
          setNewIds(arrived);
        } else {
          hasLoadedOnceRef.current = true;
          setNewIds(new Set());
        }
        for (const item of data) {
          seenIdsRef.current.add(item.id);
        }

        setLinks(data);
        setNow(Date.now());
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

  useLayoutEffect(() => {
    const el = listScrollRef.current;
    if (el && savedScrollTopRef.current > 0) {
      el.scrollTop = savedScrollTopRef.current;
    }
  }, [links]);

  const copy = async () => {
    const currentNow = Date.now();
    const text = (links ?? [])
      .map((l) => {
        const creator = l.creator?.trim() || 'Unknown';
        const status = linkStatus(l, currentNow);
        return `[${stamp(l.created_at)}] ${link(l.code)} · ${creator}${status ? ` · ${status}` : ''}`;
      })
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const copyRoomLink = async (room: RoomLink) => {
    try {
      await navigator.clipboard.writeText(link(room.code));
      setCopiedCardId(room.id);
      if (cardCopyTimerRef.current !== null) {
        window.clearTimeout(cardCopyTimerRef.current);
      }
      cardCopyTimerRef.current = window.setTimeout(() => {
        setCopiedCardId(null);
        cardCopyTimerRef.current = null;
      }, 1800);
    } catch {
      setCopiedCardId(null);
    }
  };

  const liveCount = useMemo(
    () => (links ? links.filter((l) => linkStatus(l, now) === 'Active').length : 0),
    [links, now],
  );

  const visibleLinks = useMemo(() => {
    if (!links) return [];
    if (filter === 'live') return links.filter((l) => linkStatus(l, now) === 'Active');
    return links;
  }, [links, filter, now]);

  const groupedLinks = useMemo(() => {
    const groups: Array<{ label: string; items: RoomLink[] }> = [];
    for (const item of visibleLinks) {
      const label = dateGroupLabel(item.created_at, now);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.items.push(item);
      } else {
        groups.push({ label, items: [item] });
      }
    }
    return groups;
  }, [visibleLinks, now]);

  return (
    <section
      aria-label="Room link log"
      className="flex h-[clamp(420px,65dvh,640px)] flex-col overflow-hidden rounded-[24px] border border-subtle-outline bg-surface-low lumen-glow"
    >
      <div className="shrink-0 space-y-2.5 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="font-heading text-base font-semibold text-ink">Room link log</h2>
            <span className="font-sans text-xs font-medium tabular-nums text-muted">
              {links ? `${links.length} total` : 'Locked'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {pass && (
              <button
                type="button"
                onClick={() => unlock('')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink transition-colors hover:bg-surface-high whitespace-nowrap shrink-0"
              >
                <Lock size={14} weight="bold" />
                <span>Lock</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void copy()}
              disabled={!pass || !links?.length}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink transition-colors hover:bg-surface-high disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {copied ? <Check size={14} weight="bold" /> : <Copy size={14} weight="bold" />}
              <span>{copied ? 'Copied' : 'Copy log'}</span>
            </button>
          </div>
        </div>

        {pass && (
          <div
            role="tablist"
            aria-label="Filter room links"
            className="inline-flex items-center gap-1 rounded-[12px] border border-subtle-outline bg-bg p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              onClick={() => setFilter('all')}
              className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-[8px] px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                filter === 'all'
                  ? 'bg-accent text-on-accent'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <span>All</span>
              {links !== null && <span className="tabular-nums opacity-80">{links.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'live'}
              onClick={() => setFilter('live')}
              className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-[8px] px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                filter === 'live'
                  ? 'bg-accent text-on-accent'
                  : 'text-muted hover:text-ink'
              }`}
            >
              <span>Live</span>
              {links !== null && <span className="tabular-nums opacity-80">{liveCount}</span>}
            </button>
          </div>
        )}
      </div>

      <div
        ref={listScrollRef}
        onScroll={() => {
          if (listScrollRef.current) {
            savedScrollTopRef.current = listScrollRef.current.scrollTop;
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto lumen-scroll border-t border-subtle-outline bg-bg p-3 sm:p-4"
      >
        {!pass && (
          <div className="flex min-h-full items-center justify-center p-2">
            <form
              className="w-full max-w-sm space-y-3 rounded-[20px] border border-subtle-outline bg-surface-low p-5"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft) unlock(draft);
              }}
            >
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-container text-accent">
                  <Lock size={16} weight="bold" />
                </span>
                <div>
                  <h3 className="font-heading text-sm font-semibold text-ink">Unlock room log</h3>
                  <p className="text-xs text-muted">Enter the log passcode to inspect rooms.</p>
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="password"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Passcode"
                  aria-label="Log passcode"
                  className="min-h-[44px] min-w-0 flex-1 rounded-[12px] border border-subtle-outline bg-surface px-3 text-sm text-ink placeholder:text-muted"
                />
                <button
                  type="submit"
                  className="min-h-[44px] shrink-0 rounded-[12px] bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
                >
                  Unlock
                </button>
              </div>
            </form>
          </div>
        )}

        {pass && failed && (
          <div className="flex min-h-full items-center justify-center p-2">
            <div className="w-full max-w-sm space-y-3 rounded-[20px] border border-subtle-outline bg-surface-low p-5 text-center">
              <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-error-container text-error">
                <Warning size={18} weight="bold" />
              </span>
              <div className="space-y-1">
                <h3 className="font-heading text-sm font-semibold text-ink">Could not load log</h3>
                <p className="text-xs text-error">Wrong passcode, or the log could not load.</p>
              </div>
              <button
                type="button"
                onClick={() => unlock('')}
                className="inline-flex min-h-[40px] items-center justify-center rounded-[12px] border border-subtle-outline bg-surface px-4 text-xs font-semibold text-ink transition-colors hover:bg-surface-high"
              >
                Enter another passcode
              </button>
            </div>
          </div>
        )}

        {pass && !failed && links === null && (
          <div className="space-y-2.5" aria-label="Loading room links">
            {[0, 1, 2, 3].map((slot) => (
              <div
                key={slot}
                className="h-[88px] rounded-[16px] border border-subtle-outline bg-surface-low/80 p-3.5 animate-pulse"
              >
                <div className="flex items-center justify-between">
                  <div className="h-5 w-24 rounded-md bg-surface-high" />
                  <div className="h-5 w-14 rounded-full bg-surface-high" />
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <div className="h-3.5 w-32 rounded-md bg-surface-high" />
                  <div className="h-7 w-28 rounded-lg bg-surface-high" />
                </div>
              </div>
            ))}
          </div>
        )}

        {pass && !failed && links !== null && visibleLinks.length === 0 && (
          <div className="flex min-h-full items-center justify-center p-4 text-center">
            <div className="space-y-2">
              <p className="text-sm font-medium text-muted">
                {links.length === 0 ? 'No links yet.' : 'No live rooms right now.'}
              </p>
              {links.length > 0 && filter === 'live' && (
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="inline-flex min-h-[38px] items-center rounded-[10px] border border-subtle-outline bg-surface px-3.5 text-xs font-semibold text-ink transition-colors hover:bg-surface-high"
                >
                  Show all rooms
                </button>
              )}
            </div>
          </div>
        )}

        {pass && !failed && links !== null && groupedLinks.length > 0 && (
          <div className="space-y-5">
            {groupedLinks.map((group) => (
              <div key={group.label}>
                <h3 className="sticky top-0 z-10 -mx-1 mb-2 bg-bg/90 px-1 py-1 font-heading text-xs font-semibold text-muted backdrop-blur-sm">
                  {group.label}
                </h3>
                <ul className="space-y-2.5">
                  {group.items.map((l) => {
                    const creator = l.creator?.trim() || 'Unknown';
                    const status = linkStatus(l, now);
                    const isLive = status === 'Active';
                    const isNew = newIds.has(l.id);
                    const isCardCopied = copiedCardId === l.id;

                    return (
                      <li
                        key={l.id}
                        className={`rounded-[16px] border border-subtle-outline bg-surface-low p-3.5 transition-colors hover:border-outline ${
                          isNew ? 'animate-rise' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-heading text-xl font-bold tracking-[0.14em] tabular-nums text-ink">
                            {l.code}
                          </span>
                          {status && (
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap shrink-0 ${
                                isLive
                                  ? 'bg-accent-container text-accent'
                                  : 'border border-subtle-outline bg-surface text-muted'
                              }`}
                            >
                              {isLive && (
                                <span
                                  className="h-1.5 w-1.5 rounded-full bg-accent"
                                  aria-hidden="true"
                                />
                              )}
                              <span>{isLive ? 'Live' : 'Ended'}</span>
                            </span>
                          )}
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                            <span className="truncate font-medium text-ink/85">{creator}</span>
                            <span aria-hidden="true">·</span>
                            <time
                              dateTime={l.created_at}
                              title={stamp(l.created_at)}
                              className="tabular-nums whitespace-nowrap shrink-0"
                            >
                              {relativeTime(l.created_at, now)}
                            </time>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void copyRoomLink(l)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[10px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink transition-colors hover:bg-surface-high whitespace-nowrap"
                            >
                              {isCardCopied ? (
                                <Check size={13} weight="bold" className="text-accent" />
                              ) : (
                                <Copy size={13} weight="bold" />
                              )}
                              <span>{isCardCopied ? 'Copied' : 'Copy'}</span>
                            </button>
                            <a
                              href={link(l.code)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[10px] bg-accent px-3 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90 whitespace-nowrap"
                            >
                              <span>Open</span>
                              <ArrowSquareOut size={13} weight="bold" />
                            </a>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default function App() {
  useEffect(() => syncSystemTheme(), []);

  return (
    <div className="min-h-dvh bg-bg font-sans text-ink">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[360px] bg-[radial-gradient(ellipse_60%_55%_at_50%_-10%,color-mix(in_srgb,var(--lumen-accent)_16%,transparent),transparent)]"
      />

      <header className="sticky top-0 z-30 border-b border-subtle-outline bg-bg/75 backdrop-blur-xl pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 safe-x sm:px-6">
          <a
            href="/"
            className="inline-flex min-h-[40px] items-center gap-2 rounded-full px-2 -ml-2 text-sm font-semibold text-muted transition-colors hover:text-ink whitespace-nowrap shrink-0"
          >
            <ArrowLeft size={16} weight="bold" />
            <span>Back to Lumen</span>
          </a>

          <a
            href="/"
            className="flex items-center gap-2.5 text-ink whitespace-nowrap shrink-0"
          >
            <LumenEmblem className="!h-7 sm:!h-8" />
            <span className="font-brand text-xl lowercase">lumen</span>
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-6xl safe-x pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-7 sm:px-6 sm:pt-10">
        <div className="max-w-2xl">
          <h1 className="font-heading text-3xl font-bold tracking-tight text-ink sm:text-4xl text-balance">
            Watch together
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-muted sm:text-base">
            Watch the same video in sync with friends, using Lumen on Android.
          </p>
        </div>

        <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
          <section
            aria-label="How Watch together works"
            className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6"
          >
            <h2 className="font-heading text-base font-semibold text-ink">How a room works</h2>
            <ol className="mt-5">
              {STEPS.map(([title, text], index) => {
                const Icon = STEP_ICONS[index];
                const isLast = index === STEPS.length - 1;
                return (
                  <li key={title} className={`relative flex gap-4 ${isLast ? '' : 'pb-6'}`}>
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="absolute left-[19px] top-10 bottom-0 w-px bg-subtle-outline"
                      />
                    )}
                    <span className="relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-subtle-outline bg-surface text-accent">
                      <Icon size={18} weight="bold" />
                    </span>
                    <div className="min-w-0 pt-1">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs font-medium tabular-nums text-muted">
                          0{index + 1}
                        </span>
                        <h3 className="font-heading text-base font-semibold text-ink">{title}</h3>
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-muted">{text}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          <LinkLog />
        </div>
      </main>
    </div>
  );
}
