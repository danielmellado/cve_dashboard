import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Content,
  EmptyState,
  EmptyStateBody,
  Flex,
  FlexItem,
  FormSelect,
  FormSelectOption,
  Gallery,
  Label,
  MenuToggle,
  PageSection,
  Progress,
  Select,
  SelectGroup,
  SelectList,
  SelectOption,
  Spinner,
  Stack,
  Switch,
  Tooltip,
} from '@patternfly/react-core';
import { SyncIcon } from '@patternfly/react-icons';

import type { IssueSummary, MetaResponse } from '../../shared/types';
import type { Route } from '../hooks/useHashRoute';
import { useDashboard } from '../hooks/useDashboard';
import {
  dueBucket,
  dueBucketColor,
  formatClock,
  formatDateTime,
  severityColor,
} from '../format';
import { IssueTable } from '../components/IssueTable';
import { ServerAlerts } from '../components/ServerAlerts';
import { StatCard } from '../components/StatCard';

const AUTO_REFRESH_MS = 60_000;

export interface DashboardPageProps {
  meta: MetaResponse | null;
  onNavigate: (route: Route) => void;
}

type IssueFilter =
  | { kind: 'open' }
  | { kind: 'unassigned' }
  | { kind: 'overdue' }
  | { kind: 'dueSoon' }
  | { kind: 'done' }
  | { kind: 'severity'; value: string }
  | { kind: 'dueBucket'; value: string }
  | { kind: 'status'; value: string };

function filterKey(filter: IssueFilter): string {
  return 'value' in filter ? `${filter.kind}:${filter.value}` : filter.kind;
}

function filterLabel(filter: IssueFilter): string {
  switch (filter.kind) {
    case 'open':
      return 'Open';
    case 'unassigned':
      return 'Unassigned';
    case 'overdue':
      return 'Overdue';
    case 'dueSoon':
      return 'Due next 7 days';
    case 'done':
      return 'Done';
    case 'severity':
      return `Severity: ${filter.value}`;
    case 'dueBucket':
      return `Due: ${filter.value}`;
    case 'status':
      return `Status: ${filter.value}`;
    default:
      return 'Filter';
  }
}

function matchesFilter(issue: IssueSummary, filter: IssueFilter): boolean {
  switch (filter.kind) {
    case 'open':
      return issue.statusCategory !== 'done';
    case 'unassigned':
      return !issue.assignee;
    case 'overdue':
      return dueBucket(issue.dueDate) === 'Overdue';
    case 'dueSoon': {
      const bucket = dueBucket(issue.dueDate);
      return bucket === 'Today' || bucket === 'Next 7 days';
    }
    case 'done':
      return issue.statusCategory === 'done';
    case 'severity':
      return issue.severity === filter.value;
    case 'dueBucket':
      return dueBucket(issue.dueDate) === filter.value;
    case 'status':
      return issue.status === filter.value;
    default:
      return true;
  }
}

