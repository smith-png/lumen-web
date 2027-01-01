import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { subtitleFileToVttBlobUrl } from './srtToVtt';

interface AudioTrackItem {
  id: string;
  kind: string;
  label: string;
  language: string;
  enabled: boolean;
}

interface AudioTrackListLike extends EventTarget {
  length: number;
  [index: number]: AudioTrackItem;
}

type VideoWithExperimentalProps = HTMLVideoElement & {
  audioTracks?: AudioTrackListLike;
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
};

interface VideoMetadataState {
  duration: number | null;
  videoWidth: number | null;
  videoHeight: number | null;
  hasAudio: boolean;
  errorCode: number | null;
  errorMessage: string | null;
}

const INITIAL_MEDIA_STATE: VideoMetadataState = {
  duration: null,
  videoWidth: null,
  videoHeight: null,
  hasAudio: false,
  errorCode: null,
  errorMessage: null,
};

const MEDIA_ERROR_LABELS: Record<number, string> = {
  1: 'MEDIA_ERR_ABORTED',
  2: 'MEDIA_ERR_NETWORK',
  3: 'MEDIA_ERR_DECODE',
  4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
};

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 1 : 2)} ${units[unitIndex]} (${bytes.toLocaleString()} bytes)`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    if (seconds === Infinity) return 'Live / Unknown';
    return '—';
  }
  const totalSeconds = Math.floor(seconds);
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const clock =
    hrs > 0
      ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
      : `${mins}:${String(secs).padStart(2, '0')}`;
  return `${clock} (${seconds.toFixed(2)}s)`;
}

export function PlayPage() {
  const videoRef = useRef<VideoWithExperimentalProps | null>(null);
  const trackRef = useRef<HTMLTrackElement | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const subtitleUrlRef = useRef<string | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);

  const [subtitleName, setSubtitleName] = useState<string | null>(null);
  const [subtitleUrl, setSubtitleUrl] = useState<string | null>(null);
  const [subtitleConverted, setSubtitleConverted] = useState(false);
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  const [mediaState, setMediaState] = useState<VideoMetadataState>(INITIAL_MEDIA_STATE);
  const [audioTracksSupported, setAudioTracksSupported] = useState<boolean>(false);
  const [audioTracks, setAudioTracks] = useState<AudioTrackItem[]>([]);

  const syncAudioTracks = useCallback((videoEl: VideoWithExperimentalProps | null) => {
    if (!videoEl) return;
    const list = videoEl.audioTracks;
    const supported = list !== undefined && list !== null;
    setAudioTracksSupported(supported);

    if (!supported) {
      setAudioTracks([]);
      return;
    }

    const items: AudioTrackItem[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const track = list[i];
      items.push({
        id: track.id,
        kind: track.kind,
        label: track.label,
        language: track.language,
        enabled: track.enabled,
      });
    }
    setAudioTracks(items);
  }, []);

  const syncMediaMetrics = useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const trackList = videoEl.audioTracks;
    const detectedAudio = Boolean(
      (trackList && trackList.length > 0) ||
        videoEl.mozHasAudio ||
        (typeof videoEl.webkitAudioDecodedByteCount === 'number' &&
          videoEl.webkitAudioDecodedByteCount > 0),
    );

    const err = videoEl.error;
    setMediaState((prev) => ({
      duration:
        videoEl.readyState >= 1 || Number.isFinite(videoEl.duration)
          ? videoEl.duration
          : prev.duration,
      videoWidth: videoEl.readyState >= 1 ? videoEl.videoWidth : prev.videoWidth,
      videoHeight: videoEl.readyState >= 1 ? videoEl.videoHeight : prev.videoHeight,
      hasAudio: prev.hasAudio || detectedAudio,
      errorCode: err ? err.code : null,
      errorMessage: err ? err.message || '' : null,
    }));

    syncAudioTracks(videoEl);
  }, [syncAudioTracks]);

  // Detect audioTracks API support on mount
  useEffect(() => {
    const probe = document.createElement('video') as VideoWithExperimentalProps;
    setAudioTracksSupported('audioTracks' in probe && probe.audioTracks != null);
  }, []);

  // Revoke any active object URLs on unmount
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) {
        URL.revokeObjectURL(videoUrlRef.current);
      }
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
      }
    };
  }, []);

  // Attach audioTracks listeners when video element is mounted
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    syncAudioTracks(videoEl);
    const trackList = videoEl.audioTracks;
    if (!trackList) return;

    const handleTrackChange = () => {
      syncMediaMetrics();
    };

    trackList.addEventListener('addtrack', handleTrackChange);
    trackList.addEventListener('removetrack', handleTrackChange);
    trackList.addEventListener('change', handleTrackChange);

    return () => {
      trackList.removeEventListener('addtrack', handleTrackChange);
      trackList.removeEventListener('removetrack', handleTrackChange);
      trackList.removeEventListener('change', handleTrackChange);
    };
  }, [videoUrl, syncAudioTracks, syncMediaMetrics]);

  // Ensure loaded subtitle track is shown automatically
  useEffect(() => {
    const videoEl = videoRef.current;
    const trackEl = trackRef.current;
    if (!videoEl || !trackEl || !subtitleUrl) return;

    const activateTrack = () => {
      if (trackEl.track) {
        trackEl.track.mode = 'showing';
      }
      for (let i = 0; i < videoEl.textTracks.length; i += 1) {
        videoEl.textTracks[i].mode = i === 0 ? 'showing' : 'disabled';
      }
    };

    activateTrack();
    trackEl.addEventListener('load', activateTrack);
    return () => {
      trackEl.removeEventListener('load', activateTrack);
    };
  }, [subtitleUrl, videoUrl]);

  const handleVideoPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
    }

    const nextUrl = URL.createObjectURL(file);
    videoUrlRef.current = nextUrl;
    setVideoFile(file);
    setVideoUrl(nextUrl);
    setMediaState(INITIAL_MEDIA_STATE);
    setAudioTracks([]);
  };

  const handleSubtitlePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setSubtitleError(null);
    try {
      const { url, convertedFromSrt } = await subtitleFileToVttBlobUrl(file);
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
      }
      subtitleUrlRef.current = url;
      setSubtitleUrl(url);
      setSubtitleName(file.name);
      setSubtitleConverted(convertedFromSrt);
    } catch (err) {
      setSubtitleError(err instanceof Error ? err.message : 'Failed to load subtitle file.');
    }
  };

  const handleClearSubtitle = () => {
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setSubtitleUrl(null);
    setSubtitleName(null);
    setSubtitleConverted(false);
    setSubtitleError(null);
  };

  const handleSwitchAudioTrack = (targetIndex: number) => {
    const videoEl = videoRef.current;
    const list = videoEl?.audioTracks;
    if (!list) return;

    for (let i = 0; i < list.length; i += 1) {
      list[i].enabled = i === targetIndex;
    }
    syncAudioTracks(videoEl);
  };

  const hasSoundZeroWidth =
    mediaState.videoWidth === 0 && mediaState.hasAudio && mediaState.errorCode === null;

  const errorText =
    mediaState.errorCode !== null
      ? `Code ${mediaState.errorCode} (${MEDIA_ERROR_LABELS[mediaState.errorCode] ?? 'UNKNOWN'})${
          mediaState.errorMessage ? `: ${mediaState.errorMessage}` : ''
        }`
      : 'None';

  const resolutionText =
    mediaState.videoWidth !== null && mediaState.videoHeight !== null
      ? `${mediaState.videoWidth} × ${mediaState.videoHeight}`
      : '—';

  return (
    <main className="min-h-screen bg-black text-zinc-100 px-4 py-6 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="space-y-1 border-b border-zinc-800 pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-white">
            Browser Playback Test
          </h1>
          <p className="text-sm text-zinc-400">
            Local file check using URL.createObjectURL. Nothing is uploaded or sent anywhere.
          </p>
        </header>

        <section className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
            <span>Choose video file</span>
            <input
              type="file"
              accept="video/*,.mkv,.mp4,.webm,.mov,.avi,.m4v,.ts,.m2ts,.ogv"
              onChange={handleVideoPick}
              className="sr-only"
            />
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
            <span>Load subtitle (.srt / .vtt)</span>
            <input
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              onChange={handleSubtitlePick}
              className="sr-only"
            />
          </label>

          {subtitleUrl && (
            <button
              type="button"
              onClick={handleClearSubtitle}
              className="rounded-lg border border-zinc-800 bg-black px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 hover:text-white"
            >
              Remove subtitle
            </button>
          )}
        </section>

        {subtitleError && (
          <p className="rounded-lg border border-red-900 bg-red-950/50 px-4 py-2.5 text-sm text-red-200">
            Subtitle error: {subtitleError}
          </p>
        )}

        {subtitleName && (
          <p className="text-xs text-zinc-400">
            Subtitle loaded: <span className="text-zinc-200">{subtitleName}</span>
            {subtitleConverted ? ' (converted SRT to WebVTT)' : ' (WebVTT)'}
          </p>
        )}

        <section className="overflow-hidden rounded-lg border border-zinc-800 bg-black">
          {videoUrl ? (
            <video
              key={videoUrl}
              ref={videoRef}
              src={videoUrl}
              controls
              playsInline
              onLoadedMetadata={syncMediaMetrics}
              onLoadedData={syncMediaMetrics}
              onCanPlay={syncMediaMetrics}
              onPlaying={syncMediaMetrics}
              onTimeUpdate={syncMediaMetrics}
              onDurationChange={syncMediaMetrics}
              onResize={syncMediaMetrics}
              onError={syncMediaMetrics}
              className="block max-h-[70vh] w-full bg-black"
            >
              {subtitleUrl && (
                <track
                  key={subtitleUrl}
                  ref={trackRef}
                  kind="subtitles"
                  src={subtitleUrl}
                  label={subtitleName ?? 'Subtitles'}
                  default
                />
              )}
            </video>
          ) : (
            <div className="flex aspect-video w-full items-center justify-center bg-zinc-950 px-4 text-center text-sm text-zinc-500">
              Select a local video file to test playback.
            </div>
          )}
        </section>

        {hasSoundZeroWidth && (
          <div
            role="alert"
            className="rounded-lg border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200"
          >
            Video codec is unsupported — audio is present, but video width is 0.
          </div>
        )}

        <section className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-white">Audio Tracks</h2>
          {!audioTracksSupported ? (
            <p className="text-sm text-zinc-400">
              Audio track switching not supported in this browser
            </p>
          ) : !videoUrl ? (
            <p className="text-sm text-zinc-400">Load a video to inspect audio tracks.</p>
          ) : audioTracks.length === 0 ? (
            <p className="text-sm text-zinc-400">No audio tracks reported for this video.</p>
          ) : (
            <div className="space-y-2">
              {audioTracks.map((track, idx) => (
                <button
                  key={`${track.id || idx}-${track.language}`}
                  type="button"
                  onClick={() => handleSwitchAudioTrack(idx)}
                  className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                    track.enabled
                      ? 'border-zinc-400 bg-zinc-800 text-white'
                      : 'border-zinc-800 bg-black text-zinc-300 hover:bg-zinc-900'
                  }`}
                >
                  <span>
                    {track.label || `Track ${idx + 1}`}
                    {track.language ? ` · ${track.language}` : ''}
                    {track.kind ? ` · ${track.kind}` : ''}
                  </span>
                  <span className="text-xs text-zinc-400">
                    {track.enabled ? 'Active' : 'Select'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 space-y-3">
          <h2 className="text-sm font-semibold text-white">Playback Details</h2>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-zinc-500">File name</dt>
              <dd className="mt-0.5 break-all text-zinc-100">{videoFile?.name ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Size</dt>
              <dd className="mt-0.5 tabular-nums text-zinc-100">
                {videoFile ? formatFileSize(videoFile.size) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">MIME type</dt>
              <dd className="mt-0.5 break-all text-zinc-100">
                {videoFile ? videoFile.type || '(empty)' : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Duration</dt>
              <dd className="mt-0.5 tabular-nums text-zinc-100">
                {formatDuration(mediaState.duration)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Resolution</dt>
              <dd className="mt-0.5 tabular-nums text-zinc-100">{resolutionText}</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-500">Playback error</dt>
              <dd
                className={`mt-0.5 break-words ${
                  mediaState.errorCode !== null ? 'text-red-300' : 'text-zinc-100'
                }`}
              >
                {errorText}
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </main>
  );
}
