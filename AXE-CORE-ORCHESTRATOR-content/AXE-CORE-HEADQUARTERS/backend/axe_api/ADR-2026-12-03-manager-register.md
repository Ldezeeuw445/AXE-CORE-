# ADR-2026-12-03: register voor voorgestelde managers

Status: voorstel. Wacht op akkoord van Luka.

## Context

ADR-2026-11-26 maakte managers en DAX-bots een, met zes canonieke managers en Browser als gedeelde computer. Luka wil nu voor elk terrein een volwaardige always-on manager, even capabel als NorthSea Desk.

## Product-agent en manager

AXE Companion, AXE INTEL en AXE ALGO zijn de drie agents die een gebruiker bij de app krijgt (product-agents). Elk krijgt daarnaast een always-on manager in AXE CORE (`companionmgr`, `intelmgr`, `algomgr`) die de app en de product-agent gezond houdt, verbetert en nieuwe dingen laat leren. Product-agent en manager hebben verschillende id's.

## Besluit-voorstel

1. `manager_register.py` houdt de voorgestelde managers apart van `CANONIEKE_MANAGERS`. Niets dat live draait verandert.
2. Bestaande agent-id's worden hergebruikt: `cron`, `task`, `memory`, `finance`, `apps` hebben al een werkplek in `agent_workspace.py`. Er komen geen tweede namen naast. Ze missen nog een DAX-computer, een routine en een test.
3. Een manager wordt canoniek (toevoegen aan `CANONIEKE_MANAGERS`, `dax_wacht.ROUTINES`, `agent_workspace`, `core_dax_computers`) pas als hij het volledige skelet heeft: identiteit, computer, hartslag, buildlist, handoffs, geheugen, gesprek, toestemming, gezondheid, plus een test.
4. `test_managers_always_on.py` eist dat elke canonieke manager een routine en een computer heeft. Daarom gaat een manager een voor een naar canoniek.
5. Browser Manager: de code zegt dat Browser geen agent is. Dit ADR stelt voor dat te herzien; tot akkoord blijft het gedrag zoals nu.
6. `thinktank` en `developer` zijn aliassen van `axemanager` en `projectsmgr`. De ThinkTank- en Developer-managers krijgen daarom nieuwe id's (`thinktankmgr`, `developermgr`) tot Luka beslist of ze uit hun huidige manager worden losgemaakt.

## Grenzen

- Geld en buitenwereld blijven per actie een ok vragen (`vaste_toestemming.py`, `northsea_verstuur.py`, `grok_managers.toets_actie`). Een mandaat (L3) vraagt een eigen ADR.
- Hardware: elke computer is standaard 3072 MB en 2 CPU en `AXE_DAX_MAX_HEAVY` is standaard 3. Meer managers always-on vraagt meer capaciteit dan de huidige 16 GB-VPS.

## Volgorde voor canoniek maken

Risico oplopend: intelmgr, thinktankmgr, cron, task, memory, apps, securitymgr, developermgr, browsermgr, marketingmgr, supportmgr, legalmgr; als laatste de geld-managers finance en algomgr.

## Stand

- 4 dec 2026: `intelmgr` is canoniek (PR 366) en staat in `manager_register.GEPROMOVEERD` op **getest**. Bewijs: dax-intel-01 draait met een verse hartslag, routine `intel-watch` zonder blokkades, en een eigen missie. Volgende stage, `bewezen`, vraagt dat de manager een tijd zelfstandig nuttig werk heeft gedaan.
