import { describe, expect, it, vi } from 'vitest';

import { LetterOutgoingFormApplier } from './letter-outgoing-form.applier.js';
import { LetterWorkflowAdapter } from './letter-workflow.adapter.js';

const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const U1 = '00000000-0000-4000-8000-000000000031';
const U2 = '00000000-0000-4000-8000-000000000032';
const P1 = '00000000-0000-4000-8000-000000000051';

/** Регрессионные тесты Волны 7A для писем (W6-17 и W6-22). */
describe('Волна 7A: письма — подписант press (W6-17) и видимость проекта в numberTarget (W6-22)', () => {
  it('W6-17: confirmActor использует lastPressedUserId вместо секретаря, снявшего участника', async () => {
    const update = vi.fn(async () => undefined);
    const applier = new LetterOutgoingFormApplier(
      { update } as never,
      { emit: vi.fn() } as never,
      {} as never,
      { filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]) } as never,
      {} as never,
      {} as never,
    );
    await applier.apply(
      {} as never,
      { id: S3, signedById: null, signMethod: null, direction: 'outgoing' } as never,
      { id: U2, permissions: [] },
      { confirmActor: { method: 'paper' } },
      {},
      [],
      true,
      U1,
    );
    expect(update).toHaveBeenCalledWith(
      expect.anything(),
      S3,
      expect.objectContaining({ signedById: U1, signMethod: 'paper' }),
    );
  });

  it('W6-22: LetterWorkflowAdapter.numberTarget скрывает поля секретного проекта без доступа', async () => {
    const adapter = new LetterWorkflowAdapter(
      {
        findDetailById: vi.fn(async () => ({
          id: S3,
          typeId: S2,
          projectId: P1,
          customFields: {},
        })),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        numberContext: vi.fn(async () => ({
          projects: [
            { id: P1, portfolioId: null, typeId: S1, values: { secretField: 'TOP-SECRET' } },
          ],
          nodes: [],
        })),
        viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [P1] })),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const target = await adapter.numberTarget({} as never, S3, { id: U1, permissions: [] });
    expect(target.sources.project).toEqual({});
  });
});
