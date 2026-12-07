import { Label, Tooltip } from '@patternfly/react-core';

import type { GovCloudInfo, ImageFreshness } from '../../shared/types';
import { dueDays, formatDateTime } from '../format';

export interface GovCloudIntelProps {
  govCloud: GovCloudInfo;
  freshness: ImageFreshness | null;
}

function shortDigest(digest: string | null): string {
  if (!digest) {
    return '—';
  }
  return digest.length > 23 ? `${digest.slice(0, 23)}…` : digest;
}

function freshnessLabel(freshness: ImageFreshness | null): {
  text: string;
  color: 'red' | 'orange' | 'green' | 'blue' | 'grey' | 'yellow';
} {
  if (!freshness) {
    return { text: 'Image check unavailable', color: 'grey' };
  }
  switch (freshness.status) {
    case 'outdated':
      return {
        text:
          freshness.ticketVersion && freshness.latestVersion
            ? `Newer image available: ${freshness.ticketVersion} → ${freshness.latestVersion}`
            : 'Newer image available',
        color: 'orange',
      };
    case 'rebuild':
      return { text: 'New image build available', color: 'blue' };
    case 'current':
      return { text: 'Image current', color: 'green' };
    default:
      return { text: 'Image version unknown', color: 'grey' };
  }
}

