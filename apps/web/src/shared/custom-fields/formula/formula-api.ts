import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CustomFieldFormulaInfo,
  FormulaEvaluateResponse,
  FormulaHostKind,
  FormulaNode,
  FormulaResponse,
  FormulaValidateResponse,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { markFreshFromMutation } from '../../api/fresh-from-mutation.js';
import { lettersKeys } from '../../api/letters-keys.js';
import { projectsKeys } from '../../api/projects-list.js';
import { tasksKeys } from '../../api/tasks-keys.js';
import { registryKeys } from '../../registries/api/registries-api.js';

/** Хост формулы: запись, у которой живёт ячейка (#632, Р10). У папки
 *  projectId обязателен — её маршрут живёт под проектом. */
export interface FormulaHost {
  kind: FormulaHostKind;
  id: string;
  /** Проект — для узла структуры (маршрут /projects/:id/nodes/:nodeId). */
  projectId?: string;
}

/** База REST-пути владельца хоста: мутации формул живут у владельца (I3). */
export function formulaHostPath(host: FormulaHost): string {
  switch (host.kind) {
    case 'task':
      return `/tasks/${host.id}`;
    case 'letter':
      return `/letters/${host.id}`;
    case 'project':
      return `/projects/${host.id}`;
    case 'node': {
      if (!host.projectId) throw new Error('formula host node requires projectId');
      return `/projects/${host.projectId}/nodes/${host.id}`;
    }
    case 'registry_row': {
      if (!host.projectId) return `/registries/${host.id}`;
      return `/registries/${host.projectId}/rows/${host.id}`;
    }
  }
}

export const formulaKeys = {
  all: ['custom-field-formulas'] as const,
  cell: (host: FormulaHost, fieldId: string) =>
    [...formulaKeys.all, host.kind, host.id, fieldId] as const,
};

/** Формульное состояние ячейки из DTO сущности (терпимо к старому API). */
export function formulaInfoOf(
  formulas: Record<string, CustomFieldFormulaInfo> | undefined,
  fieldId: string,
): CustomFieldFormulaInfo | undefined {
  return formulas?.[fieldId];
}

/** Собственная формула ячейки (AST) — по запросу редактора, не в списках. */
export function useFormulaCell(host: FormulaHost | null, fieldId: string, enabled: boolean) {
  return useQuery({
    queryKey: formulaKeys.cell(host ?? { kind: 'task', id: 'none' }, fieldId),
    queryFn: () =>
      api<FormulaResponse>(`${formulaHostPath(host!)}/custom-fields/${fieldId}/formula`),
    enabled: enabled && host !== null,
    staleTime: 0,
    // Каждое открытие редактора читает АКТУАЛЬНУЮ формулу: кэш после
    // save/remove может быть промежуточным ({ast:null}), а фоновый GET
    // обязан доехать и заполнить строку.
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
}

/** После мутации формулы обновляем деталь хоста и его списки (значок fx и
 *  значение материализованы сервером). */
function invalidateHost(queryClient: ReturnType<typeof useQueryClient>, host: FormulaHost) {
  // Точную ячейку мутация уже записала в кэш: общий префикс `formulaKeys.all`
  // рефетчил бы AST всех открытых редакторов (лишняя волна запросов).
  switch (host.kind) {
    case 'task':
      void queryClient.invalidateQueries({ queryKey: tasksKeys.detail(host.id) });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.listPages() });
      void queryClient.invalidateQueries({ queryKey: tasksKeys.kanbanAll() });
      return;
    case 'letter':
      // Деталь карточки и списки писем (#632, A6-9): корень `['letters']`
      // рефетчил заодно типы, держателей резолюций, деревья «ёлочек» и тексты
      // тел — сохранение формулы их не меняет.
      void queryClient.invalidateQueries({ queryKey: lettersKeys.detail(host.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.lists() });
      return;
    case 'project':
      void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(host.id) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.journals() });
      return;
    case 'node':
      void queryClient.invalidateQueries({ queryKey: projectsKeys.structures() });
      if (host.projectId) {
        void queryClient.invalidateQueries({ queryKey: projectsKeys.detail(host.projectId) });
      }
      return;
    case 'registry_row':
      if (host.projectId) {
        void queryClient.invalidateQueries({ queryKey: registryKeys.rowsRoot(host.projectId) });
        void queryClient.invalidateQueries({
          queryKey: [...registryKeys.all, 'lookup', host.projectId],
        });
      } else {
        void queryClient.invalidateQueries({ queryKey: registryKeys.all });
      }
      return;
  }
}

/** Сохранить/заменить свою формулу ячейки (PUT у владельца хоста). */
export function useSaveFormula(host: FormulaHost) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { fieldId: string; ast: FormulaNode }) =>
      api<FormulaResponse>(`${formulaHostPath(host)}/custom-fields/${vars.fieldId}/formula`, {
        method: 'PUT',
        body: { ast: vars.ast },
      }),
    onSuccess: async (_data, vars) => {
      // GET, начатый до сохранения, не должен перетереть кэш старым AST
      // (иначе повторное открытие редактора показывает пустую формулу).
      const key = formulaKeys.cell(host, vars.fieldId);
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, { ast: vars.ast, origin: 'own' });
      // Эхо собственного `task.updated` не должно второй раз рефетчить
      // деталь/кнопки: сервер уже вернул актуальное значение (Р10).
      if (host.kind === 'task') markFreshFromMutation(host.id);
      invalidateHost(queryClient, host);
    },
  });
}

/** Снять формулу: вычисленное значение очищается — ячейка пуста или под
 *  формулой типа/вида (#660). */
export function useRemoveFormula(host: FormulaHost) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fieldId: string) =>
      api<void>(`${formulaHostPath(host)}/custom-fields/${fieldId}/formula`, {
        method: 'DELETE',
      }),
    onSuccess: async (_data, fieldId) => {
      const key = formulaKeys.cell(host, fieldId);
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, { ast: null });
      if (host.kind === 'task') markFreshFromMutation(host.id);
      invalidateHost(queryClient, host);
    },
  });
}

/** Превью/проверка без записи (редактор). */
export function useEvaluateFormula(host: FormulaHost) {
  return useMutation({
    mutationFn: (input: FormulaNode | { ast: FormulaNode; allowCurrentUser?: boolean }) => {
      const ast = 'ast' in input ? input.ast : input;
      const allowCurrentUser = 'ast' in input ? input.allowCurrentUser : undefined;
      return api<FormulaEvaluateResponse>('/custom-fields/formulas/evaluate', {
        method: 'POST',
        body: {
          ast,
          context: { hostKind: host.kind, hostId: host.id },
          ...(allowCurrentUser ? { allowCurrentUser: true } : {}),
        },
      });
    },
  });
}

export function useValidateFormula(host: FormulaHost) {
  return useMutation({
    mutationFn: (vars: {
      ast: FormulaNode;
      targetFieldId?: string;
      typeDefault?: boolean;
      allowCurrentUser?: boolean;
    }) =>
      api<FormulaValidateResponse>('/custom-fields/formulas/validate', {
        method: 'POST',
        body: {
          ast: vars.ast,
          hostKind: host.kind,
          ...(vars.targetFieldId ? { targetFieldId: vars.targetFieldId } : {}),
          ...(vars.typeDefault ? { typeDefault: true } : {}),
          ...(vars.allowCurrentUser ? { allowCurrentUser: true } : {}),
        },
      }),
  });
}
