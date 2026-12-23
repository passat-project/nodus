import { describe, expect, it } from 'vitest';
import { FORM_DECOR_ID_PATTERN } from '@nodus/contracts';

import {
  appendItemsToRegion,
  clampInsert,
  itemId,
  leadingFixedCount,
  lockOf,
  moveItem,
  newDecor,
  patchBlock,
  patchDecorText,
  patchField,
  removeItem,
  setLock,
  type BuilderField,
  type BuilderItem,
} from './builder-model.js';

/** Модель редактора окна (#496): перестановка, правки, оформление, замки. */

const field = (key: string): BuilderField<{ required: boolean }> => ({
  kind: 'field',
  key,
  label: null,
  hint: null,
  width: 'full',
  extra: { required: false },
});
const keys = (items: readonly BuilderItem<unknown>[]) => items.map(itemId);

describe('редактор окна: список элементов', () => {
  const items = [field('a'), field('b'), field('c')];

  it('перестановка «перед индексом» — вниз и вверх, на место — без изменений', () => {
    expect(keys(moveItem(items, 0, 2))).toEqual(['f:b', 'f:a', 'f:c']);
    expect(keys(moveItem(items, 0, 3))).toEqual(['f:b', 'f:c', 'f:a']);
    expect(keys(moveItem(items, 2, 0))).toEqual(['f:c', 'f:a', 'f:b']);
    expect(keys(moveItem(items, 1, 1))).toEqual(['f:a', 'f:b', 'f:c']);
    expect(keys(moveItem(items, 1, 2))).toEqual(['f:a', 'f:b', 'f:c']);
  });

  it('правка поля сохраняет ввод как набран (хвостовой пробел не теряется), пустое — null; extra сливается', () => {
    const patched = patchField(items, 'b', {
      label: '  Кому выдаём ',
      hint: '   ',
      width: 'half',
      extra: { required: true },
    });
    expect(patched[1]).toMatchObject({
      label: '  Кому выдаём ',
      hint: null,
      width: 'half',
      extra: { required: true },
    });
    expect(patchField(patched, 'b', { label: 'Кому выдаём второй ' })[1]).toMatchObject({
      label: 'Кому выдаём второй ',
    });
    expect(patchField(patched, 'b', { label: '' })[1]).toMatchObject({ label: null });
    expect(patchField(patched, 'b', { label: '   ' })[1]).toMatchObject({ label: null });
  });

  it('оформление: id по контракту, текст правится, отступ без текста, удаление по id', () => {
    const heading = newDecor('heading');
    expect(heading.id).toMatch(FORM_DECOR_ID_PATTERN);
    expect(newDecor('gap')).not.toHaveProperty('text');
    const withHeading: BuilderItem<unknown>[] = [heading, ...items];
    expect(patchDecorText(withHeading, heading.id, 'Кому и что')[0]).toMatchObject({
      text: 'Кому и что',
    });
    expect(keys(removeItem(withHeading, heading.id))).toEqual(['f:a', 'f:b', 'f:c']);
  });

  it('замки: поставить, сменить «кто правит», снять', () => {
    const locked = setLock([], 'deadline', 'owners');
    expect(lockOf(locked, 'deadline')).toBe('owners');
    const stricter = setLock(locked, 'deadline', 'none');
    expect(stricter).toEqual([{ key: 'deadline', editors: 'none' }]);
    expect(setLock(stricter, 'deadline', null)).toEqual([]);
    expect(lockOf([], 'deadline')).toBeNull();
  });

  it('повторяемые блоки page_break: независимая правка по itemId и свободное перемешивание', () => {
    const pb1: BuilderItem<unknown> = {
      kind: 'block',
      block: 'page_break',
      id: 'dpage000001',
      label: 'Шаг 2',
      hint: null,
      extra: {},
    };
    const pb2: BuilderItem<unknown> = {
      kind: 'block',
      block: 'page_break',
      id: 'dpage000002',
      label: 'Шаг 3',
      hint: null,
      extra: {},
    };
    const list: BuilderItem<unknown>[] = [field('a'), pb1, pb2];
    const updated = patchBlock(list, itemId(pb2), { label: 'Исполнители' });
    expect(updated[1]).toMatchObject({ label: 'Шаг 2' });
    expect(updated[2]).toMatchObject({ label: 'Исполнители' });
    // Без allowInterleavedBlocks поле не проходит за границу блоков; с флагом — проходит
    expect(clampInsert(list, 0, 3, false)).toBe(1);
    expect(clampInsert(list, 0, 3, true)).toBe(3);
  });

  it('ведущие fixed-поля не двигаются, не удаляются, а палитра вставляет поля до блоков (W16-21)', () => {
    const fixedTitle: BuilderItem<unknown> = { ...field('title'), fixed: true };
    const block: BuilderItem<unknown> = {
      kind: 'block',
      block: 'time',
      label: null,
      hint: null,
      extra: {},
    };
    const list: BuilderItem<unknown>[] = [fixedTitle, field('a'), block];
    expect(leadingFixedCount(list)).toBe(1);
    expect(clampInsert(list, 1, 0, false)).toBe(1);
    expect(clampInsert(list, 0, 2, false)).toBe(0);
    expect(keys(removeItem(list, 'f:title'))).toEqual(['f:title', 'f:a', 'b:time']);
    expect(keys(appendItemsToRegion(list, [field('b')], false))).toEqual([
      'f:title',
      'f:a',
      'f:b',
      'b:time',
    ]);
  });
});
