// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filtersStrings, type SavedView } from '@nodus/contracts';

import { ApplyDefaultsForAllDialog } from './apply-defaults-dialog.js';

const COMPANY_VIEW: SavedView = {
  id: '00000000-0000-4000-8000-000000000101',
  name: 'Только активные',
  entity: 'employee',
  scope: { kind: 'journal', viewKey: 'directory.employees' },
  level: 'company',
  filter: [],
  includeColumns: false,
  sort: [],
  totals: [],
  columns: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
};

const PERSONAL_VIEW: SavedView = {
  ...COMPANY_VIEW,
  id: '00000000-0000-4000-8000-000000000102',
  name: 'Мои активные',
  level: 'personal',
};

describe('ApplyDefaultsForAllDialog (#1319)', () => {
  afterEach(() => cleanup());

  it('для несохранённых условий требует название и передаёт newCompanyViewName', () => {
    const onConfirm = vi.fn();
    const s = filtersStrings.applyForAll;
    const tree = {
      kind: 'group' as const,
      logic: 'and' as const,
      items: [{ kind: 'rule' as const, field: 'status', op: 'eq' as const, value: 'active' }],
    };

    render(
      <ApplyDefaultsForAllDialog
        open
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'draft', suggestedName: '', tree, includeColumns: false }}
        onConfirm={onConfirm}
      />,
    );

    const confirmBtn = screen.getByRole('button', { name: s.confirm });
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(s.targetDraftNameLabel), {
      target: { value: 'Только активные' },
    });
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledWith({
      applyDefaultFilter: true,
      applyVisibleFields: true,
      newCompanyViewName: 'Только активные',
      treeOverride: tree,
      includeColumns: false,
    });
  });

  it('для личного фильтра предупреждает о повышении до общего и ставит promoteActivePersonalView', () => {
    const onConfirm = vi.fn();
    const s = filtersStrings.applyForAll;

    render(
      <ApplyDefaultsForAllDialog
        open
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'personal', view: PERSONAL_VIEW }}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText(s.targetPersonalHint(PERSONAL_VIEW.name))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: s.confirm }));
    expect(onConfirm).toHaveBeenCalledWith({
      applyDefaultFilter: true,
      applyVisibleFields: true,
      targetViewId: PERSONAL_VIEW.id,
      promoteActivePersonalView: true,
    });
  });

  it('при отсутствии активного фильтра явно предупреждает о сбросе и передаёт allowClearDefault', () => {
    const onConfirm = vi.fn();
    const s = filtersStrings.applyForAll;

    render(
      <ApplyDefaultsForAllDialog
        open
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'clear' }}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText(s.targetClearHint)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: s.confirm }));
    expect(onConfirm).toHaveBeenCalledWith({
      applyDefaultFilter: true,
      applyVisibleFields: true,
      allowClearDefault: true,
    });
  });

  it('для общего фильтра компании показывает его имя и передаёт targetViewId', () => {
    const onConfirm = vi.fn();
    const s = filtersStrings.applyForAll;

    render(
      <ApplyDefaultsForAllDialog
        open
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'company', view: COMPANY_VIEW }}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText(s.targetCompanyHint(COMPANY_VIEW.name))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: s.confirm }));
    expect(onConfirm).toHaveBeenCalledWith({
      applyDefaultFilter: true,
      applyVisibleFields: true,
      targetViewId: COMPANY_VIEW.id,
    });
  });

  it('для встроенного пресета показывает имя и передаёт targetBuiltinId, а при переоткрытии сбрасывает галочки', () => {
    const onConfirm = vi.fn();
    const s = filtersStrings.applyForAll;

    const { rerender } = render(
      <ApplyDefaultsForAllDialog
        open={false}
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'builtin', builtinId: 'recent_14d', label: 'За 14 дн.' }}
        onConfirm={onConfirm}
      />,
    );

    rerender(
      <ApplyDefaultsForAllDialog
        open
        onOpenChange={vi.fn()}
        includeColumnsActive={false}
        target={{ kind: 'builtin', builtinId: 'recent_14d', label: 'За 14 дн.' }}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText(s.targetBuiltinHint('За 14 дн.'))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: s.confirm }));
    expect(onConfirm).toHaveBeenCalledWith({
      applyDefaultFilter: true,
      applyVisibleFields: true,
      targetBuiltinId: 'recent_14d',
    });
  });
});
