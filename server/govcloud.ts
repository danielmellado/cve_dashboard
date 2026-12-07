import type { GovCloudInfo } from '../shared/types.js';

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/i;
const ALLOWED_REGISTRY = 'registry.redhat.io';

function adfToText(node: unknown): string {
  if (typeof node === 'string') {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map(adfToText).join('');
  }
  if (!node || typeof node !== 'object') {
    return '';
  }

  const record = node as { type?: string; text?: string; content?: unknown };
  if (record.type === 'text') {
    return record.text ?? '';
  }
  if (record.type === 'hardBreak') {
    return '\n';
  }

  const content = adfToText(record.content);
  switch (record.type) {
    case 'paragraph':
    case 'heading':
    case 'listItem':
    case 'blockquote':
      return `${content}\n`;
    case 'tableRow':
      return `${content}\n`;
    case 'tableCell':
    case 'tableHeader':
      return `${content}\t`;
    default:
      return content;
  }
}

function numberFrom(text: string, pattern: RegExp): number | null {
  const match = pattern.exec(text);
  if (!match?.[1]) {
    return null;
  }
  const value = Number.parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

function addDays(dateOnly: string, days: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly);
  if (!match) {
    return null;
  }
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function parseImageReference(image: string | null): {
  repository: string | null;
  digest: string | null;
} {
  if (!image) {
    return { repository: null, digest: null };
  }

  const withoutScheme = image.replace(/^docker:\/\//i, '').trim();
  if (!withoutScheme) {
    return { repository: null, digest: null };
  }

  const at = withoutScheme.lastIndexOf('@');
  const digest = at >= 0 ? withoutScheme.slice(at + 1) : null;
  const withoutDigest = at >= 0 ? withoutScheme.slice(0, at) : withoutScheme;

  const slash = withoutDigest.indexOf('/');
  if (slash < 0) {
    return { repository: null, digest: DIGEST_PATTERN.test(digest ?? '') ? digest : null };
  }

  const host = withoutDigest.slice(0, slash);
  const repository = withoutDigest.slice(slash + 1);
  if (host !== ALLOWED_REGISTRY) {
    return { repository: null, digest: DIGEST_PATTERN.test(digest ?? '') ? digest : null };
  }

  return {
    repository: repository || null,
    digest: DIGEST_PATTERN.test(digest ?? '') ? digest : null,
  };
}

export function isGovCloud(summary: string, labels: string[]): boolean {
  return (
    labels.some((label) => /govcloud/i.test(label)) ||
    /\[govcloud\]/i.test(summary) ||
    /\bgovcloud\b/i.test(summary)
  );
}

export function parseGovCloudMetadata(
  description: unknown,
  summary: string,
  labels: string[],
): GovCloudInfo | null {
  if (!isGovCloud(summary, labels)) {
    return null;
  }

  const text = adfToText(description);
  const image = /Image:\s*(\S+)/i.exec(text)?.[1] ?? null;
  const releaseVersion = /Release version:\s*([^\s|]+)/i.exec(text)?.[1] ?? null;
  const scanDate = /Scan Date:\s*(\d{4}-\d{2}-\d{2})/i.exec(text)?.[1] ?? null;
  const totalCves = numberFrom(text, /Total:\s*(\d+)\s+CVEs/i);
  const fixableCves = numberFrom(text, /Fixable:\s*(\d+)\s*\/\s*\d+/i);
  const criticalCves = numberFrom(text, /Critical:\s*(\d+)/i);
  const importantCves = numberFrom(text, /Important:\s*(\d+)/i);
  const moderateCves = numberFrom(text, /Moderate:\s*(\d+)/i);
  const unknownCves = numberFrom(text, /Unknown:\s*(\d+)/i);
  const cveIds = [
    ...new Set((text.match(/\bCVE-\d{4}-\d+\b/gi) ?? []).map((cve) => cve.toUpperCase())),
  ];
  const criticalImportantSection = text.split(/Moderate\s*&\s*Unknown/i)[0] ?? text;
  const criticalImportantCveIds = [
    ...new Set(
      (criticalImportantSection.match(/\bCVE-\d{4}-\d+\b/gi) ?? []).map((cve) =>
        cve.toUpperCase(),
      ),
    ),
  ];
  const { repository, digest } = parseImageReference(image);
  const slaDate = scanDate ? addDays(scanDate, 30) : null;
  const fixableRate =
    totalCves && totalCves > 0 && fixableCves !== null
      ? Math.round((fixableCves / totalCves) * 100)
      : null;

  if (!image && !releaseVersion && !scanDate && totalCves === null) {
    return null;
  }

  return {
    image,
    repository,
    digest,
    releaseVersion,
    scanDate,
    slaDate,
    totalCves,
    fixableCves,
    fixableRate,
    criticalCves,
    importantCves,
    moderateCves,
    unknownCves,
    cveIds,
    criticalImportantCveIds,
  };
}
