import {
  Alert,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Content,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Gallery,
  Label,
  List,
  ListItem,
  PageSection,
} from '@patternfly/react-core';

import type { MetaResponse } from '../../shared/types';

export interface AboutPageProps {
  meta: MetaResponse | null;
  metaError: string | null;
}

export function AboutPage({ meta, metaError }: AboutPageProps) {
  return (
    <>
      <PageSection>
        <Content component="h1">About &amp; security</Content>
        <Content component="p">
          This app is a native PatternFly 6 view over Red Hat Jira. A small Node server
          holds the credentials and calls the Jira REST API; the browser only ever talks
          to this app&apos;s own <code>/api</code>.
        </Content>
      </PageSection>

      <PageSection>
        <Gallery hasGutter minWidths={{ default: '360px' }}>
          <Card>
            <CardHeader>
              <CardTitle>How the native view works</CardTitle>
            </CardHeader>
            <CardBody>
              <List>
                <ListItem>
                  <strong>Browser → BFF.</strong> React renders PatternFly cards, stats and
                  tables from a normalized JSON payload.
                </ListItem>
                <ListItem>
                  <strong>BFF → Jira.</strong> The server authenticates with your token and reads
                  dashboard <code>{meta?.dashboardId ?? ''}</code>, its base filter, and the
                  matching issues.
                </ListItem>
                <ListItem>
                  <strong>Cache.</strong> Responses are cached in memory for{' '}
                  {meta?.cacheTtlSeconds ?? 60}s and de-duplicated, so refreshes do not hammer
                  Jira.
                </ListItem>
                <ListItem>
                  <strong>Filter in the app.</strong> Projects, Components and the OpenShift
                  version narrow the configured base filter; no JQL editing is required.
                </ListItem>
              </List>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Why not an iframe?</CardTitle>
            </CardHeader>
            <CardBody>
              <Content component="p">
                Atlassian Cloud serves Jira with <code>X-Frame-Options</code> and a CSP{' '}
                <code>frame-ancestors</code> directive that block embedding. An{' '}
                <code>&lt;iframe&gt;</code> around the dashboard {meta?.dashboardId ?? ''} would
                render blank for every user, regardless of authentication. This app therefore
                re-renders the dashboard data with PatternFly components and keeps a direct
                &quot;Open in Jira&quot; link in the masthead for the original UI.
              </Content>
              <Alert
                variant="info"
                isInline
                isPlain
                title="Native does not mean pixel-identical"
              >
                The app shows the matching issues, severity/status/due-date summaries and the
                sortable issue table instead of the original gadget frames.
              </Alert>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Configuration</CardTitle>
            </CardHeader>
            <CardBody>
              {metaError ? (
                <Alert variant="danger" isInline title="Server configuration unavailable">
                  {metaError}
                </Alert>
              ) : null}
              <DescriptionList isHorizontal isCompact>
                <DescriptionListGroup>
                  <DescriptionListTerm>Jira site</DescriptionListTerm>
                  <DescriptionListDescription>
                    <code>{meta?.baseUrl ?? '—'}</code>
                  </DescriptionListDescription>
                </DescriptionListGroup>
                <DescriptionListGroup>
                  <DescriptionListTerm>Dashboard</DescriptionListTerm>
                  <DescriptionListDescription>
                    <code>{meta?.dashboardId ?? '—'}</code>
                  </DescriptionListDescription>
                </DescriptionListGroup>
                <DescriptionListGroup>
                  <DescriptionListTerm>Auth mode</DescriptionListTerm>
                  <DescriptionListDescription>
                    {meta?.authMode ?? '—'}
                  </DescriptionListDescription>
                </DescriptionListGroup>
                <DescriptionListGroup>
                  <DescriptionListTerm>Token present</DescriptionListTerm>
                  <DescriptionListDescription>
                    <Label isCompact color={meta?.hasToken ? 'green' : 'red'}>
                      {meta?.hasToken ? 'yes' : 'no'}
                    </Label>
                  </DescriptionListDescription>
                </DescriptionListGroup>
                <DescriptionListGroup>
                  <DescriptionListTerm>Default JQL</DescriptionListTerm>
                  <DescriptionListDescription>
                    <code>{meta?.defaultJql ?? '—'}</code>
                  </DescriptionListDescription>
                </DescriptionListGroup>
              </DescriptionList>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Run it</CardTitle>
            </CardHeader>
            <CardBody>
              <Content component="p">Local development:</Content>
              <Content component="pre" className="app-jql">
                {['npm install', 'cp .env.example .env.local', '# edit .env.local', 'npm run dev'].join('\n')}
              </Content>
              <Content component="p">Container image:</Content>
              <Content component="pre" className="app-jql">
                {[
                  'podman build -t cve-automation .',
                  'podman run --rm -p 8787:8787 \\',
                  '  --env-file .env.local \\',
                  '  cve-automation',
                ].join('\n')}
              </Content>
              <Content component="p">With a Podman secret instead of a plain file:</Content>
              <Content component="pre" className="app-jql">
                {[
                  "printf '%s' \"$JIRA_TOKEN\" | podman secret create jira_token -",
                  'podman run --rm -p 8787:8787 \\',
                  '  --secret jira_token \\',
                  '  -e JIRA_EMAIL=you@redhat.com \\',
                  '  -e JIRA_API_TOKEN_FILE=/run/secrets/jira_token \\',
                  '  cve-automation',
                ].join('\n')}
              </Content>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Security notes</CardTitle>
            </CardHeader>
            <CardBody>
              <List>
                <ListItem>
                  The token is read only by the server process. It is never serialized into the
                  frontend bundle, an API response, or browser storage.
                </ListItem>
                <ListItem>
                  <code>/api/dashboard/:id</code> only serves the configured dashboard, so the BFF
                  is not an open Jira proxy.
                </ListItem>
                <ListItem>
                  Use a scoped API token limited to reading Jira. Rotate it regularly and never
                  commit <code>.env.local</code>.
                </ListItem>
                <ListItem>
                  In production, terminate TLS in front of the container and restrict network
                  access to this service.
                </ListItem>
                <ListItem>
                  Prefer <code>NODE_EXTRA_CA_CERTS</code> over{' '}
                  <code>ALLOW_INSECURE_TLS</code> when a corporate proxy intercepts TLS.
                </ListItem>
              </List>
            </CardBody>
          </Card>
        </Gallery>
      </PageSection>
    </>
  );
}
