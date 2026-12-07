import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchDashboard, isAbortError } from '../api';
import type { DashboardResponse } from '../../shared/types';

export interface DashboardState {
  data: DashboardResponse | null;
  error: string | null;
  loading: boolean;
  refreshing: boolean;
}

const INITIAL: DashboardState = {
  data: null,
  error: null,
  loading: true,
  refreshing: false,
};

export function useDashboard(
  dashboardId: string,
  components: string[],
  projects: string[],
  version: string,
) {
  const [state, setState] = useState<DashboardState>(INITIAL);
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'refresh') => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;

      setState((previous) => ({
        ...previous,
        loading: mode === 'initial' && previous.data === null,
        refreshing: mode === 'refresh' || (mode === 'initial' && previous.data !== null),
        error: null,
      }));

      try {
        const data = await fetchDashboard(dashboardId, {
          components,
          projects,
          versions: version ? [version] : [],
          refresh: mode === 'refresh',
          signal: controller.signal,
        });
        setState({ data, error: null, loading: false, refreshing: false });
      } catch (error) {
        if (isAbortError(error)) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setState((previous) => ({
          ...previous,
          loading: false,
          refreshing: false,
          error: message,
        }));
      }
    },
    [dashboardId, components, projects, version],
  );

  useEffect(() => {
    void load('initial');
    return () => controllerRef.current?.abort();
  }, [load]);

  const refresh = useCallback(() => load('refresh'), [load]);

  return { ...state, refresh };
}
