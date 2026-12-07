import { execFile } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { DeepScanBaseImage } from '../shared/types.js';

const exec = promisify(execFile);

const SKOPEO_BIN = process.env.SKOPEO_BIN?.trim() || 'skopeo';
const RPM_BIN = process.env.RPM_BIN?.trim() || 'rpm';
const ARCH = process.env.DEEP_SCAN_ARCH?.trim() || 'x86_64';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface BaseImageScan {
  info: DeepScanBaseImage;
  packages: Set<string>;
}

interface ChainEntry {
  name: string;
  version: string | null;
}

interface ImageConfig {
  config?: { Labels?: Record<string, string> };
  history?: Array<{ created_by?: string }>;
}

interface CacheEntry {
  expiresAt: number;
  info: DeepScanBaseImage;
  packages: Set<string>;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry | null>>();

function firstMatch(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text);
  return match?.[1] ?? null;
}

function parseChain(config: ImageConfig, repository: string): ChainEntry[] {
  const entries = config.history ?? [];
  const chain: ChainEntry[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const text = entries[index].created_by ?? '';
    if (!text.includes('LABEL')) {
      continue;
    }
    const name = firstMatch(text, /(?:^|\s)name="([^"]+)"/);
    if (!name || name === repository) {
      continue;
    }
    if (chain.some((item) => item.name === name)) {
      continue;
    }

    // UBI images sometimes emit name and version as separate LABEL layers.
    let version = firstMatch(text, /(?:^|\s)version="([^"]+)"/);
    if (!version) {
      for (let look = index + 1; look < Math.min(index + 6, entries.length); look += 1) {
        const candidate = entries[look].created_by ?? '';
        if (!candidate.includes('LABEL')) {
          break;
        }
        if (/(?:^|\s)name="/.test(candidate)) {
          break;
        }
        const found = firstMatch(candidate, /(?:^|\s)version="([^"]+)"/);
        if (found) {
          version = found;
          break;
        }
      }
    }

    chain.push({ name, version });
  }
  return chain;
}

