# Master-handoff v2: AXE CORE met een volledig team van managers

Opdracht van Luka (3-4 dec 2026), volledig en zonder keuzes terug te leggen. Uitvoerder: Claude Code (repo AXE-CORE- lokaal, kan tests draaien). Controle door de AXE CORE Manager: niets telt als klaar zonder bewijs.

Luka's woorden: elke manager is net zo belangrijk en volledig capabel, geen halve agents, geen shortcuts. Cron is net zo capabel als NorthSea Desk. Hij wil in gewone taal tegen de Task Manager kunnen zeggen "die taak voor die app" en het terugzien in AXE CORE.

## 1. Het model (vastgelegd, niet opnieuw bespreken)

- AXE CORE is het enige systeem en de hoofd-AI. Geen tweede managementsysteem.
- Managers zijn always-on DAX-bots in AXE CORE. Elke manager is eigenaar van zijn app of terrein: bouwen, testen, afronden, onderhouden, debuggen, promoten en nieuwe functies toevoegen.
- Externe AI-abonnementen (Claude, Grokbot, Cursor, ChatGPT, Kimi) zijn uitvoerders. Hun werk komt als handoff bij de manager van dat terrein, die het controleert, integreert en afrondt.
- Product-agent versus manager: AXE Companion, AXE INTEL en AXE ALGO zijn wat een gebruiker in de app krijgt. Elk heeft een eigen always-on manager in AXE CORE (companionmgr, intelmgr, algomgr) die de app en de agent gezond houdt, verbetert en nieuwe dingen laat leren.
- AXON Memory is een zelfstandige subscription-app met een eigen manager (`axon`) die ook code mag schrijven. De Memory Manager (`memory`) is apart en beheert het geheugen binnen AXE CORE.
- Bestaande id's uit `agent_workspace.py` hergebruiken (cron, task, memory, finance, apps). Een ding, een plek, een naam.

## 2. Stand vandaag

