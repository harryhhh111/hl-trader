import assert from "node:assert/strict";
import test from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import App from "@/App";
import { companyReportLink, formatThemeValue, ResearchThemeModulePage, ResearchThemePage } from "./research-theme-page";
import type { ResearchReportSummary, ResearchThemeDetail } from "@/lib/types/research";

const reports: ResearchReportSummary[] = [
  {
    report_id: "softbank-group-main", entity_id: "company:softbank-group", title: "软银集团｜研究首页",
    report_type: "company_research", status: "ready", content_status: "partial",
    document_updated_at: "2026-11-26", financial_as_of: "2026-09-30", market_as_of: "2026-11-25",
  },
  {
    report_id: "softbank-group-debt-structure", entity_id: "company:softbank-group", title: "软银集团｜Arm并表与债务结构",
    report_type: "topic", status: "ready", content_status: "partial",
    document_updated_at: "2026-11-26", financial_as_of: "2026-09-30", market_as_of: "2026-11-25",
  },
];

const theme: ResearchThemeDetail = {
  snapshot_id: "s" + "1".repeat(32),
  generated_at: "2026-11-26T00:00:00Z",
  entity_id: "topic:ai-bubble",
  slug: "ai-bubble",
  title: "AI 泡沫｜信用风险跟踪",
  report: {
    report_id: "ai-bubble-overview", entity_id: "topic:ai-bubble", title: "AI 泡沫｜信用风险跟踪",
    report_type: "topic", status: "ready", content_status: "partial",
    document_updated_at: "2026-11-26", financial_as_of: "2026-09-30", market_as_of: "2026-11-25",
  },
  dashboard_snapshot_id: "2026-11-26",
  overview: {
    headline: "信用市场开始定价 AI 投融资风险",
    summary: "当前证据不足以推断行业性偿付危机。",
    observations: [
      { id: "credit", title: "信用担忧上升", detail: "软银 CDS 报价上升，但不能直接证明实际资金缺口。", source_ids: ["reuters"] },
      { id: "coverage", title: "覆盖范围有限", detail: "当前仅覆盖软银集团，不输出行业泡沫概率。", source_ids: [] },
    ],
    risk_chain: [
      { id: "funding", title: "AI 投资承诺", detail: "核对资本配置和付款义务。", source_ids: ["softbank"] },
      { id: "credit", title: "现金需求与信用定价", detail: "分别验证市场报价与实际偿付能力。", source_ids: ["reuters"] },
    ],
    methodology: "分别核验市场定价和实际偿付，不把情景试算当作实时现金。",
    limitations: ["当前仅覆盖软银集团。", "完整偿付时间表仍待核对。"],
    sources: {
      reuters: { label: "路透信用报价", url: "https://example.com/reuters", published_at: "2026-11-25" },
      softbank: { label: "软银财报说明", url: "https://example.com/softbank", published_at: "2026-11-10" },
    },
  },
  modules: [{
    issuer_id: "company:softbank-group", slug: "softbank-group", name: "软银集团",
    legal_name: "SoftBank Group Corp.", summary: "观察 AI 投资承诺、资产估值与母公司偿付压力。", security: { market: "JP", mic: "XTKS", symbol: "9984" },
    report_id: "softbank-group-debt-structure", report_anchor: "default-risk-triggers", reports,
    market_as_of: "2026-11-25", financial_as_of: "2026-09-30",
    market_signal: { status: "rising", label: "市场担忧上升" },
    liquidity_signal: { status: "unconfirmed", label: "实际资金缺口待确认" },
    metrics: [
      { id: "cds_5y", label: "五年期违约保障报价", value: "501", unit: "bps", as_of: "2026-11-25", status: "reported", source_ids: ["reuters"] },
      { id: "net_debt_to_holdings", label: "净债务占持仓价值", value: "15.9", unit: "percent", as_of: "2026-09-30", status: "reported", source_ids: ["softbank"] },
      { id: "guaranteed_openai_financing", label: "OpenAI 相关担保贷款", value: "10", unit: "USD_billion", as_of: "2026-09-30", status: "reported", source_ids: ["softbank"] },
      { id: "parent_term_loan", label: "母公司定期贷款原借款额", value: "11.87", unit: "USD_billion", as_of: "2026-09-30", status: "reported", source_ids: ["softbank"] },
      { id: "current_available_cash", label: "监测时点实际可动用现金", value: null, unit: "JPY_trillion", as_of: null, status: "unknown", source_ids: [] },
    ],
    cds_observations: [
      { as_of: "2026-11-06", value_bps: "466", quote_type: "intraday_high", source_ids: ["reuters"] },
      { as_of: "2026-11-25", value_bps: "501", quote_type: "reported_quote", source_ids: ["reuters"] },
    ],
    liquidity_scenario: {
      status: "partial_scenario", unit: "JPY_trillion", opening_as_of: "2026-09-30", opening_headroom: "4.4591",
      known_outflows: [
        { id: "openai_payment", label: "已付 OpenAI 投资款", value: "1.5796", payment_date: "2026-10-01", source_ids: ["softbank"] },
        { id: "bond_redemptions", label: "未来一年披露的债券赎回", value: "0.5802", source_ids: ["softbank"] },
      ],
      conditional_undrawn_credit: "0.5114", remaining_headroom: "2.2993", headroom_with_credit: "2.8107",
      source_ids: ["softbank"], coverage_note: "仅扣两项已知支出，不代表实际资金缺口。", missing: ["监测时点实际可动用现金"],
    },
    watch_items: [{ id: "collateral", label: "有无现金追保或提前还款", detail: "核实是否触发现金抵押或提前还款要求。", source_ids: ["softbank"] }],
    sources: {
      reuters: { label: "路透信用报价", url: "https://example.com/reuters", published_at: "2026-11-25" },
      softbank: { label: "软银财报说明", url: "https://example.com/softbank", published_at: "2026-11-10" },
    },
  }],
};

