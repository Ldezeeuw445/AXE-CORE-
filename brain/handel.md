# Hoe de handel werkt

Alles draait op demo-accounts bij MT5, en sinds 1 december 2026 ook op
Alpaca paper (Amerikaanse aandelen). Er wordt niet met echt geld gehandeld.

## Twee brokers, één laag

Een account heeft een `provider`: weggelaten is MetaAPI (MT4/MT5), `alpaca` is
Alpaca. Alles wat het algo veilig maakt — poort, sizing, daglimiet, kill
switch, reconciler, de VPS-runner — praat met de `metaApi…For(cfg)`-functies,
en die sturen een Alpaca-account door naar `alpacaService.ts` met dezelfde
vormen terug. Er is dus geen tweede orderpad.

Drie dingen om te weten:

- **Een Alpaca-account is nooit het "actieve" account.** Actief schrijft
  `metaapi_config`, en dat leest de rest van de app als MetaAPI-sleutel. Het
  handelt via `enabled`, zoals elk tweede account.
- **Volume is aandelen.** De specificatie zegt contract 1, tick 0,01,
  tickwaarde 0,01: sizing geeft risico / stopafstand = hele aandelen.
- **Aandelen uit de Alpaca-lijst blijven van MT5 af** (`ownedByAlpaca`).
  MetaQuotes-Demo voert ook TSLA en AAPL als CFD; zonder deze regel zouden de
  MT5-accounts mee gaan handelen zodra Alpaca ze in de scan zet.

## Het ledger is de rechter

Elke afgesloten trade gaat in één ledger, en datzelfde ledger bepaalt daarna
welke strategie er voor een paar gekozen wordt. Er is geen tweede brein dat
meebeslist.

**De sleutel is `(paar, strategie, timeframe)` — er zit geen account in.** Dat
is de val die je moet kennen: alle accounts storten in dezelfde pot, dus wat
eruitziet als drie onafhankelijke beslissingen op drie accounts is één
ledger-regel die zich uitwaaiert. Vier gelijktijdige identieke goud-longs zijn
zo ontstaan.

Het gevolg voor Luka's opzet — bestaande accounts als controlegroep, per ronde
één nieuw account met alleen de verbeteringen — is dat die **niet werkt** zolang
dit zo is. Het nieuwe account stuurt vanaf de eerste trade de oude aan, en
andersom. De oplossing is een `run`-label in de sleutel, en dat moet gebeuren
vóór er nieuwe demo-accounts bijkomen.

## Uit de day-trader-skill (1 december 2026)

- **`orb`**: opening-range breakout op de New Yorkse opening (range
  09:30–09:45, eerste slot erbuiten, één keer per dag, instap tot 11:30). Alleen
  op m15 of korter; op h1+ altijd `hold`. Doet mee in de self-test zoals elke
  AXE-strategie, dus hij handelt alleen waar het ledger hem op bewijs kiest.
- **Time Machine** (`domain/tradingIntel/timeMachine.ts`): vóór elke opening
  wordt deze stop en dit doel 2000 keer nagespeeld op de eigen recente candles.
  Verwacht resultaat onder −0,05R = geen order. Minder dan 60 candles = niet
  blokkeren. De backtests van het ledger kennen deze rem niet; live is hij dus
  iets strenger dan de backtest.

## Frameworks

Een framework is geen tweede brein: het levert kandidaten aan hetzelfde ledger,
met een eigen prefix, en de ranking kan niet zien welke engine een getal maakte.

| Prefix | Engine | Waar |
|---|---|---|
| `vbt:` | vectorbt | eigen venv op de VPS |
| `nt:` | NautilusTrader | eigen venv, ongeveer een seconde per run |
| `ta:` | TradingAgents | draait op de **lokale** Ollama van de VPS |

Die laatste met opzet lokaal: er horen geen provider-sleutels op de VPS te
staan. En hij zelftest alleen op dagkoersen — hij redeneert over nieuws en
fundamentals met een horizon in dagen, dus op kwartierkoersen vraag je iets wat
hij niet kan beantwoorden.

## Twee dingen die tijd kosten als je ze vergeet

**Het timeframe-vocabulaire is dat van MT5: `h1`, niet `1h`.** Elke engine
krijgt zijn eigen dialect via een vertaalstap. Toen dat ergens miste, gaf `1h`
naast `h1` twee losse ledger-regels voor hetzelfde ding.

**Een half aangesloten framework ziet er van buiten uit alsof het werkt.**
Controleer of de VPS en de repo hetzelfde draaien voor je gelooft dat iets live
is.
