import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Editor } from '@tiptap/react';

import {
  registerComposerInsert,
  unregisterComposerInsert,
  type EntityLinkInsertPayload,
  type MentionInsertPayload,
} from './composer-insert-registry.js';
import {
  entityMentionChipLabel,
  useEntityMentionSearch,
  warmEntityPreview,
} from './entity-mentions-api.js';
import { detectEditorEntityMentionQuery } from './rich-chat-keydown.js';

/**
 * Хук управления автокомплитом сущностей (`++`/`@@`) и реестром вставки из окна «Скрепка → Ссылка» (#1395).
 * Вынесен из `rich-chat-field.tsx` по правилу I5 (≤ 300 строк).
 */
export function useRichChatEntityMentions({
  editor,
  focusId,
  projectId,
}: {
  editor: Editor | null;
  focusId: string;
  projectId?: string;
}) {
  const queryClient = useQueryClient();
  const savedSelectionRef = useRef<{ from: number; to: number } | null>(null);
  const [entityHit, setEntityHit] =
    useState<ReturnType<typeof detectEditorEntityMentionQuery>>(null);
  const [dismissedEntityStart, setDismissedEntityStart] = useState<number | null>(null);
  const [entityActive, setEntityActive] = useState(0);

  const entityOpen = entityHit !== null && entityHit.start !== dismissedEntityStart;
  const entitySearch = useEntityMentionSearch({
    query: entityHit?.query ?? '',
    projectId,
    maxPerGroup: 4,
    enabled: entityOpen,
  });

  useEffect(() => {
    setEntityActive(0);
  }, [entityHit?.query]);

  // Сбрасываем подавление по Escape, как только пользователь стёр триггер или сменил его позицию.
  useEffect(() => {
    if (dismissedEntityStart !== null && entityHit?.start !== dismissedEntityStart) {
      setDismissedEntityStart(null);
    }
  }, [entityHit?.start, dismissedEntityStart]);

  const liveRef = useRef({ entityHit, entityFlat: entitySearch.flat });
  liveRef.current = { entityHit, entityFlat: entitySearch.flat };

  const pickEntity = useCallback(
    (index: number) => {
      const hit = liveRef.current.entityHit;
      const candidate = liveRef.current.entityFlat[index];
      if (!editor || !hit || !candidate) return;
      const label = entityMentionChipLabel(candidate);
      warmEntityPreview(queryClient, candidate.type, candidate.id, label);
      editor
        .chain()
        .focus()
        .deleteRange({ from: hit.from, to: hit.to })
        .insertEntityLink({
          kind: candidate.type,
          id: candidate.id,
          label,
        })
        .run();
      setEntityHit(null);
      setDismissedEntityStart(null);
    },
    [editor, queryClient],
  );

  // Регистрация в реестре вставки для большого окна «Скрепка → Ссылка» (Р4 #1395).
  useEffect(() => {
    if (!editor) return;
    const target = {
      captureSelection: () => {
        const { from, to } = editor.state.selection;
        savedSelectionRef.current = { from, to };
      },
      insertEntityLink: (payload: EntityLinkInsertPayload) => {
        const range = savedSelectionRef.current;
        savedSelectionRef.current = null;
        const docSize = editor.state.doc.content.size;
        const content = [
          {
            type: 'nodusEntityLink',
            attrs: { kind: payload.kind, id: payload.id.toLowerCase(), label: payload.label },
          },
          { type: 'text', text: ' ' },
        ];
        if (range && range.from >= 0 && range.to <= docSize) {
          editor.chain().focus().insertContentAt(range, content).run();
        } else {
          editor.chain().focus().insertContent(content).run();
        }
      },
      // Упоминание по клику на имя автора в пузыре (#1560): в позицию курсора.
      // ПЕРЕД чипом — ведущий пробел, если слева от курсора есть непробельный
      // символ («Привет,@Имя» → «Привет, @Имя», ревью #1656 п.7).
      // NodeSelection на чипе сводится в каретку (selection.to) — иначе вставка
      // по диапазону чипа заменила бы его (ревью #1656, волна 2). Все команды —
      // в ОДНОЙ цепочке: одна транзакция, Ctrl+Z откатывает одним нажатием
      // (ревью #1656 п.7 ТЗ). Пробел после чипа вставляет сама insertMention.
      insertMention: (payload: MentionInsertPayload) => {
        const { selection } = editor.state;
        const caret = selection.empty ? selection.from : selection.to;
        const $from = editor.state.doc.resolve(caret);
        const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
        const chain = editor.chain().focus().setTextSelection(caret);
        if (textBefore.length > 0 && !/\s$/.test(textBefore)) {
          chain.insertContent(' ');
        }
        chain.insertMention({ id: payload.id, label: payload.label }).run();
      },
    };
    registerComposerInsert(focusId, target);
    return () => unregisterComposerInsert(focusId, target);
  }, [editor, focusId]);

  const dismissEntity = useCallback(() => {
    setDismissedEntityStart(liveRef.current.entityHit?.start ?? null);
  }, []);

  return {
    entityHit,
    setEntityHit,
    entityOpen,
    entitySearch,
    entityActive,
    setEntityActive,
    pickEntity,
    dismissEntity,
  };
}
