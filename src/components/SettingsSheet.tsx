import { useEffect } from 'react';
import { Monitor, Moon, Sun, X } from '@phosphor-icons/react';
import { THEME_OPTIONS, type ThemeMode } from '../theme/useThemePreferences';

interface SettingsSheetProps {
  open: boolean;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  onClose: () => void;
}

function ThemeIcon({ mode }: { mode: ThemeMode }) {
  switch (mode) {
    case 'system':
      return <Monitor size={18} weight="bold" aria-hidden="true" />;
    case 'light':
      return <Sun size={18} weight="bold" aria-hidden="true" />;
    case 'dark':
      return <Moon size={18} weight="bold" aria-hidden="true" />;
  }
}

export function SettingsSheet({ open, theme, onThemeChange, onClose }: SettingsSheetProps) {
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-sheet-title"
    >
      <div className="lumen-scrim fixed inset-0" onClick={onClose} aria-hidden="true" />

      <div className="safe-bottom relative z-10 w-full max-w-md rounded-t-[24px] border border-subtle-outline bg-surface-low p-5 text-ink sm:rounded-[24px] sm:p-6">
        <div className="mb-5 flex items-center justify-between gap-3">
          <h2 id="settings-sheet-title" className="font-heading text-lg font-bold text-ink">
            Appearance
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[12px] border border-subtle-outline bg-surface text-ink transition-colors hover:bg-surface-high"
          >
            <X size={20} weight="bold" aria-hidden="true" />
          </button>
        </div>

        <section>
          <h3 className="mb-2.5 text-sm font-semibold text-muted">Theme</h3>
          <div className="grid grid-cols-3 gap-2">
            {THEME_OPTIONS.map((option) => {
              const selected = theme === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => onThemeChange(option.id)}
                  aria-pressed={selected}
                  className={
                    selected
                      ? 'flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] border border-accent bg-accent px-3 py-2 text-sm font-semibold text-on-accent'
                      : 'flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] border border-subtle-outline bg-surface px-3 py-2 text-sm font-medium text-ink transition-colors hover:bg-surface-high'
                  }
                >
                  <ThemeIcon mode={option.id} />
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
