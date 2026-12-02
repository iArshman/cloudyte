import {Component, StrictMode, type ErrorInfo, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Ensure same-origin API and share requests include HttpOnly session/unlock cookies when fetch can be wrapped
try {
  const fetchDesc = Object.getOwnPropertyDescriptor(window, 'fetch');
  const canAssignFetch = !fetchDesc || Boolean(fetchDesc.writable) || typeof fetchDesc.set === 'function';
  const canRedefineFetch = Boolean(fetchDesc?.configurable);
  if ((canAssignFetch || canRedefineFetch) && typeof window.fetch === 'function') {
    const nativeFetch = window.fetch.bind(window);
    const wrappedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : (input instanceof URL ? input.pathname : input.url);
      if ((url.startsWith('/api/') || url.startsWith('/s/')) && init?.credentials === undefined) {
        return nativeFetch(input, { ...init, credentials: 'include' });
      }
      return nativeFetch(input, init);
    };
    if (canAssignFetch) {
      window.fetch = wrappedFetch;
    } else {
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        writable: true,
        value: wrappedFetch,
      });
    }
  }
} catch {
  // Embedded iframe shims (e.g. AI Studio preview) lock window.fetch as a read-only getter;
  // same-origin fetch requests still send cookies by default via credentials: 'same-origin'.
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  declare state: { hasError: boolean; message: string };
  declare props: { children: ReactNode };

  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Cloudyte UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[var(--bg,#060918)] text-[var(--tx,#f4f6fc)] flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-3xl bg-[var(--sf,#121b2e)] border border-[var(--bd,#1e2940)] p-6 text-center space-y-3">
            <h1 className="text-base font-bold">Unable to display workspace</h1>
            <p className="text-xs text-[var(--sub,#9aa4bc)] break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 h-9 rounded-xl bg-[var(--primary,#2f6feb)] text-white text-xs font-semibold"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