export function GovCloudIntel({ govCloud, freshness }: GovCloudIntelProps) {
  const freshnessInfo = freshnessLabel(freshness);
  const slaDays = govCloud.slaDate ? dueDays(govCloud.slaDate) : null;
  const slaColor =
    slaDays === null ? 'grey' : slaDays < 0 ? 'red' : slaDays <= 7 ? 'orange' : 'blue';
  const slaText =
    slaDays === null
      ? null
      : slaDays < 0
        ? `FedRAMP SLA overdue ${Math.abs(slaDays)}d`
        : slaDays === 0
          ? 'FedRAMP SLA due today'
          : `FedRAMP SLA in ${slaDays}d`;

  const fixableRate =
    govCloud.fixableRate ??
    (govCloud.totalCves && govCloud.totalCves > 0 && govCloud.fixableCves !== null
      ? Math.round((govCloud.fixableCves / govCloud.totalCves) * 100)
      : null);

  const latestScan = freshness?.latestScan ?? null;
  const latestCiTotal = latestScan?.criticalImportantTotal ?? 0;
  const latestCiRemaining = latestScan?.criticalImportantRemaining ?? 0;
  const latestCiFixed = latestCiTotal - latestCiRemaining;
  const showLatestScan = Boolean(latestScan && freshness && freshness.status !== 'current');
  const latestLabel = showLatestScan
    ? latestCiTotal > 0
      ? `Upgrade fixes ${latestCiFixed}/${latestCiTotal} Crit+Imp${
          latestScan && latestScan.newCves > 0 ? ` · +${latestScan.newCves} new` : ''
        }`
      : `Latest: ${latestScan?.totalCves ?? 0} open CVEs${
          latestScan && latestScan.newCves > 0 ? ` · +${latestScan.newCves} new` : ''
        }`
    : null;
  const latestColor =
    latestCiTotal > 0
      ? latestCiRemaining === 0 && (latestScan?.newCves ?? 0) === 0
        ? 'green'
        : 'orange'
      : 'blue';

  const freshnessDetails = (
    <div className="app-govcloud-tooltip">
      {govCloud.image ? <div><strong>Ticket image:</strong> {govCloud.image}</div> : null}
      {freshness ? (
        <>
          <div>
            <strong>Ticket release:</strong> {freshness.ticketVersion ?? 'unknown'}
          </div>
          <div>
            <strong>Latest:</strong> {freshness.latestVersion ?? 'unknown'}
            {freshness.latestTag ? ` (${freshness.latestTag})` : ''}
          </div>
          <div>
            <strong>Ticket digest:</strong> <code>{shortDigest(freshness.ticketDigest)}</code>
          </div>
          <div>
            <strong>Latest digest:</strong> <code>{shortDigest(freshness.latestDigest)}</code>
          </div>
          <div>
            <strong>Source:</strong> {freshness.source}
            {freshness.checkedAt ? ` · checked ${formatDateTime(freshness.checkedAt)}` : ''}
          </div>
          {freshness.detail ? <div><strong>Detail:</strong> {freshness.detail}</div> : null}
        </>
      ) : (
        <div>No freshness data has been collected for this image yet.</div>
      )}
    </div>
  );

  return (
    <div className="app-govcloud-intel">
      <Tooltip content={freshnessDetails}>
        <Label isCompact variant="outline" color={freshnessInfo.color}>
          {freshnessInfo.text}
        </Label>
      </Tooltip>

      {latestLabel && latestScan ? (
        <Tooltip
          content={
            <div className="app-govcloud-tooltip">
              <div>
                <strong>Latest image:</strong> {freshness?.latestVersion ?? '—'}
                {freshness?.latestTag ? ` (${freshness.latestTag})` : ''}
              </div>
              <div>
                <strong>Catalog advisories:</strong> {latestScan.totalCves} unique CVEs
              </div>
              <div>
                Critical: {latestScan.bySeverity.Critical ?? 0} · Important:{' '}
                {latestScan.bySeverity.Important ?? 0} · Moderate:{' '}
                {latestScan.bySeverity.Moderate ?? 0} · Low: {latestScan.bySeverity.Low ?? 0}
              </div>
              <div>
                <strong>Ticket CVEs no longer listed:</strong>{' '}
                {`${latestScan.ticketCvesFixed}/${latestScan.ticketCves}`}
              </div>
              <div>
                <strong>Ticket Crit+Imp remaining:</strong>{' '}
                {latestScan.criticalImportantRemaining}/{latestScan.criticalImportantTotal}
              </div>
              <div>
                <strong>New CVEs in latest:</strong> {latestScan.newCves}
              </div>
              <div>
                <em>
                  Red Hat catalog advisories (amd64). Not a full scanner; no-fix CVEs may not be
                  listed.
                </em>
              </div>
            </div>
          }
        >
          <Label isCompact variant="outline" color={latestColor}>
            {latestLabel}
          </Label>
        </Tooltip>
      ) : null}

      {slaText ? (
        <Tooltip
          content={
            <div className="app-govcloud-tooltip">
              <div><strong>Scan:</strong> {govCloud.scanDate ?? '—'}</div>
              <div><strong>FedRAMP SLA:</strong> {govCloud.slaDate ?? '—'} (30 days after scan)</div>
            </div>
          }
        >
          <Label isCompact variant="outline" color={slaColor}>
            {slaText}
          </Label>
        </Tooltip>
      ) : null}

      {govCloud.totalCves !== null && govCloud.fixableCves !== null ? (
        <Tooltip
          content={
            <div className="app-govcloud-tooltip">
              <div>
                <strong>{govCloud.fixableCves}</strong> of <strong>{govCloud.totalCves}</strong>{' '}
                CVEs have fixes available
                {fixableRate !== null ? ` (${fixableRate}%)` : ''}.
              </div>
              {govCloud.totalCves - govCloud.fixableCves > 0 ? (
                <div>{govCloud.totalCves - govCloud.fixableCves} have no fix available.</div>
              ) : null}
              <div>
                Critical: {govCloud.criticalCves ?? '—'} · Important:{' '}
                {govCloud.importantCves ?? '—'} · Moderate: {govCloud.moderateCves ?? '—'} ·
                Unknown: {govCloud.unknownCves ?? '—'}
              </div>
              <div>
                <em>
                  Scanner snapshot from the ticket for the pinned image; it does not describe the
                  latest image.
                </em>
              </div>
            </div>
          }
        >
          <Label isCompact variant="outline" color={fixableRate === 0 ? 'green' : 'yellow'}>
            {`Ticket scan${govCloud.scanDate ? ` ${govCloud.scanDate}` : ''}: ${govCloud.fixableCves}/${govCloud.totalCves} fixable${
              fixableRate !== null ? ` (${fixableRate}%)` : ''
            }`}
          </Label>
        </Tooltip>
      ) : null}
    </div>
  );
}
