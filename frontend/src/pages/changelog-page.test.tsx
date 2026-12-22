import assert from 'node:assert/strict';
import test from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import App from '@/App';
import { ChangelogPage } from './changelog-page';


test('更新日志按日期倒序展示功能、体验和安全改动', () => {
  const html = renderToString(<ChangelogPage />);
  assert.match(html, /更新日志/);
  assert.match(html, /2026-12-22/);
  assert.match(html, /混合 Pair 按资产类别提交/);
  assert.match(html, /2026-12-15/);
  assert.match(html, /两腿同批提交与失败恢复/);
  assert.match(html, /0.10%/);
  assert.match(html, /继续调仓/);
  assert.match(html, /系统自动核对实际订单和成交/);
  assert.match(html, /2026-12-09/);
  assert.match(html, /基金敞口与共享市场保护/);
  assert.match(html, /原生 BTC 永续与 UBTC 现货/);
  assert.match(html, /2026-12-07/);
  assert.match(html, /BTC 现货 × MSTR 永续 Pair/);
  assert.match(html, /UBTC\/USDC/);
  assert.match(html, /2026-12-01/);
  assert.match(html, /调仓目标比例可选/);
  assert.match(html, /0.9:1/);
  assert.match(html, /2026-11-27/);
  assert.match(html, /AI 泡沫总览与风险看板简化/);
  assert.match(html, /2026-11-26/);
  assert.match(html, /AI 泡沫专题与软银风险模块/);
  assert.match(html, /2026-11-25/);
  assert.match(html, /非对称 Pair 与调仓阻塞恢复/);
  assert.match(html, /SNDK:MU = 1:0.8/);
  assert.match(html, /解除阻塞并重新预览/);
  assert.match(html, /2026-11-20/);
  assert.match(html, /账户权益与研究阅读完善/);
  assert.match(html, /2026-11-19/);
  assert.match(html, /滑点上限与盘口深度保护/);
  assert.match(html, /2026-11-18/);
  assert.match(html, /关注股行情独立更新/);
  assert.match(html, /2026-11-17/);
  assert.match(html, /公司研究 HTML 阅读/);
  assert.match(html, /2026-11-14/);
  assert.match(html, /逐仓保证金补足/);
  assert.match(html, /2026-11-12/);
  assert.match(html, /Pair 风控与下单前检查/);
  assert.match(html, /阈值再平衡人工版/);
  assert.match(html, /仅生成候选腿预览/);
  assert.match(html, /同一交易账户可跨 pair/);
  assert.match(html, /每腿发送前刷新盘口/);
  assert.match(html, /未执行的腿明确显示“未发送”/);
  assert.match(html, /2026-11-11/);
  assert.match(html, /调仓过程与结果更清晰/);
  assert.match(html, /每 5 秒更新两腿盘口/);
  assert.match(html, /目标仓位调整与托管 API Wallet/);
  assert.match(html, /新功能/);
  assert.match(html, /体验优化/);
  assert.match(html, /安全/);
  const releaseDates = [
    '2026-12-15',
    '2026-12-09',
    '2026-12-07',
    '2026-12-01',
    '2026-11-27',
    '2026-11-26',
    '2026-11-25',
    '2026-11-20',
    '2026-11-19',
    '2026-11-18',
    '2026-11-17',
    '2026-11-14',
    '2026-11-12',
    '2026-11-11',
    '2026-11-04',
  ];
  for (let index = 1; index < releaseDates.length; index += 1) {
    assert.ok(html.indexOf(releaseDates[index - 1]) < html.indexOf(releaseDates[index]));
  }
});


test('/changelog 路由保留登录布局并提供主导航入口', () => {
  const qc = new QueryClient();
  qc.setQueryData(['session'], { authenticated: true, auth_mode: 'token' });
  const html = renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/changelog']}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  assert.match(html, /aria-label="主导航"/);
  assert.match(html, /href="\/changelog"/);
  assert.match(html, /aria-current="page"/);
  assert.match(html, /最新更新排在前面/);
  qc.clear();
});
