import { describe, expect, it } from 'vitest';

import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import { buildProjectVisibleWhere } from './projects-where.helper.js';

/** Тест исключения секретных проектов в облачном контуре ИИ-ассистента. */
describe('buildProjectVisibleWhere (AiPrivacyContext)', () => {
  it('ограничивает выборку открытыми проектами при excludeConfidential=true', () => {
    const where = AiPrivacyContext.run(true, () =>
      buildProjectVisibleWhere({
        seeAll: true,
        myProjectIds: [],
      } as never),
    );
    expect(JSON.stringify(where)).toContain('open');
  });
});
