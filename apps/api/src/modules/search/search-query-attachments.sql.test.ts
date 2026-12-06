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
} from './search-query-attachments.sql.js';

describe('search-query-attachments.sql (#1250)', () => {
  it('hasLongWordForAttachmentTrgm включает fallback только для слов ≥ 5 букв', () => {
    expect(hasLongWordForAttachmentTrgm('договор')).toBe(true);
    expect(hasLongWordForAttachmentTrgm('ГОСТ 21.1101')).toBe(false);
    expect(hasLongWordForAttachmentTrgm('акт № 12')).toBe(false);
    expect(hasLongWordForAttachmentTrgm('concrete')).toBe(true);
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

  it('генерирует безопасный параметризованный SQL для заголовков, триграмм и CTE', () => {
    const headline = attachmentHeadlineSql('MaxWords=24');
    expect(headline.sql).toContain("WHEN fte.kind = 'image' THEN '[скриншот] '");
    expect(headline.sql).not.toContain('\\x00');

    const trgmSql = attachmentTrgmCandidatesSql('реконструкция', Prisma.sql`TRUE`);
    expect(trgmSql.sql).toContain('<% ftp.text');
    expect(trgmSql.sql).toContain('doc.confidential = false');
    // GIN-совместимый оператор `@>` вместо `= ANY(...)` (#1281).
    expect(trgmSql.sql).toContain('doc.attachment_file_ids @> ARRAY[ftp.file_id]');
    // Внешняя сортировка по sim DESC до LIMIT, чтобы source_type алфавитно не вытеснял message.
    expect(trgmSql.sql).toContain(
      'ORDER BY best.sim DESC, best.source_type ASC, best.source_id ASC',
    );
    // Текст страницы ограничивается окном substr/left прямо на стороне PostgreSQL.
    expect(trgmSql.sql).toContain('substr(');
    expect(trgmSql.sql).toContain('left(top.full_text');

    expect(filePagesLegSql(Prisma.sql`TRUE`).sql).toContain(
      'doc.attachment_file_ids @> ARRAY[ftp.file_id]',
    );
    expect(attachmentFtsMatchesCteSql(Prisma.sql`TRUE`).sql).toContain(
      'doc.attachment_file_ids @> ARRAY[ftp.file_id]',
    );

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
});
