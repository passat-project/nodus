// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Permission, ui } from '@nodus/contracts';

const navigateMock = vi.fn();
const workflowDetailMock = vi.fn();
let userPermissions: string[] = [];
let mobileViewport = false;

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
}));

vi.mock('@xyflow/react', () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock('@nodus/ui/components/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('../auth-store.js', () => ({
  useAuthStore: (selector: (s: { user: { permissions: string[] } | null }) => unknown) =>
    selector({ user: { permissions: userPermissions } }),
}));

vi.mock('../flow/flow-canvas.js', () => ({
  FlowCanvas: () => <div data-testid="flow-canvas" />,
}));

vi.mock('../flow/route-graph.js', () => ({
  buildRouteGraph: () => ({ nodes: [], edges: [] }),
}));

vi.mock('../lib/use-mobile.js', () => ({
  useIsMobile: () => mobileViewport,
}));

vi.mock('./workflow-api.js', () => ({
  useWorkflowDetail: (...args: unknown[]) => workflowDetailMock(...args),
}));

import { RouteViewDialog } from './route-view-dialog.js';

/** Тесты окна просмотра маршрута для проекта и задачи (#856). */

afterEach(() => {
  cleanup();
  navigateMock.mockReset();
  workflowDetailMock.mockReset();
  userPermissions = [];
  mobileViewport = false;
});

describe('RouteViewDialog (#856)', () => {
  it('открывает маршрут проекта с правом PROJECT_SETUP_MANAGE и ведёт в ptype редактора', () => {
    userPermissions = [Permission.PROJECT_SETUP_MANAGE];
    workflowDetailMock.mockReturnValue({
      isLoading: false,
      data: {
        id: 'wf-1',
        typeIds: [],
        document: { stages: [], transitions: [], actions: [], rules: [] },
      },
    });
    const onClose = vi.fn();
    const { getByText, getByTestId } = render(
      <RouteViewDialog
        open
        onClose={onClose}
        target={{
          workflowId: 'wf-1',
          stageId: 'st-1',
          typeName: 'Договор',
          projectTypeId: 'pt-1',
        }}
        transitions={[]}
      />,
    );

    expect(getByText(`${ui.automation.routeViewOfType} «Договор»`)).toBeTruthy();
    expect(getByTestId('flow-canvas')).toBeTruthy();
    fireEvent.click(getByText(ui.automation.openInEditor));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(navigateMock).toHaveBeenCalledTimes(1);
    const call = navigateMock.mock.calls[0]?.[0] as {
      to: string;
      search: Record<string, unknown>;
    };
    expect(call.to).toBe('/automation');
    expect(call.search).toEqual({ tab: 'processes', ptype: 'pt-1' });
  });

  it('скрывает «Открыть в редакторе» без прав и поддерживает legacy-проп task', () => {
    userPermissions = [];
    workflowDetailMock.mockReturnValue({ isLoading: false, data: undefined });
    const { queryByText, getByText } = render(
      <RouteViewDialog
        open
        onClose={vi.fn()}
        task={
          {
            workflowId: 'wf-2',
            stage: { id: 'st-2' },
            type: { name: 'Задача' },
          } as never
        }
        transitions={undefined}
      />,
    );
    expect(getByText(`${ui.automation.routeViewOfType} «Задача»`)).toBeTruthy();
    expect(queryByText(ui.automation.openInEditor)).toBeNull();
  });

  it('скрывает «Открыть в редакторе» на мобильном экране даже при наличии прав', () => {
    mobileViewport = true;
    userPermissions = [Permission.PROJECT_SETUP_MANAGE, Permission.WORKFLOW_MANAGE];
    workflowDetailMock.mockReturnValue({
      isLoading: false,
      data: {
        id: 'wf-1',
        typeIds: [],
        document: { stages: [], transitions: [], actions: [], rules: [] },
      },
    });
    const { queryByText } = render(
      <RouteViewDialog
        open
        onClose={vi.fn()}
        target={{
          workflowId: 'wf-1',
          stageId: 'st-1',
          typeName: 'Договор',
          projectTypeId: 'pt-1',
        }}
        transitions={[]}
      />,
    );
    expect(queryByText(ui.automation.openInEditor)).toBeNull();
  });
});
