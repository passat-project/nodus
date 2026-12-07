// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SavedView } from '@nodus/contracts';
import { listsStrings } from '@nodus/contracts';

import { ProjectViewTabMenu } from './project-view-tab-menu.js';

afterEach(cleanup);

const t = listsStrings.tabs;
const view = { id: 'v1', name: 'Переработки', level: 'project' } as unknown as SavedView;

function open() {
  fireEvent.keyDown(screen.getByRole('button', { name: new RegExp(t.menu) }), { key: 'Enter' });
}

describe('меню вкладки-списка (#1076)', () => {
  it('«Настроить список…» открывает настройки', () => {
    const onEdit = vi.fn();
    render(<ProjectViewTabMenu view={view} deleting={false} onEdit={onEdit} onDelete={vi.fn()} />);
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: t.menuEdit }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('удаление — только после подтверждения, с последствиями для проекта', () => {
    const onDelete = vi.fn();
    render(
      <ProjectViewTabMenu view={view} deleting={false} onEdit={vi.fn()} onDelete={onDelete} />,
    );
    open();
    fireEvent.click(screen.getByRole('menuitem', { name: t.menuDelete }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(t.deleteLeadProject)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.deleteConfirm }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
