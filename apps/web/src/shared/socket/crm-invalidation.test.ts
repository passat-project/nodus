import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { CRM_EVENTS, PORTAL_SETTINGS_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { counterpartiesKeys } from '../counterparties/keys.js';
import { fileServersQueryKey } from '../desktop/file-servers-store.js';
import { pushCrmKeys } from './crm-invalidation.js';
import type { EchoAwareBatcher } from './echo-batcher.js';
import { invalidateAfterReconnect } from './socket-data-listeners.js';
import { DOMAIN_EVENTS } from './socket-domain-events.js';
import { dispatchDomainInvalidation } from './socket-domain-invalidation.js';

/** Создаёт шпион-батчер для проверки ключей инвалидации. */
function makeBatcher() {
  const pushed: { key: readonly unknown[]; tier: string }[] = [];
  const batcher = {
    push: vi.fn((key: readonly unknown[], tier: string) => {
      pushed.push({ key, tier });
    }),
    flush: vi.fn(),
    dispose: vi.fn(),
  };
  return { pushed, batcher };
}

describe('pushCrmKeys и кросс-инвалидация CRM / file-servers (W14-15, W14-18)', () => {
  it('все события CRM_EVENTS и FILE_SERVERS_UPDATED включены в DOMAIN_EVENTS', () => {
    for (const event of Object.values(CRM_EVENTS)) {
      expect(DOMAIN_EVENTS).toContain(event);
    }
    expect(DOMAIN_EVENTS).toContain(PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED);
  });

  it('CRM_EVENTS.COUNTERPARTY_CREATED и CONTACT_CHANGED инвалидируют pages, options и detail контрагента', () => {
    const qc = new QueryClient();
    for (const eventType of [CRM_EVENTS.COUNTERPARTY_CREATED, CRM_EVENTS.CONTACT_CHANGED]) {
      const { pushed, batcher } = makeBatcher();
      expect(pushCrmKeys(batcher as never, qc, eventType, { counterpartyId: 'cp-1' })).toBe(true);
      expect(pushed).toEqual([
        { key: [...counterpartiesKeys.all, 'pages'], tier: 'list' },
        { key: [...counterpartiesKeys.all, 'options'], tier: 'list' },
        { key: counterpartiesKeys.detail('cp-1'), tier: 'list' },
      ]);
    }
  });

  it('изменение/архив/восстановление контрагента инвалидирует списки, карточки писем и проектов', () => {
    const qc = new QueryClient();
    for (const eventType of [
      CRM_EVENTS.COUNTERPARTY_UPDATED,
      CRM_EVENTS.COUNTERPARTY_ARCHIVED,
      CRM_EVENTS.COUNTERPARTY_RESTORED,
    ]) {
      const { pushed, batcher } = makeBatcher();
      expect(pushCrmKeys(batcher as never, qc, eventType, { counterpartyId: 'cp-1' })).toBe(true);
      expect(pushed).toContainEqual({ key: [...counterpartiesKeys.all, 'pages'], tier: 'list' });
      expect(pushed).toContainEqual({ key: [...counterpartiesKeys.all, 'options'], tier: 'list' });
      expect(pushed).toContainEqual({ key: counterpartiesKeys.detail('cp-1'), tier: 'list' });
      expect(pushed).toContainEqual({ key: lettersKeys.lists(), tier: 'list' });
      expect(pushed).toContainEqual({ key: lettersKeys.detailsAll(), tier: 'list' });
      expect(pushed).toContainEqual({ key: projectsKeys.journals(), tier: 'list' });
      expect(pushed).toContainEqual({ key: projectsKeys.options(), tier: 'list' });
      expect(pushed).toContainEqual({ key: projectsKeys.detailsAll(), tier: 'list' });
    }
  });

  it('CRM_EVENTS.COUNTERPARTY_DELETED удаляет деталь из кэша без батча detail и инвалидирует связанные списки', () => {
    const qc = new QueryClient();
    const removeSpy = vi.spyOn(qc, 'removeQueries');
    const { pushed, batcher } = makeBatcher();

    expect(
      pushCrmKeys(batcher as never, qc, CRM_EVENTS.COUNTERPARTY_DELETED, {
        counterpartyId: 'cp-1',
      }),
    ).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith({ queryKey: counterpartiesKeys.detail('cp-1') });
    expect(pushed).toContainEqual({ key: [...counterpartiesKeys.all, 'pages'], tier: 'list' });
    expect(pushed).toContainEqual({ key: [...counterpartiesKeys.all, 'options'], tier: 'list' });
    expect(pushed).not.toContainEqual({ key: counterpartiesKeys.detail('cp-1'), tier: 'list' });
    expect(pushed).toContainEqual({ key: lettersKeys.lists(), tier: 'list' });
    expect(pushed).toContainEqual({ key: lettersKeys.detailsAll(), tier: 'list' });
    expect(pushed).toContainEqual({ key: projectsKeys.detailsAll(), tier: 'list' });
  });

  it('чужое событие возвращает false', () => {
    const qc = new QueryClient();
    const { pushed, batcher } = makeBatcher();
    expect(pushCrmKeys(batcher as never, qc, 'task.updated', { counterpartyId: 'cp-1' })).toBe(
      false,
    );
    expect(pushed).toEqual([]);
  });

  it('dispatchDomainInvalidation обрабатывает FILE_SERVERS_UPDATED и CRM_EVENTS', () => {
    const qc = new QueryClient();
    const { pushed, batcher } = makeBatcher();
    const fsEnvelope: RealtimeEnvelope = {
      seq: 1,
      ts: '2026-12-22T10:00:00Z',
      type: PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED,
      payload: { count: 2 },
    };
    dispatchDomainInvalidation(
      batcher as unknown as EchoAwareBatcher,
      qc,
      fsEnvelope,
      fsEnvelope.payload as Record<string, unknown>,
    );
    expect(pushed).toContainEqual({ key: fileServersQueryKey, tier: 'list' });

    const crmEnvelope: RealtimeEnvelope = {
      seq: 2,
      ts: '2026-12-22T10:00:01Z',
      type: CRM_EVENTS.COUNTERPARTY_UPDATED,
      payload: { counterpartyId: 'cp-9' },
    };
    dispatchDomainInvalidation(
      batcher as unknown as EchoAwareBatcher,
      qc,
      crmEnvelope,
      crmEnvelope.payload as Record<string, unknown>,
    );
    expect(pushed).toContainEqual({ key: counterpartiesKeys.detail('cp-9'), tier: 'list' });
    expect(pushed).toContainEqual({ key: lettersKeys.detailsAll(), tier: 'list' });
  });

  it('invalidateAfterReconnect дочитывает контрагентов и файловые серверы', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined);
    invalidateAfterReconnect(qc);
    expect(spy).toHaveBeenCalledWith({ queryKey: counterpartiesKeys.all });
    expect(spy).toHaveBeenCalledWith({ queryKey: fileServersQueryKey });
  });
});
