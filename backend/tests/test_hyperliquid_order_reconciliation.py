from __future__ import annotations

import json
from email.message import Message

import pytest

from hl_app.services import hyperliquid_order_reconciliation as reconciliation

ACCOUNT = "0x" + "1" * 40
CLOID = "0x" + "a" * 32


class FakeResponse:
    def __init__(self, body: str, status: int = 200, content_type: str = "application/json") -> None:
        self.body = body.encode()
        self.status = status
        self.headers = Message()
        self.headers["Content-Type"] = content_type

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None

    def read(self, limit: int) -> bytes:
        return self.body[:limit]


def test_order_status_posts_cloid_and_parses_response(monkeypatch) -> None:
    captured = []

    class Opener:
        def open(self, request, timeout):
            captured.append((request, timeout))
            return FakeResponse('{"status":"unknownOid"}')

    monkeypatch.setattr(reconciliation.urllib.request, "build_opener", lambda _handler: Opener())
    assert reconciliation.order_status("mainnet", ACCOUNT, CLOID) == {"status": "unknownOid"}
    request, timeout = captured[0]
    assert json.loads(request.data) == {"type": "orderStatus", "user": ACCOUNT, "oid": CLOID}
    assert request.full_url == "https://api.hyperliquid.xyz/info"
    assert timeout == 8


@pytest.mark.parametrize("body", ['{"status":"other"}', "[]", "not-json"])
def test_order_status_rejects_unrecognized_response(monkeypatch, body: str) -> None:
    class Opener:
        def open(self, _request, timeout):
            return FakeResponse(body)

    monkeypatch.setattr(reconciliation.urllib.request, "build_opener", lambda _handler: Opener())
    with pytest.raises(reconciliation.ReconciliationError, match="响应非法"):
        reconciliation.order_status("mainnet", ACCOUNT, CLOID)
