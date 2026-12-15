import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../app/router.js', () => ({
  router: { state: { location: { pathname: '/home' } }, navigate: vi.fn() },
}));
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => vi.fn() }));

import {
  takeMessengerConversation,
  takeMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import { router } from '../../../app/router.js';
import {
  openSourceCard,
  openSourceSection,
  sourceCardOf,
  sourceSectionOf,
} from './open-notification.js';

const CONV = '00000000-0000-4000-8000-0000000000e1';
const TASK = '00000000-0000-4000-8000-0000000000e2';
const THREAD = '00000000-0000-4000-8000-0000000000e3';
const WF = '00000000-0000-4000-8000-0000000000e4';

describe('openSourceCard (#719)', () => {
  it('уведомление о встрече ведёт в её карточку, а не в карточку брони', () => {
    expect(
      sourceCardOf({ sourceId: TASK, sourceType: 'calendar_event', conversationId: null }),
    ).toEqual({ kind: 'meeting', id: TASK });
    expect(
      sourceCardOf({ sourceId: TASK, sourceType: 'resource_booking', conversationId: null }),
    ).toEqual({ kind: 'booking', id: TASK });
  });
  it('мессенджер-источник пристаивает беседу и тред, карточка открывается', () => {
    const openCard = vi.fn();
    openSourceCard(openCard, { kind: 'messenger', id: CONV }, THREAD);

    expect(openCard).toHaveBeenCalledWith({ kind: 'messenger', id: CONV }, undefined);
    expect(takeMessengerConversation(CONV)).toBe(true);
    expect(takeMessengerThread(CONV)).toBe(THREAD);
  });

  it('уведомление без треда всё равно пристаивает беседу (вкладка по типу)', () => {
    const openCard = vi.fn();
    openSourceCard(openCard, { kind: 'messenger', id: CONV }, null);

    expect(takeMessengerConversation(CONV)).toBe(true);
    expect(takeMessengerThread(CONV)).toBeUndefined();
  });

  describe('task.deleted (#1545)', () => {
    it('удалённая задача без карточки: уведомление открывается в ридере, без 404-слайдера', () => {
      expect(
        sourceCardOf({
          sourceId: TASK,
          sourceType: 'task',
          conversationId: null,
          kind: 'task.deleted',
        }),
      ).toBeNull();
      // Без kind (старые снимки тостов) — прежнее поведение: карточка задачи.
      expect(sourceCardOf({ sourceId: TASK, sourceType: 'task', conversationId: null })).toEqual({
        kind: 'task',
        id: TASK,
      });
    });
  });

  it('карточка задачи не трогает пристойки мессенджера', () => {
    const openCard = vi.fn();
    openSourceCard(openCard, { kind: 'task', id: TASK }, null);

    expect(openCard).toHaveBeenCalledWith({ kind: 'task', id: TASK }, undefined);
    expect(takeMessengerConversation(TASK)).toBe(false);
  });
});

describe('источник-маршрут: правило отключилось (#448/#1110)', () => {
  it('карточки у маршрута нет — ссылка ведёт в «Автоматизацию» к типу по workflowId', () => {
    const item = { sourceId: WF, sourceType: 'workflow' as const, conversationId: null };
    expect(sourceCardOf(item)).toBeNull();
    expect(sourceSectionOf(item)).toEqual({ to: '/automation', search: { workflow: WF } });

    openSourceSection(item);
    expect(vi.mocked(router.navigate)).toHaveBeenCalledWith({
      to: '/automation',
      search: { workflow: WF },
    });
  });

  it('у «правило отключено» — тип + вкладка «Правила» с выбранным правилом', () => {
    const item = {
      sourceId: WF,
      sourceType: 'workflow' as const,
      conversationId: null,
      kind: 'rule_disabled' as const,
      ruleId: 'r-1',
    };
    expect(sourceSectionOf(item)).toEqual({
      to: '/automation',
      search: { workflow: WF, rule: 'r-1' },
    });
    openSourceSection(item);
    expect(vi.mocked(router.navigate)).toHaveBeenCalledWith({
      to: '/automation',
      search: { workflow: WF, rule: 'r-1' },
    });
  });

  it('у записей с карточкой раздела нет — они открываются карточкой', () => {
    expect(sourceSectionOf({ sourceType: 'task' })).toBeNull();
    expect(sourceSectionOf({ sourceType: 'letter' })).toBeNull();
    expect(sourceSectionOf({ sourceType: 'project' })).toBeNull();
    expect(sourceCardOf({ sourceId: TASK, sourceType: 'project', conversationId: null })).toEqual({
      kind: 'project',
      id: TASK,
    });
  });
});
