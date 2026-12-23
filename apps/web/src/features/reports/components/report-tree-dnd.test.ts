import { describe, expect, it } from 'vitest';
import type { ReportFolder, ReportSummary, ReportTreeResponse } from '@nodus/contracts';

import {
  canMoveReport,
  filterReportTreeGroups,
  isFolderDescendant,
  REPORT_TREE_ROOT_BOTTOM_DROP_ID,
  REPORT_TREE_ROOT_DROP_ID,
  resolveReportTreeDrop,
} from './report-tree-dnd.js';

/** Фабрика минимальной папки для тестов дерева отчётов. */
function makeFolder(
  id: string,
  parentId: string | null = null,
  name = `Папка ${id}`,
): ReportFolder {
  return {
    id,
    name,
    section: 'shared',
    parentId,
    sortOrder: 0,
    canManage: true,
  };
}

/** Фабрика минимального отчёта для тестов дерева отчётов. */
function makeReport(overrides: Partial<ReportSummary> & { id: string }): ReportSummary {
  return {
    title: `Отчёт ${overrides.id}`,
    description: null,
    icon: 'chart',
    section: 'shared',
    scopeKind: 'company',
    projectId: null,
    portfolioId: null,
    folderId: null,
    ownerId: 'u-1',
    isSystem: false,
    isFavorite: false,
    sharedWithMe: false,
    canEdit: true,
    canShare: true,
    canDelete: true,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('report-tree-dnd', () => {
  const folders = [
    makeFolder('f-root', null, 'Корень'),
    makeFolder('f-child', 'f-root', 'Подпапка'),
    makeFolder('f-leaf', 'f-child', 'Глубокая'),
    makeFolder('f-other', null, 'Другая'),
  ];

  const ownReports = [
    makeReport({ id: 'r-root', folderId: null, title: 'Корневой' }),
    makeReport({ id: 'r-in-root', folderId: 'f-root', title: 'В папке' }),
    makeReport({ id: 'r-in-other', folderId: 'f-other', title: 'В другой' }),
  ];

  describe('isFolderDescendant', () => {
    it('находит прямого и глубокого потомка и саму папку, а для несвязанных возвращает false', () => {
      expect(isFolderDescendant(folders, 'f-root', 'f-root')).toBe(true);
      expect(isFolderDescendant(folders, 'f-root', 'f-child')).toBe(true);
      expect(isFolderDescendant(folders, 'f-root', 'f-leaf')).toBe(true);
      expect(isFolderDescendant(folders, 'f-child', 'f-root')).toBe(false);
      expect(isFolderDescendant(folders, 'f-root', 'f-other')).toBe(false);
    });

    it('не зацикливается при битой циклической иерархии папок', () => {
      const cyclic = [makeFolder('c-1', 'c-2'), makeFolder('c-2', 'c-1')];
      expect(isFolderDescendant(cyclic, 'f-missing', 'c-1')).toBe(false);
      expect(isFolderDescendant(cyclic, 'c-2', 'c-1')).toBe(true);
    });
  });

  describe('resolveReportTreeDrop', () => {
    it('переносит отчёт в папку, в папку целевого отчёта и в обе корневые зоны; no-op при той же папке', () => {
      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-root',
          overKey: 'folder:f-root',
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'report', report: ownReports[0], folderId: 'f-root' });

      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-root',
          overKey: 'report:r-in-other',
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'report', report: ownReports[0], folderId: 'f-other' });

      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-in-root',
          overKey: REPORT_TREE_ROOT_DROP_ID,
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'report', report: ownReports[1], folderId: null });
      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-in-root',
          overKey: REPORT_TREE_ROOT_BOTTOM_DROP_ID,
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'report', report: ownReports[1], folderId: null });

      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-in-root',
          overKey: 'folder:f-root',
          folders,
          ownReports,
        }),
      ).toBeNull();
      expect(
        resolveReportTreeDrop({
          draggedKey: 'report:r-root',
          overKey: 'unknown:123',
          folders,
          ownReports,
        }),
      ).toBeNull();
    });

    it('переносит папку в другую папку и в корень, но запрещает перенос в себя и в потомка', () => {
      expect(
        resolveReportTreeDrop({
          draggedKey: 'folder:f-child',
          overKey: 'folder:f-other',
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'folder', folder: folders[1], parentId: 'f-other' });

      expect(
        resolveReportTreeDrop({
          draggedKey: 'folder:f-child',
          overKey: REPORT_TREE_ROOT_DROP_ID,
          folders,
          ownReports,
        }),
      ).toEqual({ kind: 'folder', folder: folders[1], parentId: null });

      expect(
        resolveReportTreeDrop({
          draggedKey: 'folder:f-root',
          overKey: 'folder:f-root',
          folders,
          ownReports,
        }),
      ).toBeNull();
      expect(
        resolveReportTreeDrop({
          draggedKey: 'folder:f-root',
          overKey: 'folder:f-leaf',
          folders,
          ownReports,
        }),
      ).toBeNull();
    });
  });

  describe('filterReportTreeGroups', () => {
    const tree: ReportTreeResponse = {
      section: 'shared',
      folders,
      reports: [
        makeReport({ id: 'r1', title: 'Бюджет проектов', isFavorite: true }),
        makeReport({ id: 'r2', title: 'Загрузка отделов', isFavorite: false }),
        makeReport({ id: 'r3', title: 'Чужой отчёт', sharedWithMe: true, isFavorite: false }),
      ],
      sharedWithMe: [
        makeReport({ id: 'r4', title: 'Бюджет коллег', sharedWithMe: true, isFavorite: true }),
      ],
      favorites: [makeReport({ id: 'r5', title: 'Кросс-раздельный избранный', isFavorite: true })],
      canCreateFolder: true,
      canCreateReport: true,
    };

    it('корректно разделяет ownReports, sharedWithMe и favoriteReports без дублей', () => {
      const res = filterReportTreeGroups(tree, '', false);
      expect(res.ownReports.map((r) => r.id)).toEqual(['r1', 'r2']);
      expect(res.sharedWithMe.map((r) => r.id)).toEqual(['r3', 'r4']);
      expect(res.favoriteReports.map((r) => r.id)).toEqual(['r1', 'r4', 'r5']);
      expect(res.hasAnyVisibleReports).toBe(true);
    });

    it('фильтрует по поисковой строке и флагу «Только избранные»', () => {
      const searched = filterReportTreeGroups(tree, 'бюджет', false);
      expect(searched.ownReports.map((r) => r.id)).toEqual(['r1']);
      expect(searched.sharedWithMe.map((r) => r.id)).toEqual(['r4']);
      expect(searched.favoriteReports.map((r) => r.id)).toEqual(['r1', 'r4']);

      const onlyFav = filterReportTreeGroups(tree, '', true);
      expect(onlyFav.ownReports.map((r) => r.id)).toEqual(['r1']);
      expect(onlyFav.sharedWithMe.map((r) => r.id)).toEqual(['r4']);
      expect(onlyFav.favoriteReports.map((r) => r.id)).toEqual(['r1', 'r4', 'r5']);

      const empty = filterReportTreeGroups(undefined, 'нет', false);
      expect(empty.hasAnyVisibleReports).toBe(false);
    });

    it('при пустом прямом поиске переключает раскладку клавиатуры (#1807)', () => {
      // «pfuhe» -> «загру»
      const byLoad = filterReportTreeGroups(tree, 'pfuhe', false);
      expect(byLoad.ownReports.map((r) => r.id)).toEqual(['r2']);
      expect(byLoad.sharedWithMe).toEqual([]);

      // «,.l;tn» -> «бюджет»
      const byBudget = filterReportTreeGroups(tree, ',.l;tn', false);
      expect(byBudget.ownReports.map((r) => r.id)).toEqual(['r1']);
      expect(byBudget.sharedWithMe.map((r) => r.id)).toEqual(['r4']);
      expect(byBudget.favoriteReports.map((r) => r.id)).toEqual(['r1', 'r4']);
    });
  });

  describe('canMoveReport', () => {
    it('совпадает с серверным assertCanMoveReportFolder для владельца, соредактора и sharedWithMe', () => {
      expect(canMoveReport(makeReport({ id: 'a', canEdit: true, canShare: true }), false)).toBe(
        true,
      );
      expect(canMoveReport(makeReport({ id: 'b', canEdit: true, canShare: false }), true)).toBe(
        true,
      );
      expect(canMoveReport(makeReport({ id: 'c', canEdit: true, canShare: false }), false)).toBe(
        false,
      );
      expect(
        canMoveReport(
          makeReport({ id: 'd', canEdit: true, canShare: true, sharedWithMe: true }),
          true,
        ),
      ).toBe(false);
    });
  });
});
