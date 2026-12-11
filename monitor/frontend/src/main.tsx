import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { ConfigErrorScreen } from './components/shell/ConfigErrorScreen';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { envProblems } from './lib/env';
import { ApiError } from './lib/http';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 3_000,
      // A 4xx answer will not get better by asking again (401, 403, 404 of a disabled feature, ...).
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
    },
    // Never retry a mutation automatically: an order must not be sent twice.
    mutations: { retry: false },
  },
});

const root = ReactDOM.createRoot(document.getElementById('root')!);

if (envProblems.length > 0) {
  // Misconfigured build: fail visibly instead of running against a guessed backend or auth project.
  root.render(
    <React.StrictMode>
      <ConfigErrorScreen problems={envProblems} />
    </React.StrictMode>,
  );
} else {
  root.render(
    <React.StrictMode>
      <ErrorBoundary fullScreen>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
