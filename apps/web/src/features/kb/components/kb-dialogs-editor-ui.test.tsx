// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ui, type KbSpaceDetail } from '@nodus/contracts';

import '../../../shared/custom-fields/mocks/custom-fields-handlers.js';
import { resetMockKbStore } from '../../../shared/mocks/data/kb.js';
import { demoProjectRows } from '../../../shared/mocks/data/projects.js';
import { kbHandlers } from '../api/mocks/kb-handlers.js';
import { KbEditor } from './kb-editor.js';
import { KbMarkdownView } from './kb-markdown-view.js';
import { KbProjectTab } from './kb-project-tab.js';
import { KbSlashMenu } from './kb-slash-menu.js';
import { KbSpaceDialog } from './kb-space-dialog.js';

/**
 * Поведенческие тесты диалога настроек/доступа БЗ, вкладки проекта, тулбара/слэш-меню
 * редактора и внутренних ссылок/блока кода `KbMarkdownView` (#1208).
 */
const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openCardViaBridge: vi.fn(),
  openKbPageViaBridge: vi.fn(),
  openKbSpaceViaBridge: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock('../../../shared/lib/card-bridge.js', () => ({
  openCardViaBridge: mocks.openCardViaBridge,
  openKbPageViaBridge: mocks.openKbPageViaBridge,
  openKbSpaceViaBridge: mocks.openKbSpaceViaBridge,
}));
vi.mock('../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: '00000000-0000-4000-8000-00000000d001', name: 'Инженер' }] }),
}));
vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [
    { id: '00000000-0000-4000-8000-00000000e001', name: 'Конструкторский отдел', isActive: true },
  ],
}));
vi.mock('../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: { items: [{ id: '00000000-0000-4000-8000-000000000009', displayName: 'Петров П.П.' }] },
  }),
}));

const server = setupServer(...kbHandlers);

