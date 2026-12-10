import {
  KB_SYSTEM_GUIDE_SPACE_ID,
  type KbPageDetail,
  type KbSpaceListResponse,
  type KbTreeResponse,
} from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { ALL_TOOLS } from '../catalog.js';
import { kbGetPageTool, kbGetTreeTool, kbListSpacesTool } from './kb.tools.js';

/**
 * Юнит-тесты инструментов Agentic RAG Базы знаний (#1209):
 * список баз, дерево оглавления, полное и посекционное чтение статей.
 */

const SPACE_ID = KB_SYSTEM_GUIDE_SPACE_ID;
const FOLDER_ID = '00000000-0000-4000-8000-00000000b101';
const PAGE_ID = '00000000-0000-4000-8000-00000000b102';
const DRAFT_ID = '00000000-0000-4000-8000-00000000b199';

function makePageDetail(overrides: Partial<KbPageDetail> = {}): KbPageDetail {
  return {
    id: PAGE_ID,
    spaceId: SPACE_ID,
    spaceName: 'Руководство по Nodus',
    spaceKind: 'corporate',
    projectId: null,
    parentId: FOLDER_ID,
    kind: 'page',
    title: 'Учёт времени в задачах',
    contentMarkdown: [
      'Краткая вводная по учёту времени.',
      '',
      '## Запуск таймера',
      'Нажмите кнопку **Старт** в шапке задачи.',
      '',
      '### Остановка таймера',
      'Нажмите **Стоп** — запись сохранится автоматически.',
      '',
      '## Как исправить старую запись',
      'Откройте вкладку **Учёт времени** и нажмите на иконку редактирования.',
    ].join('\n'),
    contentSha: 'a'.repeat(64),
    status: 'published',
    sortOrder: 0,
    isPinned: true,
    version: 2,
    author: null,
    updatedBy: null,
    curator: null,
    breadcrumbs: [{ id: FOLDER_ID, kind: 'folder', title: 'Задачи' }],
    attachments: [
      {
        fileId: '00000000-0000-4000-8000-00000000f001',
        token: 'nodus-file://00000000-0000-4000-8000-00000000f001',
        name: 'timer-hint.png',
        mime: 'image/png',
        size: 1024,
        url: '/api/v1/files/00000000-0000-4000-8000-00000000f001/content?sig=secret-signature',
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ],
    publishedAt: '2026-12-01T10:00:00.000Z',
    archivedAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    access: { canRead: true, canEdit: false, canManage: false, readOnlyReason: 'system_managed' },
    ...overrides,
  };
}

describe('kb.list_spaces (#1209)', () => {
  it('строит запрос с фильтром kind и подсвечивает системное руководство', () => {
    expect(kbListSpacesTool.build?.({ kind: 'corporate' })).toEqual({
      path: '/kb/spaces',
      query: { kind: 'corporate' },
    });

    const data: KbSpaceListResponse = {
      items: [
        {
          id: SPACE_ID,
          kind: 'corporate',
          projectId: null,
          project: null,
          name: 'Руководство по Nodus',
          slug: 'rukovodstvo-po-nodus',
          description: 'Инструкции по всем модулям портала.',
          icon: 'book-open',
          tone: 1,
          readMode: 'all',
          editMode: 'restricted',
          projectEditMode: 'participants',
          curator: null,
          pageCount: 12,
          isSystem: true,
          archivedAt: null,
          updatedAt: '2026-12-01T10:00:00.000Z',
          access: {
            canRead: true,
            canEdit: false,
            canManage: false,
            readOnlyReason: 'system_managed',
          },
        },
      ],
    };
    const text = kbListSpacesTool.project?.(data, {}).text ?? '';
    expect(text).toContain('[Системное руководство по Nodus]');
    expect(text).toContain(SPACE_ID);
    expect(text).toContain('статей: 12');
    expect(text).toContain('search.query');
  });

  it('корректно обрабатывает пустой список баз', () => {
    const text = kbListSpacesTool.project?.({ items: [] }, {}).text ?? '';
    expect(text).toContain('Доступных баз знаний не найдено');
  });
});

describe('kb.get_tree (#1209)', () => {
  it('строит дерево только из опубликованных узлов и скрывает черновики/архив', () => {
    const data: KbTreeResponse = {
      spaceId: SPACE_ID,
      items: [
        {
          id: FOLDER_ID,
          spaceId: SPACE_ID,
          parentId: null,
          kind: 'folder',
          title: 'Начало работы',
          status: 'published',
          sortOrder: 0,
          isPinned: false,
          curatorId: null,
          version: 1,
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: PAGE_ID,
          spaceId: SPACE_ID,
          parentId: FOLDER_ID,
          kind: 'page',
          title: 'Добро пожаловать',
          status: 'published',
          sortOrder: 0,
          isPinned: true,
          curatorId: null,
          version: 1,
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: DRAFT_ID,
          spaceId: SPACE_ID,
          parentId: FOLDER_ID,
          kind: 'page',
          title: 'Секретный черновик',
          status: 'draft',
          sortOrder: 1,
          isPinned: false,
          curatorId: null,
          version: 1,
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
    };

    const text = kbGetTreeTool.project?.(data, { spaceId: SPACE_ID }).text ?? '';
    expect(text).toContain('- [Папка] Начало работы');
    expect(text).toContain('  - [Статья] Добро пожаловать ★');
    expect(text).toContain(PAGE_ID);
    expect(text).not.toContain('Секретный черновик');
    expect(text).toContain('kb.get_page');

    const subtree =
      kbGetTreeTool.project?.(data, { spaceId: SPACE_ID, parentId: FOLDER_ID }).text ?? '';
    expect(subtree).toContain('- [Статья] Добро пожаловать');
    expect(subtree).not.toContain('[Папка] Начало работы');
  });
});

describe('kb.get_page (#1209)', () => {
  it('читает всю статью целиком, строит оглавление глав и не утекает подписанный url вложения', () => {
    const text = kbGetPageTool.project?.(makePageDetail(), { pageId: PAGE_ID }).text ?? '';
    expect(text).toContain('Статья БЗ: «Учёт времени в задачах»');
    expect(text).toContain('Главы:');
    expect(text).toContain('## Запуск таймера');
    expect(text).toContain('## Как исправить старую запись');
    expect(text).toContain('timer-hint.png');
    // Подписанные URL вложений запрещены в промпте (ADR-0043/ADR-0050).
    expect(text).not.toContain('secret-signature');
    expect(text).toContain(`ui.open_entity kind="kb_page" id="${PAGE_ID}"`);
  });

  it('читает выбранную главу H2 вместе с вложенной H3 и добавляет headingSlug в подсказку ссылки', () => {
    const text =
      kbGetPageTool.project?.(makePageDetail(), {
        pageId: PAGE_ID,
        section: 'запуск таймера',
      }).text ?? '';
    expect(text).toContain('## Запуск таймера');
    expect(text).toContain('### Остановка таймера');
    expect(text).not.toContain('## Как исправить старую запись');
    expect(text).toContain('headingSlug="zapusk-taymera"');
  });

  it('сообщает, если запрошенная глава не найдена, и сохраняет список глав', () => {
    const text =
      kbGetPageTool.project?.(makePageDetail(), {
        pageId: PAGE_ID,
        section: 'несуществующая-глава',
      }).text ?? '';
    expect(text).toContain('не найдена');
    expect(text).toContain('Главы:');
  });

  it('обрезает сверхдлинную статью по лимиту и подсказывает дочитывание по section', () => {
    const huge = `## Глава 1\n\n${'А'.repeat(15_000)}`;
    const text =
      kbGetPageTool.project?.(makePageDetail({ contentMarkdown: huge }), { pageId: PAGE_ID })
        .text ?? '';
    expect(text).toContain('[текст сокращён по лимиту');
    expect(text).toContain('section');
  });

  it('все три инструмента БЗ зарегистрированы в каталоге на горячей полке', () => {
    for (const id of ['kb.list_spaces', 'kb.get_tree', 'kb.get_page']) {
      const tool = ALL_TOOLS.find((item) => item.id === id);
      expect(tool, id).toBeDefined();
      expect(tool?.module).toBe('kb');
      expect(tool?.hot).toBe(true);
      expect(tool?.featureFlag).toBe('kb');
    }
  });
});
