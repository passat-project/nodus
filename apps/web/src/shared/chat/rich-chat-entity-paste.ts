import { ENTITY_MENTION_KINDS, type EntityMentionKind } from '@nodus/contracts';
import type { Content } from '@tiptap/react';

import { parseEntityTokens } from './entity-links.js';

const SUPPORTED_SET: ReadonlySet<string> = new Set(ENTITY_MENTION_KINDS);

/**
 * Конвертирует вставленный текст (`Ctrl+V`) со ссылками `portal://<kind>/<uuid>`
 * или `?cards=<kind>:<uuid>,...` в контент Tiptap с живыми чипами `nodusEntityLink`
 * (#1395, Р1): сохраняет окружающий текст, переносы строк и хвостовую пунктуацию.
 * Если поддерживаемых ссылок нет — возвращает `null`, отдавая вставку штатному Tiptap.
 */
export function buildEntityLinkPasteContent(rawText: string): Content[] | null {
  if (!rawText || (!rawText.includes('portal://') && !rawText.includes('cards='))) {
    return null;
  }
  const segments = parseEntityTokens(rawText);
  let hasEntity = false;
  const nodes: Content[] = [];

  /** Добавляет текстовый фрагмент с сохранением переносов строк (`hardBreak`). */
  const pushText = (value: string) => {
    if (!value) return;
    const lines = value.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (index > 0) nodes.push({ type: 'hardBreak' });
      if (line.length > 0) nodes.push({ type: 'text', text: line });
    });
  };

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (seg.kind === 'entity' && SUPPORTED_SET.has(seg.entity)) {
      hasEntity = true;
      // Если два чипа из одного смешанного `?cards=a,b` идут подряд — разделяем пробелом.
      if (i > 0 && segments[i - 1]?.kind === 'entity') {
        nodes.push({ type: 'text', text: ' ' });
      }
      nodes.push({
        type: 'nodusEntityLink',
        attrs: {
          kind: seg.entity as EntityMentionKind,
          id: seg.id.toLowerCase(),
          label: '',
        },
      });
    } else if (seg.kind === 'entity') {
      pushText(seg.raw);
    } else {
      pushText(seg.value);
    }
  }

  return hasEntity ? nodes : null;
}
