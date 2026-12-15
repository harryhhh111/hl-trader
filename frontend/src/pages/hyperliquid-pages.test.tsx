import assert from 'node:assert/strict';
import test from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { HyperliquidPage } from './hyperliquid-page';
import { HyperliquidAdjustmentGuidePage } from './hyperliquid-adjustment-guide-page';
import { HyperliquidPairPage } from './hyperliquid-pair-page';
import { marginTopUpEstimate } from '../components/hyperliquid/margin-top-up';
import { adjustmentLegReducesExposure } from '../components/hyperliquid/position-adjustment';
import type {
  HlPairDirectory,
  HlPairSnapshot,
  HlV2UnlockAnchor,
} from '../lib/types/hyperliquid';
import hypeFixture from '../../../tests/fixtures/hyperliquid/v2_snapshot_hype_btc.json';
import nbisFixture from '../../../tests/fixtures/hyperliquid/v2_snapshot_nbis_crwv.json';
import btcMstrFixture from '../../../tests/fixtures/hyperliquid/v2_snapshot_btc_mstr.json';

Object.assign(globalThis, {
  document: { documentElement: { classList: { contains: () => false } } },
});

function snapshot(value: unknown): HlPairSnapshot {
  return JSON.parse(JSON.stringify(value)) as HlPairSnapshot;
}

function directoryFor(value: HlPairSnapshot): HlPairDirectory {
  return {
    schema_version: 1,
    config_revision: value.config_revision,
    pairs: [value.pair],
  };
}

function seed(value: HlPairSnapshot, directory = directoryFor(value)) {
  const qc = new QueryClient();
  qc.setQueryData(['hl-directory'], directory);
  qc.setQueryData(['hl-pair', directory.config_revision, value.pair.id], value);
  qc.setQueryData(['hl-accounts', value.pair.id], {
    pair_id: value.pair.id,
    accounts: value.pair.account_address == null ? [] : [{
      id: null,
      label: '默认账户',
      address: value.pair.account_address,
      is_active: true,
      source: 'config',
      created_at: null,
    }],
  });
  if (value.pair.account_address != null) {
    qc.setQueryData(['hl-trade-history', value.pair.id, value.pair.account_address], {
      pair_id: value.pair.id,
      account_address: value.pair.account_address,
      items: [],
      has_more: false,
      skipped_reports: 0,
    });
    qc.setQueryData(['hl-managed-wallet', value.pair.id, value.pair.account_address], {
      configured: true,
      network: value.pair.network,
      pair_id: value.pair.id,
      account_address: value.pair.account_address,
      wallet_address: '0x1111111111111111111111111111111111111111',
      wallet_version: 1,
      authorization_checked_at: '2026-11-04T00:00:00Z',
      created_at: null,
      updated_at: null,
      active_execution: null,
    });
  }
  return qc;
}

