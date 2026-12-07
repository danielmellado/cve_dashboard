/**
 * Types shared by the Node BFF and the PatternFly frontend.
 * Nothing here is secret: this is the normalized shape the API returns.
 */

export type AuthMode = 'basic' | 'bearer' | 'none';

export interface JiraUser {
  displayName: string;
  emailAddress?: string;
  accountId?: string;
  avatarUrl?: string;
}

export interface IssueSummary {
  id: string;
  key: string;
  summary: string;
  url: string;
  status: string;
  statusCategory: string;
  priority: string | null;
  severity: string | null;
  dueDate: string | null;
  version: string | null;
  project: string | null;
  projectName: string | null;
  issueType: string;
  assignee: string | null;
  reporter: string | null;
  created: string | null;
  updated: string | null;
  resolution: string | null;
  labels: string[];
  components: string[];
  govCloud: GovCloudInfo | null;
  imageFreshness: ImageFreshness | null;
}

export interface GovCloudInfo {
  image: string | null;
  repository: string | null;
  digest: string | null;
  releaseVersion: string | null;
  scanDate: string | null;
  slaDate: string | null;
  totalCves: number | null;
  fixableCves: number | null;
  fixableRate: number | null;
  criticalCves: number | null;
  importantCves: number | null;
  moderateCves: number | null;
  unknownCves: number | null;
  cveIds: string[];
  criticalImportantCveIds: string[];
}

export type ImageFreshnessStatus = 'current' | 'outdated' | 'rebuild' | 'unknown';

export interface LatestImageScan {
  totalCves: number;
  bySeverity: Record<string, number>;
  ticketCves: number;
  ticketCvesFixed: number;
  ticketCvesRemaining: number;
  criticalImportantTotal: number;
  criticalImportantRemaining: number;
  newCves: number;
  source: 'catalog';
  latestDigest: string | null;
  imageId: string | null;
}

export interface ImageFreshness {
  status: ImageFreshnessStatus;
  source: 'catalog' | 'skopeo' | 'none';
  ticketVersion: string | null;
  latestVersion: string | null;
  latestTag: string | null;
  ticketDigest: string | null;
  latestDigest: string | null;
  checkedAt: string | null;
  detail?: string;
  latestScan?: LatestImageScan | null;
}

export type DeepScanStatus = 'queued' | 'running' | 'done' | 'error';

export interface DeepScanCve {
  cveId: string;
  severity: string;
  cvss3Score: number | null;
  scanner: string;
  packageName: string;
  oldVersion: string | null;
  newVersion: string | null;
  status: 'fixed' | 'new' | 'unchanged';
  link: string | null;
  summary: string | null;
  fixedVersion: string | null;
  /** True when the package is shipped by the base image of the relevant image. */
  fromBaseImage: boolean;
}

export interface DeepScanSummary {
  fixed: number;
  new: number;
  unchanged: number;
  byScanner: Record<string, { fixed: number; new: number; unchanged: number }>;
}

export type DeepScanTicketStatus = 'fixed' | 'remaining' | 'not-found';

export interface DeepScanTicketCve {
  cveId: string;
  severity: string;
  criticalImportant: boolean;
  inOldImage: boolean;
  inLatestImage: boolean;
  status: DeepScanTicketStatus;
  /** True when at least one package for this CVE comes from the base image. */
  baseImage: boolean;
  /** True when every package for this CVE comes from the base image. */
  baseImageOnly: boolean;
  /** Base image package names that carry this CVE. */
  baseImagePackages: string[];
}

export interface DeepScanTicketSummary {
  total: number;
  criticalImportantTotal: number;
  fixed: number;
  remaining: number;
  notFound: number;
  /** Remaining CVEs whose packages all come from the base image. */
  remainingBaseImage: number;
  /** Remaining CVEs with at least one non-base package. */
  remainingActionable: number;
  criticalImportantFixed: number;
  criticalImportantRemaining: number;
  criticalImportantRemainingBaseImage: number;
  criticalImportantRemainingActionable: number;
  criticalImportantNotFound: number;
  newCves: number;
}

export interface DeepScanBaseImage {
  reference: string;
  name: string;
  version: string | null;
  /** Build chain such as ["ubi9/ubi-minimal 9.8", "art-core/base-rhel9"]. */
  chain: string[];
  packageCount: number;
}

export interface DeepScanResult {
  oldImage: string;
  newImage: string;
  scannedAt: string;
  summary: DeepScanSummary;
  cves: DeepScanCve[];
  ticketSummary: DeepScanTicketSummary;
  ticketCves: DeepScanTicketCve[];
  baseImage: {
    old: DeepScanBaseImage | null;
    new: DeepScanBaseImage | null;
  };
}

export interface DeepScanJob {
  id: string;
  issueKey: string;
  status: DeepScanStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  result?: DeepScanResult;
}

export interface ProjectOption {
  key: string;
  name: string;
}

export interface ComponentGroup {
  project: string;
  components: string[];
}

export interface DashboardInfo {
  id: string;
  name: string;
  description?: string;
  owner?: string;
  url: string;
}

export interface CountedName {
  name: string;
  count: number;
}

export interface IssueStats {
  total: number;
  unassigned: number;
  overdue: number;
  dueSoon: number;
  byPriority: CountedName[];
  bySeverity: CountedName[];
  byDueBucket: CountedName[];
  byStatusCategory: CountedName[];
  byStatus: CountedName[];
}

export interface DashboardFilters {
  /** Jira component names applied to the issue list (empty means all). */
  components: string[];
  /** Project keys applied to the JQL (empty means all). */
  projects: string[];
  /** OpenShift versions applied to the issue list (empty means all). */
  versions: string[];
  /** Components detected in the loaded issues, grouped by project. */
  availableComponentGroups: ComponentGroup[];
  /** Projects detected in the loaded issues. */
  availableProjects: ProjectOption[];
  /** Versions detected in the loaded issues, before version filtering. */
  availableVersions: string[];
  /** Base JQL used for the issue list. */
  jql: string;
}

export interface DashboardResponse {
  dashboard: DashboardInfo;
  issues: IssueSummary[];
  stats: IssueStats;
  filters: DashboardFilters;
  jira: {
    baseUrl: string;
    authMode: AuthMode;
    user: JiraUser | null;
  };
  fetchedAt: string;
  warnings: string[];
}

export interface IssuesResponse {
  jql: string;
  issues: IssueSummary[];
  total: number;
  fetchedAt: string;
  warning?: string;
}

export interface MetaResponse {
  dashboardId: string;
  baseUrl: string;
  authMode: AuthMode;
  hasToken: boolean;
  /** Effective default JQL, including the configured projects and components. */
  defaultJql: string;
  /** Components applied to the dashboard by default. */
  components: string[];
  /** Projects applied to the dashboard by default. */
  projects: string[];
  /** Projects available in the Projects dropdown. */
  projectOptions: string[];
  /** Display names for known projects. */
  projectNames: Record<string, string>;
  /** Whether the optional deep-scan sidecar is enabled. */
  deepScanEnabled: boolean;
  cacheTtlSeconds: number;
}

export interface HealthResponse {
  ok: boolean;
  jira: {
    reachable: boolean;
    baseUrl: string;
    authMode: AuthMode;
    user: JiraUser | null;
    error?: string;
  };
}

export interface ApiError {
  error: string;
  detail?: string;
  status?: number;
}
