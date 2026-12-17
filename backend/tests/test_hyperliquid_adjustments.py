from __future__ import annotations

import json
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from hl_app.auth import require_session
from hl_app.routes import hyperliquid
from hl_app.services import hyperliquid_accounts as accounts
from hl_app.services import hyperliquid_adjustments as adjustments
from hl_app.services import hyperliquid_pairs as pairs
from hl_app.services import hyperliquid_managed_adjustments as managed

from .test_hyperliquid_pairs import ADDRESS_LOWER, VALID


@pytest.fixture
def configured(monkeypatch, tmp_path):
    path = tmp_path / "pairs.json"
    path.write_text(json.dumps(VALID), encoding="utf-8")
    monkeypatch.setenv("HL_APP_PAIRS_CONFIG", str(path))
    monkeypatch.setenv("HL_APP_TRADER_BIN", "/bin/hl")
    monkeypatch.setenv("HL_APP_MAX_LEG_NOTIONAL_USD", "5000")
    monkeypatch.delenv("HL_APP_TRADING_ENABLED", raising=False)
    monkeypatch.delenv("HL_APP_AGENT_SECRET_FILE", raising=False)
    monkeypatch.delenv("HL_APP_EXECUTION_STATE_DIR", raising=False)
    monkeypatch.setattr(accounts, "apply_active_accounts", lambda _url, descriptors, owner=None: descriptors)
    pairs.clear_cache()
    yield pairs.load_pairs()[0]
    pairs.clear_cache()


def report(revision: str, status: str = "preview") -> dict:
    return {
        "schema_version": 1,
        "status": status,
        "action_id": None,
        "pair_id": "nbis-crwv",
        "network": "mainnet",
        "config_revision": revision,
        "account_address": ADDRESS_LOWER,
        "target_notional": "2000",
        "max_slippage_bps": 10,
        "created_at": "2026-10-30T00:00:00Z",
        "legs": [{"coin": "xyz:NBIS"}, {"coin": "xyz:CRWV"}],
        "diagnostics": [],
    }


@pytest.mark.parametrize("value", [0, 51, True, 5.0, "5"])
def test_invalid_slippage_is_rejected_before_running(value, monkeypatch):
    monkeypatch.setattr(adjustments, "_resolve", lambda *_args: pytest.fail("must not resolve"))
    with pytest.raises(adjustments.AdjustmentError, match="最大滑点"):
        adjustments.preview("unused", "pair", ADDRESS_LOWER, "0" * 64, "2000", max_slippage_bps=value)


def test_default_slippage_is_ten_bps_in_cli_and_web(configured) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    argv = adjustments._base_argv(descriptor, ADDRESS_LOWER, Decimal("2000"), "adjust")
    assert argv[argv.index("--max-slippage-bps") + 1] == "10"
    body = hyperliquid.AdjustmentPreview(
        target_notional="2000", account_address=ADDRESS_LOWER, config_revision=configured,
    )
    assert body.max_slippage_bps == 10


