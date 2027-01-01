import { useCallback, useEffect, useState } from 'react';

export type TimerMode = 'pomodoro' | 'timer' | 'clock';
export type PomodoroPhase = 'focus' | 'break' | 'longBreak';
export type CountdownStatus = 'idle' | 'running' | 'paused' | 'finished';

export interface PomodoroConfig {
  focusMinutes: number;
  breakMinutes: number;
  longBreakMinutes: number;
  roundsBeforeLongBreak: number;
}

export interface PomodoroState {
  config: PomodoroConfig;
  phase: PomodoroPhase;
  round: number;
  running: boolean;
  endTimeMs: number | null;
  pausedRemainingMs: number;
  readyMessage: string | null;
}

export interface CountdownTimerState {
  hours: number;
  minutes: number;
  seconds: number;
  status: CountdownStatus;
  endTimeMs: number | null;
  pausedRemainingMs: number;
}

export interface TimersPersistedState {
  version: 1;
  mode: TimerMode;
  pomodoro: PomodoroState;
  timer: CountdownTimerState;
}

const STORAGE_KEY = 'lumen.timers.v1';

const DEFAULT_POMODORO_CONFIG: PomodoroConfig = {
  focusMinutes: 25,
  breakMinutes: 5,
  longBreakMinutes: 15,
  roundsBeforeLongBreak: 4,
};

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function getPomodoroPhaseDurationMs(
  phase: PomodoroPhase,
  config: PomodoroConfig,
): number {
  switch (phase) {
    case 'focus':
      return config.focusMinutes * 60_000;
    case 'break':
      return config.breakMinutes * 60_000;
    case 'longBreak':
      return config.longBreakMinutes * 60_000;
  }
}

export function getCountdownConfiguredMs(hours: number, minutes: number, seconds: number): number {
  return ((hours * 3600) + (minutes * 60) + seconds) * 1000;
}

function getNextPomodoroStep(
  phase: PomodoroPhase,
  round: number,
  config: PomodoroConfig,
): { nextPhase: PomodoroPhase; nextRound: number; readyMessage: string } {
  if (phase === 'focus') {
    if (round >= config.roundsBeforeLongBreak) {
      return {
        nextPhase: 'longBreak',
        nextRound: config.roundsBeforeLongBreak,
        readyMessage: 'Focus ended. Long break is ready to start.',
      };
    }
    return {
      nextPhase: 'break',
      nextRound: round,
      readyMessage: 'Focus ended. Break is ready to start.',
    };
  }

  if (phase === 'break') {
    const nextRound = Math.min(config.roundsBeforeLongBreak, round + 1);
    return {
      nextPhase: 'focus',
      nextRound,
      readyMessage: `Break ended. Round ${nextRound} focus is ready to start.`,
    };
  }

  return {
    nextPhase: 'focus',
    nextRound: 1,
    readyMessage: 'Long break ended. Round 1 focus is ready to start.',
  };
}

function createDefaultState(): TimersPersistedState {
  const defaultFocusMs = getPomodoroPhaseDurationMs('focus', DEFAULT_POMODORO_CONFIG);
  const defaultTimerMs = getCountdownConfiguredMs(0, 5, 0);

  return {
    version: 1,
    mode: 'pomodoro',
    pomodoro: {
      config: { ...DEFAULT_POMODORO_CONFIG },
      phase: 'focus',
      round: 1,
      running: false,
      endTimeMs: null,
      pausedRemainingMs: defaultFocusMs,
      readyMessage: null,
    },
    timer: {
      hours: 0,
      minutes: 5,
      seconds: 0,
      status: 'idle',
      endTimeMs: null,
      pausedRemainingMs: defaultTimerMs,
    },
  };
}

function reconcilePomodoro(pomodoro: PomodoroState, nowMs: number): PomodoroState {
  if (!pomodoro.running || pomodoro.endTimeMs === null) {
    return pomodoro;
  }
  if (pomodoro.endTimeMs > nowMs) {
    return pomodoro;
  }

  const next = getNextPomodoroStep(pomodoro.phase, pomodoro.round, pomodoro.config);
  return {
    ...pomodoro,
    phase: next.nextPhase,
    round: next.nextRound,
    running: false,
    endTimeMs: null,
    pausedRemainingMs: getPomodoroPhaseDurationMs(next.nextPhase, pomodoro.config),
    readyMessage: next.readyMessage,
  };
}

function reconcileTimer(timer: CountdownTimerState, nowMs: number): CountdownTimerState {
  if (timer.status !== 'running' || timer.endTimeMs === null) {
    return timer;
  }
  if (timer.endTimeMs > nowMs) {
    return timer;
  }
  return {
    ...timer,
    status: 'finished',
    endTimeMs: null,
    pausedRemainingMs: 0,
  };
}

