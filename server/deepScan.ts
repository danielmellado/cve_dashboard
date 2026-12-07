import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

import type {
  DeepScanCve,
  DeepScanJob,
  DeepScanResult,
  DeepScanSummary,
  DeepScanTicketCve,
  DeepScanTicketSummary,
  IssueSummary,
} from '../shared/types.js';
import { resolveBaseImages, type BaseImageScan } from './baseImage.js';

function envInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const ENABLED = (process.env.DEEP_SCAN_ENABLED ?? 'true').toLowerCase() !== 'false';
const RUNNER_URL = (process.env.SCAN_RUNNER_URL ?? 'http://127.0.0.1:8790').replace(/\/+$/, '');
const SCANNERS = (process.env.DEEP_SCAN_SCANNERS ?? 'rpmdb,golang')
  .split(',')
  .map((scanner) => scanner.trim())
  .filter(Boolean);
const TIMEOUT_MS = envInt('DEEP_SCAN_TIMEOUT_MS', 1_800_000);
const CACHE_TTL_MS = envInt('DEEP_SCAN_CACHE_TTL_SECONDS', 86_400) * 1000;
const CONCURRENCY = envInt('DEEP_SCAN_CONCURRENCY', 1);
const ARCH = process.env.DEEP_SCAN_ARCH?.trim() || 'x86_64';
const MAX_JOBS = 100;

export const deepScanEnabled = ENABLED;

export class DeepScanError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DeepScanError';
  }
}

const issuesByKey = new Map<string, IssueSummary>();
const jobs = new Map<string, DeepScanJob>();
const cache = new Map<string, { expiresAt: number; job: DeepScanJob }>();
const activeByKey = new Map<string, string>();
const pending: Array<() => void> = [];
let running = 0;

function drain(): void {
  while (running < CONCURRENCY && pending.length > 0) {
    const task = pending.shift()!;
    running += 1;
    task();
  }
}

function schedule(task: () => Promise<void>): void {
  pending.push(() => {
    void task().finally(() => {
      running -= 1;
      drain();
    });
  });
  drain();
}

function trimJobs(): void {
  if (jobs.size <= MAX_JOBS) {
    return;
  }
  for (const [id, job] of jobs) {
    if (job.status === 'done' || job.status === 'error') {
      jobs.delete(id);
    }
    if (jobs.size <= MAX_JOBS) {
      break;
    }
  }
}

