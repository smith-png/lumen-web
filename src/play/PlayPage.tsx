import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLeft,
  ClosedCaptioning,
  CornersIn,
  CornersOut,
  Pause,
  Play,
  Warning,
  X,
} from '@phosphor-icons/react';
import { subtitleFileToVttBlobUrl } from './srtToVtt';

type VideoWithExperimentalProps = HTMLVideoElement & {
  audioTracks?: { length: number };
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
};

type FullscreenElement = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

interface PlaybackDiagnostics {
  videoWidth: number | null;
  hasAudio: boolean;
  errorCode: number | null;
  errorMessage: string | null;
}

const INITIAL_DIAGNOSTICS: PlaybackDiagnostics = {
  videoWidth: null,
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

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const CONTROLS_HIDE_MS = 3000;
const DOUBLE_TAP_MS = 280;
const HOLD_2X_MS = 300;
const MOVE_CANCEL_PX = 14;

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatSpeed(rate: number): string {
  return `${Number.isInteger(rate) ? rate : rate.toString()}x`;
}

export function PlayPage() {
  const containerRef = useRef<FullscreenElement | null>(null);
  const videoRef = useRef<VideoWithExperimentalProps | null>(null);
  const trackRef = useRef<HTMLTrackElement | null>(null);
  const seekTrackRef = useRef<HTMLDivElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);

  const videoUrlRef = useRef<string | null>(null);
  const subtitleUrlRef = useRef<string | null>(null);

  const hideTimerRef = useRef<number | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const seekFeedbackTimerRef = useRef<number | null>(null);

  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' } | null>(null);
  const gestureRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    moved: boolean;
    holding2x: boolean;
    savedSpeed: number;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    moved: false,
    holding2x: false,
    savedSpeed: 1,
  });

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);

  const [subtitleName, setSubtitleName] = useState<string | null>(null);
  const [subtitleUrl, setSubtitleUrl] = useState<string | null>(null);
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isHolding2x, setIsHolding2x] = useState(false);

  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreviewTime, setSeekPreviewTime] = useState<number | null>(null);

  const [controlsVisible, setControlsVisible] = useState(true);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [seekFeedback, setSeekFeedback] = useState<{
    side: 'left' | 'right';
    label: string;
    key: number;
  } | null>(null);

  const [diagnostics, setDiagnostics] = useState<PlaybackDiagnostics>(INITIAL_DIAGNOSTICS);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(
    (playingOverride?: boolean) => {
      clearHideTimer();
      const playing = playingOverride ?? isPlaying;
      if (!playing || isSeeking || speedMenuOpen) return;
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, CONTROLS_HIDE_MS);
    },
    [clearHideTimer, isPlaying, isSeeking, speedMenuOpen],
  );

  const revealControls = useCallback(
    (playingOverride?: boolean) => {
      setControlsVisible(true);
      scheduleHideControls(playingOverride);
    },
    [scheduleHideControls],
  );

  // Sync hide timer whenever playback, seeking, or menu state changes
  useEffect(() => {
    if (!videoUrl) {
      clearHideTimer();
      return;
    }
    if (controlsVisible && isPlaying && !isSeeking && !speedMenuOpen) {
      scheduleHideControls(true);
    } else {
      clearHideTimer();
    }
    return clearHideTimer;
  }, [videoUrl, controlsVisible, isPlaying, isSeeking, speedMenuOpen, scheduleHideControls, clearHideTimer]);

  // Revoke active object URLs & clear timers on unmount
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
      if (subtitleUrlRef.current) URL.revokeObjectURL(subtitleUrlRef.current);
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      if (seekFeedbackTimerRef.current !== null) window.clearTimeout(seekFeedbackTimerRef.current);
    };
  }, []);

  // Track container fullscreen state
  useEffect(() => {
    const doc = document as FullscreenDocument;
    const handleFsChange = () => {
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  // Ensure loaded subtitle track is activated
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

  const syncDiagnostics = useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const detectedAudio = Boolean(
      (videoEl.audioTracks && videoEl.audioTracks.length > 0) ||
        videoEl.mozHasAudio ||
        (typeof videoEl.webkitAudioDecodedByteCount === 'number' &&
          videoEl.webkitAudioDecodedByteCount > 0),
    );

    const err = videoEl.error;
    setDiagnostics((prev) => ({
      videoWidth: videoEl.readyState >= 1 ? videoEl.videoWidth : prev.videoWidth,
      hasAudio: prev.hasAudio || detectedAudio,
      errorCode: err ? err.code : null,
      errorMessage: err ? err.message || '' : null,
    }));
  }, []);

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
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackRate(1);
    setIsHolding2x(false);
    setControlsVisible(true);
    setSpeedMenuOpen(false);
    setDiagnostics(INITIAL_DIAGNOSTICS);
  };

  const handleSubtitlePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setSubtitleError(null);
    try {
      const { url } = await subtitleFileToVttBlobUrl(file);
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
      }
      subtitleUrlRef.current = url;
      setSubtitleUrl(url);
      setSubtitleName(file.name);
      revealControls();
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
    setSubtitleError(null);
    revealControls();
  };

  const handleBackToPicker = useCallback(() => {
    const doc = document as FullscreenDocument;
    if (doc.fullscreenElement && doc.exitFullscreen) {
      void doc.exitFullscreen().catch(() => {});
    } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
      doc.webkitExitFullscreen();
    }

    clearHideTimer();
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setVideoFile(null);
    setVideoUrl(null);
    setSubtitleName(null);
    setSubtitleUrl(null);
    setSubtitleError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackRate(1);
    setIsHolding2x(false);
    setSpeedMenuOpen(false);
    setControlsVisible(true);
    setDiagnostics(INITIAL_DIAGNOSTICS);
  }, [clearHideTimer]);

  const togglePlayPause = useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (videoEl.paused || videoEl.ended) {
      void videoEl.play().catch(() => {});
      revealControls(true);
    } else {
      videoEl.pause();
      revealControls(false);
    }
  }, [revealControls]);

  const seekBy = useCallback(
    (deltaSeconds: number, showFeedbackIndicator = false) => {
      const videoEl = videoRef.current;
      if (!videoEl) return;
      const maxDuration = Number.isFinite(videoEl.duration) ? videoEl.duration : duration;
      const nextTime = Math.max(0, Math.min(maxDuration || Infinity, videoEl.currentTime + deltaSeconds));
      videoEl.currentTime = nextTime;
      setCurrentTime(nextTime);

      if (showFeedbackIndicator) {
        if (seekFeedbackTimerRef.current !== null) {
          window.clearTimeout(seekFeedbackTimerRef.current);
        }
        setSeekFeedback({
          side: deltaSeconds < 0 ? 'left' : 'right',
          label: deltaSeconds < 0 ? '-10s' : '+10s',
          key: Date.now(),
        });
        seekFeedbackTimerRef.current = window.setTimeout(() => {
          setSeekFeedback(null);
        }, 650);
      }

      if (controlsVisible) {
        scheduleHideControls();
      }
    },
    [duration, controlsVisible, scheduleHideControls],
  );

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const doc = document as FullscreenDocument;
    if (!container) return;

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) {
        void doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
    } else if (container.requestFullscreen) {
      void container.requestFullscreen().catch(() => {});
    } else if (container.webkitRequestFullscreen) {
      container.webkitRequestFullscreen();
    }
    revealControls();
  }, [revealControls]);

  const selectSpeed = useCallback(
    (rate: number) => {
      const videoEl = videoRef.current;
      setPlaybackRate(rate);
      if (videoEl) {
        videoEl.playbackRate = rate;
      }
      setSpeedMenuOpen(false);
      revealControls();
    },
    [revealControls],
  );

  // Keyboard shortcuts: Space, ArrowLeft, ArrowRight, F
  useEffect(() => {
    if (!videoUrl) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.code === 'Space' || event.key === ' ') {
        event.preventDefault();
        togglePlayPause();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekBy(-10, true);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekBy(10, true);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [videoUrl, togglePlayPause, seekBy, toggleFullscreen]);

  // Gesture surface: tap (show/hide), double-tap (seek ±10s), hold (2x until release)
  const handleSurfacePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    const currentSavedSpeed = playbackRate;
    gestureRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      holding2x: false,
      savedSpeed: currentSavedSpeed,
    };

    holdTimerRef.current = window.setTimeout(() => {
      const state = gestureRef.current;
      if (!state.active || state.moved) return;

      state.holding2x = true;
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;

      const videoEl = videoRef.current;
      if (videoEl) {
        state.savedSpeed = videoEl.playbackRate || playbackRate;
        videoEl.playbackRate = 2;
        if (videoEl.paused && !videoEl.ended) {
          void videoEl.play().catch(() => {});
        }
      }
      setIsHolding2x(true);
    }, HOLD_2X_MS);
  };

  const handleSurfacePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = gestureRef.current;
    if (!state.active || state.pointerId !== event.pointerId || state.moved) return;

    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
      state.moved = true;
      if (!state.holding2x && holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = null;
      }
    }
  };

  const finishSurfaceGesture = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const state = gestureRef.current;
    if (!state.active || state.pointerId !== event.pointerId) return;

    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    const wasHolding2x = state.holding2x;
    const wasMoved = state.moved;
    const savedSpeed = state.savedSpeed;

    state.active = false;
    state.pointerId = null;
    state.holding2x = false;

    if (wasHolding2x) {
      const videoEl = videoRef.current;
      if (videoEl) {
        videoEl.playbackRate = savedSpeed;
      }
      setPlaybackRate(savedSpeed);
      setIsHolding2x(false);
      return;
    }

    if (cancelled || wasMoved) return;

    if (speedMenuOpen) {
      setSpeedMenuOpen(false);
      revealControls();
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const side: 'left' | 'right' = event.clientX < rect.left + rect.width / 2 ? 'left' : 'right';
    const now = Date.now();
    const prevTap = lastTapRef.current;

    if (prevTap && now - prevTap.time < DOUBLE_TAP_MS && prevTap.side === side) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;
      seekBy(side === 'left' ? -10 : 10, true);
      return;
    }

    lastTapRef.current = { time: now, side };
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      lastTapRef.current = null;
      setControlsVisible((visible) => {
        const next = !visible;
        if (next) {
          scheduleHideControls();
        } else {
          clearHideTimer();
        }
        return next;
      });
    }, DOUBLE_TAP_MS);
  };

  // Custom 44px-tall seek bar scrubbing
  const seekFromClientX = useCallback(
    (clientX: number) => {
      const track = seekTrackRef.current;
      const videoEl = videoRef.current;
      if (!track || !videoEl) return;
      const total = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : duration;
      if (!total || total <= 0) return;

      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const targetTime = ratio * total;
      setSeekPreviewTime(targetTime);
      videoEl.currentTime = targetTime;
      setCurrentTime(targetTime);
    },
    [duration],
  );

  const handleSeekPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsSeeking(true);
    clearHideTimer();
    seekFromClientX(event.clientX);
  };

  const handleSeekPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isSeeking) return;
    event.stopPropagation();
    seekFromClientX(event.clientX);
  };

  const handleSeekPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isSeeking) return;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsSeeking(false);
    setSeekPreviewTime(null);
    scheduleHideControls();
  };

  const handleSeekKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(-5, false);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(5, false);
    }
  };

  const displayedTime = seekPreviewTime ?? currentTime;
  const progressPercent =
    duration > 0 ? Math.max(0, Math.min(100, (displayedTime / duration) * 100)) : 0;

  const hasSoundZeroWidth = diagnostics.videoWidth === 0 && diagnostics.hasAudio;
  const playbackErrorText =
    diagnostics.errorCode !== null
      ? `Code ${diagnostics.errorCode} (${MEDIA_ERROR_LABELS[diagnostics.errorCode] ?? 'UNKNOWN'})${
          diagnostics.errorMessage ? `: ${diagnostics.errorMessage}` : ''
        }`
      : null;

  // Before a file is picked: "Choose video file" button on black
  if (!videoUrl) {
    return (
      <main className="flex min-h-dvh w-full items-center justify-center bg-black px-6">
        <label className="inline-flex min-h-[48px] cursor-pointer items-center justify-center rounded-full bg-[#8A6BDB] px-6 py-3 text-sm font-semibold text-[#171615] transition-opacity hover:opacity-90 active:opacity-80">
          <span>Choose video file</span>
          <input
            type="file"
            accept="video/*,.mkv,.mp4,.webm,.mov,.avi,.m4v,.ts,.m2ts,.ogv"
            onChange={handleVideoPick}
            className="sr-only"
          />
        </label>
      </main>
    );
  }

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 h-dvh w-screen overflow-hidden bg-black text-white select-none"
    >
      <video
        key={videoUrl}
        ref={videoRef}
        src={videoUrl}
        playsInline
        autoPlay
        onLoadedMetadata={() => {
          const videoEl = videoRef.current;
          if (!videoEl) return;
          videoEl.playbackRate = playbackRate;
          if (Number.isFinite(videoEl.duration)) setDuration(videoEl.duration);
          setCurrentTime(videoEl.currentTime);
          syncDiagnostics();
        }}
        onLoadedData={syncDiagnostics}
        onCanPlay={syncDiagnostics}
        onResize={syncDiagnostics}
        onDurationChange={() => {
          const videoEl = videoRef.current;
          if (videoEl && Number.isFinite(videoEl.duration)) {
            setDuration(videoEl.duration);
          }
        }}
        onTimeUpdate={() => {
          const videoEl = videoRef.current;
          if (!videoEl) return;
          if (!isSeeking) {
            setCurrentTime(videoEl.currentTime);
          }
          syncDiagnostics();
        }}
        onPlay={() => {
          setIsPlaying(true);
          syncDiagnostics();
        }}
        onPause={() => {
          setIsPlaying(false);
          setControlsVisible(true);
        }}
        onEnded={() => {
          setIsPlaying(false);
          setControlsVisible(true);
        }}
        onError={syncDiagnostics}
        className="h-full w-full bg-black object-contain"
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

      {/* Gesture overlay for tap, double-tap seek, and hold-for-2x */}
      <div
        onPointerDown={handleSurfacePointerDown}
        onPointerMove={handleSurfacePointerMove}
        onPointerUp={(e) => finishSurfaceGesture(e, false)}
        onPointerCancel={(e) => finishSurfaceGesture(e, true)}
        className="absolute inset-0 z-10 touch-manipulation"
      />

      {/* Hold 2x indicator */}
      {isHolding2x && (
        <div className="pointer-events-none absolute top-16 left-1/2 z-30 -translate-x-1/2 rounded-full bg-black/80 px-4 py-1.5 text-xs font-semibold tracking-wide text-white ring-1 ring-white/15">
          2x speed
        </div>
      )}

      {/* Double-tap / key seek feedback */}
      {seekFeedback && (
        <div
          key={seekFeedback.key}
          className={`pointer-events-none absolute top-1/2 z-30 -translate-y-1/2 rounded-full bg-black/75 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 ${
            seekFeedback.side === 'left' ? 'left-8 sm:left-16' : 'right-8 sm:right-16'
          }`}
        >
          {seekFeedback.label}
        </div>
      )}

      {/* Codec / Subtitle / Playback Error Notices */}
      {(playbackErrorText || hasSoundZeroWidth || subtitleError) && (
        <div className="pointer-events-auto absolute top-20 left-1/2 z-30 flex w-[min(92vw,32rem)] -translate-x-1/2 flex-col gap-2">
          {playbackErrorText && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-red-500/40 bg-black/90 px-4 py-3 text-sm text-red-200 backdrop-blur-md"
            >
              <Warning size={18} weight="bold" className="mt-0.5 shrink-0 text-red-400" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-heading font-semibold text-white">Playback error</p>
                <p className="break-words text-xs text-red-200">{playbackErrorText}</p>
              </div>
            </div>
          )}

          {hasSoundZeroWidth && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border border-amber-500/40 bg-black/90 px-4 py-3 text-sm text-amber-200 backdrop-blur-md"
            >
              <Warning size={18} weight="bold" className="mt-0.5 shrink-0 text-amber-400" />
              <p className="text-xs leading-relaxed">
                Video codec is unsupported — audio is present, but video width is 0.
              </p>
            </div>
          )}

          {subtitleError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-2xl border border-red-500/40 bg-black/90 px-4 py-2.5 text-xs text-red-200 backdrop-blur-md"
            >
              <span>Subtitle error: {subtitleError}</span>
              <button
                type="button"
                onClick={() => setSubtitleError(null)}
                aria-label="Dismiss subtitle error"
                className="shrink-0 rounded-full p-1 text-red-200 hover:bg-white/10"
              >
                <X size={14} weight="bold" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Top Bar */}
      <header
        onPointerDown={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3 pt-3 pb-8 transition-opacity duration-200 sm:px-5 sm:pt-4 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={handleBackToPicker}
              aria-label="Back to file picker"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:bg-white/10"
            >
              <ArrowLeft size={22} weight="bold" />
            </button>
            <h1 className="truncate font-heading text-sm font-semibold text-white sm:text-base">
              {videoFile?.name ?? 'Video'}
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <input
              ref={subtitleInputRef}
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              onChange={handleSubtitlePick}
              className="sr-only"
            />
            <button
              type="button"
              onClick={() => {
                revealControls();
                subtitleInputRef.current?.click();
              }}
              title={subtitleName ? `Subtitle: ${subtitleName}` : 'Load .srt or .vtt subtitle'}
              aria-label={subtitleName ? `Change subtitle (${subtitleName})` : 'Load subtitle'}
              className={`inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors hover:bg-white/10 ${
                subtitleUrl ? 'text-[#8A6BDB]' : 'text-white'
              }`}
            >
              <ClosedCaptioning
                size={22}
                weight={subtitleUrl ? 'fill' : 'regular'}
              />
              {subtitleName && (
                <span className="hidden max-w-[10rem] truncate text-white/90 sm:inline">
                  {subtitleName}
                </span>
              )}
            </button>

            {subtitleUrl && (
              <button
                type="button"
                onClick={handleClearSubtitle}
                aria-label="Remove subtitle"
                title="Remove subtitle"
                className="inline-flex h-11 w-9 items-center justify-center rounded-full text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X size={16} weight="bold" />
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-white transition-colors hover:bg-white/10"
            >
              {isFullscreen ? (
                <CornersIn size={22} weight="bold" />
              ) : (
                <CornersOut size={22} weight="bold" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Bottom Controls */}
      <footer
        onPointerDown={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-4 pt-10 pb-4 transition-opacity duration-200 sm:px-6 sm:pb-6 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div className="mx-auto max-w-4xl space-y-1">
          {/* 44px touch-height seek bar with 4px gradient track (#8A6BDB -> white) */}
          <div
            ref={seekTrackRef}
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={duration || 0}
            aria-valuenow={displayedTime}
            onPointerDown={handleSeekPointerDown}
            onPointerMove={handleSeekPointerMove}
            onPointerUp={handleSeekPointerEnd}
            onPointerCancel={handleSeekPointerEnd}
            onKeyDown={handleSeekKeyDown}
            className="group relative flex h-[44px] w-full cursor-pointer touch-none items-center"
          >
            <div className="relative h-[4px] w-full overflow-hidden rounded-full bg-white/25">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#8A6BDB] to-white"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div
              className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow transition-transform group-hover:scale-110"
              style={{ left: `${progressPercent}%` }}
            />
          </div>

          {/* Time on the left, duration on the right */}
          <div className="flex items-center justify-between text-xs font-medium tabular-nums text-white/85">
            <span>{formatClock(displayedTime)}</span>
            <span>{formatClock(duration)}</span>
          </div>

          {/* Transport buttons: back 10s, play/pause (large), forward 10s, speed */}
          <div className="relative flex items-center justify-center gap-4 pt-1 sm:gap-6">
            <button
              type="button"
              onClick={() => {
                seekBy(-10, false);
                revealControls();
              }}
              aria-label="Back 10 seconds"
              className="inline-flex h-12 min-w-[48px] items-center justify-center gap-1 rounded-full px-3 text-white transition-colors hover:bg-white/10"
            >
              <ArrowCounterClockwise size={22} weight="bold" />
              <span className="text-xs font-semibold tabular-nums">10</span>
            </button>

            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-105 active:scale-95"
            >
              {isPlaying ? (
                <Pause size={28} weight="fill" />
              ) : (
                <Play size={28} weight="fill" className="translate-x-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                seekBy(10, false);
                revealControls();
              }}
              aria-label="Forward 10 seconds"
              className="inline-flex h-12 min-w-[48px] items-center justify-center gap-1 rounded-full px-3 text-white transition-colors hover:bg-white/10"
            >
              <span className="text-xs font-semibold tabular-nums">10</span>
              <ArrowClockwise size={22} weight="bold" />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setSpeedMenuOpen((open) => !open);
                  revealControls();
                }}
                aria-label="Playback speed"
                aria-expanded={speedMenuOpen}
                className="inline-flex h-12 min-w-[56px] items-center justify-center rounded-full px-3 text-xs font-semibold tabular-nums text-white transition-colors hover:bg-white/10"
              >
                {formatSpeed(playbackRate)}
              </button>

              {speedMenuOpen && (
                <div
                  role="menu"
                  aria-label="Playback speed options"
                  className="absolute right-0 bottom-14 z-40 grid w-32 grid-cols-1 rounded-2xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-md"
                >
                  {SPEED_OPTIONS.map((rate) => {
                    const active = playbackRate === rate;
                    return (
                      <button
                        key={rate}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        onClick={() => selectSpeed(rate)}
                        className={`flex h-9 items-center justify-between rounded-xl px-3 text-xs font-semibold tabular-nums transition-colors ${
                          active
                            ? 'bg-[#8A6BDB] text-[#171615]'
                            : 'text-zinc-200 hover:bg-white/10'
                        }`}
                      >
                        <span>{formatSpeed(rate)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
