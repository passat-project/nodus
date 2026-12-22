import type { SearchMatchMeta, SearchMatchSource, SearchSourceType } from '@nodus/contracts';

/** Строка выдачи из SQL (до сборки DTO: имена резолвит сервис портами). */
export interface SearchResultRow {
  source_type: SearchSourceType;
  source_id: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  source_created_at: Date;
  /** Точный ISO-момент с мкс из БД (to_char) — для keyset-курсора (#1328);
   *  есть только в SQL-странице, у семантических строк в памяти нет. */
  source_created_at_iso?: string;
  author_id: string | null;
  participant_ids: string[];
  score_int: number;
  exact_leg: boolean;
  fts_leg: boolean;
  trgm_leg: boolean;
  cp_leg: boolean;
  title_hit: boolean;
  body_hit: boolean;
  number_hit: boolean;
  recent_hit: boolean;
  body_headline: string;
  /** Откалиброванная оценка кросс-энкодера (`0.00–0.99`), присутствует только в `mode=semantic` (#1252). */
  relevance_score?: number;
  /** Тип совпадения для UI-меток (`title`, `body`, `attachment_pdf`, `kb_section` и др., #1252). */
  match_source?: SearchMatchSource;
  /** Метаданные точки совпадения (`page`, `fileName`, `headingSlug`, `headingTitle`, #1252). */
  match_meta?: SearchMatchMeta;
}

/** Агрегированная строка фасетных счётчиков по типу источника. */
export interface SearchCountRow {
  source_type: SearchSourceType;
  cnt: number;
  fts_cnt: number;
  att_fts_cnt?: number;
}

/** Итог SQL-выборки мгновенного поиска: строки страницы + фасеты. */
export interface SearchResultPage {
  rows: SearchResultRow[];
  counts: SearchCountRow[];
}

/** Поля номеров для подписи сообщений — из СВОЕЙ проекции (#952 Р9): чужие
 *  таблицы задач/писем отсюда не читаются. */
export interface SearchSourceRefRow {
  source_type: SearchSourceType;
  source_id: string;
  payload: Record<string, unknown>;
}

/** Строго PostgreSQL 57014 (`statement_timeout` внутри живой транзакции, допускающий `ROLLBACK TO SAVEPOINT`). */
export function isPgStatementTimeout(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : '';
  return code === '57014' || message.includes('57014') || /statement timeout/iu.test(message);
}

/** Postgres 57014 / Prisma P2028 (закрытая по таймауту транзакция). */
export function isStatementTimeout(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === 'P2028' || isPgStatementTimeout(error);
}