function sanitizeLoadedState(raw: unknown, nowMs: number): TimersPersistedState {
  const fallback = createDefaultState();
  if (!raw || typeof raw !== 'object') return fallback;

  const obj = raw as Record<string, unknown>;
  const mode: TimerMode =
    obj.mode === 'pomodoro' || obj.mode === 'timer' || obj.mode === 'clock'
      ? obj.mode
      : fallback.mode;

  // Sanitize Pomodoro
  let pomodoro = fallback.pomodoro;
  if (obj.pomodoro && typeof obj.pomodoro === 'object') {
    const p = obj.pomodoro as Record<string, unknown>;
    const rawCfg = (p.config && typeof p.config === 'object' ? p.config : {}) as Record<
      string,
      unknown
    >;
    const config: PomodoroConfig = {
      focusMinutes: clampInt(Number(rawCfg.focusMinutes), 1, 180, 25),
      breakMinutes: clampInt(Number(rawCfg.breakMinutes), 1, 60, 5),
      longBreakMinutes: clampInt(Number(rawCfg.longBreakMinutes), 1, 120, 15),
      roundsBeforeLongBreak: clampInt(Number(rawCfg.roundsBeforeLongBreak), 1, 12, 4),
    };
    const phase: PomodoroPhase =
      p.phase === 'focus' || p.phase === 'break' || p.phase === 'longBreak' ? p.phase : 'focus';
    const round = clampInt(Number(p.round), 1, config.roundsBeforeLongBreak, 1);
    const maxDurationMs = getPomodoroPhaseDurationMs(phase, config);
    const running = p.running === true;
    const endTimeMs =
      running && typeof p.endTimeMs === 'number' && Number.isFinite(p.endTimeMs)
        ? p.endTimeMs
        : null;
    const pausedRemainingMs =
      typeof p.pausedRemainingMs === 'number' && Number.isFinite(p.pausedRemainingMs)
        ? Math.min(maxDurationMs, Math.max(0, p.pausedRemainingMs))
        : maxDurationMs;
    const readyMessage = typeof p.readyMessage === 'string' ? p.readyMessage : null;

    pomodoro = reconcilePomodoro(
      {
        config,
        phase,
        round,
        running: running && endTimeMs !== null,
        endTimeMs,
        pausedRemainingMs,
        readyMessage,
      },
      nowMs,
    );
  }

  // Sanitize Countdown Timer
  let timer = fallback.timer;
  if (obj.timer && typeof obj.timer === 'object') {
    const t = obj.timer as Record<string, unknown>;
    const hours = clampInt(Number(t.hours), 0, 99, 0);
    const minutes = clampInt(Number(t.minutes), 0, 59, 5);
    const seconds = clampInt(Number(t.seconds), 0, 59, 0);
    const configuredMs = getCountdownConfiguredMs(hours, minutes, seconds);

    const rawStatus: CountdownStatus =
      t.status === 'idle' ||
      t.status === 'running' ||
      t.status === 'paused' ||
      t.status === 'finished'
        ? t.status
        : 'idle';
    const endTimeMs =
      rawStatus === 'running' && typeof t.endTimeMs === 'number' && Number.isFinite(t.endTimeMs)
        ? t.endTimeMs
        : null;
    const status: CountdownStatus =
      rawStatus === 'running' && endTimeMs === null ? 'idle' : rawStatus;
    const pausedRemainingMs =
      status === 'finished'
        ? 0
        : typeof t.pausedRemainingMs === 'number' && Number.isFinite(t.pausedRemainingMs)
          ? Math.min(Math.max(configuredMs, 0), Math.max(0, t.pausedRemainingMs))
          : configuredMs;

    timer = reconcileTimer(
      {
        hours,
        minutes,
        seconds,
        status,
        endTimeMs,
        pausedRemainingMs,
      },
      nowMs,
    );
  }

  return {
    version: 1,
    mode,
    pomodoro,
    timer,
  };
}

function loadInitialState(): TimersPersistedState {
  if (typeof window === 'undefined') return createDefaultState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    return sanitizeLoadedState(JSON.parse(raw), Date.now());
  } catch {
    return createDefaultState();
  }
}

export function getPomodoroRemainingMs(pomodoro: PomodoroState, nowMs: number): number {
  if (pomodoro.running && pomodoro.endTimeMs !== null) {
    return Math.max(0, pomodoro.endTimeMs - nowMs);
  }
  return Math.max(0, pomodoro.pausedRemainingMs);
}

export function getTimerRemainingMs(timer: CountdownTimerState, nowMs: number): number {
  if (timer.status === 'running' && timer.endTimeMs !== null) {
    return Math.max(0, timer.endTimeMs - nowMs);
  }
  if (timer.status === 'finished') return 0;
  return Math.max(0, timer.pausedRemainingMs);
}

