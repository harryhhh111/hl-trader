from __future__ import annotations

import base64
import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg2
import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from hl_app import wallet_keys
from hl_app.auth import SessionInfo
from hl_app.db import migrate
from hl_app.services import hyperliquid_managed_adjustments as managed
from hl_app.services import hyperliquid_pairs as pairs
from hl_app.services import hyperliquid_wallets as wallets

from .conftest import PostgresNamespace
from .test_hyperliquid_pairs import ADDRESS_LOWER, VALID
from .test_hyperliquid_wallet_crypto import PRIVATE_KEY

pytestmark = pytest.mark.db
WALLET = "0x" + "1" * 40
ACTION_ID = "adjust-0x" + "a" * 32


@pytest.fixture
def ready(postgres_namespace: PostgresNamespace, monkeypatch, tmp_path):
    migrate(postgres_namespace.migration_url)
    postgres_namespace.grant_runtime()
    path = tmp_path / "pairs.json"
    path.write_text(json.dumps(VALID), encoding="utf-8")
    monkeypatch.setenv("HL_APP_PAIRS_CONFIG", str(path))
    monkeypatch.setenv("HL_APP_TRADER_BIN", "/bin/hl")
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", "/var/lib/hl-trader")
    monkeypatch.setenv("HL_APP_TRADING_ENABLED", "true")
    monkeypatch.setattr(managed.authorization, "verify_authorization", lambda *_args: ADDRESS_LOWER)
    monkeypatch.setattr(managed.wallet_crypto, "decrypt_storage", lambda *_args: PRIVATE_KEY)
    pairs.clear_cache()
    with psycopg2.connect(postgres_namespace.runtime_url) as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO hyperliquid_api_wallets (
                    network, pair_id, account_address, wallet_address, wallet_version,
                    status, encrypted_private_key, encryption_version, data_key_id,
                    created_by, updated_by
                ) VALUES ('mainnet', 'nbis-crwv', %s, %s, 1, 'active', 'ENC:v1:test:bm9uY2U=:Y2lwaGVy', 1, 'test', 'test', 'test')
                """,
                (ADDRESS_LOWER, WALLET),
            )
    yield postgres_namespace
    pairs.clear_cache()


def session() -> SessionInfo:
    return SessionInfo("session-hash", "", 0, datetime.now(timezone.utc) + timedelta(hours=1), "harry@example.com")


def report(revision: str, request_id: str, status="succeeded") -> dict:
    return {
        "schema_version": 1,
        "status": status,
        "action_id": ACTION_ID if status != "preview" else None,
        "request_id": request_id,
        "pair_id": "nbis-crwv",
        "network": "mainnet",
        "config_revision": revision,
        "account_address": ADDRESS_LOWER,
        "target_notional": "2000",
        "max_slippage_bps": 10,
        "created_at": "2026-11-04T00:00:00Z",
        "legs": [
            {"coin": "xyz:NBIS", "status": "prepared", "confirmed_qty": "0", "cloid": None, "nonce": None, "oid": None},
            {"coin": "xyz:CRWV", "status": "prepared", "confirmed_qty": "0", "cloid": None, "nonce": None, "oid": None},
        ],
        "diagnostics": [],
    }


def rejection_report(revision: str, request_id: str) -> dict:
    value = report(revision, request_id, "unknown")
    for index, leg in enumerate(value["legs"]):
        leg.update(
            status="unknown",
            cloid=f"0x{chr(ord('a') + index) * 32}",
            oid=None,
            confirmed_qty="0",
            action="buy" if index == 0 else "sell",
            order_qty="1",
            result="结果未知: HTTP 422 Unprocessable Entity body=Failed to deserialize the JSON body into the target type: action: Invalid number of decimals",
        )
    return value


def timeout_report(revision: str, request_id: str) -> dict:
    value = rejection_report(revision, request_id)
    for index, leg in enumerate(value["legs"]):
        leg.update(
            action="buy" if index == 0 else "sell", order_qty="1", result="响应超时",
        )
    return value


def write_current_receipt(tmp_path, value: dict) -> Path:
    directory = tmp_path / "state" / "nbis-crwv" / ADDRESS_LOWER
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "adjust-state.json"
    path.write_text(json.dumps(value), encoding="utf-8")
    return path


def preview(ready, request_id: str) -> dict:
    return managed.preview_managed(
        ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
        "2000", request_id, 1, session(),
    )


def execute(ready, request_id: str) -> dict:
    result, _status = managed.execute_managed(
        ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
        "2000", "2000", request_id, 1, session(),
    )
    return result


def test_managed_preview_execute_and_duplicate_return_original(ready, monkeypatch) -> None:
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    previewed = preview(ready, request_id)
    assert previewed["managed_status"] == "previewed"
    calls = []

    def invoke(argv, _descriptor, _account, _target, execute, pass_fds=()):
        calls.append((argv, execute, pass_fds))
        return report(pairs.load_pairs()[0], request_id)

    monkeypatch.setattr(managed.adjustments, "_invoke", invoke)
    executed = execute(ready, request_id)
    assert executed["managed_status"] == "succeeded" and executed["action_id"] == ACTION_ID
    assert execute(ready, request_id) == executed

    assert len(calls) == 1 and calls[0][1] is True and len(calls[0][2]) == 1
    assert PRIVATE_KEY not in " ".join(calls[0][0])
    assert managed.get_managed_execution(ready.runtime_url, "nbis-crwv", request_id) == executed



def test_request_id_cannot_change_slippage_after_preview(ready, monkeypatch):
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(managed.adjustments, "_invoke", lambda *_args, **_kwargs: pytest.fail("must not execute"))
    with pytest.raises(wallets.WalletError, match="其他调仓请求"):
        managed.execute_managed(ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
            "2000", "2000", request_id, 1, session(), max_slippage_bps=20)
    with pytest.raises(wallets.WalletError, match="其他调仓请求"):
        managed.preview_managed(ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
            "2000", request_id, 1, session(), max_slippage_bps=20)

def test_request_id_cannot_change_weights_after_preview(ready, monkeypatch):
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(managed.adjustments, "_invoke", lambda *_args, **_kwargs: pytest.fail("must not execute"))
    with pytest.raises(wallets.WalletError, match="其他调仓请求"):
        managed.execute_managed(
            ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
            "2000", "2000", request_id, 1, session(), target_leg_weights=["0.9", "1"],
        )
    with pytest.raises(wallets.WalletError, match="其他调仓请求"):
        managed.preview_managed(
            ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
            "2000", request_id, 1, session(), target_leg_weights=["0.9", "1"],
        )


def test_managed_request_id_cannot_change_leg_scope(ready, monkeypatch) -> None:
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(
        managed.adjustments, "preview",
        lambda *args, **_kwargs: {**report(pairs.load_pairs()[0], request_id, "preview"), "leg_indices": args[-1]},
    )
    previewed = managed.preview_managed(
        ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0],
        "2000", request_id, 1, session(), [0],
    )
    assert previewed["leg_indices"] == [0]
    with pytest.raises(wallets.WalletError, match="request_id 已用于其他调仓请求"):
        execute(ready, request_id)


def test_unknown_blocks_new_execution_and_wallet_mutation(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())

    def pre_send_report(*_args, **_kwargs):
        value = report(pairs.load_pairs()[0], request_id, "preview")
        value["legs"][0].update(status="not_required", action="none", order_qty="0")
        return value

    monkeypatch.setattr(managed.adjustments, "preview", pre_send_report)
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(managed.adjustments.AdjustmentError(503, "结果未知")),
    )
    unknown = execute(ready, request_id)
    assert unknown["managed_status"] == "unknown"
    with pytest.raises(wallets.WalletError, match="执行中或待核对"):
        wallets.issue_challenge(
            ready.runtime_url, "nbis-crwv", ADDRESS_LOWER, pairs.load_pairs()[0], "delete", session()
        )
    with pytest.raises(wallets.WalletError, match="执行中或待核对"):
        preview(ready, str(uuid.uuid4()))

    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "failed"
    assert resolved["error_code"] == "not_sent_confirmed"
    assert managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id) == resolved
    assert preview(ready, str(uuid.uuid4()))["managed_status"] == "previewed"


def test_resolve_not_sent_refuses_execution_receipt(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(managed.adjustments.AdjustmentError(503, "结果未知")),
    )
    execute(ready, request_id)
    directory = tmp_path / "state" / "nbis-crwv" / ADDRESS_LOWER
    directory.mkdir(parents=True)
    (directory / "adjust-state.json").write_text(json.dumps({"request_id": request_id}), encoding="utf-8")
    with pytest.raises(wallets.WalletError, match="执行回执"):
        managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)


def test_unknown_action_without_order_identifiers_allows_fresh_preview(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(managed.adjustments, "_invoke", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "unknown"))
    assert execute(ready, request_id)["managed_status"] == "unknown"
    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "incomplete"
    assert all(leg["status"] == "not_sent" for leg in resolved["legs"])
    assert preview(ready, str(uuid.uuid4()))["managed_status"] == "previewed"


def test_deserialization_rejection_reconciles_and_allows_fresh_preview(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: rejection_report(pairs.load_pairs()[0], request_id),
    )
    assert execute(ready, request_id)["managed_status"] == "unknown"
    receipt = rejection_report(pairs.load_pairs()[0], request_id)
    receipt_path = write_current_receipt(tmp_path, receipt)
    calls = []

    def status(network, account, cloid):
        calls.append((network, account, cloid))
        return {"status": "unknownOid"}

    monkeypatch.setattr(managed.reconciliation, "order_status", status)
    monkeypatch.setattr(managed.reconciliation, "user_fills", lambda *_args: [])
    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "incomplete"
    assert resolved["error_code"] == "exchange_reconciled"
    assert all(leg["status"] == "rejected" for leg in resolved["legs"])
    reconciled_receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    assert reconciled_receipt["status"] == "incomplete"
    assert all(leg["status"] == "rejected" for leg in reconciled_receipt["legs"])
    assert len(calls) == 2
    assert managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id) == resolved
    assert len(calls) == 2

    write_current_receipt(tmp_path, receipt)
    second = str(uuid.uuid4())
    assert preview(ready, second)["managed_status"] == "previewed"
    assert json.loads(receipt_path.read_text(encoding="utf-8"))["status"] == "incomplete"

    def invoke_next(*_args, **_kwargs):
        assert json.loads(receipt_path.read_text(encoding="utf-8"))["status"] == "incomplete"
        return report(pairs.load_pairs()[0], second)

    monkeypatch.setattr(managed.adjustments, "_invoke", invoke_next)
    assert execute(ready, second)["managed_status"] == "succeeded"


def test_reconciliation_refuses_known_order_and_keeps_lock(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: rejection_report(pairs.load_pairs()[0], request_id),
    )
    execute(ready, request_id)
    monkeypatch.setattr(
        managed.reconciliation, "order_status",
        lambda _network, _account, cloid: {"status": "order" if cloid.endswith("a" * 32) else "unknownOid"},
    )
    with pytest.raises(wallets.WalletError, match="缺少订单明细"):
        managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert managed.get_managed_execution(ready.runtime_url, "nbis-crwv", request_id)["managed_status"] == "unknown"
    with pytest.raises(wallets.WalletError, match="执行中或待核对"):
        preview(ready, str(uuid.uuid4()))


def test_unknown_orders_reconcile_fills_and_allow_fresh_execution(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: timeout_report(pairs.load_pairs()[0], request_id),
    )
    assert execute(ready, request_id)["managed_status"] == "unknown"
    unknown_receipt = timeout_report(pairs.load_pairs()[0], request_id)
    receipt_path = write_current_receipt(tmp_path, unknown_receipt)
    statuses = {
        "0x" + "a" * 32: {"status": "order", "order": {
            "status": "filled", "cloid": "0x" + "a" * 32, "oid": 101,
        }},
        "0x" + "b" * 32: {"status": "order", "order": {
            "status": "canceled", "cloid": "0x" + "b" * 32, "oid": 102, "sz": "1", "origSz": "1",
        }},
    }
    monkeypatch.setattr(managed.reconciliation, "order_status", lambda _network, _account, cloid: statuses[cloid])
    monkeypatch.setattr(managed.reconciliation, "user_fills", lambda *_args: [{
        "cloid": "0x" + "a" * 32, "oid": 101, "side": "B", "sz": "1", "px": "10", "time": 1,
    }])
    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "incomplete"
    assert resolved["error_code"] == "exchange_reconciled"
    assert [leg["status"] for leg in resolved["legs"]] == ["filled", "rejected"]
    assert resolved["legs"][0]["confirmed_qty"] == "1"
    assert json.loads(receipt_path.read_text(encoding="utf-8"))["status"] == "incomplete"

    second = str(uuid.uuid4())
    preview(ready, second)
    monkeypatch.setattr(
        managed.adjustments, "_invoke", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], second),
    )
    assert execute(ready, second)["managed_status"] == "succeeded"


def test_unknown_oid_and_empty_fills_reconcile_as_not_accepted(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: timeout_report(pairs.load_pairs()[0], request_id),
    )
    execute(ready, request_id)
    monkeypatch.setattr(managed.reconciliation, "order_status", lambda *_args: {"status": "unknownOid"})
    monkeypatch.setattr(managed.reconciliation, "user_fills", lambda *_args: [])
    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "incomplete"
    assert all(leg["status"] == "rejected" and leg["confirmed_qty"] == "0" for leg in resolved["legs"])
    assert preview(ready, str(uuid.uuid4()))["managed_status"] == "previewed"


def test_open_unknown_order_keeps_lock_without_replaying(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: timeout_report(pairs.load_pairs()[0], request_id),
    )
    execute(ready, request_id)
    monkeypatch.setattr(managed.reconciliation, "order_status", lambda _network, _account, cloid: {
        "status": "order", "order": {"status": "open" if cloid.endswith("a" * 32) else "canceled", "cloid": cloid, "oid": 101},
    })
    monkeypatch.setattr(managed.reconciliation, "user_fills", lambda *_args: [])
    with pytest.raises(wallets.WalletError, match="仍未终结"):
        managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert managed.get_managed_execution(ready.runtime_url, "nbis-crwv", request_id)["managed_status"] == "unknown"
    with pytest.raises(wallets.WalletError, match="执行中或待核对"):
        preview(ready, str(uuid.uuid4()))


def test_unknown_request_restores_order_identity_from_receipt(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    request_id = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], request_id, "preview"))
    preview(ready, request_id)
    monkeypatch.setattr(
        managed.adjustments, "_invoke",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(managed.adjustments.AdjustmentError(503, "响应超时")),
    )
    execute(ready, request_id)
    write_current_receipt(tmp_path, timeout_report(pairs.load_pairs()[0], request_id))
    restored = managed.get_managed_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert restored["action_id"] == ACTION_ID
    assert all(leg["status"] == "unknown" and leg["cloid"] for leg in restored["legs"])
    monkeypatch.setattr(managed.reconciliation, "order_status", lambda *_args: {"status": "unknownOid"})
    monkeypatch.setattr(managed.reconciliation, "user_fills", lambda *_args: [])
    resolved = managed.reconcile_execution(ready.runtime_url, "nbis-crwv", request_id)
    assert resolved["managed_status"] == "incomplete"
    assert preview(ready, str(uuid.uuid4()))["managed_status"] == "previewed"


def test_wallet_restores_latest_incomplete_until_success(ready, monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("HL_APP_EXECUTION_STATE_DIR", str(tmp_path / "state"))
    first = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], first, "preview"))
    preview(ready, first)
    monkeypatch.setattr(managed.adjustments, "_invoke", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], first, "incomplete"))
    assert execute(ready, first)["managed_status"] == "incomplete"
    wallet = wallets.get_wallet(ready.runtime_url, "nbis-crwv", ADDRESS_LOWER)
    assert wallet["active_execution"] is None
    assert wallet["recovery_execution"] == {"request_id": first, "status": "incomplete"}

    with psycopg2.connect(ready.runtime_url) as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO hyperliquid_execution_requests (
                    request_id, actor, network, pair_id, account_address, config_revision,
                    target_notional, request_payload_hash, preview_hash, wallet_address,
                    wallet_version, status, result, owner_account_id
                )
                SELECT %s, actor, network, pair_id, account_address, config_revision,
                       target_notional, request_payload_hash, preview_hash, wallet_address,
                       wallet_version, 'succeeded', '{"legs":[]}'::jsonb, owner_account_id
                FROM hyperliquid_execution_requests WHERE request_id = %s
                """,
                (str(uuid.uuid4()), first),
            )
    assert wallets.get_wallet(
        ready.runtime_url, "nbis-crwv", ADDRESS_LOWER,
    )["recovery_execution"] == {"request_id": first, "status": "incomplete"}

    second = str(uuid.uuid4())
    monkeypatch.setattr(managed.adjustments, "preview", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], second, "preview"))
    preview(ready, second)
    monkeypatch.setattr(managed.adjustments, "_invoke", lambda *_args, **_kwargs: report(pairs.load_pairs()[0], second))
    assert execute(ready, second)["managed_status"] == "succeeded"
    wallet = wallets.get_wallet(ready.runtime_url, "nbis-crwv", ADDRESS_LOWER)
    assert wallet["recovery_execution"] is None


