"""Validation and derived values for structured research theme dashboards."""
from __future__ import annotations

import copy
import json
import re
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlparse


class ThemeDashboardError(ValueError):
    pass


_ID = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_KEY = re.compile(r"^[a-z0-9]+(?:[_-][a-z0-9]+)*$")
_ENTITY = re.compile(r"^company:[a-z0-9]+(?:-[a-z0-9]+)*$")
_ANCHOR = re.compile(r"^[A-Za-z0-9_-]+$")


def _require(condition: Any, message: str) -> None:
    if not condition:
        raise ThemeDashboardError(message)


def _object(value: Any, required: set[str], context: str, optional: set[str] | None = None) -> dict[str, Any]:
    _require(isinstance(value, dict), f"{context} 必须是对象")
    optional = optional or set()
    _require(required <= set(value), f"{context} 缺少字段 {sorted(required - set(value))}")
    _require(set(value) <= required | optional, f"{context} 包含未知字段 {sorted(set(value) - required - optional)}")
    return value


def _string(value: Any, context: str) -> str:
    _require(isinstance(value, str) and bool(value.strip()) and value == value.strip(), f"{context} 无效")
    _require(len(value) <= 2000, f"{context} 过长")
    return value


def _date(value: Any, context: str, nullable: bool = False) -> str | None:
    if nullable and value is None:
        return None
    _require(isinstance(value, str), f"{context} 必须是日期")
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ThemeDashboardError(f"{context} 不是有效日期") from exc
    return value


def _decimal(value: Any, context: str, nullable: bool = False) -> str | None:
    if nullable and value is None:
        return None
    _require(isinstance(value, str), f"{context} 必须是十进制字符串")
    try:
        parsed = Decimal(value)
    except InvalidOperation as exc:
        raise ThemeDashboardError(f"{context} 不是有效金额") from exc
    _require(parsed.is_finite(), f"{context} 必须是有限数值")
    return value


def _string_list(value: Any, context: str) -> list[str]:
    _require(isinstance(value, list) and len(value) <= 100, f"{context} 必须是有限列表")
    return [_string(item, f"{context} 条目") for item in value]


def _signal(value: Any, context: str) -> dict[str, str]:
    item = _object(value, {"status", "label"}, context)
    return {"status": _string(item["status"], f"{context}.status"),
            "label": _string(item["label"], f"{context}.label")}


def _source_reference_list(value: Any, context: str) -> list[str]:
    items = _string_list(value, context)
    _require(all(_ID.fullmatch(item) for item in items), f"{context} 包含无效来源 ID")
    _require(len(items) == len(set(items)), f"{context} 存在重复来源 ID")
    return items


def _sources(value: Any, context: str) -> dict[str, dict[str, Any]]:
    _require(isinstance(value, dict) and len(value) <= 200, f"{context} 无效")
    sources = {}
    for source_id, raw_source in value.items():
        _require(isinstance(source_id, str) and _ID.fullmatch(source_id), f"{context} 来源 ID 无效")
        source = _object(raw_source, {"label", "url"}, f"{context}.{source_id}", {"published_at", "as_of"})
        url = _string(source["url"], f"{context}.{source_id}.url")
        _require(urlparse(url).scheme in {"http", "https"} and urlparse(url).netloc,
                 f"{context}.{source_id}.url 仅支持 http/https")
        normalized = {"label": _string(source["label"], f"{context}.{source_id}.label"), "url": url}
        for key in ("published_at", "as_of"):
            if key in source:
                normalized[key] = _date(source[key], f"{context}.{source_id}.{key}")
        sources[source_id] = normalized
    return sources


def _checked_source_ids(value: Any, context: str, sources: dict[str, Any]) -> list[str]:
    items = _source_reference_list(value, context)
    _require(set(items) <= set(sources), f"{context} 引用了未登记来源")
    return items


def _narrative_items(value: Any, context: str, sources: dict[str, Any]) -> list[dict[str, Any]]:
    _require(isinstance(value, list) and len(value) <= 100, f"{context} 必须是有限列表")
    items = []
    for position, raw in enumerate(value):
        field = f"{context}[{position}]"
        item = _object(raw, {"id", "title", "detail", "source_ids"}, field)
        _require(isinstance(item["id"], str) and _KEY.fullmatch(item["id"]), f"{field}.id 无效")
        items.append({
            "id": item["id"],
            "title": _string(item["title"], f"{field}.title"),
            "detail": _string(item["detail"], f"{field}.detail"),
            "source_ids": _checked_source_ids(item["source_ids"], f"{field}.source_ids", sources),
        })
    return items


