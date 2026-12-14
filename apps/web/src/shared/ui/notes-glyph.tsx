import { Bookmark } from 'lucide-react';
import { cn } from '@nodus/ui/lib/utils';

/**
 * «Заметки» — сообщения самому себе (модель Битрикс24, вердикт владельца
 * 13.09.2026): закладка ВМЕСТО аватарки, чтобы свой профиль не дублировался
 * в коллегах и назначение строки читалось сразу. Круг с чётким бордюром
 * и приподнятой поверхностью (`bg-card`/`dark:bg-secondary`) не сливается
 * ни с серым периметром `RightRail`, ни с карточкой списка бесед (#1511).
 */
export function NotesGlyph({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full border-[1.5px] border-foreground/20 bg-card text-foreground/85 dark:border-foreground/25 dark:bg-secondary',
        className,
      )}
    >
      <Bookmark className="block size-[50%] shrink-0" strokeWidth={1.75} />
    </span>
  );
}