function renderOverview(qc: QueryClient) {
  return renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/hyperliquid']}>
        <Routes><Route path="/hyperliquid" element={<HyperliquidPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderDetail(qc: QueryClient, pairId: string) {
  return renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/hyperliquid/pairs/${pairId}`]}>
        <Routes>
          <Route path="/hyperliquid/pairs/:pairId" element={<HyperliquidPairPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test('详情页标题切换后，即使两组地址都为 null 也不渲染另一 pair 的旧读数', () => {
  const current = snapshot(hypeFixture);
  const stale = snapshot(nbisFixture);
  current.pair.account_address = null;
  stale.pair.account_address = null;
  const directory = directoryFor(current);
  const qc = new QueryClient();
  qc.setQueryData(['hl-directory'], directory);
  qc.setQueryData(['hl-pair', directory.config_revision, 'hype-btc'], stale);
  const html = renderDetail(qc, 'hype-btc');
  assert.match(html, /HYPE \/ BTC/);
  assert.match(html, /正在核对数据身份/);
  assert.doesNotMatch(html, /7\.9604/);
  qc.clear();
});

test('总览卡片只显示当前目录身份，串入的快照读数被隐藏', () => {
  const current = snapshot(hypeFixture);
  const stale = snapshot(nbisFixture);
  const directory = directoryFor(current);
  const qc = new QueryClient();
  qc.setQueryData(['hl-directory'], directory);
  qc.setQueryData(['hl-pair', directory.config_revision, 'hype-btc'], stale);
  const html = renderOverview(qc);
  assert.match(html, /HYPE \/ BTC/);
  assert.match(html, /目录身份更新中/);
  assert.doesNotMatch(html, /7\.9604/);
  qc.clear();
});

test('基金总览合并 BTC 经济敞口并保留实际市场与 Pair 来源', () => {
  const value = snapshot(hypeFixture);
  const qc = seed(value);
  qc.setQueryData(['hl-portfolio-exposure', value.config_revision], {
    schema_version: 1,
    config_revision: value.config_revision,
    status: 'ok',
    queried_at: value.queried_at,
    totals: { net_notional: '-946.352', gross_notional: '2946.352' },
    items: [{
      underlying: 'BTC',
      net_size: '-0.004',
      net_notional: '-946.352',
      gross_notional: '2946.352',
      markets: [
        {
          account_address: '0x0000000000000000000000000000000000000042', network: 'mainnet',
          market_type: 'perp', dex: '', coin: 'BTC', token_id: null, underlying: 'BTC',
          pair_ids: ['hype-btc'], signed_size: '-0.024', mark_px: '81098',
          net_notional: '-1946.352', gross_notional: '1946.352', queried_at: value.queried_at,
        },
        {
          account_address: '0x0000000000000000000000000000000000000044', network: 'mainnet',
          market_type: 'spot', dex: '', coin: 'UBTC', token_id: '0x8f254b963e8468305d409b33aa137c67',
          underlying: 'BTC', pair_ids: ['btc-mstr'], signed_size: '0.02', mark_px: '50000',
          net_notional: '1000', gross_notional: '1000', queried_at: value.queried_at,
        },
      ],
    }],
    accounts: [],
    diagnostics: [],
    market_count: 2,
  });
  const html = renderOverview(qc).replace(/<!-- -->/g, '');
  assert.match(html, /基金敞口/);
  assert.match(html, /-0\.004/);
  assert.match(html, /-946\.35 USD/);
  assert.match(html, /2,946\.35 USD/);
  assert.match(html, /aria-label="基金净名义说明"/);
  assert.match(html, /它不是未实现盈亏/);
  assert.match(html, /aria-label="净数量说明"/);
  assert.match(html, /多头与空头不做抵消/);
  assert.match(html, /BTC -0\.024/);
  assert.match(html, /UBTC \+0\.02/);
  assert.match(html, /来源 hype-btc/);
  assert.match(html, /来源 btc-mstr/);
  assert.match(html, /不代表交易所仓位、保证金或强平风险合并/);
  qc.clear();
});

test('解锁块不可用或 anchors 损坏时页面保留其他块且不显示正常空态', () => {
  const value = snapshot(hypeFixture);
  if (value.blocks.unlocks == null) throw new Error('fixture 应启用解锁块');
  value.blocks.unlocks.status = 'unavailable';
  value.blocks.unlocks.anchors = null as unknown as HlV2UnlockAnchor[];
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /解锁锚点不可用/);
  assert.doesNotMatch(html, /未来 7 天没有已核实的锚点/);
  assert.match(html, /-45\.81403/);
  qc.clear();
});

test('Spot–Perp 详情区分现货余额、永续仓位与不适用功能', () => {
  const value = snapshot(btcMstrFixture);
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /BTC \/ MSTR/);
  assert.match(html, /UBTC\/USDC 现货/);
  assert.match(html, /0\.018/);
  assert.match(html, /现货不适用资金费/);
  assert.match(html, /独立风控验收/);
  assert.doesNotMatch(html, /整体止盈金额/);
  assert.match(html, /xyz:MSTR/);
  qc.clear();
});

test('现货卖出按经济敞口识别为减仓，而不是永续 wire flag', () => {
  assert.equal(adjustmentLegReducesExposure({ reduce_only: false, reduces_position: true }), true);
  assert.equal(adjustmentLegReducesExposure({ reduce_only: false, reduces_position: false }), false);
  assert.equal(adjustmentLegReducesExposure({ reduce_only: true }), true);
});

test('总览和详情方向摘要显示具体两腿多空', () => {
  const value = snapshot(hypeFixture);
  const qc = seed(value);
  assert.match(renderOverview(qc), /HYPE 多 \/ BTC 空/);
  assert.match(renderDetail(qc, value.pair.id), /HYPE 多 \/ BTC 空/);
  qc.clear();
});

test('详情页显示账户总权益，收盘比价与 30MA 保留五位有效数字', () => {
  const value = snapshot(hypeFixture);
  const qc = seed(value);
  const detail = renderDetail(qc, value.pair.id);
  assert.match(detail, /1234\.56789/);
  assert.match(detail, /账户总权益/);
  assert.match(detail, /0\.00095686/);
  assert.match(detail, /0\.0010577/);
  assert.doesNotMatch(detail, /0\.000956857497/);
  assert.match(renderOverview(qc), /0\.00095686/);
  qc.clear();
});

test('仓位模块位于风控和比价图之前', () => {
  const value = snapshot(hypeFixture);
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id);
  const positions = html.indexOf('>仓位</');
  assert.ok(positions >= 0);
  assert.ok(positions < html.indexOf('Pair 止盈止损'));
  assert.ok(positions < html.indexOf('HYPE / BTC 比价'));
  qc.clear();
});

test('逐仓低于名义 80% 时显示补足入口并计算金额', () => {
  const value = snapshot(nbisFixture);
  const current = value.blocks.positions.items?.[0];
  assert.ok(current);
  const position = { ...current, notional: '1000', margin_used: '500' };
  value.blocks.positions.items![0] = position;
  assert.equal(position.margin_mode, 'isolated');
  assert.deepEqual(marginTopUpEstimate(position), { ratioPct: 50, amount: 300 });
  assert.deepEqual(marginTopUpEstimate({ ...position, margin_used: '800' }), { ratioPct: 80, amount: 0 });
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /50\.00/);
  assert.match(html, /aria-label="补足 xyz:NBIS 逐仓保证金"/);
  qc.clear();
});

test('逐仓保证金未知或非法时不显示补足入口', () => {
  for (const margin of [null, '', ' ', '-1', 'NaN']) {
    const value = snapshot(nbisFixture);
    const position = { ...value.blocks.positions.items![0], margin_mode: 'isolated' as const, notional: '100', margin_used: margin };
    value.blocks.positions.items![0] = position;
    assert.equal(marginTopUpEstimate(position), null);
    const qc = seed(value);
    assert.doesNotMatch(renderDetail(qc, value.pair.id), /aria-label="补足 xyz:NBIS 逐仓保证金"/);
    qc.clear();
  }
});

test('详情页保留账户切换，添加账户表单默认收进弹窗', () => {
  const value = snapshot(nbisFixture);
  const qc = seed(value);
  qc.setQueryData(['hl-accounts', value.pair.id], {
    pair_id: value.pair.id,
    accounts: [
      { id: 1, label: '主账户', address: value.pair.account_address, is_active: true, source: 'database', created_at: null },
      { id: 2, label: '备用账户', address: '0x1111111111111111111111111111111111111111', is_active: false, source: 'database', created_at: null },
    ],
  });
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /账户配置/);
  assert.match(html, /aria-label="切换账户"/);
  assert.match(html, /主账户/);
  assert.match(html, /备用账户/);
  assert.match(html, /添加账户/);
  assert.match(html, /不需要私钥/);
  assert.match(html, /托管 API Wallet/);
  assert.match(html, /0x111111…111111/);
  assert.doesNotMatch(html, /aria-label="账户名称"/);
  assert.doesNotMatch(html, /aria-label="账户地址"/);
  assert.doesNotMatch(html, /添加并使用/);
  qc.clear();
});

test('仓位标题旁展示调仓入口，目标与预览表单默认收进弹窗', () => {
  const value = snapshot(nbisFixture);
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /调整仓位/);
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /开仓均价/);
  assert.doesNotMatch(html, /aria-label="基准目标名义"/);
  assert.doesNotMatch(html, /预览调仓差额/);
  assert.doesNotMatch(html, /查看使用说明/);
  assert.doesNotMatch(html, /确认并真实下单/);
  qc.clear();
});

test('Pair 按配置顺序展示非对称目标权重', () => {
  const value = snapshot(nbisFixture);
  value.pair.target_leg_weights = ['0.8', '1'];
  const qc = seed(value);
  const html = renderDetail(qc, value.pair.id).replace(/<!-- -->/g, '');
  assert.match(html, /目标名义比/);
  assert.match(html, /xyz:NBIS:xyz:CRWV = 0.8:1/);
  qc.clear();
});

test('Pair 止盈止损展示整体阈值、触发提醒和人工平仓入口', () => {
  const value = snapshot(nbisFixture);
  const qc = seed(value);
  const account = value.pair.account_address;
  if (account == null) throw new Error('fixture 应有账户');
  qc.setQueryData(['hl-pair-risk', value.pair.id, account], {
    configured: true,
    pair_id: value.pair.id,
    account_address: account,
    enabled: true,
    take_profit_usd: '300',
    stop_loss_usd: '500',
    rule_revision: 1,
    status: 'triggered',
    worker_available: true,
    last_attempt_at: '2026-11-11T00:00:00Z',
    last_checked_at: '2026-11-11T00:00:00Z',
    pair_unrealized_pnl: '300',
    position_state: 'opposite',
    trigger_kind: 'take_profit',
    triggered_at: '2026-11-11T00:00:00Z',
    trigger_pnl: '300',
    last_action_id: null,
    last_request_id: null,
    last_error: null,
    events: [],
  });
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /Pair 止盈止损/);
  assert.match(html, /已达到 Pair 整体止盈条件/);
  assert.match(html, /预览并人工平仓/);
  assert.match(html, /只提醒，不会自动下单/);
  assert.match(html, /aria-label="整体止盈金额"/);
  assert.match(html, /aria-label="整体止损金额"/);
  qc.clear();
});

test('阈值再平衡展示连续确认、候选腿预览和人工执行入口', () => {
  const value = snapshot(nbisFixture);
  const qc = seed(value);
  const account = value.pair.account_address;
  if (account == null) throw new Error('fixture 应有账户');
  qc.setQueryData(['hl-pair-rebalance', value.pair.id, account], {
    configured: true,
    pair_id: value.pair.id,
    account_address: account,
    enabled: true,
    target_notional: '2000',
    threshold_pct: '10',
    rule_revision: 1,
    status: 'candidate',
    worker_available: true,
    last_attempt_at: '2026-11-12T00:00:00Z',
    last_checked_at: '2026-11-12T00:00:00Z',
    consecutive_count: 2,
    current_notionals: ['2300', '1980'],
    drift_pct: ['15', '1'],
    open_orders: 0,
    position_state: 'opposite',
    candidate_leg_indices: [0],
    candidate_preview: {
      legs: [{ coin: 'xyz:NBIS', action: 'sell', order_qty: '1.5', protect_px: '150' }],
    },
    candidate_at: '2026-11-12T00:00:00Z',
    cooldown_until: null,
    last_action_id: null,
    last_request_id: null,
    last_error: null,
    risk_blocked: false,
    events: [],
  });
  const html = renderDetail(qc, value.pair.id);
  assert.match(html, /阈值再平衡/);
  assert.match(html, /连续确认/);
  assert.match(html, /（候选腿）/);
  assert.match(html, /触发时预览/);
  assert.match(html, /卖出/);
  assert.match(html, /1.5/);
  assert.match(html, /重新预览并人工再平衡/);
  assert.match(html, /不会自动下单/);
  qc.clear();
});

test('交易历史位于详情页底部并展示两腿成交与订单 ID', () => {
  const value = snapshot(hypeFixture);
  const qc = seed(value);
  const actionId = `adjust-0x${'a'.repeat(32)}`;
  qc.setQueryData(['hl-trade-history', value.pair.id, value.pair.account_address], {
    pair_id: value.pair.id,
    account_address: value.pair.account_address,
    items: [{
      action_id: actionId,
      request_id: '4d37d2a5-1da5-47a1-a2ce-b17365ea566f',
      execution_mode: 'managed',
      status: 'succeeded',
      target_notional: '2000',
      target_leg_weights: ['1', '1'],
      created_at: '2026-11-04T02:00:00Z',
      legs: [{
        coin: 'HYPE', position_side: 'long', action: 'buy', reduce_only: false,
        order_qty: '10', protect_px: '41', status: 'filled', confirmed_qty: '10',
        avg_px: '40.5', slippage_pct: '0.25', slippage_usd: '1.25', oid: 12345, cloid: null, result: '全部成交',
      }, {
        coin: 'BTC', position_side: 'short', action: 'sell', reduce_only: false,
        order_qty: '0.02', protect_px: '100000', status: 'filled', confirmed_qty: '0.02',
        avg_px: '100100', oid: 12346, cloid: null, result: '全部成交',
      }],
      diagnostics: [],
    }],
    has_more: false,
    skipped_reports: 0,
  });

  const html = renderDetail(qc, value.pair.id);

  assert.match(html, /交易历史/);
  assert.match(html, /基准目标/);
  assert.match(html, /40\.5/);
  assert.match(html, /\+0\.2500% · \+1\.25 USD（不利）/);
  assert.match(html, /12345/);
  assert.match(html, new RegExp(actionId));
  assert.ok(html.indexOf('交易历史') > html.indexOf('解锁锚点'));
  qc.clear();
});

test('交易历史将未完成动作中的未发送腿显示为未发送', () => {
  const value = snapshot(nbisFixture);
  const qc = seed(value);
  qc.setQueryData(['hl-trade-history', value.pair.id, value.pair.account_address], {
    pair_id: value.pair.id,
    account_address: value.pair.account_address,
    items: [{
      action_id: `adjust-0x${'b'.repeat(32)}`,
      request_id: '4d37d2a5-1da5-47a1-a2ce-b17365ea566f',
      execution_mode: 'managed',
      status: 'incomplete',
      target_notional: '2000',
      target_leg_weights: ['1', '1'],
      created_at: '2026-11-12T07:02:25Z',
      legs: [{
        coin: 'xyz:NBIS', position_side: 'long', action: 'buy', reduce_only: false,
        order_qty: '13.34', protect_px: '149.94', status: 'rejected', confirmed_qty: '0',
        avg_px: null, oid: null, cloid: null, result: 'IOC 零成交',
      }, {
        coin: 'xyz:CRWV', position_side: 'short', action: 'sell', reduce_only: false,
        order_qty: '35.22', protect_px: '56.765', status: 'prepared', confirmed_qty: '0',
        avg_px: null, oid: null, cloid: null, result: null,
      }],
      diagnostics: [],
    }],
    has_more: false,
    skipped_reports: 0,
  });

  const html = renderDetail(qc, value.pair.id);

  assert.match(html, /已拒绝/);
  assert.match(html, /未发送/);
  assert.doesNotMatch(html, /待签名/);
  qc.clear();
});

test('调仓使用说明子页面包含操作步骤、差额示例和异常处理', () => {
  const html = renderToString(
    <MemoryRouter initialEntries={['/hyperliquid/adjustment-guide']}>
      <HyperliquidAdjustmentGuidePage />
    </MemoryRouter>,
  );
  assert.match(html, /调仓使用说明/);
  assert.match(html, /先预览差额/);
  assert.match(html, /Spot–Perp 额外核对现货资金/);
  assert.match(html, /不自动从永续账户划转/);
  assert.match(html, /1990 USD/);
  assert.match(html, /1995 USD/);
  assert.match(html, /15000 USD/);
  assert.match(html, /API Wallet/);
  assert.match(html, /确认托管钱包/);
  assert.match(html, /调仓弹框不要求输入私钥/);
  assert.match(html, /禁止输入原交易账户私钥/);
  assert.match(html, /调仓结果未知/);
  assert.match(html, /0\.10%/);
  assert.match(html, /同一批量 IOC 请求/);
  assert.match(html, /读取最新实际仓位并生成新预览/);
  assert.match(html, /处理未完成调仓/);
  assert.match(html, /系统会自动核对原订单和成交/);
  assert.match(html, /原请求不会再次执行/);
});
