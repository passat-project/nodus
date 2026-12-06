import { describe, expect, it } from 'vitest';

import type { SearchSourceRow } from '../../../core/ports/search-source.port.js';
import {
  buildDocumentChunks,
  CHUNK_OVERLAP_CHARS,
  CHUNK_SINGLE_MAX_CHARS,
  computeChunkSha256,
  MAX_CHUNKS_PER_SOURCE,
  splitTextRecursively,
} from './search-chunker.js';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const DOC_ID = '11111111-1111-4111-8111-111111111111';
const FILE_PDF = '22222222-2222-4222-8222-222222222222';
const FILE_IMG = '33333333-3333-4333-8333-333333333333';

function baseDoc(overrides: Partial<SearchSourceRow>): SearchSourceRow {
  return {
    type: 'task',
    id: DOC_ID,
    title: 'Проверка фундамента',
    body: 'Подготовить рабочую документацию по фундаменту корпуса Б.',
    keywords: 'ПП-42',
    projectId: null,
    conversationId: null,
    counterpartyId: null,
    authorId: null,
    participantIds: [],
    confidential: false,
    registered: true,
    aclKind: 'task',
    payload: { number: 42 },
    sourceCreatedAt: NOW,
    sourceUpdatedAt: NOW,
    ...overrides,
  };
}