function baseReference(chain: ChainEntry[]): string | null {
  const ubi = chain.find((entry) => /^ubi\d*\//.test(entry.name));
  if (!ubi) {
    return null;
  }
  const tag = ubi.version ?? 'latest';
  return `registry.access.redhat.com/${ubi.name}:${tag}`;
}

function toInfo(
  reference: string,
  chain: ChainEntry[],
  packageCount: number,
): DeepScanBaseImage {
  const [name, version] = reference.replace(/^registry\.access\.redhat\.com\//, '').split(':');
  return {
    reference,
    name: name ?? reference,
    version: version ?? null,
    chain: chain.map((entry) => (entry.version ? `${entry.name} ${entry.version}` : entry.name)),
    packageCount,
  };
}

async function inspectConfig(image: string): Promise<ImageConfig> {
  const { stdout } = await exec(SKOPEO_BIN, ['inspect', '--no-tags', '--config', `docker://${image}`], {
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout) as ImageConfig;
}

async function imageDigest(reference: string): Promise<string> {
  const { stdout } = await exec(
    SKOPEO_BIN,
    ['inspect', '--no-tags', '--format', '{{.Digest}}', `docker://${reference}`],
    { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout.trim();
}

function sourceName(sourcerpm: string): string | null {
  if (!sourcerpm || sourcerpm === '(none)') {
    return null;
  }
  const stem = sourcerpm.replace(/\.src\.rpm$/, '');
  const parts = stem.split('-');
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part && /^\d/.test(part)) {
      return parts.slice(0, index).join('-');
    }
  }
  return stem;
}

async function extractPackages(reference: string): Promise<Set<string>> {  const workdir = await mkdtemp(path.join(tmpdir(), 'cve-base-image-'));
  const imageDir = path.join(workdir, 'image');
  const rootfs = path.join(workdir, 'rootfs');
  try {
    await mkdir(rootfs, { recursive: true });
    await exec(
      SKOPEO_BIN,
      ['copy', '--override-arch', ARCH === 'aarch64' ? 'arm64' : ARCH === 'x86_64' ? 'amd64' : ARCH, `docker://${reference}`, `dir:${imageDir}`],
      { timeout: 600_000, maxBuffer: 32 * 1024 * 1024 },
    );

    const manifest = JSON.parse(await readFile(path.join(imageDir, 'manifest.json'), 'utf8')) as {
      layers?: Array<{ digest?: string }>;
    };
    for (const layer of manifest.layers ?? []) {
      const layerDigest = layer.digest ?? '';
      const blob = path.join(imageDir, layerDigest.split(':')[1] ?? '');
      if (!layerDigest || !blob) {
        continue;
      }
      // Layers that do not ship an RPM database are expected; ignore tar errors.
      await exec('tar', ['xf', blob, '-C', rootfs, 'var/lib/rpm', 'usr/lib/sysimage/rpm'], {
        timeout: 120_000,
        maxBuffer: 32 * 1024 * 1024,
      }).catch(() => undefined);
    }

    const candidates = [
      path.join(rootfs, 'var/lib/rpm'),
      path.join(rootfs, 'usr/lib/sysimage/rpm'),
    ];
    let dbPath: string | null = null;
    for (const candidate of candidates) {
      try {
        await access(candidate);
        dbPath = candidate;
        break;
      } catch {
        // Try the next location.
      }
    }
    if (!dbPath) {
      return new Set();
    }

    const { stdout } = await exec(
      RPM_BIN,
      ['-qa', '--dbpath', dbPath, '--queryformat', '%{NAME}\t%{SOURCERPM}\n'],
      { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
    );
    const names = new Set<string>();
    for (const line of stdout.split('\n')) {
      const [name, sourcerpm] = line.split('\t');
      if (name?.trim()) {
        names.add(name.trim());
      }
      const source = sourceName(sourcerpm?.trim() ?? '');
      if (source) {
        names.add(source);
      }
    }
    return names;
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

async function resolveOne(image: string, repository: string): Promise<CacheEntry | null> {
  const config = await inspectConfig(image);
  const chain = parseChain(config, repository);
  const reference = baseReference(chain);
  if (!reference) {
    return null;
  }

  const digest = await imageDigest(reference);
  const cacheKey = `${reference}@${digest}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const existing = inflight.get(cacheKey);
  if (existing) {
    return existing;
  }

  const digestReference = `${reference.replace(/:[^/:]+$/, '')}@${digest}`;

  const task = (async (): Promise<CacheEntry | null> => {
    try {
      const packages = await extractPackages(digestReference);
      const entry: CacheEntry = {
        expiresAt: Date.now() + CACHE_TTL_MS,
        info: toInfo(reference, chain, packages.size),
        packages,
      };
      cache.set(cacheKey, entry);
      return entry;
    } catch (error) {
      console.error(
        `[deep-scan] could not read base image ${reference}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    } finally {
      inflight.delete(cacheKey);
    }
  })();

  inflight.set(cacheKey, task);
  return task;
}

export async function resolveBaseImages(
  oldImage: string,
  newImage: string,
  repository: string,
): Promise<{ old: BaseImageScan | null; new: BaseImageScan | null }> {
  const [oldBase, newBase] = await Promise.all([
    resolveOne(oldImage, repository).catch((error) => {
      console.error(`[deep-scan] base image lookup failed for ${oldImage}: ${String(error)}`);
      return null;
    }),
    resolveOne(newImage, repository).catch((error) => {
      console.error(`[deep-scan] base image lookup failed for ${newImage}: ${String(error)}`);
      return null;
    }),
  ]);
  return {
    old: oldBase ? { info: oldBase.info, packages: oldBase.packages } : null,
    new: newBase ? { info: newBase.info, packages: newBase.packages } : null,
  };
}
