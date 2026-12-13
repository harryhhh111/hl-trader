from __future__ import annotations

from decimal import Decimal, InvalidOperation

from . import hyperliquid_accounts as accounts_service
from . import hyperliquid_pairs as pairs_service
from .process import HyperliquidUnavailable

BTC_SPOT_TOKEN_ID = "0x8f254b963e8468305d409b33aa137c67"


def _decimal_text(value: Decimal) -> str:
    return format(value.normalize(), "f")


def _underlying(leg: dict) -> str:
    if leg["kind"] == "perp" and not leg["dex"] and leg["coin"] == "BTC":
        return "BTC"
    if leg["kind"] == "spot" and leg.get("token_id", "").lower() == BTC_SPOT_TOKEN_ID:
        return "BTC"
    return leg["coin"]


def _parse_size(item: dict) -> Decimal:
    if item.get("side") not in {"long", "short"}:
        raise ValueError("invalid position side")
    size = Decimal(str(item.get("size", "")))
    if not size.is_finite() or size < 0:
        raise ValueError("invalid position size")
    return size if item["side"] == "long" else -size


def _parse_mark(item: dict) -> Decimal | None:
    value = item.get("mark_px")
    if value is None:
        return None
    mark = Decimal(str(value))
    if not mark.is_finite() or mark <= 0:
        raise ValueError("invalid mark price")
    return mark


def _public_market(value: dict) -> dict:
    record = value["record"]
    size = value["size"]
    net = value["net"]
    gross = value["gross"]
    return {
        **record,
        "pair_ids": sorted(set(record["pair_ids"])),
        "signed_size": None if size is None else _decimal_text(size),
        "net_notional": None if net is None else _decimal_text(net),
        "gross_notional": None if gross is None else _decimal_text(gross),
    }


def _aggregate_markets(markets: list[dict]) -> dict:
    sizes = [value["size"] for value in markets]
    nets = [value["net"] for value in markets]
    grosses = [value["gross"] for value in markets]
    return {
        "net_size": None if any(size is None for size in sizes) else _decimal_text(sum(sizes, Decimal(0))),
        "net_notional": None if any(net is None for net in nets) else _decimal_text(sum(nets, Decimal(0))),
        "gross_notional": None if any(gross is None for gross in grosses) else _decimal_text(sum(grosses, Decimal(0))),
    }


