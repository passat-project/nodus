// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

vi.mock('../../../shared/views/list-toolbar.js', () => ({
  ListToolbar: (props: { left?: React.ReactNode }) => <div data-testid="toolbar">{props.left}</div>,
}));
vi.mock('./portfolio-menu.js', () => ({
  PortfolioMenu: () => <div data-testid="portfolio-menu" />,
}));
vi.mock('../../../shared/views/journal-counter-toggles.js', () => ({
  JournalCounterToggles: () => null,
}));
vi.mock('../../../shared/views/view-settings.js', () => ({
  ViewSettings: () => null,
}));

import { ProjectsPageHeader } from './projects-page-header.js';

/** Рендерит десктопную шапку журнала проектов с нужным правом `canCreate`. */
function renderHeader(canCreate: boolean) {
  return render(
    <ProjectsPageHeader
      isMobile={false}
      isActiveTab
      itemsCount={3}
      hasNextPage={false}
      toolbar={{ setFilter: vi.fn() } as never}
      filterDefs={[]}
      builtinPresets={[]}
      fields={[]}
      folders={{ roots: [], byParent: new Map(), byId: new Map() } as never}
      selection="all"
      scope="all"
      canCreate={canCreate}
      canManageAny={false}
      actionRequiredActive={false}
      attentionCount={0}
      importantCount={0}
      onOpenCreate={vi.fn()}
      onCreateFolder={vi.fn()}
      onSelectFolder={vi.fn()}
      onRenameFolder={vi.fn()}
      onDeleteFolder={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('ProjectsPageHeader (W1-04-7, #1920)', () => {
  it('скрывает десктопную кнопку «Создать» без права `project.create` (I8)', () => {
    renderHeader(false);
    expect(screen.queryByRole('button', { name: ui.common.create })).toBeNull();
  });

  it('показывает десктопную кнопку «Создать» при наличии права `project.create`', () => {
    renderHeader(true);
    expect(screen.getByRole('button', { name: ui.common.create })).toBeTruthy();
  });
});
