import { describe, expect, it } from 'vitest';

import { bezierEdgeGeometry } from './edge-bezier.js';
import { pointAt, projectT } from './edge-geometry.js';

describe('bezierEdgeGeometry (#1389)', () => {
  it('строит валидную SVG-кривую Безье и сэмплирует точки от src до dst', () => {
    const { path, points } = bezierEdgeGeometry({ x: 0, y: 0 }, 'r', { x: 200, y: 120 }, 'l');
    expect(path).toMatch(/^M 0 0 C /);
    expect(path).toMatch(/ 200 120$/);
    expect(points.length).toBeGreaterThan(20);
    expect(points[0]).toEqual({ x: 0, y: 0 });
    expect(points[points.length - 1]).toEqual({ x: 200, y: 120 });

    // Середина дуги (t = 0.5) лежит строго на центральной точке симметричной S-кривой (100, 60).
    const mid = pointAt(points, 0.5);
    expect(mid.x).toBeCloseTo(100, 0);
    expect(mid.y).toBeCloseTo(60, 0);

    // Проекция курсора на середину кривой возвращает ~0.5 (пузырь плавно скользит вдоль дуги).
    expect(projectT(points, { x: 100, y: 60 })).toBeCloseTo(0.5, 1);
  });

  it('для портов на одной стороне (U-дуга) формирует плавный вылет вместо плоской линии', () => {
    const { points } = bezierEdgeGeometry({ x: 0, y: 0 }, 't', { x: 160, y: 0 }, 't');
    const mid = pointAt(points, 0.5);
    // Дуга выгибается вверх (отрицательный y) над обоими верхними портами.
    expect(mid.y).toBeLessThan(-20);
  });
});