export function normalizeReport(
  report: Record<string, unknown>,
  issue: IssueSummary,
  baseImages?: { old: BaseImageScan | null; new: BaseImageScan | null },
): {
  summary: DeepScanSummary;
  cves: DeepScanCve[];
  ticketSummary: DeepScanTicketSummary;
  ticketCves: DeepScanTicketCve[];
} {
  const summary: DeepScanSummary = {
    fixed: 0,
    new: 0,
    unchanged: 0,
    byScanner: {},
  };
  const cves: DeepScanCve[] = [];
  const seen = new Set<string>();
  const uniqueByStatus = {
    fixed: new Set<string>(),
    new: new Set<string>(),
    unchanged: new Set<string>(),
  };
  const oldImageCves = new Set<string>();
  const latestImageCves = new Set<string>();
  const severityByCve = new Map<string, string>();
  const severityRank: Record<string, number> = {
    Critical: 0,
    Important: 1,
    Moderate: 2,
    Low: 3,
    Unknown: 4,
  };

  for (const [scanner, sectionValue] of Object.entries(report)) {
    if (!sectionValue || typeof sectionValue !== 'object' || Array.isArray(sectionValue)) {
      continue;
    }
    const section = sectionValue as Record<string, unknown>;
    if (!('fixed' in section) && !('new' in section) && !('unchanged' in section)) {
      continue;
    }

    const scannerUnique = {
      fixed: new Set<string>(),
      new: new Set<string>(),
      unchanged: new Set<string>(),
    };
    for (const status of ['fixed', 'new', 'unchanged'] as const) {
      const packages = section[status];
      if (!packages || typeof packages !== 'object' || Array.isArray(packages)) {
        continue;
      }
      for (const [packageName, packageValue] of Object.entries(
        packages as Record<string, unknown>,
      )) {
        if (!packageValue || typeof packageValue !== 'object') {
          continue;
        }
        const packageRecord = packageValue as Record<string, unknown>;
        const cveList = Array.isArray(packageRecord.cves) ? packageRecord.cves : [];
        for (const cveValue of cveList) {
          if (!cveValue || typeof cveValue !== 'object') {
            continue;
          }
          const cve = cveValue as Record<string, unknown>;
          const cveId = typeof cve.cve_id === 'string' ? cve.cve_id : '';
          if (!cveId) {
            continue;
          }
          const dedupeKey = `${scanner}|${status}|${packageName}|${cveId}`;
          if (seen.has(dedupeKey)) {
            continue;
          }
          seen.add(dedupeKey);
          scannerUnique[status].add(cveId);
          uniqueByStatus[status].add(cveId);

          const rawSeverity = typeof cve.severity === 'string' ? cve.severity : 'Unknown';
          const severity =
            rawSeverity.charAt(0).toUpperCase() + rawSeverity.slice(1).toLowerCase();
          if (status === 'fixed' || status === 'unchanged') {
            oldImageCves.add(cveId);
          }
          if (status === 'new' || status === 'unchanged') {
            latestImageCves.add(cveId);
          }
          const knownSeverity = severityByCve.get(cveId);
          if (!knownSeverity || knownSeverity === 'Unknown') {
            severityByCve.set(cveId, severity);
          }
          const oldVersion =
            typeof packageRecord.old_version === 'string'
              ? packageRecord.old_version
              : typeof packageRecord.version === 'string'
                ? packageRecord.version
                : null;
          const newVersion =
            typeof packageRecord.new_version === 'string'
              ? packageRecord.new_version
              : status === 'new' && typeof packageRecord.version === 'string'
                ? packageRecord.version
                : null;

          const basePackages =
            status === 'fixed' ? baseImages?.old?.packages : baseImages?.new?.packages;
          const fromBaseImage = basePackages?.has(packageName) === true;

          cves.push({
            cveId,
            severity,
            cvss3Score: typeof cve.cvss3_score === 'number' ? cve.cvss3_score : null,
            scanner,
            packageName,
            oldVersion: status === 'new' ? null : oldVersion,
            newVersion: status === 'fixed' ? null : newVersion,
            status,
            link: typeof cve.link === 'string' ? cve.link : null,
            summary: typeof cve.summary === 'string' ? cve.summary : null,
            fixedVersion: typeof cve.fixed_version === 'string' ? cve.fixed_version : null,
            fromBaseImage,
          });
        }
      }
    }

    summary.byScanner[scanner] = {
      fixed: scannerUnique.fixed.size,
      new: scannerUnique.new.size,
      unchanged: scannerUnique.unchanged.size,
    };
  }

  summary.fixed = uniqueByStatus.fixed.size;
  summary.new = uniqueByStatus.new.size;
  summary.unchanged = uniqueByStatus.unchanged.size;

  const ticketIds = [...new Set((issue.govCloud?.cveIds ?? []).map((cve) => cve.toUpperCase()))];
  const criticalImportantIds = new Set(
    (issue.govCloud?.criticalImportantCveIds ?? []).map((cve) => cve.toUpperCase()),
  );
  const findingsByCve = new Map<string, DeepScanCve[]>();
  for (const finding of cves) {
    const list = findingsByCve.get(finding.cveId) ?? [];
    list.push(finding);
    findingsByCve.set(finding.cveId, list);
  }
  const ticketCves: DeepScanTicketCve[] = ticketIds.map((cveId) => {
    const inOldImage = oldImageCves.has(cveId);
    const inLatestImage = latestImageCves.has(cveId);
    const status: DeepScanTicketCve['status'] = inLatestImage
      ? 'remaining'
      : inOldImage
        ? 'fixed'
        : 'not-found';
    const related = findingsByCve.get(cveId) ?? [];
    // Only the findings that justify the status matter for actionability.
    const relevant = related.filter((finding) =>
      status === 'fixed' ? finding.status === 'fixed' : finding.status !== 'fixed',
    );
    const baseFindings = relevant.filter((finding) => finding.fromBaseImage);
    return {
      cveId,
      severity: severityByCve.get(cveId) ?? 'Unknown',
      criticalImportant: criticalImportantIds.has(cveId),
      inOldImage,
      inLatestImage,
      status,
      baseImage: baseFindings.length > 0,
      baseImageOnly: relevant.length > 0 && baseFindings.length === relevant.length,
      baseImagePackages: [...new Set(baseFindings.map((finding) => finding.packageName))],
    };
  });
  const ticketSet = new Set(ticketIds);
  const remainingBase = ticketCves.filter(
    (cve) => cve.status === 'remaining' && cve.baseImageOnly,
  );
  const criticalRemaining = ticketCves.filter(
    (cve) => cve.criticalImportant && cve.status === 'remaining',
  );
  const ticketSummary: DeepScanTicketSummary = {
    total: ticketCves.length,
    criticalImportantTotal: ticketCves.filter((cve) => cve.criticalImportant).length,
    fixed: ticketCves.filter((cve) => cve.status === 'fixed').length,
    remaining: ticketCves.filter((cve) => cve.status === 'remaining').length,
    notFound: ticketCves.filter((cve) => cve.status === 'not-found').length,
    remainingBaseImage: remainingBase.length,
    remainingActionable:
      ticketCves.filter((cve) => cve.status === 'remaining').length - remainingBase.length,
    criticalImportantFixed: ticketCves.filter(
      (cve) => cve.criticalImportant && cve.status === 'fixed',
    ).length,
    criticalImportantRemaining: criticalRemaining.length,
    criticalImportantRemainingBaseImage: criticalRemaining.filter((cve) => cve.baseImageOnly)
      .length,
    criticalImportantRemainingActionable: criticalRemaining.filter((cve) => !cve.baseImageOnly)
      .length,
    criticalImportantNotFound: ticketCves.filter(
      (cve) => cve.criticalImportant && cve.status === 'not-found',
    ).length,
    newCves: [...latestImageCves].filter((cveId) => !ticketSet.has(cveId)).length,
  };
  const ticketStatusRank = { remaining: 0, fixed: 1, 'not-found': 2 } as const;
  ticketCves.sort(
    (a, b) =>
      ticketStatusRank[a.status] - ticketStatusRank[b.status] ||
      Number(b.criticalImportant) - Number(a.criticalImportant) ||
      a.cveId.localeCompare(b.cveId),
  );

  const statusRank = { new: 0, fixed: 1, unchanged: 2 } as const;
  cves.sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) ||
      a.cveId.localeCompare(b.cveId),
  );

  return { summary, cves, ticketSummary, ticketCves };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function postScan(
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = JSON.stringify(body);
    const client = target.protocol === 'https:' ? https : http;
    const request = client.request(
      target,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        response.on('error', reject);
      },
    );

    request.on('timeout', () => {
      request.destroy(
        new Error(`Scan runner did not respond within ${Math.round(timeoutMs / 1000)}s`),
      );
    });
    request.on('error', reject);
    request.write(payload);
    request.end();
  });
}

