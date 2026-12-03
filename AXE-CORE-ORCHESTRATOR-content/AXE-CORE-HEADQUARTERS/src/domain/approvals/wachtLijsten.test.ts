import { describe, expect, it } from 'vitest';
import { wachtLijsten } from './wachtLijsten';
import { vanNorthsea } from './wachtOpJou';

const NU = Date.parse('2026-12-02T12:00:00Z');

describe('wacht-lijsten: owed vs requests', () => {
  it('inbound is owed (oudste eerst); drafts/taken zijn requests met vlag na 1 dag', () => {
    const items = vanNorthsea([
      { approval_id: 'nieuw', kind: 'inbound_needs_human_review', subject: 'New inbound', created_at: '2026-12-02T10:00:00Z' },
      { approval_id: 'oud', kind: 'inbound_needs_human_review', subject: 'Old inbound', created_at: '2026-12-01T08:00:00Z' },
      { approval_id: 'd1', kind: 'reply_draft', subject: 'Follow up', created_at: '2026-11-30T12:00:00Z' },
      { approval_id: 't1', kind: 'deal_tasks_approval', subject: 'Next step', created_at: '2026-12-02T11:00:00Z' },
      { approval_id: 'x1', kind: 'deal_decision', subject: 'Move deal', created_at: '2026-12-02T09:00:00Z' },
    ]);
    const { owed, requests, rest } = wachtLijsten(items, NU);
    expect(owed.map((i) => i.approvalId)).toEqual(['oud', 'nieuw']);
    expect(requests.map((i) => i.approvalId)).toEqual(['d1', 't1']);
    expect(requests[0].vlag).toBe(true);
    expect(requests[1].vlag).toBe(false);
    expect(requests[0].wie).toBe('NorthSea Manager');
    expect(rest.map((i) => i.approvalId)).toEqual(['x1']);
  });
});
