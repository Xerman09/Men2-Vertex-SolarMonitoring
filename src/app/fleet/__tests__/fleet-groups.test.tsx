import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FleetControlBar } from '../components/FleetControlBar';

const baseProps = {
  searchQuery: '',
  onSearchChange: () => {},
  statusFilter: 'ALL' as const,
  onStatusFilterChange: () => {},
  statusCounts: { all: 0, online: 0, standby: 0, fault: 0, offline: 0 },
  sortKey: 'severity' as const,
  onSortKeyChange: () => {},
  viewMode: 'workspace' as const,
  onViewModeChange: () => {},
  autoRefreshInterval: 30,
  onAutoRefreshChange: () => {},
  onManualRefresh: () => {},
  isRefreshing: false,
  controlledRegionId: 'fleet-test-region',
};

describe('fleet plant group filter', () => {
  it('renders All Groups plus the available plant groups', () => {
    const html = renderToStaticMarkup(
      React.createElement(FleetControlBar, {
        ...baseProps,
        groupOptions: [
          { id: 'pg_north', name: 'North Luzon' },
          { id: 'pg_visayas', name: 'Visayas' },
        ],
        selectedGroupId: 'pg_north',
        onGroupChange: () => {},
      })
    );

    expect(html).toContain('Filter fleet by plant group');
    expect(html).toContain('All Groups');
    expect(html).toContain('North Luzon');
    expect(html).toContain('Visayas');
  });

  it('omits the group filter when no groups are available', () => {
    const html = renderToStaticMarkup(
      React.createElement(FleetControlBar, {
        ...baseProps,
        groupOptions: [],
        selectedGroupId: 'ALL',
        onGroupChange: () => {},
      })
    );

    expect(html).not.toContain('Filter fleet by plant group');
    expect(html).not.toContain('All Groups');
  });
});
