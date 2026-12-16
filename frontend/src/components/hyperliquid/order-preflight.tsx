import { Button } from '@/components/ui/button';
import { ApiError, hyperliquidPairsApi } from '@/lib/api/client';
import type { HlOrderPreflight, HlPairDescriptor } from '@/lib/types/hyperliquid';
import { formatTime } from './format';
import { LeverageAdjustment } from './leverage-adjustment';

const errorText = (error: unknown) => error instanceof ApiError ? error.detail || error.message : error instanceof Error ? error.message : '请求失败';

export function preflightQueryOptions(descriptor: HlPairDescriptor, revision: string) {
  return {
    queryKey: ['hl-preflight', revision, descriptor.id, descriptor.account_address] as const,
    queryFn: () => hyperliquidPairsApi.adjustmentPreflight(descriptor.id, descriptor.account_address ?? '', revision),
    staleTime: 0,
    retry: 1,
    refetchInterval: false as const,
  };
}

export function OrderPreflightPanel({ descriptor, configRevision, data, error, loading, refreshing, onRefresh, onSettingsChanged, busy = false }: {
  descriptor: HlPairDescriptor;
  configRevision: string;
  data?: HlOrderPreflight;
  error: unknown;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onSettingsChanged?: () => void;
  busy?: boolean;
}) {
  return <section aria-label="下单前检查" className="space-y-3 rounded-md border p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium">下单前检查 · Cross 优先 · 最高 3x</span>
      <Button type="button" size="sm" variant="outline" disabled={busy || refreshing} onClick={onRefresh}>重新检查</Button>
    </div>
    <p className="text-xs text-muted-foreground">逐合约设置杠杆上限为 3x；支持全仓的合约须使用 Cross。仅支持逐仓的市场作为例外。修改需手动确认，修改后请重新预览订单。</p>
    {loading && <p role="status">正在读取保证金模式和杠杆…</p>}
    {!!error && <p role="alert" className="text-amber-600">检查暂时不可用：{errorText(error)}。可以重新检查，也可以继续下单；发送前会再校验。</p>}
    {data && <>
      <p className={!error && data.ready_for_increase ? 'text-emerald-600' : 'text-amber-600'}>
        {error ? '以下为上次成功数据，仅供参考' : data.ready_for_increase ? '两腿检查通过，可继续预览并确认订单' : '当前设置不符合增仓规则，可修改或直接查看下单时的校验结果'}
        <span className="ml-2 text-xs text-muted-foreground">查询于 {formatTime(data.queried_at)}</span>
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {data.legs.map((leg) => <div key={leg.coin} className="space-y-2 rounded bg-muted/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{leg.coin}{leg.market_type === 'spot' && <span className="ml-2 text-xs text-muted-foreground">现货</span>}</span>
            {leg.market_type !== 'spot' && <LeverageAdjustment descriptor={descriptor} configRevision={configRevision} coin={leg.coin}
              currentLeverage={leg.leverage} currentMode={leg.margin_mode as 'cross' | 'isolated'} maxLeverage={leg.market_max_leverage}
              crossAvailable={leg.cross_available} onSettingsChanged={onSettingsChanged} disabled={busy} />}
          </div>
          {leg.market_type === 'spot' ? <>
            <p>资产类型 <span className="font-mono">Spot（现货）</span></p>
            <p>可用计价资产 <span className="font-mono">{leg.available_quote ?? '—'}</span></p>
          </> : <>
            <p>保证金模式 <span className="font-mono">{leg.margin_mode === 'cross' ? 'Cross（全仓）' : 'Isolated（逐仓）'}</span></p>
            <p>当前设置 <span className={leg.leverage > 3 ? 'font-mono text-rose-600' : 'font-mono'}>{leg.leverage}x</span>
              <span className="ml-3 text-xs text-muted-foreground">应用 ≤3x · 市场 ≤{leg.market_max_leverage}x</span>
            </p>
          </>}
          {leg.diagnostics.map((message, index) => <p key={index} className="text-xs text-amber-600">{message}</p>)}
        </div>)}
      </div>
    </>}
  </section>;
}
