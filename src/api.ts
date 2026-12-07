import type {
  ApiError,
  DashboardResponse,
  DeepScanJob,
  HealthResponse,
  IssuesResponse,
  MetaResponse,
} from '../shared/types';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '');
const REQUEST_TIMEOUT_MS = 30_000;

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'TimeoutError';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...init.headers },
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    if (isTimeoutError(error)) {
      throw new ApiRequestError(
        `The CVE Automation server did not answer within ${REQUEST_TIMEOUT_MS / 1000}s.`,
        0,
      );
    }
    throw new ApiRequestError(
      'The CVE Automation server is unreachable. Is the BFF running on port 8787?',
      0,
    );
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const apiError = payload as Partial<ApiError> | null;
    throw new ApiRequestError(
      apiError?.error ?? `Request failed with HTTP ${response.status}.`,
      response.status,
      apiError?.detail,
    );
  }

  return payload as T;
}

export function fetchMeta(): Promise<MetaResponse> {
  return request<MetaResponse>('/api/meta');
}

export function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/api/health');
}

export function fetchDashboard(
  id: string,
  options: {
    components?: string[];
    projects?: string[];
    versions?: string[];
    refresh?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<DashboardResponse> {
  const params = new URLSearchParams();
  if (options.components !== undefined) {
    params.set('components', options.components.join(','));
  }
  if (options.projects !== undefined) {
    params.set('projects', options.projects.join(','));
  }
  if (options.versions !== undefined) {
    params.set('versions', options.versions.join(','));
  }
  if (options.refresh) {
    params.set('refresh', '1');
  }
  const query = params.toString();
  return request<DashboardResponse>(
    `/api/dashboard/${encodeURIComponent(id)}${query ? `?${query}` : ''}`,
    { signal: options.signal },
  );
}

export function fetchIssues(
  jql: string,
  options: { maxResults?: number; refresh?: boolean; signal?: AbortSignal } = {},
): Promise<IssuesResponse> {
  const params = new URLSearchParams({ jql, maxResults: String(options.maxResults ?? 50) });
  if (options.refresh) {
    params.set('refresh', '1');
  }
  return request<IssuesResponse>(`/api/issues?${params}`, { signal: options.signal });
}

export function startDeepScan(issueKey: string, refresh = false): Promise<DeepScanJob> {
  const query = refresh ? '?refresh=1' : '';
  return request<DeepScanJob>(
    `/api/deep-scan/${encodeURIComponent(issueKey)}${query}`,
    { method: 'POST' },
  );
}

export function fetchDeepScanJob(jobId: string): Promise<DeepScanJob> {
  return request<DeepScanJob>(`/api/deep-scan/${encodeURIComponent(jobId)}`);
}

export { isAbortError };