function renderQ(node: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('Диалог БЗ, вкладка проекта, тулбар/слэш-меню и Markdown-ссылки (#1208)', () => {
  beforeAll(() => {
    // В jsdom отсутствует scrollIntoView, вызываемый Radix Select при открытии списка.
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    }
    server.listen({ onUnhandledRequest: 'bypass' });
  });
  afterEach(() => {
    cleanup();
    server.resetHandlers();
    resetMockKbStore();
    mocks.navigate.mockReset();
    mocks.openCardViaBridge.mockReset();
    mocks.openKbPageViaBridge.mockReset();
    mocks.openKbSpaceViaBridge.mockReset();
  });
  afterAll(() => server.close());

  it('KbSpaceDialog: создание корпоративной базы с матрицей доступа и редактирование/архив существующей', async () => {
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();

    renderQ(<KbSpaceDialog open space={null} onOpenChange={onOpenChange} onSaved={onSaved} />);

    fireEvent.change(screen.getByPlaceholderText(ui.kb.fieldNamePlaceholder), {
      target: { value: 'Стандарты BIM' },
    });
    fireEvent.change(screen.getByPlaceholderText(ui.kb.fieldDescriptionPlaceholder), {
      target: { value: 'Правила оформления моделей' },
    });
    // Выбираем акцентный цвет и добавляем правило доступа по роли через фирменный Select.
    fireEvent.click(screen.getByLabelText(`${ui.kb.fieldTone} 3`));
    const subjectTrigger = screen.getByRole('combobox', { name: ui.kb.selectSubjectPlaceholder });
    fireEvent.keyDown(subjectTrigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: 'Инженер' }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.add }));
    expect(screen.getByLabelText(ui.common.remove)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());

    cleanup();
    const existing: KbSpaceDetail = {
      id: '00000000-0000-4000-8000-00000000b001',
      kind: 'corporate',
      projectId: null,
      project: null,
      name: 'Руководство',
      slug: 'rukovodstvo',
      description: 'Текст',
      icon: 'book-open',
      tone: 1,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curator: null,
      createdBy: null,
      pageCount: 2,
      isSystem: false,
      archivedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      access: { canRead: true, canEdit: true, canManage: true, readOnlyReason: null },
      accessRules: [
        {
          id: 'r1',
          subjectKind: 'role',
          subjectId: '00000000-0000-4000-8000-00000000d001',
          subjectLabel: 'Инженер',
          level: 'edit',
        },
      ],
    };
    renderQ(<KbSpaceDialog open space={existing} onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByLabelText(ui.common.remove));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.archiveSpace }));
    fireEvent.click(screen.getByRole('button', { name: ui.kb.archiveSpaceConfirmAction }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('KbProjectTab: открывает базу проекта, переключает справочник и создаёт БЗ для нового проекта', async () => {
    const firstProject = demoProjectRows.find(
      (p) => p.visibility === 'open' && p.status !== 'archived',
    )!;
    renderQ(<KbProjectTab projectId={firstProject.id} />);

    // Открываем компактный переключатель баз в шапке вкладки и выбираем подключённый справочник.
    const switcher = await screen.findByRole('button', { name: ui.kb.tabSpaces });
    expect(screen.getByText(ui.kb.projectSpaceShort)).toBeTruthy();
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByText('Руководство по Nodus'));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Добро пожаловать в Nodus' })).toBeTruthy();
    });

    // Проект без своей базы — показывается кнопка создания проектной БЗ.
    cleanup();
    const otherProjectId = '00000000-0000-4000-8000-000000009999';
    renderQ(<KbProjectTab projectId={otherProjectId} />);
    const createBtn = await screen.findByRole('button', { name: ui.kb.createProjectSpace });
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(screen.getByText(ui.kb.projectSpaceShort)).toBeTruthy();
    });
  });

  it('KbEditor (тулбар + конфликт 409), KbSlashMenu и KbMarkdownView (ссылки и копирование кода)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onLoadFresh = vi.fn();

    render(
      <KbEditor
        initialTitle="Статья"
        initialMarkdown={'## Глава\n\nТекст'}
        attachments={[]}
        saving={false}
        conflict={{ currentVersion: 5, updatedBy: 'Иванов И.' }}
        onSave={onSave}
        onCancel={vi.fn()}
        onLoadFresh={onLoadFresh}
        onUploadFile={vi.fn()}
      />,
    );

    // Баннер конфликта версий 409: обе кнопки работают.
    expect(screen.getByText(ui.kb.versionConflictTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.kb.loadFreshVersion }));
    expect(onLoadFresh).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: ui.kb.overwriteVersion }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ forceOverwrite: true })),
    );

    // Прямые кнопки тулбара: форматирование, ссылка, списки, undo/redo.
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('https://nodus.by/docs');
    for (const title of [
      ui.kb.toolbar.bold,
      ui.kb.toolbar.italic,
      ui.kb.toolbar.link,
      ui.kb.toolbar.bulletList,
      ui.kb.toolbar.orderedList,
      ui.kb.toolbar.taskList,
      ui.kb.toolbar.undo,
      ui.kb.toolbar.redo,
    ]) {
      fireEvent.click(screen.getByTitle(title));
    }
    promptSpy.mockRestore();

    // Выпадашка стиля текста (H1–H3 и обычный текст) и меню «Ещё» (зачёркнутый, цитата, код, разделитель).
    const styleBtn = screen.getByTitle(ui.kb.toolbar.textStyle);
    for (const itemLabel of [
      ui.kb.toolbar.heading1,
      ui.kb.toolbar.heading2,
      ui.kb.toolbar.heading3,
      ui.kb.toolbar.normalText,
    ]) {
      fireEvent.pointerDown(styleBtn, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByText(itemLabel));
    }
    const moreBtn = screen.getByTitle(ui.kb.toolbar.moreBlocks);
    for (const itemLabel of [
      ui.kb.toolbar.strike,
      ui.kb.toolbar.blockquote,
      ui.kb.toolbar.code,
      ui.kb.toolbar.codeBlock,
      ui.kb.toolbar.horizontalRule,
    ]) {
      fireEvent.pointerDown(moreBtn, { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByText(itemLabel));
    }

    // Слэш-меню выбора блока: стрелки вниз/вверх, клик мышкой и Escape.
    const chainObj = {
      focus: vi.fn().mockReturnThis(),
      deleteRange: vi.fn().mockReturnThis(),
      toggleHeading: vi.fn().mockReturnThis(),
      toggleBulletList: vi.fn().mockReturnThis(),
      toggleOrderedList: vi.fn().mockReturnThis(),
      toggleTaskList: vi.fn().mockReturnThis(),
      toggleBlockquote: vi.fn().mockReturnThis(),
      toggleCodeBlock: vi.fn().mockReturnThis(),
      insertTable: vi.fn().mockReturnThis(),
      setKbCallout: vi.fn().mockReturnThis(),
      setHorizontalRule: vi.fn().mockReturnThis(),
      run: vi.fn().mockReturnValue(true),
    };
    const fakeEditor = { chain: () => chainObj };
    const onCloseSlash = vi.fn();
    render(
      <KbSlashMenu
        editor={fakeEditor as never}
        state={{ query: '', from: 1, to: 2, left: 10, top: 20 }}
        onClose={onCloseSlash}
        onPickImage={vi.fn()}
      />,
    );
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(chainObj.toggleHeading).toHaveBeenCalledWith({ level: 1 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseSlash).toHaveBeenCalled();

    // KbMarkdownView: клики по внутренней ссылке БЗ, карточке задачи и копирование блока кода.
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const onNavigatePage = vi.fn();
    const md = [
      '[Другая статья](/company/kb/pages/00000000-0000-4000-8000-00000000b103)',
      '',
      '[Легаси-статья](/kb/pages/00000000-0000-4000-8000-00000000b104)',
      '',
      '[Легаси-якорь](/kb/pages/00000000-0000-4000-8000-00000000b105#podrazdel)',
      '',
      '[Легаси-пространство](/kb/spaces/00000000-0000-4000-8000-00000000c001)',
      '',
      '[Задача](?cards=task:00000000-0000-4000-8000-00000000a001)',
      '',
      '```ts',
      'const answer = 42;',
      '```',
    ].join('\n');
    render(<KbMarkdownView markdown={md} onNavigatePage={onNavigatePage} />);
    fireEvent.click(screen.getByText('Другая статья'));
    expect(onNavigatePage).toHaveBeenCalledWith('00000000-0000-4000-8000-00000000b103');
    // Легаси-ссылка без /company (#1543): не уходит в target=_blank, href
    // нормализован к каноническому маршруту, клик остаётся в БЗ.
    const legacy = screen.getByText('Легаси-статья').closest('a');
    expect(legacy?.getAttribute('href')).toBe(
      '/company/kb/pages/00000000-0000-4000-8000-00000000b104',
    );
    expect(legacy?.getAttribute('target')).toBeNull();
    fireEvent.click(screen.getByText('Легаси-статья'));
    expect(onNavigatePage).toHaveBeenCalledWith('00000000-0000-4000-8000-00000000b104');
    // Легаси-ссылка с якорем — через мост с slug'ом.
    fireEvent.click(screen.getByText('Легаси-якорь'));
    expect(mocks.openKbPageViaBridge).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-00000000b105',
      'podrazdel',
    );
    // Легаси-ссылка на пространство — внутренняя, нормализована (не _blank) и открывается через SPA-мост.
    const legacySpace = screen.getByText('Легаси-пространство').closest('a');
    expect(legacySpace?.getAttribute('href')).toBe(
      '/company/kb/spaces/00000000-0000-4000-8000-00000000c001',
    );
    expect(legacySpace?.getAttribute('target')).toBeNull();
    fireEvent.click(screen.getByText('Легаси-пространство'));
    expect(mocks.openKbSpaceViaBridge).toHaveBeenCalledWith('00000000-0000-4000-8000-00000000c001');
    fireEvent.click(screen.getByText('Задача'));
    expect(mocks.openCardViaBridge).toHaveBeenCalledWith({
      kind: 'task',
      id: '00000000-0000-4000-8000-00000000a001',
    });
    fireEvent.click(screen.getByLabelText(ui.assistant.markdownCopy));

    // Без прокинутого onNavigatePage клик по статье идёт через мост openKbPageViaBridge (#1543).
    cleanup();
    render(
      <KbMarkdownView markdown="[Статья без колбэка](/kb/pages/00000000-0000-4000-8000-00000000b109)" />,
    );
    fireEvent.click(screen.getByText('Статья без колбэка'));
    expect(mocks.openKbPageViaBridge).toHaveBeenCalledWith('00000000-0000-4000-8000-00000000b109');
  });
});
