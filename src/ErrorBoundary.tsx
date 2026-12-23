import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from './i18n';

interface State {
  error: Error | null;
}

// Shows the error message instead of a blank screen when a render throws.
class ErrorBoundaryImpl extends Component<{ children: ReactNode; title: string }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ padding: 24, fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
        <strong>{this.props.title}</strong>
        {'\n'}
        {error.message}
        {'\n\n'}
        {error.stack}
      </div>
    );
  }
}

// Function wrapper so the fallback itself follows the active language.
export function ErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return <ErrorBoundaryImpl title={t('error.render')}>{children}</ErrorBoundaryImpl>;
}
