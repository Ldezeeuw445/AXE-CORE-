-- 3 dec (Luka, HANDOFF-intelmgr-canoniek): intelmgr wordt de zevende canonieke
-- manager, eigenaar van de product-agent AXE INTEL. Hij krijgt een eigen DAX-computer,
-- always on, zoals de andere managers. De marktfeed-bewaking blijft bij tradingos.
-- Limieten volgens de handoff: 3072 MB, 2 CPU (de tabel-standaard, zoals de oorspronkelijke
-- computers; Companion en AXON kregen op 26 nov 2048 MB / 1.5 CPU).
-- De container start bij de volgende dax-wacht-ronde (ensure_running). Niets verwijderd.
insert into core_dax_computers (id, owner_agent, members, runtime, host, container_name, image, status, computer_mode, cpu_limit, memory_limit_mb, heavy_slots, volumes, metadata)
values
  ('dax-intel-01', 'intelmgr', array['intelmgr'], 'docker', 'strato', 'dax-intel-01', 'axe-dax-base:latest', 'provisioned', 'persistent', 2, 3072, 1,
   '{"home":"dax-intel-01-home","browser":"dax-intel-01-browser","artifacts":"dax-intel-01-artifacts","workspace":"dax-intel-01-workspace"}'::jsonb,
   '{"always_on": true, "manager": "intelmgr"}'::jsonb)
on conflict (id) do nothing;

-- De browsercomputer is van iedereen: ook intelmgr wordt lid.
update core_dax_computers set
  members = (select array_agg(distinct m) from unnest(members || array['intelmgr']) m)
  where id = 'dax-browser-01';
