import { describe, expect, it } from 'vitest';

import { internalRouteOf, resolveLinkTarget } from './link-target.js';

/** Классификация ссылок для перехватчика (#644, #1126): внутренние карточки и
 *  адреса портала — в приложение, внешние/системные — системными приложениями
 *  в десктопе. */

const CONV = '00000000-0000-4000-8000-000000000001';
const BASE = `https://nodus.by/chat/direct/${CONV}`;
const TASK = '11111111-1111-4111-8111-111111111111';
const LETTER = '22222222-2222-4222-8222-222222222222';

describe('resolveLinkTarget', () => {
  it('deep-link карточки задачи — внутренняя карточка', () => {
    expect(resolveLinkTarget(`https://nodus.by/tasks?cards=task:${TASK}`, BASE)).toEqual({
      kind: 'cards',
      cards: [{ kind: 'task', id: TASK }],
      url: `/tasks?cards=task:${TASK}`,
    });
  });

  it('стек из двух карточек — обе, в порядке URL', () => {
    expect(
      resolveLinkTarget(`https://nodus.by/?cards=letter:${LETTER},task:${TASK}`, BASE),
    ).toEqual({
      kind: 'cards',
      cards: [
        { kind: 'letter', id: LETTER },
        { kind: 'task', id: TASK },
      ],
      url: `/?cards=letter:${LETTER},task:${TASK}`,
    });
  });

  it('относительный ?cards= — тоже карточка', () => {
    expect(resolveLinkTarget(`?cards=task:${TASK}`, BASE)).toEqual({
      kind: 'cards',
      cards: [{ kind: 'task', id: TASK }],
      url: `/chat/direct/${CONV}?cards=task:${TASK}`,
    });
  });

  it('канонический portal://<вид>/<id> — карточка (включая process-type и project-type, W16-08)', () => {
    expect(resolveLinkTarget(`portal://task/${TASK}`, BASE)).toEqual({
      kind: 'cards',
      cards: [{ kind: 'task', id: TASK }],
      url: `/?cards=${encodeURIComponent(`task:${TASK}`)}`,
    });
    expect(resolveLinkTarget(`portal://process-type/${TASK}`, BASE)).toEqual({
      kind: 'cards',
      cards: [{ kind: 'process-type', id: TASK }],
      url: `/?cards=${encodeURIComponent(`process-type:${TASK}`)}`,
    });
    expect(resolveLinkTarget(`portal://project-type/${LETTER}`, BASE)).toEqual({
      kind: 'cards',
      cards: [{ kind: 'project-type', id: LETTER }],
      url: `/?cards=${encodeURIComponent(`project-type:${LETTER}`)}`,
    });
  });

  it('неизвестный вид в portal:// — штатное поведение', () => {
    expect(resolveLinkTarget(`portal://unknown/${TASK}`, BASE)).toEqual({ kind: 'default' });
  });

  it('не-UUID id карточки — карточкой не открываем (защита пути API)', () => {
    expect(resolveLinkTarget('portal://task/../../users', BASE)).toEqual({ kind: 'default' });
    // Тот же адрес, что стоял в ссылке: стек его разберёт и снова отбросит.
    expect(resolveLinkTarget('?cards=task:../../users', BASE)).toEqual({
      kind: 'internal',
      url: `/chat/direct/${CONV}?cards=task:../../users`,
    });
  });

  it('внешний http(s) — external', () => {
    expect(resolveLinkTarget('https://example.com/doc?x=1', BASE)).toEqual({
      kind: 'external',
      url: 'https://example.com/doc?x=1',
    });
    // Внешний origin с валидным `?cards=` — всё равно внешняя ссылка (порядок
    // проверок: origin раньше разбора стека) — #908.
    expect(resolveLinkTarget(`https://evil.example/?cards=task:${TASK}`, BASE)).toEqual({
      kind: 'external',
      url: `https://evil.example/?cards=task:${TASK}`,
    });
  });

  it('свой origin без ?cards= — адрес портала: путь с запросом и якорем, без origin (#1126)', () => {
    expect(resolveLinkTarget('https://nodus.by/tasks', BASE)).toEqual({
      kind: 'internal',
      url: '/tasks',
    });
    expect(resolveLinkTarget('/projects', BASE)).toEqual({
      kind: 'internal',
      url: '/projects',
    });
    const message = `/chat/direct/${CONV}?message=25#msg-25`;
    expect(resolveLinkTarget(message, BASE)).toEqual({ kind: 'internal', url: message });
    expect(resolveLinkTarget('https://nodus.by/letters?tab=in', BASE)).toEqual({
      kind: 'internal',
      url: '/letters?tab=in',
    });
  });

  it('адрес портала с невалидным ?cards= — маршрут, а не карточка', () => {
    const href = 'https://nodus.by/tasks?cards=task:../../users';
    expect(resolveLinkTarget(href, BASE)).toEqual({
      kind: 'internal',
      url: '/tasks?cards=task:../../users',
    });
  });

  it('вход, приглашение, сброс пароля, API и файлы — не маршрут портала', () => {
    for (const path of [
      '/login',
      '/login/success',
      '/forgot-password',
      '/invite/abc123',
      '/reset/abc123',
      '/api/v1/tasks',
      '/desktop/latest.json',
      '/setup.exe',
    ]) {
      expect(resolveLinkTarget(`https://nodus.by${path}`, BASE), path).toEqual({ kind: 'default' });
      expect(internalRouteOf(new URL(`https://nodus.by${path}`)), path).toBeNull();
    }
    expect(internalRouteOf(new URL('https://nodus.by/home?tab=1'))).toBe('/home?tab=1');
  });

  it('mailto/tel — системные схемы', () => {
    expect(resolveLinkTarget('mailto:office@nodus.by', BASE)).toEqual({
      kind: 'system',
      url: 'mailto:office@nodus.by',
    });
    expect(resolveLinkTarget('tel:+375291234567', BASE)).toEqual({
      kind: 'system',
      url: 'tel:+375291234567',
    });
  });

  it('фрагмент, пустой href и неизвестная схема — штатное поведение', () => {
    expect(resolveLinkTarget('#content', BASE)).toEqual({ kind: 'default' });
    expect(resolveLinkTarget('javascript:alert(1)', BASE)).toEqual({ kind: 'default' });
    expect(resolveLinkTarget('nodus://chat/abc', BASE)).toEqual({ kind: 'default' });
  });
});
