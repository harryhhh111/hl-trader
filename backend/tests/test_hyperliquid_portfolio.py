import copy
import json
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from hl_app.auth import require_session
from hl_app.routes import hyperliquid
from hl_app.services import hyperliquid_portfolio as portfolio

FIXTURES = Path(__file__).parents[2] / "tests" / "fixtures" / "hyperliquid"
REVISION = "0" * 64


def fixture(name):
    value = json.loads((FIXTURES / name).read_text())
    value["config_revision"] = REVISION
    return value


def underlying(result, coin="BTC"):
    return next(item for item in result["items"] if item["underlying"] == coin)


def test_btc_perp_and_ubtc_spot_combine_economic_exposure():
    result = portfolio.build_exposure(REVISION, [
        fixture("v2_snapshot_hype_btc.json"),
        fixture("v2_snapshot_btc_mstr.json"),
    ])
    btc = underlying(result)
    assert btc["net_size"] == "-0.004"
    assert btc["net_notional"] == "-946.352"
    assert btc["gross_notional"] == "2946.352"
    assert {(market["market_type"], market["coin"]) for market in btc["markets"]} == {
        ("perp", "BTC"), ("spot", "UBTC"),
    }
    assert result["status"] == "ok"
    assert result["totals"]["net_notional"] is not None
    assert result["totals"]["gross_notional"] is not None


def test_same_actual_market_is_deduplicated_across_pair_snapshots():
    first = fixture("v2_snapshot_hype_btc.json")
    second = copy.deepcopy(first)
    second["pair"]["id"] = "hype-btc-copy"
    result = portfolio.build_exposure(REVISION, [first, second])
    btc = underlying(result)
    assert btc["net_size"] == "-0.024"
    assert len(btc["markets"]) == 1
    assert btc["markets"][0]["pair_ids"] == ["hype-btc", "hype-btc-copy"]
    assert result["market_count"] == 2
    assert result["status"] == "partial"


def test_same_underlying_on_different_accounts_is_not_deduplicated():
    first = fixture("v2_snapshot_hype_btc.json")
    second = copy.deepcopy(first)
    second["pair"]["id"] = "hype-btc-other"
    second["pair"]["account_address"] = "0x0000000000000000000000000000000000000044"
    result = portfolio.build_exposure(REVISION, [first, second])
    btc = underlying(result)
    assert btc["net_size"] == "-0.048"
    assert len(btc["markets"]) == 2
    assert len(result["accounts"]) == 2


def test_missing_mark_price_keeps_quantity_but_nulls_notional_totals():
    value = fixture("v2_snapshot_btc_mstr.json")
    value["blocks"]["positions"]["items"][0]["mark_px"] = None
    result = portfolio.build_exposure(REVISION, [value])
    btc = underlying(result)
    assert btc["net_size"] == "0.02"
    assert btc["net_notional"] is None
    assert btc["gross_notional"] is None
    assert result["totals"] == {"net_notional": None, "gross_notional": None}
    assert result["status"] == "partial"


def test_unavailable_positions_are_not_zero_and_flat_positions_are_zero():
    unavailable = fixture("v2_snapshot_hype_btc.json")
    unavailable["blocks"]["positions"]["status"] = "unavailable"
    unavailable["blocks"]["positions"]["items"] = None
    result = portfolio.build_exposure(REVISION, [unavailable])
    assert result["status"] == "unavailable"
    assert result["items"] == []
    assert result["totals"] == {"net_notional": None, "gross_notional": None}

    flat = fixture("v2_snapshot_hype_btc.json")
    flat["blocks"]["positions"]["items"] = []
    result = portfolio.build_exposure(REVISION, [flat])
    assert result["status"] == "ok"
    assert result["totals"] == {"net_notional": "0", "gross_notional": "0"}
    assert result["accounts"][0]["status"] == "ok"


def test_portfolio_route_returns_aggregated_data(monkeypatch):
    expected = {"schema_version": 1, "status": "ok", "items": []}
    calls = []
    monkeypatch.setattr(
        portfolio, "get_portfolio_exposure",
        lambda url, owner: calls.append((url, owner)) or expected,
    )
    app = FastAPI()
    app.state.settings = SimpleNamespace(database_url="postgresql://runtime")
    app.include_router(hyperliquid.router, prefix="/api/v1")
    app.dependency_overrides[require_session] = lambda: None
    response = TestClient(app).get("/api/v1/hyperliquid/portfolio/exposure")
    assert response.status_code == 200
    assert response.json()["data"] == expected
    assert calls == [("postgresql://runtime", None)]
