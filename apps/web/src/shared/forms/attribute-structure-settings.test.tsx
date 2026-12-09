// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, ProjectFolderTree } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAttributeHost } from './attribute-form-host.js';
import {
  attributeFieldKey,
  attributeFolderNodeKey,
  type AttributeExtra,
} from './attribute-form-model.js';
import { FolderNodeFieldSettings } from './attribute-structure-settings.js';
import { BuilderTray } from './builder/builder-side.js';
import type { BuilderValue } from './builder/builder-model.js';

const K1 = '00000000-0000-4000-8000-000000000001';
const TREE: ProjectFolderTree = [
  {
    id: 'stage',
    parentId: null,
    kindId: K1,
    name: 'Стадии',
    mode: 'list_values',
    presetFields: {},
    sortOrder: 0,
  },
  {
    id: 'building',
    parentId: 'stage',
    kindId: K1,
    name: 'Здания',
    mode: 'rows',
    presetFields: {},
    sortOrder: 0,
  },
];

afterEach(cleanup);

describe('Конструктор формы: группа «Структура проекта», настройки узла и лимиты (#468)', () => {
  it('кнопка «Добавить все» добавляет все узлы структуры даже при 30 заполненных слотах атрибутов', () => {
    const defs: CustomFieldDefinition[] = Array.from({ length: 30 }, (_, i) => ({
      id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      name: `Атрибут ${i + 1}`,
      type: 'text',
    })) as unknown as CustomFieldDefinition[];

    const { result } = renderHook(() =>
      useAttributeHost('Проект', defs, undefined, 'project', null, false, null, undefined, {
        allowProjectStructure: true,
        folderTree: TREE,
      }),
    );
    const host = result.current;

    // 30 слотов атрибутов заполнены — лимит слотов достигнут, но узлы структуры добавляются.
    const value: BuilderValue<AttributeExtra> = {
      items: defs.map((d) => ({
        kind: 'field',
        key: attributeFieldKey(d.id),
        label: null,
        hint: null,
        width: 'full',
        extra: { state: 'optional' },
      })),
      locks: [],
    };
    const onChange = vi.fn();
    render(<BuilderTray value={value} host={host} onChange={onChange} layout="rows" />);

    fireEvent.click(screen.getByRole('button', { name: ui.forms.builder.addGroupAll }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const nextItems = onChange.mock.calls[0]![0].items;
    expect(nextItems.map((i: { key?: string }) => i.key).slice(-2)).toEqual([
      attributeFolderNodeKey('stage'),
      attributeFolderNodeKey('building'),
    ]);

    // Удалённый узел дерева отдаёт специальную подсказку `unknownFolderNodeHint`.
    const unknownInfo = host.info(attributeFolderNodeKey('deleted_node'));
    expect(unknownInfo.unknown).toBe(true);
    expect(unknownInfo.unknownHint).toBe(ui.forms.builder.unknownFolderNodeHint);
  });

  it('FolderNodeFieldSettings переключает вид выбора list_values (chips / short_chips / select)', () => {
    const onDisplay = vi.fn();
    render(
      <FolderNodeFieldSettings
        node={TREE[0]}
        parentName={null}
        display="chips"
        readOnly={false}
        onDisplay={onDisplay}
      />,
    );
    fireEvent.click(
      screen.getByRole('radio', { name: ui.projectScheme.forms.folderNodeDisplay.short_chips }),
    );
    expect(onDisplay).toHaveBeenCalledWith('short_chips');
  });
});
