import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';

/** Флажок формы встречи: отметка стоит вплотную к своей подписи, а не у края соседней колонки. */
export function CheckRow({
  title,
  hint,
  checked,
  disabled,
  onChange,
  className,
}: {
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <label
      className={cn(
        'flex w-fit max-w-full min-w-0 items-start gap-2 text-sm',
        disabled ? 'cursor-default opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <span className="flex h-[22px] shrink-0 items-center">
        <Checkbox
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onChange(value === true)}
        />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span>{title}</span>
        {hint ? <span className="text-xs break-words text-muted-foreground">{hint}</span> : null}
      </span>
    </label>
  );
}