def parse_dashboard(
    payload: bytes,
    *,
    topic_id: str,
    report_entities: dict[str, str],
) -> dict[str, Any]:
    _require(len(payload) <= 1024 * 1024, "专题看板超过 1 MiB 限制")
    try:
        document = json.loads(payload.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ThemeDashboardError("专题看板不是有效 UTF-8 JSON") from exc
    document = _object(document, {
        "schema_version", "topic_id", "snapshot_id", "overview", "issuers",
    }, "dashboard")
    _require(type(document["schema_version"]) is int and document["schema_version"] == 2,
             "仅支持 dashboard schema_version: 2")
    _require(document["topic_id"] == topic_id, "dashboard.topic_id 与报告主体不一致")
    _date(document["snapshot_id"], "dashboard.snapshot_id")
    raw_overview = _object(document["overview"], {
        "headline", "summary", "observations", "risk_chain", "methodology", "limitations", "sources",
    }, "overview")
    overview_sources = _sources(raw_overview["sources"], "overview.sources")
    overview = {
        "headline": _string(raw_overview["headline"], "overview.headline"),
        "summary": _string(raw_overview["summary"], "overview.summary"),
        "observations": _narrative_items(raw_overview["observations"], "overview.observations", overview_sources),
        "risk_chain": _narrative_items(raw_overview["risk_chain"], "overview.risk_chain", overview_sources),
        "methodology": _string(raw_overview["methodology"], "overview.methodology"),
        "limitations": _string_list(raw_overview["limitations"], "overview.limitations"),
        "sources": overview_sources,
    }
    issuers = document["issuers"]
    _require(isinstance(issuers, list) and 0 < len(issuers) <= 100, "issuers 必须是非空有限列表")

    normalized_issuers = []
    seen = set()
    for position, raw in enumerate(issuers):
        context = f"issuers[{position}]"
        issuer = _object(raw, {
            "issuer_id", "name", "legal_name", "summary", "security", "report_id", "report_anchor",
            "market_as_of", "financial_as_of", "market_signal", "liquidity_signal", "metrics",
            "cds_observations", "liquidity_scenario", "watch_items", "sources",
        }, context)
        issuer_id = issuer["issuer_id"]
        _require(isinstance(issuer_id, str) and _ENTITY.fullmatch(issuer_id), f"{context}.issuer_id 无效")
        _require(issuer_id not in seen, f"重复发行人：{issuer_id}")
        seen.add(issuer_id)
        report_id = issuer["report_id"]
        _require(isinstance(report_id, str) and _ID.fullmatch(report_id), f"{context}.report_id 无效")
        _require(report_entities.get(report_id) == issuer_id,
                 f"{context}.report_id 未指向同一发行人的已发布报告")
        _require(isinstance(issuer["report_anchor"], str) and _ANCHOR.fullmatch(issuer["report_anchor"]),
                 f"{context}.report_anchor 无效")
        security = _object(issuer["security"], {"market", "mic", "symbol"}, f"{context}.security")
        normalized_security = {key: _string(security[key], f"{context}.security.{key}")
                               for key in ("market", "mic", "symbol")}

        sources = _sources(issuer["sources"], f"{context}.sources")

        def source_ids(value: Any, field: str) -> list[str]:
            return _checked_source_ids(value, f"{context}.{field}", sources)

        metrics = []
        raw_metrics = issuer["metrics"]
        _require(isinstance(raw_metrics, list) and len(raw_metrics) <= 50, f"{context}.metrics 无效")
        for metric_position, raw_metric in enumerate(raw_metrics):
            field = f"{context}.metrics[{metric_position}]"
            metric = _object(raw_metric, {"id", "label", "value", "unit", "as_of", "status", "source_ids"}, field)
            _require(isinstance(metric["id"], str) and _KEY.fullmatch(metric["id"]), f"{field}.id 无效")
            metrics.append({
                "id": metric["id"],
                "label": _string(metric["label"], f"{field}.label"),
                "value": _decimal(metric["value"], f"{field}.value", nullable=True),
                "unit": _string(metric["unit"], f"{field}.unit"),
                "as_of": _date(metric["as_of"], f"{field}.as_of", nullable=True),
                "status": _string(metric["status"], f"{field}.status"),
                "source_ids": source_ids(metric["source_ids"], f"metrics[{metric_position}].source_ids"),
            })

        observations = []
        raw_observations = issuer["cds_observations"]
        _require(isinstance(raw_observations, list) and len(raw_observations) <= 500,
                 f"{context}.cds_observations 无效")
        for observation_position, raw_observation in enumerate(raw_observations):
            field = f"{context}.cds_observations[{observation_position}]"
            observation = _object(raw_observation, {"as_of", "value_bps", "quote_type", "source_ids"}, field)
            observations.append({
                "as_of": _date(observation["as_of"], f"{field}.as_of"),
                "value_bps": _decimal(observation["value_bps"], f"{field}.value_bps"),
                "quote_type": _string(observation["quote_type"], f"{field}.quote_type"),
                "source_ids": source_ids(observation["source_ids"], f"cds_observations[{observation_position}].source_ids"),
            })

        raw_scenario = _object(issuer["liquidity_scenario"], {
            "status", "unit", "opening_as_of", "opening_headroom", "known_outflows",
            "conditional_undrawn_credit", "source_ids", "coverage_note", "missing",
        }, f"{context}.liquidity_scenario")
        outflows = []
        _require(isinstance(raw_scenario["known_outflows"], list)
                 and len(raw_scenario["known_outflows"]) <= 100, f"{context}.known_outflows 无效")
        for outflow_position, raw_outflow in enumerate(raw_scenario["known_outflows"]):
            field = f"{context}.liquidity_scenario.known_outflows[{outflow_position}]"
            outflow = _object(raw_outflow, {"id", "label", "value", "source_ids"}, field,
                              {"payment_date", "window_start", "window_end"})
            normalized_outflow = {
                "id": _string(outflow["id"], f"{field}.id"),
                "label": _string(outflow["label"], f"{field}.label"),
                "value": _decimal(outflow["value"], f"{field}.value"),
                "source_ids": source_ids(outflow["source_ids"], f"liquidity_scenario.known_outflows[{outflow_position}].source_ids"),
            }
            for key in ("payment_date", "window_start", "window_end"):
                if key in outflow:
                    normalized_outflow[key] = _date(outflow[key], f"{field}.{key}")
            outflows.append(normalized_outflow)
        scenario = {
            "status": _string(raw_scenario["status"], f"{context}.liquidity_scenario.status"),
            "unit": _string(raw_scenario["unit"], f"{context}.liquidity_scenario.unit"),
            "opening_as_of": _date(raw_scenario["opening_as_of"], f"{context}.liquidity_scenario.opening_as_of"),
            "opening_headroom": _decimal(raw_scenario["opening_headroom"], f"{context}.liquidity_scenario.opening_headroom"),
            "known_outflows": outflows,
            "conditional_undrawn_credit": _decimal(
                raw_scenario["conditional_undrawn_credit"],
                f"{context}.liquidity_scenario.conditional_undrawn_credit", nullable=True),
            "source_ids": source_ids(raw_scenario["source_ids"], "liquidity_scenario.source_ids"),
            "coverage_note": _string(raw_scenario["coverage_note"], f"{context}.liquidity_scenario.coverage_note"),
            "missing": _string_list(raw_scenario["missing"], f"{context}.liquidity_scenario.missing"),
        }

        watch_items = []
        _require(isinstance(issuer["watch_items"], list) and len(issuer["watch_items"]) <= 100,
                 f"{context}.watch_items 无效")
        for watch_position, raw_watch in enumerate(issuer["watch_items"]):
            field = f"{context}.watch_items[{watch_position}]"
            watch = _object(raw_watch, {"id", "label", "detail", "source_ids"}, field)
            watch_items.append({
                "id": _string(watch["id"], f"{field}.id"),
                "label": _string(watch["label"], f"{field}.label"),
                "detail": _string(watch["detail"], f"{field}.detail"),
                "source_ids": source_ids(watch["source_ids"], f"watch_items[{watch_position}].source_ids"),
            })

        normalized_issuers.append({
            "issuer_id": issuer_id,
            "name": _string(issuer["name"], f"{context}.name"),
            "legal_name": _string(issuer["legal_name"], f"{context}.legal_name"),
            "summary": _string(issuer["summary"], f"{context}.summary"),
            "security": normalized_security,
            "report_id": report_id,
            "report_anchor": issuer["report_anchor"],
            "market_as_of": _date(issuer["market_as_of"], f"{context}.market_as_of", nullable=True),
            "financial_as_of": _date(issuer["financial_as_of"], f"{context}.financial_as_of", nullable=True),
            "market_signal": _signal(issuer["market_signal"], f"{context}.market_signal"),
            "liquidity_signal": _signal(issuer["liquidity_signal"], f"{context}.liquidity_signal"),
            "metrics": metrics,
            "cds_observations": observations,
            "liquidity_scenario": scenario,
            "watch_items": watch_items,
            "sources": sources,
        })

    return {
        "schema_version": 2,
        "topic_id": topic_id,
        "snapshot_id": document["snapshot_id"],
        "overview": overview,
        "issuers": normalized_issuers,
    }


def module_payload(issuer: dict[str, Any]) -> dict[str, Any]:
    module = copy.deepcopy(issuer)
    scenario = module["liquidity_scenario"]
    remaining = Decimal(scenario["opening_headroom"])
    for outflow in scenario["known_outflows"]:
        remaining -= Decimal(outflow["value"])
    scenario["remaining_headroom"] = format(remaining, "f")
    credit = scenario["conditional_undrawn_credit"]
    scenario["headroom_with_credit"] = format(remaining + Decimal(credit), "f") if credit is not None else None
    return module
