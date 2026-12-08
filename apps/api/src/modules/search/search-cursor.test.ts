import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { decodeSearchCursor, encodeSearchCursor } from './search-cursor.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { SearchResultRow } from './search.repository.js';

const ID = '3f1c1c1e-5a0f-4f2a-9d2e-3b7a6c1d0e12';

const row = (overrides: Partial<SearchResultRow> = {}): SearchResultRow => ({
  source_type: 'message',
  source_id: ID,
  title: 'т',
  body: 'б',
  payload: {},
  source_created_at: new Date('2026-12-08T10:00:00.123Z'),
  author_id: null,
  participant_ids: [],
  score_int: 42_000,
  exact_leg: false,
  fts_leg: false,
  trgm_leg: false,
  cp_leg: false,
  title_hit: false,
  body_hit: false,
  number_hit: false,
  recent_hit: false,
  body_headline: '',
  ...overrides,
});

describe('курсор поиска (#1194)', () => {
  it('newest: микросекунды переживают кодирование и декодирование', () => {
    const raw = encodeSearchCursor(
      row({ source_created_at_iso: '2026-12-08T10:00:00.123456Z' }),
      'newest',
    );
    expect(decodeSearchCursor(raw, 'newest')).toMatchObject({
      kind: 'newest',
      createdAtIso: '2026-12-08T10:00:00.123456Z',
      type: 'message',
      id: ID,
    });
  });

  it('newest: без iso-колонки (строки в памяти) — прежний курсор в мс', () => {
    const raw = encodeSearchCursor(row(), 'newest');
    expect(decodeSearchCursor(raw, 'newest')).toMatchObject({
      kind: 'newest',
      createdAtIso: '2026-12-08T10:00:00.123Z',
    });
  });

  it('старый курсор в мс (до #1194) продолжает декодироваться', () => {
    const legacy = Buffer.from(
      JSON.stringify({ c: '2026-12-08T10:00:00.123Z', t: 'message', i: ID }),
      'utf8',
    ).toString('base64url');
    expect(decodeSearchCursor(legacy, 'newest')).toMatchObject({
      kind: 'newest',
      createdAtIso: '2026-12-08T10:00:00.123Z',
    });
  });

  it('битый курсор — VALIDATION_FAILED, не тихий сброс', () => {
    expect(() => decodeSearchCursor('мусор', 'newest')).toThrowError(DomainException);
    try {
      decodeSearchCursor('мусор', 'newest');
    } catch (error) {
      expect((error as DomainException).code).toBe(ErrorCode.VALIDATION_FAILED);
    }
  });

  it('курсор другого сорта не декодируется', () => {
    const newest = encodeSearchCursor(
      row({ source_created_at_iso: '2026-12-08T10:00:00.123456Z' }),
      'newest',
    );
    expect(() => decodeSearchCursor(newest, 'relevance')).toThrowError(DomainException);
  });

  it('relevance: курсор по scoreInt без изменений', () => {
    const decoded = decodeSearchCursor(encodeSearchCursor(row(), 'relevance'), 'relevance');
    expect(decoded).toMatchObject({ kind: 'relevance', scoreInt: 42_000, id: ID });
  });
});
