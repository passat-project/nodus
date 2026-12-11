import { describe, expect, it } from 'vitest';

import { buildEntityLinkPasteContent } from './rich-chat-entity-paste.js';

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const NODE_ID = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = '33333333-3333-4333-8333-333333333333';

describe('buildEntityLinkPasteContent (#1395)', () => {
  it('возвращает null для обычного текста без portal:// и cards=', () => {
    expect(buildEntityLinkPasteContent('')).toBeNull();
    expect(buildEntityLinkPasteContent('Привет, посмотри документ')).toBeNull();
    expect(buildEntityLinkPasteContent('https://nodus.by/tasks')).toBeNull();
  });

  it('превращает portal:// и ?cards= ссылки в узлы nodusEntityLink с сохранением текста и переносов', () => {
    const content = buildEntityLinkPasteContent(
      `См. задачу portal://task/${TASK_ID}\nи папку https://nodus.by/projects?cards=project_node:${NODE_ID},project:${PROJ_ID}!`,
    );
    expect(content).not.toBeNull();
    expect(content).toEqual([
      { type: 'text', text: 'См. задачу ' },
      { type: 'nodusEntityLink', attrs: { kind: 'task', id: TASK_ID, label: '' } },
      { type: 'hardBreak' },
      { type: 'text', text: 'и папку ' },
      { type: 'nodusEntityLink', attrs: { kind: 'project_node', id: NODE_ID, label: '' } },
      { type: 'text', text: ' ' },
      { type: 'nodusEntityLink', attrs: { kind: 'project', id: PROJ_ID, label: '' } },
      { type: 'text', text: '!' },
    ]);
  });
});
