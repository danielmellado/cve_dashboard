import type { Config } from './config.js';
import { parseGovCloudMetadata } from './govcloud.js';
import type {
  AuthMode,
  DashboardInfo,
  IssueSummary,
  IssueStats,
  JiraUser,
} from '../shared/types.js';

const ISSUE_FIELDS = [
  'summary',
  'status',
  'priority',
  'assignee',
  'reporter',
  'created',
  'updated',
  'resolution',
  'labels',
  'issuetype',
  'project',
  'components',
  'customfield_10840',
  'duedate',
  'description',
] as const;

const PRIORITY_ORDER = ['Highest', 'High', 'Medium', 'Low', 'Lowest'];
const SEVERITY_ORDER = ['Critical', 'Important', 'Moderate', 'Low'];
const DUE_BUCKET_ORDER = ['Overdue', 'Today', 'Next 7 days', 'Next 30 days', 'Later', 'No due date'];

export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly path: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

interface RawUser {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
  avatarUrls?: { '48x48'?: string };
}

interface RawNamed {
  name?: string;
}

interface RawStatus extends RawNamed {
  statusCategory?: { key?: string; name?: string };
}

interface RawProject extends RawNamed {
  key?: string;
}

interface RawIssue {
  id?: string;
  key?: string;
  fields?: {
    summary?: string;
    status?: RawStatus;
    priority?: RawNamed | null;
    assignee?: RawUser | null;
    reporter?: RawUser | null;
    created?: string;
    updated?: string;
    resolution?: RawNamed | null;
    labels?: string[];
    issuetype?: RawNamed;
    components?: RawNamed[];
    project?: RawProject | null;
    /** Red Hat "Severity" custom field. */
    customfield_10840?: { value?: string } | null;
    duedate?: string;
    description?: unknown;
  };
}

interface RawDashboard {
  id?: number | string;
  name?: string;
  description?: string;
  owner?: RawUser;
}

interface SearchPage {
  issues: IssueSummary[];
  total?: number;
}

function mapUser(user: RawUser | null | undefined): JiraUser | null {
  if (!user) {
    return null;
  }
  return {
    displayName: user.displayName ?? 'Unknown user',
    emailAddress: user.emailAddress,
    accountId: user.accountId,
    avatarUrl: user.avatarUrls?.['48x48'],
  };
}

export function extractOpenShiftVersion(summary: string): string | null {
  // Prefer the bracketed target version: [openshift-4.23].
  const bracket = /\[\s*openshift[-/\s]*(\d+(?:\.\d+)*)\s*\]/i.exec(summary);
  if (bracket?.[1]) {
    return bracket[1];
  }
  // Fall back to package prefixes or prose: openshift4/..., OpenShift 4.23.
  const generic = /\bopenshift[-/\s]*(\d+(?:\.\d+)*)\b/i.exec(summary);
  return generic?.[1] ?? null;
}

export function mapIssue(raw: RawIssue, baseUrl: string): IssueSummary {
  const fields = raw.fields ?? {};
  const key = String(raw.key ?? '');
  const summary = fields.summary ?? '(no summary)';
  const labels = Array.isArray(fields.labels) ? fields.labels : [];
  const govCloud = parseGovCloudMetadata(fields.description, summary, labels);
  return {
    id: String(raw.id ?? key),
    key,
    summary,
    url: `${baseUrl}/browse/${encodeURIComponent(key)}`,
    status: fields.status?.name ?? 'Unknown',
    statusCategory: fields.status?.statusCategory?.key ?? 'unknown',
    priority: fields.priority?.name ?? null,
    severity: fields.customfield_10840?.value ?? null,
    dueDate: fields.duedate ?? null,
    version: extractOpenShiftVersion(summary),
    project: fields.project?.key ?? null,
    projectName: fields.project?.name ?? null,
    issueType: fields.issuetype?.name ?? 'Issue',
    assignee: fields.assignee?.displayName ?? null,
    reporter: fields.reporter?.displayName ?? null,
    created: fields.created ?? null,
    updated: fields.updated ?? null,
    resolution: fields.resolution?.name ?? null,
    labels,
    components: (fields.components ?? [])
      .map((component) => component.name)
      .filter((name): name is string => Boolean(name)),
    govCloud,
    imageFreshness: null,
  };
}

