import type { InjectionToken } from '@nestjs/common';
import type { AuthUser, KbSpaceKind } from '@nodus/contracts';

/**
 * Краткие метаданные базы знаний для гидратации результатов глобального поиска
 * (#1208, ADR-0059/ADR-0052): переименование базы не требует переиндексации.
 */
export interface KbSpaceSearchMeta {
  id: string;
  name: string;
  kind: KbSpaceKind;
  projectId: string | null;
}

/**
 * Read-порт видимости и метаданных модуля «База знаний» для ядра `search`
 * (ADR-0012, I3/I6/I10).
 *
 * Реализация живёт в `apps/api/src/modules/kb/` и экспортируется через
 * `KbPortsModule`. При выключенном фичефлаге `kb` возвращает пустые множества
 * (fail-closed, I10).
 */
export interface KbVisibilityReader {
  /** ID всех активных (не архивных) баз знаний, которые актёр имеет право читать. */
  readableSpaceIds(actor: AuthUser): Promise<string[]>;

  /** Имена и виды баз знаний по id для гидратации выдачи `SearchService`. */
  spaceMeta(ids: readonly string[]): Promise<Map<string, KbSpaceSearchMeta>>;
}

/** DI-токен read-порта видимости баз знаний. */
export const KB_VISIBILITY_READER: InjectionToken = 'KB_VISIBILITY_READER';
