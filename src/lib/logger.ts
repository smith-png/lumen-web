export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  timestamp: string;
  level: LogLevel;
  message: string;
}

// Redact accidental IPv4, IPv6, or Supabase key/URL patterns as defense in depth.
const IPV4_REGEX = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6_REGEX = /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}\b/g;
const JWT_REGEX = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const MDNS_REGEX = /\b[0-9a-fA-F-]{16,}\.local\b/g;

export function sanitizeLogMessage(text: string): string {
  return text
    .replace(JWT_REGEX, '[redacted-key]')
    .replace(IPV4_REGEX, '[redacted-ip]')
    .replace(IPV6_REGEX, '[redacted-ip]')
    .replace(MDNS_REGEX, '[redacted-host]');
}

export function formatTimestamp(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatLogsAsText(entries: LogEntry[]): string {
  return entries
    .map((e) => `[${e.timestamp}] ${e.level.toUpperCase()} ${e.message}`)
    .join('\n');
}
