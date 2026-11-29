import { Link2 } from 'lucide-react';
import { ui } from '@nodus/contracts';

/**
 * Компактная строка-связка окна «Создать задачу» (#863): «Из сообщения» и
 * кликабельная «Открыть сообщение в чате». В поле описания ссылка не живёт —
 * длинный URL занимал бы весь textarea; в сохранённую задачу он добавляется
 * при отправке (`buildCreateBody`).
 */
export function TaskCreateSourceLink({
  contextLabel,
  url,
}: {
  contextLabel?: string;
  url?: string;
}) {
  if (!contextLabel && !url) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {contextLabel ? <span>{contextLabel}</span> : null}
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-center gap-1 text-info hover:underline"
        >
          <Link2 className="size-3" strokeWidth={1.75} />
          {ui.taskCreate.openSourceMessage}
        </a>
      ) : null}
    </div>
  );
}
