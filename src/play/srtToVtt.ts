function padHours(timestamp: string): string {
  // WebVTT requires 2-digit hours when hours are included (HH:MM:SS.mmm)
  const trimmed = timestamp.trim().replace(',', '.');
  const parts = trimmed.split(':');
  if (parts.length === 3 && parts[0].length === 1) {
    return `0${parts[0]}:${parts[1]}:${parts[2]}`;
  }
  return trimmed;
}

const SRT_CUE_TIMING_RE =
  /^(\s*)(\d{1,2}:\d{2}:\d{2}[,.]\d{3}|\d{2}:\d{2}[,.]\d{3})(\s*-->\s*)(\d{1,2}:\d{2}:\d{2}[,.]\d{3}|\d{2}:\d{2}[,.]\d{3})(.*)$/;

export function convertSrtToVtt(rawText: string): string {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!cleaned) {
    return 'WEBVTT\n\n';
  }

  // If already WebVTT, normalize line endings and return
  if (/^WEBVTT(?:\s|$)/.test(cleaned)) {
    return `${cleaned}\n`;
  }

  const lines = cleaned.split('\n');
  const output: string[] = ['WEBVTT', ''];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(SRT_CUE_TIMING_RE);
    if (match) {
      const [, , start, arrow, end, rest] = match;
      output.push(`${padHours(start)}${arrow.trim() === '-->' ? ' --> ' : arrow}${padHours(end)}${rest}`);
    } else {
      output.push(line);
    }
  }

  return `${output.join('\n')}\n`;
}

export async function subtitleFileToVttBlobUrl(
  file: File,
): Promise<{ url: string; convertedFromSrt: boolean }> {
  const text = await file.text();
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const isVtt =
    file.name.toLowerCase().endsWith('.vtt') && /^WEBVTT(?:\s|$)/.test(normalized.trimStart());

  const vttContent = isVtt ? `${normalized.trim()}\n` : convertSrtToVtt(text);
  const blob = new Blob([vttContent], { type: 'text/vtt;charset=utf-8' });
  return {
    url: URL.createObjectURL(blob),
    convertedFromSrt: !isVtt,
  };
}