describe('search-chunker (#1251): единый Parent-Child чанкер', () => {
  it('не дробит короткую страницу OCR (≤ 1500) и режет длинную с overlap ~150 и сохранением page/шапки', () => {
    const shortPage = 'Пояснительная записка к разделу КЖ по ГОСТ 21.1101-2013.';
    const longParagraphs = Array.from(
      { length: 24 },
      (_, i) =>
        `Абзац ${i + 1}: Проверка армирования монолитной фундаментной плиты и нагрузок на сваи по оси ${i + 1}.`,
    ).join('\n\n');
    expect(longParagraphs.length).toBeGreaterThan(CHUNK_SINGLE_MAX_CHARS);

    const doc = baseDoc({
      type: 'letter',
      title: 'Замечания экспертизы по КЖ',
      body: 'Входящее письмо с замечаниями',
      aclKind: 'letter',
      payload: { regNumber: 'ВХ-118' },
    });

    const chunks = buildDocumentChunks(doc, [
      {
        fileId: FILE_PDF,
        fileName: 'замечания.pdf',
        kind: 'pdf',
        totalPages: 2,
        pages: [
          { page: 1, text: shortPage },
          { page: 2, text: longParagraphs },
        ],
      },
      {
        fileId: FILE_IMG,
        fileName: 'штамп.png',
        kind: 'image',
        totalPages: 1,
        pages: [{ page: 1, text: 'Штамп чертежа шифр 72-18П-ПТ-2026 согласован ГИП' }],
      },
    ]);

    const pdfChunks = chunks.filter((c) => c.fileId === FILE_PDF);
    expect(pdfChunks.length).toBeGreaterThanOrEqual(3);
    // Страница 1 → ровно 1 чанк с контекстной шапкой и номером стр. 1/2.
    const page1 = pdfChunks.filter((c) => c.page === 1);
    expect(page1).toHaveLength(1);
    expect(page1[0]?.contextPrefix).toContain('[Письмо №ВХ-118');
    expect(page1[0]?.contextPrefix).toContain('замечания.pdf · стр. 1/2]');
    // Страница 2 → несколько дочерних чанков, все с page=2 и перекрытием текста.
    const page2 = pdfChunks.filter((c) => c.page === 2);
    expect(page2.length).toBeGreaterThanOrEqual(2);
    expect(page2.every((c) => c.page === 2)).toBe(true);
    expect(page2[0]!.contextPrefix).toContain('стр. 2/2]');
    // Проверяем наличие перекрытия между соседними чанками длинной страницы.
    const tailOfFirst = page2[0]!.content.slice(-Math.floor(CHUNK_OVERLAP_CHARS / 2)).trim();
    const sharedWord = tailOfFirst.split(/\s+/).find((w) => w.length >= 6);
    expect(sharedWord).toBeTruthy();
    expect(page2[1]!.content).toContain(sharedWord!);

    // Скриншот получает шапку `[Скриншот · ...]`.
    const imgChunks = chunks.filter((c) => c.fileId === FILE_IMG);
    expect(imgChunks).toHaveLength(1);
    expect(imgChunks[0]?.contextPrefix).toContain('[Скриншот · штамп.png · Письмо №ВХ-118');
  });

  it('режет Markdown-статью БЗ по главам с сохранением headingSlug, headingPath и шапки [БЗ · ...]', () => {
    const md = [
      'Вводное описание регламента оформления исполнительной документации на объекте.',
      '',
      '## Пожарная безопасность',
      'Все расчёты категорий помещений выполняются согласно СН 2.02.05-2020.',
      '',
      '### Эвакуационные выходы',
      'Минимальная ширина эвакуационного выхода для проектных корпусов составляет 1,2 м.',
    ].join('\n');

    const doc = baseDoc({
      type: 'kb_page',
      title: 'Регламент ПБ',
      body: 'plain',
      chunkMarkdown: md,
      aclKind: 'kb',
      spaceId: '44444444-4444-4444-8444-444444444444',
      payload: { pathLabel: 'Справочник ГИПа → Нормативы' },
    });

    const chunks = buildDocumentChunks(doc);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.headingSlug).toBe('intro');
    expect(chunks[0]?.contextPrefix).toBe('[БЗ · Справочник ГИПа → Нормативы → Регламент ПБ]');
    expect(chunks[1]?.headingSlug).toBe('pozharnaya-bezopasnost');
    expect(chunks[1]?.headingPath).toBe('Пожарная безопасность');
    expect(chunks[1]?.contextPrefix).toContain('→ Пожарная безопасность]');
    expect(chunks[2]?.headingPath).toBe('Пожарная безопасность → Эвакуационные выходы');
    expect(chunks[2]?.headingSlug).toBe('evakuatsionnye-vyhody');
  });

  it('для сообщений чата в buildDocumentChunks векторизует только вложения (текст — в chat-episode-chunker, #1269)', () => {
    const plainMsg = baseDoc({
      type: 'message',
      title: '',
      body: 'Длинное сообщение чата, которое теперь попадает в эпизод через chat-episode-chunker.',
      chunkPrimaryText:
        'Длинное сообщение чата, которое теперь попадает в эпизод через chat-episode-chunker.',
      aclKind: 'conversation',
      payload: { conversationId: DOC_ID, seq: 1 },
    });
    expect(buildDocumentChunks(plainMsg)).toEqual([]);

    // Текст + прикреплённый PDF: текстовый чанк не создаётся, но PDF чанкуется по fileId с conversationId.
    const msgWithPdf = baseDoc({
      type: 'message',
      title: '',
      body: 'держи\nсмета.pdf\nИтоговая сметная стоимость работ по объекту',
      chunkPrimaryText: 'держи',
      conversationId: DOC_ID,
      aclKind: 'conversation',
      payload: { conversationId: DOC_ID, seq: 2 },
    });
    const withPdfChunks = buildDocumentChunks(msgWithPdf, [
      {
        fileId: FILE_PDF,
        fileName: 'смета.pdf',
        kind: 'pdf',
        totalPages: 1,
        pages: [{ page: 1, text: 'Итоговая сметная стоимость работ по объекту 120 000 BYN.' }],
      },
    ]);
    expect(withPdfChunks).toHaveLength(1);
    expect(withPdfChunks[0]?.fileId).toBe(FILE_PDF);
    expect(withPdfChunks[0]?.conversationId).toBe(DOC_ID);
    // computeChunkSha256 усекает сверхдлинную шапку согласованно с makePreparedSearchChunk.
    const hugePrefix = `[${'Заголовок '.repeat(30)}]`;
    expect(computeChunkSha256(hugePrefix, 'Текст документа')).toHaveLength(64);
  });

  it('возвращает пустой массив для конфиденциальных сущностей (ADR-0050) и детерминированный contentSha256', () => {
    const secret = baseDoc({ type: 'letter', confidential: true, aclKind: 'letter' });
    expect(
      buildDocumentChunks(secret, [
        {
          fileId: FILE_PDF,
          fileName: 'secret.pdf',
          kind: 'pdf',
          totalPages: 1,
          pages: [{ page: 1, text: 'Секретный текст документа' }],
        },
      ]),
    ).toEqual([]);

    const sha1 = computeChunkSha256('[Задача ПП-42]', 'Текст задачи');
    const sha2 = computeChunkSha256('[Задача ПП-42]', 'Текст задачи');
    const sha3 = computeChunkSha256('[Задача ПП-42]', 'Текст задачи!');
    expect(sha1).toHaveLength(64);
    expect(sha1).toBe(sha2);
    expect(sha1).not.toBe(sha3);
  });

  it('splitTextRecursively безопасно обрабатывает текст без пробелов и эмодзи без разрыва суррогатных пар (#1269)', () => {
    const solid = 'X'.repeat(3_500);
    const parts = splitTextRecursively(solid);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.every((p) => p.length <= CHUNK_SINGLE_MAX_CHARS)).toBe(true);

    // Строка из одних эмодзи без пробелов (суррогатные пары UTF-16) не должна порождать одиночный high/low surrogate.
    const emojiWall = '🔥'.repeat(1_200);
    const emojiParts = splitTextRecursively(emojiWall);
    expect(emojiParts.length).toBeGreaterThanOrEqual(3);
    for (const part of emojiParts) {
      const first = part.charCodeAt(0);
      const last = part.charCodeAt(part.length - 1);
      expect(first < 0xdc00 || first > 0xdfff).toBe(true);
      expect(last < 0xd800 || last > 0xdbff).toBe(true);
    }
  });

  it('не подвержен ReDoS на длинной последовательности пробелов и ограничивает число чанков MAX_CHUNKS_PER_SOURCE', () => {
    const started = performance.now();
    const parts = splitTextRecursively(`${' '.repeat(200_000)}текст после пробелов`);
    expect(performance.now() - started).toBeLessThan(200);
    expect(parts).toEqual(['текст после пробелов']);

    // Для письма с chunkPrimaryText не дублируем OCR-выдержку из body в корневом чанке.
    const letter = baseDoc({
      type: 'letter',
      title: 'ВХ-99 Замечания',
      body: 'исх-12 · скан.pdf · OCR_ДУБЛЬ_НЕ_ДОЛЖЕН_ПОПАСТЬ_В_ROOT',
      chunkPrimaryText: 'исх-12 · скан.pdf',
      aclKind: 'letter',
      payload: { regNumber: 'ВХ-99' },
    });
    const letterChunks = buildDocumentChunks(letter);
    expect(letterChunks).toHaveLength(1);
    expect(letterChunks[0]?.content).not.toContain('OCR_ДУБЛЬ');

    // Огромное число страниц вложения ограничено потолком MAX_CHUNKS_PER_SOURCE.
    const pages = Array.from({ length: MAX_CHUNKS_PER_SOURCE + 50 }, (_, i) => ({
      page: i + 1,
      text: `Страница ${i + 1}: текст проектного раздела по ГОСТ 21.1101.`,
    }));
    const bounded = buildDocumentChunks(baseDoc({}), [
      {
        fileId: FILE_PDF,
        fileName: 'том.pdf',
        kind: 'pdf',
        totalPages: pages.length,
        pages,
      },
    ]);
    expect(bounded).toHaveLength(MAX_CHUNKS_PER_SOURCE);
  });

  it('обрезает длинную шапку родителя в buildParentLabel без потери имени файла и номера страницы (#1264)', () => {
    const longTitle = 'Очень длинное наименование объекта капитального строительства '.repeat(4);
    const letter = baseDoc({
      type: 'letter',
      title: longTitle,
      body: 'Письмо для проверки шапки вложения.',
      payload: { regNumber: 'ВХ-2026/99' },
    });
    const chunks = buildDocumentChunks(letter, [
      {
        fileId: FILE_PDF,
        fileName: 'приложение_договор.pdf',
        kind: 'pdf',
        totalPages: 20,
        pages: [{ page: 14, text: 'Текст четырнадцатой страницы приложения к договору.' }],
      },
    ]);
    const att = chunks.find((c) => c.fileId === FILE_PDF);
    expect(att?.contextPrefix).toContain('приложение_договор.pdf');
    expect(att?.contextPrefix).toContain('стр. 14/20');
    expect(att!.contextPrefix.length).toBeLessThanOrEqual(160);

    // Проверяем остальные типы в buildParentLabel (project, employee, task без номера, kb_page).
    const project = buildDocumentChunks(
      baseDoc({
        type: 'project',
        title: 'Корпус А',
        body: 'Описание объекта строительства',
        payload: { code: 'ПР-7' },
      }),
    );
    expect(project[0]?.contextPrefix).toBe('[Проект ПР-7 · Корпус А]');
    const employee = buildDocumentChunks(
      baseDoc({
        type: 'employee',
        title: 'Иванов И.И.',
        body: 'Главный инженер проекта',
        payload: {},
      }),
    );
    expect(employee[0]?.contextPrefix).toBe('[Сотрудник · Иванов И.И.]');
    const kbNoPath = buildDocumentChunks(
      baseDoc({
        type: 'kb_page',
        title: 'Инструкция',
        body: 'Подробный текст инструкции.',
        payload: {},
      }),
    );
    expect(kbNoPath[0]?.contextPrefix).toBe('[БЗ · Инструкция]');
  });
});