async function executeJob(
  job: DeepScanJob,
  oldImage: string,
  newImage: string,
  cacheKey: string,
  issue: IssueSummary,
): Promise<void> {
  job.status = 'running';
  job.startedAt = new Date().toISOString();

  const basePromise = resolveBaseImages(
    oldImage,
    newImage,
    issue.govCloud?.repository ?? '',
  ).catch((error) => {
    console.error(`[deep-scan] ${job.issueKey} base image lookup failed: ${errorMessage(error)}`);
    return { old: null, new: null };
  });

  try {
    const response = await postScan(
      `${RUNNER_URL}/scan`,
      {
        oldImage,
        newImage,
        scan: SCANNERS,
        arch: ARCH,
      },
      TIMEOUT_MS,
    );

    const text = response.text;
    let payload: {
      ok?: boolean;
      error?: string;
      report?: Record<string, unknown>;
      stderr?: string;
    } = {};
    if (text) {
      try {
        payload = JSON.parse(text) as typeof payload;
      } catch {
        throw new Error(`Scan runner returned non-JSON (HTTP ${response.status})`);
      }
    }

    if (response.status < 200 || response.status >= 300 || !payload.ok || !payload.report) {
      throw new Error(
        payload.error ??
          `Scan runner failed with HTTP ${response.status}${payload.stderr ? `: ${payload.stderr.slice(-300)}` : ''}`,
      );
    }

    const baseImages = await basePromise;
    const { summary, cves, ticketSummary, ticketCves } = normalizeReport(
      payload.report,
      issue,
      baseImages,
    );
    const result: DeepScanResult = {
      oldImage,
      newImage,
      scannedAt: new Date().toISOString(),
      summary,
      cves,
      ticketSummary,
      ticketCves,
      baseImage: {
        old: baseImages.old?.info ?? null,
        new: baseImages.new?.info ?? null,
      },
    };
    job.status = 'done';
    job.finishedAt = new Date().toISOString();
    job.result = result;
    cache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      job: { ...job, result },
    });
  } catch (error) {
    job.status = 'error';
    job.finishedAt = new Date().toISOString();
    const message = errorMessage(error);
    job.error = /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND/.test(message)
      ? `Deep scan runner is not reachable at ${RUNNER_URL} (${message}). Start the cve-scan-runner sidecar and retry — see scanner/README.md.`
      : message;
    console.error(`[deep-scan] ${job.issueKey} failed: ${job.error}`);
  } finally {
    activeByKey.delete(cacheKey);
  }
}

