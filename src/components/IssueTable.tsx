import { useMemo, useState } from 'react';
import { Button, Label, Tooltip } from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import type { ISortBy, OnSort, ThProps } from '@patternfly/react-table';

import type { IssueSummary } from '../../shared/types';
import { DeepScanButton } from './DeepScanButton';
import { GovCloudIntel } from './GovCloudIntel';
import {
  dueDateColor,
  formatDueDate,
  formatRelative,
  severityColor,
  statusCategoryColor,
} from '../format';

const SEVERITY_ORDER = ['Critical', 'Important', 'Moderate', 'Low'];

interface IssueColumn {
  key: string;
  label: string;
  width?: ThProps['width'];
}

const COLUMNS: IssueColumn[] = [
  { key: 'key', label: 'Key', width: 10 },
  { key: 'summary', label: 'Summary' },
  { key: 'status', label: 'Status', width: 15 },
  { key: 'severity', label: 'Severity', width: 10 },
  { key: 'due', label: 'Due', width: 15 },
  { key: 'assignee', label: 'Assignee', width: 15 },
  { key: 'updated', label: 'Updated', width: 10 },
];

function severityRank(severity: string | null): number {
  if (!severity) {
    return SEVERITY_ORDER.length;
  }
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

function compareIssues(a: IssueSummary, b: IssueSummary, columnIndex: number): number {
  switch (columnIndex) {
    case 0:
      return a.key.localeCompare(b.key);
    case 1:
      return a.summary.localeCompare(b.summary);
    case 2:
      return a.status.localeCompare(b.status);
    case 3:
      return (
        severityRank(a.severity) - severityRank(b.severity) ||
        (a.severity ?? '').localeCompare(b.severity ?? '')
      );
    case 4:
      return (a.dueDate ?? '\uffff').localeCompare(b.dueDate ?? '\uffff');
    case 5:
      // Unassigned issues sort last in ascending order.
      return (a.assignee ?? '\uffff').localeCompare(b.assignee ?? '\uffff');
    case 6:
      return (a.updated ?? '').localeCompare(b.updated ?? '');
    default:
      return 0;
  }
}

export interface IssueTableProps {
  issues: IssueSummary[];
  ariaLabel: string;
  deepScanEnabled?: boolean;
}

export function IssueTable({ issues, ariaLabel, deepScanEnabled = false }: IssueTableProps) {
  const [sortBy, setSortBy] = useState<ISortBy>({ index: 4, direction: 'asc' });

  const onSort: OnSort = (_event, columnIndex, direction) => {
    setSortBy({ index: columnIndex, direction });
  };

  const sortedIssues = useMemo(() => {
    const columnIndex = sortBy.index ?? 4;
    const direction = sortBy.direction === 'asc' ? 1 : -1;
    return [...issues].sort((a, b) => compareIssues(a, b, columnIndex) * direction);
  }, [issues, sortBy.index, sortBy.direction]);

  return (
    <Table aria-label={ariaLabel} variant="compact" isStriped gridBreakPoint="grid-lg">
      <Thead>
        <Tr>
          {COLUMNS.map((column, columnIndex) => (
            <Th
              key={column.key}
              width={column.width}
              sort={{ sortBy, onSort, columnIndex }}
            >
              {column.label}
            </Th>
          ))}
        </Tr>
      </Thead>
      <Tbody>
        {sortedIssues.map((issue) => (
          <Tr key={issue.key}>
            <Td dataLabel="Key">
              <Button
                variant="link"
                isInline
                component="a"
                href={issue.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {issue.key}
              </Button>
            </Td>
            <Td dataLabel="Summary">
              <div className="app-issue-summary">{issue.summary}</div>
              {issue.version || issue.labels.length > 0 ? (
                <div className="app-issue-labels">
                  {issue.version ? (
                    <Label isCompact color="blue">
                      OpenShift {issue.version}
                    </Label>
                  ) : null}
                  {issue.labels.slice(0, 4).map((label) => (
                    <Label key={label} isCompact variant="outline" color="grey">
                      {label}
                    </Label>
                  ))}
                </div>
              ) : null}
              {issue.govCloud ? (
                <>
                  <GovCloudIntel govCloud={issue.govCloud} freshness={issue.imageFreshness} />
                  {deepScanEnabled ? <DeepScanButton issue={issue} /> : null}
                </>
              ) : null}
            </Td>
            <Td dataLabel="Status">
              <Label isCompact color={statusCategoryColor(issue.statusCategory)}>
                {issue.status}
              </Label>
            </Td>
            <Td dataLabel="Severity">
              {issue.severity ? (
                <Label isCompact variant="outline" color={severityColor(issue.severity)}>
                  {issue.severity}
                </Label>
              ) : (
                <span className="app-muted">—</span>
              )}
            </Td>
            <Td dataLabel="Due">
              {issue.dueDate ? (
                <Tooltip content={issue.dueDate}>
                  <Label isCompact variant="outline" color={dueDateColor(issue.dueDate)}>
                    {formatDueDate(issue.dueDate)}
                  </Label>
                </Tooltip>
              ) : (
                <span className="app-muted">—</span>
              )}
            </Td>
            <Td dataLabel="Assignee">
              {issue.assignee ?? <span className="app-muted">Unassigned</span>}
            </Td>
            <Td dataLabel="Updated">{formatRelative(issue.updated)}</Td>
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
}
