import { describe, expect, it } from 'vitest';

import { LettersExtRepository } from './letters-ext.repository.js';

const USER = '11111111-1111-4111-8111-111111111111';

/** Собирает сырой текст SQL-фрагментов Prisma для проверки предикатов видимости. */
function sqlText(parts: { strings: readonly string[] }[]): string {
  return parts.map((p) => p.strings.join('?')).join(' AND ');
}

describe('LettersExtRepository.frameSql (#464 security)', () => {
  const repo = new LettersExtRepository({} as never);

  it('ящик new фильтрует только незарегистрированные входящие', () => {
    const sql = sqlText(repo.frameSql({ box: 'new', limit: 20 }, USER, false, true));
    expect(sql).toContain("l.registered_at IS NULL AND l.direction = 'incoming'");
    expect(sql).not.toContain('l.confidential = false');
  });

  it('ящик outgoing: сотрудник видит только зарегистрированные, свои и участия (без backlog чужих)', () => {
    const sql = sqlText(repo.frameSql({ box: 'outgoing', limit: 20 }, USER, false, false));
    expect(sql).toContain("l.direction = 'outgoing'");
    expect(sql).toContain('l.created_by =');
    expect(sql).toContain('l.signed_by_id =');
    expect(sql).not.toContain("l.system_state <> 'backlog'");
  });

  it('ящик outgoing: канцелярия без view_confidential видит активные обычные и подписанные конфиденциальные', () => {
    const sql = sqlText(repo.frameSql({ box: 'outgoing', limit: 20 }, USER, false, true));
    expect(sql).toContain(
      "l.system_state <> 'backlog' AND (l.confidential = false OR l.signed_by_id IS NOT NULL)",
    );
    expect(sql).toContain(
      "l.direction = 'outgoing' AND l.registered_at IS NULL AND l.system_state <> 'backlog' AND l.signed_by_id IS NOT NULL",
    );
  });

  it('ящик outgoing: канцелярия с view_confidential видит все активные; только view_confidential — активные конфиденциальные', () => {
    const both = sqlText(repo.frameSql({ box: 'outgoing', limit: 20 }, USER, true, true));
    expect(both).toContain("OR l.system_state <> 'backlog'");

    const onlyConf = sqlText(repo.frameSql({ box: 'outgoing', limit: 20 }, USER, true, false));
    expect(onlyConf).toContain("OR (l.system_state <> 'backlog' AND l.confidential = true)");
  });

  it('ящики incoming и общий список ограничивают выборку зарегистрированными и конфиденциальностью', () => {
    const incoming = sqlText(repo.frameSql({ box: 'incoming', limit: 20 }, USER, false, false));
    expect(incoming).toContain("l.registered_at IS NOT NULL AND l.direction = 'incoming'");
    expect(incoming).toContain('l.confidential = false');

    const all = sqlText(repo.frameSql({ limit: 20 }, USER, true, false));
    expect(all).toContain('l.registered_at IS NOT NULL');
    expect(all).not.toContain('l.confidential = false');
  });

  it('searchSql включает текстовые поля, приложенные номера и контрагентов', () => {
    const sql = repo.searchSql('100%', ['22222222-2222-4222-8222-222222222222']).strings.join('?');
    expect(sql).toContain("replace(lower(COALESCE(l.subject, '')), 'ё', 'е') LIKE");
    expect(sql).toContain('letter_attached_refs');
    expect(sql).toContain('l.counterparty_id = ANY');
  });
});
