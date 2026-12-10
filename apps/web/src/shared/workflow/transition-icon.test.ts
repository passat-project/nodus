import { ArrowRight, Check, Play, Rocket, Snowflake, Square, Undo2, X, Zap } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { PauseGlyph } from '../ui/pause-glyph.js';
import { primaryActionIcon, transitionIconFor } from './transition-icon.js';

describe('transitionIconFor / primaryActionIcon: разделение с таймером (#1374)', () => {
  it('возвращает утверждённые значки для всех состояний маршрута', () => {
    expect(transitionIconFor('active')).toBe(Rocket);
    expect(transitionIconFor('paused')).toBe(Snowflake);
    expect(transitionIconFor('done')).toBe(ArrowRight);
    expect(transitionIconFor('closed', 'success')).toBe(Check);
    expect(transitionIconFor('closed', 'cancelled')).toBe(X);
    expect(transitionIconFor('closed', 'rejected')).toBe(X);
    expect(transitionIconFor('backlog')).toBe(Undo2);
  });

  it('ни одно состояние маршрута не пересекается с медиа-значками таймера (Play/Pause/Square)', () => {
    const states = ['backlog', 'active', 'paused', 'done', 'closed'] as const;
    const outcomes = [null, 'success', 'cancelled', 'rejected'] as const;
    for (const state of states) {
      for (const outcome of outcomes) {
        const icon = transitionIconFor(state, outcome);
        expect(icon).not.toBe(Play);
        expect(icon).not.toBe(PauseGlyph);
        expect(icon).not.toBe(Square);
      }
    }
  });

  it('primaryActionIcon для действия возвращает Zap, для перехода без стадии — Rocket', () => {
    expect(primaryActionIcon({ kind: 'action' })).toBe(Zap);
    expect(primaryActionIcon({ kind: 'press' })).toBe(Rocket);
    expect(primaryActionIcon({ kind: 'transition', toStageState: 'paused' })).toBe(Snowflake);
  });
});
