import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import { LetterAudienceService } from './letter-audience.service.js';

const L1 = '10000000-0000-4000-8000-000000000001';
const AUTHOR = '20000000-0000-4000-8000-000000000001';
const REG = '20000000-0000-4000-8000-000000000002';
const CONF_HOLDER = '20000000-0000-4000-8000-000000000003';
const MEMBER = '20000000-0000-4000-8000-000000000004';
const SIGNER = '20000000-0000-4000-8000-000000000005';

function makeService(participants: { userId: string }[] = []) {
  const letters = { participants: vi.fn().mockResolvedValue(participants) };
  const membership = {
    holdersOf: vi.fn().mockImplementation((perm: string) => {
      if (perm === Permission.CORRESPONDENCE_REGISTER) return Promise.resolve([{ id: REG }]);
      if (perm === Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL) {
        return Promise.resolve([{ id: CONF_HOLDER }]);
      }
      return Promise.resolve([]);
    }),
  };
  return {
    service: new LetterAudienceService(letters as never, membership as never),
    letters,
    membership,
  };
}

const baseLetter = {
  id: L1,
  direction: 'incoming',
  systemState: 'active',
  createdBy: AUTHOR,
  registeredAt: new Date('2026-12-01T10:00:00.000Z'),
  confidential: false,
  registrarId: REG,
  addresseeId: null,
  executorId: null,
  resolverId: null,
  signedById: null,
};

describe('LetterAudienceService (#465): безопасная адресация realtime-событий', () => {
  it('зарегистрированное НЕконфиденциальное письмо уходит realtimeBroadcast: true', async () => {
    const { service } = makeService();
    const res = await service.routingFor(baseLetter);
    expect(res).toEqual({ realtimeBroadcast: true });
  });

  it('незарегистрированное входящее («Новые») уходит только канцелярии', async () => {
    const { service } = makeService();
    const res = await service.routingFor({
      ...baseLetter,
      registeredAt: null,
      systemState: 'backlog',
    });
    expect(res).toEqual({ audience: [REG] });
    expect(await service.registrarsRouting()).toEqual({ audience: [REG] });
  });

  it('черновик исходящего уходит ТОЛЬКО автору и участникам (канцелярия и посторонние не получают)', async () => {
    const { service } = makeService([{ userId: MEMBER }]);
    const res = await service.routingFor({
      ...baseLetter,
      direction: 'outgoing',
      registeredAt: null,
      systemState: 'backlog',
    });
    expect(res.realtimeBroadcast).toBeUndefined();
    expect(new Set(res.audience)).toEqual(new Set([AUTHOR, MEMBER]));
    expect(res.audience).not.toContain(REG);
  });

  it('незарегистрированное конфиденциальное исходящее вне черновика: канцелярия только после подписи', async () => {
    const { service } = makeService([{ userId: MEMBER }]);
    const unsigned = await service.routingFor({
      ...baseLetter,
      direction: 'outgoing',
      registeredAt: null,
      systemState: 'active',
      confidential: true,
      signedById: null,
    });
    expect(unsigned.audience).not.toContain(REG);
    expect(unsigned.audience).toContain(CONF_HOLDER);

    const signed = await service.routingFor({
      ...baseLetter,
      direction: 'outgoing',
      registeredAt: null,
      systemState: 'active',
      confidential: true,
      signedById: SIGNER,
    });
    expect(signed.audience).toContain(REG);
    expect(signed.audience).toContain(SIGNER);
    expect(signed.audience).toContain(CONF_HOLDER);
  });

  it('зарегистрированное конфиденциальное письмо уходит только кругу письма и view_confidential', async () => {
    const { service } = makeService([{ userId: MEMBER }]);
    const res = await service.routingFor({
      ...baseLetter,
      confidential: true,
      addresseeId: SIGNER,
    });
    expect(res.realtimeBroadcast).toBeUndefined();
    expect(new Set(res.audience)).toEqual(new Set([REG, SIGNER, MEMBER, CONF_HOLDER]));
    // Создатель входящего без роли участника в круг конфиденциального не входит.
    expect(res.audience).not.toContain(AUTHOR);
  });
});
