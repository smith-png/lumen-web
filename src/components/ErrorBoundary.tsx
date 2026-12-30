import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ArrowCounterClockwise, WarningCircle } from '@phosphor-icons/react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="safe-x mx-auto max-w-2xl py-8 font-sans text-ink">
          <p className="mb-4 font-brand text-[26px] font-medium leading-none text-ink">
            lumen
          </p>
          <div className="rounded-[20px] border border-error bg-error-container p-5 text-sm text-error">
            <div className="mb-2 flex items-center gap-2 font-heading text-base font-semibold">
              <WarningCircle size={20} weight="bold" aria-hidden="true" />
              <span>The app hit an unexpected error.</span>
            </div>
            <p className="mb-4 text-ink">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-[12px] border border-outline bg-bg px-4 py-2 text-sm font-semibold text-ink hover:bg-surface"
            >
              <ArrowCounterClockwise size={18} weight="bold" aria-hidden="true" />
              <span>Reload page</span>
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
