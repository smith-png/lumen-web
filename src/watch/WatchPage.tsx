import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import {
  ArrowClockwise,
  ArrowLeft,
  Broadcast,
  ChatCircle,
  CheckCircle,
  CornersIn,
  CornersOut,
  Eye,
  EyeSlash,
  FilmStrip,
  Lock,
  PaperPlaneRight,
  Smiley,
  StopCircle,
  Users,
  Warning,
  WifiSlash,
  X,
} from '@phosphor-icons/react';
import { LumenEmblem } from '../components/LumenEmblem';

const DEFAULT_URL = 'https://phlxguksbibwshimslhi.supabase.co';
const DEFAULT_KEY = 'sb_publishable_UM-ZiO8TOcNuJ2uG2SSZLQ_xxrntm-Q';

// Only a public key may come from a link: a publishable key or a legacy anon JWT.
function isPublicKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]{10,100}$/.test(key)) return true;
  try {
    const body = key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(body)).role === 'anon';
  } catch {
    return false;
  }
}

// A room link may name its own server: /watch/?room=ABC123#ref=…&key=…
// Only a project ref is accepted, never a URL. null means the link is broken.
function readServer(): { ref: string; url: string; key: string } | null {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (!params.has('ref') && !params.has('key')) {
    return { ref: '', url: DEFAULT_URL, key: DEFAULT_KEY };
  }
  const ref = params.get('ref') ?? '';
  const key = params.get('key') ?? '';
  if (!/^[a-z0-9]{20}$/.test(ref) || !isPublicKey(key)) return null;
  return { ref, url: `https://${ref}.supabase.co`, key };
}

const linkServer = readServer();
const BAD_LINK = linkServer === null;
const SERVER = linkServer ?? { ref: '', url: DEFAULT_URL, key: DEFAULT_KEY };
// Each server has its own saved password, so one is never sent to another.
const PASS_STORAGE_KEY = SERVER.ref ? `lumen-watch-pass:${SERVER.ref}` : 'lumen-watch-pass';
window.addEventListener('hashchange', () => window.location.reload());

const NAME_STORAGE_KEY = 'lumen-watch-name';
const JOIN_TIMEOUT_MS = 8000;
const BEAT_INTERVAL_MS = 15000;
const BEAT_EXPIRY_MS = 60000;
const ONE_MIB = 1024 * 1024;
const GUEST_JOINED_SENTINEL = 9999999999999;
const MAX_NAME_LEN = 40;
const MAX_CHAT_LEN = 300;
const MAX_CHAT_HISTORY = 100;

const supabase = createClient(SERVER.url, SERVER.key);

type ReactionKind = 'like' | 'love' | 'laugh' | 'wow' | 'sad' | 'thanks';

const REACTIONS: ReadonlyArray<{ kind: ReactionKind; emoji: string; label: string }> = [
  { kind: 'like', emoji: '👍', label: 'Like' },
  { kind: 'love', emoji: '❤️', label: 'Love' },
  { kind: 'laugh', emoji: '😂', label: 'Laugh' },
  { kind: 'wow', emoji: '😮', label: 'Wow' },
  { kind: 'sad', emoji: '😢', label: 'Sad' },
  { kind: 'thanks', emoji: '🙏', label: 'Thanks' },
];

const REACTION_EMOJI: Record<ReactionKind, string> = {
  like: '👍',
  love: '❤️',
  laugh: '😂',
  wow: '😮',
  sad: '😢',
  thanks: '🙏',
};

const REACTION_POSITION_CLASSES = [
  'right-4',
  'right-12',
  'right-20',
  'right-8',
  'right-16',
];

interface RoomStatePayload {
  from?: string;
  host?: boolean;
  cmd?: boolean;
  rev?: number;
  epoch?: number;
  hostOnly?: boolean;
  name?: string | null;
  note?: string | null;
  size?: number | null;
  duration?: number | null;
  hash?: string | null;
  pos?: number;
  playing?: boolean;
  speed?: number;
}

interface SyncGuard {
  until: number;
  playing: boolean | null;
  seekPosSec: number | null;
  speed: number | null;
}

interface BeatPayload {
  from?: string;
  name?: string;
  joined?: number;
}

interface ChatPayload {
  from?: string;
  name?: string;
  text?: string;
}

interface ReactPayload {
  from?: string;
  kind?: string;
}

interface EndOrKickPayload {
  from?: string;
  target?: string;
}

interface PersonEntry {
  id: string;
  name: string;
  joined: number;
  lastBeatAt: number;
}

interface ChatMessage {
  id: string;
  from: string;
  name: string;
  text: string;
}

interface FloatingReaction {
  id: number;
  emoji: string;
  posClass: string;
  phase: 'enter' | 'float' | 'fade';
}

type RoomJoinStatus = 'idle' | 'joining' | 'connected' | 'not_found' | 'ended';

type FullscreenDiv = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
};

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

