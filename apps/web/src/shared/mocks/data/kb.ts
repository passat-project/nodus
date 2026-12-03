import {
  extractPlainTextFromMarkdown,
  type KbPageAttachment,
  type KbPageDetail,
  type KbPageRevisionDetail,
  type KbSpaceAccessRule,
  type KbSpaceDetail,
  type KbSpaceKind,
  type KbSpaceSummary,
  type KbTreeItem,
} from '@nodus/contracts';

import { demoProjectRows } from './projects.js';
import { demoUserListItems } from './users.js';
import {
  mapMockPageDetail,
  mapMockSpaceDetail,
  mapMockSpaceSummary,
  mapMockTreeItem,
} from './kb-mappers.js';

/**
 * Демо-данные и ленивое in-memory хранилище модуля «База знаний» (#1208).
 * Расположено в `shared/mocks/data/` по канону проекта, чтобы и MSW-хендлеры БЗ,
 * и мок-корпус единого поиска `Ctrl+K` читали один источник без cross-feature импортов.
 */

export const MOCK_KB_GUIDE_SPACE_ID = '00000000-0000-4000-8000-00000000b001';
export const MOCK_KB_PROJECT_SPACE_ID = '00000000-0000-4000-8000-00000000b002';

export interface MockKbSpaceRecord {
  id: string;
  kind: KbSpaceKind;
  projectId: string | null;
  name: string;
  slug: string;
  description: string;
  icon: KbSpaceSummary['icon'];
  tone: number;
  readMode: 'all' | 'restricted';
  editMode: 'all' | 'restricted';
  projectEditMode: 'participants' | 'managers';
  curatorId: string | null;
  createdById: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  accessRules: KbSpaceAccessRule[];
}

export interface MockKbPageRecord {
  id: string;
  spaceId: string;
  parentId: string | null;
  kind: 'folder' | 'page';
  title: string;
  contentMarkdown: string;
  status: 'draft' | 'published' | 'archived';
  sortOrder: number;
  isPinned: boolean;
  curatorId: string | null;
  version: number;
  authorId: string;
  updatedById: string;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  attachments: KbPageAttachment[];
  revisions: KbPageRevisionDetail[];
}

export interface MockKbStore {
  spaces: MockKbSpaceRecord[];
  pages: MockKbPageRecord[];
  projectLinks: { projectId: string; spaceId: string }[];
}

const NOW = '2026-12-01T09:00:00.000Z';

/** Возвращает UserRef по ID из демо-справочника сотрудников. */
export function mockKbUserRef(userId: string | null) {
  if (!userId) return null;
  const user = demoUserListItems.find((u) => u.id === userId) ?? demoUserListItems[0];
  if (!user) return null;
  return {
    id: user.id,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl ?? null,
  };
}

/** Создаёт свежее начальное состояние демо-хранилища БЗ. */
function buildInitialStore(): MockKbStore {
  const adminId = demoUserListItems[0]?.id ?? '00000000-0000-4000-8000-000000000001';
  const firstProject = demoProjectRows.find(
    (p) => p.visibility === 'open' && p.status !== 'archived',
  );

  const spaces: MockKbSpaceRecord[] = [
    {
      id: MOCK_KB_GUIDE_SPACE_ID,
      kind: 'corporate',
      projectId: null,
      name: 'Руководство по Nodus',
      slug: 'rukovodstvo-po-nodus',
      description:
        'Стартовая корпоративная база знаний: устройство модулей портала, задачи, письма, проекты и правила ведения статей.',
      icon: 'book-open',
      tone: 1,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curatorId: adminId,
      createdById: adminId,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      accessRules: [],
    },
  ];

  const makePage = (
    id: string,
    spaceId: string,
    parentId: string | null,
    kind: 'folder' | 'page',
    title: string,
    sortOrder: number,
    isPinned: boolean,
    contentMarkdown: string,
  ): MockKbPageRecord => ({
    id,
    spaceId,
    parentId,
    kind,
    title,
    contentMarkdown,
    status: 'published',
    sortOrder,
    isPinned,
    curatorId: adminId,
    version: 1,
    authorId: adminId,
    updatedById: adminId,
    publishedAt: NOW,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    attachments: [],
    revisions: [
      {
        id,
        pageId: id,
        version: 1,
        title,
        contentMarkdown,
        status: 'published',
        changeNote: 'Стартовая версия',
        author: mockKbUserRef(adminId),
        createdAt: NOW,
      },
    ],
  });

  const pages: MockKbPageRecord[] = [
    makePage(
      '00000000-0000-4000-8000-00000000b101',
      MOCK_KB_GUIDE_SPACE_ID,
      null,
      'folder',
      'Начало работы',
      0,
      false,
      '',
    ),
    makePage(
      '00000000-0000-4000-8000-00000000b102',
      MOCK_KB_GUIDE_SPACE_ID,
      '00000000-0000-4000-8000-00000000b101',
      'page',
      'Добро пожаловать в Nodus',
      0,
      true,
      '## Зачем нужен портал Nodus\n\n**Nodus** объединяет задачи, переписку, корреспонденцию, проекты и корпоративную базу знаний в одном окне.\n\n> [!TIP]\n> Нажмите **Ctrl + K**, чтобы мгновенно найти задачу, письмо, проект или статью базы знаний.\n\n## Чек-лист первого дня\n\n- [x] Проверить профиль в «Сотрудниках»\n- [ ] Ознакомиться с разделами руководства\n- [ ] Настроить порядок модулей в левой панели',
    ),
    makePage(
      '00000000-0000-4000-8000-00000000b103',
      MOCK_KB_GUIDE_SPACE_ID,
      '00000000-0000-4000-8000-00000000b101',
      'page',
      'Навигация и единый поиск',
      1,
      false,
      '## Поиск по порталу\n\n| Поиск | Область действия |\n| --- | --- |\n| **Ctrl + K** | Все доступные статьи, задачи, письма и проекты |\n| **Поиск в базе** | Только статьи и черновики открытой базы знаний |\n\n> [!NOTE]\n> Кнопка «Скопировать ссылку» даёт постоянный адрес статьи для отправки коллегам в чат.',
    ),
    makePage(
      '00000000-0000-4000-8000-00000000b201',
      MOCK_KB_GUIDE_SPACE_ID,
      null,
      'folder',
      'Модули портала',
      1,
      false,
      '',
    ),
    makePage(
      '00000000-0000-4000-8000-00000000b202',
      MOCK_KB_GUIDE_SPACE_ID,
      '00000000-0000-4000-8000-00000000b201',
      'page',
      'Проекты и проектные базы знаний',
      0,
      true,
      '## База знаний внутри проекта\n\nУ каждого проекта во вкладке **«База знаний»** можно создать свою базу и подключить корпоративные справочники ярлыками без копирования текста.\n\n> [!IMPORTANT]\n> Видимость проектной базы автоматически наследуется от проекта — секретный проект закрыт от посторонних.',
    ),
  ];

  const projectLinks: { projectId: string; spaceId: string }[] = [];
  if (firstProject) {
    spaces.push({
      id: MOCK_KB_PROJECT_SPACE_ID,
      kind: 'project',
      projectId: firstProject.id,
      name: `База знаний: ${firstProject.name}`,
      slug: `project-${firstProject.id.slice(0, 8)}`,
      description: 'Вводные, решения и памятка команды проекта.',
      icon: 'folder-kanban',
      tone: 2,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curatorId: adminId,
      createdById: adminId,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      accessRules: [],
    });
    pages.push(
      makePage(
        '00000000-0000-4000-8000-00000000b401',
        MOCK_KB_PROJECT_SPACE_ID,
        null,
        'page',
        'Памятка команды проекта',
        0,
        true,
        `## Вводные по проекту «${firstProject.name}»\n\nЗдесь фиксируются принятые технические решения и ссылки на основные разделы.`,
      ),
    );
    projectLinks.push({ projectId: firstProject.id, spaceId: MOCK_KB_GUIDE_SPACE_ID });
  }

  return { spaces, pages, projectLinks };
}

