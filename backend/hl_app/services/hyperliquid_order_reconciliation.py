from __future__ import annotations

import json
import re
import urllib.error
import urllib.request

from .hyperliquid_wallet_authorization import NETWORK_INFO_URLS, _NoRedirect

CLOID_RE = re.compile(r"^0x[0-9a-f]{32}$")
DESERIALIZATION_REJECTION = "Failed to deserialize the JSON body into the target type: action:"


class ReconciliationError(RuntimeError):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def order_status(network: str, account: str, cloid: str) -> dict:
    endpoint = NETWORK_INFO_URLS.get(network)
    if endpoint is None or not CLOID_RE.fullmatch(cloid):
        raise ReconciliationError(422, "订单核对参数非法")
    request = urllib.request.Request(
        endpoint,
        data=json.dumps({"type": "orderStatus", "user": account, "oid": cloid}).encode("ascii"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=8) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/json":
                raise ReconciliationError(503, "Hyperliquid 订单核对不可用")
            raw = response.read(65537)
    except ReconciliationError:
        raise
    except (urllib.error.URLError, OSError) as exc:
        raise ReconciliationError(503, "Hyperliquid 订单核对不可用") from exc
    if len(raw) > 65536:
        raise ReconciliationError(503, "Hyperliquid 订单核对响应非法")
    try:
        result = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ReconciliationError(503, "Hyperliquid 订单核对响应非法") from exc
    if not isinstance(result, dict) or result.get("status") not in {"unknownOid", "order"}:
        raise ReconciliationError(503, "Hyperliquid 订单核对响应非法")
    return result
