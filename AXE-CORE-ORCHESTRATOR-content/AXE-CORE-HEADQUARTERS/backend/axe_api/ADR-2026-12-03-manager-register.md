# ADR-2026-12-03: register voor voorgestelde managers

Status: voorstel. Wacht op akkoord van Luka.

## Context

ADR-2026-11-26 maakte managers en DAX-bots een, met zes canonieke managers en Browser als gedeelde computer. Luka wil nu voor elk terrein (Cron, Task, Memory, Finance, App, Marketing, ALGO, INTEL, Developer, ThinkTank, Support, Legal, Security en een Browser Manager) een volwaardige always-on manager, even capabel als NorthSea Desk.

## Besluit-voorstel

1. `manager_register.py` houdt de voorgestelde managers apart van `CANONIEKE_MANAGERS`. Niets dat live draait verandert.
2. Een manager wordt canoniek (toevoegen aan `CANONIEKE_MANAGERS`, `dax_wacht.ROUTINES`, `agent_workspace`, `core_dax_computers`) pas als hij het volledige skelet heeft: identiteit, computer, hartslag, buildlist, handoffs, geheugen, gesprek, toestemming, gezondheid, plus een test.
3. De bestaande test `test_managers_always_on.py` eist dat elke canonieke manager een routine en een computer heeft. Daarom gaat een manager een voor een naar canoniek, niet allemaal tegelijk.
4. Browser Manager: de huidige code zegt dat Browser geen agent is. Dit ADR stelt voor dat te herzien; tot akkoord blijft het gedrag zoals nu.

## Grenzen

- Geld en buitenwereld blijven per actie een ok vragen (`vaste_toestemming.py`, `northsea_verstuur.py`). Een mandaat (L3) vraagt een eigen ADR.
- Hardware: elke computer is standaard 3072 MB en 2 CPU en `AXE_DAX_MAX_HEAVY` is standaard 3. Meer managers always-on vraagt meer capaciteit dan de huidige 16 GB-VPS.

## Volgorde voor canoniek maken

Risico oplopend: intelmgr, thinktankmgr, cronmgr, taskmgr, memorymgr, appmgr, securitymgr, developermgr, browsermgr, marketingmgr, supportmgr, legalmgr; als laatste de geld-managers financemgr en algomgr.