- Canoniek en draaiend volgens de repo: axemanager, projectsmgr, companionmgr, axon, tradingos, northseamgr, intelmgr (PR #366 en #375, intelmgr op getest).
- Alle andere managers staan op `spec` in `manager_register.py`.
- Nog te onderzoeken: Cloudflare-build `axe-core` op commit 30a0cad.

## 3. Alle managers (Luka's lijst, geen weggelaten)

| Manager | id | Uitvoering |
|---|---|---|
| AXE CORE Manager | axemanager | bestaat |
| Project Manager | projectsmgr | bestaat |
| NorthSea Desk Manager | northseamgr | bestaat |
| Trading OS Manager | tradingos | bestaat |
| AXE Companion Manager (incl. Companion Assistant) | companionmgr | bestaat; Assistant en INTEL per gebruiker always-on |
| AXE INTEL Manager | intelmgr | bestaat |
| AXON Memory Manager (code schrijven) | axon | bestaat; code-rechten uitwerken in golf 4 |
| AXE ALGO Manager | algomgr | golf 3 |
| Cron Manager | cron | golf 1 |
| Task Manager | task | golf 1 |
| Memory Manager | memory | golf 1 |
| App Manager | apps | golf 1 |
| Finance Manager | finance | golf 3 |
| Browser Manager | browsermgr | golf 2 |
| Marketing/Social Media Manager | marketingmgr | golf 2 |
| ThinkTank Manager | thinktankmgr | golf 2b |
| AXE Developer Manager | developermgr | golf 2b |
| Security Manager | securitymgr | golf 2 (voorstel assistent; skelet, computer pas na akkoord) |
| Support Manager | supportmgr | golf 2 (voorstel; skelet, computer pas na akkoord) |
| Legal Manager | legalmgr | golf 2 (voorstel; skelet, computer pas na akkoord) |

## 4. Het gedeelde skelet (elke manager, zelfde kwaliteit)

Identiteit; eigen DAX-computer (of expliciet de gedeelde browsercomputer); hartslag en eigen vaste routine; blijvende buildlist; handoff-map; geheugen via AXON; eigen gesprek in AXE CORE; toestemmingsniveau; gezondheidsrapport zichtbaar in AXE CORE.

Buildlist en handoffs per manager:
- `backend/axe_api/handoffs/<id>.md`: scope, status, gedaan, ontbreekt, tests en bewijs, risico's, branch en diff, volgende stap. Parallelle sessies leveren hier in; de manager beheert het.
- De buildlist loopt via AXON Memory (`list_tasks`, `add_task`, `mark_built`, `mark_tested` per project). Geen tweede lijst. Ideeën gaan in de AXON-ideeënbak (`add_catch`) en gaan nooit verloren.
- "Klaar" bestaat alleen met bewijs (pytest-uitvoer, hartslag, ontvangstbewijs).

## 5. Zichtbaar in AXE CORE (Luka: "ik wil het terug kunnen zien")

Bouw in de Managers-desk van AXE CORE per manager een paneel met: stage uit `manager_register.py`, hartslag en computer, buildlist (uit AXON), laatste handoffs, open risico's. Hergebruik de bestaande managerstand uit de zijbalk (PR #374) en `core_manager_messages`; geen nieuwe tabel waar een bestaande volstaat. Tests voor de endpoint en de weergave.

## 6. Task Manager: gewone taal naar de juiste app

Luka zegt "die taak voor die app, die taak voor die app". De Task Manager zet dat om in taken, kiest de manager van die app (bijv. NorthSea Desk of Trading OS), zet ze in zijn buildlist en meldt terug. Routeren en bewaken, niet zelf uitvoeren. Bij twijfel over de app: een korte vraag aan Luka, niet raden. Test met voorbeeldzinnen.

## 7. Per manager de volledige uitwerking

Elke manager krijgt een eigen brief met zijn terrein, tools en harde grens in `agent_workspace.py` en `prompts/<id>.md`, een routine in `dax_wacht.ROUTINES`, een runner in `grok_managers`, een migratie, en tests. Volgende punten zijn specifiek:

- Browser Manager: zeer brede internettoegang binnen autorisaties via `dax-browser-01` (zoeken, lezen, formulieren invullen, screenshots, sites bewaken). Eigen ADR voor het herzien van "Browser is geen agent". Geen verzenden of betalen zonder ok.
- ThinkTank Manager: ontwikkelt continu ideeën volgens het bestaande ThinkTank-plan, scoort en rangschikt ze, zet de beste om in een bouwplan, legt ze vast in de AXON-ideeënbak. Neemt `dax-thinktank-01` en de crew nova/atlas over van axemanager; axemanager krijgt een eigen computer of deelt er een. Eigen ADR; infra pas na akkoord van Luka.
- AXE Developer Manager: code-editor, later een eigen subscription-app. Neemt de Developer-taken van projectsmgr over zodra de app bestaat; tot dan wijst hij naar die computer. Eigen ADR.
- AXON Memory Manager: mag code schrijven in axon-memory-app op feature-branches met tests; mergen en deployen blijft een ok van Luka.
- Companion Manager: beheert AXE Companion Assistant en AXE INTEL per gebruiker, always-on.
- Marketing/Social Media Manager: promotie van elke app; concepten maken, publiceren pas met ok.
- Finance Manager: kosten, abonnementen en credits; routeert naar de goedkoopste engine; nooit kopen, opwaarderen of opzeggen zonder ok.
- Cron Manager: eigenaar van alle schema's, even volledig uitgewerkt als NorthSea Desk; een job die niet twee keer mag draaien draait nooit twee keer.
- Trading OS Manager en AXE ALGO Manager: de twee tradingapps. Analyse, risico, research en paper trading zijn van hen. Orders live alleen met ok.

## 8. Deals en geld: mandaat (L3), gebouwd maar uit

Luka wil dat NorthSea Desk echt belangrijke deals kan maken en dat de tradingmanagers kunnen handelen. De repo blokkeert dat nu bewust (`vaste_toestemming.py`, `northsea_verstuur.py`, `grok_managers.toets_actie`). Bouw daarom een apart mandaat-mechanisme, niet via vaste toestemming:

- per manager en actiesoort: maximumbedrag, limiet per dag, toegestane tegenpartijen of markten, geldigheidsduur met automatische afloop;
- noodstop die alles direct terugzet naar "elke actie een ok";
- volledig logboek, zichtbaar in AXE CORE;
- standaard UIT. Alleen Luka zet het aan, per manager, na paper of demo;
- NorthSea: een mandaat mag nooit de `human_approval_provenance` omzeilen die `send-approved-reply` eist; mandaat levert een goedkeuring met herkomst "mandaat" en de database-regels blijven gelden.

Eigen ADR. Niet inschakelen. Tests dat zonder mandaat niets kan en dat de noodstop werkt.

## 9. Volgorde en bewijs

Voorbereiding: pytest-uitvoer van de huidige stand plakken; Cloudflare-build onderzoeken.

Golf 1: cron, task, memory, apps. Golf 2: browsermgr, marketingmgr, securitymgr, supportmgr, legalmgr. Golf 2b: thinktankmgr, developermgr. Golf 3: finance, algomgr. Golf 4: mandaat-mechanisme, AXON-code-rechten, zichtbaarheid in AXE CORE (punt 5) en Task Manager-routering (punt 6) mogen eerder als ze golf 1 niet blokkeren.

Per golf een commit en een PR met: gewijzigde bestanden, volledige pytest-uitvoer, wat niet kon (migratie, container), risico's. Stage-waarden in `manager_register.py` volgen het bewijs: draait = hartslag en missie; getest = groene pytest; bewezen = echte routine-ronde met ontvangstbewijs.

## 10. Capaciteit

Meet voor elke nieuwe computer eerst `docker stats` en vrij geheugen. Lichte managers: 1024 MB en 1 CPU. Onder `MIN_VRIJ_MB` (1500) vrij: stop en meld dat meer capaciteit nodig is. Meer managers always-on dan de VPS aankan is een hardwarekeuze van Luka; bouw het skelet wel af en zet computers aan zodra er ruimte is.

## 11. Stopregels

Stop en meld aan Luka bij: rode tests die je niet in een commit repareert; te weinig geheugen; migraties uitvoeren of containers starten; alles wat geld, mail of publicatie uitvoert; het inschakelen van een mandaat; een wijziging die live data raakt zonder tests.

## 12. Wat Luka zelf doet

Migraties uitvoeren en containers starten; hardware; akkoord voor Support, Legal en Security; mandaat inschakelen; mergen.

## 13. Bronnen voor ALGO en trading (voorlopig)

De trading-ebooks en gidsen (o.a. 100K Engine, Kronos, Claude Code-gids, Skyvern, OpenJarvis, PAYDAY) zijn voorlopig ingedeeld en deels gelezen. Gebruik ze als achtergrond, niet als waarheid, en verifieer in de repo.
