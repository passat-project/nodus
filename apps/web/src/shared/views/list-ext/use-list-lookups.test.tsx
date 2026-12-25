// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, CustomFieldDefinition } from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import { useGroupKeyLabeler } from './use-list-lookups.js';

vi.mock('../../api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [] } }),
  useUsersList: () => ({ data: { items: [] } }),
}));
vi.mock('../../api/projects-list.js', () => ({ useProjectsList: () => ({ data: { items: [] } }) }));
vi.mock('../../api/task-stages.js', () => ({ useTaskStages: () => ({ data: [] }) }));
vi.mock('../../api/node-kinds.js', () => ({ useNodeKinds: () => ({ data: [] }) }));

const CF_DATETIME_ID = '44444444-4444-4444-8444-444444444444';
const definitions = [
  { id: CF_DATETIME_ID, type: 'datetime', name: 'Дата и время', settings: {} },
] as unknown as CustomFieldDefinition[];

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe('useGroupKeyLabeler — перевод ISO-момента в день компании (#1337)', () => {
  it('переводит ISO-момент через полночь в день компании по умолчанию (Europe/Minsk)', () => {
    const { result } = renderHook(() => useGroupKeyLabeler('task', definitions));
    const labeler = result.current;

    // 21:30Z — уже 00:30 следующего дня в Europe/Minsk (а не UTC-срез 2026-10-25).
    expect(labeler('deadline', '2026-10-25T21:30:00.000Z')).toBe('2026-10-26');
    expect(labeler(`cf.${CF_DATETIME_ID}`, '2026-10-25T21:30:00.000Z')).toBe('2026-10-26');
    expect(labeler('ind.11111111-1111-4111-8111-111111111111', '2026-10-25T21:30:00.000Z')).toBe(
      '2026-10-26',
    );
    // Уже нормализованный ключ дня остаётся без изменений.
    expect(labeler('deadline', '2026-10-26')).toBe('2026-10-26');
    expect(labeler('deadline', null)).toBe('');
  });

  it('реагирует на смену companyTimezone в auth-сторе', () => {
    const { result } = renderHook(() => useGroupKeyLabeler('task', definitions));
    expect(result.current('deadline', '2026-10-25T02:30:00.000Z')).toBe('2026-10-25');

    act(() => {
      useAuthStore.setState({
        user: { id: 'u-1', companyTimezone: 'America/New_York' } as AuthUser,
      });
    });
    // 02:30 UTC в Нью-Йорке (UTC-4) — ещё 24 октября.
    expect(result.current('deadline', '2026-10-25T02:30:00.000Z')).toBe('2026-10-24');
    expect(result.current(`cf.${CF_DATETIME_ID}`, '2026-10-25T02:30:00.000Z')).toBe('2026-10-24');
  });

  it('подписи групп письма: даты и «Без значения» (#1355)', () => {
    const { result } = renderHook(() => useGroupKeyLabeler('letter', []));
    expect(result.current('regDate', '2026-10-05')).toBe('2026-10-05');
    expect(result.current('deadline', '2026-10-20')).toBe('2026-10-20');
    // sentAt — момент: день компании (21:30Z = следующий день в Минске).
    expect(result.current('sentAt', '2026-10-25T21:30:00.000Z')).toBe('2026-10-26');
    // Пустой ключ — пустая подпись, потребитель подставит «Без значения».
    expect(result.current('deadline', null)).toBe('');
  });
});
