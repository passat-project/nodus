// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail, LetterListItem } from '@nodus/contracts';

import { useAuthStore } from '../../../shared/auth-store.js';
import { lettersKeys } from '../../../shared/api/letters-keys.js';
import type { LettersPages } from '../../../shared/api/letters-list.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import {
  listItemOf,
  restoreLetterInLists,
  snapshotLetterLists,
  syncLetterInLists,
} from './letters-cache.js';
import {
  useInviteLetterParticipant,
  useJoinLetter,
  useSetMainDocument,
  useUpdateLetter,
} from './letters-mutations.js';

const ID_A = '80000000-0000-4000-8000-000000000201';
const ID_B = '80000000-0000-4000-8000-000000000202';

const stage = {
  id: '21000000-0000-4000-8000-000000000002',
  name: 'На резолюции',
  order: 1,
  systemState: 'active',
  color: 'info',
} as const;

/** Создаёт тестовую карточку письма с настраиваемыми полями. */
function makeDetail(id: string, patch: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id,
    typeId: '20000000-0000-4000-8000-000000000910',
    direction: 'incoming',
    stage,
    regNumber: 'Вх-2026/115',
    regDate: '2026-10-22',
    registeredAt: '2026-10-22T08:45:00.000Z',
    receivedAt: '2026-10-22T07:45:00.000Z',
    source: 'mail',
    mailFromName: 'Иванов',
    mailFromAddress: 'ivanov@example.by',
    subject: `Тема ${id}`,
    counterparty: { id: 'cp-1', name: 'АО «Галургия»' },
    theirNumber: '10/А',
    theirDate: '2026-10-20',
    receiptMethod: null,
    project: null,
    addressee: null,
    executor: null,
    resolver: null,
    responseDeadline: null,
    replyTo: null,
    attachmentCount: 1,
    viewed: true,
    confidential: false,
    attachments: [
      {
        id: 'att-1',
        fileId: 'f-1',
        name: 'a.pdf',
        mime: 'application/pdf',
        size: 100,
        role: 'attachment',
        inline: false,
      },
    ],
    body: { kind: 'none' },
    customFields: { cf1: 'значение-1' },
    customFieldRefs: [{ kind: 'user', id: 'u1', name: 'Иван', avatarUrl: null, archived: false }],
    customFieldFormulas: { cf2: { expression: '1+1', source: 'type' } },
    attachedRefs: [],
    canManageRelations: true,
    access: { canEdit: true, canDeleteSpam: false, canJoin: true, isParticipant: true },
    resolution: null,
    resolvedAt: null,
    observers: [],
    readers: [],
    awaiting: [],
    press: null,
    projectLocked: false,
    ...patch,
  } as unknown as LetterDetail;
}

const makePages = (items: LetterListItem[]): LettersPages => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [null],
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeWrapper(client: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
}

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 't',
    user: { id: 'u1', email: 'a@b.by', displayName: 'Тест', permissions: [] },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('W2-28: защита от кросс-карточного повреждения кэша при смене id', () => {
  it('useUpdateLetter откатывает исходный targetId из context и не портит новую карточку B', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const letterA = makeDetail(ID_A, { subject: 'Письмо A' });
    const letterB = makeDetail(ID_B, { subject: 'Письмо B' });
    client.setQueryData(lettersKeys.detail(ID_A), letterA);
    client.setQueryData(lettersKeys.detail(ID_B), letterB);
    client.setQueryData(
      lettersKeys.list('incoming'),
      makePages([listItemOf(letterA), listItemOf(letterB)]),
    );

    const gate = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => gate.promise),
    );

    const { result, rerender } = renderHook(({ id }) => useUpdateLetter(id), {
      initialProps: { id: ID_A },
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      result.current.mutate({ body: { subject: 'Правка A' }, patch: { subject: 'Правка A' } });
    });
    // Пользователь переключился по «ёлочке» на письмо B до прихода ошибки сервера.
    rerender({ id: ID_B });

    await act(async () => {
      gate.resolve(json(409, { code: 'LETTER_NOT_EDITABLE', message: 'err' }));
    });
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(client.getQueryData<LetterDetail>(lettersKeys.detail(ID_A))?.subject).toBe('Письмо A');
    expect(client.getQueryData<LetterDetail>(lettersKeys.detail(ID_B))?.subject).toBe('Письмо B');
  });

  it('useSetMainDocument / useJoinLetter / useInviteLetterParticipant используют letter.id в onSuccess', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const letterA = makeDetail(ID_A);
    const letterB = makeDetail(ID_B);
    client.setQueryData(lettersKeys.detail(ID_A), letterA);
    client.setQueryData(lettersKeys.detail(ID_B), letterB);
    const invSpy = vi.spyOn(client, 'invalidateQueries');

    const gateMain = deferred<Response>();
    const gateJoin = deferred<Response>();
    const gateInvite = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/main-document')) return gateMain.promise;
        if (url.includes('/join')) return gateJoin.promise;
        return gateInvite.promise;
      }),
    );

    const mainHook = renderHook(({ id }) => useSetMainDocument(id), {
      initialProps: { id: ID_A },
      wrapper: makeWrapper(client),
    });
    const joinHook = renderHook(({ id }) => useJoinLetter(id), {
      initialProps: { id: ID_A },
      wrapper: makeWrapper(client),
    });
    const inviteHook = renderHook(({ id }) => useInviteLetterParticipant(id), {
      initialProps: { id: ID_A },
      wrapper: makeWrapper(client),
    });

    await act(async () => {
      mainHook.result.current.mutate('att-1');
      joinHook.result.current.mutate();
      inviteHook.result.current.mutate(['u-2']);
    });
    mainHook.rerender({ id: ID_B });
    joinHook.rerender({ id: ID_B });
    inviteHook.rerender({ id: ID_B });

    await act(async () => {
      gateMain.resolve(json(200, letterA));
      gateJoin.resolve(json(200, letterA));
      gateInvite.resolve(json(200, letterA));
    });
    await waitFor(() => {
      expect(mainHook.result.current.isSuccess).toBe(true);
      expect(joinHook.result.current.isSuccess).toBe(true);
      expect(inviteHook.result.current.isSuccess).toBe(true);
    });

    expect(invSpy).toHaveBeenCalledWith({ queryKey: lettersKeys.transitions(ID_A) });
    expect(invSpy).toHaveBeenCalledWith({ queryKey: chatKeys.byLetter(ID_A) });
    expect(invSpy).not.toHaveBeenCalledWith({ queryKey: lettersKeys.transitions(ID_B) });
    expect(invSpy).not.toHaveBeenCalledWith({ queryKey: chatKeys.byLetter(ID_B) });
  });
});

