import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { GovCloudInfo, ImageFreshness, IssueSummary } from '../shared/types.js';

const execFileAsync = promisify(execFile);

const CATALOG_URL = 'https://catalog.redhat.com/api/containers/v1/images';
const SEMVER_TAG = /^v?(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/;
const REPOSITORY_PATTERN = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i;
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/i;

function envInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const ENABLED = (process.env.IMAGE_FRESHNESS_ENABLED ?? 'true').toLowerCase() !== 'false';
const TTL_MS = envInt('IMAGE_FRESHNESS_TTL_SECONDS', 21_600) * 1000;
const TIMEOUT_MS = envInt('IMAGE_FRESHNESS_TIMEOUT_MS', 20_000);
const SKOPEO_BIN = process.env.SKOPEO_BIN?.trim() || 'skopeo';
const AUTH_FILE = process.env.REGISTRY_AUTH_FILE?.trim() || undefined;

interface SemverTag {
  version: string;
  parts: [number, number, number];
  build: number;
  tag: string;
}

interface Candidate extends SemverTag {
  digest: string;
  createdAt: string;
  imageId?: string;
  architecture?: string;
}

interface CatalogRepository {
  manifest_list_digest?: string;
  tags?: { name?: string }[];
}

interface CatalogImage {
  _id?: string;
  architecture?: string;
  creation_date?: string;
  repositories?: CatalogRepository[];
}

interface CatalogResponse {
  data?: CatalogImage[];
  total?: number;
}

interface CatalogVulnerability {
  cve_id?: string;
  severity?: string;
  advisory_id?: string;
}

interface CatalogVulnerabilityResponse {
  data?: CatalogVulnerability[];
  total?: number;
}

const cache = new Map<string, { expiresAt: number; value: ImageFreshness }>();
const inflight = new Map<string, Promise<ImageFreshness>>();

function parseSemverTag(tag: string): SemverTag | null {
  if (tag.endsWith('-source')) {
    return null;
  }
  const match = SEMVER_TAG.exec(tag);
  if (!match) {
    return null;
  }
  return {
    version: `${match[1]}.${match[2]}.${match[3]}`,
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    build: Number(match[4] ?? 0),
    tag,
  };
}

function compareParts(
  a: [number, number, number],
  b: [number, number, number],
): number {
  for (let index = 0; index < 3; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) {
      return Math.sign(diff);
    }
  }
  return 0;
}

function compareVersion(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  return compareParts(
    [pa[0] ?? 0, pa[1] ?? 0, pa[2] ?? 0],
    [pb[0] ?? 0, pb[1] ?? 0, pb[2] ?? 0],
  );
}

function isNewer(a: SemverTag, b: SemverTag): boolean {
  const versionDiff = compareParts(a.parts, b.parts);
  if (versionDiff !== 0) {
    return versionDiff > 0;
  }
  return a.build > b.build;
}

function baseResult(govCloud: GovCloudInfo): ImageFreshness {
  return {
    status: 'unknown',
    source: 'none',
    ticketVersion: govCloud.releaseVersion,
    latestVersion: null,
    latestTag: null,
    ticketDigest: govCloud.digest,
    latestDigest: null,
    checkedAt: new Date().toISOString(),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchCatalog(repository: string): Promise<CatalogImage[]> {
  const images: CatalogImage[] = [];
  for (let page = 0; page < 5; page += 1) {
    const url = `${CATALOG_URL}?filter=repositories.repository==${repository}&page_size=100&page=${page}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Red Hat catalog returned HTTP ${response.status}`);
    }
    const body = (await response.json()) as CatalogResponse;
    images.push(...(body.data ?? []));
    const total = body.total ?? images.length;
    if (images.length >= total || !body.data?.length) {
      break;
    }
  }
  return images;
}

async function fetchCatalogVulnerabilities(imageId: string): Promise<CatalogVulnerability[]> {
  const vulnerabilities: CatalogVulnerability[] = [];
  for (let page = 0; page < 5; page += 1) {
    const url = `${CATALOG_URL}/id/${encodeURIComponent(imageId)}/vulnerabilities?page_size=100&page=${page}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Red Hat catalog vulnerabilities returned HTTP ${response.status}`);
    }
    const body = (await response.json()) as CatalogVulnerabilityResponse;
    vulnerabilities.push(...(body.data ?? []));
    const total = body.total ?? vulnerabilities.length;
    if (vulnerabilities.length >= total || !body.data?.length) {
      break;
    }
  }
  return vulnerabilities;
}

