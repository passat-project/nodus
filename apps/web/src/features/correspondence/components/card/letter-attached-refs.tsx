import type { LetterAttachedRef, LetterDetail } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { useUpdateLetter } from '../../api/letters-mutations.js';
import { draftOf, type RefDraft } from '../attached-ref-dialog.js';
import { AttachedRefsList } from '../attached-refs-list.js';

/**
 * Блок «Приложенные письма» (#461, Р3): строки «№ + организация + дата» —
 * конверт-матрёшка, в котором заказчик присылает пачку писем. Ввод при
 * регистрации и правка канцелярией в карточке; каждая правка — PATCH всего
 * набора (сервер пишет историю счётчиком), оптимистично с откатом. Точный
 * дубль строки и пустая организация — 422 (`duplicate`/`required`).
 * Вложения-файлы сюда не входят: это реестр вложенных ДОКУМЕНТОВ. Пустой
 * блок у того, кто не правит, не показывается (мёртвых плашек нет).
 * Синхронно с `letters-mutation.service.ts` (`hasIncomingOnlyFields`):
 * редактировать приложенные письма может только пользователь с правом
 * `correspondence.register` (у автора черновика исходящего без этого права
 * PATCH возвращает 409).
 */
export function LetterAttachedRefsBlock({ letter }: { letter: LetterDetail }) {
  const update = useUpdateLetter(letter.id);
  const canRegister = useAuthStore(
    (state) => state.user?.permissions.includes(Permission.CORRESPONDENCE_REGISTER) ?? false,
  );
  const editable = letter.access.canEdit && canRegister;
  const refs = letter.attachedRefs;
  if (!editable && refs.length === 0) return null;

  const save = (next: LetterAttachedRef[]) =>
    update.mutate({
      body: {
        attachedRefs: next.map((ref) => ({
          number: ref.number,
          counterpartyId: ref.counterparty.id,
          date: ref.date,
        })),
      },
      patch: { attachedRefs: next },
    });

  const commit = (index: number | null, draft: RefDraft) => {
    const number = draft.number.trim();
    if (!number || !draft.counterparty) return;
    const row: LetterAttachedRef = {
      id: (index !== null ? refs[index]?.id : undefined) ?? crypto.randomUUID(),
      number,
      counterparty: draft.counterparty,
      date: draft.date,
    };
    save(index !== null ? refs.map((ref, at) => (at === index ? row : ref)) : [...refs, row]);
  };

  return (
    <section className="mt-6">
      <NodeLabel label={ui.letters.attached.title} />
      <div className="mt-1.5">
        <AttachedRefsList
          rows={refs.map((ref) => ({
            key: ref.id,
            number: ref.number,
            org: ref.counterparty.name,
            date: ref.date,
            draft: draftOf(ref),
          }))}
          editable={editable}
          onCommit={commit}
          onRemove={(index) => save(refs.filter((_, at) => at !== index))}
        />
      </div>
    </section>
  );
}