describe('W2-32: сохранение customFields/list-only полей и точный snapshot/restore списков', () => {
  it('listItemOf сохраняет customFields/Refs/Formulas, а syncLetterInLists не затирает list-only поля', () => {
    const client = new QueryClient();
    const detail = makeDetail(ID_A);
    const listItem = listItemOf(detail);
    expect(listItem.customFields).toEqual({ cf1: 'значение-1' });
    expect(listItem.customFieldRefs).toHaveLength(1);
    expect(listItem.customFieldFormulas).toEqual({ cf2: { expression: '1+1', source: 'type' } });

    const existingRow: LetterListItem = {
      ...listItem,
      requiresMyAction: true,
      hasUnreadChat: true,
      assignmentsTotal: 3,
      assignmentsClosed: 1,
    };
    client.setQueryData(lettersKeys.list('incoming'), makePages([existingRow]));

    const updatedDetail = makeDetail(ID_A, {
      subject: 'Обновлённая тема',
      project: null,
      requiresMyAction: undefined,
      hasUnreadChat: undefined,
      assignmentsTotal: undefined,
    });
    syncLetterInLists(client, ID_A, listItemOf(updatedDetail));

    const row = client.getQueryData<LettersPages>(lettersKeys.list('incoming'))?.pages[0]?.items[0];
    expect(row?.subject).toBe('Обновлённая тема');
    expect(row?.project).toBeNull();
    expect(row?.requiresMyAction).toBe(true);
    expect(row?.hasUnreadChat).toBe(true);
    expect(row?.assignmentsTotal).toBe(3);
  });

  it('snapshotLetterLists и restoreLetterInLists откатывают запись строго в исходные QueryKey', () => {
    const client = new QueryClient();
    const itemA = listItemOf(makeDetail(ID_A, { subject: 'Письмо A' }));
    const itemB = listItemOf(makeDetail(ID_B, { subject: 'Письмо B' }));
    const keyAll = lettersKeys.list('incoming');
    const keyCp1 = lettersKeys.list('incoming', { counterpartyId: 'cp-1' });
    const keyCp2 = lettersKeys.list('incoming', { counterpartyId: 'cp-2' });

    client.setQueryData(keyAll, makePages([itemB, itemA]));
    client.setQueryData(keyCp1, makePages([itemA]));
    // В отфильтрованном списке cp-2 письма A не было.
    client.setQueryData(keyCp2, makePages([]));

    const snapshot = snapshotLetterLists(client, ID_A);
    syncLetterInLists(client, ID_A, null);

    expect(client.getQueryData<LettersPages>(keyAll)?.pages[0]?.items.map((i) => i.id)).toEqual([
      ID_B,
    ]);
    expect(client.getQueryData<LettersPages>(keyCp1)?.pages[0]?.items).toEqual([]);

    restoreLetterInLists(client, ID_A, snapshot);

    expect(client.getQueryData<LettersPages>(keyAll)?.pages[0]?.items.map((i) => i.id)).toEqual([
      ID_B,
      ID_A,
    ]);
    expect(client.getQueryData<LettersPages>(keyCp1)?.pages[0]?.items.map((i) => i.id)).toEqual([
      ID_A,
    ]);
    expect(client.getQueryData<LettersPages>(keyCp2)?.pages[0]?.items).toEqual([]);
  });
});
