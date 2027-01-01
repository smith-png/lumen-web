import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { ArrowClockwise, CheckCircle, Eye, EyeSlash, Lock, Warning } from '@phosphor-icons/react';
import { LumenEmblem } from '../components/LumenEmblem';

const SUPABASE_URL = 'https://phlxguksbibwshimslhi.supabase.co';
const SUPABASE_KEY = 'sb_publishable_UM-ZiO8TOcNuJ2uG2SSZLQ_xxrntm-Q';
const PASS_STORAGE_KEY = 'lumen-watch-pass';
const JOIN_TIMEOUT_MS = 8000;
const BEAT_INTERVAL_MS = 15000;
const ONE_MIB = 1024 * 1024;
const GUEST_JOINED_SENTINEL = 9999999999999;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

interface RoomStatePayload {
  from?: string;
  host?: boolean;
  epoch?: number;
  hostOnly?: boolean;
  name?: string | null;
  note?: string | null;
  duration?: number | null;
  hash?: string | null;
  pos?: number;
  playing?: boolean;
  speed?: number;
}

interface EndOrKickPayload {
  from?: string;
  target?: string;
}

type RoomJoinStatus = 'idle' | 'joining' | 'connected' | 'not_found' | 'ended';

function getRoomCode(): string {
  const raw = new URLSearchParams(window.location.search).get('room') || '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function randomUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function formatDurationHms(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '0:00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

async function computeVideoHash(file: File): Promise<string> {
  const firstEnd = Math.min(file.size, ONE_MIB);
  const lastStart = Math.max(0, file.size - ONE_MIB);

  const [firstBuf, lastBuf] = await Promise.all([
    file.slice(0, firstEnd).arrayBuffer(),
    file.slice(lastStart, file.size).arrayBuffer(),
  ]);

  const combined = new Uint8Array(firstBuf.byteLength + lastBuf.byteLength);
  combined.set(new Uint8Array(firstBuf), 0);
  combined.set(new Uint8Array(lastBuf), firstBuf.byteLength);

  const digest = await crypto.subtle.digest('SHA-256', combined);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function WatchPage() {
  const [code] = useState(() => getRoomCode());
  const [pass, setPass] = useState(() => {
    try {
      return localStorage.getItem(PASS_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const [draft, setDraft] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [checkingPass, setCheckingPass] = useState(false);
  const [passError, setPassError] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [roomStatus, setRoomStatus] = useState<RoomJoinStatus>('idle');
  const [hostState, setHostState] = useState<RoomStatePayload | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [localHash, setLocalHash] = useState<string | null>(null);
  const [hashingFile, setHashingFile] = useState(false);
  const [hashChangeNotice, setHashChangeNotice] = useState(false);
  const [following, setFollowing] = useState(false);

  const myIdRef = useRef<string>(randomUuid());
  const channelRef = useRef<RealtimeChannel | null>(null);
  const isSubscribedRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const videoFileRef = useRef<File | null>(null);
  const pickedForHostHashRef = useRef<string | null>(null);
  const followingRef = useRef(false);

  const lastEpochRef = useRef<number>(-Infinity);
  const hostIdRef = useRef<string | null>(null);
  const hostOnlyRef = useRef<boolean>(false);
  const latestSyncStateRef = useRef<RoomStatePayload | null>(null);
  const hashRequestIdRef = useRef(0);

  followingRef.current = following;
  videoFileRef.current = videoFile;

  const openInLumenHref = `intent://lumen-web-zeta.vercel.app/watch/?room=${code}#Intent;scheme=https;package=com.aistudio.lumen.xkrqmp;end`;

  const clearPickedVideo = useCallback(() => {
    hashRequestIdRef.current += 1;
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    setVideoFile(null);
    setVideoUrl(null);
    setLocalHash(null);
    setHashingFile(false);
    setFollowing(false);
    pickedForHostHashRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = null;
      }
    };
  }, []);

  const sendBeat = useCallback((channel: RealtimeChannel | null) => {
    if (!channel || !isSubscribedRef.current) return;
    void channel.send({
      type: 'broadcast',
      event: 'beat',
      payload: {
        from: myIdRef.current,
        name: 'Web guest',
        joined: GUEST_JOINED_SENTINEL,
      },
    });
  }, []);

  const sendBye = useCallback((channel: RealtimeChannel | null) => {
    if (!channel || !isSubscribedRef.current) return;
    void channel.send({
      type: 'broadcast',
      event: 'bye',
      payload: {
        from: myIdRef.current,
      },
    });
  }, []);

  const applyPlaybackState = useCallback((state: RoomStatePayload | null) => {
    const videoEl = videoRef.current;
    if (!videoEl || !state) return;

    const targetSpeed =
      typeof state.speed === 'number' && Number.isFinite(state.speed) && state.speed > 0
        ? state.speed
        : 1;
    if (videoEl.playbackRate !== targetSpeed) {
      videoEl.playbackRate = targetSpeed;
    }

    const targetPlaying = Boolean(state.playing);

    if (videoEl.readyState >= 1 && typeof state.pos === 'number' && Number.isFinite(state.pos)) {
      let targetSec = Math.max(0, state.pos / 1000);
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        targetSec = Math.min(videoEl.duration, targetSec);
      }
      const tolerance = !targetPlaying || videoEl.paused ? 0.3 : 1.5;
      if (Math.abs(videoEl.currentTime - targetSec) > tolerance) {
        videoEl.currentTime = targetSec;
      }
    }

    if (targetPlaying) {
      if (videoEl.paused && !videoEl.ended) {
        void videoEl.play().catch(() => {});
      }
    } else if (!videoEl.paused) {
      videoEl.pause();
    }
  }, []);

  const handleUnlockSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (checkingPass) return;

    setCheckingPass(true);
    setPassError(null);

    try {
      const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/check_watch_password`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pass: draft }),
      });

      if (!response.ok) {
        if (response.status >= 500) {
          setPassError('Could not check. Check your connection.');
        } else {
          setPassError('Wrong password.');
        }
        return;
      }

      const data: unknown = await response.json();
      if (data === false) {
        setPassError('Wrong password.');
        return;
      }

      try {
        localStorage.setItem(PASS_STORAGE_KEY, draft);
      } catch {
        /* storage blocked */
      }
      setPass(draft);
      setDraft('');
      setShowPass(false);
      setAttempt((a) => a + 1);
    } catch {
      setPassError('Could not check. Check your connection.');
    } finally {
      setCheckingPass(false);
    }
  };

  const handleLock = () => {
    sendBye(channelRef.current);
    try {
      localStorage.removeItem(PASS_STORAGE_KEY);
    } catch {
      /* storage blocked */
    }
    clearPickedVideo();
    setHashChangeNotice(false);
    setEndedReason(null);
    setPass('');
    setPassError(null);
    setRoomStatus('idle');
    setHostState(null);
  };

  useEffect(() => {
    if (!pass) {
      setRoomStatus('idle');
      setHostState(null);
      setEndedReason(null);
      return;
    }

    if (!code) {
      setRoomStatus('not_found');
      setHostState(null);
      setEndedReason(null);
      return;
    }

    let cancelled = false;
    let receivedHostState = false;
    let terminated = false;

    myIdRef.current = randomUuid();
    lastEpochRef.current = -Infinity;
    hostIdRef.current = null;
    hostOnlyRef.current = false;
    latestSyncStateRef.current = null;
    isSubscribedRef.current = false;

    setRoomStatus('joining');
    setHostState(null);
    setEndedReason(null);

    const channel = supabase.channel(`watch-${code}`, {
      config: {
        private: true,
        broadcast: { self: false },
      },
    });
    channelRef.current = channel;

    const cleanupChannel = (notifyBye: boolean) => {
      if (notifyBye) {
        sendBye(channel);
      }
      isSubscribedRef.current = false;
      if (channelRef.current === channel) {
        channelRef.current = null;
      }
      void supabase.removeChannel(channel);
    };

    const timeoutId = window.setTimeout(() => {
      if (cancelled || receivedHostState || terminated) return;
      setRoomStatus('not_found');
      cleanupChannel(false);
    }, JOIN_TIMEOUT_MS);

    channel
      .on('broadcast', { event: 'hello' }, () => {
        if (cancelled || terminated) return;
        if (followingRef.current) {
          sendBeat(channel);
        }
      })
      .on('broadcast', { event: 'state' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as RoomStatePayload | undefined;
        if (!data) return;

        if (data.host === true) {
          const incomingEpoch = typeof data.epoch === 'number' ? data.epoch : 0;
          if (incomingEpoch < lastEpochRef.current) return;

          lastEpochRef.current = incomingEpoch;
          if (data.from) {
            hostIdRef.current = data.from;
          }
          hostOnlyRef.current = Boolean(data.hostOnly);
          latestSyncStateRef.current = data;

          const nextHostHash = data.hash ? data.hash.trim().toLowerCase() : '';
          if (
            videoFileRef.current &&
            pickedForHostHashRef.current !== null &&
            nextHostHash !== pickedForHostHashRef.current
          ) {
            clearPickedVideo();
            setHashChangeNotice(true);
          }

          receivedHostState = true;
          window.clearTimeout(timeoutId);
          setHostState(data);
          setRoomStatus('connected');

          if (followingRef.current) {
            applyPlaybackState(data);
          }
        } else if (data.host === false && receivedHostState && !hostOnlyRef.current) {
          latestSyncStateRef.current = data;
          if (followingRef.current) {
            applyPlaybackState(data);
          }
        }
      })
      .on('broadcast', { event: 'end' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as EndOrKickPayload | undefined;
        if (data?.from && hostIdRef.current && data.from === hostIdRef.current) {
          terminated = true;
          window.clearTimeout(timeoutId);
          videoRef.current?.pause();
          setFollowing(false);
          setEndedReason('The host ended the room.');
          setRoomStatus('ended');
          cleanupChannel(false);
        }
      })
      .on('broadcast', { event: 'kick' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as EndOrKickPayload | undefined;
        if (
          data?.from &&
          hostIdRef.current &&
          data.from === hostIdRef.current &&
          data.target === myIdRef.current
        ) {
          terminated = true;
          window.clearTimeout(timeoutId);
          videoRef.current?.pause();
          setFollowing(false);
          setEndedReason('You were removed from the room by the host.');
          setRoomStatus('ended');
          cleanupChannel(false);
        }
      })
      .subscribe((status) => {
        if (cancelled || terminated) return;
        if (status === 'SUBSCRIBED') {
          isSubscribedRef.current = true;
          void channel.send({
            type: 'broadcast',
            event: 'hello',
            payload: { from: myIdRef.current },
          });
          if (followingRef.current) {
            sendBeat(channel);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          isSubscribedRef.current = false;
          window.clearTimeout(timeoutId);
          if (!receivedHostState) {
            setRoomStatus('not_found');
          }
          cleanupChannel(false);
        }
      });

    const handleLeave = () => {
      cleanupChannel(true);
    };
    window.addEventListener('pagehide', handleLeave);
    window.addEventListener('beforeunload', handleLeave);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      window.removeEventListener('pagehide', handleLeave);
      window.removeEventListener('beforeunload', handleLeave);
      cleanupChannel(true);
    };
  }, [pass, code, attempt, applyPlaybackState, clearPickedVideo, sendBeat, sendBye]);

  // Send "beat" every 15s while following
  useEffect(() => {
    if (!following || roomStatus !== 'connected') return;
    sendBeat(channelRef.current);
    const intervalId = window.setInterval(() => {
      sendBeat(channelRef.current);
    }, BEAT_INTERVAL_MS);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [following, roomStatus, sendBeat]);

  const handleVideoPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const reqId = hashRequestIdRef.current + 1;
    hashRequestIdRef.current = reqId;

    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
    }

    const nextUrl = URL.createObjectURL(file);
    videoUrlRef.current = nextUrl;
    pickedForHostHashRef.current = hostState?.hash ? hostState.hash.trim().toLowerCase() : '';

    setHashChangeNotice(false);
    setFollowing(false);
    setVideoFile(file);
    setVideoUrl(nextUrl);
    setLocalHash(null);
    setHashingFile(true);

    try {
      const digest = await computeVideoHash(file);
      if (hashRequestIdRef.current !== reqId) return;
      setLocalHash(digest);
    } catch {
      if (hashRequestIdRef.current !== reqId) return;
      setLocalHash('');
    } finally {
      if (hashRequestIdRef.current === reqId) {
        setHashingFile(false);
      }
    }
  };

  const handleJoinAndWatch = () => {
    setFollowing(true);
    sendBeat(channelRef.current);
    applyPlaybackState(latestSyncStateRef.current);
  };

  const expectedHostHash = hostState?.hash ? hostState.hash.trim().toLowerCase() : '';
  const isExactCopy = Boolean(localHash && expectedHostHash && localHash === expectedHostHash);

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-6 bg-bg px-5 py-10 font-sans text-ink">
      <header className="flex items-center justify-between gap-3">
        <a href="/" className="flex items-center gap-3 text-ink">
          <LumenEmblem />
          <span className="font-brand text-2xl lowercase">lumen</span>
        </a>

        {pass && (
          <button
            type="button"
            onClick={handleLock}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface-high"
          >
            <Lock size={15} weight="bold" />
            Lock
          </button>
        )}
      </header>

      <section className="rounded-[20px] border border-subtle-outline bg-surface-low p-6 text-center">
        <p className="text-xs font-medium text-muted">Join with this code</p>
        <h1 className="mt-2 font-heading text-4xl font-bold tracking-[0.2em] text-ink tabular-nums">
          {code || 'No code'}
        </h1>

        <div className="mt-6 flex flex-col gap-3">
          <a
            href={openInLumenHref}
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
          >
            Open in Lumen
          </a>
          <a
            href="https://github.com/smith-png/Lumen/releases/latest"
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full border border-subtle-outline bg-surface px-5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
          >
            Get or update Lumen
          </a>
        </div>

        <p className="mt-4 text-xs text-muted">
          Android only. You need your own copy of the video.
        </p>
      </section>

      {!pass ? (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low p-5">
          <h2 className="font-heading text-base font-semibold text-ink">Room password</h2>
          <form onSubmit={(e) => void handleUnlockSubmit(e)} className="mt-3 space-y-3">
            <div className="flex items-center gap-2">
              <input
                type={showPass ? 'text' : 'password'}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Password"
                aria-label="Room password"
                autoComplete="current-password"
                className="min-h-[44px] min-w-0 flex-1 rounded-[12px] border border-subtle-outline bg-surface px-3 text-sm text-ink placeholder:text-muted"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label={showPass ? 'Hide password' : 'Show password'}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface-high"
              >
                {showPass ? <EyeSlash size={16} weight="bold" /> : <Eye size={16} weight="bold" />}
                <span>{showPass ? 'Hide' : 'Show'}</span>
              </button>
            </div>

            {passError && (
              <p role="alert" className="text-xs font-medium text-error">
                {passError}
              </p>
            )}

            <button
              type="submit"
              disabled={checkingPass}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[12px] bg-accent px-4 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {checkingPass ? 'Checking…' : 'Join room'}
            </button>
          </form>
        </section>
      ) : (
        <section className="rounded-[20px] border border-subtle-outline bg-surface-low p-5">
          {roomStatus === 'joining' && (
            <div className="space-y-1 text-center">
              <h2 className="font-heading text-base font-semibold text-ink">Connecting to room…</h2>
              <p className="text-xs text-muted">Waiting for host state on watch-{code}</p>
            </div>
          )}

          {roomStatus === 'not_found' && (
            <div className="space-y-3 text-center">
              <h2 className="font-heading text-base font-semibold text-ink">
                Room not found or ended
              </h2>
              <button
                type="button"
                onClick={() => setAttempt((a) => a + 1)}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] bg-accent px-4 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
              >
                <ArrowClockwise size={16} weight="bold" />
                Try again
              </button>
            </div>
          )}

          {roomStatus === 'ended' && (
            <div className="space-y-3 text-center">
              <h2 className="font-heading text-base font-semibold text-ink">Disconnected</h2>
              <p className="text-sm text-muted">
                {endedReason ?? 'Room ended.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  clearPickedVideo();
                  setHashChangeNotice(false);
                  setAttempt((a) => a + 1);
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] bg-accent px-4 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
              >
                <ArrowClockwise size={16} weight="bold" />
                Try again
              </button>
            </div>
          )}

          {roomStatus === 'connected' && hostState && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-heading text-base font-semibold text-ink">Room active</h2>
                <span className="text-xs font-semibold text-accent">
                  {following ? 'Following host' : 'Connected'}
                </span>
              </div>

              <dl className="space-y-2 border-t border-subtle-outline pt-3 text-sm">
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-xs text-muted">Host</dt>
                  <dd className="text-right font-medium text-ink">
                    {hostState.name?.trim() || 'Unknown'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-xs text-muted">Note</dt>
                  <dd className="text-right text-ink break-words">
                    {hostState.note?.trim() || '—'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt className="text-xs text-muted">Duration</dt>
                  <dd className="text-right font-medium tabular-nums text-ink">
                    {formatDurationHms(hostState.duration)}
                  </dd>
                </div>
              </dl>

              <div className="space-y-3 border-t border-subtle-outline pt-4">
                {hashChangeNotice && (
                  <p role="alert" className="text-xs font-medium text-error">
                    The host changed the video. Please choose your video again.
                  </p>
                )}

                <label className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center rounded-[12px] border border-subtle-outline bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:bg-surface-high">
                  <span>{videoFile ? 'Choose another video' : 'Choose your video'}</span>
                  <input
                    type="file"
                    accept="video/*,.mkv,.mp4,.webm,.mov,.avi,.m4v,.ts,.m2ts,.ogv"
                    onChange={(e) => void handleVideoPick(e)}
                    className="sr-only"
                  />
                </label>

                {videoFile && (
                  <div className="space-y-3">
                    <p className="truncate text-xs text-muted">{videoFile.name}</p>

                    {hashingFile ? (
                      <p className="text-xs text-muted">Checking file…</p>
                    ) : isExactCopy ? (
                      <div className="space-y-3">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                          <CheckCircle size={16} weight="bold" />
                          <span>Exact copy</span>
                        </p>
                        {!following && (
                          <button
                            type="button"
                            onClick={handleJoinAndWatch}
                            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[12px] bg-accent px-4 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90"
                          >
                            Join and watch
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-error">
                          <Warning size={16} weight="bold" />
                          <span>Not the same file</span>
                        </p>
                        {!following && (
                          <button
                            type="button"
                            onClick={handleJoinAndWatch}
                            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[12px] border border-subtle-outline bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
                          >
                            Watch anyway
                          </button>
                        )}
                      </div>
                    )}

                    {videoUrl && (
                      <video
                        key={videoUrl}
                        ref={videoRef}
                        src={videoUrl}
                        controls
                        playsInline
                        onLoadedMetadata={() => {
                          if (followingRef.current) {
                            applyPlaybackState(latestSyncStateRef.current);
                          }
                        }}
                        className="w-full rounded-[12px] bg-black"
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
