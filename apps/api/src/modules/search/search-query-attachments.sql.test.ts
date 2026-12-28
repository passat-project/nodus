import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import {
  attachmentFtsMatchesCteSql,
  attachmentHeadlineSql,
  attachmentTrgmCandidatesSql,
  attachmentTrgmCountUnionSql,
  attachmentTrgmLegCteSql,
  filePagesLegSql,
  hasLongWordForAttachmentTrgm,
  mapAttachmentTrgmRows,
  scopedAttachmentFileIdsSql,
} from './search-query-attachments.sql.js';
import { buildAttachmentTsqExpr, buildTsqExpr } from './search-query-tsq.sql.js';

describe('search-query-attachments.sql (#1250, #1774)', () => {
  it('hasLongWordForAttachmentTrgm включает fallback только для слов ≥ 5 букв', () => {
    expect(hasLongWordForAttachmentTrgm('договор')).toBe(true);
    expect(hasLongWordForAttachmentTrgm('ГОСТ 21.1101')).toBe(false);
    expect(hasLongWordForAttachmentTrgm('акт № 12')).toBe(false);
    expect(hasLongWordForAttachmentTrgm('concrete')).toBe(true);
  });

  it('buildAttachmentTsqExpr отключает префикс :* для коротких 2-буквенных токенов (#1774)', () => {
    // В основной таблице `search_documents` префикс для 2 букв сохраняется (`Ша:*`).
    expect(buildTsqExpr('Ша').sql).toContain('|| to_tsquery(');
    // В `file_text_pages` для 2-буквенного «Ша» префикс `:*` отключён (только `websearch_to_tsquery`).
    expect(buildAttachmentTsqExpr('Ша').sql).not.toContain('|| to_tsquery(');
    expect(buildAttachmentTsqExpr('АС КЖ').sql).not.toContain('|| to_tsquery(');
    // Для токенов длиной ≥ 3 символов префикс `:*` работает (с защитой стоп-префикса через COALESCE/simple, #1964),
    // а 2-символьные марки сохраняются в AND.
    const threeChar = buildAttachmentTsqExpr('Шай');
    expect(threeChar.sql).toContain("to_tsquery('russian',");
    expect(threeChar.sql).toContain("to_tsquery('simple',");
    expect(threeChar.values).toContain('Шай:*');
    const mixed = buildAttachmentTsqExpr('АС договор');
    expect(mixed.sql).toContain("to_tsquery('russian',");
    expect(mixed.values).toContain('АС');
    expect(mixed.values).toContain('договор:*');
  });

  it('buildTsqExpr и buildAttachmentTsqExpr параметризуют составные токены через CAST(... AS tsquery) (#1801)', () => {
    const dotOnly = buildTsqExpr('a.puz');
    expect(dotOnly.sql).toContain('CAST(');
    expect(dotOnly.sql).toContain('AS tsquery)');
    expect(dotOnly.values).toContain("'a.puz':*");

    const emailPartial = buildTsqExpr('a.puzikov@pass');
    expect(emailPartial.sql).toContain('CAST(');
    expect(emailPartial.values).toContain("'a.puzikov@pass':*");

    const mixedWordAndDot = buildTsqExpr('почта a.puz');
    expect(mixedWordAndDot.sql).toContain('to_tsquery(');
    expect(mixedWordAndDot.sql).toContain('&& CAST(');
    expect(mixedWordAndDot.values).toContain('почта:*');
    expect(mixedWordAndDot.values).toContain("'a.puz':*");

    // Мусорная пунктуация откатывается на чистый websearch_to_tsquery без CAST/to_tsquery.
    expect(buildTsqExpr('a.').sql).not.toContain('CAST(');
    expect(buildTsqExpr('a..b').sql).not.toContain('CAST(');

    // Короткое число 1.2 в OCR (minPrefixLength=3) не получает :*, а в основном индексе получает.
    expect(buildTsqExpr('1.2').values).toContain("'1.2':*");
    expect(buildAttachmentTsqExpr('1.2').sql).not.toContain('CAST(');
    // Но a.pu (3 буквенных символа) работает и для OCR.
    expect(buildAttachmentTsqExpr('a.pu').values).toContain("'a.pu':*");
  });

  it('mapAttachmentTrgmRows помечает скриншоты [скриншот] и страницы PDF [стр. N] без C0', () => {
    const hits = mapAttachmentTrgmRows(
      [
        {
          source_type: 'message',
          source_id: '11111111-1111-4111-8111-111111111111',
          sim: 0.72,
          page: 1,
          file_kind: 'image',
          page_text: 'Схема\u0001 реконструции кровли\u0002 здания',
        },
        {
          source_type: 'letter',
          source_id: '22222222-2222-4222-8222-222222222222',
          sim: 0.65,
          page: 14,
          file_kind: 'pdf',
          page_text: 'Выписка из акта обследования фундаминта корпуса Б',
        },
      ],
      'реконструкция',
    );
    expect(hits[0]?.snippet).toContain('[скриншот]');
    // Грязный C0 внутри `Схема\u0001` вырезан, а `snippetAround` добавил штатную подсветку вокруг `реконс`.
    expect(hits[0]?.snippet).not.toContain('Схема\u0001');
    expect(hits[0]?.snippet).toContain('\u0001реконс\u0002');
    expect(hits[1]?.snippet).toContain('[стр. 14]');
  });

  it('генерирует безопасный ограниченный SQL для заголовков, триграмм, att_matches и file_pages_leg (#1774)', () => {
    const headline = attachmentHeadlineSql('MaxWords=24');
    expect(headline.sql).toContain("WHEN fte.kind = 'image' THEN '[скриншот] '");
    expect(headline.sql).toContain('att_tsq.q');
    expect(headline.sql).not.toContain('\\x00');

    const trgmSql = attachmentTrgmCandidatesSql('реконструкция', Prisma.sql`TRUE`);
    expect(trgmSql.sql).toContain('trgm_pages AS MATERIALIZED');
    expect(trgmSql.sql).toContain('<% ftp.text');
    expect(trgmSql.sql).toContain('doc.confidential = false');
    // Одиночный GIN overlap `&&` в MATERIALIZED CTE + in-memory unnest (без O(F²) Nested Loop, #1774).
    expect(trgmSql.sql).toContain('trgm_matched_docs AS MATERIALIZED');
    expect(trgmSql.sql).toContain('doc.attachment_file_ids && fa.file_ids');
    expect(trgmSql.sql).toContain('unnest(doc.attachment_file_ids) AS af(file_id)');
    // Внешняя сортировка по sim DESC до LIMIT, чтобы source_type алфавитно не вытеснял message.
    expect(trgmSql.sql).toContain(
      'ORDER BY best.sim DESC, best.source_type ASC, best.source_id ASC',
    );
    // Текст страницы ограничивается окном substr/left прямо на стороне PostgreSQL.
    expect(trgmSql.sql).toContain('substr(');
    expect(trgmSql.sql).toContain('left(top.full_text');

    const fileLeg = filePagesLegSql(Prisma.sql`TRUE`);
    expect(fileLeg.sql).toContain('fp_matched_pages AS MATERIALIZED');
    expect(fileLeg.sql).toContain('fp_matched_docs AS MATERIALIZED');
    expect(fileLeg.sql).toContain('doc.attachment_file_ids && fa.file_ids');
    expect(fileLeg.sql).toContain('unnest(doc.attachment_file_ids) AS af(file_id)');
    expect(fileLeg.sql).toContain('att_tsq.q');

    const attMatches = attachmentFtsMatchesCteSql(Prisma.sql`TRUE`);
    expect(attMatches.sql).toContain('att_matched_pages AS MATERIALIZED');
    expect(attMatches.sql).toContain('att_matched_docs AS MATERIALIZED');
    expect(attMatches.sql).toContain('CROSS JOIN LATERAL');
    expect(attMatches.sql).toContain('doc.source_type = t.source_type');
    expect(attMatches.sql).toContain('doc.attachment_file_ids && mf.file_ids');
    expect(attMatches.sql).toContain('att_tsq.q');
    expect(attMatches.values).toContain(1_001);
    // Если среди enabledTypes нет типов с вложениями — короткое замыкание без обращения к file_text_pages.
    expect(
      attachmentFtsMatchesCteSql(Prisma.sql`TRUE`, undefined, ['task', 'project']).sql,
    ).not.toContain('file_text_pages');

    expect(attachmentTrgmLegCteSql([])).toEqual(Prisma.empty);
    expect(attachmentTrgmCountUnionSql(Prisma.sql`TRUE`, [])).toEqual(Prisma.empty);

    const sampleHit = {
      sourceType: 'message' as const,
      sourceId: '11111111-1111-4111-8111-111111111111',
      scoreBase: 0.35,
      snippet: '[скриншот] тест',
    };
    expect(attachmentTrgmLegCteSql([sampleHit]).sql).toContain('att_trgm_leg');
    const trgmCountUnion = attachmentTrgmCountUnionSql(Prisma.sql`TRUE`, [sampleHit]);
    expect(trgmCountUnion.sql).toContain('UNION ALL');
    expect(trgmCountUnion.sql).toContain('(doc.source_type, doc.source_id) IN');
  });

  it('поддерживает быстрый путь узкого скоупа (scopedFileIds: [] → пропуск, непустой → ANY(uuid[]), #1774)', () => {
    const fileId = '33333333-3333-4333-8333-333333333333';

    const scopedCollect = scopedAttachmentFileIdsSql(Prisma.sql`doc.conversation_id = 'x'::uuid`);
    expect(scopedCollect.sql).toContain('unnest(doc.attachment_file_ids)');
    expect(scopedCollect.sql).toContain('doc.confidential = false');
    expect(scopedCollect.sql).toContain('doc.ai_excluded = false');
    expect(scopedCollect.values).toContain(5_001);

    // 0 вложений в скоупе → короткое замыкание без обращения к file_text_pages.
    expect(attachmentFtsMatchesCteSql(Prisma.sql`TRUE`, []).sql).not.toContain('file_text_pages');
    expect(filePagesLegSql(Prisma.sql`TRUE`, 'relevance', []).sql).not.toContain('file_text_pages');

    // Непустой список вложений → bind-массив для BitmapAnd.
    const scopedAtt = attachmentFtsMatchesCteSql(Prisma.sql`TRUE`, [fileId]);
    expect(scopedAtt.sql).toContain('ftp.file_id = ANY(');
    expect(scopedAtt.values).toContainEqual([fileId]);

    const scopedLeg = filePagesLegSql(Prisma.sql`TRUE`, 'newest', [fileId]);
    expect(scopedLeg.sql).toContain('ftp.file_id = ANY(');
    expect(scopedLeg.values).toContainEqual([fileId]);

    const scopedTrgm = attachmentTrgmCandidatesSql('a.ivanov', Prisma.sql`TRUE`, [fileId]);
    expect(scopedTrgm.sql).toContain('ftp.file_id = ANY(');
    expect(scopedTrgm.values).toContainEqual([fileId]);
  });
});
