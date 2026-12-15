import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Галочки отправлено/просмотрено (вердикт владельца 14.09.2026, канон
 * Телеграма/Битрикс24): одна — отправлено, две — просмотрено; рядом с временем
 * ВНУТРИ пузыря, только у своих сообщений. Геометрия по вердикту владельца:
 * ЛЕВАЯ галочка видна вся и рисуется ПОСЛЕДНЕЙ (поверх), ПРАВАЯ рисуется
 * первой и у неё КОРОТКАЯ левая ножка — читаются только длинная палочка и
 * крошечный уголок поворота, остальное прячется за левой галочкой. Цвет —
 * currentColor (тон времени пузыря): без нового цветового акцента.
 *
 * #1525: при живом переходе «отправлено → просмотрено» (`false → true`) вторая
 * галочка плавно прорисовывается (`read-tick-draw`), а не щёлкает мгновенно;
 * при первичном рендере прочитанной истории анимация не проигрывается. Пока
 * оптимистичное сообщение летит на сервер (`pending`), галочка мягко приглушена
 * и плавно набирает яркость при подтверждении.
 */
export function ReadTicks({ read, pending = false }: { read: boolean; pending?: boolean }) {
  const [track, setTrack] = useState<{ prev: boolean; animate: boolean }>({
    prev: read,
    animate: false,
  });
  if (track.prev !== read) {
    setTrack({ prev: read, animate: !track.prev && read });
  }

  return (
    <svg
      role="img"
      aria-label={read ? ui.chat.read : ui.chat.sent}
      width="15"
      height="10"
      viewBox="0 0 15 10"
      className={cn('shrink-0 transition-opacity duration-200', pending && 'opacity-60')}
    >
      {read ? (
        <path
          d="M7.5 6.5 L9.5 8.5 L14.5 1.5"
          pathLength={1}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={track.animate ? 'read-tick-draw' : undefined}
        />
      ) : null}
      <path
        d="M1.5 5.5 L4.5 8.5 L10.5 1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
