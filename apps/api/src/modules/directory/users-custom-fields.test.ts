import { describe, expect, it, vi } from 'vitest';
import type { UserCard } from '@nodus/contracts';

import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import { cardWithRefs } from './users-custom-fields.js';

/** #814: ссылки карточки гидрируются глазами зрителя, а осиротевшие ключи
 *  (определение удалено, уборка-событие потерялось) наружу не отдаются. */

const ACTOR = { id: 'actor-1', permissions: [] };

function card(customFields: Record<string, string>): UserCard {
  return { id: 'user-1', customFields } as unknown as UserCard;
}

function registryMock(definitionIds: string[]) {
  const registry = {
    definitions: vi.fn(async () => definitionIds.map((id) => ({ id }))),
    refs: vi.fn(async () => []),
  };
  return registry as unknown as CustomFieldRegistry & typeof registry;
}

describe('cardWithRefs (#814)', () => {
  it('осиротевший ключ не отдаётся, действующие значения остаются', async () => {
    const registry = registryMock(['known']);
    const result = await cardWithRefs(
      card({ known: 'Юрист', orphan: 'Удалённое' }),
      registry,
      ACTOR,
    );
    expect(result.customFields).toEqual({ known: 'Юрист' });
    expect(registry.refs).toHaveBeenCalledWith({ known: 'Юрист' }, ACTOR);
  });

  it('пустые значения — без запроса реестра', async () => {
    const registry = registryMock([]);
    const result = await cardWithRefs(card({}), registry, ACTOR);
    expect(result.customFields).toEqual({});
    expect(registry.definitions).not.toHaveBeenCalled();
  });

  it('актёр без directory.read: значения есть, имена ссылок не гидрируются', async () => {
    const registry = registryMock(['known']);
    const result = await cardWithRefs(card({ known: 'user-uuid' }), registry, ACTOR, {
      hydrateRefs: false,
    });
    expect(result.customFields).toEqual({ known: 'user-uuid' });
    expect(registry.refs).not.toHaveBeenCalled();
  });
});
