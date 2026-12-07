import type { ReactNode } from 'react';
import {
  Button,
  Flex,
  FlexItem,
  Label,
  Masthead,
  MastheadBrand,
  MastheadContent,
  MastheadMain,
  Nav,
  NavItem,
  NavList,
  Page,
  PageSidebar,
  PageSidebarBody,
} from '@patternfly/react-core';
import { ExternalLinkAltIcon, MoonIcon, ShieldAltIcon, SunIcon } from '@patternfly/react-icons';

import type { MetaResponse } from '../../shared/types';
import type { Route } from '../hooks/useHashRoute';

const NAV_ITEMS: ReadonlyArray<{ id: Route; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'issues', label: 'JQL workbench' },
  { id: 'about', label: 'About & security' },
];

export interface AppLayoutProps {
  route: Route;
  onNavigate: (route: Route) => void;
  meta: MetaResponse | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  children: ReactNode;
}

export function AppLayout({ route, onNavigate, meta, theme, onToggleTheme, children }: AppLayoutProps) {
  const baseUrl = meta?.baseUrl ?? 'https://your-org.atlassian.net';
  const dashboardId = meta?.dashboardId ?? '';
  const dashboardUrl = `${baseUrl}/jira/dashboards/${dashboardId}`;

  const masthead = (
    <Masthead>
      <MastheadMain>
        <MastheadBrand>
          <span className="app-brand">
            <ShieldAltIcon className="app-brand__icon" aria-hidden="true" />
            CVE Automation
          </span>
        </MastheadBrand>
      </MastheadMain>
      <MastheadContent>
        <Flex
          alignItems={{ default: 'alignItemsCenter' }}
          spaceItems={{ default: 'spaceItemsMd' }}
          className="app-masthead-actions"
        >
          <FlexItem>
            <Label isCompact color="blue">
              Jira dashboard {dashboardId}
            </Label>
          </FlexItem>
          {meta && !meta.hasToken ? (
            <FlexItem>
              <Label isCompact color="red">
                Token missing
              </Label>
            </FlexItem>
          ) : null}
          <FlexItem>
            <Button
              variant="plain"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={onToggleTheme}
              icon={theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            />
          </FlexItem>
          <FlexItem>
            <Button
              variant="secondary"
              component="a"
              href={dashboardUrl}
              target="_blank"
              rel="noopener noreferrer"
              icon={<ExternalLinkAltIcon />}
              iconPosition="end"
            >
              Open in Jira
            </Button>
          </FlexItem>
        </Flex>
      </MastheadContent>
    </Masthead>
  );

  const sidebar = (
    <PageSidebar isSidebarOpen>
      <PageSidebarBody isFilled usePageInsets>
        <Nav aria-label="Primary navigation">
          <NavList>
            {NAV_ITEMS.map((item) => (
              <NavItem
                key={item.id}
                itemId={item.id}
                isActive={route === item.id}
                onClick={() => onNavigate(item.id)}
              >
                {item.label}
              </NavItem>
            ))}
          </NavList>
        </Nav>
      </PageSidebarBody>
    </PageSidebar>
  );

  return (
    <Page masthead={masthead} sidebar={sidebar} mainContainerId="main-content">
      {children}
    </Page>
  );
}
