// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, CustomFieldRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { registerCardBridge } from '../lib/card-bridge.js';
import { useFileServersStore } from '../desktop/file-servers-store.js';
import { CustomFieldValueView, refsById } from './value-view.js';

/** Значение атрибута в карточке/списке (#431, Р6 #631): форматирование по
 *  типу, имена из refs («Запись недоступна»), чипы вариантов с тоном,
 *  ссылки открываются, пути копируются, переход в карточку — через мост. */
const NBSP = /[\u00a0\u202f]/g;

const FIELD = '55000000-0000-4000-8000-000000000001';

function definition(
  type: CustomFieldDefinition['type'],
  extra: Partial<CustomFieldDefinition> = {},
) {
  return {
    id: FIELD,
    number: 1,
    type,
    name: 'Поле',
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
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  } satisfies CustomFieldDefinition;
}

function ref(id: string, extra: Partial<CustomFieldRef> = {}): CustomFieldRef {
  return { kind: 'user', id, name: `Имя ${id}`, avatarUrl: null, archived: false, ...extra };
}

const TASK_REF = ref('55000000-0000-4000-8000-0000000000aa', { kind: 'task' });
const ARCHIVED_TASK = ref('55000000-0000-4000-8000-0000000000ab', { kind: 'task', archived: true });

function view(
  type: CustomFieldDefinition['type'],
  value: unknown,
  refs: CustomFieldRef[] = [],
  props: { interactive?: boolean; wrap?: boolean; compact?: boolean; multiple?: boolean } = {},
) {
  const { multiple, ...rest } = props;
  return render(
    <CustomFieldValueView
      definition={definition(type, {
        settings: {
          ...(type === 'number' ? { precision: 2 } : {}),
          ...(multiple ? { multiple: true } : {}),
        },
      })}
      value={value as never}
      refs={refsById(refs)}
      {...rest}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.nodusDesktop;
  useFileServersStore.setState({ servers: [], loaded: false });
});

describe('refsById', () => {
  it('карта ссылок по id', () => {
    const map = refsById([TASK_REF, ARCHIVED_TASK]);
    expect(map.get(TASK_REF.id)).toBe(TASK_REF);
    expect(map.size).toBe(2);
  });
});

