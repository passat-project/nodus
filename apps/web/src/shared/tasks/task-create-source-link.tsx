import { Link2 } from 'lucide-react';

import { taskSourceOpenLabel, type TaskSource } from './task-source.js';

/**
 * Компактная строка-связка окна «Создать задачу» (#863, #471): «Из сообщения» и
 * кликабельная «Открыть сообщение в чате» либо «Из встречи» и «Открыть встречу».
 * В поле описания ссылка не живёт — длинный URL занимал бы весь textarea;
 * в сохранённую задачу он добавляется при отправке (`buildCreateBody`).
 */
export function TaskCreateSourceLink({
  contextLabel,
  source,
}: {
  contextLabel?: string;
  source?: TaskSource;
}) {
  if (!contextLabel && !source) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {contextLabel ? <span>{contextLabel}</span> : null}
      {source ? (
        <a
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-center gap-1 text-info hover:underline"
        >
          <Link2 className="size-3" strokeWidth={1.75} />
          {taskSourceOpenLabel(source)}
        </a>
      ) : null}
    </div>
  );
}
