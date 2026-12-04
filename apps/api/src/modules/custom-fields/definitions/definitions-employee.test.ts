import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { makeService, ROW, row } from './definitions-service.test-kit.js';

/**
 * «Карточка сотрудника» (#814) в сервисе реестра: место использования внутри
 * bindings, а не вид атрибута. Вынесено из definitions.service.test.ts ради
 * лимита строк (I5); моки — общий test-kit.
 */

describe('DefinitionsService: «Карточка сотрудника» (#814)', () => {
  const employeeCard = {
    type: 'text',
    name: 'Юридическая должность',
    reportIndexed: false,
    isCompany: false,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      employeeCard: true,
    },
  };

  it('создание пишет employeeCard в колонку и событие его несёт', async () => {
    const { service, definitions, eventBus } = makeService();
    await service.create(employeeCard as never, 'actor-1');
    expect(definitions.create).toHaveBeenCalledWith(
      expect.objectContaining({ employeeCard: true, isCompany: false }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'custom_field.definition_changed',
      expect.objectContaining({ fields: expect.arrayContaining(['employeeCard']) }),
      expect.anything(),
    );
  });

  it('обязательный при приглашении: создаётся только с карточкой сотрудника', async () => {
    const { service, definitions, eventBus } = makeService();
    await service.create({ ...employeeCard, requiredOnInvite: true } as never, 'actor-1');
    expect(definitions.create).toHaveBeenCalledWith(
      expect.objectContaining({ employeeCard: true, requiredOnInvite: true }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'custom_field.definition_changed',
      expect.objectContaining({ fields: expect.arrayContaining(['requiredOnInvite']) }),
      expect.anything(),
    );
  });

  it('обязательный при приглашении без карточки — 422 required_without_employee', async () => {
    const { service, definitions } = makeService();
    await expect(
      service.create(
        {
          ...employeeCard,
          bindings: { ...employeeCard.bindings, employeeCard: false },
          requiredOnInvite: true,
        } as never,
        'actor-1',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      details: { reason: 'required_without_employee' },
    });
    expect(definitions.create).not.toHaveBeenCalled();
  });

  it('правка: снятие карточки требует явного снятия обязательности', async () => {
    const { service, definitions } = makeService();
    definitions.findById.mockResolvedValue(row({ employeeCard: true, requiredOnInvite: true }));
    await expect(
      service.update(
        ROW.id,
        {
          bindings: {
            processTypeIds: [],
            projectTypeIds: [],
            nodeKindIds: [],
            employeeCard: false,
          },
        } as never,
        'actor-1',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      details: { reason: 'required_without_employee' },
    });

    await service.update(
      ROW.id,
      {
        bindings: {
          processTypeIds: [],
          projectTypeIds: [],
          nodeKindIds: [],
          employeeCard: false,
        },
        requiredOnInvite: false,
      } as never,
      'actor-1',
    );
    expect(definitions.update).toHaveBeenCalledWith(
      ROW.id,
      expect.objectContaining({ employeeCard: false, requiredOnInvite: false }),
      expect.anything(),
    );
  });

  it('счётчик в карточке сотрудника — 422 VALIDATION_FAILED reason employee_counter', async () => {
    const { service, definitions } = makeService();
    await expect(
      service.create({ ...employeeCard, type: 'counter' } as never, 'actor-1'),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { reason: 'employee_counter' },
      httpStatus: 422,
    });
    expect(definitions.create).not.toHaveBeenCalled();
  });

  it('глобальная переменная вместе с карточкой — 422 CUSTOM_FIELD_BINDING_INVALID', async () => {
    const { service, definitions } = makeService();
    await expect(
      service.create({ ...employeeCard, isCompany: true } as never, 'actor-1'),
    ).rejects.toMatchObject({
      code: ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      details: { reason: 'employee_company' },
    });
    expect(definitions.create).not.toHaveBeenCalled();
  });

  it('умолчание и отчёты в карточке разрешены — механики мест-записей', async () => {
    const { service, definitions } = makeService();
    await service.create(
      {
        ...employeeCard,
        defaultValue: { kind: 'static', value: 'Юрист' },
        reportIndexed: true,
      } as never,
      'actor-1',
    );
    expect(definitions.create).toHaveBeenCalledWith(
      expect.objectContaining({ employeeCard: true, reportIndexed: true }),
      expect.anything(),
    );
  });

  it('карточка сотрудника вместе с типом задачи — привязка сохраняется', async () => {
    const { service, definitions } = makeService();
    await service.create(
      {
        ...employeeCard,
        bindings: { ...employeeCard.bindings, processTypeIds: ['t-1'] },
      } as never,
      'actor-1',
    );
    expect(definitions.replaceTargets).toHaveBeenCalledWith(
      expect.anything(),
      'process_type',
      ['t-1'],
      expect.anything(),
    );
    expect(definitions.create).toHaveBeenCalledWith(
      expect.objectContaining({ employeeCard: true }),
      expect.anything(),
    );
  });

  it('правка: снятие галочки employeeCard уходит в bindings и колонку', async () => {
    const { service, definitions } = makeService();
    definitions.findById.mockResolvedValue(row({ employeeCard: true }));
    await service.update(
      ROW.id,
      {
        bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
      } as never,
      'actor-1',
    );
    expect(definitions.update).toHaveBeenCalledWith(
      ROW.id,
      expect.objectContaining({ employeeCard: false }),
      expect.anything(),
    );
  });

  it('правка: счётчик с отмеченной карточкой — 422 employee_counter', async () => {
    const { service, definitions } = makeService();
    definitions.findById.mockResolvedValue(row({ employeeCard: true, type: 'counter' }));
    await expect(
      service.update(
        ROW.id,
        {
          bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
        } as never,
        'actor-1',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { reason: 'employee_counter' },
    });
  });

  it('гонка: конкурентная смена типа на счётчик закрывает галочку под локом', async () => {
    const { service, definitions } = makeService();
    // Пре-чтение видит text, а под локом реестра строка уже counter —
    // guard обязан смотреть fresh, а не устаревший снимок.
    definitions.findById.mockResolvedValueOnce(row()).mockResolvedValue(row({ type: 'counter' }));
    await expect(
      service.update(
        ROW.id,
        {
          bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: true },
        } as never,
        'actor-1',
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { reason: 'employee_counter' },
    });
  });
});
