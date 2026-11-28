import io
import json
import zipfile
from datetime import date, datetime, timezone

import intel_lobby as L


def ld2(client, firm, senate_id, *, income="", expenses="", rtype="Q3", signed="10/20/2026 4:09:27 PM", issues=("TAX",)):
    ali = "".join(f"<ali_info><issueAreaCode>{c}</issueAreaCode></ali_info>" for c in issues)
    return (f"<LOBBYINGDISCLOSURE2><organizationName>{firm}</organizationName><clientName>{client}</clientName>"
            f"<senateID>{senate_id}</senateID><reportType>{rtype}</reportType><income>{income}</income>"
            f"<expenses>{expenses}</expenses><signedDate>{signed}</signedDate><alis>{ali}</alis></LOBBYINGDISCLOSURE2>")


def zipped(*docs):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for i, d in enumerate(docs):
            z.writestr(f"{i}.xml", d)
    return buf.getvalue()


SEC = {"0": {"ticker": "META", "title": "Meta Platforms, Inc."},
       "1": {"ticker": "PCG-PE", "title": "PACIFIC GAS & ELECTRIC CO"},
       "2": {"ticker": "HII", "title": "Huntington Ingalls Industries, Inc."}}


def test_kwartalen_waits_for_the_filing_deadline():
    assert L.kwartalen(date(2026, 11, 28)) == ((2026, 3), (2026, 2))
    assert L.kwartalen(date(2026, 10, 20)) == ((2026, 2), (2026, 1))  # Q3 reports still coming in
    assert L.kwartalen(date(2027, 1, 10)) == ((2026, 3), (2026, 2))
    assert L.kwartalen(date(2027, 2, 1)) == ((2026, 4), (2026, 3))
    assert L.bestand(2026, 3).endswith("/2026_3rdQuarter_XML.zip")


def test_amendment_replaces_the_original():
    # The real case from 2026 Q3: $11.3M filed, corrected to $1.13M 24 minutes later.
    per = L.lees_kwartaal(zipped(
        ld2("Huntington Ingalls Industries", "Huntington Ingalls Industries", "1-1", expenses="11300000.00"),
        ld2("Huntington Ingalls Industries", "Huntington Ingalls Industries", "1-1", expenses="1130000.00",
            rtype="3A", signed="10/20/2026 4:33:50 PM"),
    ))
    assert per["huntington ingalls industries"]["bedrag"] == 1_130_000


def test_in_house_total_already_contains_outside_firms():
    per = L.lees_kwartaal(zipped(
        ld2("Meta Platforms, Inc. and various subsidiaries", "Meta Platforms", "2-2", expenses="5880000"),
        ld2("Meta Platforms, Inc.", "Outside Firm LLC", "3-2", income="120000"),
        ld2("Small Co LLC", "Firm A", "4-4", income="40000"),
        ld2("Small Co", "Firm B", "5-4", income="30000", rtype="3T"),
    ))
    assert per["meta platforms"]["bedrag"] == 5_880_000
    assert len(per["meta platforms"]["firmas"]) == 2
    assert per["small"]["bedrag"] == 70_000  # no in-house report: the firms add up


def test_snapshot_maps_tickers_and_marks_the_unusual():
    nu = L.lees_kwartaal(zipped(
        ld2("Meta Platforms, Inc.", "Meta", "2-2", expenses="6000000", issues=("CPI", "SCI")),
        ld2("Pacific Gas and Electric Company", "PG&E", "6-6", expenses="3150000"),
        ld2("Unknown Benefit Corp", "Odd Association", "7-7", income="20000000.00"),
    ))
    vorig = L.lees_kwartaal(zipped(ld2("Meta Platforms, Inc.", "Meta", "2-2", expenses="5000000")))
    s = L.bouw_snapshot(nu, vorig, L.ticker_index(SEC), (2026, 3), (2026, 2), datetime(2026, 11, 28, tzinfo=timezone.utc))
    meta = next(r for r in s["companies"] if r["ticker"] == "META")
    assert meta["spendUsd"] == 6_000_000 and meta["prevUsd"] == 5_000_000 and meta["changePct"] == 20.0
    assert meta["issues"] == ["CPI", "SCI"]
    assert next(r for r in s["companies"] if r["client"].startswith("Pacific"))["ticker"] == "PCG"  # not PCG-PE
    odd = next(r for r in s["topClients"] if r["client"] == "Unknown Benefit Corp")
    assert odd["ticker"] is None and odd["unusual"] is True
    assert s["quarter"] == "2026 Q3" and s["totals"]["listedClients"] == 2


class FakeDb:
    def __init__(self):
        self.rows, self.log = {}, {}

    def table(self, name):
        return FakeTable(self, name)


class FakeTable:
    def __init__(self, db, name):
        self.db, self.name, self.op, self.payload, self.eqv = db, name, "select", None, None

    def select(self, *_a):
        return self

    def eq(self, _k, v):
        self.eqv = v
        return self

    def limit(self, _n):
        return self

    def upsert(self, row, on_conflict=None):
        self.op, self.payload = "upsert", row
        return self

    def update(self, row):
        self.op, self.payload = "update", row
        return self

    def execute(self):
        store = self.db.rows if self.name == "intel_external_snapshots" else self.db.log
        key = "feed_id"
        if self.op == "upsert":
            store[self.payload[key]] = {**store.get(self.payload[key], {}), **self.payload}
        elif self.op == "update":
            store[self.eqv].update(self.payload)
        else:
            r = store.get(self.eqv)
            return type("R", (), {"data": [r] if r else []})()
        return type("R", (), {"data": []})()


def test_run_writes_the_cache_and_keeps_it_on_failure():
    clients = [ld2(f"Client {i}", f"Firm {i}", f"{i}-{i}", income="10000") for i in range(1000)]
    clients.append(ld2("Meta Platforms, Inc.", "Meta", "x-x", expenses="6000000"))
    files = {L.bestand(2026, 3): zipped(*clients), L.bestand(2026, 2): zipped(*clients[:10]),
             L.SEC_TICKERS: json.dumps(SEC).encode()}
    db = FakeDb()
    nu = datetime(2026, 11, 28, 5, 20, tzinfo=timezone.utc)
    uit = L.run_lobby(db, nu, haal=files.__getitem__)
    assert uit["kwartaal"] == "2026 Q3", uit
    row = db.rows["cache:lobbying:v1"]
    assert row["last_error"] is None and json.loads(row["body"])["companies"][0]["ticker"] == "META"

    def stuk(_url):
        raise RuntimeError("HTTP 500")
    uit = L.run_lobby(db, nu, haal=stuk, forceer=True)
    assert "fout" in uit
    assert json.loads(db.rows["cache:lobbying:v1"]["body"])["companies"][0]["ticker"] == "META"
    assert db.rows["cache:lobbying:v1"]["last_error"] == "HTTP 500"


def test_a_broken_quarter_file_is_an_error_not_an_empty_snapshot():
    files = {L.bestand(2026, 3): zipped(ld2("A", "B", "1-1", income="10000"))}
    db = FakeDb()
    uit = L.run_lobby(db, datetime(2026, 11, 28, tzinfo=timezone.utc), haal=files.__getitem__)
    assert "klanten" in uit["fout"]
    assert db.rows["cache:lobbying:v1"]["body"] == ""


def test_registered_as_a_standing_service():
    d = L.diensten()[0]
    assert d["job_key"] == "axe_core:staande-intel-lobby" and callable(d["run"])
