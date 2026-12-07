import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TtlCache } from './cache.js';
import {
  isProjectKey,
  loadConfig,
  PROJECT_COMPONENTS,
  PROJECT_NAMES,
  PROJECT_OPTIONS,
} from './config.js';
import {
  DeepScanError,
  deepScanEnabled,
  getDeepScanJob,
  registerDeepScanIssues,
  requestDeepScan,
} from './deepScan.js';
import { attachImageFreshness } from './imageFreshness.js';
import {
  applyComponentFilter,
  applyJqlClause,
  computeStats,
  JiraClient,
  UpstreamError,
} from './jira.js';
import type {
  ApiError,
  DashboardResponse,
  HealthResponse,
  IssueSummary,
  IssuesResponse,
  MetaResponse,
} from '../shared/types.js';

const MAX_ISSUES = 150;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const config = loadConfig();
const client = new JiraClient(config);
const cache = new TtlCache(config.cacheTtlSeconds * 1000);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

const startedAt = Date.now();

function sendError(res: express.Response, error: unknown): void {
  if (error instanceof UpstreamError) {
    const body: ApiError = {
      error: error.message,
      detail: error.detail,
      status: error.status,
    };
    const status = error.status === 401 || error.status === 403 || error.status === 404 ? error.status : 502;
    res.status(status).json(body);
    return;
  }

  const message = error instanceof Error ? error.message : String(error);
  console.error('[api] unhandled error:', error);
  res.status(500).json({ error: 'Unexpected server error.', detail: message } satisfies ApiError);
}

function isRefreshRequested(req: express.Request): boolean {
  const raw = req.query.refresh;
  return raw === '1' || raw === 'true';
}

function readComponents(req: express.Request, fallback: string[]): string[] {
  const raw = req.query.components;
  if (raw === undefined) {
    return fallback;
  }
  const values = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  return values
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter(Boolean)
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, 12);
}

function readVersions(req: express.Request, fallback: string[]): string[] {
  const raw = req.query.versions;
  if (raw === undefined) {
    return fallback;
  }
  const values = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  return values
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter(Boolean)
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, 10);
}

function readProjects(req: express.Request, fallback: string[]): string[] {
  const raw = req.query.projects;
  if (raw === undefined) {
    return fallback;
  }
  const values = Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  return values
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim().toUpperCase())
    .filter(isProjectKey)
    .filter((value) => {
      if (seen.has(value)) {
        return false;
      }
      seen.add(value);
      return true;
    })
    .slice(0, 20);
}

function withProjectFilter(jql: string, projects: string[]): string {
  return projects.length > 0
    ? applyJqlClause(jql, `project in (${projects.join(', ')})`)
    : jql;
}

function filterIssuesByComponents(issues: IssueSummary[], components: string[]): IssueSummary[] {
  if (components.length === 0) {
    return issues;
  }
  const selected = new Set(components.map((component) => component.toLowerCase()));
  const wantsNone = selected.has('no component') || selected.has('none');
  return issues.filter((issue) => {
    if (issue.components.length === 0) {
      return wantsNone;
    }
    return issue.components.some((component) => selected.has(component.toLowerCase()));
  });
}

function filterIssuesByVersions(issues: IssueSummary[], versions: string[]): IssueSummary[] {
  if (versions.length === 0) {
    return issues;
  }
  const selected = new Set(versions);
  return issues.filter((issue) => {
    // OpenShift versions only apply to OCPBUGS; other projects are unaffected.
    if ((issue.project ?? '').toUpperCase() !== 'OCPBUGS') {
      return true;
    }
    // Keep OCPBUGS issues where the version could not be detected; only the
    // version label is hidden, not the issue itself.
    return issue.version === null || selected.has(issue.version);
  });
}

