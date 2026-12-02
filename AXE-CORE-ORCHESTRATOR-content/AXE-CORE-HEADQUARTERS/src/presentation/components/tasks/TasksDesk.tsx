/**
 * Tasks tab — axe-core-v3 mockup (tasks.html):
 * filters | inbox list | selected detail. Data comes from Tasks.tsx.
 */
import { useMemo, useState, useEffect } from 'react';
import type { AppId } from '@/domain/apps';
import { appMeta } from '@/domain/apps';
// UI is Engels (AGENTS.md: Nederlands in code, Engels in de UI). Tot 2 dec
// stond deze hele desk in het Nederlands, met STATUS_NL uit het domein.
const STATUS_LABEL: Record<TasksDeskStatus, string> = { todo: 'Open', 'in-progress': 'Running', done: 'Done', blocked: 'Waiting' };

export type TasksDeskStatus = 'todo' | 'in-progress' | 'done' | 'blocked';
export type TasksDeskPriority = 'low' | 'medium' | 'high' | 'critical';

export type TasksDeskItem = {
  id: string;
  title: string;
  description?: string;
  status: TasksDeskStatus;
  priority: TasksDeskPriority;
  assignee: string;
  dueAt?: number;
  app: AppId;
};

export type TasksDeskFilter =
  | 'open'
  | 'today'
  | 'managers'
  | 'northsea'
  | 'design'
  | 'done';

type Props = {
  tasks: TasksDeskItem[];
  loading?: boolean;
  initialSelectedId?: string | null;
  onNew: () => void;
  onMarkDone: (id: string) => void;
  onToggleDone: (id: string, done: boolean) => void;
};

