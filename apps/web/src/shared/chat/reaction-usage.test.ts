import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ userId: 'u1' as string | null }));

vi.mock('../auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: h.userId ? { id: h.userId } : null }) },
}));

import { REACTION_MORE, REACTION_QUICK } from './reaction-presets.js';
import {
  currentReactionRanking,
  decayedScore,
  rankReactions,
  recordReactionUse,
  useReactionUsageStore,
  withUse,
} from './reaction-usage.js';

const NOW = Date.UTC(2026, 10, 29);
const DAY = 24 * 60 * 60 * 1000;

function used(...picks: [emoji: string, at: number][]) {
  return picks.reduce((usage, [emoji, at]) => withUse(usage, emoji, at), {});
}

afterEach(() => {
  h.userId = 'u1';
  useReactionUsageStore.setState({ byUser: {} });
});

describe('личный порядок реакций (#1082)', () => {
  it('без статистики — стандартный ряд и сетка', () => {
    expect(rankReactions({}, NOW)).toEqual({
      quick: [...REACTION_QUICK],
      more: [...REACTION_MORE],
    });
  });

  it('частая реакция встаёт вторым, 👍 закреплён первым, вытесненная — в начало сетки', () => {
    const usage = used(['✅', NOW], ['✅', NOW], ['✅', NOW]);

    const { quick, more } = rankReactions(usage, NOW);

    expect(quick).toEqual(['👍', '✅', '❤️', '😂', '🔥', '😄']);
    expect(more[0]).toBe('🎉');
    expect(more).not.toContain('✅');
    expect(new Set([...quick, ...more]).size).toBe(quick.length + more.length);
  });

  it('👍 в статистике не дублируется', () => {
    const { quick } = rankReactions(used(['👍', NOW], ['👍', NOW]), NOW);
    expect(quick.filter((emoji) => emoji === '👍')).toHaveLength(1);
  });

  it('затухание: свежая привычка обгоняет старую частую', () => {
    const old = NOW - 60 * DAY;
    const usage = used(
      ['🚀', old],
      ['🚀', old],
      ['🚀', old],
      ['🚀', old],
      ['🙏', NOW],
      ['🙏', NOW],
    );

    expect(rankReactions(usage, NOW).quick.slice(1, 3)).toEqual(['🙏', '🚀']);
    expect(decayedScore({ score: 4, at: NOW - 14 * DAY }, NOW)).toBeCloseTo(2);
  });

  it('потолок записей — слабейшая вытесняется', () => {
    let usage = {};
    for (let i = 0; i < 41; i += 1) usage = withUse(usage, `e${i}`, NOW + i);
    expect(Object.keys(usage)).toHaveLength(40);
    expect(usage).not.toHaveProperty('e0');
  });

  it('учёт — у каждого пользователя свой; без входа не пишется', () => {
    recordReactionUse('✅', NOW);
    h.userId = 'u2';
    expect(currentReactionRanking(NOW).quick).toEqual([...REACTION_QUICK]);
    h.userId = null;
    recordReactionUse('🚀', NOW);
    h.userId = 'u1';
    expect(currentReactionRanking(NOW).quick[1]).toBe('✅');
    expect(Object.keys(useReactionUsageStore.getState().byUser)).toEqual(['u1']);
  });
});