export function formatCountdownMs(ms: number, alwaysShowHours = false): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (alwaysShowHours || hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function useTimersState() {
  const [state, setState] = useState<TimersPersistedState>(loadInitialState);

  // Persist changes to localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [state]);

  const reconcileNow = useCallback(() => {
    const now = Date.now();
    setState((prev) => {
      const nextPomodoro = reconcilePomodoro(prev.pomodoro, now);
      const nextTimer = reconcileTimer(prev.timer, now);
      if (nextPomodoro === prev.pomodoro && nextTimer === prev.timer) {
        return prev;
      }
      return {
        ...prev,
        pomodoro: nextPomodoro,
        timer: nextTimer,
      };
    });
  }, []);

  // Reconcile when tab becomes visible again after sleeping/backgrounding
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        reconcileNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [reconcileNow]);

  // Exact completion timers so state transitions cleanly even while on Home or Nearby Share
  useEffect(() => {
    if (!state.pomodoro.running || state.pomodoro.endTimeMs === null) return;
    const delay = Math.max(0, state.pomodoro.endTimeMs - Date.now());
    const id = window.setTimeout(reconcileNow, Math.min(delay + 20, 2_147_483_647));
    return () => window.clearTimeout(id);
  }, [state.pomodoro.running, state.pomodoro.endTimeMs, reconcileNow]);

  useEffect(() => {
    if (state.timer.status !== 'running' || state.timer.endTimeMs === null) return;
    const delay = Math.max(0, state.timer.endTimeMs - Date.now());
    const id = window.setTimeout(reconcileNow, Math.min(delay + 20, 2_147_483_647));
    return () => window.clearTimeout(id);
  }, [state.timer.status, state.timer.endTimeMs, reconcileNow]);

  const setMode = useCallback((mode: TimerMode) => {
    setState((prev) => (prev.mode === mode ? prev : { ...prev, mode }));
  }, []);

  // Pomodoro actions
  const startPomodoro = useCallback(() => {
    const now = Date.now();
    setState((prev) => {
      if (prev.pomodoro.running) return prev;
      const baseMs =
        prev.pomodoro.pausedRemainingMs > 0
          ? prev.pomodoro.pausedRemainingMs
          : getPomodoroPhaseDurationMs(prev.pomodoro.phase, prev.pomodoro.config);
      return {
        ...prev,
        pomodoro: {
          ...prev.pomodoro,
          running: true,
          endTimeMs: now + baseMs,
          pausedRemainingMs: baseMs,
          readyMessage: null,
        },
      };
    });
  }, []);

  const pausePomodoro = useCallback(() => {
    const now = Date.now();
    setState((prev) => {
      if (!prev.pomodoro.running || prev.pomodoro.endTimeMs === null) return prev;
      const remaining = Math.max(0, prev.pomodoro.endTimeMs - now);
      if (remaining === 0) {
        return {
          ...prev,
          pomodoro: reconcilePomodoro(prev.pomodoro, now),
        };
      }
      return {
        ...prev,
        pomodoro: {
          ...prev.pomodoro,
          running: false,
          endTimeMs: null,
          pausedRemainingMs: remaining,
        },
      };
    });
  }, []);

  const resetPomodoro = useCallback(() => {
    setState((prev) => {
      const fullMs = getPomodoroPhaseDurationMs(prev.pomodoro.phase, prev.pomodoro.config);
      return {
        ...prev,
        pomodoro: {
          ...prev.pomodoro,
          running: false,
          endTimeMs: null,
          pausedRemainingMs: fullMs,
          readyMessage: null,
        },
      };
    });
  }, []);

  const skipPomodoro = useCallback(() => {
    setState((prev) => {
      const next = getNextPomodoroStep(
        prev.pomodoro.phase,
        prev.pomodoro.round,
        prev.pomodoro.config,
      );
      return {
        ...prev,
        pomodoro: {
          ...prev.pomodoro,
          phase: next.nextPhase,
          round: next.nextRound,
          running: false,
          endTimeMs: null,
          pausedRemainingMs: getPomodoroPhaseDurationMs(next.nextPhase, prev.pomodoro.config),
          readyMessage: null,
        },
      };
    });
  }, []);

  const resetPomodoroCycle = useCallback(() => {
    setState((prev) => ({
      ...prev,
      pomodoro: {
        ...prev.pomodoro,
        phase: 'focus',
        round: 1,
        running: false,
        endTimeMs: null,
        pausedRemainingMs: getPomodoroPhaseDurationMs('focus', prev.pomodoro.config),
        readyMessage: null,
      },
    }));
  }, []);

  const updatePomodoroConfig = useCallback((patch: Partial<PomodoroConfig>) => {
    setState((prev) => {
      const nextConfig: PomodoroConfig = {
        focusMinutes:
          patch.focusMinutes !== undefined
            ? clampInt(patch.focusMinutes, 1, 180, prev.pomodoro.config.focusMinutes)
            : prev.pomodoro.config.focusMinutes,
        breakMinutes:
          patch.breakMinutes !== undefined
            ? clampInt(patch.breakMinutes, 1, 60, prev.pomodoro.config.breakMinutes)
            : prev.pomodoro.config.breakMinutes,
        longBreakMinutes:
          patch.longBreakMinutes !== undefined
            ? clampInt(patch.longBreakMinutes, 1, 120, prev.pomodoro.config.longBreakMinutes)
            : prev.pomodoro.config.longBreakMinutes,
        roundsBeforeLongBreak:
          patch.roundsBeforeLongBreak !== undefined
            ? clampInt(
                patch.roundsBeforeLongBreak,
                1,
                12,
                prev.pomodoro.config.roundsBeforeLongBreak,
              )
            : prev.pomodoro.config.roundsBeforeLongBreak,
      };

      const nextRound = Math.min(prev.pomodoro.round, nextConfig.roundsBeforeLongBreak);
      const oldPhaseFullMs = getPomodoroPhaseDurationMs(prev.pomodoro.phase, prev.pomodoro.config);
      const newPhaseFullMs = getPomodoroPhaseDurationMs(prev.pomodoro.phase, nextConfig);
      const isIdleAtFull =
        !prev.pomodoro.running && prev.pomodoro.pausedRemainingMs === oldPhaseFullMs;

      return {
        ...prev,
        pomodoro: {
          ...prev.pomodoro,
          config: nextConfig,
          round: nextRound,
          pausedRemainingMs: isIdleAtFull ? newPhaseFullMs : prev.pomodoro.pausedRemainingMs,
        },
      };
    });
  }, []);

  // Countdown Timer actions
  const setTimerDuration = useCallback((hours: number, minutes: number, seconds: number) => {
    const h = clampInt(hours, 0, 99, 0);
    const m = clampInt(minutes, 0, 59, 0);
    const s = clampInt(seconds, 0, 59, 0);
    const totalMs = getCountdownConfiguredMs(h, m, s);

    setState((prev) => ({
      ...prev,
      timer: {
        hours: h,
        minutes: m,
        seconds: s,
        status: 'idle',
        endTimeMs: null,
        pausedRemainingMs: totalMs,
      },
    }));
  }, []);

  const applyTimerPreset = useCallback(
    (presetMinutes: 5 | 10 | 25) => {
      setTimerDuration(0, presetMinutes, 0);
    },
    [setTimerDuration],
  );

  const startTimer = useCallback(() => {
    const now = Date.now();
    setState((prev) => {
      if (prev.timer.status === 'running') return prev;
      const configuredMs = getCountdownConfiguredMs(
        prev.timer.hours,
        prev.timer.minutes,
        prev.timer.seconds,
      );
      const baseMs =
        prev.timer.status === 'paused' && prev.timer.pausedRemainingMs > 0
          ? prev.timer.pausedRemainingMs
          : configuredMs;
      if (baseMs <= 0) return prev;

      return {
        ...prev,
        timer: {
          ...prev.timer,
          status: 'running',
          endTimeMs: now + baseMs,
          pausedRemainingMs: baseMs,
        },
      };
    });
  }, []);

  const pauseTimer = useCallback(() => {
    const now = Date.now();
    setState((prev) => {
      if (prev.timer.status !== 'running' || prev.timer.endTimeMs === null) return prev;
      const remaining = Math.max(0, prev.timer.endTimeMs - now);
      if (remaining === 0) {
        return {
          ...prev,
          timer: reconcileTimer(prev.timer, now),
        };
      }
      return {
        ...prev,
        timer: {
          ...prev.timer,
          status: 'paused',
          endTimeMs: null,
          pausedRemainingMs: remaining,
        },
      };
    });
  }, []);

  const resetTimer = useCallback(() => {
    setState((prev) => {
      const configuredMs = getCountdownConfiguredMs(
        prev.timer.hours,
        prev.timer.minutes,
        prev.timer.seconds,
      );
      return {
        ...prev,
        timer: {
          ...prev.timer,
          status: 'idle',
          endTimeMs: null,
          pausedRemainingMs: configuredMs,
        },
      };
    });
  }, []);

  return {
    state,
    reconcileNow,
    setMode,
    startPomodoro,
    pausePomodoro,
    resetPomodoro,
    skipPomodoro,
    resetPomodoroCycle,
    updatePomodoroConfig,
    setTimerDuration,
    applyTimerPreset,
    startTimer,
    pauseTimer,
    resetTimer,
  };
}