async function attachLatestScan(
  result: ImageFreshness,
  govCloud: GovCloudInfo,
  imageId: string | null,
  latestDigest: string | null,
): Promise<void> {
  if (!imageId) {
    return;
  }
  try {
    const vulnerabilities = await fetchCatalogVulnerabilities(imageId);
    const severityByCve = new Map<string, string>();
    for (const vulnerability of vulnerabilities) {
      if (!vulnerability.cve_id) {
        continue;
      }
      const cve = vulnerability.cve_id.toUpperCase();
      if (!severityByCve.has(cve)) {
        severityByCve.set(cve, vulnerability.severity ?? 'Unknown');
      }
    }
    const latestCves = new Set(severityByCve.keys());
    const ticketCves = new Set((govCloud.cveIds ?? []).map((cve) => cve.toUpperCase()));
    const criticalImportantCves = new Set(
      (govCloud.criticalImportantCveIds ?? []).map((cve) => cve.toUpperCase()),
    );
    const remaining = [...ticketCves].filter((cve) => latestCves.has(cve));
    const criticalImportantRemaining = [...criticalImportantCves].filter((cve) =>
      latestCves.has(cve),
    );
    const bySeverity: Record<string, number> = {};
    for (const severity of severityByCve.values()) {
      bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
    }

    result.latestScan = {
      totalCves: latestCves.size,
      bySeverity,
      ticketCves: ticketCves.size,
      ticketCvesFixed: ticketCves.size - remaining.length,
      ticketCvesRemaining: remaining.length,
      criticalImportantTotal: criticalImportantCves.size,
      criticalImportantRemaining: criticalImportantRemaining.length,
      newCves: [...latestCves].filter((cve) => !ticketCves.has(cve)).length,
      source: 'catalog',
      latestDigest,
      imageId,
    };
  } catch (error) {
    if (!result.detail) {
      result.detail = `Latest advisory comparison unavailable: ${errorMessage(error)}`;
    }
  }
}

async function checkViaCatalog(govCloud: GovCloudInfo): Promise<ImageFreshness> {
  const repository = govCloud.repository;
  if (!repository || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error('Unsupported image repository');
  }

  const images = await fetchCatalog(repository);
  const candidates = new Map<string, Candidate>();
  const amd64ImageIds = new Map<string, string>();

  for (const image of images) {
    for (const repo of image.repositories ?? []) {
      const digest = repo.manifest_list_digest;
      if (!digest || !DIGEST_PATTERN.test(digest)) {
        continue;
      }
      if (image.architecture === 'amd64' && image._id) {
        amd64ImageIds.set(digest, image._id);
      }
      for (const tag of repo.tags ?? []) {
        const name = tag.name;
        if (!name) {
          continue;
        }
        const parsed = parseSemverTag(name);
        if (!parsed) {
          continue;
        }
        const candidate: Candidate = {
          ...parsed,
          digest,
          createdAt: image.creation_date ?? '',
          imageId: image._id,
          architecture: image.architecture,
        };
        const current = candidates.get(digest);
        if (!current || isNewer(candidate, current)) {
          candidates.set(digest, candidate);
        }
      }
    }
  }

  const list = [...candidates.values()];
  if (list.length === 0) {
    throw new Error('No semver image tags found in the Red Hat catalog');
  }

  const latest = list.reduce((best, candidate) => (isNewer(candidate, best) ? candidate : best));
  const ticket = govCloud.digest ? candidates.get(govCloud.digest) : undefined;
  const ticketVersion = govCloud.releaseVersion ?? ticket?.version ?? null;
  const latestImageId = amd64ImageIds.get(latest.digest) ?? latest.imageId ?? null;

  const result = baseResult(govCloud);
  result.source = 'catalog';
  result.ticketVersion = ticketVersion;
  result.latestVersion = latest.version;
  result.latestTag = latest.tag;
  result.latestDigest = latest.digest;

  if (!govCloud.digest) {
    result.detail = 'Ticket image digest is missing';
  } else if (latest.digest === govCloud.digest) {
    result.status = 'current';
  } else if (ticketVersion && compareVersion(ticketVersion, latest.version) < 0) {
    result.status = 'outdated';
  } else if (ticketVersion && compareVersion(ticketVersion, latest.version) === 0) {
    result.status = 'rebuild';
  } else if (!ticketVersion && ticket?.createdAt && latest.createdAt && latest.createdAt > ticket.createdAt) {
    result.status = 'outdated';
  } else {
    result.detail = 'Could not compare the ticket image with the latest catalog image';
  }

  await attachLatestScan(result, govCloud, latestImageId, latest.digest);
  return result;
}

