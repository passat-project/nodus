import { http, HttpResponse } from 'msw';
import type { CounterpartyListItem, Paginated } from '@nodus/contracts';
import { ErrorCode, filterGroupSchema } from '@nodus/contracts';

import {
  demoCounterparties,
  demoCounterpartyById,
  demoCounterpartyList,
} from '../../mocks/data/counterparties.js';
import { lettersCountOf } from '../../mocks/data/letters.js';
import { evalMockFilterTree, mockTreeHasField } from '../../mocks/data/mock-filter-tree-eval.js';
import { getMockActor } from '../../mocks/mock-actor.js';

/** ЧТЕНИЕ справочника контрагентов для UI-чекпоинтов (#431 — пикер поля
 *  «Контрагент», #55 — регистрация письма): живой API CRM (#460) — основной,
 *  мок отдаёт демо-набор — мок-мир цельный (О8). Счётчик писем — проекция
 *  мок-писем (#55); запись — только `crm-write-handlers` (создание «на
 *  лету» и контакт-подписант). */
export const crmReadHandlers = [
  http.get('/api/v1/counterparties/similar', () => HttpResponse.json([])),

  http.get('/api/v1/counterparties', ({ request }) => {
    const url = new URL(request.url);
    const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    const rawTree = url.searchParams.get('filterTree');
    let parsedTree = null;
    if (rawTree) {
      try {
        const res = filterGroupSchema.safeParse(JSON.parse(rawTree));
        if (res.success) parsedTree = res.data;
      } catch {
        parsedTree = null;
      }
    }
    const actor = getMockActor();
    const hasArchivedRule = mockTreeHasField(parsedTree, 'archived');
    const items = demoCounterpartyList()
      .map((item) => ({ ...item, lettersCount: lettersCountOf(item.id, actor) }))
      .filter((item) => includeArchived || hasArchivedRule || item.archivedAt === null)
      .filter(
        (item: CounterpartyListItem) =>
          search === '' ||
          item.shortName.toLowerCase().includes(search) ||
          item.fullName.toLowerCase().includes(search) ||
          (item.unp ?? '').toLowerCase().includes(search),
      )
      .filter((item) =>
        parsedTree
          ? evalMockFilterTree(
              parsedTree,
              (field) => {
                if (field === 'shortName') return item.shortName;
                if (field === 'fullName') return item.fullName;
                if (field === 'unp') return item.unp;
                if (field === 'address') return item.address;
                if (field === 'archived') return item.archivedAt !== null;
                if (field === 'createdAt') return demoCounterpartyById(item.id)?.createdAt;
                return undefined;
              },
              actor.id,
            )
          : true,
      );
    return HttpResponse.json({ items, nextCursor: null } satisfies Paginated<CounterpartyListItem>);
  }),

  http.get('/api/v1/counterparties/:id', ({ params }) => {
    const card = demoCounterpartyById(String(params.id));
    if (!card) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Counterparty not found' },
        { status: 404 },
      );
    }
    return HttpResponse.json({ ...card, lettersCount: lettersCountOf(card.id, getMockActor()) });
  }),
];

export { demoCounterparties };
