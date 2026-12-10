import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { App } from './app/App';
import { AppErrorBoundary } from './app/AppErrorBoundary';
import { recordQueryFailure } from './core/reliability';
import { registerTedvioServiceWorker } from './core/service-worker';
import { AuthProvider } from './features/auth/AuthProvider';
import { ReliabilityProvider } from './features/reliability/ReliabilityProvider';
import './styles/index.css';
import './styles/phase-two.css';
import './styles/phase-three.css';
import './styles/phase-four.css';
import './styles/phase-four-omr.css';
import './styles/phase-four-gradebook.css';
import './styles/phase-four-exams.css';
import './styles/student360.css';
import './styles/phase-five.css';
import './styles/phase-six.css';
import './styles/reliability.css';
import './styles/security.css';
import './styles/onboarding.css';
import './styles/pilot-health.css';
import './styles/session-preflight.css';
import './styles/workspace-premium.css';
import './styles/group-workspace.css';
import './styles/group-catalog.css';
import './styles/agenda-premium.css';
import './styles/agenda-timetable.css';
import './styles/reports-premium.css';
import './styles/classroom31-premium.css';
import './styles/teacher42-premium.css';
import './styles/group43-premium.css';
import './styles/visual5-premium.css';
import './styles/classroom-live-dock.css';

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      recordQueryFailure('query', query.queryKey, error);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      recordQueryFailure('mutation', mutation.options.mutationKey, error);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const root = document.getElementById('root');
if (!root) throw new Error('TEDVIO no encontró el nodo raíz.');

registerTedvioServiceWorker();

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ReliabilityProvider>
            <HashRouter>
              <App />
            </HashRouter>
          </ReliabilityProvider>
        </AuthProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);

import './styles/joint-attendance.css';

import './styles/product-navigation.css';

import './styles/appearance-workspace.css';
import './styles/appearance-dashboard.css';
import './styles/dashboard-premium21.css';
import './styles/appearance-login.css';
