import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCounterClockwise,
  ArrowLeft,
  Broadcast,
  CaretRight,
  Check,
  Copy,
  GameController,
  GearSix,
  PlugsConnected,
  Timer,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { LumenEmblem } from './components/LumenEmblem';
import { QrCode } from './components/QrCode';
import { SettingsSheet } from './components/SettingsSheet';
import { TransferPanel } from './components/TransferPanel';
import { FileTransferController, type TransferItem } from './lib/fileTransfer';
import {
  formatTimestamp,
  sanitizeLogMessage,
  type LogEntry,
  type LogLevel,
} from './lib/logger';
import {
  buildJoinLink,
  generateCode,
  isValidCode,
  normalizeCode,
} from './lib/protocol';
import { getSupabaseEnvStatus } from './lib/supabaseClient';
import {
  WebRTCSession,
  type SessionPhase,
  type SessionRole,
} from './lib/webrtcSession';
import { useThemePreferences } from './theme/useThemePreferences';

type AppRoute = 'home' | 'share' | 'timers' | 'games';
type ShareScreenMode = 'home' | 'session';

function parseRouteFromHash(hash: string): AppRoute {
  const cleaned = hash.replace(/^#\/?/, '').toLowerCase().split('?')[0];
  if (cleaned === 'share') return 'share';
  if (cleaned === 'timers') return 'timers';
  if (cleaned === 'games') return 'games';
  return 'home';
}

function routeToHash(route: AppRoute): string {
  return route === 'home' ? '#/' : `#/${route}`;
}

function routeTitle(route: AppRoute): string {
  switch (route) {
    case 'home':
      return 'Lumen';
    case 'share':
      return 'Nearby Share';
    case 'timers':
      return 'Timers';
    case 'games':
      return 'Games';
  }
}

function plainPhaseLabel(phase: SessionPhase): string {
  switch (phase) {
    case 'waiting-for-peer':
      return 'Waiting';
    case 'subscribing':
    case 'connecting':
      return 'Connecting';
    case 'connected':
      return 'Connected';
    case 'disconnected':
    case 'failed':
    case 'busy':
      return 'Disconnected';
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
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

export default function App() {
  const envStatus = useMemo(() => getSupabaseEnvStatus(), []);
  const { theme, setTheme } = useThemePreferences();

  const [route, setRoute] = useState<AppRoute>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('code')) return 'share';
    return parseRouteFromHash(window.location.hash);
  });
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [shareScreen, setShareScreen] = useState<ShareScreenMode>('home');
  const [role, setRole] = useState<SessionRole | null>(null);
  const [code, setCode] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);

  const [phase, setPhase] = useState<SessionPhase>('subscribing');
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [copyLinkStatus, setCopyLinkStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmNewSession, setConfirmNewSession] = useState(false);

  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const nextLogIdRef = useRef(1);
  const sessionRef = useRef<WebRTCSession | null>(null);
  const transferRef = useRef<FileTransferController | null>(null);
  const autoJoinedRef = useRef(false);

  const navigate = useCallback((nextRoute: AppRoute) => {
    const targetHash = routeToHash(nextRoute);
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setRoute(nextRoute);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseRouteFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const appendLog = useCallback((level: LogLevel, message: string) => {
    const entry: LogEntry = {
      id: nextLogIdRef.current++,
      timestamp: formatTimestamp(),
      level,
      message: sanitizeLogMessage(message),
    };
    setLogs((prev) => [...prev, entry]);
  }, []);

  const clearUrlCode = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('code')) {
        url.searchParams.delete('code');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // Ignore history API issues
    }
  }, []);

  const teardownActive = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.destroy();
      sessionRef.current = null;
    }
    if (transferRef.current) {
      transferRef.current.dispose();
      transferRef.current = null;
    }
    setDeadlineMs(null);
    setSecondsLeft(null);
    setConnectionWarning(null);
    setConfirmDisconnect(false);
    setConfirmNewSession(false);
    setSavedIds(new Set());
    setTransfers([]);
  }, []);

  const startSession = useCallback(
    (targetCode: string, targetRole: SessionRole) => {
      teardownActive();

      setShareScreen('session');
      setRole(targetRole);
      setCode(targetCode);
      setPhase('subscribing');
      setCopyLinkStatus('idle');
      setJoinError(null);

      const transferCtrl = new FileTransferController(
        (items) => setTransfers(items),
        appendLog,
      );
      transferRef.current = transferCtrl;

      const session = new WebRTCSession(targetCode, targetRole, {
        onPhaseChange: (nextPhase) => {
          setPhase(nextPhase);
          if (nextPhase !== 'connected') {
            setConfirmDisconnect(false);
          }
        },
        onCandidateInfo: () => {
          // Candidate info is logged in diagnostics by WebRTCSession
        },
        onDataChannelOpen: (channel) => {
          transferCtrl.setChannel(channel);
        },
        onDataChannelMessage: (data) => {
          transferCtrl.handleIncomingMessage(data);
        },
        onDataChannelClose: (reason) => {
          transferCtrl.handleDisconnect(reason);
        },
        onConnectionWarning: (warning) => setConnectionWarning(warning),
        onTimeoutDeadline: (deadline) => setDeadlineMs(deadline),
        onLog: appendLog,
      });

      sessionRef.current = session;
      session.start();
    },
    [appendLog, teardownActive],
  );

  // Auto-join when opened with /?code=XXXXXX
  useEffect(() => {
    if (autoJoinedRef.current) return;
    autoJoinedRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const rawCode = params.get('code');
    if (!rawCode) return;

    try {
      const url = new URL(window.location.href);
      if (parseRouteFromHash(url.hash) !== 'share') {
        url.hash = '#/share';
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // Ignore history API issues
    }
    setRoute('share');

    const normalized = normalizeCode(rawCode);
    if (!isValidCode(normalized)) {
      setJoinInput(rawCode);
      setJoinError('The link contains an invalid 6-character code.');
      appendLog('warn', 'Ignored invalid ?code= URL parameter');
      return;
    }

    setJoinInput(normalized);
    if (!envStatus.configured) {
      appendLog('error', `Cannot auto-join ${normalized}: missing Supabase environment variables`);
      return;
    }

    appendLog('info', `Auto-joining code ${normalized} from link`);
    startSession(normalized, 'joiner');
  }, [appendLog, envStatus.configured, startSession]);

  // Countdown display during 20s timeout
  useEffect(() => {
    if (deadlineMs === null) {
      setSecondsLeft(null);
      return;
    }

    const update = () => {
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
    };
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [deadlineMs]);

  const activeTransferCount = transfers.filter(
    (t) =>
      t.status === 'queued' ||
      t.status === 'sending' ||
      t.status === 'waiting-ack' ||
      t.status === 'receiving',
  ).length;

  const readyReceivedItems = transfers.filter(
    (t) => t.direction === 'receive' && t.status === 'completed' && Boolean(t.url),
  );

  const hasRunningTransfer = activeTransferCount > 0;
  const hasUnsavedReceived = readyReceivedItems.some((t) => !savedIds.has(t.id));

  // Warn before closing or reloading while a transfer is running or received files are unsaved
  useEffect(() => {
    if (!hasRunningTransfer && !hasUnsavedReceived) return;

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasRunningTransfer, hasUnsavedReceived]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      teardownActive();
    };
  }, [teardownActive]);

  const handleCreate = () => {
    clearUrlCode();
    const newCode = generateCode();
    startSession(newCode, 'creator');
    navigate('share');
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeCode(joinInput);
    if (!isValidCode(normalized)) {
      setJoinError('Enter a valid 6-character code (A–Z without I/L/O, digits 2–9).');
      return;
    }
    setJoinError(null);
    startSession(normalized, 'joiner');
    navigate('share');
  };

  const handleBackToStart = () => {
    teardownActive();
    clearUrlCode();
    setShareScreen('home');
    setRole(null);
    setCode('');
    setCopyLinkStatus('idle');
    appendLog('info', 'Returned to start screen');
  };

  const performDisconnect = () => {
    setConfirmDisconnect(false);
    if (readyReceivedItems.length > 0) {
      if (sessionRef.current) {
        sessionRef.current.destroy();
        sessionRef.current = null;
      }
      transferRef.current?.handleDisconnect('Disconnected.');
      setDeadlineMs(null);
      setSecondsLeft(null);
      setConnectionWarning(null);
      setPhase('disconnected');
      appendLog('info', 'Disconnected by user (received files kept)');
    } else {
      handleBackToStart();
    }
  };

  const handleDisconnectClick = () => {
    if (hasRunningTransfer) {
      setConfirmDisconnect(true);
      return;
    }
    performDisconnect();
  };

  const handleNewSessionClick = () => {
    if (hasUnsavedReceived) {
      setConfirmNewSession(true);
      return;
    }
    handleBackToStart();
  };

  const handleTryAgain = () => {
    if (role === 'joiner' && isValidCode(code)) {
      appendLog('info', `Retrying join for code ${code}`);
      startSession(code, 'joiner');
    } else if (role === 'creator') {
      const nextCode = isValidCode(code) ? code : generateCode();
      appendLog('info', `Retrying create session for code ${nextCode}`);
      startSession(nextCode, 'creator');
    } else {
      handleBackToStart();
    }
  };

  const handleCopyLink = async () => {
    const link = buildJoinLink(code);
    const ok = await copyToClipboard(link);
    setCopyLinkStatus(ok ? 'copied' : 'failed');
    setTimeout(() => setCopyLinkStatus('idle'), 2000);
  };

  const handleFilesSelected = useCallback((files: FileList | File[]) => {
    transferRef.current?.enqueueFiles(files);
  }, []);

  const handleMarkSaved = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setSavedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        next.add(id);
      }
      return next;
    });
  }, []);

  const joinLink = useMemo(() => (code ? buildJoinLink(code) : ''), [code]);

  const isShareActive =
    shareScreen === 'session' &&
    (phase === 'subscribing' ||
      phase === 'waiting-for-peer' ||
      phase === 'connecting' ||
      phase === 'connected');

  const showPairingView =
    shareScreen === 'session' &&
    (phase === 'subscribing' || phase === 'waiting-for-peer' || phase === 'connecting');

  const showErrorView =
    shareScreen === 'session' && (phase === 'failed' || phase === 'busy');

  const showTransferView =
    shareScreen === 'session' && (phase === 'connected' || phase === 'disconnected');

  return (
    <div className="flex min-h-dvh flex-col bg-bg text-ink">
      <header className="safe-top sticky top-0 z-30 shrink-0 border-b border-subtle-outline bg-bg">
        <div className="safe-x mx-auto flex h-16 max-w-[1100px] items-center justify-between gap-3">
          {route === 'home' ? (
            <div className="flex min-w-0 items-center gap-3">
              <LumenEmblem />
              <span className="font-brand text-[24px] font-medium leading-none text-ink whitespace-nowrap sm:text-[26px]">
                lumen
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => navigate('home')}
                aria-label="Back to Home"
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[12px] border border-subtle-outline bg-surface-low text-ink transition-colors hover:bg-surface"
              >
                <ArrowLeft size={20} weight="bold" aria-hidden="true" />
              </button>
              <h1 className="truncate font-heading text-base font-bold text-ink">
                {routeTitle(route)}
              </h1>
            </div>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open appearance settings"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[12px] border border-subtle-outline bg-surface-low text-ink transition-colors hover:bg-surface"
          >
            <GearSix size={20} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </header>

      <main className="safe-x safe-bottom mx-auto flex w-full max-w-[1100px] flex-1 flex-col py-6">
        <div className="my-auto w-full">
          {isShareActive && route !== 'share' && (
            <div className="mb-5">
              <button
                type="button"
                onClick={() => navigate('share')}
                className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[16px] border border-outline bg-accent-container px-4 py-2.5 text-left text-ink transition-opacity hover:opacity-90"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Broadcast
                    size={18}
                    weight="bold"
                    className="shrink-0 text-ink"
                    aria-hidden="true"
                  />
                  <span className="truncate text-sm font-semibold">
                    Sharing active
                    <span className="ml-2 font-normal tabular-nums text-muted">
                      · {code} ·{' '}
                      {phase === 'connected' && activeTransferCount > 0
                        ? `${activeTransferCount} transferring`
                        : plainPhaseLabel(phase)}
                    </span>
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-ink">
                  <span>Return</span>
                  <CaretRight size={14} weight="bold" aria-hidden="true" />
                </span>
              </button>
            </div>
          )}

          {route === 'home' && (
            <div className="space-y-4">
              {!envStatus.configured && (
                <section className="rounded-[20px] border border-error bg-error-container p-4 text-sm text-error">
                  <div className="flex items-start gap-2.5">
                    <WarningCircle
                      size={20}
                      weight="bold"
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <h2 className="font-heading font-semibold">Missing Supabase configuration</h2>
                      <p className="mt-1 text-ink">
                        Required environment variable{envStatus.missing.length > 1 ? 's' : ''} not
                        set:{' '}
                        <span className="font-mono font-semibold">
                          {envStatus.missing.join(', ')}
                        </span>
                        .
                      </p>
                      <p className="mt-1.5 text-xs text-muted">
                        Add them to <span className="font-mono">.env.local</span> (see{' '}
                        <span className="font-mono">.env.example</span>) or your Vercel project
                        environment variables, then rebuild or reload.
                      </p>
                    </div>
                  </div>
                </section>
              )}

              <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-3 min-[900px]:items-stretch">
                <section className="flex flex-col justify-between rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6 min-[900px]:col-span-2">
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-[12px] bg-accent-container text-ink">
                        <Broadcast size={22} weight="bold" aria-hidden="true" />
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate('share')}
                        className="inline-flex min-h-[44px] items-center gap-1 rounded-[12px] px-2.5 text-xs font-semibold text-muted transition-colors hover:text-ink"
                      >
                        <span>Open Share</span>
                        <CaretRight size={14} weight="bold" aria-hidden="true" />
                      </button>
                    </div>

                    <h1 className="mt-4 font-heading text-2xl font-bold text-ink">Nearby Share</h1>
                    <p className="mt-1.5 max-w-lg text-sm text-muted">
                      Send files directly between devices without cloud storage.
                    </p>
                  </div>

                  <div className="mt-6 space-y-4">
                    <button
                      type="button"
                      disabled={!envStatus.configured}
                      onClick={handleCreate}
                      className="min-h-[44px] w-full rounded-[12px] bg-accent px-5 py-3 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Create code
                    </button>

                    <form onSubmit={handleJoinSubmit} className="space-y-2">
                      <label htmlFor="home-join-code-input" className="block text-xs font-semibold text-muted">
                        Or join with a 6-character code
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <input
                          id="home-join-code-input"
                          type="text"
                          value={joinInput}
                          onChange={(e) => {
                            setJoinInput(e.target.value.toUpperCase());
                            if (joinError) setJoinError(null);
                          }}
                          placeholder="K7M2P9"
                          maxLength={6}
                          autoCapitalize="characters"
                          autoCorrect="off"
                          spellCheck={false}
                          className="min-h-[44px] min-w-[140px] flex-1 rounded-[12px] border border-outline bg-bg px-3.5 py-2 font-mono text-base tracking-widest uppercase tabular-nums text-ink placeholder:text-muted focus:border-accent"
                        />
                        <button
                          type="submit"
                          disabled={!envStatus.configured}
                          className="min-h-[44px] shrink-0 rounded-[12px] border border-outline bg-surface px-5 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-high disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Join
                        </button>
                      </div>
                      {joinError && <p className="text-xs text-error">{joinError}</p>}
                    </form>
                  </div>
                </section>

                <div className="grid grid-cols-2 gap-3 min-[900px]:col-span-1 min-[900px]:grid-cols-1 min-[900px]:gap-4">
                  <button
                    type="button"
                    onClick={() => navigate('timers')}
                    className="flex min-h-[124px] flex-col justify-between rounded-[24px] border border-subtle-outline bg-surface-low p-4 text-left transition-colors hover:border-outline hover:bg-surface sm:p-5"
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <div className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-surface-high text-ink">
                        <Timer size={20} weight="bold" aria-hidden="true" />
                      </div>
                      <span className="text-xs font-semibold text-muted">Soon</span>
                    </div>
                    <div className="mt-4">
                      <h2 className="font-heading text-base font-bold text-ink">Timers</h2>
                      <p className="mt-0.5 text-xs text-muted">Countdowns and intervals.</p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate('games')}
                    className="flex min-h-[124px] flex-col justify-between rounded-[24px] border border-subtle-outline bg-surface-low p-4 text-left transition-colors hover:border-outline hover:bg-surface sm:p-5"
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <div className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-surface-high text-ink">
                        <GameController size={20} weight="bold" aria-hidden="true" />
                      </div>
                      <span className="text-xs font-semibold text-muted">Soon</span>
                    </div>
                    <div className="mt-4">
                      <h2 className="font-heading text-base font-bold text-ink">Games</h2>
                      <p className="mt-0.5 text-xs text-muted">Quick shared tabletop play.</p>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          )}

          {(route === 'timers' || route === 'games') && (
            <section className="mx-auto max-w-xl rounded-[24px] border border-subtle-outline bg-surface-low p-6 sm:p-8">
              <div className="flex h-12 w-12 items-center justify-center rounded-[16px] bg-surface-high text-ink">
                {route === 'timers' ? (
                  <Timer size={24} weight="bold" aria-hidden="true" />
                ) : (
                  <GameController size={24} weight="bold" aria-hidden="true" />
                )}
              </div>
              <h2 className="mt-4 font-heading text-xl font-bold text-ink">
                {route === 'timers' ? 'Timers' : 'Games'} · Coming soon
              </h2>
              <p className="mt-2 text-sm text-muted">
                {route === 'timers'
                  ? 'Timers are not built yet. Use Nearby Share to test direct device-to-device transfers in the meantime.'
                  : 'Games are not built yet. Use Nearby Share to test direct device-to-device transfers in the meantime.'}
              </p>
              <div className="mt-6">
                <button
                  type="button"
                  onClick={() => navigate('home')}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] border border-subtle-outline bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
                >
                  <ArrowLeft size={16} weight="bold" aria-hidden="true" />
                  <span>Back to Home</span>
                </button>
              </div>
            </section>
          )}

          {route === 'share' && (
            <div className="space-y-5">
              {!envStatus.configured && (
                <section className="rounded-[20px] border border-error bg-error-container p-4 text-sm text-error">
                  <div className="flex items-start gap-2.5">
                    <WarningCircle
                      size={20}
                      weight="bold"
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <div>
                      <h2 className="font-heading font-semibold">Missing Supabase configuration</h2>
                      <p className="mt-1 text-ink">
                        Required environment variable{envStatus.missing.length > 1 ? 's' : ''} not
                        set:{' '}
                        <span className="font-mono font-semibold">
                          {envStatus.missing.join(', ')}
                        </span>
                        .
                      </p>
                      <p className="mt-2 text-xs text-muted">
                        Add them to <span className="font-mono">.env.local</span> (see{' '}
                        <span className="font-mono">.env.example</span>) or your Vercel project
                        environment variables, then rebuild or reload.
                      </p>
                    </div>
                  </div>
                </section>
              )}

              {shareScreen === 'home' && (
                <div className="space-y-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <section className="flex flex-col justify-between rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6">
                      <div>
                        <h2 className="font-heading text-lg font-bold text-ink">Create code</h2>
                        <p className="mt-1.5 text-sm text-muted">
                          Generate a 6-character code, QR code, and shareable link for the other
                          device.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!envStatus.configured}
                        onClick={handleCreate}
                        className="mt-5 min-h-[44px] w-full rounded-[12px] bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Create code
                      </button>
                    </section>

                    <section className="flex flex-col justify-between rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6">
                      <form
                        onSubmit={handleJoinSubmit}
                        className="flex h-full flex-col justify-between"
                      >
                        <div>
                          <h2 className="font-heading text-lg font-bold text-ink">
                            Join with code
                          </h2>
                          <p className="mt-1.5 text-sm text-muted">
                            Enter the 6-character code shown on the other device.
                          </p>
                          <label htmlFor="join-code-input" className="sr-only">
                            Pairing code
                          </label>
                          <input
                            id="join-code-input"
                            type="text"
                            value={joinInput}
                            onChange={(e) => {
                              setJoinInput(e.target.value.toUpperCase());
                              if (joinError) setJoinError(null);
                            }}
                            placeholder="e.g. K7M2P9"
                            maxLength={6}
                            autoCapitalize="characters"
                            autoCorrect="off"
                            spellCheck={false}
                            className="mt-3 min-h-[44px] w-full rounded-[12px] border border-outline bg-bg px-3.5 py-2 font-mono text-base tracking-widest uppercase tabular-nums text-ink placeholder:text-muted focus:border-accent"
                          />
                          {joinError && <p className="mt-2 text-xs text-error">{joinError}</p>}
                        </div>
                        <button
                          type="submit"
                          disabled={!envStatus.configured}
                          className="mt-4 min-h-[44px] w-full rounded-[12px] border border-outline bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Join with code
                        </button>
                      </form>
                    </section>
                  </div>

                  <DiagnosticsPanel entries={logs} />
                </div>
              )}

              {shareScreen === 'session' && (
                <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-12 min-[900px]:items-start">
                  <div className="space-y-4 min-[900px]:col-span-5">
                    {showPairingView && (
                      <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                              {role === 'creator' ? 'Share this code' : 'Joining code'}
                            </p>
                            <p className="mt-1 font-mono text-3xl font-bold tracking-[0.18em] tabular-nums text-ink sm:text-4xl">
                              {code}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={handleBackToStart}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
                          >
                            <X size={16} weight="bold" aria-hidden="true" />
                            <span>Cancel</span>
                          </button>
                        </div>

                        {role === 'creator' && (
                          <div className="mt-5 flex flex-col items-start gap-4 border-t border-subtle-outline pt-5 sm:flex-row sm:items-center min-[900px]:flex-col min-[900px]:items-start">
                            <QrCode value={joinLink} size={200} />
                            <div className="min-w-0 w-full space-y-3">
                              <p className="text-sm text-ink">
                                Scan the QR code with the second device, or open this link:
                              </p>
                              <p className="break-all font-mono text-xs text-muted">{joinLink}</p>
                              <button
                                type="button"
                                onClick={() => void handleCopyLink()}
                                className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
                              >
                                {copyLinkStatus === 'copied' ? (
                                  <Check size={16} weight="bold" aria-hidden="true" />
                                ) : (
                                  <Copy size={16} weight="bold" aria-hidden="true" />
                                )}
                                <span>
                                  {copyLinkStatus === 'copied'
                                    ? 'Link copied'
                                    : copyLinkStatus === 'failed'
                                      ? 'Copy failed'
                                      : 'Copy link'}
                                </span>
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="mt-5 rounded-[16px] border border-subtle-outline bg-surface p-3.5 text-sm font-medium text-ink">
                          <span>{plainPhaseLabel(phase)}</span>
                          {secondsLeft !== null && (
                            <span className="ml-2 font-mono text-xs font-normal tabular-nums text-muted">
                              ({secondsLeft}s)
                            </span>
                          )}
                        </div>
                      </section>
                    )}

                    {showErrorView && (
                      <section className="rounded-[24px] border border-error bg-error-container p-5 text-sm text-error sm:p-6">
                        <div className="flex items-center gap-2">
                          <WarningCircle size={20} weight="bold" aria-hidden="true" />
                          <h2 className="font-heading text-base font-bold">
                            {phase === 'busy' ? 'Code is busy' : 'Connection failed'}
                          </h2>
                        </div>
                        <p className="mt-2 text-ink">
                          {phase === 'busy'
                            ? 'This code already has two devices connected.'
                            : 'Could not connect to the other device. Check your network and try again.'}
                        </p>
                        <div className="mt-5 flex flex-wrap gap-2.5">
                          <button
                            type="button"
                            onClick={handleTryAgain}
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
                          >
                            <ArrowCounterClockwise size={16} weight="bold" aria-hidden="true" />
                            <span>Try again</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleBackToStart}
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] border border-outline bg-bg px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface"
                          >
                            <span>New session</span>
                          </button>
                        </div>
                      </section>
                    )}

                    {showTransferView && (
                      <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="flex items-center gap-2 font-heading text-sm font-bold text-ink">
                              <PlugsConnected
                                size={18}
                                weight="bold"
                                className="shrink-0"
                                aria-hidden="true"
                              />
                              <span>
                                {plainPhaseLabel(phase)} · Code{' '}
                                <span className="font-mono tracking-wider tabular-nums">
                                  {code}
                                </span>
                              </span>
                            </p>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            {phase === 'connected' ? (
                              <button
                                type="button"
                                onClick={handleDisconnectClick}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] border border-subtle-outline bg-surface px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
                              >
                                Disconnect
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={handleNewSessionClick}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
                              >
                                New session
                              </button>
                            )}
                          </div>
                        </div>

                        {confirmDisconnect && phase === 'connected' && (
                          <div className="mt-4 rounded-[16px] border border-outline bg-surface p-3.5 text-xs text-ink">
                            <p className="font-semibold">
                              A transfer is running. Disconnect now?
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={performDisconnect}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] border border-error bg-error-container px-3.5 py-2 text-xs font-semibold text-error transition-opacity hover:opacity-90"
                              >
                                Disconnect now
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDisconnect(false)}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] border border-subtle-outline bg-surface-high px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface-highest"
                              >
                                Keep connected
                              </button>
                            </div>
                          </div>
                        )}

                        {confirmNewSession && phase === 'disconnected' && (
                          <div className="mt-4 rounded-[16px] border border-error bg-error-container p-3.5 text-xs text-ink">
                            <p className="font-semibold text-error">
                              You have unsaved received files. Start a new session anyway?
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={handleBackToStart}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] bg-accent px-3.5 py-2 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90"
                              >
                                Start new session
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmNewSession(false)}
                                className="inline-flex min-h-[44px] items-center rounded-[12px] border border-outline bg-bg px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:bg-surface"
                              >
                                Stay here
                              </button>
                            </div>
                          </div>
                        )}

                        {connectionWarning && phase === 'connected' && (
                          <div className="mt-3 rounded-[12px] border border-outline bg-accent-container p-3 text-xs text-ink">
                            Connection interrupted. Trying to recover...
                          </div>
                        )}

                        {phase === 'disconnected' && (
                          <div className="mt-3 rounded-[12px] border border-error bg-error-container p-3 text-xs text-error">
                            Disconnected.{' '}
                            <span className="text-ink">
                              {readyReceivedItems.length > 0
                                ? 'Your received files are still available to save.'
                                : 'Start a new session to connect again.'}
                            </span>
                          </div>
                        )}
                      </section>
                    )}
                  </div>

                  <div className="space-y-4 min-[900px]:col-span-7">
                    <TransferPanel
                      items={transfers}
                      disabled={phase !== 'connected'}
                      savedIds={savedIds}
                      onFilesSelected={handleFilesSelected}
                      onMarkSaved={handleMarkSaved}
                      onLog={appendLog}
                    />
                    <DiagnosticsPanel entries={logs} />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <SettingsSheet
        open={settingsOpen}
        theme={theme}
        onThemeChange={setTheme}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
