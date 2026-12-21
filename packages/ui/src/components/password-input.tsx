import { useId, useState, type ComponentProps } from 'react';
import { Eye, EyeOff } from 'lucide-react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '#components/input-group';
import { cn } from '#lib/utils';

export interface PasswordInputProps extends Omit<ComponentProps<'input'>, 'type'> {
  /** Доступная подпись кнопки-переключателя видимости пароля. */
  toggleLabel?: string;
}

/**
 * Поле ввода пароля с переключателем видимости (кнопка-глазик).
 * Работает как переключатель (нажал — открылся, нажал снова — скрылся),
 * опирается на канонический `InputGroup` и единую a11y-модель (`aria-label` + `aria-pressed`).
 * Нативный глазик Edge/WebView2 (`::-ms-reveal`, `::-ms-clear`) подавлен в `globals.css`,
 * поэтому на всех экранах отображается ровно один переключатель.
 */
function PasswordInput({
  className,
  id,
  disabled,
  spellCheck = false,
  autoCapitalize = 'none',
  toggleLabel = 'Показать символы',
  ...props
}: PasswordInputProps) {
  // По умолчанию пароль скрыт; состояние сбрасывается при размонтировании формы.
  const [visible, setVisible] = useState(false);
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <InputGroup className={cn(className)}>
      <InputGroupInput
        id={inputId}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        spellCheck={spellCheck}
        autoCapitalize={autoCapitalize}
        {...props}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label={toggleLabel}
          aria-pressed={visible}
          aria-controls={inputId}
          disabled={disabled}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => setVisible((prev) => !prev)}
        >
          {visible ? (
            <EyeOff className="size-[0.8rem]" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Eye className="size-[0.8rem]" strokeWidth={1.75} aria-hidden="true" />
          )}
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}

export { PasswordInput };
