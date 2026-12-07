const relativeFormatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31_536_000_000],
  ['month', 2_592_000_000],
  ['week', 604_800_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) {
    return '—';
  }
  const delta = timestamp - Date.now();
  const magnitude = Math.abs(delta);

  for (const [unit, ms] of RELATIVE_UNITS) {
    if (magnitude >= ms) {
      return relativeFormatter.format(Math.round(delta / ms), unit);
    }
  }
  return 'just now';
}

export function dueDays(dateOnly: string | null): number | null {
  if (!dateOnly) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOnly);
  if (!match) {
    return null;
  }
  const due = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(due.getTime())) {
    return null;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

export function dueBucket(dateOnly: string | null): string {
  const days = dueDays(dateOnly);
  if (days === null) {
    return 'No due date';
  }
  if (days < 0) {
    return 'Overdue';
  }
  if (days === 0) {
    return 'Today';
  }
  if (days <= 7) {
    return 'Next 7 days';
  }
  if (days <= 30) {
    return 'Next 30 days';
  }
  return 'Later';
}

export function formatDueDate(dateOnly: string | null): string {
  if (!dateOnly) {
    return '—';
  }
  const days = dueDays(dateOnly);
  if (days === null) {
    return '—';
  }
  if (days === 0) {
    return 'Today';
  }
  if (days === 1) {
    return 'Tomorrow';
  }
  if (days === -1) {
    return 'Yesterday';
  }
  if (days < 0) {
    return `${Math.abs(days)} days overdue`;
  }
  if (days <= 90) {
    return `In ${days} days`;
  }
  const date = new Date(`${dateOnly.slice(0, 10)}T12:00:00`);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dueDateColor(dateOnly: string | null): LabelColor {
  const days = dueDays(dateOnly);
  if (days === null) {
    return 'grey';
  }
  if (days < 0) {
    return 'red';
  }
  if (days === 0) {
    return 'orange';
  }
  if (days <= 7) {
    return 'yellow';
  }
  if (days <= 30) {
    return 'blue';
  }
  return 'grey';
}

export function dueBucketColor(bucket: string): LabelColor {
  switch (bucket) {
    case 'Overdue':
      return 'red';
    case 'Today':
      return 'orange';
    case 'Next 7 days':
      return 'yellow';
    case 'Next 30 days':
      return 'blue';
    default:
      return 'grey';
  }
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export type LabelColor = 'blue' | 'teal' | 'green' | 'orange' | 'purple' | 'red' | 'grey' | 'yellow';

export function priorityColor(priority: string | null): LabelColor {
  switch (priority) {
    case 'Highest':
    case 'Blocker':
    case 'Critical':
      return 'red';
    case 'High':
    case 'Major':
      return 'orange';
    case 'Medium':
      return 'yellow';
    case 'Low':
    case 'Minor':
      return 'blue';
    default:
      return 'grey';
  }
}

export function severityColor(severity: string | null): LabelColor {
  switch (severity) {
    case 'Critical':
      return 'red';
    case 'Important':
      return 'orange';
    case 'Moderate':
      return 'yellow';
    case 'Low':
      return 'blue';
    default:
      return 'grey';
  }
}

export function statusCategoryColor(category: string): LabelColor {
  switch (category) {
    case 'done':
      return 'green';
    case 'indeterminate':
      return 'blue';
    default:
      return 'grey';
  }
}
