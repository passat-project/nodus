// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, type ConversationListItem } from '@nodus/contracts';

import { stubLoadedImage } from '../../test/stub-loaded-image.js';
import { usePresenceStore } from '../socket/presence-store.js';
import { ConversationAvatar } from './conversation-avatar.js';

/**
 * Аватар БЕСЕДЫ (#726): у личного чата своего фото не бывает — показываем фото
 * собеседника из `membersPreview` (сервер отдаёт там всех, КРОМЕ зрителя).
 * Загруженный аватар беседы (группа/канал) остаётся приоритетным; группа без
 * своего аватара не подменяется лицом участника.
 */

const ME = '00000000-0000-4000-8000-0000000000e1';
const PEER_PHOTO = 'https://files.nodus.local/avatar/peer.png';
const GROUP_PHOTO = 'https://files.nodus.local/avatar/group.png';

const conv = (overrides: Partial<ConversationListItem> = {}): ConversationListItem => ({
  id: '00000000-0000-4000-8000-0000000000c1',
  type: 'direct',
  title: null,
  avatarUrl: null,
  myRole: 'member',
  permissions: {
    changeInfo: 'admin',
    addMembers: 'member',
    removeMembers: 'admin',
    post: 'member',
    manageSettings: 'owner',
  },
  draft: null,
  visibility: null,
  description: null,
  project: null,
  task: null,
  letter: null,
  membersPreview: [{ id: 'peer', displayName: 'Пётр Сидоров', avatarUrl: PEER_PHOTO }],
  membersCount: 2,
  lastMessage: null,
  lastActivityAt: null,
  unreadCount: 0,
  unread: EMPTY_UNREAD_BUCKETS,
  myLastReadSeq: 0,
  pinned: false,
  muted: false,
  snoozed: false,
  ...overrides,
});

const avatarImg = (root: Element) => root.querySelector('[data-slot="avatar"] img');
const fallbackText = (root: Element) =>
  root.querySelector('[data-slot="avatar-fallback"]')?.textContent ?? null;

let restoreImage: (() => void) | null = null;
afterEach(() => {
  restoreImage?.();
  restoreImage = null;
  cleanup();
});

