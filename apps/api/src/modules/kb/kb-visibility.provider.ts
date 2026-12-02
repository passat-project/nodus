import { Injectable } from '@nestjs/common';
import type { AuthUser, KbSpaceKind } from '@nodus/contracts';

import { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import type { KbSpaceSearchMeta, KbVisibilityReader } from '../../core/ports/kb-visibility.port.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService } from './kb-access.service.js';

/**
 * Реализация read-порта видимости баз знаний для ядра поиска `search` (#1208, I3/I10).
 * При выключенном фичефлаге `kb` отвечает нейтрально (пустые списки), чтобы поиск не отдавал статьи БЗ.
 */
@Injectable()
export class KbVisibilityProvider implements KbVisibilityReader {
  constructor(
    private readonly featureFlags: FeatureFlagService,
    private readonly access: KbAccessService,
    private readonly repository: KbAccessRepository,
  ) {}

  /** Возвращает ID всех активных баз знаний, которые пользователь может читать. */
  async readableSpaceIds(actor: AuthUser): Promise<string[]> {
    if (!(await this.featureFlags.isEnabled('kb'))) return [];
    return this.access.readableSpaceIds(actor);
  }

  /** Возвращает краткие метаданные баз знаний по списку ID для карточек выдачи поиска. */
  async spaceMeta(spaceIds: readonly string[]): Promise<Map<string, KbSpaceSearchMeta>> {
    if (spaceIds.length === 0 || !(await this.featureFlags.isEnabled('kb'))) return new Map();
    const rows = await this.repository.findSpaceMetaByIds(spaceIds);
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          name: row.name,
          kind: row.kind as KbSpaceKind,
          projectId: row.projectId,
        },
      ]),
    );
  }
}
