import { ui } from '@nodus/contracts';

/**
 * Поле «Почта (логин)» в окне редактирования профиля (#923, #2043):
 * - отображает текущий логин спокойным системным значением (выделяется и копируется,
 *   но не ловит синюю фокус-рамку редактируемого поля);
 * - для администратора в активном «Режиме администратора» показывает аккуратную
 *   кнопку «Изменить» без рамки прямо на строке поля (работает и для себя, и для других);
 * - в остальных случаях выводит точный контекстный тег.
 */
export function emailLoginHintsOf(params: {
  canChangeEmail: boolean;
  canElevateAdmin: boolean;
  justUpdated?: boolean;
}): {
  hint: string;
  hintShort: string;
} {
  if (params.justUpdated) {
    return {
      hint: ui.employees.emailLoginUpdatedHint,
      hintShort: ui.employees.emailLoginUpdatedTag,
    };
  }
  if (params.canChangeEmail) {
    return {
      hint: ui.employees.emailLoginHint,
      hintShort: ui.employees.emailLoginTag,
    };
  }
  if (params.canElevateAdmin) {
    return {
      hint: ui.employees.emailLoginNeedAdminModeHint,
      hintShort: ui.employees.emailLoginNeedAdminModeTag,
    };
  }
  return {
    hint: ui.employees.emailLoginHint,
    hintShort: ui.employees.emailLoginAdminOnlyTag,
  };
}

/** Строка значения «Почта (логин)» с аккуратной бесрамочной кнопкой «Изменить» (#2043). */
export function EmployeeEmailReadonlyControl({
  email,
  canChangeEmail,
  onChangeEmail,
}: {
  email: string;
  canChangeEmail: boolean;
  onChangeEmail?: () => void;
}) {
  return (
    <div className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-input bg-secondary/50 pr-1.5 pl-2.5">
      <span
        role="textbox"
        aria-readonly="true"
        aria-label={ui.employees.emailLoginLabel}
        title={email}
        className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground select-all"
      >
        {email}
      </span>
      {canChangeEmail && onChangeEmail ? (
        <button
          type="button"
          onClick={onChangeEmail}
          className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {ui.employees.changeEmailInlineAction}
        </button>
      ) : null}
    </div>
  );
}