function countBy(issues: IssueSummary[], pick: (issue: IssueSummary) => string | null) {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const name = pick(issue);
    if (!name) {
      continue;
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function dueDays(dateOnly: string | null, now = new Date()): number | null {
  if (!dateOnly) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOnly);
  if (!match) {
    return null;
  }
  const due = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(due.getTime())) {
    return null;
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

function dueBucket(dateOnly: string | null): string {
  const days = dueDays(dateOnly);
  if (days === null) {
    return 'No due date';
  }
  if (days < 0) {
    return 'Overdue';
  }
  if (days === 0) {
    return 'Today';
  }
  if (days <= 7) {
    return 'Next 7 days';
  }
  if (days <= 30) {
    return 'Next 30 days';
  }
  return 'Later';
}

export function computeStats(issues: IssueSummary[]): IssueStats {
  const byPriority = countBy(issues, (issue) => issue.priority).sort((a, b) => {
    const ai = PRIORITY_ORDER.indexOf(a.name);
    const bi = PRIORITY_ORDER.indexOf(b.name);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  const byDueBucket = countBy(issues, (issue) => dueBucket(issue.dueDate)).sort((a, b) => {
    const ai = DUE_BUCKET_ORDER.indexOf(a.name);
    const bi = DUE_BUCKET_ORDER.indexOf(b.name);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });

  return {
    total: issues.length,
    unassigned: issues.filter((issue) => !issue.assignee).length,
    overdue: issues.filter((issue) => dueBucket(issue.dueDate) === 'Overdue').length,
    dueSoon: issues.filter((issue) => {
      const bucket = dueBucket(issue.dueDate);
      return bucket === 'Today' || bucket === 'Next 7 days';
    }).length,
    byPriority,
    bySeverity: countBy(issues, (issue) => issue.severity).sort((a, b) => {
      const ai = SEVERITY_ORDER.indexOf(a.name);
      const bi = SEVERITY_ORDER.indexOf(b.name);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.name.localeCompare(b.name);
    }),
    byDueBucket,
    byStatusCategory: countBy(issues, (issue) => issue.statusCategory),
    byStatus: countBy(issues, (issue) => issue.status),
  };
}

const ORDER_BY_PATTERN = /\border\s+by\b/i;

function quoteJqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Add a JQL clause before the ORDER BY, wrapping it in parentheses.
 */
export function applyJqlClause(jql: string, clause: string): string {
  const trimmed = clause.trim();
  if (!trimmed) {
    return jql;
  }

  const match = ORDER_BY_PATTERN.exec(jql);
  const base = (match ? jql.slice(0, match.index) : jql).trim();
  const orderBy = match ? jql.slice(match.index).trim() : '';
  if (!base) {
    return jql;
  }

  const filtered = `${base} AND (${trimmed})`;
  return orderBy ? `${filtered} ${orderBy}` : filtered;
}

/**
 * Add component clauses to a JQL string, inserting them before ORDER BY.
 * "No component" (or "none") maps to "component IS EMPTY".
 */
export function applyComponentFilter(jql: string, components: string[]): string {
  const names = components.map((component) => component.trim()).filter(Boolean);
  if (names.length === 0) {
    return jql;
  }

  const clauses = names.map((name) => {
    const normalized = name.toLowerCase();
    return normalized === 'no component' || normalized === 'none'
      ? 'component IS EMPTY'
      : `component = ${quoteJqlString(name)}`;
  });
  return applyJqlClause(jql, clauses.join(' OR '));
}

export class JiraClient {
  private activeAuthMode: AuthMode;
  private identity: JiraUser | null = null;
  private authCheck: Promise<void> | null = null;

  constructor(private readonly config: Config) {
    this.activeAuthMode = config.authMode;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  get authMode(): AuthMode {
    return this.activeAuthMode;
  }

  private authHeader(mode: AuthMode = this.activeAuthMode): string | undefined {
    if (!this.config.token || mode === 'none') {
      return undefined;
    }
    if (mode === 'basic') {
      const encoded = Buffer.from(`${this.config.email}:${this.config.token}`, 'utf8').toString('base64');
      return `Basic ${encoded}`;
    }
    return `Bearer ${this.config.token}`;
  }

  /**
   * In "auto" mode, probe Jira once to find out whether the token is a
   * Basic-auth API token (email:token) or a Bearer PAT, then cache the answer.
   */
  private ensureAuth(): Promise<void> {
    if (!this.config.token || this.config.authPreference !== 'auto') {
      return Promise.resolve();
    }
    this.authCheck ??= this.detectAuthMode();
    return this.authCheck;
  }

  private async detectAuthMode(): Promise<void> {
    const candidates: AuthMode[] = this.config.email ? ['basic', 'bearer'] : ['bearer'];
    const failures: string[] = [];

    for (const mode of candidates) {
      try {
        const raw = await this.send<RawUser>('/rest/api/3/myself', {}, mode);
        this.activeAuthMode = mode;
        this.identity = mapUser(raw);
        console.log(`[jira] authenticated using ${mode} auth`);
        return;
      } catch (error) {
        if (error instanceof UpstreamError && error.status === 0) {
          // Host unreachable or timed out: retrying another auth mode is pointless.
          throw error;
        }
        const message =
          error instanceof UpstreamError ? `${error.status} ${error.message}` : String(error);
        failures.push(`${mode}: ${message}`);
      }
    }

    throw new UpstreamError(
      401,
      this.config.email
        ? 'Jira rejected both Basic and Bearer authentication. Check JIRA_EMAIL and the token.'
        : 'Jira rejected the Bearer token. Atlassian Cloud API tokens normally need Basic auth: set JIRA_EMAIL.',
      '/rest/api/3/myself',
      failures.join(' | '),
    );
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    await this.ensureAuth();
    return this.send<T>(path, init, this.activeAuthMode);
  }

  private async send<T>(path: string, init: RequestInit, mode: AuthMode): Promise<T> {
    const url = `${this.config.baseUrl}${path}`;
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    const auth = this.authHeader(mode);
    if (auth) {
      headers.set('Authorization', auth);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        throw new UpstreamError(
          0,
          `Jira did not respond within ${Math.round(this.config.requestTimeoutMs / 1000)}s.`,
          path,
        );
      }
      const cause = error instanceof Error ? error.message : String(error);
      throw new UpstreamError(0, `Could not reach Jira at ${this.config.baseUrl}`, path, cause);
    }

    const text = await response.text();

    if (!response.ok) {
      throw new UpstreamError(
        response.status,
        this.describeStatus(response.status),
        path,
        text.slice(0, 600),
      );
    }

    if (!text) {
      return undefined as T;
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new UpstreamError(
        response.status,
        'Jira returned a non-JSON response (a login page or proxy is likely intercepting the request).',
        path,
        text.slice(0, 300),
      );
    }
  }

  private describeStatus(status: number): string {
    switch (status) {
      case 400:
        return 'Jira rejected the request (400). Check the JQL syntax.';
      case 401:
        return 'Jira rejected the credentials (401). Check JIRA_EMAIL / JIRA_API_TOKEN and the auth mode.';
      case 403:
        return 'This account is not allowed to see that Jira resource (403). Check dashboard and filter permissions.';
      case 404:
        return 'Jira resource not found (404). Check JIRA_DASHBOARD_ID and that the account can access it.';
      case 429:
        return 'Jira rate limit reached (429). Wait a moment, then retry.';
      default:
        return `Jira request failed with HTTP ${status}.`;
    }
  }

  async getMyself(): Promise<JiraUser> {
    await this.ensureAuth();
    if (this.identity) {
      return this.identity;
    }
    const raw = await this.request<RawUser>('/rest/api/3/myself');
    this.identity = mapUser(raw) ?? { displayName: 'Authenticated user' };
    return this.identity;
  }

  async getDashboard(id: string): Promise<DashboardInfo> {
    const raw = await this.request<RawDashboard>(`/rest/api/3/dashboard/${encodeURIComponent(id)}`);
    return {
      id: String(raw.id ?? id),
      name: raw.name ?? `Dashboard ${id}`,
      description: raw.description,
      owner: raw.owner?.displayName,
      url: `${this.config.baseUrl}/jira/dashboards/${encodeURIComponent(id)}`,
    };
  }

  /**
   * Jira Cloud removed the legacy /rest/api/3/search endpoint in 2025.
   * Try the current /search/jql endpoint first and fall back for older sites.
   */
  async searchJql(jql: string, maxResults = 50): Promise<SearchPage> {
    const fields = ISSUE_FIELDS.join(',');
    const collected: RawIssue[] = [];
    let nextPageToken: string | undefined;
    let firstPage = true;

    try {
      for (let page = 0; page < 10 && collected.length < maxResults; page += 1) {
        const params = new URLSearchParams({
          jql,
          maxResults: String(Math.min(100, maxResults - collected.length)),
          fields,
        });
        if (nextPageToken) {
          params.set('nextPageToken', nextPageToken);
        }

        const raw = await this.request<{
          issues?: RawIssue[];
          nextPageToken?: string;
          isLast?: boolean;
        }>(`/rest/api/3/search/jql?${params}`);

        firstPage = false;
        collected.push(...(raw.issues ?? []));
        nextPageToken = raw.nextPageToken;
        if (!nextPageToken || raw.isLast || collected.length >= maxResults) {
          break;
        }
      }

      return {
        issues: collected.slice(0, maxResults).map((issue) => mapIssue(issue, this.config.baseUrl)),
      };
    } catch (error) {
      if (
        !firstPage ||
        !(error instanceof UpstreamError) ||
        (error.status !== 404 && error.status !== 410)
      ) {
        throw error;
      }
    }

    const legacyParams = new URLSearchParams({
      jql,
      maxResults: String(maxResults),
      validateQuery: 'false',
      fields,
    });
    const legacy = await this.request<{ issues?: RawIssue[]; total?: number }>(
      `/rest/api/3/search?${legacyParams}`,
    );
    return {
      issues: (legacy.issues ?? []).map((issue) => mapIssue(issue, this.config.baseUrl)),
      total: legacy.total,
    };
  }

  /**
   * Exact match count for a JQL query.
   * /search/jql does not return `total`, so ask the counting endpoint and
   * degrade to the number of issues we actually loaded.
   */
  async countJql(jql: string, fallback: number): Promise<number> {
    try {
      const raw = await this.request<{ count?: number }>('/rest/api/3/search/approximate-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jql }),
      });
      if (typeof raw.count === 'number') {
        return raw.count;
      }
    } catch (error) {
      if (error instanceof UpstreamError && (error.status === 401 || error.status === 403)) {
        return fallback;
      }
    }
    return fallback;
  }

}
