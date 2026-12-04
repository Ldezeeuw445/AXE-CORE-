# Managers en uitvoerders: regels (Luka, 4 dec 2026)

Aanvulling op `AGENTS.md`. Geldt voor elke manager en elke uitvoerder (Claude Code, Grok Build, Codex, Cursor, Cowork). De volledige uitwerking staat in `docs/HANDOFF-MASTER-afmaken.md`; lees die voor je aan een manager begint.

Luka's regel: elke manager is net zo belangrijk en volledig capabel als NorthSea Desk. Geen halve agents, geen shortcuts. De Task Manager werkt in gewone taal: "die taak voor die app" betekent dat hij de taak naar de manager van die app routeert, in diens buildlist zet en terugmeldt.

## Handoff-formaat

Elke manager heeft een handoff-bestand in `backend/axe_api/handoffs/<id>.md` met:

- scope: wat de manager beheert
- status: wat draait, wat niet
- gedaan: wat af is, met bewijs
- ontbreekt: wat nog open staat
- tests en bewijs: pytest-uitvoer, hartslag, ontvangstbewijs
- risico's: wat kan breken
- branch en diff: waar het werk staat
- volgende stap: wat de volgende sessie moet doen

Parallelle sessies leveren hier in; de manager van dat terrein beheert het bestand.

## Bewijs

"Klaar" bestaat alleen met bewijs: een groene pytest-run, een hartslag of een ontvangstbewijs. Een spec, plan of beschrijving is geen bewijs. De workflow `.github/workflows/backend-tests.yml` draait pytest bij elke PR; zonder groene CI-run is een PR geen bewijs.

## Kruisreview

Eén uitvoerder bouwt, een andere beoordeelt de diff voordat iets als klaar telt. Niemand keurt zijn eigen werk goed. De reviewer leest de diff, controleert de tests en meldt wat hij niet kon verifiëren.

## Geen geld zonder ok

Nooit kopen, opwaarderen, opzeggen, versturen, mailen of publiceren zonder expliciete ok van Luka. Het mandaat-mechanisme (master-handoff §8) is nog niet gebouwd; als het er is, staat het standaard uit en zet alleen Luka het aan, per manager, na paper of demo.

## Stopregels

Stop en meld aan Luka bij: rode tests die je niet in een commit repareert; te weinig geheugen; migraties uitvoeren of containers starten; alles wat geld, mail of publicatie uitvoert; het inschakelen van een mandaat; een wijziging die live data raakt zonder tests.
