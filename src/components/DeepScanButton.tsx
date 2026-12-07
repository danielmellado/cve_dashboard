import { useEffect, useRef, useState } from 'react';
import {
  Button,
  Content,
  Flex,
  FlexItem,
  FormSelect,
  FormSelectOption,
  Label,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Spinner,
  Tooltip,
} from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';

import type {
  DeepScanBaseImage,
  DeepScanCve,
  DeepScanJob,
  IssueSummary,
} from '../../shared/types';
import { fetchDeepScanJob, startDeepScan } from '../api';
import { formatDateTime, severityColor } from '../format';

const MAX_ROWS = 500;
type FindingFilter = 'open' | 'all' | 'fixed' | 'new' | 'unchanged';
type TicketFilter = 'all' | 'fixed' | 'remaining' | 'not-found';
type ScanView = 'ticket' | 'findings';

const findingColor: Record<'fixed' | 'new' | 'unchanged', 'green' | 'red' | 'grey'> = {
  fixed: 'green',
  new: 'red',
  unchanged: 'grey',
};

const ticketColor: Record<'fixed' | 'remaining' | 'not-found', 'green' | 'red' | 'grey'> = {
  fixed: 'green',
  remaining: 'red',
  'not-found': 'grey',
};

function shortImage(ref: string): string {
  return ref
    .replace(/^registry\.redhat\.io\//, '')
    .replace(/@sha256:([a-f0-9]{8})[a-f0-9]+$/i, '@sha256:$1');
}

function shortBase(info: DeepScanBaseImage | null): string {
  if (!info) {
    return 'unknown base';
  }
  return info.version
    ? `${info.name} ${info.version}`
    : info.reference.replace(/^registry\.access\.redhat\.com\//, '');
}

function versionText(cve: DeepScanCve): string {
  if (cve.status === 'fixed') {
    return `${cve.oldVersion ?? '—'}${cve.fixedVersion ? ` → ${cve.fixedVersion}` : ''}`;
  }
  if (cve.status === 'new') {
    return cve.newVersion ?? '—';
  }
  return `${cve.oldVersion ?? '—'} → ${cve.newVersion ?? '—'}`;
}

export interface DeepScanButtonProps {
  issue: IssueSummary;
}

export function DeepScanButton({ issue }: DeepScanButtonProps) {
  const [job, setJob] = useState<DeepScanJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [view, setView] = useState<ScanView>('ticket');
  const [ticketFilter, setTicketFilter] = useState<TicketFilter>('all');
  const [findingFilter, setFindingFilter] = useState<FindingFilter>('open');
  const pollRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollRef.current !== null) {
        window.clearTimeout(pollRef.current);
      }
    };
  }, []);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
  };

  const poll = (jobId: string) => {
    stopPolling();
    const tick = async () => {
      try {
        const next = await fetchDeepScanJob(jobId);
        if (!mountedRef.current) {
          return;
        }
        setJob(next);
        if (next.status === 'queued' || next.status === 'running') {
          pollRef.current = window.setTimeout(() => void tick(), 2500);
        }
      } catch (caught) {
        if (mountedRef.current) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      }
    };
    pollRef.current = window.setTimeout(() => void tick(), 1000);
  };

  const start = async (refresh = false) => {
    if (starting) {
      return;
    }
    stopPolling();
    setStarting(true);
    setError(null);
    try {
      const next = await startDeepScan(issue.key, refresh);
      if (!mountedRef.current) {
        return;
      }
      setJob(next);
      if (next.status === 'queued' || next.status === 'running') {
        poll(next.id);
      }
    } catch (caught) {
      if (mountedRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (mountedRef.current) {
        setStarting(false);
      }
    }
  };

  if (
    !issue.govCloud?.image ||
    (!issue.imageFreshness?.latestTag && !issue.imageFreshness?.latestDigest)
  ) {
    return null;
  }

  if (!job) {
    return (
      <div className="app-deep-scan">
        <Tooltip content="Run a real rpmdb + Go CVE diff between the ticket image and the latest image. Results are cached.">
          <Button variant="link" isInline onClick={() => void start(false)} isLoading={starting}>
            Deep scan
          </Button>
        </Tooltip>
        {error ? (
          <>
            <Tooltip content={error}>
              <Label isCompact color="red">
                Deep scan failed
              </Label>
            </Tooltip>
            <Button variant="link" isInline onClick={() => void start(true)}>
              Retry
            </Button>
          </>
        ) : null}
      </div>
    );
  }

  if (job.status === 'queued' || job.status === 'running') {
    return (
      <Flex
        className="app-deep-scan"
        spaceItems={{ default: 'spaceItemsXs' }}
        alignItems={{ default: 'alignItemsCenter' }}
      >
        <FlexItem>
          <Spinner size="sm" aria-label="Deep scan running" />
        </FlexItem>
        <FlexItem>
          <Content component="small" className="app-muted">
            Deep scan {job.status}…
          </Content>
        </FlexItem>
      </Flex>
    );
  }

  if (job.status === 'error' || !job.result) {
    return (
      <div className="app-deep-scan">
        <Tooltip content={job.error ?? 'Deep scan failed'}>
          <Label isCompact color="red">
            Deep scan failed
          </Label>
        </Tooltip>
        <Button variant="link" isInline onClick={() => void start(true)}>
          Retry
        </Button>
      </div>
    );
  }

  const result = job.result;
  const summary = result.summary;
  const ticketSummary = result.ticketSummary;
  const ticketCves = result.ticketCves;
  const baseNew = result.baseImage?.new ?? null;
  const baseOld = result.baseImage?.old ?? null;
  const baseReference = baseNew?.reference ?? baseOld?.reference ?? null;
  const baseChain = baseNew?.chain ?? baseOld?.chain ?? [];
  const productName = issue.govCloud?.repository?.split('/').pop() ?? 'image';
  const oldProduct = `${productName} ${issue.govCloud?.releaseVersion ?? shortImage(result.oldImage)}`;
  const newProduct = `${productName} ${issue.imageFreshness?.latestVersion ?? shortImage(result.newImage)}`;
  const productFor = (status: 'fixed' | 'new' | 'unchanged'): string =>
    status === 'fixed' ? oldProduct : newProduct;
  const originFor = (finding: DeepScanCve): string =>
    finding.fromBaseImage
      ? shortBase(finding.status === 'fixed' ? baseOld : baseNew)
      : productFor(finding.status);
  const ticketNewOnly = ticketCves.filter((cve) => !cve.inOldImage && cve.inLatestImage).length;
  const newInLatest = Math.max(0, summary.new - ticketNewOnly);
  const findingsByCve = new Map<string, DeepScanCve[]>();
  for (const finding of result.cves) {
    const list = findingsByCve.get(finding.cveId) ?? [];
    list.push(finding);
    findingsByCve.set(finding.cveId, list);
  }
  const findingCount = (status: 'fixed' | 'new' | 'unchanged'): number =>
    result.cves.filter((cve) => cve.status === status).length;
  const filteredFindings =
    findingFilter === 'all'
      ? result.cves
      : findingFilter === 'open'
        ? result.cves.filter((cve) => cve.status !== 'fixed')
        : result.cves.filter((cve) => cve.status === findingFilter);
  const visibleFindings = filteredFindings.slice(0, MAX_ROWS);
  const filteredTicketCves =
    ticketFilter === 'all'
      ? ticketCves
      : ticketCves.filter((cve) => cve.status === ticketFilter);

  return (
    <>
      <Tooltip
        content={`Ticket CVEs: ${ticketSummary.fixed}/${ticketSummary.total} fixed, ${ticketSummary.remaining} remaining (${ticketSummary.remainingActionable} actionable, ${ticketSummary.remainingBaseImage} in the latest base image${baseReference ? ` ${baseReference}` : ''}), ${ticketSummary.notFound} not found in the image scans. Critical/Important: ${ticketSummary.criticalImportantFixed}/${ticketSummary.criticalImportantTotal} fixed, ${ticketSummary.criticalImportantRemaining} remaining (${ticketSummary.criticalImportantRemainingBaseImage} in the latest base image, ${ticketSummary.criticalImportantRemainingActionable} actionable). New CVEs in latest not in ticket: ${newInLatest}.`}
      >
        <Flex
          className="app-deep-scan"
          spaceItems={{ default: 'spaceItemsXs' }}
          alignItems={{ default: 'alignItemsCenter' }}
        >
          <FlexItem>
            <Label isCompact color={ticketSummary.remaining === 0 ? 'green' : 'orange'}>
              Ticket fixed {ticketSummary.fixed}/{ticketSummary.total}
            </Label>
          </FlexItem>
          <FlexItem>
            <Label isCompact color={ticketSummary.remaining > 0 ? 'red' : 'green'}>
              Remaining {ticketSummary.remaining}
            </Label>
          </FlexItem>
          {ticketSummary.remainingBaseImage > 0 ? (
            <>
              <FlexItem>
                <Label isCompact color={ticketSummary.remainingActionable > 0 ? 'orange' : 'green'}>
                  Actionable {ticketSummary.remainingActionable}
                </Label>
              </FlexItem>
              <FlexItem>
                <Label isCompact color="blue">
                  Base image {ticketSummary.remainingBaseImage}
                </Label>
              </FlexItem>
            </>
          ) : null}
          <FlexItem>
            <Label
              isCompact
              color={ticketSummary.criticalImportantRemaining > 0 ? 'orange' : 'green'}
            >
              {`Crit+Imp ${ticketSummary.criticalImportantFixed}/${ticketSummary.criticalImportantTotal}`}
            </Label>
          </FlexItem>
          {newInLatest > 0 ? (
            <FlexItem>
              <Label isCompact color="orange">
                New in latest {newInLatest}
              </Label>
            </FlexItem>
          ) : null}
          <FlexItem>
            <Button variant="link" isInline onClick={() => setModalOpen(true)}>
              Details
            </Button>
          </FlexItem>
          <FlexItem>
            <Button variant="link" isInline onClick={() => void start(true)} isLoading={starting}>
              Rescan
            </Button>
          </FlexItem>
        </Flex>
      </Tooltip>

      <Modal
        variant="large"
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        aria-labelledby="deep-scan-title"
      >
        <ModalHeader
          title={`Deep scan — ${issue.key}`}
          labelId="deep-scan-title"
          description={`${result.oldImage} → ${result.newImage}`}
        />
        <ModalBody>
          <Content component="small" className="app-muted">
            Scanned {formatDateTime(result.scannedAt)}
          </Content>
          {baseOld || baseNew ? (
            <Content component="small" className="app-muted">
              {baseOld && baseNew && baseOld.reference !== baseNew.reference ? (
                <>
                  Base images: ticket {baseOld.reference} · latest {baseNew.reference}
                </>
              ) : (
                <>Base image: {(baseNew ?? baseOld)?.reference}</>
              )}
              {baseChain.length > 0 ? ` (build chain: ${baseChain.join(' → ')})` : ''}
            </Content>
          ) : null}

          <div className="app-deep-scan-filters">
            <FormSelect
              aria-label="Deep scan view"
              value={view}
              onChange={(_event, value) => setView(value as ScanView)}
              className="app-deep-scan-filter"
            >
              <FormSelectOption value="ticket" label={`Ticket CVEs (${ticketSummary.total})`} />
              <FormSelectOption value="findings" label={`Diff / findings (${result.cves.length})`} />
            </FormSelect>

            {view === 'ticket' ? (
              <FormSelect
                aria-label="Filter ticket CVEs"
                value={ticketFilter}
                onChange={(_event, value) => setTicketFilter(value as TicketFilter)}
                className="app-deep-scan-filter"
              >
                <FormSelectOption value="all" label={`All (${ticketSummary.total})`} />
                <FormSelectOption
                  value="remaining"
                  label={`Remaining (${ticketSummary.remaining})`}
                />
                <FormSelectOption value="fixed" label={`Fixed (${ticketSummary.fixed})`} />
                <FormSelectOption
                  value="not-found"
                  label={`Not found (${ticketSummary.notFound})`}
                />
              </FormSelect>
            ) : (
              <FormSelect
                aria-label="Filter deep scan findings"
                value={findingFilter}
                onChange={(_event, value) => setFindingFilter(value as FindingFilter)}
                className="app-deep-scan-filter"
              >
                <FormSelectOption
                  value="open"
                  label={`Open in latest (${findingCount('new') + findingCount('unchanged')})`}
                />
                <FormSelectOption
                  value="fixed"
                  label={`Fixed in latest (${findingCount('fixed')})`}
                />
                <FormSelectOption value="new" label={`New findings (${findingCount('new')})`} />
                <FormSelectOption
                  value="unchanged"
                  label={`Unchanged findings (${findingCount('unchanged')})`}
                />
                <FormSelectOption value="all" label={`All diff rows (${result.cves.length})`} />
              </FormSelect>
            )}
          </div>

          {view === 'ticket' ? (
            <>
              <Content component="small" className="app-muted">
                Ticket CVE list checked against the old and latest image scans. “Not found” means
                neither scan listed it. Each row is judged against the image that still carries it:
                the latest image for remaining CVEs, the ticket image for fixed ones. Fixed means
                the CVE was in the ticket image but is not in the latest image — it is not an open
                finding in the latest image. Source “Base image” means the package comes from that
                image’s base image; “Component” means the product image installs it on top of the
                base. RPM findings come from the image’s rpmdb (base OS plus image-installed
                packages); Go module findings come from the SBOM. Showing{' '}
                {filteredTicketCves.length} of {ticketCves.length} ticket CVEs.
              </Content>
              {filteredTicketCves.length === 0 ? (
                <Content component="p" className="app-muted">
                  No ticket CVEs match this filter.
                </Content>
              ) : (
                <div className="app-deep-scan-table">
                  <Table aria-label="Ticket CVE results" variant="compact" isStriped>
                    <Thead>
                      <Tr>
                        <Th width={15}>Status</Th>
                        <Th width={20}>CVE</Th>
                        <Th width={10}>Crit+Imp</Th>
                        <Th width={10}>Severity</Th>
                        <Th width={15}>Source</Th>
                        <Th width={25}>Package / scanner</Th>
                        <Th width={10}>Old</Th>
                        <Th width={10}>Latest</Th>
                      </Tr>
                    </Thead>
                    <Tbody>
                      {filteredTicketCves.map((cve) => {
                        const related = findingsByCve.get(cve.cveId) ?? [];
                        const rowBase = cve.status === 'fixed' ? baseOld : baseNew;
                        const rowProduct = cve.status === 'fixed' ? oldProduct : newProduct;
                        const packages = [
                          ...new Map(
                            related.map((finding) => [
                              `${finding.packageName}|${finding.scanner}`,
                              finding,
                            ]),
                          ).values(),
                        ];
                        return (
                          <Tr key={cve.cveId}>
                            <Td dataLabel="Status">
                              <Label isCompact color={ticketColor[cve.status]}>
                                {cve.status}
                              </Label>
                            </Td>
                            <Td dataLabel="CVE">
                              <Button
                                variant="link"
                                isInline
                                component="a"
                                href={`https://access.redhat.com/security/cve/${encodeURIComponent(cve.cveId)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {cve.cveId}
                              </Button>
                            </Td>
                            <Td dataLabel="Crit+Imp">
                              {cve.criticalImportant ? (
                                <Label isCompact color="orange">
                                  Crit+Imp
                                </Label>
                              ) : null}
                            </Td>
                            <Td dataLabel="Severity">
                              <Label isCompact variant="outline" color={severityColor(cve.severity)}>
                                {cve.severity}
                              </Label>
                            </Td>
                            <Td dataLabel="Source">
                              {cve.baseImageOnly ? (
                                <>
                                  <Tooltip
                                    content={`Shipped by the base image of the ${cve.status === 'fixed' ? 'ticket' : 'latest'} image${rowBase ? ` (${rowBase.reference})` : ''}. This is usually fixed by rebuilding on a newer base image, not in this component.`}
                                  >
                                    <span>
                                      <Label isCompact color="blue">
                                        Base image
                                      </Label>
                                    </span>
                                  </Tooltip>
                                  <div className="app-muted app-deep-scan-origin">
                                    {shortBase(rowBase)}
                                  </div>
                                </>
                              ) : cve.baseImage ? (
                                <>
                                  <Label isCompact variant="outline" color="blue">
                                    Partly base
                                  </Label>
                                  <div className="app-muted app-deep-scan-origin">
                                    {shortBase(rowBase)} + {rowProduct}
                                  </div>
                                </>
                              ) : (
                                <>
                                  <Tooltip
                                    content={`Installed by this image, not present in the base image${rowBase ? ` (${rowBase.reference})` : ''}.`}
                                  >
                                    <span className="app-muted">Component</span>
                                  </Tooltip>
                                  <div className="app-muted app-deep-scan-origin">{rowProduct}</div>
                                </>
                              )}
                            </Td>
                            <Td dataLabel="Package / scanner">
                              {packages.length > 0 ? (
                                <ul className="app-deep-scan-packages">
                                  {packages.map((finding) => (
                                    <li key={`${finding.packageName}|${finding.scanner}`}>
                                      {finding.packageName}{' '}
                                      <span className="app-muted">
                                        ({finding.scanner}
                                        {finding.scanner === 'RPM'
                                          ? ` · ${originFor(finding)}`
                                          : ''}
                                        )
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <span className="app-muted">—</span>
                              )}
                            </Td>
                            <Td dataLabel="Old image">{cve.inOldImage ? 'Yes' : 'No'}</Td>
                            <Td dataLabel="Latest image">{cve.inLatestImage ? 'Yes' : 'No'}</Td>
                          </Tr>
                        );
                      })}
                    </Tbody>
                  </Table>
                </div>
              )}
            </>
          ) : (
            <>
              <Content component="small" className="app-muted">
                Diff against the ticket image. Open in latest = new + unchanged (
                {summary.new + summary.unchanged} unique CVEs). Fixed rows exist only in the ticket
                image and are not findings in the latest image. Showing {visibleFindings.length} of{' '}
                {filteredFindings.length} findings
                {filteredFindings.length > MAX_ROWS ? ' — narrow the filter to see more' : ''}. Each
                row is a package/CVE finding.
              </Content>
              <div className="app-deep-scan-table">
                <Table aria-label="Deep scan findings" variant="compact" isStriped>
                  <Thead>
                    <Tr>
                      <Th width={10}>Status</Th>
                      <Th width={15}>CVE</Th>
                      <Th width={10}>Severity</Th>
                      <Th>Package</Th>
                      <Th width={20}>Origin</Th>
                      <Th width={25}>Version</Th>
                      <Th width={10}>Scanner</Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {visibleFindings.map((cve) => (
                      <Tr key={`${cve.scanner}:${cve.packageName}:${cve.cveId}:${cve.status}`}>
                        <Td dataLabel="Status">
                          <Label isCompact color={findingColor[cve.status]}>
                            {cve.status}
                          </Label>
                        </Td>
                        <Td dataLabel="CVE">
                          {cve.link ? (
                            <Button
                              variant="link"
                              isInline
                              component="a"
                              href={cve.link}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {cve.cveId}
                            </Button>
                          ) : (
                            cve.cveId
                          )}
                        </Td>
                        <Td dataLabel="Severity">
                          <Label isCompact variant="outline" color={severityColor(cve.severity)}>
                            {cve.severity}
                          </Label>
                        </Td>
                        <Td dataLabel="Package">{cve.packageName}</Td>
                        <Td dataLabel="Origin">
                          {cve.scanner === 'RPM'
                            ? originFor(cve)
                            : `SBOM · ${productFor(cve.status)}`}
                        </Td>
                        <Td dataLabel="Version">{versionText(cve)}</Td>
                        <Td dataLabel="Scanner">{cve.scanner}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </div>
            </>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setModalOpen(false)}>
            Close
          </Button>
        </ModalFooter>
      </Modal>
    </>
  );
}
