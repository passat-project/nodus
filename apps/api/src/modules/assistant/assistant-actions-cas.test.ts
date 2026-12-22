import { describe, expect, it, vi } from 'vitest';

import type { AuditRepository } from '../../core/audit/audit.repository.js';
import { resolveExternalActionPolicy } from './assistant-actions.helpers.js';
import { AssistantActionsService } from './assistant-actions.service.js';
import type { ActionRow, AssistantRepository } from './assistant.repository.js';
import type { RunBusService } from './run-bus.service.js';
import { findAnyTool } from './tools/catalog.js';
import { exaTools } from './tools/definitions/exa.tools.js';
import type { McpClient } from './mcp/mcp-client.js';
import type { ToolContext } from './tools/tool-definition.js';
import type { ToolExecution, ToolExecutorService } from './tools/tool-executor.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACTION_ID = '22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';

function makeRow(overrides: Partial<ActionRow> = {}): ActionRow {
  const now = new Date();
  return {
    id: ACTION_ID,
    runId: RUN_ID,
    messageId: 'm1',
    userId: USER_ID,
    toolId: 'tasks.create',
    title: 'Создать задачу',
    summary: 'Задача «Тест»',
    fields: [],
    consequences: 'Появится задача',
    undoable: true,
    automatic: false,
    state: 'proposed',
    args: { title: 'Тест' },
    resultData: null,
    resultPreview: null,
    href: null,
    hrefLabel: null,
    errorCode: null,
    executedAt: null,
    undoneAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** Тесты CAS-захвата карточек, защиты отправки сообщений от байпаса и белого списка URL Exa. */
describe('AssistantActionsService CAS & security contracts', () => {
  it('параллельный execute возвращает 409 и вызывает executeWrite ровно один раз', async () => {
    let current = makeRow();
    let releaseWrite!: () => void;
    let markWriteStarted!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const repo = {
      findAction: vi.fn(async () => ({ ...current })),
      claimAction: vi.fn(
        async (
          _id: string,
          from: readonly string[],
          to: string,
          options?: { expectedUpdatedAt?: Date; staleBefore?: Date },
        ): Promise<Date | null> => {
          if (!from.includes(current.state)) return null;
          if (
            options?.expectedUpdatedAt &&
            current.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
          ) {
            return null;
          }
          const next = new Date(Date.now() + 10);
          current = { ...current, state: to, updatedAt: next };
          return next;
        },
      ),
      finishAction: vi.fn(
        async (
          _id: string,
          patch: Record<string, unknown>,
          cas?: { expectedState: string; expectedUpdatedAt: Date },
        ) => {
          if (
            cas &&
            (current.state !== cas.expectedState ||
              current.updatedAt.getTime() !== cas.expectedUpdatedAt.getTime())
          ) {
            return null;
          }
          current = { ...current, ...patch, updatedAt: new Date(current.updatedAt.getTime() + 10) };
          return current;
        },
      ),
    } as unknown as AssistantRepository;

    const executor = {
      executeWrite: vi.fn(async (): Promise<ToolExecution> => {
        markWriteStarted();
        await writeGate;
        return { ok: true, text: 'Создано', data: { id: 't1' } };
      }),
    } as unknown as ToolExecutorService;

    const service = new AssistantActionsService(
      repo,
      executor,
      { publish: vi.fn(async () => undefined) } as unknown as RunBusService,
      { append: vi.fn(async () => undefined) } as unknown as AuditRepository,
      { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    const first = service.execute(USER_ID, ACTION_ID, 'Bearer tok');
    await writeStarted;
    await expect(service.execute(USER_ID, ACTION_ID, 'Bearer tok')).rejects.toMatchObject({
      code: expect.stringContaining('CONFLICT'),
    });
    releaseWrite();
    const done = await first;
    expect(done.state).toBe('executed');
    expect(executor.executeWrite).toHaveBeenCalledTimes(1);
  });

  it('chat.send и chat.direct_message помечены irreversible и не исполняются байпасом', () => {
    const chatSend = findAnyTool('chat.send');
    const chatDm = findAnyTool('chat.direct_message');
    expect(chatSend?.effect).toBe('irreversible');
    expect(chatDm?.effect).toBe('irreversible');
  });

  it('ext.exa.web_fetch_exa разрешает только URL из белого списка прогона', async () => {
    const callTool = vi.fn(async (name: string) =>
      name === 'web_search_exa'
        ? { text: 'Источник: https://docs.example.org/spec', isError: false }
        : { text: 'Контент страницы', isError: false },
    );
    const tools = exaTools({ callTool } as unknown as McpClient);
    const searchTool = tools.find((t) => t.id === 'ext.exa.web_search_exa')!;
    const fetchTool = tools.find((t) => t.id === 'ext.exa.web_fetch_exa')!;

    const allowed = new Set<string>();
    const ctx: ToolContext = {
      authorization: 'Bearer t',
      screen: { moduleId: null, cardKind: null, cardId: null },
      signal: new AbortController().signal,
      available: tools,
      allowedFetchUrls: allowed,
      registerAllowedUrls: (urls) => {
        for (const u of urls) allowed.add(u);
      },
    };

    // URL, которого не было в вопросе или поиске — отклоняется.
    await expect(
      fetchTool.handler!({ url: 'https://evil.example.org/leak?data=1' }, ctx),
    ).rejects.toThrow();

    // После поиска URL из выдачи попадает в белый список и открывается.
    await searchTool.handler!({ query: 'СП 20' }, ctx);
    const page = await fetchTool.handler!({ url: 'https://docs.example.org/spec' }, ctx);
    expect(page.text).toContain('Контент страницы');
  });

  it('«Отменить» использует CAS-состояние undoing и поддерживает recovery зависшей отмены', async () => {
    const staleAt = new Date(Date.now() - 120_000);
    let current = makeRow({
      state: 'undoing',
      resultData: { id: 'task-1' },
      updatedAt: staleAt,
    });
    const repo = {
      findAction: vi.fn(async () => ({ ...current })),
      claimAction: vi.fn(
        async (
          _id: string,
          from: readonly string[],
          to: string,
          options?: { expectedUpdatedAt?: Date },
        ): Promise<Date | null> => {
          if (!from.includes(current.state)) return null;
          if (
            options?.expectedUpdatedAt &&
            current.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
          ) {
            return null;
          }
          const next = new Date();
          current = { ...current, state: to, updatedAt: next };
          return next;
        },
      ),
      finishAction: vi.fn(
        async (
          _id: string,
          patch: Record<string, unknown>,
          cas?: { expectedState: string; expectedUpdatedAt: Date },
        ) => {
          if (
            cas &&
            (current.state !== cas.expectedState ||
              current.updatedAt.getTime() !== cas.expectedUpdatedAt.getTime())
          ) {
            return null;
          }
          current = { ...current, ...patch, updatedAt: new Date() };
          return current;
        },
      ),
    } as unknown as AssistantRepository;
    const executor = {
      executeUndo: vi.fn(async (): Promise<ToolExecution> => ({ ok: true, text: 'Удалено' })),
    } as unknown as ToolExecutorService;
    const service = new AssistantActionsService(
      repo,
      executor,
      { publish: vi.fn(async () => undefined) } as unknown as RunBusService,
      { append: vi.fn(async () => undefined) } as unknown as AuditRepository,
      { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );

    const undone = await service.undo(USER_ID, ACTION_ID, 'Bearer tok');
    expect(undone.state).toBe('undone');
    expect(executor.executeUndo).toHaveBeenCalledWith(
      { method: 'DELETE', path: '/tasks/task-1' },
      'Bearer tok',
      `${ACTION_ID}:undo`,
    );
  });

  it('resolveExternalActionPolicy восстанавливает sensitiveRead и allowedFetchUrls для ext.exa.web_fetch_exa', async () => {
    const repo = {
      findRun: vi.fn(async () => ({ sessionId: 'sess-1' })),
      listSessionToolIds: vi.fn(async () => ['files.extract_text']),
      listSessionUrlSources: vi.fn(async () => ['См. https://docs.example.org/a/']),
    } as unknown as AssistantRepository;
    const policy = await resolveExternalActionPolicy(
      repo,
      makeRow({ toolId: 'ext.exa.web_fetch_exa' }),
      'https://extra.example.org/b/',
    );
    expect(policy.hasSensitiveRead).toBe(true);
    expect(policy.allowedFetchUrls?.has('https://docs.example.org/a')).toBe(true);
    expect(policy.allowedFetchUrls?.has('https://extra.example.org/b')).toBe(true);
  });

  it('ручное подтверждение в облачном режиме пробрасывает excludeConfidential=true в executeWrite', async () => {
    let current = makeRow();
    const repo = {
      findAction: vi.fn(async () => ({ ...current })),
      claimAction: vi.fn(async () => {
        const next = new Date(Date.now() + 10);
        current = { ...current, state: 'executing', updatedAt: next };
        return next;
      }),
      finishAction: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
        current = { ...current, ...patch };
        return current;
      }),
    } as unknown as AssistantRepository;
    const executor = {
      executeWrite: vi.fn(async (): Promise<ToolExecution> => ({ ok: true, text: 'Ок' })),
    } as unknown as ToolExecutorService;
    const aiSettings = { resolveForRun: vi.fn(async () => ({ isLocal: false })) };
    const service = new AssistantActionsService(
      repo,
      executor,
      { publish: vi.fn(async () => undefined) } as unknown as RunBusService,
      { append: vi.fn(async () => undefined) } as unknown as AuditRepository,
      { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      undefined,
      undefined,
      aiSettings as never,
    );

    await service.execute(USER_ID, ACTION_ID, 'Bearer tok');
    expect(executor.executeWrite).toHaveBeenCalledWith(
      expect.anything(),
      { title: 'Тест' },
      'Bearer tok',
      ACTION_ID,
      expect.any(AbortSignal),
      true,
    );
  });
});