describe('скалярные типы', () => {
  it('пустое значение — «Не задано» (undefined и null)', () => {
    view('text', undefined);
    expect(screen.getByText(ui.customFields.value.empty)).toBeTruthy();
    cleanup();
    view('text', null);
    expect(screen.getByText(ui.customFields.value.empty)).toBeTruthy();
  });

  it('текст и многострочный текст — как есть', () => {
    view('text', '№ 118-2026');
    expect(screen.getByText('№ 118-2026')).toBeTruthy();
    cleanup();
    view('long_text', 'строка 1\nстрока 2');
    expect(document.querySelector('.whitespace-pre-line')?.textContent).toBe('строка 1\nстрока 2');
  });

  it('число — группы разрядов и запятая по точности', () => {
    view('number', 1234.5);
    expect(
      screen.getAllByText((_, element) => element?.textContent?.replace(NBSP, ' ') === '1 234,50')
        .length,
    ).toBeGreaterThan(0);
  });

  it('деньги — сумма и валюта из refs', () => {
    const currency = ref('55000000-0000-4000-8000-0000000000cc', {
      kind: 'dictionary_item',
      name: 'BYN',
    });
    view('money', { amount: 1000, currencyId: currency.id }, [currency]);
    expect(
      screen.getAllByText(
        (_, element) => element?.textContent?.replace(NBSP, ' ') === '1 000,00 BYN',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('дата, дата-время, продолжительность, флаг', () => {
    view('date', '2026-10-25');
    expect(screen.getByText('25.10.2026')).toBeTruthy();
    cleanup();
    view('datetime', '2026-10-25T10:05:00.000Z');
    expect(screen.getByText(/^25\.10\.2026 \d{2}:05$/)).toBeTruthy();
    cleanup();
    view('duration', 90);
    expect(screen.getByText('1:30')).toBeTruthy();
    cleanup();
    view('bool', true);
    expect(screen.getByText(ui.customFields.value.yes)).toBeTruthy();
  });
});

describe('варианты списков (Р6 #631)', () => {
  const withColor = ref('55000000-0000-4000-8000-0000000000d1', {
    kind: 'dictionary_item',
    name: 'Проектирование',
    color: 'info',
  });
  const plain = ref('55000000-0000-4000-8000-0000000000d2', {
    kind: 'dictionary_item',
    name: 'ОВ',
    color: null,
  });

  it('вариант с цветом — чип с точкой тона', () => {
    view('enum', withColor.id, [withColor]);
    expect(screen.getByText('Проектирование')).toBeTruthy();
    // Точка-индикатор тона присутствует (aria-hidden).
    expect(document.querySelector('span[aria-hidden].rounded-full')).toBeTruthy();
  });

  it('вариант без цвета — нейтральная строка', () => {
    view('enum', plain.id, [plain]);
    expect(screen.getByText('ОВ')).toBeTruthy();
    expect(document.querySelector('span[aria-hidden].rounded-full')).toBeNull();
  });

  it('недоступный вариант — «Запись недоступна»', () => {
    view('enum', '55000000-0000-4000-8000-0000000000ff', []);
    expect(screen.getByText(ui.customFields.block.unavailable)).toBeTruthy();
  });

  it('enum с multiple — 1 чип + +1, в поповере — все выбранные и затёртый id', () => {
    view('enum', [withColor.id, '55000000-0000-4000-8000-0000000000ff'], [withColor], {
      multiple: true,
    });
    expect(screen.getByText('Проектирование')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getByText(ui.customFields.block.unavailable)).toBeTruthy();
  });
});

describe('ссылки на записи (Р5)', () => {
  it('открытая запись — кнопка-переход через мост карточек', () => {
    const opened: unknown[] = [];
    const unregister = registerCardBridge((ref) => opened.push(ref));

    view('task', TASK_REF.id, [TASK_REF]);
    const button = screen.getByRole('button', { name: TASK_REF.name! });
    fireEvent.click(button);
    expect(opened).toEqual([{ kind: 'task', id: TASK_REF.id }]);

    unregister();
  });

  it('interactive=false — имя без кнопки (триггер редактора)', () => {
    view('task', TASK_REF.id, [TASK_REF], { interactive: false });
    expect(screen.getByText(TASK_REF.name!)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('архивная запись — имя без перехода, недоступная — заглушка', () => {
    view('task', ARCHIVED_TASK.id, [ARCHIVED_TASK]);
    expect(screen.getByText(ARCHIVED_TASK.name!)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    const hidden = ref('55000000-0000-4000-8000-0000000000ac', { name: null });
    view('user', hidden.id, [hidden]);
    expect(screen.getByText(ui.customFields.block.unavailable)).toBeTruthy();
    cleanup();
    // Удалённая цель отличается от недоступной (Р5): archived + без имени.
    const deleted = ref('55000000-0000-4000-8000-0000000000af', {
      name: null,
      archived: true,
    });
    view('task', deleted.id, [deleted]);
    expect(screen.getByText(ui.customFields.block.deleted)).toBeTruthy();
  });

  it('папка — имя без перехода (карточки нет)', () => {
    const node = ref('55000000-0000-4000-8000-0000000000ad', { kind: 'node' });
    view('node', node.id, [node]);
    expect(screen.getByText(node.name!)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('user с multiple — 1 чип + +1, по клику на +1 видны все выбранные', () => {
    const first = ref('55000000-0000-4000-8000-0000000000ae');
    const second = ref('55000000-0000-4000-8000-0000000000af');
    view('user', [first.id, second.id], [first, second], { multiple: true });
    expect(screen.getByText(first.name!)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getByText(second.name!)).toBeTruthy();
  });
});

describe('ссылка или путь (Р11)', () => {
  it('URL — якорь в новой вкладке с noopener', () => {
    view('link', 'https://example.com/docs');
    const anchor = screen.getByRole('link') as HTMLAnchorElement;
    expect(anchor.href).toBe('https://example.com/docs');
    expect(anchor.target).toBe('_blank');
    expect(anchor.rel).toBe('noopener noreferrer');
  });

  it('URL без interactive — моно-текст без якоря', () => {
    view('link', 'https://example.com/docs', [], { interactive: false });
    expect(screen.getByText('https://example.com/docs')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('сетевой путь — кнопка копирования в буфер', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });

    const path = '\\\\server\\share';
    view('link', path);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.value.copyPath }));
    expect(writeText).toHaveBeenCalledWith(path);
  });

  it('отказ буфера не роняет строку', () => {
    const writeText = vi.fn(() => Promise.reject(new Error('denied')));
    Object.assign(navigator, { clipboard: { writeText } });

    view('link', '\\\\server\\share');
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.value.copyPath }));
    expect(writeText).toHaveBeenCalled();
  });

  it('ни URL, ни путь — текст как есть', () => {
    view('link', 'пример без схемы');
    expect(screen.getByText('пример без схемы')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('в браузере — копирование и подсказка «Открыть в приложении»', () => {
    view('link', '\\\\FS01\\Projects\\план.pdf');
    expect(screen.getByRole('button', { name: ui.customFields.value.copyPath })).toBeTruthy();
    expect(screen.getByRole('img', { name: ui.customFields.value.openInAppHint })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
  });

  it('старая оболочка без команд — копирование и подсказка об обновлении', () => {
    window.nodusDesktop = { shellVersion: '1.0.19', platform: 'windows' } as never;
    view('link', '\\\\FS01\\Projects\\план.pdf');
    expect(screen.getByRole('button', { name: ui.customFields.value.copyPath })).toBeTruthy();
    expect(screen.getByRole('img', { name: ui.customFields.value.updateAppHint })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
  });

  it('оболочка + разрешённый сервер: «Открыть» и «Показать в папке»', async () => {
    const openUncPath = vi.fn(async () => undefined);
    const revealUncPath = vi.fn(async () => undefined);
    window.nodusDesktop = {
      shellVersion: '1.0.39',
      platform: 'windows',
      openUncPath,
      revealUncPath,
      syncFileServersPolicy: vi.fn(async () => undefined),
    } as never;
    useFileServersStore.setState({ servers: ['\\\\FS01\\Projects'], loaded: true });
    const path = '\\\\FS01\\Projects\\план.pdf';

    view('link', path);
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.value.openPath }));
    await vi.waitFor(() => expect(openUncPath).toHaveBeenCalledWith(path));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.value.revealPath }));
    await vi.waitFor(() => expect(revealUncPath).toHaveBeenCalledWith(path));
  });

  it('исполняемый файл — только «Показать в папке»', () => {
    window.nodusDesktop = {
      shellVersion: '1.0.39',
      platform: 'windows',
      openUncPath: vi.fn(async () => undefined),
      revealUncPath: vi.fn(async () => undefined),
      syncFileServersPolicy: vi.fn(async () => undefined),
    } as never;
    useFileServersStore.setState({ servers: ['\\\\FS01\\Projects'], loaded: true });

    view('link', '\\\\FS01\\Projects\\setup.exe');
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
    expect(screen.getByRole('button', { name: ui.customFields.value.revealPath })).toBeTruthy();
  });

  it('чужой сервер — копирование и подсказка «Сервер не разрешён»', () => {
    window.nodusDesktop = {
      shellVersion: '1.0.39',
      platform: 'windows',
      openUncPath: vi.fn(async () => undefined),
      revealUncPath: vi.fn(async () => undefined),
      syncFileServersPolicy: vi.fn(async () => undefined),
    } as never;
    useFileServersStore.setState({ servers: ['\\\\FS01\\Projects'], loaded: true });

    view('link', '\\\\FS02\\Secret\\план.pdf');
    expect(screen.getByRole('button', { name: ui.customFields.value.copyPath })).toBeTruthy();
    expect(
      screen.getByRole('img', { name: ui.customFields.value.serverNotAllowedHint }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: ui.customFields.value.openPath })).toBeNull();
  });
});