def test_preview_retries_transient_process_failure_once(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    calls = []
    delays = []

    def invoke(*_args, **_kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise adjustments.AdjustmentError(503, "调仓预览失败：响应格式无法识别")
        return report(configured)

    monkeypatch.setattr(adjustments, "_invoke", invoke)
    monkeypatch.setattr(adjustments.time, "sleep", delays.append)
    result = adjustments._run(descriptor, ADDRESS_LOWER, Decimal("2000"), False)
    assert result["status"] == "preview"
    assert len(calls) == 2
    assert delays == [0.2]


def test_preview_rate_limit_is_not_retried(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    calls = []

    def invoke(*_args, **_kwargs):
        calls.append(1)
        raise adjustments.AdjustmentError(429, "调仓预览失败：HTTP 层错误 429")

    monkeypatch.setattr(adjustments, "_invoke", invoke)
    with pytest.raises(adjustments.AdjustmentError) as error:
        adjustments._run(descriptor, ADDRESS_LOWER, Decimal("2000"), False)
    assert error.value.status_code == 429
    assert len(calls) == 1


def test_executor_http_429_is_classified_for_retry_guard(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    argv = adjustments._base_argv(descriptor, ADDRESS_LOWER, Decimal("2000"), "adjust")
    monkeypatch.setattr(adjustments.subprocess, "Popen", lambda *_args, **_kwargs: SimpleNamespace(returncode=1))
    monkeypatch.setattr(
        adjustments, "communicate_bounded", lambda *_args: ("", "失败: HTTP 层错误: HTTP 429"),
    )
    with pytest.raises(adjustments.AdjustmentError) as error:
        adjustments._invoke(argv, descriptor, ADDRESS_LOWER, Decimal("2000"), False)
    assert error.value.status_code == 429


def test_preview_timeout_is_not_retried(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    calls = []

    def invoke(*_args, **_kwargs):
        calls.append(1)
        raise adjustments.AdjustmentError(503, "调仓预览或签名准备超时")

    monkeypatch.setattr(adjustments, "_invoke", invoke)
    with pytest.raises(adjustments.AdjustmentError, match="超时"):
        adjustments._run(descriptor, ADDRESS_LOWER, Decimal("2000"), False)
    assert len(calls) == 1


def test_preview_returns_executor_error_detail(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    argv = adjustments._base_argv(descriptor, ADDRESS_LOWER, Decimal("2000"), "adjust")
    monkeypatch.setattr(adjustments.subprocess, "Popen", lambda *_args, **_kwargs: SimpleNamespace(returncode=1))
    monkeypatch.setattr(
        adjustments, "communicate_bounded",
        lambda *_args: ("", "失败: 响应格式无法识别: invalid type: null"),
    )
    with pytest.raises(adjustments.AdjustmentError, match="invalid type: null"):
        adjustments._invoke(argv, descriptor, ADDRESS_LOWER, Decimal("2000"), False)


def test_custom_slippage_reaches_cli_and_report_must_confirm_it(configured):
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    argv = adjustments._base_argv(descriptor, ADDRESS_LOWER, Decimal("2000"), "adjust", max_slippage_bps=20)
    assert argv[argv.index("--max-slippage-bps") + 1] == "20"
    assert "--active-accounts-checked" in argv
    for payload in (report(configured), {key: value for key, value in report(configured).items() if key != "max_slippage_bps"}):
        with pytest.raises(adjustments.AdjustmentError, match="未确认本次最大滑点"):
            adjustments._parse_report(json.dumps(payload), descriptor, ADDRESS_LOWER, Decimal("2000"), max_slippage_bps=20)
    payload = {**report(configured), "max_slippage_bps": 20}
    assert adjustments._parse_report(json.dumps(payload), descriptor, ADDRESS_LOWER, Decimal("2000"), max_slippage_bps=20) == payload


def test_custom_weights_reach_cli_and_bind_result_identity(configured) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    custom = adjustments._with_target_leg_weights(descriptor, ["0.90", "1"])
    assert descriptor["target_leg_weights"] == ["1", "1"]
    assert custom["target_leg_weights"] == ["0.9", "1"]
    argv = adjustments._base_argv(custom, ADDRESS_LOWER, Decimal("2000"), "adjust")
    positions = [index for index, value in enumerate(argv) if value == "--target-leg-weight"]
    assert [argv[index + 1] for index in positions] == ["0.9", "1"]
    weighted = {**report(configured), "target_leg_weights": ["0.9", "1"]}
    assert adjustments._parse_report(json.dumps(weighted), custom, ADDRESS_LOWER, Decimal("2000")) == weighted
    with pytest.raises(adjustments.AdjustmentError, match="身份校验失败"):
        adjustments._parse_report(json.dumps(weighted), descriptor, ADDRESS_LOWER, Decimal("2000"))
    default_hash = managed._payload_hash(descriptor, ADDRESS_LOWER, Decimal("2000"), configured, 1, [0, 1])
    custom_hash = managed._payload_hash(custom, ADDRESS_LOWER, Decimal("2000"), configured, 1, [0, 1])
    assert default_hash != custom_hash


@pytest.mark.parametrize(
    "value",
    [["0", "1"], ["1.1", "1"], ["0.9", "0.9"], ["NaN", "1"], ["0.9"], [0.9, "1"], "0.9,1"],
)
def test_invalid_custom_weights_are_rejected(value) -> None:
    with pytest.raises(adjustments.AdjustmentError, match="target_leg_weights") as error:
        adjustments._with_target_leg_weights({}, value)
    assert error.value.status_code == 422


def test_preview_resolves_active_identity_and_passes_decimal_target(configured, monkeypatch) -> None:
    calls = []
    monkeypatch.setattr(adjustments, "_run", lambda descriptor, account, target, execute, **_kwargs: calls.append(
        (descriptor["id"], account, target, execute),
    ) or report(configured))
    result = adjustments.preview("postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000")
    assert calls == [("nbis-crwv", ADDRESS_LOWER, Decimal("2000"), False)]
    assert result["execution_enabled"] is False
    assert result["browser_wallet_enabled"] is True
    assert result["max_leg_notional_usd"] == "5000"


def test_default_leg_notional_limit_is_15000(monkeypatch) -> None:
    monkeypatch.delenv("HL_APP_MAX_LEG_NOTIONAL_USD", raising=False)
    assert adjustments._maximum() == Decimal("15000")


def test_selected_leg_scope_is_passed_and_checked(configured, monkeypatch) -> None:
    calls = []

    def run(_descriptor, _account, _target, execute, leg_indices=None, **_kwargs):
        calls.append((execute, leg_indices))
        return {**report(configured), "leg_indices": [0]}

    monkeypatch.setattr(adjustments, "_run", run)
    result = adjustments.preview(
        "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", leg_indices=[0],
    )
    assert result["leg_indices"] == [0]
    assert calls == [(False, [0])]
    with pytest.raises(adjustments.AdjustmentError, match="不重复"):
        adjustments.preview(
            "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", leg_indices=[0, 0],
        )
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    with pytest.raises(adjustments.AdjustmentError, match="身份校验失败"):
        adjustments._parse_report(json.dumps(report(configured)), descriptor, ADDRESS_LOWER, Decimal("2000"), leg_indices=[0])


def test_stale_revision_or_account_is_rejected_before_running(configured, monkeypatch) -> None:
    monkeypatch.setattr(adjustments, "_run", lambda *_args: pytest.fail("must not run"))
    with pytest.raises(adjustments.AdjustmentError, match="配置已变化") as error:
        adjustments.preview("postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, "0" * 64, "2000")
    assert error.value.status_code == 409
    with pytest.raises(adjustments.AdjustmentError, match="账户已变化") as error:
        adjustments.preview("postgresql://runtime", "nbis-crwv", "0x" + "1" * 40, configured, "2000")
    assert error.value.status_code == 409


def test_dynamic_shared_market_uses_actual_active_accounts(configured, monkeypatch, tmp_path) -> None:
    data = json.loads(json.dumps(VALID))
    data["pairs"].append({
        "id": "eth-btc", "label": "ETH / BTC", "enabled": True, "network": "mainnet",
        "dex": "", "coins": ["ETH", "BTC"], "account_address": None, "unlock_anchors": None,
    })
    path = tmp_path / "shared-pairs.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setenv("HL_APP_PAIRS_CONFIG", str(path))
    pairs.clear_cache()
    revision = pairs.load_pairs()[0]
    bindings = {"hype-btc": ADDRESS_LOWER, "eth-btc": ADDRESS_LOWER}

    def active(_url, descriptors, _owner=None):
        return [
            {**item, "account_address": bindings.get(item["id"], item["account_address"])}
            for item in descriptors
        ]

    monkeypatch.setattr(accounts, "apply_active_accounts", active)
    monkeypatch.setattr(adjustments, "_run", lambda *_args, **_kwargs: pytest.fail("must not run"))
    with pytest.raises(adjustments.AdjustmentError, match="多个 Pair 共用") as error:
        adjustments.preview("postgresql://runtime", "hype-btc", ADDRESS_LOWER, revision, "2000")
    assert error.value.status_code == 409
    assert "eth-btc" in error.value.detail and "BTC" in error.value.detail

    bindings["eth-btc"] = "0x0000000000000000000000000000000000000044"
    descriptor, account = adjustments._resolve(
        "postgresql://runtime", "hype-btc", ADDRESS_LOWER, revision,
    )
    assert descriptor["id"] == "hype-btc" and account == ADDRESS_LOWER


def test_execute_requires_exact_confirmation_and_clears_snapshot_cache(configured, monkeypatch) -> None:
    with pytest.raises(adjustments.AdjustmentError, match="确认金额"):
        adjustments.execute("postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", "1000")
    calls = []
    monkeypatch.setattr(adjustments, "_run", lambda descriptor, account, target, execute, **_kwargs: calls.append(execute) or report(configured, "succeeded"))
    cleared = []
    monkeypatch.setattr(pairs, "clear_runtime_cache", lambda: cleared.append(True))
    result = adjustments.execute("postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", "2000")
    assert result["status"] == "succeeded"
    assert calls == [True]
    assert cleared == [True]


def test_execution_is_disabled_by_default_before_process_start(configured) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    with pytest.raises(adjustments.AdjustmentError, match="真实调仓未开启") as error:
        adjustments._run(descriptor, ADDRESS_LOWER, Decimal("2000"), True)
    assert error.value.status_code == 503


def test_known_unknown_process_report_is_returned_not_hidden(configured, monkeypatch) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    monkeypatch.setenv("HL_APP_TRADING_ENABLED", "true")
    monkeypatch.setenv("HL_APP_AGENT_SECRET_FILE", "/run/agent.key")
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", "/var/lib/hl-trader")
    monkeypatch.setattr(adjustments.subprocess, "Popen", lambda *_args, **_kwargs: type("Process", (), {"returncode": 3})())
    monkeypatch.setattr(adjustments, "communicate_bounded", lambda *_args: (json.dumps(report(configured, "unknown")), ""))
    result = adjustments._run(descriptor, ADDRESS_LOWER, Decimal("2000"), True)
    assert result["status"] == "unknown"


def test_asymmetric_report_must_confirm_pair_weights(configured, monkeypatch, tmp_path) -> None:
    data = json.loads(json.dumps(VALID))
    data["pairs"][1]["target_leg_weights"] = ["0.8", "1"]
    path = tmp_path / "weighted-pairs.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setenv("HL_APP_PAIRS_CONFIG", str(path))
    pairs.clear_cache()
    weighted_revision, descriptors = pairs.load_pairs()
    descriptor = next(item for item in descriptors if item["id"] == "nbis-crwv")
    with pytest.raises(adjustments.AdjustmentError, match="身份校验失败"):
        adjustments._parse_report(json.dumps(report(weighted_revision)), descriptor, ADDRESS_LOWER, Decimal("2000"))
    weighted = {**report(weighted_revision), "target_leg_weights": ["0.8", "1"]}
    assert adjustments._parse_report(json.dumps(weighted), descriptor, ADDRESS_LOWER, Decimal("2000")) == weighted


def test_result_identity_mismatch_is_rejected(configured) -> None:
    descriptor = next(item for item in pairs.load_pairs()[1] if item["id"] == "nbis-crwv")
    malformed = report(configured)
    malformed["account_address"] = "0x" + "1" * 40
    with pytest.raises(adjustments.AdjustmentError, match="身份校验失败"):
        adjustments._parse_report(json.dumps(malformed), descriptor, ADDRESS_LOWER, Decimal("2000"))


def test_http_preview_and_execute_contract(configured, monkeypatch) -> None:
    app = FastAPI()
    app.state.settings = SimpleNamespace(database_url="postgresql://runtime")
    app.include_router(hyperliquid.router, prefix="/api/v1")
    app.dependency_overrides[require_session] = lambda: None
    client = TestClient(app)
    calls = []

    def run(descriptor, _account, _target, execute, **_kwargs):
        calls.append(descriptor["target_leg_weights"])
        return {**report(configured, "succeeded" if execute else "preview"), "target_leg_weights": descriptor["target_leg_weights"]}

    monkeypatch.setattr(adjustments, "_run", run)
    body = {
        "target_notional": "2000",
        "target_leg_weights": ["0.9", "1"],
        "max_slippage_bps": 5,
        "account_address": ADDRESS_LOWER,
        "config_revision": configured,
    }
    preview = client.post("/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/preview", json=body)
    assert preview.status_code == 200
    assert preview.json()["data"]["status"] == "preview"
    assert preview.json()["data"]["execution_enabled"] is False
    execute = client.post(
        "/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/execute",
        json={**body, "confirmation": "2000"},
    )
    assert execute.status_code == 200
    assert execute.json()["data"]["status"] == "succeeded"
    assert calls == [["0.9", "1"], ["0.9", "1"]]
    assert client.post(
        "/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/preview",
        json={**body, "unexpected": True},
    ).status_code == 422


def test_http_reconcile_contract(configured, monkeypatch) -> None:
    app = FastAPI()
    app.state.settings = SimpleNamespace(database_url="postgresql://runtime")
    app.include_router(hyperliquid.router, prefix="/api/v1")
    app.dependency_overrides[require_session] = lambda: None
    client = TestClient(app)
    request_id = "123e4567-e89b-42d3-a456-426614174000"
    calls = []

    def resolve(url, pair_id, value, owner):
        calls.append((url, pair_id, value, owner))
        return {"request_id": value, "managed_status": "incomplete", "error_code": "exchange_reconciled"}

    monkeypatch.setattr(hyperliquid.managed_adjustments_service, "reconcile_execution", resolve)
    response = client.post(
        f"/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/{request_id}/reconcile"
    )
    assert response.status_code == 200
    assert response.json()["data"]["error_code"] == "exchange_reconciled"
    assert calls == [("postgresql://runtime", "nbis-crwv", request_id, None)]


API_WALLET = "0x1111111111111111111111111111111111111111"
ACTION_ID = "adjust-0x" + "a" * 32
SIGNATURE = "0x" + "1" * 130


def browser_report(revision: str, status: str = "prepared") -> dict:
    return {
        **report(revision, status),
        "action_id": ACTION_ID,
        "expected_signer": API_WALLET,
    }


def test_pre_send_unknown_allows_only_zero_not_required_legs() -> None:
    row = {"action_id": None, "result": {"legs": [
        {"status": "not_required", "action": "none", "order_qty": "0", "confirmed_qty": "0", "cloid": None, "nonce": None, "oid": None},
        {"status": "prepared", "confirmed_qty": "0", "cloid": None, "nonce": None, "oid": None},
    ]}}
    managed._require_pre_send_unknown(row)

    for changes in (
        {"action": "buy"},
        {"order_qty": "1"},
        {"oid": 123},
        {"confirmed_qty": "1"},
    ):
        invalid = json.loads(json.dumps(row))
        invalid["result"]["legs"][0].update(changes)
        with pytest.raises(managed.wallets.WalletError):
            managed._require_pre_send_unknown(invalid)


def test_browser_prepare_needs_no_server_secret(configured, monkeypatch) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", "/var/lib/hl-trader")
    calls = []
    monkeypatch.setattr(adjustments, "_invoke", lambda argv, _descriptor, _account, _target, execute: calls.append(
        (argv, execute),
    ) or browser_report(configured))
    result = adjustments.prepare_browser(
        "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", API_WALLET,
    )
    assert result["status"] == "prepared"
    assert calls[0][0][3] == "adjust-prepare"
    assert calls[0][1] is False
    assert "--secret-file" not in calls[0][0]


def test_browser_rejects_original_account_and_bad_signature(configured, monkeypatch) -> None:
    monkeypatch.setattr(adjustments, "_invoke", lambda *_args: pytest.fail("must not invoke"))
    with pytest.raises(adjustments.AdjustmentError, match="必须不同"):
        adjustments.prepare_browser(
            "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", ADDRESS_LOWER,
        )
    with pytest.raises(adjustments.AdjustmentError, match="65 字节"):
        adjustments.submit_browser(
            "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", API_WALLET,
            ACTION_ID, [{"leg_index": 0, "signature": "0x12"}],
        )


def test_browser_submit_passes_verified_signature_envelope(configured, monkeypatch) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", "/var/lib/hl-trader")
    calls = []
    monkeypatch.setattr(adjustments, "_invoke", lambda argv, _descriptor, _account, _target, execute: calls.append(
        (argv, execute),
    ) or browser_report(configured, "succeeded"))
    result = adjustments.submit_browser(
        "postgresql://runtime", "nbis-crwv", ADDRESS_LOWER, configured, "2000", API_WALLET,
        ACTION_ID, [{"leg_index": 0, "signature": SIGNATURE}],
    )
    assert result["status"] == "succeeded"
    assert calls[0][0][3] == "adjust-submit"
    assert calls[0][1] is True
    assert json.loads(calls[0][0][calls[0][0].index("--signatures") + 1]) == [
        {"leg_index": 0, "signature": SIGNATURE},
    ]


def test_http_browser_prepare_and_submit_contract(configured, monkeypatch) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", "/var/lib/hl-trader")
    app = FastAPI()
    app.state.settings = SimpleNamespace(database_url="postgresql://runtime")
    app.include_router(hyperliquid.router, prefix="/api/v1")
    app.dependency_overrides[require_session] = lambda: None
    client = TestClient(app)

    def invoke(argv, _descriptor, _account, _target, execute):
        status = "prepared" if "adjust-prepare" in argv else "succeeded"
        return browser_report(configured, status)

    monkeypatch.setattr(adjustments, "_invoke", invoke)
    body = {
        "target_notional": "2000",
        "max_slippage_bps": 5,
        "account_address": ADDRESS_LOWER,
        "config_revision": configured,
        "expected_signer": API_WALLET,
    }
    prepared = client.post("/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/browser-prepare", json=body)
    assert prepared.status_code == 200
    assert prepared.json()["data"]["status"] == "prepared"
    submitted = client.post(
        "/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/browser-submit",
        json={**body, "action_id": ACTION_ID, "signatures": [{"leg_index": 0, "signature": SIGNATURE}]},
    )
    assert submitted.status_code == 200
    assert submitted.json()["data"]["status"] == "succeeded"
