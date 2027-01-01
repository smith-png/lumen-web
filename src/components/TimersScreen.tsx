import { useEffect, useMemo, useState } from 'react';
import {
  ArrowCounterClockwise,
  FastForward,
  Pause,
  Play,
} from '@phosphor-icons/react';
import {
  formatCountdownMs,
  getCountdownConfiguredMs,
  getPomodoroPhaseDurationMs,
  getPomodoroRemainingMs,
  getTimerRemainingMs,
  type PomodoroConfig,
  type PomodoroPhase,
  type TimerMode,
  type TimersPersistedState,
} from '../timers/useTimersState';

interface TimersScreenProps {
  state: TimersPersistedState;
  onReconcile: () => void;
  onModeChange: (mode: TimerMode) => void;
  onStartPomodoro: () => void;
  onPausePomodoro: () => void;
  onResetPomodoro: () => void;
  onSkipPomodoro: () => void;
  onResetPomodoroCycle: () => void;
  onUpdatePomodoroConfig: (patch: Partial<PomodoroConfig>) => void;
  onSetTimerDuration: (hours: number, minutes: number, seconds: number) => void;
  onApplyTimerPreset: (minutes: 5 | 10 | 25) => void;
  onStartTimer: () => void;
  onPauseTimer: () => void;
  onResetTimer: () => void;
}

const MODE_OPTIONS: { id: TimerMode; label: string }[] = [
  { id: 'pomodoro', label: 'Pomodoro' },
  { id: 'timer', label: 'Timer' },
  { id: 'clock', label: 'Clock' },
];

const TIMER_PRESETS: readonly (5 | 10 | 25)[] = [5, 10, 25];

function pomodoroPhaseLabel(phase: PomodoroPhase): string {
  switch (phase) {
    case 'focus':
      return 'Focus';
    case 'break':
      return 'Break';
    case 'longBreak':
      return 'Long break';
  }
}

interface NumericInputProps {
  id: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
}

function NumericInput({ id, value, min, max, onCommit }: NumericInputProps) {
  const [draft, setDraft] = useState(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={draft}
      onFocus={(e) => {
        setFocused(true);
        e.target.select();
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === '') return;
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onCommit(Math.round(parsed));
        }
      }}
      onBlur={() => {
        setFocused(false);
        const parsed = Number(draft);
        if (draft.trim() === '' || !Number.isFinite(parsed)) {
          setDraft(String(value));
          return;
        }
        const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
        onCommit(clamped);
        setDraft(String(clamped));
      }}
      className="mt-1.5 min-h-[44px] w-full rounded-[12px] border border-outline bg-bg px-3 py-2 text-base font-semibold tabular-nums text-ink focus:border-accent"
    />
  );
}

