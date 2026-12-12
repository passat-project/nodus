// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransitionBlockReason } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import {
  extraUnvalidatedBlockers,
  OverrideConfirmDialog,
  unmetConditionLabels,
  unmetReasonLabels,
} from './override-confirm-dialog.js';
import type { WindowConditionLine } from './window-conditions.js';

describe('OverrideConfirmDialog и помощники списка невыполненных условий (#1449)', () => {
  afterEach(cleanup);

  it('unmetConditionLabels и unmetReasonLabels форматируют все виды валидаторов и внешних блокеров', () => {
    const lines: WindowConditionLine[] = [
      { validator: { kind: 'time_logged' }, ok: true, fixable: true },
      {
        validator: { kind: 'fields_required', fields: ['deadline'] },
        ok: false,
        fixable: true,
        missingFields: ['deadline'],
      },
      {
        validator: { kind: 'fields_required', fields: [] },
        ok: false,
        fixable: true,
        missingFields: [],
      },
      { validator: { kind: 'result_files', min: 2 }, ok: false, fixable: true, attachmentCount: 1 },
      {
        validator: { kind: 'records', title: 'Все подзадачи приняты' } as never,
        ok: false,
        fixable: false,
        reason: { kind: 'records', title: 'Все подзадачи приняты' },
      },
      { validator: { kind: 'formula', title: 'Формула' } as never, ok: false, fixable: false },
      { validator: { kind: 'no_open_subtasks' }, ok: false, fixable: false },
    ];
    const extras = extraUnvalidatedBlockers([
      { kind: 'decider_vacant' },
      { kind: 'scheme_milestone', title: 'Ожидаются работы' } as TransitionBlockReason,
      { kind: 'time_logged' },
    ]);
    expect(extras).toHaveLength(2);

    const labels = unmetConditionLabels(lines, extras);
    expect(labels[0]).toContain(ui.tasks.gate.fields_required);
    expect(labels[1]).toBe(ui.tasks.gate.fields_required);
    expect(labels[2]).toContain('(1');
    expect(labels[3]).toBe('Все подзадачи приняты');
    expect(labels[4]).toBe(ui.tasks.gate.formula);
    expect(labels[5]).toBe(ui.tasks.gate.no_open_subtasks);
    expect(labels[6]).toBe(ui.tasks.gate.decider_vacant);

    const rawLabels = unmetReasonLabels([
      { kind: 'fields_required', fields: ['deadline'] },
      { kind: 'formula', title: 'Нет ответа' },
      { kind: 'checklist_complete' },
    ]);
    expect(rawLabels[0]).toContain(ui.tasks.gate.fields_required);
    expect(rawLabels[1]).toBe('Нет ответа');
    expect(rawLabels[2]).toBe(ui.tasks.gate.checklist_complete);
  });

  it('отправляет причину по Ctrl+Enter и вызывает onBack при закрытии', () => {
    const onBack = vi.fn();
    const onConfirm = vi.fn();
    render(
      <OverrideConfirmDialog
        open
        unmetItems={['Нет файлов итога']}
        onBack={onBack}
        onConfirm={onConfirm}
      />,
    );

    const input = screen.getByLabelText(ui.tasks.overrideDialog.reasonLabel);
    fireEvent.change(input, { target: { value: '  Срочное согласование  ' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onConfirm).toHaveBeenCalledWith('Срочное согласование');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onBack).toHaveBeenCalled();
  });
});
