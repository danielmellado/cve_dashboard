import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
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
  Label,
  PageSection,
  Spinner,
  Stack,
  TextInput,
  Tooltip,
} from '@patternfly/react-core';
import { SearchIcon, SyncIcon } from '@patternfly/react-icons';

import type { IssuesResponse, MetaResponse } from '../../shared/types';
import { fetchIssues, isAbortError } from '../api';
import { formatClock, formatDateTime } from '../format';
import { IssueTable } from '../components/IssueTable';

export interface IssuesPageProps {
  meta: MetaResponse;
}

interface IssuesState {
  data: IssuesResponse | null;
  error: string | null;
  loading: boolean;
}

export function IssuesPage({ meta }: IssuesPageProps) {
  const [query, setQuery] = useState(meta.defaultJql);
  const [appliedJql, setAppliedJql] = useState(meta.defaultJql);
  const [state, setState] = useState<IssuesState>({ data: null, error: null, loading: true });
  const controllerRef = useRef<AbortController | null>(null);

  const run = useCallback(async (jql: string, refresh = false) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setState((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const data = await fetchIssues(jql, { maxResults: 50, refresh, signal: controller.signal });
      setState({ data, error: null, loading: false });
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      setState((previous) => ({
        ...previous,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  }, []);

  useEffect(() => {
    void run(appliedJql);
    return () => controllerRef.current?.abort();
  }, [appliedJql, run]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAppliedJql(query.trim() || meta.defaultJql);
  };

  return (
    <>
      <PageSection>
        <Content component="h1">JQL workbench</Content>
        <Content component="p">
          Run read-only JQL against <code>{meta.baseUrl}</code>. Results are cached for{' '}
          {meta.cacheTtlSeconds}s on the server.
        </Content>
      </PageSection>

      <PageSection>
        <Stack hasGutter>
          <Card>
            <CardHeader>
              <CardTitle>Query</CardTitle>
            </CardHeader>
            <CardBody>
              <form className="app-query-form" onSubmit={submit}>
                <TextInput
                  id="jql-query"
                  aria-label="JQL query"
                  value={query}
                  onChange={(_event, value) => setQuery(value)}
                  placeholder="project = CVECP AND status != Closed ORDER BY priority DESC"
                  className="app-query-input"
                />
                <Button type="submit" variant="primary" icon={<SearchIcon />} isLoading={state.loading}>
                  Run query
                </Button>
                <Button
                  type="button"
                  variant="link"
                  onClick={() => {
                    setQuery(meta.defaultJql);
                    setAppliedJql(meta.defaultJql);
                    void run(meta.defaultJql, true);
                  }}
                >
                  Reset to default
                </Button>
              </form>
              <Content component="small" className="app-muted">
                Default query: <code>{meta.defaultJql}</code>
              </Content>
            </CardBody>
          </Card>

          {state.error ? (
            <Alert variant="danger" isInline title="Query failed">
              <Content component="p">{state.error}</Content>
            </Alert>
          ) : null}

          <Card>
            <CardHeader
              actions={{
                actions: (
                  <Button
                    variant="secondary"
                    icon={<SyncIcon />}
                    onClick={() => void run(appliedJql, true)}
                    isLoading={state.loading}
                  >
                    Refresh
                  </Button>
                ),
              }}
            >
              <CardTitle>Results</CardTitle>
            </CardHeader>
            <CardBody>
              {state.data ? (
                <Flex
                  className="app-results-summary"
                  spaceItems={{ default: 'spaceItemsSm' }}
                  alignItems={{ default: 'alignItemsCenter' }}
                >
                  <FlexItem>
                    <Label isCompact color="blue">
                      {state.data.total} matching
                    </Label>
                  </FlexItem>
                  <FlexItem>
                    <Label isCompact color="grey">
                      showing {state.data.issues.length}
                    </Label>
                  </FlexItem>
                  <FlexItem>
                    <Tooltip content={formatDateTime(state.data.fetchedAt)}>
                      <Label isCompact variant="outline" color="grey">
                        fetched {formatClock(state.data.fetchedAt)}
                      </Label>
                    </Tooltip>
                  </FlexItem>
                </Flex>
              ) : null}

              {state.loading && !state.data ? (
                <EmptyState variant="sm" icon={Spinner} titleText="Running query">
                  <EmptyStateBody>Waiting for Jira…</EmptyStateBody>
                </EmptyState>
              ) : null}

              {state.data && state.data.issues.length > 0 ? (
                <IssueTable issues={state.data.issues} ariaLabel="JQL query results" />
              ) : null}

              {state.data && state.data.issues.length === 0 && !state.loading ? (
                <EmptyState variant="xs" titleText="No issues matched">
                  <EmptyStateBody>Adjust the JQL and run the query again.</EmptyStateBody>
                </EmptyState>
              ) : null}
            </CardBody>
          </Card>
        </Stack>
      </PageSection>
    </>
  );
}