const PRIOlabel: Record<TasksDeskPriority, string> = {
  critical: 'P0',
  high: 'P1',
  medium: 'P2',
  low: 'P3',
};

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function endOfToday(): number {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

function isToday(dueAt?: number): boolean {
  if (!dueAt) return false;
  return dueAt >= startOfToday() && dueAt <= endOfToday();
}

function dueLabel(dueAt?: number): string | null {
  if (!dueAt) return null;
  if (isToday(dueAt)) return 'today';
  const d = new Date(dueAt);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function statusBadge(status: TasksDeskStatus): { text: string; tone: string } {
  if (status === 'in-progress') return { text: 'RUNNING', tone: 'stage' };
  if (status === 'blocked') return { text: 'WAITING', tone: 'wait' };
  if (status === 'done') return { text: 'DONE', tone: 'done' };
  return { text: 'OPEN', tone: 'open' };
}

function matchesFilter(t: TasksDeskItem, f: TasksDeskFilter): boolean {
  if (f === 'open') return t.status !== 'done';
  if (f === 'done') return t.status === 'done';
  if (f === 'today') return t.status !== 'done' && isToday(t.dueAt);
  if (f === 'northsea') return t.app === 'northsea';
  if (f === 'managers') {
    return /manager|mgr|axe core|projects/i.test(t.assignee) || t.app === 'axe_core';
  }
  if (f === 'design') {
    return /design|ux|companion/i.test(`${t.title} ${t.assignee} ${t.app}`);
  }
  return true;
}

export function TasksDesk({ tasks, loading, initialSelectedId, onNew, onMarkDone, onToggleDone }: Props) {
  const [filter, setFilter] = useState<TasksDeskFilter>('open');
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null);

  useEffect(() => {
    if (initialSelectedId) setSelectedId(initialSelectedId);
  }, [initialSelectedId]);

  const counts = useMemo(() => {
    const c: Record<TasksDeskFilter, number> = {
      open: 0, today: 0, managers: 0, northsea: 0, design: 0, done: 0,
    };
    for (const t of tasks) {
      (['open', 'today', 'managers', 'northsea', 'design', 'done'] as TasksDeskFilter[]).forEach((f) => {
        if (matchesFilter(t, f)) c[f] += 1;
      });
    }
    return c;
  }, [tasks]);

  const lijst = useMemo(
    () => tasks.filter((t) => matchesFilter(t, filter)),
    [tasks, filter],
  );

  useEffect(() => {
    if (selectedId && !lijst.some((t) => t.id === selectedId)) {
      setSelectedId(lijst[0]?.id ?? null);
    } else if (!selectedId && lijst[0]) {
      setSelectedId(lijst[0].id);
    }
  }, [lijst, selectedId]);

  const selected = lijst.find((t) => t.id === selectedId) ?? null;

  const filters: { id: TasksDeskFilter; label: string }[] = [
    { id: 'open', label: 'All open' },
    { id: 'today', label: 'Today' },
    { id: 'managers', label: 'Managers' },
    { id: 'northsea', label: 'NorthSea' },
    { id: 'design', label: 'Design' },
    { id: 'done', label: 'Done' },
  ];

  return (
    <div className="axe-tasks-v3" data-axe-tasks-desk="v3">
      <section className="axe-tasks-v3-filters" aria-label="Filters">
        <div className="axe-tasks-v3-label">Filters</div>
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            className="axe-tasks-v3-filter"
            data-on={filter === f.id ? 'ja' : undefined}
            onClick={() => setFilter(f.id)}
          >
            {f.label} · {counts[f.id]}
          </button>
        ))}
        <div className="axe-tasks-v3-grow" />
        <button type="button" className="axe-tasks-v3-new" onClick={onNew}>+ New task</button>
      </section>

      <section className="axe-tasks-v3-inbox" aria-label="Inbox">
        <div className="axe-tasks-v3-inbox-kop">
          <span className="axe-tasks-v3-label">Inbox</span>
          {loading && <span className="axe-tasks-v3-chip">Loading…</span>}
        </div>
        <div className="axe-tasks-v3-lijst">
          {lijst.length === 0 && (
            <div className="axe-tasks-v3-leeg">No tasks in this filter</div>
          )}
          {lijst.map((t) => {
            const badge = statusBadge(t.status);
            const due = dueLabel(t.dueAt);
            const meta = [PRIOlabel[t.priority], appMeta(t.app).label, due].filter(Boolean).join(' · ');
            const on = selectedId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className="axe-tasks-v3-row"
                data-on={on ? 'ja' : undefined}
                onClick={() => setSelectedId(t.id)}
              >
                <span
                  className="axe-tasks-v3-ck"
                  data-on={t.status === 'done' ? 'ja' : undefined}
                  role="checkbox"
                  aria-checked={t.status === 'done'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleDone(t.id, t.status !== 'done');
                  }}
                />
                <span className="axe-tasks-v3-row-body">
                  <span className="axe-tasks-v3-title">{t.title}</span>
                  <span className="axe-tasks-v3-meta">{meta}</span>
                </span>
                <span className="axe-tasks-v3-badge" data-tone={badge.tone}>{badge.text}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="axe-tasks-v3-detail" aria-label="Selected">
        <div className="axe-tasks-v3-label">Selected</div>
        {!selected ? (
          <div className="axe-tasks-v3-leeg">Select a task</div>
        ) : (
          <>
            <h2 className="axe-tasks-v3-detail-titel">{selected.title}</h2>
            <p className="axe-tasks-v3-detail-desc">
              {selected.description?.trim() || 'No description.'}
            </p>
            <dl className="axe-tasks-v3-kv">
              <div><dt>Status</dt><dd>{STATUS_LABEL[selected.status]}</dd></div>
              <div><dt>Who</dt><dd>{selected.assignee}</dd></div>
              <div><dt>When</dt><dd>{dueLabel(selected.dueAt) ?? '—'}</dd></div>
              <div>
                <dt>Labels</dt>
                <dd>
                  <span className="axe-tasks-v3-chip">{appMeta(selected.app).label}</span>
                  <span className="axe-tasks-v3-chip">{PRIOlabel[selected.priority]}</span>
                </dd>
              </div>
            </dl>
            <div className="axe-tasks-v3-grow" />
            {selected.status !== 'done' && (
              <button
                type="button"
                className="axe-tasks-v3-done"
                onClick={() => onMarkDone(selected.id)}
              >
                Mark done
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}
