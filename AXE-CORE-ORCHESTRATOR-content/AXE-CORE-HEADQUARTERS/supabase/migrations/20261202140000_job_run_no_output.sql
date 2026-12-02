-- 2 dec 2026: een geplande run zonder output is geen succes.
-- Bewijs (bestanden, rijen, ids) staat in core_job_runs.metadata; de UI toont
-- 'no output' in plaats van ok. NIET toepassen op productie vanuit deze
-- sessie — alleen in de PR. Geen nieuwe tabel, geen RLS-wijziging.
--
-- NIET automatisch toegepast.

alter table public.core_job_runs drop constraint if exists core_job_runs_status_check;

alter table public.core_job_runs
  add constraint core_job_runs_status_check
  check (status in ('running', 'ok', 'fail', 'timeout', 'skipped', 'no_output'));