def test_offline_key_rotation_dry_run_and_apply(ready, monkeypatch, tmp_path) -> None:
    old_key = os.urandom(32)
    new_key = os.urandom(32)
    nonce = os.urandom(12)
    aad = wallet_keys.storage_aad("mainnet", "nbis-crwv", ADDRESS_LOWER, WALLET, 1)
    encrypted = "ENC:v1:old:" + ":".join((
        base64.b64encode(nonce).decode(),
        base64.b64encode(AESGCM(old_key).encrypt(nonce, PRIVATE_KEY.encode(), aad)).decode(),
    ))
    with psycopg2.connect(ready.runtime_url) as conn:
        with conn.cursor() as cursor:
            cursor.execute(
                "UPDATE hyperliquid_api_wallets SET encrypted_private_key = %s, data_key_id = 'old'",
                (encrypted,),
            )
    old_path = tmp_path / "old.key"
    new_path = tmp_path / "new.key"
    for path, key in ((old_path, old_key), (new_path, new_key)):
        path.write_bytes(base64.b64encode(key))
        path.chmod(0o600)
    monkeypatch.setenv("HL_APP_MIGRATION_DATABASE_URL", ready.migration_url)
    wallet_keys.rotate(str(old_path), str(new_path), "old", "new", False)
    with psycopg2.connect(ready.runtime_url) as conn:
        with conn.cursor() as cursor:
            cursor.execute("SELECT data_key_id FROM hyperliquid_api_wallets")
            assert cursor.fetchone() == ("old",)
    wallet_keys.rotate(str(old_path), str(new_path), "old", "new", True)
    with psycopg2.connect(ready.runtime_url) as conn:
        with conn.cursor() as cursor:
            cursor.execute("SELECT encrypted_private_key, data_key_id FROM hyperliquid_api_wallets")
            value, key_id = cursor.fetchone()
    parts = value.removeprefix("ENC:v1:").split(":")
    plaintext = AESGCM(new_key).decrypt(
        base64.b64decode(parts[1]), base64.b64decode(parts[2]), aad,
    )
    assert key_id == "new" and plaintext.decode() == PRIVATE_KEY