function render(route: string, element: React.ReactNode) {
  const qc = new QueryClient();
  qc.setQueryData(["research-theme", "ai-bubble"], theme);
  const html = renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route]}>{element}</MemoryRouter>
    </QueryClientProvider>,
  );
  qc.clear();
  return html.replace(/<!-- -->/g, "");
}

test("总览直接展示完整主题内容，模块只保留摘要和代表指标", () => {
  const html = render("/ai-bubble", <ResearchThemePage />);
  assert.match(html, /信用市场开始定价 AI 投融资风险/);
  assert.match(html, /当前证据不足以推断行业性偿付危机/);
  assert.match(html, /风险如何传导/);
  assert.match(html, /AI 投资承诺/);
  assert.match(html, /当前关键观察/);
  assert.match(html, /观察 AI 投资承诺、资产估值与母公司偿付压力/);
  assert.match(html, /501 基点/);
  assert.match(html, /15.9%/);
  assert.match(html, /10 十亿美元/);
  assert.match(html, /研究口径、来源与局限/);
  assert.match(html, /href="\/ai-bubble\/modules\/softbank-group"/);
  assert.doesNotMatch(html, /完整专题|新页面阅读|2.2993 万亿日元|2.8107 万亿日元|信用风险观察/);
  assert.doesNotMatch(html, /泡沫破裂概率|综合崩盘评分/);
});

test("软银模块展示未知值、观察序列、待确认事项、报告和来源", () => {
  const html = render(
    "/ai-bubble/modules/softbank-group",
    <Routes><Route path="/ai-bubble/modules/:moduleId" element={<ResearchThemeModulePage />} /></Routes>,
  );
  assert.match(html, /软银集团｜AI 泡沫风险看板/);
  assert.match(html, /软银公司研究/);
  assert.match(html, /SoftBank Group Corp./);
  assert.match(html, /监测时点实际可动用现金/);
  assert.match(html, /待补充/);
  assert.match(html, /信用风险观察/);
  assert.match(html, /466 基点/);
  assert.match(html, /已付 OpenAI 投资款/);
  assert.match(html, /有无现金追保或提前还款/);
  assert.match(html, /软银集团｜Arm并表与债务结构/);
  assert.match(html, /路透信用报价/);
  assert.match(html, /研究缺口：监测时点实际可动用现金/);
  assert.match(html, /返回 AI 泡沫/);
});

test("AI 泡沫在主导航和路由中使用独立顶级路径", () => {
  const qc = new QueryClient();
  qc.setQueryData(["session"], { authenticated: true, auth_mode: "token" });
  qc.setQueryData(["research-theme", "ai-bubble"], theme);
  const html = renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/ai-bubble"]}><App /></MemoryRouter>
    </QueryClientProvider>,
  );
  assert.match(html, /href="\/ai-bubble"/);
  assert.match(html, /href="\/ai-bubble\/modules\/softbank-group"/);
  assert.doesNotMatch(html, /href="\/research\/ai-bubble/);
  assert.match(html, /aria-current="page"/);
  qc.clear();
});

test("展示单位不转换十进制字符串，公司报告保留模块返回上下文", () => {
  assert.equal(formatThemeValue("501", "bps"), "501 基点");
  assert.equal(formatThemeValue("15.90", "percent"), "15.90%");
  assert.equal(formatThemeValue(null, "JPY_trillion"), "待补充");
  const companyHref = companyReportLink("softbank-group-debt-structure", theme.snapshot_id, "softbank-group", "default-risk-triggers");
  assert.equal(companyHref, `/research/reports/softbank-group-debt-structure?from=ai-bubble&snapshot=${theme.snapshot_id}&module=softbank-group#default-risk-triggers`);
});
