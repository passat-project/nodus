// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { ui, type CustomFieldDefinition } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CustomFieldEditor } from '../custom-fields/value-editor.js';
import {
  hasPendingProjectFolderFocus,
  openProjectFolderViaBridge,
  registerCardBridge,
  subscribeProjectFolderActivation,
  subscribeProjectFolderFocus,
} from './card-bridge.js';

const LINK_DEF: CustomFieldDefinition = {
  id: '55700000-0000-4000-8000-000000000001',
  number: 1,
  type: 'link',
  name: 'Файл',
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: false,
  },
  sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('card-bridge фокус папки (#557) и заблокированное поле-путь (#558)', () => {
  afterEach(() => cleanup());

  it('openProjectFolderViaBridge доставляет фокус сразу живому подписчику или отложенно при монтировании', () => {
    const opened = vi.fn();
    const unregister = registerCardBridge(opened);
    try {
      // 1. Отложенная доставка до подписки
      openProjectFolderViaBridge('p-1', 'n-1');
      expect(opened).toHaveBeenCalledWith({ kind: 'project', id: 'p-1' }, undefined);

      const onFocus = vi.fn();
      const unsub = subscribeProjectFolderFocus('p-1', onFocus);
      expect(onFocus).toHaveBeenCalledWith('n-1');

      // 2. Живая доставка активному подписчику
      openProjectFolderViaBridge('p-1', 'n-2');
      expect(onFocus).toHaveBeenCalledWith('n-2');

      unsub();
    } finally {
      unregister();
    }
  });

  it('hasPendingProjectFolderFocus и subscribeProjectFolderActivation переключают карточку на структуру без потери pending-фокуса', () => {
    const unregister = registerCardBridge(vi.fn());
    try {
      // 1. Отложенное открытие: сначала открываем папку, затем монтируется карточка и потом StructureTab.
      openProjectFolderViaBridge('p-act', 'n-10');
      expect(hasPendingProjectFolderFocus('p-act')).toBe(true);

      const onActivate = vi.fn();
      const unsubAct = subscribeProjectFolderActivation('p-act', onActivate);
      expect(onActivate).toHaveBeenCalledTimes(1);
      // Подписка хоста не удаляет pendingFolderFocus, чтобы StructureTab смогла его забрать.
      expect(hasPendingProjectFolderFocus('p-act')).toBe(true);

      const onFocus = vi.fn();
      const unsubFocus = subscribeProjectFolderFocus('p-act', onFocus);
      expect(onFocus).toHaveBeenCalledWith('n-10');
      expect(hasPendingProjectFolderFocus('p-act')).toBe(false);

      // 2. Повторный переход при уже открытой карточке вызывает оба подписчика.
      openProjectFolderViaBridge('p-act', 'n-11');
      expect(onActivate).toHaveBeenCalledTimes(2);
      expect(onFocus).toHaveBeenCalledWith('n-11');

      unsubFocus();
      unsubAct();
    } finally {
      unregister();
    }
  });

  it('CustomFieldEditor для заблокированного UNC-пути показывает имя файла и видимую подсказку (#558)', () => {
    render(
      <CustomFieldEditor
        definition={LINK_DEF}
        value="\\\\fileserver\\Projects\\OV1.1.pdf"
        refs={[]}
        disabled
        variant="inline"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.getByText('OV1.1.pdf')).toBeTruthy();
    expect(screen.getByText(ui.customFields.value.openInAppHint)).toBeTruthy();
  });
});
