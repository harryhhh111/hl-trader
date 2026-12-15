from __future__ import annotations

import json
import re
import urllib.error
import urllib.request

from .hyperliquid_wallet_authorization import NETWORK_INFO_URLS, _NoRedirect

CLOID_RE = re.compile(r"^0x[0-9a-f]{32}$")


class ReconciliationError(RuntimeError):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _post_info(network: str, payload: dict, subject: str, max_bytes: int = 65536) -> object:
    endpoint = NETWORK_INFO_URLS.get(network)
    if endpoint is None:
        raise ReconciliationError(422, "订单核对参数非法")
    request = urllib.request.Request(
        endpoint,
        data=json.dumps(payload).encode("ascii"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=8) as response:
            if response.status != 200 or response.headers.get_content_type() != "application/json":
                raise ReconciliationError(503, f"Hyperliquid {subject}不可用")
            raw = response.read(max_bytes + 1)
    except ReconciliationError:
        raise
    except (urllib.error.URLError, OSError) as exc:
        raise ReconciliationError(503, f"Hyperliquid {subject}不可用") from exc
    if len(raw) > max_bytes:
        raise ReconciliationError(503, f"Hyperliquid {subject}响应非法")
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ReconciliationError(503, f"Hyperliquid {subject}响应非法") from exc


def order_status(network: str, account: str, cloid: str) -> dict:
    if not CLOID_RE.fullmatch(cloid):
        raise ReconciliationError(422, "订单核对参数非法")
    result = _post_info(
        network, {"type": "orderStatus", "user": account, "oid": cloid}, "订单核对",
    )
    if not isinstance(result, dict) or result.get("status") not in {"unknownOid", "order"}:
        raise ReconciliationError(503, "Hyperliquid 订单核对响应非法")
    return result


def user_fills(network: str, account: str, start_ms: int, end_ms: int) -> list[dict]:
    if type(start_ms) is not int or type(end_ms) is not int or start_ms < 0 or end_ms < start_ms:
        raise ReconciliationError(422, "成交核对时间范围非法")
    cursor = start_ms
    fills: dict[tuple, dict] = {}
    for _page in range(1000):
        result = _post_info(
            network,
            {"type": "userFillsByTime", "user": account, "startTime": cursor, "endTime": end_ms},
            "成交核对", max_bytes=4 * 1024 * 1024,
        )
        if not isinstance(result, list):
            raise ReconciliationError(503, "Hyperliquid 成交核对响应非法")
        for fill in result:
            if not isinstance(fill, dict) or type(fill.get("time")) is not int:
                raise ReconciliationError(503, "Hyperliquid 成交核对响应非法")
            if not cursor <= fill["time"] <= end_ms:
                raise ReconciliationError(503, "Hyperliquid 成交记录超出请求区间")
            identity = (fill.get("tid"), fill.get("hash"), fill["time"])
            if identity in fills and fills[identity] != fill:
                raise ReconciliationError(503, "Hyperliquid 成交记录身份冲突")
            fills[identity] = fill
        if len(result) < 2000:
            return list(fills.values())
        latest = max(fill["time"] for fill in result)
        if latest >= end_ms:
            raise ReconciliationError(503, "Hyperliquid 成交记录分页未推进")
        cursor = latest + 1
    raise ReconciliationError(503, "Hyperliquid 成交记录分页过多，无法完整核对")