/** Ленивое демо-хранилище модуля БЗ (исключает цикл инициализации с demoProjectRows). */
let storeInstance: MockKbStore | null = null;

/** Возвращает активное демо-хранилище БЗ, лениво инициализируя его при первом обращении. */
export function getMockKbStore(): MockKbStore {
  if (!storeInstance) storeInstance = buildInitialStore();
  return storeInstance;
}

/** Сбрасывает демо-хранилище БЗ в исходное состояние (для parity-тестов). */
export function resetMockKbStore(): void {
  storeInstance = buildInitialStore();
}

/** Собирает опубликованные статьи БЗ для мок-корпуса единого поиска `Ctrl+K`. */
export function mockKbSearchItems() {
  const store = getMockKbStore();
  const spaceById = new Map(store.spaces.map((s) => [s.id, s]));
  const pageById = new Map(store.pages.map((p) => [p.id, p]));
  return store.pages
    .filter((page) => {
      const space = spaceById.get(page.spaceId);
      return page.kind === 'page' && page.status === 'published' && space && !space.archivedAt;
    })
    .map((page) => {
      const space = spaceById.get(page.spaceId)!;
      const crumbs: string[] = [];
      let cur = page.parentId ? pageById.get(page.parentId) : undefined;
      while (cur) {
        crumbs.unshift(cur.title);
        cur = cur.parentId ? pageById.get(cur.parentId) : undefined;
      }
      return {
        id: page.id,
        spaceId: space.id,
        spaceName: space.name,
        spaceKind: space.kind,
        projectId: space.projectId,
        title: page.title,
        body: extractPlainTextFromMarkdown(page.contentMarkdown),
        pathLabel: crumbs.join(' / '),
        authorId: page.authorId,
        createdAt: page.createdAt,
        updatedAt: page.updatedAt,
      };
    });
}

/** Формирует DTO `KbSpaceSummary` из записи хранилища. */
export function toMockSpaceSummary(
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
): KbSpaceSummary {
  return mapMockSpaceSummary(space, access, getMockKbStore(), mockKbUserRef);
}

/** Формирует DTO `KbSpaceDetail`. */
export function toMockSpaceDetail(
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
): KbSpaceDetail {
  return mapMockSpaceDetail(space, access, getMockKbStore(), mockKbUserRef);
}

/** Формирует узел дерева `KbTreeItem`. */
export function toMockTreeItem(page: MockKbPageRecord): KbTreeItem {
  return mapMockTreeItem(page);
}

/** Формирует подробную карточку `KbPageDetail`. */
export function toMockPageDetail(
  page: MockKbPageRecord,
  space: MockKbSpaceRecord,
  access: KbSpaceSummary['access'],
): KbPageDetail {
  return mapMockPageDetail(page, space, access, getMockKbStore(), mockKbUserRef);
}