export function registerDeepScanIssues(issues: IssueSummary[]): void {
  for (const issue of issues) {
    if (issue.govCloud) {
      issuesByKey.set(issue.key, issue);
    }
  }
}

export function requestDeepScan(issueKey: string, refresh = false): DeepScanJob {
  if (!ENABLED) {
    throw new DeepScanError('Deep scan is disabled.', 503);
  }

  const issue = issuesByKey.get(issueKey);
  if (!issue) {
    throw new DeepScanError(
      'Issue is not in the current GovCloud dashboard. Refresh the dashboard and try again.',
      404,
    );
  }
  const govCloud = issue.govCloud;
  if (!govCloud?.image || !govCloud.repository) {
    throw new DeepScanError('This issue has no image metadata to scan.', 400);
  }
  const freshness = issue.imageFreshness;
  const newImage = freshness?.latestTag
    ? `registry.redhat.io/${govCloud.repository}:${freshness.latestTag}`
    : freshness?.latestDigest
      ? `registry.redhat.io/${govCloud.repository}@${freshness.latestDigest}`
      : null;
  if (!newImage) {
    throw new DeepScanError(
      'No latest image is available for this issue. Refresh the dashboard freshness check first.',
      409,
    );
  }

  const oldImage = govCloud.image;
  if (!oldImage.startsWith('registry.redhat.io/')) {
    throw new DeepScanError('Only registry.redhat.io ticket images are supported.', 400);
  }

  const cacheKey = `${issueKey}|${oldImage}|${newImage}|${SCANNERS.join(',')}`;
  if (refresh) {
    cache.delete(cacheKey);
  }
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.job, status: 'done' };
  }

  const activeId = activeByKey.get(cacheKey);
  if (activeId) {
    const active = jobs.get(activeId);
    if (active) {
      return active;
    }
  }

  const job: DeepScanJob = {
    id: randomUUID(),
    issueKey,
    status: 'queued',
    createdAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  activeByKey.set(cacheKey, job.id);
  trimJobs();
  schedule(() => executeJob(job, oldImage, newImage, cacheKey, issue));
  return job;
}

export function getDeepScanJob(id: string): DeepScanJob | undefined {
  return jobs.get(id);
}
