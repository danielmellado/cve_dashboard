import fs from 'node:fs';
import path from 'node:path';

import type { AuthMode } from '../shared/types.js';

export type AuthPreference = 'auto' | 'basic' | 'bearer';

/** Projects available in the Projects dropdown. */
export const PROJECT_OPTIONS = [
  'MON',
  'LOG',
  'COO',
  'TRACING',
  'OCPBUGS',
  'RHOBS',
  'OU',
  'OOC',
  'CCXDEV',
  'INSIGHTOCP',
  'OBSINTA',
  'OBSINTAD',
  'QUAYIO',
  'PROJQUAY',
  'ACM',
  'OBSDOCS',
] as const;

export function isProjectKey(value: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(value);
}

/** Known component groups for projects in the configured dashboard's base filter. */
export const PROJECT_COMPONENTS: Record<string, string[]> = {
  MON: ['CMO'],
  LOG: ['Log Collection', 'Log Storage'],
  COO: ['monitoring-stack', 'korrel8r', 'operator'],
  TRACING: ['Jaeger', 'Tempo', 'OpenTelemetry'],
  OCPBUGS: ['Observability UI', 'Monitoring', 'Insights Operator'],
  PROJQUAY: ['quay'],
  ACM: ['Observability[ext]'],
  OBSDOCS: ['Logging'],
};

/** Display names for the known projects. */
export const PROJECT_NAMES: Record<string, string> = {
  MON: 'OpenShift Monitoring',
  LOG: 'OpenShift Logging',
  COO: 'Cluster Observability Operator',
  TRACING: 'Distributed Tracing',
  OCPBUGS: 'OpenShift Bugs',
  RHOBS: 'Multicluster Observability',
  OU: 'Observability UI',
  OOC: 'OpenShift Observability Collection',
  CCXDEV: 'CCX Dev',
  INSIGHTOCP: 'Nominations Insights OCP',
  OBSINTA: 'Observability Intelligence Analytics',
  OBSINTAD: 'Observability Intelligence Analytics Data Engineering',
  QUAYIO: 'QUAYIO',
};

export interface Config {
  host: string;
  port: number;
  baseUrl: string;
  dashboardId: string;
  email: string | undefined;
  token: string | undefined;
  tokenSource: 'inline' | 'file' | 'none';
  authPreference: AuthPreference;
  /** Initial/display auth mode. "auto" is resolved by JiraClient on first call. */
  authMode: AuthMode;
  defaultJql: string;
  /** Jira components applied to the dashboard issue list by default. */
  components: string[];
  /** Projects applied to the dashboard JQL by default (empty means all). */
  projects: string[];
  cacheTtlSeconds: number;
  requestTimeoutMs: number;
}

function readInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readBool(value: string | undefined): boolean {
  return (value ?? '').toLowerCase() === 'true';
}

function readList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function readSecretFile(file: string): string | undefined {
  const resolved = path.resolve(process.cwd(), file);
  const content = fs.readFileSync(resolved, 'utf8').trim();
  if (!content) {
    throw new Error(`Secret file ${resolved} is empty.`);
  }
  return content;
}

function resolveToken(): { token: string | undefined; source: Config['tokenSource']; file?: string } {
  const inline = process.env.JIRA_API_TOKEN?.trim();
  if (inline) {
    return { token: inline, source: 'inline' };
  }

  const configuredFile = process.env.JIRA_API_TOKEN_FILE?.trim();
  if (configuredFile) {
    return { token: readSecretFile(configuredFile), source: 'file', file: configuredFile };
  }

  // Convenience for local development: `./jira_token` is picked up if present.
  const fallback = path.resolve(process.cwd(), 'jira_token');
  if (fs.existsSync(fallback)) {
    return { token: readSecretFile(fallback), source: 'file', file: 'jira_token' };
  }

  return { token: undefined, source: 'none' };
}

export function loadConfig(): Config {
  const baseUrl = (process.env.JIRA_BASE_URL ?? 'https://your-org.atlassian.net').replace(/\/+$/, '');
  const email = process.env.JIRA_EMAIL?.trim() || undefined;
  const { token, source: tokenSource, file: tokenFile } = resolveToken();

  const requested = (process.env.JIRA_AUTH_MODE ?? 'auto').toLowerCase();
  const authPreference: AuthPreference =
    requested === 'basic' || requested === 'bearer' ? requested : 'auto';

  if (authPreference === 'basic' && !email) {
    throw new Error('JIRA_AUTH_MODE=basic requires JIRA_EMAIL to be set.');
  }

  const initialMode: AuthMode = !token
    ? 'none'
    : authPreference === 'auto'
      ? email
        ? 'basic'
        : 'bearer'
      : authPreference;

  const projects = readList(
    process.env.DASHBOARD_PROJECTS ?? '',
  ).filter(isProjectKey);

  const config: Config = {
    host: process.env.HOST ?? '0.0.0.0',
    port: readInt(process.env.PORT, 8787),
    baseUrl,
    dashboardId: (process.env.JIRA_DASHBOARD_ID ?? '').trim(),
    email,
    token,
    tokenSource,
    authPreference,
    authMode: initialMode,
    defaultJql: process.env.DASHBOARD_JQL?.trim() || 'order by updated DESC',
    components: readList(process.env.DASHBOARD_COMPONENTS),
    projects,
    cacheTtlSeconds: readInt(process.env.CACHE_TTL_SECONDS, 60),
    requestTimeoutMs: readInt(process.env.REQUEST_TIMEOUT_MS, 20_000),
  };

  if (readBool(process.env.ALLOW_INSECURE_TLS)) {
    // Node's fetch (undici) honors this process-wide switch.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    console.warn('[config] ALLOW_INSECURE_TLS=true — TLS verification is DISABLED for outbound requests.');
  }

  if (tokenSource === 'file' && tokenFile) {
    console.log(`[config] Jira token loaded from file: ${tokenFile}`);
  }

  if (!token) {
    console.warn(
      '[config] No Jira token found. Set JIRA_API_TOKEN_FILE (recommended) or JIRA_API_TOKEN.\n' +
        '         Expected a file such as ./jira_token in the project root.',
    );
  } else if (!email && authPreference !== 'bearer') {
    console.warn(
      '[config] JIRA_EMAIL is not set. Atlassian Cloud API tokens normally require Basic auth\n' +
        '         (email:token). Set JIRA_EMAIL, or set JIRA_AUTH_MODE=bearer for a PAT.',
    );
  }

  return config;
}
