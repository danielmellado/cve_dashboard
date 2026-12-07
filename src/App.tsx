import { useCallback, useEffect, useState } from 'react';
import { Alert, EmptyState, EmptyStateBody, PageSection, Spinner } from '@patternfly/react-core';

import type { MetaResponse } from '../shared/types';
import { fetchMeta } from './api';
import { AppLayout } from './components/AppLayout';
import { useHashRoute } from './hooks/useHashRoute';
import { AboutPage } from './pages/AboutPage';
import { DashboardPage } from './pages/DashboardPage';
import { IssuesPage } from './pages/IssuesPage';

const THEME_KEY = 'cve-automation:theme';
type Theme = 'light' | 'dark';

function readTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function App() {
  const { route, navigate } = useHashRoute();
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    document.documentElement.classList.toggle('pf-v6-theme-dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Private mode: theme simply will not persist.
    }
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    fetchMeta()
      .then((response) => {
        if (!cancelled) {
          setMeta(response);
          setMetaError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMetaError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  return (
    <AppLayout
      route={route}
      onNavigate={navigate}
      meta={meta}
      theme={theme}
      onToggleTheme={toggleTheme}
    >
      {metaError && !meta ? (
        <PageSection>
          <Alert variant="danger" isInline title="Could not read server configuration">
            {metaError}
          </Alert>
        </PageSection>
      ) : null}

      {!meta && !metaError ? (
        <PageSection>
          <EmptyState variant="sm" icon={Spinner} titleText="Starting CVE Automation">
            <EmptyStateBody>Reading server configuration…</EmptyStateBody>
          </EmptyState>
        </PageSection>
      ) : null}

      {meta && route === 'dashboard' ? <DashboardPage meta={meta} onNavigate={navigate} /> : null}
      {meta && route === 'issues' ? <IssuesPage meta={meta} /> : null}
      {route === 'about' ? <AboutPage meta={meta} metaError={metaError} /> : null}
    </AppLayout>
  );
}
