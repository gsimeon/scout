import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import type { FirestoreErrorInfo } from '../lib/firebase';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  detail: string | null;
}

function parseErrorMessage(raw: string): { message: string; detail: string | null } {
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string' && parsed.operationType) {
      return {
        message: parsed.error.toLowerCase().includes('quota exceeded')
          ? 'Daily database quota exceeded. Quota resets at midnight Pacific.'
          : 'Database access error. Please make sure you are signed in with a verified Google account and try again.',
        detail: `${parsed.operationType} on ${parsed.path ?? 'unknown path'}: ${parsed.error}`,
      };
    }
  } catch {
    // Plain error message
  }
  return {
    message: raw || 'An unexpected error occurred.',
    detail: null,
  };
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
    detail: null,
  };

  static getDerivedStateFromError(error: Error): State {
    const parsed = parseErrorMessage(error.message);
    return {
      hasError: true,
      message: parsed.message,
      detail: parsed.detail,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled React error:', error, info);
  }

  handleReload = () => {
    this.setState({ hasError: false, message: '', detail: null });
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#f4f6f9] p-6 text-slate-900">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-3 mb-3">
            <div className="h-10 w-10 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-slate-900">Something went wrong</h1>
              <p className="text-xs text-slate-500">Scout hit an unexpected issue</p>
            </div>
          </div>
          <p className="text-sm text-slate-700 leading-relaxed mb-4">{this.state.message}</p>
          {this.state.detail && (
            <pre className="mb-4 max-h-28 overflow-auto rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-600 whitespace-pre-wrap break-all">
              {this.state.detail}
            </pre>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0d1f35] px-4 py-2 text-sm font-medium text-white hover:bg-[#17304f] transition-colors cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            Reload Scout
          </button>
        </div>
      </div>
    );
  }
}
