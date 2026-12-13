import { useQuery } from '@tanstack/react-query';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError } from '@/lib/api/client';
import { accountShort, formatTime, signed } from './format';
import { hlPortfolioQueryOptions } from './queries';

const errorText = (error: unknown) => error instanceof ApiError
  ? error.detail || error.message
  : error instanceof Error ? error.message : '请求失败';

const usd = (value: string | null, withSign = false) => value == null
  ? '—'
  : `${withSign ? signed(value) : value} USD`;

export function PortfolioExposure({ revision }: { revision: string }) {
  const query = useQuery(hlPortfolioQueryOptions(revision));
  const data = query.data;

  return (
    <Card aria-label="基金敞口">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">基金敞口</CardTitle>
          <Badge variant="outline">只读聚合</Badge>
        </div>
        <CardDescription>
          跨 Pair 和账户合并同一标的净敞口；总敞口不做多空抵消，实际仓位仍按市场分别保留。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {query.isPending && <p className="text-muted-foreground">正在汇总基金仓位…</p>}
        {query.isError && !data && <p className="text-rose-600" role="alert">{errorText(query.error)}</p>}
        {data && (
          <>
            {query.isError && <p className="text-amber-600">聚合刷新失败，显示上次读数：{errorText(query.error)}</p>}
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <p className="text-xs text-muted-foreground">基金净名义</p>
                <p className="font-mono text-lg">{usd(data.totals.net_notional, true)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">基金总名义</p>
                <p className="font-mono text-lg">{usd(data.totals.gross_notional)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">去重后的实际市场</p>
                <p className="font-mono text-lg">{data.market_count}</p>
              </div>
            </div>

            {data.items.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr>
                      <th className="py-2 pr-4 font-medium">标的</th>
                      <th className="py-2 pr-4 font-medium">净数量</th>
                      <th className="py-2 pr-4 font-medium">净名义</th>
                      <th className="py-2 pr-4 font-medium">总名义</th>
                      <th className="py-2 font-medium">实际仓位与来源</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((item) => (
                      <tr key={item.underlying} className="border-b last:border-0 align-top">
                        <td className="py-3 pr-4 font-medium">{item.underlying}</td>
                        <td className="py-3 pr-4 font-mono">{signed(item.net_size)}</td>
                        <td className="py-3 pr-4 font-mono">{usd(item.net_notional, true)}</td>
                        <td className="py-3 pr-4 font-mono">{usd(item.gross_notional)}</td>
                        <td className="py-3">
                          <ul className="space-y-1.5">
                            {item.markets.map((market) => (
                              <li key={`${market.account_address}-${market.market_type}-${market.dex}-${market.coin}`}>
                                <span className="font-mono">{market.coin} {signed(market.signed_size)}</span>
                                <span className="text-muted-foreground">
                                  {' '}· {market.market_type === 'spot' ? '现货' : '永续'} {market.dex || '原生'}
                                  {' '}· {accountShort(market.account_address)}
                                </span>
                                <span className="block text-xs text-muted-foreground">来源 {market.pair_ids.join(' + ')}</span>
                              </li>
                            ))}
                          </ul>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {data.items.length === 0 && data.status === 'ok' && (
              <p className="text-muted-foreground">当前已读账户均为空仓，基金净名义和总名义均为 0。</p>
            )}

            {data.accounts.length > 0 && (
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground border-t pt-3">
                {data.accounts.map((account) => (
                  <span key={account.account_address}>
                    {accountShort(account.account_address)}：净 {usd(account.net_notional, true)} / 总 {usd(account.gross_notional)}
                  </span>
                ))}
              </div>
            )}

            {data.diagnostics.map((diagnostic, index) => (
              <p key={index} className="text-xs text-amber-600" role="status">{diagnostic}</p>
            ))}
            <p className="text-xs text-muted-foreground">
              BTC 按原生 BTC 永续与 UBTC 现货的 BTC 等值合并；这不代表交易所仓位、保证金或强平风险合并。
              {data.queried_at ? ` 查询时间 ${formatTime(data.queried_at)}` : ''}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