async function loadDashboard(
  components: string[],
  versions: string[],
  projects: string[],
): Promise<DashboardResponse> {
  const warnings: string[] = [];
  const jql = withProjectFilter(config.defaultJql, projects);

  const info = await client.getDashboard(config.dashboardId);

  let user: Awaited<ReturnType<JiraClient['getMyself']>> | null = null;
  try {
    user = await client.getMyself();
  } catch (error) {
    warnings.push(
      error instanceof UpstreamError
        ? `Could not verify the Jira identity: ${error.message}`
        : 'Could not verify the Jira identity.',
    );
  }

  let issues: IssueSummary[] = [];
  try {
    issues = (await client.searchJql(jql, MAX_ISSUES)).issues;
  } catch (error) {
    const message = error instanceof UpstreamError ? error.message : String(error);
    warnings.push(`JQL query failed: ${message}`);
  }

  issues = issues.slice(0, MAX_ISSUES);

  const componentGroups = new Map<string, Set<string>>();
  for (const issue of issues) {
    if (!issue.project) {
      continue;
    }
    const group = componentGroups.get(issue.project) ?? new Set<string>();
    if (issue.components.length === 0) {
      group.add('No component');
    } else {
      for (const component of issue.components) {
        group.add(component);
      }
    }
    componentGroups.set(issue.project, group);
  }
  for (const project of projects) {
    const group = componentGroups.get(project) ?? new Set<string>();
    for (const component of PROJECT_COMPONENTS[project] ?? []) {
      group.add(component);
    }
    componentGroups.set(project, group);
  }
  const availableComponentGroups = [...componentGroups.entries()]
    .map(([project, components]) => ({
      project,
      components: [...components].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => a.project.localeCompare(b.project));

  const projectMap = new Map<string, string>();
  for (const issue of issues) {
    if (issue.project) {
      projectMap.set(issue.project, issue.projectName ?? issue.project);
    }
  }
  const availableProjects = [...projectMap.entries()]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.key.localeCompare(b.key));

  const availableVersions = [
    ...new Set(
      issues
        .filter((issue) => (issue.project ?? '').toUpperCase() === 'OCPBUGS')
        .map((issue) => issue.version)
        .filter((version): version is string => Boolean(version)),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  issues = filterIssuesByComponents(issues, components);
  issues = filterIssuesByVersions(issues, versions);
  await attachImageFreshness(issues);
  registerDeepScanIssues(issues);

  return {
    dashboard: info,
    issues,
    stats: computeStats(issues),
    filters: {
      components,
      projects,
      versions,
      availableComponentGroups,
      availableProjects,
      availableVersions,
      jql,
    },
    jira: {
      baseUrl: client.baseUrl,
      authMode: client.authMode,
      user,
    },
    fetchedAt: new Date().toISOString(),
    warnings,
  };
}

app.get('/api/health', async (_req, res) => {
  const body: HealthResponse = {
    ok: false,
    jira: {
      reachable: false,
      baseUrl: config.baseUrl,
      authMode: config.authMode,
      user: null,
    },
  };

  try {
    const user = await cache.getOrLoad('myself', () => client.getMyself(), 300_000);
    body.ok = true;
    body.jira.reachable = true;
    body.jira.user = user;
  } catch (error) {
    body.jira.error = error instanceof Error ? error.message : String(error);
  }

  res.set('Cache-Control', 'no-store').json(body);
});

app.get('/api/meta', (_req, res) => {
  const defaultJql = applyComponentFilter(
    withProjectFilter(config.defaultJql, config.projects),
    config.components,
  );
  const body: MetaResponse = {
    dashboardId: config.dashboardId,
    baseUrl: config.baseUrl,
    authMode: config.authMode,
    hasToken: Boolean(config.token),
    defaultJql,
    components: config.components,
    projects: config.projects,
    projectOptions: [...PROJECT_OPTIONS],
    projectNames: PROJECT_NAMES,
    deepScanEnabled,
    cacheTtlSeconds: config.cacheTtlSeconds,
  };
  res.json(body);
});

app.get('/api/dashboard/:id', async (req, res) => {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    res.status(400).json({ error: 'Dashboard id must be numeric.' } satisfies ApiError);
    return;
  }

  const components = readComponents(req, config.components);
  const versions = readVersions(req, []);
  const projects = readProjects(req, config.projects);
  const key = `dashboard:${id}:${components
    .map((component) => component.toLowerCase())
    .sort()
    .join('|')}:${versions
    .map((version) => version.toLowerCase())
    .sort()
    .join('|')}:${projects
    .map((project) => project.toLowerCase())
    .sort()
    .join('|')}`;
  try {
    if (id !== config.dashboardId) {
      // Only the configured dashboard is supported; this keeps the API surface
      // from becoming an open Jira proxy.
      res.status(404).json({ error: `Dashboard ${id} is not configured. Set JIRA_DASHBOARD_ID.` } satisfies ApiError);
      return;
    }
    if (isRefreshRequested(req)) {
      cache.delete(key);
    }
    const response = await cache.getOrLoad(key, () =>
      loadDashboard(components, versions, projects),
    );
    res.json(response);
  } catch (error) {
    sendError(res, error);
  }
});

app.get('/api/issues', async (req, res) => {
  const defaultJql = applyComponentFilter(
    withProjectFilter(config.defaultJql, config.projects),
    config.components,
  );
  const requestedJql =
    typeof req.query.jql === 'string' && req.query.jql.trim() ? req.query.jql.trim() : defaultJql;
  const jql = applyComponentFilter(requestedJql, readComponents(req, []));
  const requestedLimit = Number.parseInt(String(req.query.maxResults ?? '50'), 10);
  const maxResults = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 50;
  const key = `issues:${maxResults}:${jql}`;

  try {
    if (isRefreshRequested(req)) {
      cache.delete(key);
    }
    const body = await cache.getOrLoad<IssuesResponse>(key, async () => {
      const page = await client.searchJql(jql, maxResults);
      const total = page.total ?? (await client.countJql(jql, page.issues.length));
      return {
        jql,
        issues: page.issues,
        total,
        fetchedAt: new Date().toISOString(),
      };
    });
    res.json(body);
  } catch (error) {
    sendError(res, error);
  }
});

app.post('/api/deep-scan/:issueKey', (req, res) => {
  const issueKey = req.params.issueKey;
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
    res.status(400).json({ error: 'Invalid issue key.' } satisfies ApiError);
    return;
  }
  try {
    const job = requestDeepScan(issueKey, isRefreshRequested(req));
    res.status(job.status === 'queued' || job.status === 'running' ? 202 : 200).json(job);
  } catch (error) {
    if (error instanceof DeepScanError) {
      res.status(error.status).json({ error: error.message } satisfies ApiError);
      return;
    }
    sendError(res, error);
  }
});

app.get('/api/deep-scan/:jobId', (req, res) => {
  const job = getDeepScanJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Deep scan job not found.' } satisfies ApiError);
    return;
  }
  res.json(job);
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Unknown API route.' } satisfies ApiError);
});

// --- Static frontend (production image) -------------------------------------
// In dev __dirname is <root>/server; in the image it is <root>/dist-server/server.
const distDir = [path.resolve(__dirname, '../dist'), path.resolve(__dirname, '../../dist')].find(
  (candidate) => fs.existsSync(path.join(candidate, 'index.html')),
);
const indexFile = distDir ? path.join(distDir, 'index.html') : null;

if (distDir && indexFile) {
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (/\.(?:js|css|woff2?|svg|png|jpg|webp)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile, (error) => {
      if (error) {
        next(error);
      }
    });
  });
}

app.use((_req, res) => {
  res.status(404).send('Not found');
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  sendError(res, error);
});

const server = app.listen(config.port, config.host, () => {
  console.log(`[server] CVE Automation listening on http://${config.host}:${config.port}`);
  console.log(`[server] Jira: ${config.baseUrl} (dashboard ${config.dashboardId}, auth: ${config.authMode})`);
  if (!config.token) {
    console.warn('[server] No Jira token configured — the UI will show an authentication error.');
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`[server] ${signal} received, shutting down.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled rejection:', reason);
});

console.log(`[server] boot completed in ${Date.now() - startedAt}ms`);
