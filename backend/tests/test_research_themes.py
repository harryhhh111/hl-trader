from __future__ import annotations

import hashlib
import json
from pathlib import Path

from hl_app.services.research_reports import build_snapshot, load_snapshot, theme_payload

from .test_research_reports import _client, _load_index, _write_index, library


def install_theme(library: Path) -> dict:
    overview = library / "AI泡沫" / "reports" / "ai-bubble.html"
    dashboard = library / "AI泡沫" / "reports" / "assets" / "dashboard.json"
    main = library / "SOFTBANK" / "reports" / "main.html"
    debt = library / "SOFTBANK" / "reports" / "debt-structure.html"
    dashboard.parent.mkdir(parents=True)
    main.parent.mkdir(parents=True)
    overview.write_text(
        '<!doctype html><html><head><title>AI 泡沫</title></head><body><h1>完整专题正文</h1>'
        '<a href="../../SOFTBANK/reports/debt-structure.html#default-risk-triggers">软银风险</a>'
        '<a href="assets/dashboard.json">看板数据</a></body></html>', encoding="utf-8")
    main.write_text('<!doctype html><html><body><h1>软银研究首页</h1></body></html>', encoding="utf-8")
    debt.write_text(
        '<!doctype html><html><body><h1 id="default-risk-triggers">软银债务风险</h1></body></html>',
        encoding="utf-8")
    document = {
        "schema_version": 2,
        "topic_id": "topic:ai-bubble",
        "snapshot_id": "2026-11-26",
        "overview": {
            "headline": "信用市场开始定价 AI 投融资风险",
            "summary": "当前证据不足以推断行业性偿付危机。",
            "observations": [
                {"id": "credit", "title": "信用担忧上升", "detail": "软银 CDS 报价上升。",
                 "source_ids": ["reuters-nov25"]},
            ],
            "risk_chain": [
                {"id": "funding", "title": "投资承诺", "detail": "先核对付款义务。",
                 "source_ids": ["softbank-financials"]},
            ],
            "methodology": "分别核验市场定价和实际偿付。",
            "limitations": ["当前仅覆盖软银集团。"],
            "sources": {
                "reuters-nov25": {"label": "路透 11 月 25 日", "url": "https://example.com/reuters-25",
                                  "published_at": "2026-11-25"},
                "softbank-financials": {"label": "软银半年度财报", "url": "https://example.com/financials",
                                        "published_at": "2026-11-10"},
            },
        },
        "issuers": [{
            "issuer_id": "company:softbank-group",
            "name": "软银集团",
            "legal_name": "SoftBank Group Corp.",
            "summary": "观察 AI 投资承诺、资产估值与母公司偿付压力。",
            "security": {"market": "JP", "mic": "XTKS", "symbol": "9984"},
            "report_id": "softbank-group-debt-structure",
            "report_anchor": "default-risk-triggers",
            "market_as_of": "2026-11-25",
            "financial_as_of": "2026-09-30",
            "market_signal": {"status": "rising", "label": "市场担忧上升"},
            "liquidity_signal": {"status": "unconfirmed", "label": "实际资金缺口待确认"},
            "metrics": [
                {"id": "cds_5y", "label": "五年期违约保障报价", "value": "501", "unit": "bps",
                 "as_of": "2026-11-25", "status": "reported", "source_ids": ["reuters-nov25"]},
                {"id": "current_available_cash", "label": "监测时点实际可动用现金", "value": None,
                 "unit": "JPY_trillion", "as_of": None, "status": "unknown", "source_ids": []},
            ],
            "cds_observations": [
                {"as_of": "2026-11-06", "value_bps": "466", "quote_type": "intraday_high",
                 "source_ids": ["reuters-nov06"]},
                {"as_of": "2026-11-25", "value_bps": "501", "quote_type": "reported_quote",
                 "source_ids": ["reuters-nov25"]},
            ],
            "liquidity_scenario": {
                "status": "partial_scenario", "unit": "JPY_trillion", "opening_as_of": "2026-09-30",
                "opening_headroom": "4.4591",
                "known_outflows": [
                    {"id": "openai_payment", "label": "已付 OpenAI 投资款", "value": "1.5796",
                     "payment_date": "2026-10-01", "source_ids": ["softbank-openai-payment"]},
                    {"id": "bond_redemptions", "label": "未来一年披露的债券赎回", "value": "0.5802",
                     "window_start": "2026-10-01", "window_end": "2027-09-30",
                     "source_ids": ["softbank-briefing"]},
                ],
                "conditional_undrawn_credit": "0.5114", "source_ids": ["softbank-briefing"],
                "coverage_note": "仅扣两项已知支出，不代表实际资金缺口。",
                "missing": ["监测时点实际可动用现金"],
            },
            "watch_items": [{"id": "openai_collateral_call", "label": "有无现金追保或提前还款",
                             "detail": "核实是否触发现金抵押或提前还款要求。",
                             "source_ids": ["softbank-briefing"]}],
            "sources": {
                "reuters-nov06": {"label": "路透 11 月 6 日", "url": "https://example.com/reuters-06",
                                  "published_at": "2026-11-06"},
                "reuters-nov25": {"label": "路透 11 月 25 日", "url": "https://example.com/reuters-25",
                                  "published_at": "2026-11-25"},
                "softbank-briefing": {"label": "软银财报说明", "url": "https://example.com/briefing",
                                      "published_at": "2026-11-10"},
                "softbank-openai-payment": {"label": "软银付款公告", "url": "https://example.com/payment",
                                            "published_at": "2026-10-01"},
            },
        }],
    }
    dashboard.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    index = _load_index(library)
    common = {
        "status": "ready", "content_status": "partial", "layout": "standard", "unpublished_links": {},
        "financial_as_of": "2026-09-30", "market_as_of": "2026-11-25",
    }
    entries = [
        {
            **common, "report_id": "ai-bubble-overview", "title": "AI 泡沫｜信用风险跟踪",
            "entity_id": "topic:ai-bubble", "project_dir": "AI泡沫",
            "entry_path": "AI泡沫/reports/ai-bubble.html", "report_type": "topic",
            "document_updated_at": "2026-11-26", "assets": ["AI泡沫/reports/assets/dashboard.json"],
        },
        {
            **common, "report_id": "softbank-group-main", "title": "软银集团｜研究首页",
            "entity_id": "company:softbank-group", "project_dir": "SOFTBANK",
            "entry_path": "SOFTBANK/reports/main.html", "report_type": "company_research",
            "document_updated_at": "2026-11-26", "assets": [],
        },
        {
            **common, "report_id": "softbank-group-debt-structure", "title": "软银集团｜Arm并表与债务结构",
            "entity_id": "company:softbank-group", "project_dir": "SOFTBANK",
            "entry_path": "SOFTBANK/reports/debt-structure.html", "report_type": "topic",
            "document_updated_at": "2026-11-26", "assets": [],
        },
    ]
    for entry in entries:
        entry["content_sha256"] = hashlib.sha256((library / entry["entry_path"]).read_bytes()).hexdigest()
    index["reports"].extend(entries)
    _write_index(library, index)
    return document