async function skopeoJson<T>(args: string[]): Promise<T> {
  const [command, ...rest] = args;
  const fullArgs = AUTH_FILE
    ? [command, '--authfile', AUTH_FILE, ...rest]
    : args;
  const { stdout } = await execFileAsync(SKOPEO_BIN, fullArgs, {
    timeout: TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout) as T;
}

async function checkViaSkopeo(govCloud: GovCloudInfo): Promise<ImageFreshness> {
  const repository = govCloud.repository;
  if (!repository || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error('Unsupported image repository');
  }

  const tagsResponse = await skopeoJson<{ Tags?: string[] }>([
    'list-tags',
    `docker://${repository}`,
  ]);
  const tags = (tagsResponse.Tags ?? [])
    .map(parseSemverTag)
    .filter((tag): tag is SemverTag => Boolean(tag));
  if (tags.length === 0) {
    throw new Error('No semver image tags found by skopeo');
  }

  const latestTag = tags.reduce((best, tag) => (isNewer(tag, best) ? tag : best));
  const latestInspect = await skopeoJson<{ Digest?: string }>([
    'inspect',
    '--no-tags',
    `docker://${repository}:${latestTag.tag}`,
  ]);
  const latestDigest = latestInspect.Digest ?? null;

  const result = baseResult(govCloud);
  result.source = 'skopeo';
  result.latestVersion = latestTag.version;
  result.latestTag = latestTag.tag;
  result.latestDigest = latestDigest;

  if (!govCloud.digest) {
    result.detail = 'Ticket image digest is missing';
    return result;
  }
  if (latestDigest === govCloud.digest) {
    result.status = 'current';
    return result;
  }
  if (govCloud.releaseVersion && compareVersion(govCloud.releaseVersion, latestTag.version) < 0) {
    result.status = 'outdated';
    return result;
  }
  if (govCloud.releaseVersion && compareVersion(govCloud.releaseVersion, latestTag.version) === 0) {
    result.status = 'rebuild';
    return result;
  }

  result.detail = 'Could not compare the ticket image with the latest skopeo tag';
  return result;
}

async function checkImageFreshness(govCloud: GovCloudInfo): Promise<ImageFreshness> {
  const key = `${govCloud.repository ?? ''}|${govCloud.digest ?? ''}|${govCloud.releaseVersion ?? ''}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const existing = inflight.get(key);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<ImageFreshness> => {
    let result: ImageFreshness;
    try {
      result = await checkViaCatalog(govCloud);
    } catch (catalogError) {
      try {
        result = await checkViaSkopeo(govCloud);
      } catch (skopeoError) {
        result = baseResult(govCloud);
        result.detail = `catalog: ${errorMessage(catalogError)}; skopeo: ${errorMessage(skopeoError)}`;
      }
    }
    const ttl = result.status === 'unknown' ? Math.min(TTL_MS, 15 * 60 * 1000) : TTL_MS;
    cache.set(key, { expiresAt: Date.now() + ttl, value: result });
    return result;
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, promise);
  return promise;
}

async function runLimited(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (true) {
      const current = index;
      index += 1;
      if (current >= tasks.length) {
        return;
      }
      await tasks[current]!();
    }
  });
  await Promise.all(workers);
}

export async function attachImageFreshness(issues: IssueSummary[]): Promise<void> {
  if (!ENABLED) {
    return;
  }

  const targets = issues.filter(
    (issue) => issue.govCloud?.repository && issue.govCloud.image,
  );
  if (targets.length === 0) {
    return;
  }

  const unique = new Map<string, GovCloudInfo>();
  for (const issue of targets) {
    const govCloud = issue.govCloud!;
    unique.set(
      `${govCloud.repository ?? ''}|${govCloud.digest ?? ''}|${govCloud.releaseVersion ?? ''}`,
      govCloud,
    );
  }

  const results = new Map<string, ImageFreshness>();
  await runLimited(
    [...unique.entries()].map(([key, govCloud]) => async () => {
      results.set(key, await checkImageFreshness(govCloud));
    }),
    4,
  );

  for (const issue of targets) {
    const govCloud = issue.govCloud!;
    issue.imageFreshness =
      results.get(
        `${govCloud.repository ?? ''}|${govCloud.digest ?? ''}|${govCloud.releaseVersion ?? ''}`,
      ) ?? null;
  }
}
