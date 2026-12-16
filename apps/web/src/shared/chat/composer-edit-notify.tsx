import { Bell } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useChatDrafts } from './chat-drafts.js';

/**
 * Колокольчик «Уведомить прочитавших» в режиме редактирования (#1624):
 * рендерится на месте молнии «Важное» в композере и в футере окна правки
 * вложений (в Заметках скрыт). По умолчанию выключен (тихая правка — только
 * подпись «изменено»); при клике загорается фирменным цветом `primary` с
 * заливкой, без квадратной hover-заливки (1-в-1 канон `ComposerUrgentButton`).
 */
export function ComposerEditNotifyButton({
  draftKey,
  align = '',
  disabled = false,
}: {
  draftKey: string;
  align?: 'self-end' | 'self-center' | '';
  /** Заблокирована во время отправки / не нормальной фазы островка. */
  disabled?: boolean;
}) {
  const active = useChatDrafts((s) => s.drafts[draftKey]?.edit?.notifyReaders === true);
  const setEditNotifyReaders = useChatDrafts((s) => s.setEditNotifyReaders);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        // Без ховер-заливки квадратом (канон composer-urgent): состояние —
        // только цвет и заливка глифа; при активном колокольчике ховер не
        // перебивает фирменный цвет.
        'relative shrink-0 bg-transparent shadow-none hover:bg-transparent',
        align,
        active ? 'text-primary hover:text-primary' : 'text-muted-foreground hover:text-foreground',
      )}
      aria-label={ui.notifications.editNotifyToggle}
      aria-pressed={active}
      title={
        active ? ui.notifications.editNotifyHintActive : ui.notifications.editNotifyHintInactive
      }
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        setEditNotifyReaders(draftKey, !active);
      }}
    >
      <Bell strokeWidth={1.75} fill={active ? 'currentColor' : 'none'} />
    </Button>
  );
}