def test_structured_theme_snapshot_and_api(library: Path, tmp_path: Path) -> None:
    install_theme(library)
    output = tmp_path / "out"
    manifest = build_snapshot(library, output)
    assert manifest["totals"] == {"companies": 6, "reports": 9, "themes": 1}
    assert "ai-bubble-overview" in manifest["reports"]
    assert "ai-bubble-overview" not in {
        report_id for company in manifest["companies"] for report_id in company["report_ids"]
    }

    loaded = load_snapshot(output)
    payload = theme_payload(loaded, "ai-bubble")
    assert payload is not None
    assert payload["overview"]["headline"] == "信用市场开始定价 AI 投融资风险"
    assert payload["overview"]["risk_chain"][0]["source_ids"] == ["softbank-financials"]
    assert "default_issuer_id" not in payload
    module = payload["modules"][0]
    assert module["summary"] == "观察 AI 投资承诺、资产估值与母公司偿付压力。"
    assert module["slug"] == "softbank-group"
    assert module["liquidity_scenario"]["remaining_headroom"] == "2.2993"
    assert module["liquidity_scenario"]["headroom_with_credit"] == "2.8107"
    assert [item["report_id"] for item in module["reports"]] == [
        "softbank-group-main", "softbank-group-debt-structure",
    ]

    client = _client(output)
    response = client.get("/api/v1/research/themes/ai-bubble")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json()["data"] == payload
    companies = client.get("/api/v1/research/companies").json()["data"]
    assert companies["totals"] == {"companies": 6, "reports": 9}
    assert client.get("/api/v1/research/themes/missing").status_code == 404
    report = client.get("/api/v1/research/reports/ai-bubble-overview")
    assert report.status_code == 404
    company_report = client.get("/api/v1/research/reports/softbank-group-debt-structure")
    assert company_report.status_code == 200
    assert "软银债务风险" in company_report.json()["data"]["document_html"]


def test_invalid_theme_dashboard_does_not_hide_company_reports(library: Path, tmp_path: Path) -> None:
    document = install_theme(library)
    document["issuers"][0]["metrics"][0]["source_ids"] = ["missing-source"]
    path = library / "AI泡沫" / "reports" / "assets" / "dashboard.json"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    manifest = build_snapshot(library, tmp_path / "out")
    assert manifest["totals"]["themes"] == 0
    assert "ai-bubble-overview" not in manifest["reports"]
    assert "softbank-group-main" in manifest["reports"]
    reason = next(item["reason"] for item in manifest["excluded"] if item["report_id"] == "ai-bubble-overview")
    assert "未登记来源" in reason
