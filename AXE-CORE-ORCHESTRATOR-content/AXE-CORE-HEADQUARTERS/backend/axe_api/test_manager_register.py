"""Het register van voorgestelde managers botst niet met de canonieke lijst of agent_workspace."""
import agent_workspace as aw
import manager_identiteit as mi
import manager_register as mr


def test_register_klopt():
    assert mr.fouten() == []


def test_geen_voorgestelde_manager_is_al_canoniek_of_alias():
    for v in mr.VOORGESTELD:
        assert not mi.is_manager(v.id), v.id
        assert v.id not in mi.ALIAS_NAAR_CANONIEK, v.id


def test_canonieke_lijst_is_zeven_met_intelmgr():
    assert len(mi.CANONIEKE_MANAGERS) == 7
    assert "intelmgr" in mi.CANONIEKE_MANAGERS
    assert not any(v.id == "intelmgr" for v in mr.VOORGESTELD)


def test_werkplek_vlag_klopt_met_agent_workspace():
    # Een id dat al een werkplek heeft moet hergebruikt worden, en een nieuw id mag er geen hebben.
    for v in mr.VOORGESTELD:
        assert (v.id in aw.AGENT_WORKSPACES) == v.werkplek, v.id


def test_bestaande_agents_krijgen_geen_tweede_naam():
    for oud in ("cron", "task", "memory", "finance", "apps"):
        assert any(v.id == oud for v in mr.VOORGESTELD), oud
    assert not any(v.id.endswith("mgr") and v.id[:-3] in aw.AGENT_WORKSPACES
                   and v.id[:-3] in {"cron", "task", "memory", "finance", "apps"} for v in mr.VOORGESTELD)


def test_product_agents_hebben_een_eigen_manager():
    assert mr.PRODUCT_AGENTS == {"AXE Companion": "companionmgr", "AXE INTEL": "intelmgr", "AXE ALGO": "algomgr"}
    assert "companionmgr" in mi.CANONIEKE_MANAGERS and "intelmgr" in mi.CANONIEKE_MANAGERS


def test_browser_gebruikt_de_gedeelde_computer():
    b = next(v for v in mr.VOORGESTELD if v.id == "browsermgr")
    assert b.computer == mi.GEDEELDE_COMPUTERS["browser"]


def test_geld_managers_zijn_herkenbaar():
    assert set(mr.geld_managers()) == {"finance", "algomgr"}


def test_intelmgr_staat_op_getest_met_bewijs():
    # 4 dec (Luka): na de controle (hartslag dax-intel-01 + eigen missie) op "getest".
    assert mr.stage_van("intelmgr") == "getest"
    g = next(g for g in mr.GEPROMOVEERD if g.id == "intelmgr")
    assert g.computer == "dax-intel-01" and "hartslag" in g.bewijs
    assert mr.stage_van("algomgr") == "spec" and mr.stage_van("onbekend") is None
