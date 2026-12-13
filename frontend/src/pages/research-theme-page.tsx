import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowLeft, ArrowRight, ExternalLink, RefreshCw } from "lucide-react";
import { Link, useParams } from "react-router-dom";

import { researchApi } from "@/lib/api/research";
import { ApiError } from "@/lib/api/client";
import { formatResearchDate, safeExternalUrl } from "@/lib/types/research";
import type {
  ResearchSource,
  ResearchThemeDetail,
  ResearchThemeMetric,
  ResearchThemeModule,
  ResearchThemeNarrativeItem,
} from "@/lib/types/research";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ReportBadges } from "@/pages/research-page";

const errorText = (error: unknown) =>
  error instanceof ApiError ? error.detail || error.message : error instanceof Error ? error.message : "请求失败";

const quoteTypeLabel: Record<string, string> = {
  intraday_high: "盘中高点",
  reported_quote: "报道报价",
};

export function formatThemeValue(value: string | null, unit: string): string {
  if (value === null) return "待补充";
  if (unit === "percent") return `${value}%`;
  if (unit === "bps") return `${value} 基点`;
  if (unit === "USD_billion") return `${value} 十亿美元`;
  if (unit === "JPY_trillion") return `${value} 万亿日元`;
  return `${value} ${unit}`;
}

export function companyReportLink(reportId: string, snapshotId: string, moduleSlug: string, anchor?: string): string {
  const params = new URLSearchParams({ from: "ai-bubble", snapshot: snapshotId, module: moduleSlug });
  return `/research/reports/${encodeURIComponent(reportId)}?${params}${anchor ? `#${anchor}` : ""}`;
}

function SignalBadge({ signal }: { signal: ResearchThemeModule["market_signal"] }) {
  return signal.status === "rising"
    ? <Badge variant="destructive">{signal.label}</Badge>
    : <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">{signal.label}</Badge>;
}