export function DashboardPage({ meta, onNavigate }: DashboardPageProps) {
  const dashboardId = meta?.dashboardId ?? '';
  const [components, setComponents] = useState<string[]>(meta?.components ?? []);
  const [projects, setProjects] = useState<string[]>(meta?.projects ?? []);
  const [version, setVersion] = useState('');
  const [componentMenuOpen, setComponentMenuOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const { data, error, loading, refreshing, refresh } = useDashboard(
    dashboardId,
    components,
    projects,
    version,
  );
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [issueFilters, setIssueFilters] = useState<IssueFilter[]>([]);

  const availableComponentGroups = data?.filters?.availableComponentGroups ?? [];
  const componentToggleLabel =
    components.length === 0
      ? 'All components'
      : components.length === 1
        ? components[0]
        : `${components.length} components`;

  const availableProjects = data?.filters?.availableProjects ?? [];
  const projectNameByKey = new Map(availableProjects.map((project) => [project.key, project.name]));
  const projectLabel = (key: string): string => {
    const name = projectNameByKey.get(key) ?? meta?.projectNames?.[key];
    return name ? `${key} — ${name}` : key;
  };
  const projectOptions = meta?.projectOptions ?? [];
  const projectToggleLabel =
    projects.length === 0
      ? 'All projects'
      : projects.length === 1
        ? projects[0]
        : `${projects.length} projects`;

  const availableVersions = data?.filters?.availableVersions ?? [];
  const versionOptions =
    version && !availableVersions.includes(version)
      ? [...availableVersions, version].sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true }),
        )
      : availableVersions;
  const versionApplies =
    projects.length === 0 ||
    projects.some((project) => project.toUpperCase() === 'OCPBUGS');

  useEffect(() => {
    if (!versionApplies && version) {
      setVersion('');
    }
  }, [versionApplies, version]);

  useEffect(() => {
    // A new server-side filter set invalidates the local table filters.
    setIssueFilters([]);
  }, [projects, components, version]);

  useEffect(() => {
    if (!autoRefresh) {
      return;
    }
    const timer = window.setInterval(() => {
      void refresh();
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, refresh]);

  const stats = data?.stats;
  const doneCount = stats?.byStatusCategory.find((entry) => entry.name === 'done')?.count ?? 0;
  const openCount = stats ? stats.total - doneCount : 0;
  const maxSeverity = stats?.bySeverity.reduce((max, entry) => Math.max(max, entry.count), 0) ?? 0;
  const maxDue = stats?.byDueBucket.reduce((max, entry) => Math.max(max, entry.count), 0) ?? 0;

  const activeFilterKeys = new Set(issueFilters.map(filterKey));
  const filteredIssues = useMemo(() => {
    const issues = data?.issues ?? [];
    return issueFilters.length > 0
      ? issues.filter((issue) => issueFilters.every((filter) => matchesFilter(issue, filter)))
      : issues;
  }, [data?.issues, issueFilters]);

  const toggleFilter = (filter: IssueFilter) => {
    const key = filterKey(filter);
    setIssueFilters((current) =>
      current.some((entry) => filterKey(entry) === key)
        ? current.filter((entry) => filterKey(entry) !== key)
        : [...current, filter],
    );
  };

  const removeFilter = (filter: IssueFilter) => {
    const key = filterKey(filter);
    setIssueFilters((current) => current.filter((entry) => filterKey(entry) !== key));
  };

  const clearFilters = () => setIssueFilters([]);

  const handleFilterKey = (event: KeyboardEvent<HTMLElement>, action: () => void) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      action();
    }
  };

  return (
    <>
      <PageSection>
        <Flex
          justifyContent={{ default: 'justifyContentSpaceBetween' }}
          alignItems={{ default: 'alignItemsFlexStart' }}
          spaceItems={{ default: 'spaceItemsLg' }}
        >
          <FlexItem flex={{ default: 'flex_1' }}>
            <Content component="h1">
              {data?.dashboard.name ?? `Red Hat Jira dashboard ${dashboardId}`}
            </Content>
            <Content component="p">
              {data?.dashboard.description ??
                `Native PatternFly view of dashboard ${dashboardId}. Data is read from the Jira REST API by the server; the token never reaches the browser.`}
            </Content>
            <Flex
              className="app-meta-row"
              spaceItems={{ default: 'spaceItemsSm' }}
              alignItems={{ default: 'alignItemsCenter' }}
            >
              <FlexItem>
                <Label isCompact color="blue">
                  Dashboard {dashboardId}
                </Label>
              </FlexItem>
              {data?.jira.user ? (
                <FlexItem>
                  <Label isCompact color="grey">
                    {data.jira.user.displayName}
                  </Label>
                </FlexItem>
              ) : null}
              {data ? (
                <FlexItem>
                  <Tooltip content={formatDateTime(data.fetchedAt)}>
                    <Label isCompact color="grey">
                      Synced {formatClock(data.fetchedAt)}
                    </Label>
                  </Tooltip>
                </FlexItem>
              ) : null}
              {data ? (
                <FlexItem>
                  <Label isCompact variant="outline" color="purple">
                    {data.jira.authMode === 'basic'
                      ? 'Basic auth'
                      : data.jira.authMode === 'bearer'
                        ? 'Bearer token'
                        : 'No credentials'}
                  </Label>
                </FlexItem>
              ) : null}
            </Flex>
          </FlexItem>
          <FlexItem>
            <Flex spaceItems={{ default: 'spaceItemsMd' }} alignItems={{ default: 'alignItemsCenter' }}>
              <FlexItem>
                <Switch
                  id="dashboard-auto-refresh"
                  label="Auto-refresh"
                  aria-label="Auto-refresh the dashboard every 60 seconds"
                  isChecked={autoRefresh}
                  onChange={(_event, checked) => setAutoRefresh(checked)}
                />
              </FlexItem>
              <FlexItem>
                <Button
                  variant="secondary"
                  icon={<SyncIcon />}
                  onClick={() => void refresh()}
                  isLoading={refreshing}
                  isDisabled={loading}
                >
                  Refresh
                </Button>
              </FlexItem>
            </Flex>
          </FlexItem>
        </Flex>
      </PageSection>

      <PageSection>
        <Stack hasGutter>
          <ServerAlerts
            error={error}
            warnings={data?.warnings ?? []}
            hasToken={meta?.hasToken ?? true}
            onRetry={() => void refresh()}
          />

          <Card>
            <CardBody>
              <Flex
                spaceItems={{ default: 'spaceItemsSm' }}
                alignItems={{ default: 'alignItemsCenter' }}
              >
                <FlexItem>
                  <Content component="p">
                    <strong>Projects</strong>
                  </Content>
                </FlexItem>
                <FlexItem>
                  <Select
                    role="menu"
                    isOpen={projectMenuOpen}
                    selected={projects}
                    onSelect={(_event, value) => {
                      const selected = String(value);
                      setProjects((previous) =>
                        previous.includes(selected)
                          ? previous.filter((entry) => entry !== selected)
                          : [...previous, selected],
                      );
                      // Component options are derived from the selected projects.
                      setComponents([]);
                      setComponentMenuOpen(false);
                    }}
                    onOpenChange={(isOpen) => setProjectMenuOpen(isOpen)}
                    isScrollable
                    maxMenuHeight="18rem"
                    toggle={(toggleRef) => (
                      <MenuToggle
                        ref={toggleRef}
                        onClick={() => setProjectMenuOpen((open) => !open)}
                        isExpanded={projectMenuOpen}
                        className="app-project-toggle"
                      >
                        {projectToggleLabel}
                      </MenuToggle>
                    )}
                  >
                    <SelectList>
                      {projectOptions.length === 0 ? (
                        <SelectOption isDisabled value="__none">
                          No projects loaded
                        </SelectOption>
                      ) : (
                        projectOptions.map((option) => (
                          <SelectOption
                            key={option}
                            value={option}
                            hasCheckbox
                            isSelected={projects.includes(option)}
                          >
                            {projectLabel(option)}
                          </SelectOption>
                        ))
                      )}
                    </SelectList>
                  </Select>
                </FlexItem>
                {projects.length > 0 ? (
                  <FlexItem>
                    <Button
                      variant="link"
                      onClick={() => {
                        setProjects([]);
                        setComponents([]);
                      }}
                    >
                      Clear
                    </Button>
                  </FlexItem>
                ) : null}
              </Flex>

              <Flex
                className="app-filter-row"
                spaceItems={{ default: 'spaceItemsSm' }}
                alignItems={{ default: 'alignItemsCenter' }}
              >
                <FlexItem>
                  <Content component="p">
                    <strong>Components</strong>
                  </Content>
                </FlexItem>
                <FlexItem>
                  <Select
                    role="menu"
                    isOpen={componentMenuOpen}
                    selected={components}
                    onSelect={(_event, value) => {
                      const selected = String(value);
                      setComponents((previous) =>
                        previous.includes(selected)
                          ? previous.filter((entry) => entry !== selected)
                          : [...previous, selected],
                      );
                    }}
                    onOpenChange={(isOpen) => setComponentMenuOpen(isOpen)}
                    isScrollable
                    maxMenuHeight="18rem"
                    toggle={(toggleRef) => (
                      <MenuToggle
                        ref={toggleRef}
                        onClick={() => setComponentMenuOpen((open) => !open)}
                        isExpanded={componentMenuOpen}
                        className="app-component-toggle"
                      >
                        {componentToggleLabel}
                      </MenuToggle>
                    )}
                  >
                    <SelectList>
                      {availableComponentGroups.length === 0 ? (
                        <SelectOption isDisabled value="__none">
                          No components loaded
                        </SelectOption>
                      ) : (
                        availableComponentGroups.map((group) => (
                          <SelectGroup key={group.project} label={group.project}>
                            {group.components.map((component) => (
                              <SelectOption
                                key={`${group.project}:${component}`}
                                value={component}
                                hasCheckbox
                                isSelected={components.includes(component)}
                              >
                                {component}
                              </SelectOption>
                            ))}
                          </SelectGroup>
                        ))
                      )}
                    </SelectList>
                  </Select>
                </FlexItem>
                {components.length > 0 ? (
                  <FlexItem>
                    <Button variant="link" onClick={() => setComponents([])}>
                      Clear
                    </Button>
                  </FlexItem>
                ) : null}
              </Flex>

              <Flex
                className="app-filter-row"
                spaceItems={{ default: 'spaceItemsSm' }}
                alignItems={{ default: 'alignItemsCenter' }}
              >
                <FlexItem>
                  <Content component="p">
                    <strong>OpenShift version (OCPBUGS)</strong>
                  </Content>
                </FlexItem>
                <FlexItem>
                  <FormSelect
                    id="dashboard-openshift-version"
                    aria-label="Filter OCPBUGS issues by OpenShift version"
                    value={version}
                    onChange={(_event, value) => setVersion(value)}
                    className="app-version-select"
                    isDisabled={!versionApplies}
                  >
                    <FormSelectOption value="" label="All versions" />
                    {versionOptions.map((option) => (
                      <FormSelectOption
                        key={option}
                        value={option}
                        label={`OpenShift ${option}`}
                      />
                    ))}
                  </FormSelect>
                </FlexItem>
                {version ? (
                  <FlexItem>
                    <Button variant="link" onClick={() => setVersion('')}>
                      Clear
                    </Button>
                  </FlexItem>
                ) : null}
              </Flex>

              <Content component="small" className="app-muted">
                Projects set the JQL scope. Components are grouped by project and update when the
                project selection changes. OpenShift version applies only to OCPBUGS. Issues
                without a detected version keep their place but hide the version label.
                {data?.filters?.jql ? (
                  <>
                    {' '}Base query: <code>{data.filters.jql}</code>
                  </>
                ) : null}
              </Content>
            </CardBody>
          </Card>


          {loading ? (
            <EmptyState variant="sm" icon={Spinner} titleText="Loading dashboard from Jira">
              <EmptyStateBody>
                Fetching dashboard {dashboardId} and matching issues…
              </EmptyStateBody>
            </EmptyState>
          ) : null}

          {!loading && !data ? (
            <EmptyState variant="sm" status="danger" titleText="Dashboard unavailable">
              <EmptyStateBody>
                Nothing could be loaded from Jira yet. Fix the problem above, then retry.
              </EmptyStateBody>
              <Button variant="primary" onClick={() => void refresh()}>
                Retry
              </Button>
            </EmptyState>
          ) : null}

          {data && stats ? (
            <>
              <Gallery hasGutter minWidths={{ default: '170px' }}>
                <StatCard
                  label="Issues loaded"
                  value={stats.total}
                  hint={
                    data.filters.projects.length === 0
                      ? 'All projects'
                      : `${data.filters.projects.length} project${
                          data.filters.projects.length === 1 ? '' : 's'
                        } selected`
                  }
                />
                <StatCard
                  label="Open"
                  value={openCount}
                  tone="warning"
                  onClick={() => toggleFilter({ kind: 'open' })}
                  isActive={activeFilterKeys.has('open')}
                />
                <StatCard
                  label="Unassigned"
                  value={stats.unassigned}
                  tone={stats.unassigned > 0 ? 'danger' : 'success'}
                  onClick={() => toggleFilter({ kind: 'unassigned' })}
                  isActive={activeFilterKeys.has('unassigned')}
                />
                <StatCard
                  label="Overdue"
                  value={stats.overdue}
                  tone={stats.overdue > 0 ? 'danger' : 'success'}
                  onClick={() => toggleFilter({ kind: 'overdue' })}
                  isActive={activeFilterKeys.has('overdue')}
                />
                <StatCard
                  label="Due next 7 days"
                  value={stats.dueSoon}
                  tone={stats.dueSoon > 0 ? 'warning' : 'success'}
                  onClick={() => toggleFilter({ kind: 'dueSoon' })}
                  isActive={activeFilterKeys.has('dueSoon')}
                />
                <StatCard
                  label="Done"
                  value={doneCount}
                  tone="success"
                  onClick={() => toggleFilter({ kind: 'done' })}
                  isActive={activeFilterKeys.has('done')}
                />
              </Gallery>

              <Gallery hasGutter minWidths={{ default: '320px' }}>
                <Card>
                  <CardHeader>
                    <CardTitle>Severity breakdown</CardTitle>
                  </CardHeader>
                  <CardBody>
                    {stats.bySeverity.length === 0 ? (
                      <Content component="p" className="app-muted">
                        No severity data in the loaded issues.
                      </Content>
                    ) : (
                      <div className="app-breakdown">
                        {stats.bySeverity.map((entry) => {
                          const key = filterKey({ kind: 'severity', value: entry.name });
                          const active = activeFilterKeys.has(key);
                          return (
                            <div
                              className={`app-breakdown__row app-breakdown__row--interactive${
                                active ? ' is-active' : ''
                              }`}
                              key={entry.name}
                              role="button"
                              tabIndex={0}
                              onClick={() => toggleFilter({ kind: 'severity', value: entry.name })}
                              onKeyDown={(event) =>
                                handleFilterKey(event, () =>
                                  toggleFilter({ kind: 'severity', value: entry.name }),
                                )
                              }
                              aria-pressed={active}
                            >
                              <Label isCompact variant="outline" color={severityColor(entry.name)}>
                                {entry.name}
                              </Label>
                              <Progress
                                aria-label={`${entry.name}: ${entry.count} issues`}
                                value={maxSeverity === 0 ? 0 : Math.round((entry.count / maxSeverity) * 100)}
                                size="sm"
                                measureLocation="none"
                              />
                              <span className="app-breakdown__count">{entry.count}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <Content component="small" className="app-muted">
                      Red Hat Severity field; Jira Priority is not set on these Vulnerability issues.
                    </Content>
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Due date</CardTitle>
                  </CardHeader>
                  <CardBody>
                    {stats.byDueBucket.length === 0 ? (
                      <Content component="p" className="app-muted">
                        No due-date data in the loaded issues.
                      </Content>
                    ) : (
                      <div className="app-breakdown">
                        {stats.byDueBucket.map((entry) => {
                          const key = filterKey({ kind: 'dueBucket', value: entry.name });
                          const active = activeFilterKeys.has(key);
                          return (
                            <div
                              className={`app-breakdown__row app-breakdown__row--interactive${
                                active ? ' is-active' : ''
                              }`}
                              key={entry.name}
                              role="button"
                              tabIndex={0}
                              onClick={() => toggleFilter({ kind: 'dueBucket', value: entry.name })}
                              onKeyDown={(event) =>
                                handleFilterKey(event, () =>
                                  toggleFilter({ kind: 'dueBucket', value: entry.name }),
                                )
                              }
                              aria-pressed={active}
                            >
                              <Label isCompact variant="outline" color={dueBucketColor(entry.name)}>
                                {entry.name}
                              </Label>
                              <Progress
                                aria-label={`${entry.name}: ${entry.count} issues`}
                                value={maxDue === 0 ? 0 : Math.round((entry.count / maxDue) * 100)}
                                size="sm"
                                measureLocation="none"
                              />
                              <span className="app-breakdown__count">{entry.count}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <Content component="small" className="app-muted">
                      Based on the Jira Due date field.
                    </Content>
                  </CardBody>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Status</CardTitle>
                  </CardHeader>
                  <CardBody>
                    {stats.byStatus.length === 0 ? (
                      <Content component="p" className="app-muted">
                        No status data in the loaded issues.
                      </Content>
                    ) : (
                      <div className="app-chip-row">
                        {stats.byStatus.map((entry) => {
                          const key = filterKey({ kind: 'status', value: entry.name });
                          const active = activeFilterKeys.has(key);
                          return (
                            <button
                              key={entry.name}
                              type="button"
                              className={`app-chip-button${active ? ' is-active' : ''}`}
                              onClick={() => toggleFilter({ kind: 'status', value: entry.name })}
                              aria-pressed={active}
                            >
                              <Label isCompact color="blue">
                                {entry.name} · {entry.count}
                              </Label>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <Content component="small" className="app-muted">
                      Aggregate of the {stats.total} issues currently loaded from the dashboard.
                    </Content>
                  </CardBody>
                </Card>
              </Gallery>

              <Card>
                <CardHeader
                  actions={{
                    actions: (
                      <Button variant="link" isInline onClick={() => onNavigate('issues')}>
                        Open JQL workbench
                      </Button>
                    ),
                  }}
                >
                  <CardTitle>Issues</CardTitle>
                </CardHeader>
                <CardBody>
                  {data.issues.length === 0 ? (
                    <Content component="p" className="app-muted">
                      No issues matched the active dashboard filters.
                    </Content>
                  ) : (
                    <>
                      {issueFilters.length > 0 ? (
                        <div className="app-active-filter app-chip-row">
                          {issueFilters.map((filter) => (
                            <Label
                              key={filterKey(filter)}
                              isCompact
                              color="blue"
                              onClose={() => removeFilter(filter)}
                              closeBtnAriaLabel={`Remove ${filterLabel(filter)} filter`}
                            >
                              {filterLabel(filter)}
                            </Label>
                          ))}
                          <Button variant="link" isInline onClick={clearFilters}>
                            Clear all
                          </Button>
                          <Content component="small" className="app-muted">
                            All conditions must match · Showing {filteredIssues.length} of{' '}
                            {data.issues.length}
                          </Content>
                        </div>
                      ) : null}
                      {filteredIssues.length > 0 ? (
                        <>
                          <IssueTable
                            issues={filteredIssues}
                            ariaLabel="Issues matching the active dashboard filters"
                            deepScanEnabled={meta?.deepScanEnabled ?? false}
                          />
                          <Content component="small" className="app-muted app-table-hint">
                            Click a column header to sort the {filteredIssues.length} issues. Due date
                            is the default.
                          </Content>
                        </>
                      ) : (
                        <EmptyState variant="xs" titleText="No issues match these filters">
                          <EmptyStateBody>
                            {issueFilters.length > 0
                              ? `${issueFilters.map(filterLabel).join(' + ')} matched no issues.`
                              : 'No issues matched.'}
                          </EmptyStateBody>
                          <Button variant="link" onClick={clearFilters}>
                            Clear filters
                          </Button>
                        </EmptyState>
                      )}
                    </>
                  )}
                </CardBody>
              </Card>
            </>
          ) : null}
        </Stack>
      </PageSection>
    </>
  );
}
