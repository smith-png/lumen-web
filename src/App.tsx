import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { QrCode } from './components/QrCode';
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
  type CandidateInfo,
} from './lib/protocol';
import { getSupabaseEnvStatus } from './lib/supabaseClient';
import {
  WebRTCSession,
  type SessionPhase,
  type SessionRole,
} from './lib/webrtcSession';

type ScreenMode = 'home' | 'session';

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

  const [screen, setScreen] = useState<ScreenMode>('home');
  const [role, setRole] = useState<SessionRole | null>(null);
  const [code, setCode] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);

  const [phase, setPhase] = useState<SessionPhase>('subscribing');
  const [phaseMessage, setPhaseMessage] = useState('');
  const [connectionWarning, setConnectionWarning] = useState<string | null>(null);
  const [candidateInfo, setCandidateInfo] = useState<CandidateInfo | null>(null);
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [copyLinkStatus, setCopyLinkStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const nextLogIdRef = useRef(1);
  const sessionRef = useRef<WebRTCSession | null>(null);
  const transferRef = useRef<FileTransferController | null>(null);
  const autoJoinedRef = useRef(false);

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
    setCandidateInfo(null);
    setTransfers([]);
  }, []);

  const startSession = useCallback(
    (targetCode: string, targetRole: SessionRole) => {
      teardownActive();

      setScreen('session');
      setRole(targetRole);
      setCode(targetCode);
      setPhase('subscribing');
      setPhaseMessage('Starting signalling...');
      setCopyLinkStatus('idle');
      setJoinError(null);

      const transferCtrl = new FileTransferController(
        (items) => setTransfers(items),
        appendLog,
      );
      transferRef.current = transferCtrl;

      const session = new WebRTCSession(targetCode, targetRole, {
        onPhaseChange: (nextPhase, message) => {
          setPhase(nextPhase);
          if (message !== undefined) {
            setPhaseMessage(message);
          }
        },
        onCandidateInfo: (info) => setCandidateInfo(info),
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
  };

  const handleBackToStart = () => {
    teardownActive();
    clearUrlCode();
    setScreen('home');
    setRole(null);
    setCode('');
    setPhaseMessage('');
    setCopyLinkStatus('idle');
    appendLog('info', 'Returned to start screen');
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

  const handleFilesSelected = (files: FileList) => {
    transferRef.current?.enqueueFiles(files);
  };

  const joinLink = useMemo(() => (code ? buildJoinLink(code) : ''), [code]);

  const showPairingView =
    screen === 'session' &&
    (phase === 'subscribing' || phase === 'waiting-for-peer' || phase === 'connecting');

  const showErrorView =
    screen === 'session' && (phase === 'failed' || phase === 'busy');

  const showTransferView =
    screen === 'session' && (phase === 'connected' || phase === 'disconnected');

  return (
    <div className="min-h-screen bg-neutral-100 text-neutral-900">
      <main className="mx-auto max-w-2xl px-4 py-8">
        <header className="mb-6 border-b border-neutral-300 pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-neutral-900">
            Lumen Web - Transfer Test
          </h1>
          <p className="mt-1 text-sm text-neutral-600">
            Direct WebRTC file transfer check (STUN only, no TURN).
          </p>
        </header>

        {!envStatus.configured && (
          <section className="mb-6 rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900">
            <h2 className="font-semibold">Missing Supabase configuration</h2>
            <p className="mt-1">
              Required environment variable{envStatus.missing.length > 1 ? 's' : ''} not set:{' '}
              <span className="font-mono font-medium">{envStatus.missing.join(', ')}</span>.
            </p>
            <p className="mt-2 text-xs text-red-800">
              Add them to <span className="font-mono">.env.local</span> (see{' '}
              <span className="font-mono">.env.example</span>) or your Vercel project environment
              variables, then rebuild or reload.
            </p>
          </section>
        )}

        {screen === 'home' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <section className="flex flex-col justify-between rounded border border-neutral-300 bg-white p-5">
              <div>
                <h2 className="text-base font-semibold">Create code</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  Generate a 6-character code, QR code, and shareable link for the other device.
                </p>
              </div>
              <button
                type="button"
                disabled={!envStatus.configured}
                onClick={handleCreate}
                className="mt-5 w-full rounded border border-neutral-900 bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Create code
              </button>
            </section>

            <section className="flex flex-col justify-between rounded border border-neutral-300 bg-white p-5">
              <form onSubmit={handleJoinSubmit} className="flex h-full flex-col justify-between">
                <div>
                  <h2 className="text-base font-semibold">Join with code</h2>
                  <p className="mt-1 text-sm text-neutral-600">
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
                    className="mt-3 w-full rounded border border-neutral-300 px-3 py-2 font-mono text-base tracking-widest uppercase focus:border-neutral-900 focus:outline-none"
                  />
                  {joinError && <p className="mt-1.5 text-xs text-red-700">{joinError}</p>}
                </div>
                <button
                  type="submit"
                  disabled={!envStatus.configured}
                  className="mt-4 w-full rounded border border-neutral-900 bg-white px-4 py-2.5 text-sm font-medium text-neutral-900 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Join with code
                </button>
              </form>
            </section>
          </div>
        )}

        {showPairingView && (
          <section className="rounded border border-neutral-300 bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                  {role === 'creator' ? 'Share this code' : 'Joining code'}
                </p>
                <p className="mt-1 font-mono text-4xl font-bold tracking-[0.2em] text-neutral-900">
                  {code}
                </p>
              </div>
              <button
                type="button"
                onClick={handleBackToStart}
                className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-50"
              >
                Cancel
              </button>
            </div>

            {role === 'creator' && (
              <div className="mt-5 flex flex-col items-start gap-4 border-t border-neutral-200 pt-5 sm:flex-row sm:items-center">
                <QrCode value={joinLink} size={200} />
                <div className="space-y-3">
                  <p className="text-sm text-neutral-700">
                    Scan the QR code with the second device, or open this link:
                  </p>
                  <p className="break-all font-mono text-xs text-neutral-600">{joinLink}</p>
                  <button
                    type="button"
                    onClick={() => void handleCopyLink()}
                    className="rounded border border-neutral-900 bg-neutral-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-neutral-800"
                  >
                    {copyLinkStatus === 'copied'
                      ? 'Link copied'
                      : copyLinkStatus === 'failed'
                        ? 'Copy failed'
                        : 'Copy link'}
                  </button>
                </div>
              </div>
            )}

            <div className="mt-5 rounded border border-neutral-200 bg-neutral-50 p-3 text-sm text-neutral-800">
              <span>{phaseMessage}</span>
              {secondsLeft !== null && (
                <span className="ml-2 font-mono text-xs text-neutral-600">
                  ({secondsLeft}s remaining)
                </span>
              )}
            </div>
          </section>
        )}

        {showErrorView && (
          <section className="rounded border border-red-300 bg-red-50 p-5 text-sm text-red-900">
            <h2 className="text-base font-semibold">
              {phase === 'busy' ? 'Code is busy' : 'Connection failed'}
            </h2>
            <p className="mt-1">{phaseMessage}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleTryAgain}
                className="rounded border border-red-900 bg-red-900 px-4 py-2 text-sm font-medium text-white hover:bg-red-800"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={handleBackToStart}
                className="rounded border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-900 hover:bg-red-100"
              >
                Back to start
              </button>
            </div>
          </section>
        )}

        {showTransferView && (
          <div className="space-y-4">
            <section className="rounded border border-neutral-300 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-neutral-900">
                    {phase === 'connected' ? 'Connected' : 'Disconnected'} · Code{' '}
                    <span className="font-mono tracking-wider">{code}</span>
                  </p>
                  <p className="mt-1 text-xs text-neutral-600">
                    Candidate types:{' '}
                    {candidateInfo ? (
                      <span className="font-mono font-medium text-neutral-900">
                        local={candidateInfo.localType}
                        {candidateInfo.localProtocol ? ` (${candidateInfo.localProtocol})` : ''}
                        {' · '}
                        remote={candidateInfo.remoteType}
                        {candidateInfo.remoteProtocol ? ` (${candidateInfo.remoteProtocol})` : ''}
                      </span>
                    ) : (
                      <span>inspecting via getStats()...</span>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {phase === 'disconnected' && (
                    <button
                      type="button"
                      onClick={handleTryAgain}
                      className="rounded border border-neutral-900 bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800"
                    >
                      Try again
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleBackToStart}
                    className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-sm text-neutral-800 hover:bg-neutral-50"
                  >
                    {phase === 'connected' ? 'Disconnect' : 'Start over'}
                  </button>
                </div>
              </div>

              {connectionWarning && phase === 'connected' && (
                <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
                  {connectionWarning}
                </div>
              )}

              {phase === 'disconnected' && (
                <div className="mt-3 rounded border border-red-300 bg-red-50 p-2.5 text-xs text-red-900">
                  {phaseMessage || 'Connection closed.'} You can still save any completed files
                  below before starting over.
                </div>
              )}
            </section>

            <TransferPanel
              items={transfers}
              disabled={phase !== 'connected'}
              onFilesSelected={handleFilesSelected}
              onLog={appendLog}
            />
          </div>
        )}

        <DiagnosticsPanel entries={logs} />
      </main>
    </div>
  );
}
