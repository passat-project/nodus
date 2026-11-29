import { cn } from '@nodus/ui/lib/utils';

/**
 * Вытянутая картинка в плитке с полями (#1088, модель Telegram / Битрикс24):
 * поля — та же миниатюра, растянутая на всю плитку и размытая, поэтому цвета
 * краёв картинки плавно уходят в фон; сама картинка — по центру в своём
 * вписанном размере (без апскейла — текст скриншота не мылится). Доли от
 * бокса — пропорции держатся при сужении пузыря.
 */
export function LetterboxedImage({
  src,
  name,
  box,
  inner,
  loaded,
  onLoad,
}: {
  src: string;
  name: string;
  box: { width: number; height: number };
  inner: { width: number; height: number };
  loaded: boolean;
  onLoad: () => void;
}) {
  return (
    <>
      <img
        src={src}
        alt=""
        aria-hidden
        loading="lazy"
        className={cn(
          'absolute inset-0 size-full scale-125 object-cover opacity-70 blur-2xl saturate-150 transition-opacity duration-150',
          !loaded && 'opacity-0',
        )}
      />
      <img
        src={src}
        alt={name}
        loading="lazy"
        onLoad={onLoad}
        className={cn(
          'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 object-contain shadow-sm transition-opacity duration-150',
          !loaded && 'opacity-0',
        )}
        style={{
          width: `${(inner.width / box.width) * 100}%`,
          height: `${(inner.height / box.height) * 100}%`,
        }}
      />
    </>
  );
}