def build_exposure(
    revision: str, snapshots: list[dict], initial_diagnostics: list[str] | None = None,
) -> dict:
    diagnostics = list(initial_diagnostics or [])
    complete = not diagnostics
    markets: dict[tuple, dict] = {}
    successful_positions = 0
    successful_accounts = set()
    queried_at = None

    for snapshot in snapshots:
        descriptor = snapshot["pair"]
        account = descriptor["account_address"]
        queried_at = max(queried_at or snapshot["queried_at"], snapshot["queried_at"])
        positions = snapshot["blocks"]["positions"]
        items = positions.get("items")
        if positions.get("status") not in {"ok", "partial"} or not isinstance(items, list):
            diagnostics.append(f"{descriptor['id']} 仓位不可用，基金总计保持未知")
            complete = False
            continue
        successful_positions += 1
        successful_accounts.add(account)
        if positions["status"] != "ok":
            diagnostics.append(f"{descriptor['id']} 仓位块为 partial，基金总计保持未知")
            complete = False
        legs = {leg["coin"]: leg for leg in pairs_service._resolved_legs(descriptor)}
        for item in items:
            coin = item.get("coin")
            leg = legs.get(coin)
            if leg is None:
                diagnostics.append(f"{descriptor['id']} 出现未配置仓位 {coin}，对应敞口保持未知")
                complete = False
                continue
            try:
                size = _parse_size(item)
                mark = _parse_mark(item)
            except (InvalidOperation, ValueError):
                diagnostics.append(f"{descriptor['id']} 的 {coin} 仓位数值非法，对应敞口保持未知")
                complete = False
                continue
            if size == 0:
                continue
            key = (account, *pairs_service._position_market_key(descriptor, leg))
            net = size * mark if mark is not None else None
            gross = abs(net) if net is not None else None
            if net is None:
                diagnostics.append(f"{descriptor['id']} 的 {coin} 标记价不可用，名义总计保持未知")
                complete = False
            current = {
                "record": {
                    "account_address": account,
                    "network": descriptor["network"],
                    "market_type": leg["kind"],
                    "dex": leg["dex"],
                    "coin": coin,
                    "token_id": leg.get("token_id"),
                    "underlying": _underlying(leg),
                    "pair_ids": [descriptor["id"]],
                    "mark_px": None if mark is None else _decimal_text(mark),
                    "queried_at": snapshot["queried_at"],
                },
                "size": size,
                "net": net,
                "gross": gross,
            }
            existing = markets.get(key)
            if existing is None:
                markets[key] = current
                continue
            existing["record"]["pair_ids"].append(descriptor["id"])
            if existing["size"] != size:
                existing.update(size=None, net=None, gross=None)
                diagnostics.append(f"{coin} 同一实际仓位在不同 Pair 快照中数量不一致，对应敞口保持未知")
                complete = False
                continue
            diagnostics.append(f"{coin} 同一实际仓位来自多个 Pair，已按一份仓位计算")
            if snapshot["queried_at"] >= existing["record"]["queried_at"]:
                pair_ids = existing["record"]["pair_ids"]
                markets[key] = current
                current["record"]["pair_ids"] = pair_ids

    public_markets = [_public_market(value) for value in markets.values()]
    public_markets.sort(key=lambda item: (
        item["underlying"], item["account_address"], item["market_type"], item["dex"], item["coin"],
    ))
    grouped: dict[str, list[dict]] = {}
    for value in markets.values():
        grouped.setdefault(value["record"]["underlying"], []).append(value)

    items = []
    for underlying, values in sorted(grouped.items()):
        totals = _aggregate_markets(values)
        items.append({
            "underlying": underlying,
            **totals,
            "markets": sorted(
                [_public_market(value) for value in values],
                key=lambda item: (item["account_address"], item["market_type"], item["dex"], item["coin"]),
            ),
        })

    all_totals = _aggregate_markets(list(markets.values()))
    if not complete:
        all_totals.update(net_notional=None, gross_notional=None)
    status = "ok" if not diagnostics else "partial"
    if successful_positions == 0:
        status = "unavailable"
        all_totals.update(net_size=None, net_notional=None, gross_notional=None)

    accounts = []
    for account in sorted({value["record"]["account_address"] for value in markets.values()} | successful_accounts):
        values = [value for value in markets.values() if value["record"]["account_address"] == account]
        totals = _aggregate_markets(values)
        accounts.append({
            "account_address": account,
            "status": "ok" if account in successful_accounts and all(
                value["size"] is not None for value in values
            ) else "partial",
            "net_notional": totals["net_notional"],
            "gross_notional": totals["gross_notional"],
        })

    return {
        "schema_version": 1,
        "config_revision": revision,
        "status": status,
        "queried_at": queried_at,
        "totals": {
            "net_notional": all_totals["net_notional"],
            "gross_notional": all_totals["gross_notional"],
        },
        "items": items,
        "accounts": accounts,
        "diagnostics": diagnostics,
        "market_count": len(public_markets),
    }


def get_portfolio_exposure(database_url: str, owner_account_id: int | None = None) -> dict:
    revision, descriptors = pairs_service.load_pairs()
    descriptors = accounts_service.apply_active_accounts(database_url, descriptors, owner_account_id)
    snapshots = []
    diagnostics = []
    for descriptor in descriptors:
        if descriptor["account_address"] is None:
            diagnostics.append(f"{descriptor['id']} 未配置账户，基金总计保持未知")
            continue
        try:
            snapshots.append(pairs_service.get_pair_dashboard(
                descriptor["id"], database_url, owner_account_id,
            ))
        except HyperliquidUnavailable:
            diagnostics.append(f"{descriptor['id']} 快照暂不可用，基金总计保持未知")
    if pairs_service.load_pairs()[0] != revision:
        raise HyperliquidUnavailable("pair 配置在基金敞口聚合期间发生变化，请重试", public="pair 配置已变化，请刷新后重试")
    return build_exposure(revision, snapshots, diagnostics)
