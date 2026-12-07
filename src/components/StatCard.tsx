import type { KeyboardEvent } from 'react';
import { Card, CardBody } from '@patternfly/react-core';

export interface StatCardProps {
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'default' | 'danger' | 'warning' | 'success';
  onClick?: () => void;
  isActive?: boolean;
}

export function StatCard({
  label,
  value,
  hint,
  tone = 'default',
  onClick,
  isActive = false,
}: StatCardProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onClick?.();
    }
  };

  return (
    <Card
      isCompact
      isFullHeight
      isClickable={Boolean(onClick)}
      className={isActive ? 'app-stat--active' : undefined}
      onClick={onClick}
      onKeyDown={onClick ? handleKeyDown : undefined}
      tabIndex={onClick ? 0 : undefined}
      role={onClick ? 'button' : undefined}
      aria-pressed={onClick ? isActive : undefined}
    >
      <CardBody>
        <div className={`app-stat app-stat--${tone}`}>
          <div className="app-stat__value">{value}</div>
          <div className="app-stat__label">{label}</div>
          {hint ? <div className="app-stat__hint">{hint}</div> : null}
        </div>
      </CardBody>
    </Card>
  );
}
