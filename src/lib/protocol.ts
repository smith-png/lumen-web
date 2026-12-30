export const PROTOCOL_VERSION = 1 as const;

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;
export const CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export const CHANNEL_PREFIX = 'share:';
export const BROADCAST_EVENT = 'signal';

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

export const DATA_CHANNEL_LABEL = 'file-transfer';
export const CONNECTION_TIMEOUT_MS = 20_000;
export const JOIN_RETRY_INTERVAL_MS = 2_000;
export const CREATOR_RECONNECT_DELAY_MS = 1_000;
export const CREATOR_MAX_VISIBLE_FAILURES = 3;

export const CHUNK_SIZE = 16 * 1024; // 16 KB
export const HIGH_WATER_MARK = 4 * 1024 * 1024; // 4 MB
export const LOW_WATER_MARK = 1 * 1024 * 1024; // 1 MB
export const MAX_FILE_SIZE = 300 * 1024 * 1024; // 300 MB

export type SignalMessageType = 'join' | 'offer' | 'answer' | 'ice' | 'busy';

export interface SignalJoinData {}

export interface SignalSdpData {
  to: string;
  sdp: string;
}

export interface SignalIceData {
  to: string;
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

export interface SignalBusyData {
  to: string;
  reason: string;
}

export type SignalMessage =
  | { v: 1; from: string; type: 'join'; data: SignalJoinData }
  | { v: 1; from: string; type: 'offer'; data: SignalSdpData }
  | { v: 1; from: string; type: 'answer'; data: SignalSdpData }
  | { v: 1; from: string; type: 'ice'; data: SignalIceData }
  | { v: 1; from: string; type: 'busy'; data: SignalBusyData };

export type FileControlMessage =
  | { type: 'file-start'; id: string; name: string; size: number; mime: string }
  | { type: 'file-end'; id: string }
  | { type: 'file-received'; id: string; bytes: number }
  | { type: 'file-error'; id: string; reason: string };

export interface CandidateInfo {
  localType: string;
  remoteType: string;
  localProtocol?: string;
  remoteProtocol?: string;
}

export function generateCode(): string {
  const alphabetLen = CODE_ALPHABET.length;
  // Largest multiple of alphabetLen <= 256 for unbiased rejection sampling
  const limit = Math.floor(256 / alphabetLen) * alphabetLen;
  const result: string[] = [];
  const buf = new Uint8Array(16);

  while (result.length < CODE_LENGTH) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < CODE_LENGTH; i++) {
      if (buf[i] < limit) {
        result.push(CODE_ALPHABET[buf[i] % alphabetLen]);
      }
    }
  }
  return result.join('');
}

export function normalizeCode(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidCode(code: string): boolean {
  return CODE_REGEX.test(code);
}

export function generatePeerId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function shortPeerId(peerId: string): string {
  return peerId.slice(0, 8);
}

export function parseSignalMessage(payload: unknown): SignalMessage | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const msg = payload as Record<string, unknown>;
  if (msg.v !== PROTOCOL_VERSION) return null;
  if (typeof msg.from !== 'string' || msg.from.length === 0) return null;
  if (typeof msg.type !== 'string') return null;
  if (typeof msg.data !== 'object' || msg.data === null) return null;

  const data = msg.data as Record<string, unknown>;

  switch (msg.type) {
    case 'join':
      return { v: 1, from: msg.from, type: 'join', data: {} };
    case 'offer':
    case 'answer':
      if (typeof data.to !== 'string' || typeof data.sdp !== 'string') return null;
      return {
        v: 1,
        from: msg.from,
        type: msg.type,
        data: { to: data.to, sdp: data.sdp },
      };
    case 'ice':
      if (typeof data.to !== 'string' || typeof data.candidate !== 'string') return null;
      return {
        v: 1,
        from: msg.from,
        type: 'ice',
        data: {
          to: data.to,
          candidate: data.candidate,
          sdpMid: typeof data.sdpMid === 'string' ? data.sdpMid : null,
          sdpMLineIndex: typeof data.sdpMLineIndex === 'number' ? data.sdpMLineIndex : null,
        },
      };
    case 'busy':
      if (typeof data.to !== 'string' || typeof data.reason !== 'string') return null;
      return {
        v: 1,
        from: msg.from,
        type: 'busy',
        data: { to: data.to, reason: data.reason },
      };
    default:
      return null;
  }
}

export function parseFileControlMessage(raw: string): FileControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const msg = parsed as Record<string, unknown>;
  if (typeof msg.type !== 'string' || typeof msg.id !== 'string' || msg.id.length === 0) {
    return null;
  }

  switch (msg.type) {
    case 'file-start':
      if (
        typeof msg.name !== 'string' ||
        typeof msg.size !== 'number' ||
        !Number.isFinite(msg.size) ||
        msg.size < 0
      ) {
        return null;
      }
      return {
        type: 'file-start',
        id: msg.id,
        name: msg.name,
        size: msg.size,
        mime: typeof msg.mime === 'string' ? msg.mime : 'application/octet-stream',
      };
    case 'file-end':
      return { type: 'file-end', id: msg.id };
    case 'file-received':
      if (typeof msg.bytes !== 'number' || !Number.isFinite(msg.bytes) || msg.bytes < 0) {
        return null;
      }
      return { type: 'file-received', id: msg.id, bytes: msg.bytes };
    case 'file-error':
      return {
        type: 'file-error',
        id: msg.id,
        reason: typeof msg.reason === 'string' ? msg.reason : 'Unknown error',
      };
    default:
      return null;
  }
}

/**
 * Extracts only the ICE candidate type (host, srflx, prflx, relay) from an SDP
 * candidate string so logs never contain IP addresses or hostnames.
 */
export function extractCandidateType(candidateSdp: string): string {
  const match = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(candidateSdp);
  return match ? match[1].toLowerCase() : 'unknown';
}

export function buildJoinLink(code: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('code', code);
  return url.toString();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bytes: number, elapsedMs: number): string {
  if (elapsedMs <= 0 || bytes <= 0) return '0.00 MB/s';
  const mbPerSec = bytes / (1024 * 1024) / (elapsedMs / 1000);
  return `${mbPerSec.toFixed(2)} MB/s`;
}

export function formatDuration(elapsedMs: number): string {
  if (elapsedMs < 0) return '0.0s';
  const sec = elapsedMs / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}m ${rem.toFixed(1)}s`;
}
