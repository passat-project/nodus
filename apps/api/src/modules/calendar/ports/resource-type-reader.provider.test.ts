import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, RESOURCE_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { ResourceTypeReaderProvider } from './resource-type-reader.provider.js';

/** Идентификаторы для тестовых сущностей. */
const TYPE_ID = '00000000-0000-4000-8000-000000000010';
const FIELD_ID = '00000000-0000-4000-8000-000000000020';

describe('ResourceTypeReaderProvider', () => {
  const repo = {
    findAll: vi.fn(),
    findById: vi.fn(),
    countBookingsWithField: vi.fn(),
    removeFieldFromForms: vi.fn(),
  };
  const events = { emit: vi.fn() };
  const flags = { isEnabled: vi.fn() };
  let provider: ResourceTypeReaderProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    flags.isEnabled.mockResolvedValue(true);
    events.emit.mockResolvedValue(undefined);
    provider = new ResourceTypeReaderProvider(repo as never, events as never, flags as never);
  });

  it('listRefs возвращает пустой массив при выключенном флаге calendar', async () => {
    flags.isEnabled.mockResolvedValue(false);
    const result = await provider.listRefs();
    expect(result).toEqual([]);
    expect(repo.findAll).not.toHaveBeenCalled();
  });

  it('listRefs маппит найденные типы и работает без переданного FeatureFlagService', async () => {
    const noFlagProvider = new ResourceTypeReaderProvider(repo as never, events as never);
    const archivedAt = new Date('2026-12-01T10:00:00.000Z');
    repo.findAll.mockResolvedValue([
      { id: TYPE_ID, name: 'Авто', icon: 'Car', color: 'blue', archivedAt: null },
      { id: 't2', name: 'Архив', icon: 'Box', color: 'slate', archivedAt },
    ]);

    const result = await noFlagProvider.listRefs([TYPE_ID, 't2']);
    expect(repo.findAll).toHaveBeenCalledWith(
      { includeArchived: true, ids: [TYPE_ID, 't2'] },
      undefined,
    );
    expect(result).toEqual([
      { id: TYPE_ID, name: 'Авто', icon: 'Car', color: 'blue', archivedAt: null },
      {
        id: 't2',
        name: 'Архив',
        icon: 'Box',
        color: 'slate',
        archivedAt: archivedAt.toISOString(),
      },
    ]);
  });

  it('assertBindable выбрасывает ошибку при выключенном флаге, отсутствии или архиве типа', async () => {
    flags.isEnabled.mockResolvedValueOnce(false);
    await expect(provider.assertBindable(TYPE_ID)).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
    });

    repo.findById.mockResolvedValueOnce(null);
    await expect(provider.assertBindable(TYPE_ID)).rejects.toBeInstanceOf(DomainException);

    repo.findById.mockResolvedValueOnce({ id: TYPE_ID, archivedAt: new Date() });
    await expect(provider.assertBindable(TYPE_ID)).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
    });

    repo.findById.mockResolvedValueOnce({ id: TYPE_ID, archivedAt: null });
    await expect(provider.assertBindable(TYPE_ID)).resolves.toBeUndefined();
  });

  it('countBookingsWithField учитывает флаг модуля и делегирует в репозиторий', async () => {
    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await provider.countBookingsWithField(FIELD_ID)).toBe(0);

    repo.countBookingsWithField.mockResolvedValueOnce(7);
    expect(await provider.countBookingsWithField(FIELD_ID)).toBe(7);
    expect(repo.countBookingsWithField).toHaveBeenCalledWith(FIELD_ID, undefined);
  });

  it('listFormsUsingField возвращает только типы, в форме которых есть указанный fieldId', async () => {
    flags.isEnabled.mockResolvedValueOnce(false);
    expect(await provider.listFormsUsingField(FIELD_ID)).toEqual([]);

    repo.findAll.mockResolvedValueOnce([
      {
        id: TYPE_ID,
        name: 'Авто',
        formJson: { fields: [{ kind: 'field', fieldId: FIELD_ID, state: 'optional' }] },
      },
      {
        id: 't2',
        name: 'Без поля',
        formJson: { fields: [{ kind: 'section', title: 'Секция' }] },
      },
      { id: 't3', name: 'Битая форма', formJson: null },
    ]);

    const result = await provider.listFormsUsingField(FIELD_ID);
    expect(result).toEqual([{ resourceTypeId: TYPE_ID, name: 'Авто' }]);
  });

  it('removeFieldFromForms чистит формы безусловно (даже при выключенном флаге) и эмитит TYPE_CHANGED с actorId=null', async () => {
    flags.isEnabled.mockResolvedValue(false);
    const tx = { tag: 'tx' } as never;
    repo.removeFieldFromForms.mockResolvedValue([TYPE_ID, 't2']);

    await provider.removeFieldFromForms(FIELD_ID, [TYPE_ID, 't2'], tx);

    expect(repo.removeFieldFromForms).toHaveBeenCalledWith(FIELD_ID, [TYPE_ID, 't2'], tx);
    expect(events.emit).toHaveBeenCalledTimes(2);
    expect(events.emit).toHaveBeenNthCalledWith(
      1,
      tx,
      RESOURCE_EVENTS.TYPE_CHANGED,
      { typeId: TYPE_ID, change: 'updated' },
      { actorId: null, aggregateType: 'resource_type', aggregateId: TYPE_ID },
    );
  });
});