export function TimersScreen({
  state,
  onReconcile,
  onModeChange,
  onStartPomodoro,
  onPausePomodoro,
  onResetPomodoro,
  onSkipPomodoro,
  onResetPomodoroCycle,
  onUpdatePomodoroConfig,
  onSetTimerDuration,
  onApplyTimerPreset,
  onStartTimer,
  onPauseTimer,
  onResetTimer,
}: TimersScreenProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  const needsTick =
    state.mode === 'clock' ||
    state.pomodoro.running ||
    state.timer.status === 'running';

  useEffect(() => {
    setNowMs(Date.now());
    onReconcile();

    if (!needsTick) return;
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 200);
    return () => window.clearInterval(interval);
  }, [needsTick, onReconcile]);

  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      }),
    [],
  );

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }),
    [],
  );

  // Pomodoro derived values
  const pomodoroTotalMs = getPomodoroPhaseDurationMs(
    state.pomodoro.phase,
    state.pomodoro.config,
  );
  const pomodoroRemainingMs = getPomodoroRemainingMs(state.pomodoro, nowMs);
  const pomodoroProgressPct =
    pomodoroTotalMs > 0
      ? Math.min(100, Math.max(0, ((pomodoroTotalMs - pomodoroRemainingMs) / pomodoroTotalMs) * 100))
      : 0;
  const pomodoroHasCycleProgress =
    state.pomodoro.round > 1 ||
    state.pomodoro.phase !== 'focus' ||
    state.pomodoro.running ||
    state.pomodoro.pausedRemainingMs !== pomodoroTotalMs;

  // Timer derived values
  const timerConfiguredMs = getCountdownConfiguredMs(
    state.timer.hours,
    state.timer.minutes,
    state.timer.seconds,
  );
  const timerRemainingMs = getTimerRemainingMs(state.timer, nowMs);
  const timerShowHours = state.timer.hours > 0 || timerRemainingMs >= 3_600_000;
  const timerProgressPct =
    state.timer.status === 'finished'
      ? 100
      : timerConfiguredMs > 0
        ? Math.min(
            100,
            Math.max(0, ((timerConfiguredMs - timerRemainingMs) / timerConfiguredMs) * 100),
          )
        : 0;

  const isPresetSelected = (presetMinutes: 5 | 10 | 25) =>
    state.timer.hours === 0 &&
    state.timer.minutes === presetMinutes &&
    state.timer.seconds === 0;

  const nowDate = new Date(nowMs);

  return (
    <div className="space-y-5">
      <div className="mx-auto max-w-md">
        <div
          role="tablist"
          aria-label="Timer modes"
          className="grid grid-cols-3 gap-1 rounded-[16px] border border-subtle-outline bg-surface-low p-1"
        >
          {MODE_OPTIONS.map((option) => {
            const selected = state.mode === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onModeChange(option.id)}
                className={
                  selected
                    ? 'min-h-[44px] whitespace-nowrap rounded-[12px] bg-accent px-3 py-2 text-sm font-semibold text-on-accent transition-colors'
                    : 'min-h-[44px] whitespace-nowrap rounded-[12px] px-3 py-2 text-sm font-semibold text-muted transition-colors hover:bg-surface hover:text-ink'
                }
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {state.mode === 'pomodoro' && (
        <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-12 min-[900px]:items-start">
          <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-8 min-[900px]:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-muted">
              <span>{pomodoroPhaseLabel(state.pomodoro.phase)}</span>
              <span className="tabular-nums">
                Round {state.pomodoro.round} of {state.pomodoro.config.roundsBeforeLongBreak}
              </span>
            </div>

            {state.pomodoro.readyMessage && (
              <div className="mt-4 rounded-[16px] border border-outline bg-accent-container px-4 py-3 text-sm font-medium text-ink">
                {state.pomodoro.readyMessage}
              </div>
            )}

            <div className="my-7 text-center sm:my-9">
              <p
                aria-live="off"
                className="font-heading text-[clamp(3.25rem,14vw,5.25rem)] font-bold leading-none tracking-tight tabular-nums text-ink whitespace-nowrap"
              >
                {formatCountdownMs(pomodoroRemainingMs)}
              </p>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-high">
              <div
                className="h-full bg-accent transition-all duration-150 motion-reduce:transition-none"
                style={{ width: `${pomodoroProgressPct}%` }}
              />
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              {state.pomodoro.running ? (
                <button
                  type="button"
                  onClick={onPausePomodoro}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[12px] bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 sm:flex-initial"
                >
                  <Pause size={18} weight="bold" aria-hidden="true" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onStartPomodoro}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[12px] bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 sm:flex-initial"
                >
                  <Play size={18} weight="bold" aria-hidden="true" />
                  <span>Start</span>
                </button>
              )}

              <button
                type="button"
                onClick={onResetPomodoro}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-[12px] border border-outline bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
              >
                <ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                onClick={onSkipPomodoro}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-[12px] border border-outline bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
              >
                <FastForward size={18} weight="bold" aria-hidden="true" />
                <span>Skip</span>
              </button>
            </div>
          </section>

          <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6 min-[900px]:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-heading text-base font-bold text-ink">Pomodoro settings</h2>
              {pomodoroHasCycleProgress && (
                <button
                  type="button"
                  onClick={onResetPomodoroCycle}
                  className="min-h-[44px] whitespace-nowrap rounded-[12px] px-2.5 text-xs font-semibold text-muted transition-colors hover:text-ink"
                >
                  Reset to Round 1
                </button>
              )}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="pomo-focus-min"
                  className="block text-xs font-semibold text-muted"
                >
                  Focus (min)
                </label>
                <NumericInput
                  id="pomo-focus-min"
                  min={1}
                  max={180}
                  value={state.pomodoro.config.focusMinutes}
                  onCommit={(val) => onUpdatePomodoroConfig({ focusMinutes: val })}
                />
              </div>

              <div>
                <label
                  htmlFor="pomo-break-min"
                  className="block text-xs font-semibold text-muted"
                >
                  Break (min)
                </label>
                <NumericInput
                  id="pomo-break-min"
                  min={1}
                  max={60}
                  value={state.pomodoro.config.breakMinutes}
                  onCommit={(val) => onUpdatePomodoroConfig({ breakMinutes: val })}
                />
              </div>

              <div>
                <label
                  htmlFor="pomo-long-break-min"
                  className="block text-xs font-semibold text-muted"
                >
                  Long break (min)
                </label>
                <NumericInput
                  id="pomo-long-break-min"
                  min={1}
                  max={120}
                  value={state.pomodoro.config.longBreakMinutes}
                  onCommit={(val) => onUpdatePomodoroConfig({ longBreakMinutes: val })}
                />
              </div>

              <div>
                <label
                  htmlFor="pomo-rounds"
                  className="block text-xs font-semibold text-muted"
                >
                  Rounds
                </label>
                <NumericInput
                  id="pomo-rounds"
                  min={1}
                  max={12}
                  value={state.pomodoro.config.roundsBeforeLongBreak}
                  onCommit={(val) => onUpdatePomodoroConfig({ roundsBeforeLongBreak: val })}
                />
              </div>
            </div>

            <p className="mt-3 text-xs text-muted">
              Long break follows after every {state.pomodoro.config.roundsBeforeLongBreak}{' '}
              focus round{state.pomodoro.config.roundsBeforeLongBreak === 1 ? '' : 's'}.
            </p>
          </section>
        </div>
      )}

      {state.mode === 'timer' && (
        <div className="grid grid-cols-1 gap-5 min-[900px]:grid-cols-12 min-[900px]:items-start">
          <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-8 min-[900px]:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-semibold text-muted">
              <span>Countdown</span>
              {state.timer.status === 'finished' ? (
                <span className="text-ink">Finished</span>
              ) : (
                <span className="tabular-nums">
                  Set for {formatCountdownMs(timerConfiguredMs, state.timer.hours > 0)}
                </span>
              )}
            </div>

            {state.timer.status === 'finished' && (
              <div
                role="status"
                aria-live="polite"
                className="mt-4 rounded-[16px] border border-outline bg-accent-container px-4 py-3 font-heading text-base font-bold text-ink"
              >
                Finished
              </div>
            )}

            <div className="my-7 text-center sm:my-9">
              <p
                aria-live="off"
                className="font-heading text-[clamp(2.75rem,12vw,5.25rem)] font-bold leading-none tracking-tight tabular-nums text-ink whitespace-nowrap"
              >
                {formatCountdownMs(timerRemainingMs, timerShowHours)}
              </p>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-high">
              <div
                className="h-full bg-accent transition-all duration-150 motion-reduce:transition-none"
                style={{ width: `${timerProgressPct}%` }}
              />
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              {state.timer.status === 'running' ? (
                <button
                  type="button"
                  onClick={onPauseTimer}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[12px] bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 sm:flex-initial"
                >
                  <Pause size={18} weight="bold" aria-hidden="true" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={timerConfiguredMs <= 0}
                  onClick={onStartTimer}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[12px] bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-initial"
                >
                  <Play size={18} weight="bold" aria-hidden="true" />
                  <span>Start</span>
                </button>
              )}

              <button
                type="button"
                onClick={onResetTimer}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-[12px] border border-outline bg-surface px-4 py-2.5 text-sm font-semibold text-ink transition-colors hover:bg-surface-high"
              >
                <ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          </section>

          <section className="rounded-[24px] border border-subtle-outline bg-surface-low p-5 sm:p-6 min-[900px]:col-span-5">
            <h2 className="font-heading text-base font-bold text-ink">Set timer</h2>

            <div className="mt-4">
              <p className="text-xs font-semibold text-muted">Presets</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {TIMER_PRESETS.map((preset) => {
                  const selected = isPresetSelected(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => onApplyTimerPreset(preset)}
                      className={
                        selected
                          ? 'min-h-[44px] whitespace-nowrap rounded-[12px] border border-accent bg-accent-container px-3 py-2 text-sm font-semibold text-ink'
                          : 'min-h-[44px] whitespace-nowrap rounded-[12px] border border-outline bg-surface px-3 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-high'
                      }
                    >
                      {preset} min
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2.5">
              <div>
                <label htmlFor="timer-hours" className="block text-xs font-semibold text-muted">
                  Hours
                </label>
                <NumericInput
                  id="timer-hours"
                  min={0}
                  max={99}
                  value={state.timer.hours}
                  onCommit={(val) =>
                    onSetTimerDuration(val, state.timer.minutes, state.timer.seconds)
                  }
                />
              </div>

              <div>
                <label htmlFor="timer-minutes" className="block text-xs font-semibold text-muted">
                  Minutes
                </label>
                <NumericInput
                  id="timer-minutes"
                  min={0}
                  max={59}
                  value={state.timer.minutes}
                  onCommit={(val) =>
                    onSetTimerDuration(state.timer.hours, val, state.timer.seconds)
                  }
                />
              </div>

              <div>
                <label htmlFor="timer-seconds" className="block text-xs font-semibold text-muted">
                  Seconds
                </label>
                <NumericInput
                  id="timer-seconds"
                  min={0}
                  max={59}
                  value={state.timer.seconds}
                  onCommit={(val) =>
                    onSetTimerDuration(state.timer.hours, state.timer.minutes, val)
                  }
                />
              </div>
            </div>
          </section>
        </div>
      )}

      {state.mode === 'clock' && (
        <section className="mx-auto max-w-3xl rounded-[24px] border border-subtle-outline bg-surface-low px-5 py-10 text-center sm:px-10 sm:py-16">
          <p className="font-heading text-[clamp(2.25rem,10vw,5.25rem)] font-bold leading-none tracking-tight tabular-nums text-ink whitespace-nowrap">
            {timeFormatter.format(nowDate)}
          </p>
          <p className="mt-4 text-base font-medium text-muted sm:text-lg">
            {dateFormatter.format(nowDate)}
          </p>
        </section>
      )}
    </div>
  );
}