describe('ConversationAvatar — фото собеседника в личном чате (#726)', () => {
  it('личный чат: фото из membersPreview (собеседник, id ≠ meId)', () => {
    restoreImage = stubLoadedImage();
    const { container } = render(<ConversationAvatar conversation={conv()} meId={ME} />);
    expect(avatarImg(container)?.getAttribute('src')).toBe(PEER_PHOTO);
  });

  it('личный чат без фото собеседника: инициалы', () => {
    const { container } = render(
      <ConversationAvatar
        conversation={conv({
          membersPreview: [{ id: 'peer', displayName: 'Пётр Сидоров', avatarUrl: null }],
        })}
        meId={ME}
      />,
    );
    expect(avatarImg(container)).toBeNull();
    expect(fallbackText(container)).toBe('ПС');
  });

  it('личный чат: собеседник определяется по membersPreview, а не по порядку', () => {
    restoreImage = stubLoadedImage();
    const { container } = render(
      <ConversationAvatar
        conversation={conv({
          membersPreview: [
            { id: ME, displayName: 'Я', avatarUrl: 'https://files.nodus.local/avatar/me.png' },
            { id: 'peer', displayName: 'Пётр Сидоров', avatarUrl: PEER_PHOTO },
          ],
        })}
        meId={ME}
      />,
    );
    expect(avatarImg(container)?.getAttribute('src')).toBe(PEER_PHOTO);
  });

  it('группа со своим аватаром: приоритет у фото беседы', () => {
    restoreImage = stubLoadedImage();
    const { container } = render(
      <ConversationAvatar
        conversation={conv({
          type: 'group',
          avatarUrl: GROUP_PHOTO,
          membersPreview: [{ id: 'peer', displayName: 'Пётр Сидоров', avatarUrl: PEER_PHOTO }],
        })}
        meId={ME}
      />,
    );
    expect(avatarImg(container)?.getAttribute('src')).toBe(GROUP_PHOTO);
  });

  it('группа без своего аватара: инициалы, лицо участника не подставляется', () => {
    const { container } = render(
      <ConversationAvatar
        conversation={conv({
          type: 'group',
          title: 'Проектировщики',
          membersPreview: [{ id: 'peer', displayName: 'Пётр Сидоров', avatarUrl: PEER_PHOTO }],
        })}
        meId={ME}
      />,
    );
    expect(avatarImg(container)).toBeNull();
    expect(fallbackText(container)).toBe('П');
  });

  it('presenceRing: точка 8px у личного чата, без точки у групп и Избранного (#1225)', () => {
    usePresenceStore.getState().reset();
    usePresenceStore.getState().setStatus('peer', 'online');
    usePresenceStore.getState().setStatus(ME, 'online');

    const direct = render(
      <ConversationAvatar conversation={conv()} meId={ME} presenceRing="card" />,
    );
    const dot = direct.container.querySelector('[data-presence="online"]');
    expect(dot).not.toBeNull();
    expect(dot?.className).toContain('size-[8px]');
    cleanup();

    // Группа — без точки присутствия (там свой глиф типа).
    const group = render(
      <ConversationAvatar conversation={conv({ type: 'group' })} meId={ME} presenceRing="card" />,
    );
    expect(group.container.querySelector('[data-presence]')).toBeNull();
    cleanup();

    // «Избранное» (чат с собой) — без точки присутствия.
    const notes = render(
      <ConversationAvatar
        conversation={conv({
          membersCount: 1,
          membersPreview: [{ id: ME, displayName: 'Я', avatarUrl: null }],
        })}
        meId={ME}
        presenceRing="card"
      />,
    );
    expect(notes.container.querySelector('[data-presence]')).toBeNull();
    usePresenceStore.getState().reset();
  });

  it('задача и письмо без фото: цветной квадрат с иконкой типа вместо инициалов (#1407, #1408)', () => {
    const taskView = render(
      <ConversationAvatar
        conversation={conv({
          type: 'task',
          task: {
            id: '00000000-0000-4000-8000-0000000000t1',
            number: 105,
            title: 'Разработать модель 3D',
            type: {
              id: '00000000-0000-4000-8000-000000001001',
              code: 'design',
              category: 'task',
              name: 'Проектирование',
              icon: 'drafting-compass',
              color: 'orange',
            },
          },
        })}
        meId={ME}
      />,
    );
    const taskTile = taskView.container.querySelector('[data-slot="process-type-identity-icon"]');
    expect(taskTile).not.toBeNull();
    expect(taskTile?.className).toContain('text-tone-orange');
    expect(fallbackText(taskView.container)).toBeNull();
    cleanup();

    const letterView = render(
      <ConversationAvatar
        conversation={conv({
          type: 'letter',
          letter: {
            id: '00000000-0000-4000-8000-0000000000l1',
            regNumber: 'Вх-2026/115',
            subject: 'Замечания по разделу КЖ',
            type: {
              id: '00000000-0000-4000-8000-000000002001',
              code: 'incoming',
              category: 'letter',
              name: 'Входящее',
              icon: 'file-text',
              color: 'info',
            },
          },
        })}
        meId={ME}
      />,
    );
    const letterTile = letterView.container.querySelector(
      '[data-slot="process-type-identity-icon"]',
    );
    expect(letterTile).not.toBeNull();
    expect(letterTile?.className).toContain('text-info');
    expect(fallbackText(letterView.container)).toBeNull();
    cleanup();

    // Без type — нейтральный квадрат с базовым глифом, но не инициалы.
    const fallbackTask = render(
      <ConversationAvatar
        conversation={conv({
          type: 'task',
          task: { id: '00000000-0000-4000-8000-0000000000t2', number: 106, title: 'Задача' },
        })}
        meId={ME}
      />,
    );
    const fallbackTile = fallbackTask.container.querySelector(
      '[data-slot="process-type-identity-icon"]',
    );
    expect(fallbackTile).not.toBeNull();
    expect(fallbackTile?.className).toContain('text-secondary-foreground');
    expect(fallbackText(fallbackTask.container)).toBeNull();
  });

  it('системные чаты компании (#1590): вместо букв-инициалов показываются фирменные глифы', () => {
    const generalView = render(
      <ConversationAvatar
        conversation={conv({
          type: 'group',
          title: 'Общий чат',
          systemKey: 'company_general',
        })}
        meId={ME}
      />,
    );
    const generalGlyph = generalView.container.querySelector(
      '[data-system-chat="company_general"]',
    );
    expect(generalGlyph).not.toBeNull();
    expect(generalGlyph?.className).toContain('text-info');
    expect(fallbackText(generalView.container)).toBeNull();
    cleanup();

    const newsView = render(
      <ConversationAvatar
        conversation={conv({
          type: 'project_channel',
          title: 'Новости компании',
          systemKey: 'company_news',
        })}
        meId={ME}
      />,
    );
    const newsGlyph = newsView.container.querySelector('[data-system-chat="company_news"]');
    expect(newsGlyph).not.toBeNull();
    expect(newsGlyph?.className).toContain('text-success');
    expect(fallbackText(newsView.container)).toBeNull();
  });
});
