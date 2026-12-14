import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createDemoDataset } from '@/core/demo/demo-dataset';

const toastMock = vi.fn();

vi.mock('@/entities/app', () => ({
  useAppContext: () => ({
    groupsHook: { groups: createDemoDataset().groups },
    routesHook: { routes: createDemoDataset().routes },
    setView: vi.fn(),
  }),
}));

vi.mock('@/shared/ui/feedback/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

// The report renders recharts components, which need a sized container to draw.
vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="chart-container">{children}</div>
    ),
  };
});

import AnalyticsView from '../analytics-view';

describe('Analytics view with demonstration data', () => {
  beforeEach(() => {
    toastMock.mockClear();
    localStorage.clear();
  });

  it('builds the report from the demonstration dataset instead of seeding the store', async () => {
    const { container } = render(<AnalyticsView />);

    // 3 groups · 12 participants · 16.5 + 11.2 + 8.5 km — only the demo dataset produces these.
    await waitFor(() => {
      expect(container.textContent).toContain('36.2 км');
    });
    expect(container.textContent).toContain('12');

    // Nothing synthetic was persisted: the report never writes to the group/route caches.
    expect(localStorage.getItem('hiker_groups_data')).toBeNull();
    expect(localStorage.getItem('hiker_routes_data')).toBeNull();
  });


  it('offers demo mode instead of a button that seeds the store', () => {
    render(<AnalyticsView />);
    expect(screen.queryByText(/Загрузить данные для ЛР № 1/)).toBeNull();
  });
});
