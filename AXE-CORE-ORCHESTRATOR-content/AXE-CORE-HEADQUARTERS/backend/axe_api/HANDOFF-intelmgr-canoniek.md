# Handoff: intelmgr canoniek maken

Status (3 dec, na uitvoering): stappen 1-5, 7 en 8 staan in code op `manager-skelet` (één commit); de migratie (5) is geschreven maar NIET uitgevoerd, en stap 6 (container op de VPS) is NIET gedaan. Beide wachten op Luka. Oorspronkelijke status: NIET uitgevoerd. Dit was de opdracht voor een uitvoerder die de repo lokaal heeft en de tests kan draaien (Claude Code op de Mac). Besluit van Luka (3 dec 2026): akkoord; de feedcontrole (`intel_bewaker.py`) blijft bij `tradingos`.

## Scope

`intelmgr` wordt de zevende canonieke manager: eigenaar van de product-agent AXE INTEL (onderhouden, verbeteren, nieuwe dingen laten leren). Niet van de marktfeed-bewaking; die blijft bij `tradingos`. Geen geld, geen orders, geen verzending.

## Waarom dit niet blind kan

`test_managers_always_on.py` eist `set(dax_wacht.ROUTINES) == set(alle_managers())` en bouwt een nepdatabase met precies zeven computers. Een manager erbij zonder routine, computer en aangepaste fixture laat die tests falen. Alles hieronder moet in een commit.

## Wijzigingen (alle bestanden in backend/axe_api)

1. `manager_identiteit.py`: voeg `"intelmgr"` toe aan `CANONIEKE_MANAGERS`, `"intelmgr": "AXE INTEL Manager"` aan `MANAGER_NAAM`, en een regel aan `MANAGER_TERREIN` (AXE INTEL, de product-agent, zonder de marktfeed-bewaking).
2. `agent_workspace.py`: voeg `AGENT_WORKSPACES["intelmgr"]` toe met `dax_computer="dax-intel-01"`, `computer_mode="persistent"`, `memory_scope="agent"`, `tools=_VOL` (niet `_CREW`), en een brief in `_BRIEVEN` met dezelfde harde grens als de andere managers (geen orders, geen geld, geen verzending). Voeg `"intelmgr"` toe aan `KLUIS_NAAM`. Let op: de bestaande agent `intel` (signalen in Trading OS) blijft ongemoeid.
3. `dax_wacht.py`: voeg `ROUTINES["intelmgr"]` toe. Gebruik een routine die bestaat in `dax_routine.py`, of voeg daar eerst een toe (bijv. `intel-watch`: de eigen app-gezondheid van AXE INTEL meten). `eisen` en `interval_s` volgen het patroon van `sites-companion` (6 uur).
4. `grok_managers.py`: voeg een runner voor `intelmgr` toe aan `RUNNERS`, zodat `hartslag()` en `diensten()` hem meenemen. Lees eerst hoe `RUNNERS` voor `axon` is gebouwd.
5. Database: nieuwe migratie met een rij in `core_dax_computers` voor `dax-intel-01` (owner_agent `intelmgr`, zelfde limieten als de andere computers: 3072 MB, 2 CPU, always_on). Kijk naar `20261126210000_managers_zijn_dax.sql` voor het patroon.
6. VPS: container `dax-intel-01` starten via de bestaande `ensure_running`. Controleer eerst vrij geheugen (`MIN_VRIJ_MB`, standaard 1500).
7. Tests: in `test_managers_always_on.py` voeg `"dax-intel-01": "intelmgr"` toe aan `LIVE_COMPUTERS`, en pas de tellingen en de titel-assertions aan van zes naar zeven managers. In `test_managers_zijn_dax.py` voeg `"intelmgr"` toe aan `MANAGERS`. Zoek met `grep -rn "northseamgr" .` naar andere plekken met een vaste lijst (o.a. test_manager_fusie.py, de UI "zes managers").
8. `manager_register.py` en `test_manager_register.py`: haal `intelmgr` uit `VOORGESTELD` en pas `test_canonieke_lijst_blijft_zes` aan naar zeven.

## Bewijs vereist voor 'klaar'

- `pytest test_manager_register.py test_managers_always_on.py test_managers_zijn_dax.py test_manager_fusie.py test_agent_workspace.py test_agent_briefs.py test_dax_wacht.py` groen, uitvoer in de handoff geplakt.
- Na uitrol: `core_dax_computers` toont `dax-intel-01` met een recente `last_heartbeat_at`, en er bestaat een missie met `owner_agent = intelmgr`.
- Branch en diff in de PR; niets pushen naar `orchestrator` zonder Luka's ok.

## Risico's

- Capaciteit: een zevende always-on computer op de 16 GB-VPS; maximaal 3 zware taken tegelijk (`AXE_DAX_MAX_HEAVY`).
- `intel`-agent en `intelmgr` mogen niet door elkaar lopen: product-agent versus manager.
- Elke vaste lijst van zes managers die ik niet heb gelezen kan nog breken; het grep-commando hierboven vindt ze.

## Volgende stap na intelmgr

ThinkTank en Developer als aparte managers: eerst beslissen of ze uit `axemanager` en `projectsmgr` worden losgemaakt (`thinktank` en `developer` zijn nu aliassen).
