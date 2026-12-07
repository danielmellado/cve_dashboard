import { Alert, AlertActionLink, Content, List, ListItem } from '@patternfly/react-core';

export interface ServerAlertsProps {
  error: string | null;
  warnings: string[];
  hasToken: boolean;
  onRetry: () => void;
}

export function ServerAlerts({ error, warnings, hasToken, onRetry }: ServerAlertsProps) {
  return (
    <>
      {!hasToken ? (
        <Alert variant="warning" isInline title="No Jira token configured">
          Add <code>JIRA_EMAIL</code> and <code>JIRA_API_TOKEN</code> to{' '}
          <code>.env.local</code>, then restart the server. See{' '}
          <a href="#/about">About &amp; security</a> for details.
        </Alert>
      ) : null}

      {error ? (
        <Alert
          variant="danger"
          isInline
          title="Could not load the dashboard from Jira"
          actionLinks={<AlertActionLink onClick={onRetry}>Retry</AlertActionLink>}
        >
          <Content component="p">{error}</Content>
          <List>
            <ListItem>Check that JIRA_EMAIL / JIRA_API_TOKEN are valid and not expired.</ListItem>
            <ListItem>Confirm the account can open the configured dashboard in the browser.</ListItem>
            <ListItem>If Jira is behind a proxy, set NODE_EXTRA_CA_CERTS to its CA bundle.</ListItem>
          </List>
        </Alert>
      ) : null}

      {warnings.length > 0 ? (
        <Alert
          variant="warning"
          isInline
          isExpandable
          toggleAriaLabel="Show detail warnings"
          title={`${warnings.length} item${warnings.length === 1 ? '' : 's'} could not be rendered natively`}
        >
          <List>
            {warnings.map((warning) => (
              <ListItem key={warning}>{warning}</ListItem>
            ))}
          </List>
        </Alert>
      ) : null}
    </>
  );
}
