import { describe, expect, it, vi } from 'vitest';

import { EmployeeFieldValuesCleanupHandler } from './employee-field-values-cleanup.handler.js';

/**
 * Уборка значений атрибута сотрудника (#814): событие удаления определения
 * чистит `users.custom_fields` через репозиторий directory; другие изменения
 * реестра не трогают карточки; повторная доставка идемпотентна.
 */

const FIELD = '11111111-1111-4111-8111-111111111111';

function makeHandler() {
  const users = { removeCustomFieldValues: vi.fn(async () => 3) };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const handler = new EmployeeFieldValuesCleanupHandler(users as never, logger as never);
  return { handler, users, logger };
}

describe('EmployeeFieldValuesCleanupHandler (#814)', () => {
  it('deleted — чистит значения удалённого атрибута пачками', async () => {
    const { handler, users } = makeHandler();
    await handler.handle({
      payload: { definitionId: FIELD, change: 'deleted', fields: [] },
    } as never);
    expect(users.removeCustomFieldValues).toHaveBeenCalledWith(FIELD);
  });

  it('updated/created и битый payload — без записи', async () => {
    const { handler, users } = makeHandler();
    await handler.handle({ payload: { definitionId: FIELD, change: 'updated' } } as never);
    await handler.handle({ payload: { definitionId: 'нет-uuid', change: 'deleted' } } as never);
    expect(users.removeCustomFieldValues).not.toHaveBeenCalled();
  });
});