function MetricGrid({ metrics, limit }: { metrics: ResearchThemeMetric[]; limit?: number }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {metrics.slice(0, limit).map(metric => (
        <div key={metric.id} className="rounded-lg border bg-background/80 p-4">
          <dt className="text-xs leading-relaxed text-muted-foreground">{metric.label}</dt>
          <dd className={`mt-2 text-xl font-semibold tabular-nums ${metric.value === null ? "text-muted-foreground" : ""}`}>
            {formatThemeValue(metric.value, metric.unit)}
          </dd>
          <dd className="mt-1 text-xs text-muted-foreground">
            {metric.value === null ? "当前研究尚未取得该数据" : `截至 ${formatResearchDate(metric.as_of)}`}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SourceReferences({ ids, sources }: { ids: string[]; sources: Record<string, ResearchSource> }) {
  if (!ids.length) return <p className="mt-3 text-xs text-muted-foreground">研究覆盖范围说明</p>;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>来源</span>
      {ids.map(id => {
        const source = sources[id];
        const url = safeExternalUrl(source.url);
        return url ? (
          <a key={id} href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
            {source.label}<ExternalLink className="h-3 w-3" />
          </a>
        ) : <span key={id}>{source.label}</span>;
      })}
    </div>
  );
}

function RiskChain({ items }: { items: ResearchThemeNarrativeItem[] }) {
  return (
    <section aria-labelledby="theme-risk-chain" className="space-y-4">
      <div>
        <p className="text-xs font-medium uppercase tracking-wider text-primary">Research framework</p>
        <h2 id="theme-risk-chain" className="mt-1 text-xl font-semibold">风险如何传导</h2>
        <p className="mt-1 text-sm text-muted-foreground">这是一套待验证的研究链条，不代表每一环都已经成为事实。</p>
      </div>
      <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {items.map((item, index) => (
          <li key={item.id} className="relative rounded-xl border bg-card p-5">
            <span className="text-xs font-semibold tabular-nums text-primary">阶段 {String(index + 1).padStart(2, "0")}</span>
            <h3 className="mt-3 font-semibold">{item.title}</h3>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.detail}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function KeyObservations({ items, sources }: { items: ResearchThemeNarrativeItem[]; sources: Record<string, ResearchSource> }) {
  return (
    <section aria-labelledby="theme-observations" className="space-y-4">
      <div>
        <h2 id="theme-observations" className="text-xl font-semibold">当前关键观察</h2>
        <p className="mt-1 text-sm text-muted-foreground">把已有证据、情景假设和覆盖范围分开陈述。</p>
      </div>
      <div className="grid items-stretch gap-4 lg:grid-cols-3">
        {items.map((item, index) => (
          <Card key={item.id} className="flex flex-col">
            <CardHeader>
              <span className="text-xs font-medium text-muted-foreground">观察 {String(index + 1).padStart(2, "0")}</span>
              <CardTitle className="text-base leading-6">{item.title}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col">
              <p className="flex-1 text-sm leading-6 text-muted-foreground">{item.detail}</p>
              <SourceReferences ids={item.source_ids} sources={sources} />
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function LiquidityScenario({ module }: { module: ResearchThemeModule }) {
  const scenario = module.liquidity_scenario;
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2} className="text-base">资金余量情景</CardTitle>
        <CardDescription>假设情景，不是实际资金缺口或违约概率。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border p-4">
            <p className="text-xs text-muted-foreground">按已披露期末头寸</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{formatThemeValue(scenario.remaining_headroom, scenario.unit)}</p>
          </div>
          <div className="rounded-lg border p-4">
            <p className="text-xs text-muted-foreground">若授信仍可全数动用</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{formatThemeValue(scenario.headroom_with_credit, scenario.unit)}</p>
          </div>
        </div>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">期初头寸 · {scenario.opening_as_of}</span><span className="tabular-nums">{scenario.opening_headroom}</span></div>
          {scenario.known_outflows.map(item => (
            <div key={item.id} className="flex justify-between gap-4"><span className="text-muted-foreground">{item.label}</span><span className="tabular-nums">− {item.value}</span></div>
          ))}
          {scenario.conditional_undrawn_credit !== null && (
            <div className="flex justify-between gap-4"><span className="text-muted-foreground">条件项：未提款授信</span><span className="tabular-nums">+ {scenario.conditional_undrawn_credit}</span></div>
          )}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{scenario.coverage_note}</p>
      </CardContent>
    </Card>
  );
}

function WatchItems({ module }: { module: ResearchThemeModule }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2} className="text-base">需要确认的下一步</CardTitle>
        <CardDescription>同时跟踪确认风险的信号与可能推翻判断的证据。</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-4">
          {module.watch_items.map(item => (
            <li key={item.id}>
              <p className="text-sm font-medium">{item.label}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{item.detail}</p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function CdsObservations({ module }: { module: ResearchThemeModule }) {
  const observations = module.cds_observations;
  if (!observations.length) return null;
  const maximum = Math.max(...observations.map(item => Number(item.value_bps)));
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2} className="text-base">信用风险观察</CardTitle>
        <CardDescription>{module.name}五年期 CDS；不同报价类型的点位不应当作连续可交易序列。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {observations.map(item => (
          <div key={`${item.as_of}-${item.quote_type}`} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{item.as_of} · {quoteTypeLabel[item.quote_type] ?? item.quote_type}</span>
              <strong className="tabular-nums">{item.value_bps} 基点</strong>
            </div>
            <div className="h-2 rounded-full bg-muted" aria-hidden="true">
              <div className="h-2 rounded-full bg-primary" style={{ width: `${maximum > 0 ? Number(item.value_bps) / maximum * 100 : 0}%` }} />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function ModuleReports({ data, module }: { data: ResearchThemeDetail; module: ResearchThemeModule }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2} className="text-base">软银公司研究</CardTitle>
        <CardDescription>公司研究是独立内容；当前看板引用其中的证据，不改变报告归属。</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {module.reports.map(report => (
            <li key={report.report_id} className="py-3 first:pt-0 last:pb-0">
              <Link
                to={companyReportLink(report.report_id, data.snapshot_id, module.slug, report.report_id === module.report_id ? module.report_anchor : undefined)}
                className="group flex items-start justify-between gap-3"
              >
                <div className="space-y-2">
                  <span className="text-sm font-medium group-hover:text-primary">{report.title}</span>
                  <ReportBadges report={report} />
                </div>
                <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function SourceList({ sources }: { sources: Record<string, ResearchSource> }) {
  return (
    <ul className="space-y-2">
      {Object.entries(sources).map(([id, source]) => {
        const url = safeExternalUrl(source.url);
        return (
          <li key={id} className="text-sm">
            {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">{source.label}<ExternalLink className="h-3 w-3" /></a> : source.label}
            <span className="ml-2 text-xs text-muted-foreground">{source.published_at ?? source.as_of ?? "日期未登记"}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ThemeSources({ data }: { data: ResearchThemeDetail }) {
  return (
    <details className="rounded-xl border bg-card p-5">
      <summary className="cursor-pointer text-sm font-semibold">研究口径、来源与局限</summary>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold">研究方法</h3>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{data.overview.methodology}</p>
          <h3 className="mt-5 text-sm font-semibold">当前局限</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-muted-foreground">
            {data.overview.limitations.map(item => <li key={item}>{item}</li>)}
          </ul>
        </div>
        <SourceList sources={data.overview.sources} />
      </div>
    </details>
  );
}

function ModuleSources({ module }: { module: ResearchThemeModule }) {
  return (
    <details className="rounded-xl border bg-card p-5">
      <summary className="cursor-pointer text-sm font-semibold">来源与口径</summary>
      <div className="mt-4"><SourceList sources={module.sources} /></div>
      {module.liquidity_scenario.missing.length > 0 && (
        <div className="mt-4 border-t pt-3 text-xs leading-relaxed text-muted-foreground">
          研究缺口：{module.liquidity_scenario.missing.join("；")}
        </div>
      )}
    </details>
  );
}

function useAiBubbleTheme() {
  return useQuery({
    queryKey: ["research-theme", "ai-bubble"],
    queryFn: () => researchApi.theme("ai-bubble"),
    staleTime: 60_000,
    retry: false,
  });
}

function ThemeState({ error, pending }: { error: unknown; pending: boolean }) {
  return (
    <>
      {pending && <p className="text-sm text-muted-foreground">读取研究快照中…</p>}
      {Boolean(error) && <div role="alert" className="text-destructive">{errorText(error)}</div>}
    </>
  );
}

export function ResearchThemePage() {
  const theme = useAiBubbleTheme();
  const data = theme.data;
  return (
    <div className="space-y-10">
      <PageHeader icon={Activity} title="AI 泡沫" description="信用、融资与偿付压力研究">
        <Button variant="outline" onClick={() => void theme.refetch()}><RefreshCw className="mr-2 h-4 w-4" />刷新</Button>
      </PageHeader>
      <ThemeState pending={theme.isPending} error={theme.error} />
      {data && (
        <>
          <section className="overflow-hidden rounded-2xl border bg-gradient-to-br from-amber-50 via-background to-background p-6 shadow-sm md:p-8" aria-labelledby="theme-thesis">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-amber-300 bg-white/70 text-amber-900">核心判断</Badge>
              <ReportBadges report={data.report} />
            </div>
            <h2 id="theme-thesis" className="mt-5 max-w-4xl text-2xl font-semibold leading-tight tracking-tight md:text-3xl">{data.overview.headline}</h2>
            <p className="mt-4 max-w-4xl text-sm leading-7 text-muted-foreground md:text-base">{data.overview.summary}</p>
            <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 border-t pt-4 text-xs text-muted-foreground">
              <span>研究快照 {data.dashboard_snapshot_id}</span>
              <span>财务截至 {formatResearchDate(data.report.financial_as_of)}</span>
              <span>行情截至 {formatResearchDate(data.report.market_as_of)}</span>
              <span>当前覆盖 {data.modules.length} 个研究模块</span>
            </div>
          </section>

          <RiskChain items={data.overview.risk_chain} />
          <KeyObservations items={data.overview.observations} sources={data.overview.sources} />

          <section className="space-y-4" aria-labelledby="theme-modules">
            <div>
              <h2 id="theme-modules" className="text-xl font-semibold">研究模块</h2>
              <p className="mt-1 text-sm text-muted-foreground">从具体发行人检验主题风险链，点击进入完整风险看板。</p>
            </div>
            <div className="grid gap-4">
              {data.modules.map((module, index) => (
                <Link key={module.issuer_id} to={`/ai-bubble/modules/${module.slug}`} className="group block rounded-xl focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2" aria-label={`查看${module.name}完整风险看板`}>
                  <Card className="transition-colors group-hover:border-primary/50 group-hover:bg-accent/20">
                    <CardHeader>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="text-xs text-muted-foreground">模块 {String(index + 1).padStart(2, "0")} · {module.security.mic}:{module.security.symbol}</p>
                          <CardTitle role="heading" aria-level={3} className="mt-2 text-2xl group-hover:text-primary">{module.name}</CardTitle>
                          <CardDescription className="mt-2 max-w-3xl leading-6">{module.summary}</CardDescription>
                        </div>
                        <div className="flex flex-wrap gap-2"><SignalBadge signal={module.market_signal} /><SignalBadge signal={module.liquidity_signal} /></div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-5">
                      <MetricGrid metrics={module.metrics} limit={3} />
                      <div className="flex items-center justify-end text-sm font-medium text-primary">
                        查看完整风险看板<ArrowRight className="ml-2 h-4 w-4 transition-transform group-hover:translate-x-1" />
                      </div>
                    </CardContent>
                  </Card>
                </Link>
              ))}
            </div>
          </section>
          <ThemeSources data={data} />
        </>
      )}
    </div>
  );
}

export function ResearchThemeModulePage() {
  const { moduleId = "" } = useParams();
  const theme = useAiBubbleTheme();
  const data = theme.data;
  const module = data?.modules.find(item => item.slug === moduleId);
  return (
    <div className="space-y-6">
      <Button asChild variant="outline" size="sm"><Link to="/ai-bubble"><ArrowLeft className="mr-2 h-4 w-4" />返回 AI 泡沫总览</Link></Button>
      <ThemeState pending={theme.isPending} error={theme.error} />
      {data && !module && <div role="alert" className="text-destructive">该研究模块不存在。</div>}
      {data && module && (
        <>
          <PageHeader icon={Activity} title={`${module.name}｜AI 泡沫风险看板`} description={module.summary}>
            <div className="flex flex-wrap gap-2"><SignalBadge signal={module.market_signal} /><SignalBadge signal={module.liquidity_signal} /></div>
          </PageHeader>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{module.legal_name} · {module.security.mic}:{module.security.symbol}</span>
            <span>财务截至 {formatResearchDate(module.financial_as_of)}</span><span>行情截至 {formatResearchDate(module.market_as_of)}</span>
          </div>
          <section className="space-y-3" aria-labelledby="module-metrics">
            <h2 id="module-metrics" className="text-xl font-semibold">关键指标</h2>
            <MetricGrid metrics={module.metrics} />
          </section>
          <div className="grid items-start gap-4 lg:grid-cols-2"><CdsObservations module={module} /><LiquidityScenario module={module} /></div>
          <div className="grid items-start gap-4 lg:grid-cols-2"><WatchItems module={module} /><ModuleReports data={data} module={module} /></div>
          <ModuleSources module={module} />
        </>
      )}
    </div>
  );
}
