import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/outfit';
import { App } from './App';
import { installHostRuntime } from './calc/hostRuntime';
import { ErrorBoundary } from './ErrorBoundary';
import './theme.css';
import './styles.css';

installHostRuntime();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);