function normalizeGuestName(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim().slice(0, MAX_NAME_LEN);
  return trimmed || 'Web guest';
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
      return BAD_LINK ? '' : (localStorage.getItem(PASS_STORAGE_KEY) ?? '');
    } catch {
      return '';
    }
  });
  const [guestNameInput, setGuestNameInput] = useState(() => {
    try {
      return localStorage.getItem(NAME_STORAGE_KEY) ?? 'Web guest';
    } catch {
      return 'Web guest';
    }
  });

  const [draft, setDraft] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [checkingPass, setCheckingPass] = useState(false);
  const [passError, setPassError] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [roomStatus, setRoomStatus] = useState<RoomJoinStatus>('idle');
  const [hostState, setHostState] = useState<RoomStatePayload | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [endedReason, setEndedReason] = useState<string | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [localHash, setLocalHash] = useState<string | null>(null);
  const [hashingFile, setHashingFile] = useState(false);
  const [hashChangeNotice, setHashChangeNotice] = useState(false);
  const [following, setFollowing] = useState(false);

  const [people, setPeople] = useState<PersonEntry[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatOpen, setChatOpen] = useState(true);
  const [previewMessage, setPreviewMessage] = useState<ChatMessage | null>(null);
  const [floatingReactions, setFloatingReactions] = useState<FloatingReaction[]>([]);
  const [hostOnlyNotice, setHostOnlyNotice] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isFallbackFullscreen, setIsFallbackFullscreen] = useState(false);
  const [fullscreenReactionsOpen, setFullscreenReactionsOpen] = useState(false);
  const [shakeActive, setShakeActive] = useState(false);
  const prevCheckingPassRef = useRef(false);

  useEffect(() => {
    const applyTheme = () => {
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
    applyTheme();
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, []);

  useEffect(() => {
    if (prevCheckingPassRef.current && !checkingPass && passError) {
      setShakeActive(false);
      const raf = window.requestAnimationFrame(() => setShakeActive(true));
      const timer = window.setTimeout(() => setShakeActive(false), 460);
      prevCheckingPassRef.current = checkingPass;
      return () => {
        window.cancelAnimationFrame(raf);
        window.clearTimeout(timer);
      };
    }
    prevCheckingPassRef.current = checkingPass;
  }, [checkingPass, passError]);

  const myIdRef = useRef<string>(randomUuid());
  const channelRef = useRef<RealtimeChannel | null>(null);
  const isSubscribedRef = useRef(false);
  const videoContainerRef = useRef<FullscreenDiv | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const videoFileRef = useRef<File | null>(null);
  const pickedForHostHashRef = useRef<string | null>(null);
  const followingRef = useRef(false);
  const chatOpenRef = useRef(true);
  const isFullscreenRef = useRef(false);
  const guestNameRef = useRef('Web guest');

  const lastEpochRef = useRef<number>(-Infinity);
  const revRef = useRef<number>(0);
  const hostIdRef = useRef<string | null>(null);
  const hostOnlyRef = useRef<boolean>(false);
  const latestHostStateRef = useRef<RoomStatePayload | null>(null);
  const latestSyncStateRef = useRef<RoomStatePayload | null>(null);
  const syncGuardRef = useRef<SyncGuard>({
    until: 0,
    playing: null,
    seekPosSec: null,
    speed: null,
  });
  const unlockingAutoplayRef = useRef(false);
  const seekSendTimerRef = useRef<number | null>(null);
  const hostOnlyNoticeTimerRef = useRef<number | null>(null);
  const hashRequestIdRef = useRef(0);
  const previewTimerRef = useRef<number | null>(null);
  const reactionIdRef = useRef(0);
  const reactionSlotRef = useRef(0);
  const reactionTimersRef = useRef<number[]>([]);

  const isFullscreen = isNativeFullscreen || isFallbackFullscreen;

  followingRef.current = following;
  videoFileRef.current = videoFile;
  chatOpenRef.current = chatOpen;
  isFullscreenRef.current = isFullscreen;
  guestNameRef.current = normalizeGuestName(guestNameInput);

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

  const clearRoomSocialState = useCallback(() => {
    setPeople([]);
    setMessages([]);
    setChatInput('');
    setPreviewMessage(null);
    setFloatingReactions([]);
    setHostOnlyNotice(false);
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (seekSendTimerRef.current !== null) {
      window.clearTimeout(seekSendTimerRef.current);
      seekSendTimerRef.current = null;
    }
    if (hostOnlyNoticeTimerRef.current !== null) {
      window.clearTimeout(hostOnlyNoticeTimerRef.current);
      hostOnlyNoticeTimerRef.current = null;
    }
    for (const tid of reactionTimersRef.current) {
      window.clearTimeout(tid);
    }
    reactionTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
        videoUrlRef.current = null;
      }
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
      if (seekSendTimerRef.current !== null) {
        window.clearTimeout(seekSendTimerRef.current);
      }
      if (hostOnlyNoticeTimerRef.current !== null) {
        window.clearTimeout(hostOnlyNoticeTimerRef.current);
      }
      for (const tid of reactionTimersRef.current) {
        window.clearTimeout(tid);
      }
    };
  }, []);

  const upsertPerson = useCallback((id: string, name: string, joined: number) => {
    const now = Date.now();
    setPeople((prev) => {
      const existing = prev.find((p) => p.id === id);
      const nextEntry: PersonEntry = {
        id,
        name,
        joined,
        lastBeatAt: now,
      };
      const updated = existing
        ? prev.map((p) => (p.id === id ? nextEntry : p))
        : [...prev, nextEntry];
      return [...updated].sort((a, b) => a.joined - b.joined);
    });
  }, []);

  const removePerson = useCallback((id: string) => {
    setPeople((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const spawnFloatingReaction = useCallback((kind: ReactionKind) => {
    const id = ++reactionIdRef.current;
    const slot = reactionSlotRef.current % REACTION_POSITION_CLASSES.length;
    reactionSlotRef.current += 1;
    const item: FloatingReaction = {
      id,
      emoji: REACTION_EMOJI[kind],
      posClass: REACTION_POSITION_CLASSES[slot],
      phase: 'enter',
    };
    setFloatingReactions((prev) => [...prev.slice(-18), item]);

    const t1 = window.setTimeout(() => {
      setFloatingReactions((prev) =>
        prev.map((r) => (r.id === id ? { ...r, phase: 'float' } : r)),
      );
    }, 20);
    const t2 = window.setTimeout(() => {
      setFloatingReactions((prev) =>
        prev.map((r) => (r.id === id ? { ...r, phase: 'fade' } : r)),
      );
    }, 2700);
    const t3 = window.setTimeout(() => {
      setFloatingReactions((prev) => prev.filter((r) => r.id !== id));
    }, 3100);

    reactionTimersRef.current.push(t1, t2, t3);
  }, []);

  const appendChatMessage = useCallback((msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg].slice(-MAX_CHAT_HISTORY));
    if (!chatOpenRef.current || isFullscreenRef.current) {
      setPreviewMessage(msg);
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
      previewTimerRef.current = window.setTimeout(() => {
        setPreviewMessage(null);
        previewTimerRef.current = null;
      }, 3000);
    }
  }, []);

  const sendBeat = useCallback(
    (channel: RealtimeChannel | null) => {
      if (!channel || !isSubscribedRef.current) return;
      const myName = guestNameRef.current;
      void channel.send({
        type: 'broadcast',
        event: 'beat',
        payload: {
          from: myIdRef.current,
          name: myName,
          joined: GUEST_JOINED_SENTINEL,
        },
      });
      upsertPerson(myIdRef.current, myName, GUEST_JOINED_SENTINEL);
    },
    [upsertPerson],
  );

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

  const applyPlaybackState = useCallback(
    (state: RoomStatePayload | null, forceSeek = false) => {
      const videoEl = videoRef.current;
      if (!videoEl || !state) return;

      const targetSpeed =
        typeof state.speed === 'number' && Number.isFinite(state.speed) && state.speed > 0
          ? state.speed
          : 1;
      const targetPlaying = Boolean(state.playing);

      let targetSec: number | null = null;
      let willSeek = false;
      if (videoEl.readyState >= 1 && typeof state.pos === 'number' && Number.isFinite(state.pos)) {
        let clampedSec = Math.max(0, state.pos / 1000);
        if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
          clampedSec = Math.min(videoEl.duration, clampedSec);
        }
        const tolerance = !targetPlaying || videoEl.paused ? 0.3 : 1.5;
        if (forceSeek || Math.abs(videoEl.currentTime - clampedSec) > tolerance) {
          targetSec = clampedSec;
          willSeek = true;
        }
      }

      const willChangeSpeed = Math.abs(videoEl.playbackRate - targetSpeed) >= 0.001;
      const willChangePlay = targetPlaying ? videoEl.paused && !videoEl.ended : !videoEl.paused;

      if (willSeek || willChangeSpeed || willChangePlay) {
        syncGuardRef.current = {
          until: Date.now() + 800,
          playing: willChangePlay ? targetPlaying : null,
          seekPosSec: willSeek ? targetSec : null,
          speed: willChangeSpeed ? targetSpeed : null,
        };
      }

      if (willChangeSpeed) {
        videoEl.playbackRate = targetSpeed;
      }

      if (willSeek && targetSec !== null) {
        videoEl.currentTime = targetSec;
      }

      if (targetPlaying) {
        if (videoEl.paused && !videoEl.ended) {
          void videoEl.play().catch(() => {});
        }
      } else if (!videoEl.paused) {
        videoEl.pause();
      }
    },
    [],
  );

  const showHostOnlyNotice = useCallback(() => {
    setHostOnlyNotice(true);
    if (hostOnlyNoticeTimerRef.current !== null) {
      window.clearTimeout(hostOnlyNoticeTimerRef.current);
    }
    hostOnlyNoticeTimerRef.current = window.setTimeout(() => {
      setHostOnlyNotice(false);
      hostOnlyNoticeTimerRef.current = null;
    }, 3000);
  }, []);

  const broadcastGuestStateCommand = useCallback(() => {
    const channel = channelRef.current;
    const videoEl = videoRef.current;
    const hostSnapshot = latestHostStateRef.current;
    if (!channel || !isSubscribedRef.current || !videoEl || !followingRef.current) return;
    if (hostOnlyRef.current) return;

    revRef.current += 1;
    const nextRev = revRef.current;
    const posMs = Math.max(0, Math.round(videoEl.currentTime * 1000));
    const playing = !videoEl.paused && !videoEl.ended;
    const speed = videoEl.playbackRate;

    const payload: RoomStatePayload = {
      from: myIdRef.current,
      name: guestNameRef.current,
      cmd: true,
      rev: nextRev,
      epoch: hostSnapshot?.epoch ?? (Number.isFinite(lastEpochRef.current) ? lastEpochRef.current : 0),
      hostOnly: false,
      host: false,
      note: '',
      playing,
      pos: posMs,
      speed,
      size: hostSnapshot?.size ?? null,
      duration: hostSnapshot?.duration ?? null,
      hash: hostSnapshot?.hash ?? null,
    };

    latestSyncStateRef.current = payload;
    void channel.send({
      type: 'broadcast',
      event: 'state',
      payload,
    });
  }, []);

  const isEventGuarded = useCallback(
    (kind: 'play' | 'pause' | 'seek' | 'rate'): boolean => {
      if (unlockingAutoplayRef.current) return true;
      const videoEl = videoRef.current;
      const guard = syncGuardRef.current;
      if (!videoEl || Date.now() >= guard.until) return false;

      if (kind === 'play') {
        return guard.playing === true && !videoEl.paused;
      }
      if (kind === 'pause') {
        return guard.playing === false && videoEl.paused;
      }
      if (kind === 'rate') {
        return guard.speed !== null && Math.abs(videoEl.playbackRate - guard.speed) < 0.01;
      }
      if (kind === 'seek') {
        const tolerance = Math.max(0.8, 0.8 * (guard.speed ?? videoEl.playbackRate ?? 1));
        return (
          guard.seekPosSec !== null &&
          Math.abs(videoEl.currentTime - guard.seekPosSec) <= tolerance
        );
      }
      return false;
    },
    [],
  );

  const handleVideoUserAction = useCallback(
    (kind: 'play' | 'pause' | 'seek' | 'rate') => {
      if (!followingRef.current) return;
      const videoEl = videoRef.current;
      if (!videoEl) return;

      if (isEventGuarded(kind)) return;

      // Avoid emitting spurious play/pause during an active seek scrub
      if ((kind === 'play' || kind === 'pause') && videoEl.seeking) return;

      if (hostOnlyRef.current) {
        if (seekSendTimerRef.current !== null) {
          window.clearTimeout(seekSendTimerRef.current);
          seekSendTimerRef.current = null;
        }
        applyPlaybackState(latestHostStateRef.current, true);
        showHostOnlyNotice();
        return;
      }

      if (kind === 'seek') {
        if (seekSendTimerRef.current !== null) {
          window.clearTimeout(seekSendTimerRef.current);
        }
        seekSendTimerRef.current = window.setTimeout(() => {
          seekSendTimerRef.current = null;
          broadcastGuestStateCommand();
        }, 120);
        return;
      }

      broadcastGuestStateCommand();
    },
    [applyPlaybackState, broadcastGuestStateCommand, isEventGuarded, showHostOnlyNotice],
  );

  const handleUnlockSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (checkingPass) return;

    setCheckingPass(true);
    setPassError(null);

    try {
      const response = await fetch(`${SERVER.url}/rest/v1/rpc/check_watch_password`, {
        method: 'POST',
        headers: {
          apikey: SERVER.key,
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
    clearRoomSocialState();
    setHashChangeNotice(false);
    setEndedReason(null);
    setPass('');
    setPassError(null);
    setRoomStatus('idle');
    setHostState(null);
    setHostId(null);
  };

  useEffect(() => {
    if (!pass) {
      setRoomStatus('idle');
      setHostState(null);
      setHostId(null);
      setEndedReason(null);
      clearRoomSocialState();
      return;
    }

    if (!code) {
      setRoomStatus('not_found');
      setHostState(null);
      setHostId(null);
      setEndedReason(null);
      clearRoomSocialState();
      return;
    }

    let cancelled = false;
    let receivedHostState = false;
    let terminated = false;

    myIdRef.current = randomUuid();
    lastEpochRef.current = -Infinity;
    revRef.current = 0;
    hostIdRef.current = null;
    hostOnlyRef.current = false;
    latestHostStateRef.current = null;
    latestSyncStateRef.current = null;
    syncGuardRef.current = { until: 0, playing: null, seekPosSec: null, speed: null };
    isSubscribedRef.current = false;

    setRoomStatus('joining');
    setHostState(null);
    setHostId(null);
    setEndedReason(null);
    clearRoomSocialState();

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
      .on('broadcast', { event: 'beat' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as BeatPayload | undefined;
        if (!data || typeof data.from !== 'string' || !data.from) return;
        const personName = normalizeGuestName(data.name);
        const joinedAt =
          typeof data.joined === 'number' && Number.isFinite(data.joined)
            ? data.joined
            : Date.now();
        upsertPerson(data.from, personName, joinedAt);
      })
      .on('broadcast', { event: 'bye' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as { from?: string } | undefined;
        if (data?.from) {
          removePerson(data.from);
        }
      })
      .on('broadcast', { event: 'chat' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as ChatPayload | undefined;
        if (!data || typeof data.text !== 'string') return;
        const cleanText = data.text.trim().slice(0, MAX_CHAT_LEN);
        if (!cleanText) return;
        const senderId = typeof data.from === 'string' && data.from ? data.from : 'unknown';
        const senderName = normalizeGuestName(data.name);
        appendChatMessage({
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          from: senderId,
          name: senderName,
          text: cleanText,
        });
      })
      .on('broadcast', { event: 'react' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as ReactPayload | undefined;
        if (!data || typeof data.kind !== 'string') return;
        if (data.kind in REACTION_EMOJI) {
          spawnFloatingReaction(data.kind as ReactionKind);
        }
      })
      .on('broadcast', { event: 'state' }, ({ payload }) => {
        if (cancelled || terminated) return;
        const data = payload as RoomStatePayload | undefined;
        if (!data) return;

        const incomingRev =
          typeof data.rev === 'number' && Number.isFinite(data.rev) ? data.rev : 0;

        if (data.host === true) {
          const incomingEpoch = typeof data.epoch === 'number' ? data.epoch : 0;
          if (incomingEpoch < lastEpochRef.current) return;
          if (
            incomingEpoch === lastEpochRef.current &&
            data.cmd === false &&
            incomingRev < revRef.current
          ) {
            return;
          }

          lastEpochRef.current = incomingEpoch;
          if (incomingRev > revRef.current) {
            revRef.current = incomingRev;
          }
          if (data.from) {
            hostIdRef.current = data.from;
            setHostId(data.from);
          }
          hostOnlyRef.current = Boolean(data.hostOnly);
          latestHostStateRef.current = data;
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
          if (typeof data.epoch === 'number' && data.epoch < lastEpochRef.current) return;
          if (data.cmd === false && incomingRev < revRef.current) return;
          if (incomingRev > revRef.current) {
            revRef.current = incomingRev;
          }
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
        if (data?.from && hostIdRef.current && data.from === hostIdRef.current) {
          if (data.target) {
            removePerson(data.target);
          }
          if (data.target === myIdRef.current) {
            terminated = true;
            window.clearTimeout(timeoutId);
            videoRef.current?.pause();
            setFollowing(false);
            setEndedReason('You were removed from the room by the host.');
            setRoomStatus('ended');
            cleanupChannel(false);
          }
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
  }, [
    pass,
    code,
    attempt,
    appendChatMessage,
    applyPlaybackState,
    clearPickedVideo,
    clearRoomSocialState,
    removePerson,
    sendBeat,
    sendBye,
    spawnFloatingReaction,
    upsertPerson,
  ]);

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

  // Expire people without a beat for 60s
  useEffect(() => {
    if (roomStatus !== 'connected') return;
    const intervalId = window.setInterval(() => {
      const cutoff = Date.now() - BEAT_EXPIRY_MS;
      setPeople((prev) => {
        const filtered = prev.filter((p) => p.lastBeatAt >= cutoff);
        return filtered.length === prev.length ? prev : filtered;
      });
    }, 5000);
    return () => window.clearInterval(intervalId);
  }, [roomStatus]);

  // Auto-scroll chat to newest message when open
  useEffect(() => {
    if (chatOpen && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages, chatOpen]);

  const handleNameChange = (value: string) => {
    const capped = value.slice(0, MAX_NAME_LEN);
    setGuestNameInput(capped);
    try {
      localStorage.setItem(NAME_STORAGE_KEY, capped);
    } catch {
      /* storage blocked */
    }
  };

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
    const normalized = normalizeGuestName(guestNameInput);
    setGuestNameInput(normalized);
    guestNameRef.current = normalized;
    try {
      localStorage.setItem(NAME_STORAGE_KEY, normalized);
    } catch {
      /* storage blocked */
    }

    flushSync(() => {
      setFollowing(true);
    });
    sendBeat(channelRef.current);

    if (channelRef.current && isSubscribedRef.current) {
      void channelRef.current.send({
        type: 'broadcast',
        event: 'hello',
        payload: { from: myIdRef.current },
      });
    }

    const videoEl = videoRef.current;
    const latest = latestSyncStateRef.current;
    if (videoEl) {
      const shouldPlay = Boolean(latest?.playing);
      unlockingAutoplayRef.current = true;
      void videoEl
        .play()
        .then(() => {
          if (!shouldPlay && !videoEl.paused) {
            videoEl.pause();
          }
          unlockingAutoplayRef.current = false;
          applyPlaybackState(latestSyncStateRef.current);
        })
        .catch(() => {
          unlockingAutoplayRef.current = false;
        });
      applyPlaybackState(latest);
    }
  };

  const handleSendChat = (event: FormEvent) => {
    event.preventDefault();
    const cleanText = chatInput.trim().slice(0, MAX_CHAT_LEN);
    if (!cleanText || !channelRef.current || !isSubscribedRef.current) return;

    const myName = guestNameRef.current;
    void channelRef.current.send({
      type: 'broadcast',
      event: 'chat',
      payload: {
        from: myIdRef.current,
        name: myName,
        text: cleanText,
      },
    });

    setMessages((prev) =>
      [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          from: myIdRef.current,
          name: myName,
          text: cleanText,
        },
      ].slice(-MAX_CHAT_HISTORY),
    );
    setChatInput('');
  };

  const handleSendReaction = (kind: ReactionKind) => {
    if (!channelRef.current || !isSubscribedRef.current) return;
    void channelRef.current.send({
      type: 'broadcast',
      event: 'react',
      payload: {
        from: myIdRef.current,
        kind,
      },
    });
    spawnFloatingReaction(kind);
  };

  const exitFullscreen = useCallback(() => {
    const doc = document as FullscreenDoc;
    setIsFallbackFullscreen(false);
    setFullscreenReactionsOpen(false);
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) {
        void doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    }
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (isFullscreen) {
      exitFullscreen();
      return;
    }

    const container = videoContainerRef.current;
    const doc = document as FullscreenDoc;
    if (!container) return;

    setFullscreenReactionsOpen(false);

    const canNative =
      (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? true) &&
      (typeof container.requestFullscreen === 'function' ||
        typeof container.webkitRequestFullscreen === 'function');

    if (!canNative) {
      setIsFallbackFullscreen(true);
      return;
    }

    try {
      if (typeof container.requestFullscreen === 'function') {
        await container.requestFullscreen();
      } else if (typeof container.webkitRequestFullscreen === 'function') {
        await container.webkitRequestFullscreen();
      } else {
        setIsFallbackFullscreen(true);
      }
    } catch {
      setIsFallbackFullscreen(true);
    }
  }, [exitFullscreen, isFullscreen]);

  // Sync native fullscreen state & handle Esc in fallback fullscreen
  useEffect(() => {
    const doc = document as FullscreenDoc;
    const handleFsChange = () => {
      const active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      setIsNativeFullscreen(active);
      if (!active) {
        setFullscreenReactionsOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  useEffect(() => {
    if (!isFallbackFullscreen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsFallbackFullscreen(false);
        setFullscreenReactionsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFallbackFullscreen]);

  // Reset fullscreen when leaving watch view
  useEffect(() => {
    if (roomStatus !== 'connected' || !following || !videoUrl) {
      exitFullscreen();
    }
  }, [roomStatus, following, videoUrl, exitFullscreen]);

  const toggleChat = () => {
    setChatOpen((open) => {
      const next = !open;
      if (next) {
        setPreviewMessage(null);
        if (previewTimerRef.current !== null) {
          window.clearTimeout(previewTimerRef.current);
          previewTimerRef.current = null;
        }
      }
      return next;
    });
  };

  const handlePreviewPillClick = () => {
    if (isFullscreen) {
      exitFullscreen();
    }
    setChatOpen(true);
    setPreviewMessage(null);
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  };

  const expectedHostHash = hostState?.hash ? hostState.hash.trim().toLowerCase() : '';
  const isExactCopy = Boolean(localHash && expectedHostHash && localHash === expectedHostHash);
  const inWatchView = roomStatus === 'connected' && following && Boolean(videoUrl);

  return (
    <div className="flex min-h-dvh flex-col bg-bg font-sans text-ink">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[420px] bg-[radial-gradient(ellipse_62%_50%_at_50%_-10%,color-mix(in_srgb,var(--lumen-accent)_20%,transparent),transparent)]"
      />

      <header className="sticky top-0 z-30 border-b border-subtle-outline bg-bg/75 backdrop-blur-xl pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 safe-x sm:px-6">
          <a href="/" className="flex items-center gap-2.5 text-ink whitespace-nowrap shrink-0">
            <LumenEmblem className="!h-7 sm:!h-8" />
            <span className="font-brand text-xl lowercase sm:text-2xl">lumen</span>
          </a>

          <div className="flex items-center gap-2 shrink-0">
            {inWatchView && (
              <button
                type="button"
                onClick={toggleChat}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-[12px] border px-3 text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  chatOpen
                    ? 'border-accent bg-accent-container text-ink'
                    : 'border-subtle-outline bg-surface text-ink hover:bg-surface-high'
                }`}
              >
                <ChatCircle size={15} weight="bold" />
                <span>{chatOpen ? 'Hide chat' : 'Chat'}</span>
              </button>
            )}

            {pass ? (
              <button
                type="button"
                onClick={handleLock}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-surface-high whitespace-nowrap"
              >
                <Lock size={14} weight="bold" />
                <span>Lock</span>
              </button>
            ) : (
              <a
                href="/"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-muted transition-colors hover:text-ink whitespace-nowrap"
              >
                <ArrowLeft size={14} weight="bold" />
                <span>Home</span>
              </a>
            )}
          </div>
        </div>
      </header>

      <main
        className={`mx-auto flex w-full flex-1 flex-col safe-x pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 sm:px-6 ${
          inWatchView ? 'max-w-6xl justify-start' : 'max-w-lg justify-center py-8'
        }`}
      >
        {SERVER.ref && (
          <p className="mb-3 break-all text-center text-xs text-muted">
            Custom server: {SERVER.ref}.supabase.co
          </p>
        )}
        {BAD_LINK ? (
          <section className="mx-auto w-full rounded-[24px] border border-subtle-outline bg-surface-low p-6 text-center">
            <h1 className="font-heading text-xl font-bold text-ink">This room link is broken</h1>
            <p className="mt-2 text-sm text-muted">Ask the host to send the link again.</p>
          </section>
        ) : !code ? (
          <section className="mx-auto w-full rounded-[24px] border border-subtle-outline bg-surface-low p-6 sm:p-7 text-center lumen-glow">
            <p className="text-xs font-medium text-muted">Watch together</p>
            <h1 className="mt-1.5 font-heading text-2xl font-bold tracking-tight text-ink">
              Enter room code
            </h1>
            <form
              className="mt-5 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                const typed = String(new FormData(e.currentTarget).get('room') ?? '')
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, '');
                if (typed.length === 6) window.location.assign(`/watch/?room=${typed}`);
              }}
            >
              <input
                name="room"
                required
                minLength={6}
                maxLength={6}
                autoCapitalize="characters"
                autoComplete="off"
                placeholder="ABC123"
                aria-label="Room code"
                className="min-h-[52px] w-full rounded-[14px] border border-subtle-outline bg-surface px-4 text-center font-heading text-2xl uppercase tracking-[0.24em] tabular-nums text-ink placeholder:text-muted/40"
              />
              <button
                type="submit"
                className="min-h-[48px] w-full rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity duration-150 hover:opacity-90"
              >
                Join room
              </button>
            </form>
          </section>
        ) : !pass ? (
          <section
            className={`mx-auto w-full rounded-[24px] border border-subtle-outline bg-surface-low p-6 sm:p-7 lumen-glow ${
              shakeActive ? 'animate-shake' : ''
            }`}
          >
            <div className="text-center">
              <p className="text-xs font-medium text-muted">Room code</p>
              <h1 className="mt-1.5 font-heading text-4xl font-bold tracking-[0.22em] text-ink tabular-nums sm:text-5xl">
                {code}
              </h1>
            </div>

            <form
              onSubmit={(e) => void handleUnlockSubmit(e)}
              className="mt-6 space-y-3 border-t border-subtle-outline pt-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-heading text-sm font-semibold text-ink">Room password</h2>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type={showPass ? 'text' : 'password'}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Enter password"
                  aria-label="Room password"
                  aria-invalid={Boolean(passError)}
                  autoComplete="current-password"
                  className={`min-h-[46px] min-w-0 flex-1 rounded-[12px] border bg-surface px-3.5 text-sm text-ink placeholder:text-muted transition-colors ${
                    passError ? 'border-error' : 'border-subtle-outline'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  aria-label={showPass ? 'Hide password' : 'Show password'}
                  className="inline-flex min-h-[46px] shrink-0 items-center gap-1.5 rounded-[12px] border border-subtle-outline bg-surface px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-surface-high whitespace-nowrap"
                >
                  {showPass ? <EyeSlash size={16} weight="bold" /> : <Eye size={16} weight="bold" />}
                  <span>{showPass ? 'Hide' : 'Show'}</span>
                </button>
              </div>

              {passError && (
                <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-error">
                  <Warning size={14} weight="bold" />
                  <span>{passError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={checkingPass}
                className="inline-flex min-h-[46px] w-full items-center justify-center rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity duration-150 hover:opacity-90 disabled:opacity-60"
              >
                {checkingPass ? 'Checking…' : 'Join room'}
              </button>
            </form>

            <div className="mt-5 space-y-2.5 border-t border-subtle-outline pt-5 text-center">
              {!SERVER.ref && (<a
                href={openInLumenHref}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-subtle-outline bg-surface px-5 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-surface-high"
              >
                Open in Lumen
              </a>)}
              <a
                href="https://github.com/smith-png/Lumen/releases/latest"
                className="inline-flex min-h-[40px] w-full items-center justify-center rounded-full px-4 text-xs font-semibold text-muted transition-colors hover:text-ink"
              >
                Get or update Lumen
              </a>
              <p className="text-xs text-muted">
                Android only. You need your own copy of the video.
              </p>
            </div>
          </section>
        ) : inWatchView && hostState ? (
          <div
            className={`grid grid-cols-1 gap-4 ${
              chatOpen && !isFullscreen
                ? 'min-[900px]:grid-cols-[minmax(0,1fr)_360px] min-[900px]:items-start'
                : ''
            }`}
          >
            {/* 16:9 Player + Live syncing room bar */}
            <div className="min-w-0 space-y-3">
              <div
                ref={videoContainerRef}
                className={
                  isFallbackFullscreen
                    ? 'fixed inset-0 z-50 flex h-dvh w-screen items-center justify-center bg-black pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] transition-all duration-150'
                    : isNativeFullscreen
                      ? 'relative flex h-full w-full items-center justify-center overflow-hidden bg-black'
                      : 'relative aspect-video w-full overflow-hidden rounded-[24px] border border-subtle-outline bg-black lumen-glow transition-all duration-150'
                }
              >
                {videoUrl && (
                  <video
                    key={videoUrl}
                    ref={videoRef}
                    src={videoUrl}
                    controls
                    controlsList="nofullscreen"
                    playsInline
                    onDoubleClick={(e) => e.preventDefault()}
                    onLoadedMetadata={() => {
                      if (followingRef.current) {
                        applyPlaybackState(latestSyncStateRef.current);
                      }
                    }}
                    onPlay={() => handleVideoUserAction('play')}
                    onPause={() => handleVideoUserAction('pause')}
                    onSeeked={() => handleVideoUserAction('seek')}
                    onRateChange={() => handleVideoUserAction('rate')}
                    className="block h-full w-full bg-black object-contain"
                  />
                )}

                {/* Top-right video container controls (reactions toggle in fullscreen + fullscreen toggle) */}
                <div
                  className={`absolute z-30 flex items-center gap-2 ${
                    isFallbackFullscreen
                      ? 'top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))]'
                      : 'top-3 right-3'
                  }`}
                >
                  {isFullscreen && (
                    <button
                      type="button"
                      onClick={() => setFullscreenReactionsOpen((open) => !open)}
                      aria-label="Reactions"
                      aria-expanded={fullscreenReactionsOpen}
                      className={`inline-flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-colors duration-150 ${
                        fullscreenReactionsOpen
                          ? 'border-accent bg-accent text-on-accent'
                          : 'border-white/15 bg-black/70 text-white hover:bg-black/90'
                      }`}
                    >
                      <Smiley size={20} weight="bold" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white backdrop-blur-md transition-colors duration-150 hover:bg-black/90"
                  >
                    {isFullscreen ? (
                      <CornersIn size={20} weight="bold" />
                    ) : (
                      <CornersOut size={20} weight="bold" />
                    )}
                  </button>
                </div>

                {/* Fullscreen reaction pill bar */}
                {isFullscreen && fullscreenReactionsOpen && (
                  <div
                    role="group"
                    aria-label="Reactions"
                    className={`absolute z-30 inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/85 px-2 py-1 shadow-xl backdrop-blur-md transition-all duration-150 ${
                      isFallbackFullscreen
                        ? 'top-[calc(max(0.75rem,env(safe-area-inset-top))+3.25rem)] right-[max(0.75rem,env(safe-area-inset-right))]'
                        : 'top-16 right-3'
                    }`}
                  >
                    {REACTIONS.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        onClick={() => handleSendReaction(item.kind)}
                        aria-label={item.label}
                        title={item.label}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-full text-lg transition-transform duration-150 hover:scale-110 hover:bg-white/10 active:scale-95"
                      >
                        {item.emoji}
                      </button>
                    ))}
                  </div>
                )}

                {/* Host-only playback control notice */}
                {hostOnlyNotice && (
                  <div
                    role="status"
                    className={`pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 rounded-full border border-subtle-outline bg-bg/90 px-4 py-2 text-xs font-semibold text-ink shadow-lg backdrop-blur-md whitespace-nowrap ${
                      isFallbackFullscreen ? 'top-[max(1rem,env(safe-area-inset-top))]' : 'top-4'
                    }`}
                  >
                    Only the host can control playback
                  </div>
                )}

                {/* Floating reactions over video */}
                <div className="pointer-events-none absolute inset-0 overflow-hidden">
                  {floatingReactions.map((r) => (
                    <span
                      key={r.id}
                      aria-hidden="true"
                      className={`absolute bottom-14 text-3xl transition-all ${r.posClass} ${
                        r.phase === 'enter'
                          ? 'translate-y-4 scale-90 opacity-0 duration-200'
                          : r.phase === 'float'
                            ? '-translate-y-24 scale-100 opacity-100 duration-[2600ms] ease-out'
                            : '-translate-y-36 scale-95 opacity-0 duration-300'
                      }`}
                    >
                      {r.emoji}
                    </span>
                  ))}
                </div>

                {/* New-message preview pill when chat is closed or in fullscreen */}
                {(!chatOpen || isFullscreen) && previewMessage && (
                  <button
                    type="button"
                    onClick={handlePreviewPillClick}
                    className={`absolute z-20 flex max-w-[260px] items-center gap-2 rounded-full border border-subtle-outline bg-bg/90 px-3.5 py-2 text-left text-xs text-ink shadow-lg backdrop-blur-md transition-all duration-150 hover:border-accent ${
                      isFallbackFullscreen
                        ? 'right-[max(0.75rem,env(safe-area-inset-right))] bottom-[calc(3.5rem+env(safe-area-inset-bottom))]'
                        : 'right-3 bottom-14'
                    }`}
                  >
                    <span className="shrink-0 font-semibold text-accent">{previewMessage.name}:</span>
                    <span className="truncate">{previewMessage.text}</span>
                  </button>
                )}
              </div>

              {/* Syncing status & room strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-subtle-outline bg-surface-low px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-accent whitespace-nowrap">
                    <span className="h-2 w-2 rounded-full bg-accent animate-pulse" aria-hidden="true" />
                    <span>{hostState.playing ? 'Syncing · Playing' : 'Syncing · Paused'}</span>
                    {typeof hostState.speed === 'number' && hostState.speed !== 1 && (
                      <span className="tabular-nums opacity-80">· {hostState.speed}×</span>
                    )}
                  </span>
                  <span aria-hidden="true" className="text-muted">·</span>
                  <span className="text-muted whitespace-nowrap">
                    Room <span className="font-semibold text-ink tabular-nums">{code}</span>
                  </span>
                  <span aria-hidden="true" className="text-muted">·</span>
                  <span className="text-muted truncate max-w-[180px]">
                    Host <span className="font-semibold text-ink">{hostState.name?.trim() || 'Unknown'}</span>
                  </span>
                  {hostState.hostOnly && (
                    <>
                      <span aria-hidden="true" className="text-muted">·</span>
                      <span className="text-muted whitespace-nowrap">Host controls playback</span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {!chatOpen && (
                    <div
                      role="group"
                      aria-label="Reactions"
                      className="inline-flex items-center gap-0.5 rounded-full border border-subtle-outline bg-surface px-1.5 py-0.5"
                    >
                      {REACTIONS.map((item) => (
                        <button
                          key={item.kind}
                          type="button"
                          onClick={() => handleSendReaction(item.kind)}
                          aria-label={item.label}
                          title={item.label}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-base transition-transform duration-150 hover:scale-110 hover:bg-surface-high active:scale-95"
                        >
                          {item.emoji}
                        </button>
                      ))}
                    </div>
                  )}

                  <label className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-[10px] border border-subtle-outline bg-surface px-3 font-semibold text-ink transition-colors hover:bg-surface-high whitespace-nowrap">
                    <FilmStrip size={14} weight="bold" className="text-accent" />
                    <span>Change video</span>
                    <input
                      type="file"
                      accept="video/*,.mkv,.mp4,.webm,.mov,.avi,.m4v,.ts,.m2ts,.ogv"
                      onChange={(e) => void handleVideoPick(e)}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* People + Chat + Reactions fixed-height panel (side panel >= 900px, stacked below 900px with input pinned at bottom) */}
            {chatOpen && !isFullscreen && (
              <aside
                aria-label="Room chat, people and reactions"
                className="flex h-[clamp(340px,46dvh,440px)] min-[900px]:h-[clamp(420px,54dvh,520px)] flex-col overflow-hidden rounded-[24px] border border-subtle-outline bg-surface-low lumen-glow"
              >
                <div className="shrink-0 border-b border-subtle-outline px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-1.5 font-heading text-sm font-semibold text-ink">
                      <Users size={15} weight="bold" className="text-accent" />
                      <span>People</span>
                      <span className="font-sans text-xs font-medium tabular-nums text-muted">
                        · {people.length}
                      </span>
                    </h2>
                    <button
                      type="button"
                      onClick={toggleChat}
                      aria-label="Close chat"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-surface hover:text-ink"
                    >
                      <X size={15} weight="bold" />
                    </button>
                  </div>

                  {people.length > 0 ? (
                    <ul className="mt-2 flex max-h-[56px] flex-wrap gap-x-3 gap-y-1 overflow-y-auto lumen-scroll text-xs">
                      {people.map((p) => {
                        const isHost = hostId !== null && p.id === hostId;
                        const isSelf = p.id === myIdRef.current;
                        return (
                          <li key={p.id} className="inline-flex items-center gap-1 text-ink">
                            <span>{p.name}</span>
                            {isHost && <span className="font-semibold text-accent">(Host)</span>}
                            {isSelf && <span className="text-muted">(You)</span>}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="mt-1.5 text-xs text-muted">Waiting for participants…</p>
                  )}
                </div>

                <div
                  ref={chatScrollRef}
                  className="min-h-0 flex-1 overflow-y-auto lumen-scroll px-4 py-3 space-y-2.5"
                >
                  {messages.length === 0 ? (
                    <p className="text-xs text-muted">No messages yet.</p>
                  ) : (
                    messages.map((msg) => (
                      <div key={msg.id} className="text-sm leading-snug break-words">
                        <span
                          className={`font-semibold ${
                            msg.from === hostId ? 'text-accent' : 'text-ink'
                          }`}
                        >
                          {msg.name}
                        </span>
                        <span className="text-muted">: </span>
                        <span className="text-ink/90">{msg.text}</span>
                      </div>
                    ))
                  )}
                </div>

                <div className="mt-auto shrink-0 border-t border-subtle-outline bg-surface-low p-3">
                  <div
                    role="group"
                    aria-label="Reactions"
                    className="grid grid-cols-6 gap-1 pb-2.5"
                  >
                    {REACTIONS.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        onClick={() => handleSendReaction(item.kind)}
                        aria-label={item.label}
                        title={item.label}
                        className="inline-flex h-9 items-center justify-center rounded-[10px] border border-subtle-outline bg-surface text-lg transition-transform duration-150 hover:scale-105 hover:bg-surface-high active:scale-95"
                      >
                        {item.emoji}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={handleSendChat} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value.slice(0, MAX_CHAT_LEN))}
                      maxLength={MAX_CHAT_LEN}
                      placeholder="Message…"
                      aria-label="Chat message"
                      className="min-h-[42px] min-w-0 flex-1 rounded-[12px] border border-subtle-outline bg-surface px-3 text-sm text-ink placeholder:text-muted"
                    />
                    <button
                      type="submit"
                      disabled={!chatInput.trim()}
                      aria-label="Send message"
                      className="inline-flex min-h-[42px] min-w-[42px] shrink-0 items-center justify-center rounded-[12px] bg-accent px-3 text-on-accent transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
                    >
                      <PaperPlaneRight size={17} weight="bold" />
                    </button>
                  </form>
                </div>
              </aside>
            )}
          </div>
        ) : (
          <section className="mx-auto w-full rounded-[24px] border border-subtle-outline bg-surface-low p-6 sm:p-7 lumen-glow">
            {/* Room header bar across waiting / disconnected / ended / ready states */}
            <div className="flex items-center justify-between gap-3 border-b border-subtle-outline pb-4">
              <div>
                <p className="text-xs font-medium text-muted">Room</p>
                <p className="font-heading text-xl font-bold tracking-[0.16em] tabular-nums text-ink">
                  {code}
                </p>
              </div>
              {roomStatus === 'joining' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle-outline bg-surface px-3 py-1 text-xs font-semibold text-muted">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" aria-hidden="true" />
                  <span>Waiting</span>
                </span>
              )}
              {roomStatus === 'connected' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-container px-3 py-1 text-xs font-semibold text-accent">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  <span>Connected</span>
                </span>
              )}
              {roomStatus === 'not_found' && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-error-container px-3 py-1 text-xs font-semibold text-error">
                  <span>Disconnected</span>
                </span>
              )}
              {roomStatus === 'ended' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-subtle-outline bg-surface px-3 py-1 text-xs font-semibold text-muted">
                  <span>{endedReason?.includes('removed') ? 'Disconnected' : 'Ended'}</span>
                </span>
              )}
            </div>

            {/* Waiting state */}
            {roomStatus === 'joining' && (
              <div className="py-6 text-center space-y-4">
                <div className="relative mx-auto flex h-14 w-14 items-center justify-center">
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 rounded-full border border-accent/40 animate-ping"
                  />
                  <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-accent-container text-accent">
                    <Broadcast size={22} weight="bold" />
                  </span>
                </div>
                <div className="space-y-1">
                  <h2 className="font-heading text-lg font-semibold text-ink">Waiting for room…</h2>
                  <p className="text-xs text-muted">
                    Looking for host playback state on watch-{code}
                  </p>
                </div>
                <div className="pt-1">
                  {!SERVER.ref && (<a
                    href={openInLumenHref}
                    className="inline-flex min-h-[40px] items-center justify-center rounded-full border border-subtle-outline bg-surface px-4 text-xs font-semibold text-ink transition-colors hover:bg-surface-high"
                  >
                    Open in Lumen instead
                  </a>)}
                </div>
              </div>
            )}

            {/* Disconnected (unreachable / timed out) */}
            {roomStatus === 'not_found' && (
              <div className="py-5 text-center space-y-4">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-error-container text-error">
                  <WifiSlash size={22} weight="bold" />
                </span>
                <div className="space-y-1">
                  <h2 className="font-heading text-lg font-semibold text-ink">
                    Disconnected
                  </h2>
                  <p className="text-sm text-muted">
                    Could not reach room {code}. Make sure the host still has it open in Lumen.
                  </p>
                </div>
                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setAttempt((a) => a + 1)}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity duration-150 hover:opacity-90"
                  >
                    <ArrowClockwise size={16} weight="bold" />
                    <span>Try again</span>
                  </button>
                  <a
                    href="/"
                    className="inline-flex min-h-[40px] w-full items-center justify-center rounded-full text-xs font-semibold text-muted transition-colors hover:text-ink"
                  >
                    Back to Lumen
                  </a>
                </div>
              </div>
            )}

            {/* Ended / kicked state */}
            {roomStatus === 'ended' && (
              <div className="py-5 text-center space-y-4">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-subtle-outline bg-surface text-muted">
                  {endedReason?.includes('removed') ? (
                    <WifiSlash size={22} weight="bold" className="text-error" />
                  ) : (
                    <StopCircle size={22} weight="bold" />
                  )}
                </span>
                <div className="space-y-1">
                  <h2 className="font-heading text-lg font-semibold text-ink">
                    {endedReason?.includes('removed') ? 'Disconnected' : 'Room ended'}
                  </h2>
                  <p className="text-sm text-muted">
                    {endedReason ?? 'Room ended.'}
                  </p>
                </div>
                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      clearPickedVideo();
                      clearRoomSocialState();
                      setHashChangeNotice(false);
                      setAttempt((a) => a + 1);
                    }}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity duration-150 hover:opacity-90"
                  >
                    <ArrowClockwise size={16} weight="bold" />
                    <span>Try again</span>
                  </button>
                  <a
                    href="/"
                    className="inline-flex min-h-[40px] w-full items-center justify-center rounded-full text-xs font-semibold text-muted transition-colors hover:text-ink"
                  >
                    Back to Lumen
                  </a>
                </div>
              </div>
            )}

            {/* Connected setup: choose local file & name */}
            {roomStatus === 'connected' && hostState && (
              <div className="mt-4 space-y-4">
                <dl className="space-y-2.5 text-sm">
                  <div className="flex items-baseline justify-between gap-4">
                    <dt className="text-xs text-muted">Host</dt>
                    <dd className="text-right font-semibold text-ink">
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
                  <div>
                    <label
                      htmlFor="watch-guest-name"
                      className="block text-xs font-medium text-muted"
                    >
                      Your name
                    </label>
                    <input
                      id="watch-guest-name"
                      type="text"
                      value={guestNameInput}
                      onChange={(e) => handleNameChange(e.target.value)}
                      maxLength={MAX_NAME_LEN}
                      placeholder="Web guest"
                      className="mt-1.5 min-h-[44px] w-full rounded-[12px] border border-subtle-outline bg-surface px-3.5 text-sm text-ink placeholder:text-muted"
                    />
                  </div>

                  {hashChangeNotice && (
                    <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-error">
                      <Warning size={14} weight="bold" />
                      <span>The host changed the video. Please choose your video again.</span>
                    </p>
                  )}

                  <label className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] border border-subtle-outline bg-surface px-4 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-surface-high">
                    <FilmStrip size={17} weight="bold" className="text-accent" />
                    <span>{videoFile ? 'Choose another video' : 'Choose your video'}</span>
                    <input
                      type="file"
                      accept="video/*,.mkv,.mp4,.webm,.mov,.avi,.m4v,.ts,.m2ts,.ogv"
                      onChange={(e) => void handleVideoPick(e)}
                      className="sr-only"
                    />
                  </label>

                  {videoFile && (
                    <div className="space-y-3 rounded-[16px] border border-subtle-outline bg-bg p-3.5">
                      <p className="truncate text-xs font-medium text-muted">{videoFile.name}</p>

                      {hashingFile ? (
                        <p className="flex items-center gap-2 text-xs text-muted">
                          <span className="h-2 w-2 rounded-full bg-accent animate-pulse" aria-hidden="true" />
                          <span>Checking file…</span>
                        </p>
                      ) : isExactCopy ? (
                        <div className="space-y-3">
                          <p className="flex items-center gap-1.5 text-xs font-semibold text-accent">
                            <CheckCircle size={16} weight="bold" />
                            <span>Exact copy</span>
                          </p>
                          <button
                            type="button"
                            onClick={handleJoinAndWatch}
                            className="inline-flex min-h-[46px] w-full items-center justify-center rounded-full bg-accent px-5 text-sm font-semibold text-on-accent transition-opacity duration-150 hover:opacity-90"
                          >
                            Join and watch
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <p className="flex items-center gap-1.5 text-xs font-semibold text-error">
                            <Warning size={16} weight="bold" />
                            <span>Not the same file</span>
                          </p>
                          <button
                            type="button"
                            onClick={handleJoinAndWatch}
                            className="inline-flex min-h-[46px] w-full items-center justify-center rounded-full border border-subtle-outline bg-surface px-5 text-sm font-semibold text-ink transition-colors duration-150 hover:bg-surface-high"
                          >
                            Watch anyway
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
