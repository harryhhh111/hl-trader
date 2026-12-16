import { mockManagedWallet } from "../managed-adjustment-fixture.mjs";
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const token = "a".repeat(64);
const evidence = path.resolve("docs/migration/evidence");
fs.mkdirSync(evidence, { recursive: true });

async function login(page) {
  await page.goto("/login");
  await page.getByLabel("登录 token").fill(token);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/hyperliquid$/);
}

test("登录、pair 切换、降级块与刷新失败保留旧读数", async ({ page }, testInfo) => {
  await login(page);
  await expect(page.getByText("HYPE / BTC", { exact: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "HYPE / BTC", exact: true }).first().click();
  await expect(page.locator("p").getByText("解锁锚点不可用", { exact: true })).toBeVisible();
  await page.getByLabel("切换 pair").selectOption("nbis-crwv");
  await expect(page.getByRole("heading", { name: "NBIS / CRWV" })).toBeVisible();
  await page.goto("/hyperliquid");
  await expect(page.getByText("HYPE / BTC", { exact: true }).first()).toBeVisible();
  await page.route("**/api/v1/hyperliquid/pairs", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "fixture directory failure" }) }));
  await page.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(page.getByRole("alert").first()).toContainText("目录加载失败");
  await expect(page.getByText("HYPE / BTC", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: `${evidence}/${testInfo.project.name}-hyperliquid.png`, fullPage: true });
});

test("基金总览合并 BTC 现货与永续并保留市场来源", async ({ page }) => {
  await login(page);
  const card = page.getByLabel("基金敞口");
  await expect(card).toBeVisible();
  await expect(card.getByText("-0.004", { exact: true })).toBeVisible();
  await expect(card.getByText("-946.35 USD", { exact: true }).first()).toBeVisible();
  await expect(card.getByText("2,946.35 USD", { exact: true }).first()).toBeVisible();
  await card.getByRole("button", { name: "基金净名义说明", exact: true }).hover();
  await expect(card.getByText("所有实际仓位的多头名义市值减去空头名义市值，反映基金整体偏多或偏空；它不是未实现盈亏。", { exact: true })).toBeVisible();
  await expect(card.getByText("BTC -0.024", { exact: true })).toBeVisible();
  await expect(card.getByText("UBTC +0.02", { exact: true })).toBeVisible();
  await expect(card.getByText("来源 hype-btc", { exact: true }).first()).toBeVisible();
  await expect(card.getByText("来源 btc-mstr", { exact: true }).first()).toBeVisible();
});

test("账户添加与调仓表单按需弹窗展示", async ({ page }) => {
  await login(page);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await expect(page.getByRole("heading", { name: "NBIS / CRWV" })).toBeVisible();
  await expect(page.getByLabel("账户名称")).toHaveCount(0);
  await expect(page.getByLabel("基准目标名义", { exact: true })).toHaveCount(0);
  await expect(page.getByText("托管 API Wallet", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "调整仓位", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth) + 1)).toBe(true);

  await page.getByRole("button", { name: "添加账户", exact: true }).click();
  const accountDialog = page.getByRole("dialog", { name: "添加账户", exact: true });
  await expect(accountDialog).toBeVisible();
  await expect(accountDialog.getByLabel("账户名称")).toBeVisible();
  await expect(accountDialog.getByLabel("账户地址")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(accountDialog).toHaveCount(0);

  await page.getByRole("button", { name: "调整仓位", exact: true }).click();
  const adjustmentDialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await expect(adjustmentDialog).toBeVisible();
  await expect(adjustmentDialog.getByLabel("基准目标名义")).toHaveValue("2000");
  await expect(adjustmentDialog.getByRole("button", { name: "预览调仓差额" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth) + 1)).toBe(true);
  await adjustmentDialog.getByRole("button", { name: "关闭弹窗" }).click();
  await expect(adjustmentDialog).toHaveCount(0);
});

test("Spot–Perp Pair 展示现货隔离、余额与不适用风控", async ({ page }) => {
  await login(page);
  await page.goto("/hyperliquid/pairs/btc-mstr");
  await expect(page.getByRole("heading", { name: "BTC / MSTR" })).toBeVisible();
  await expect(page.getByText("UBTC/USDC 现货 + xyz:MSTR 永续", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("可用 0.018", { exact: true })).toBeVisible();
  await expect(page.getByText("现货不适用资金费", { exact: true })).toBeVisible();
  await expect(page.getByText("独立风控验收", { exact: false })).toBeVisible();
  await expect(page.getByText("50200", { exact: true })).toBeVisible();
  await expect(page.getByText("-4", { exact: true })).toBeVisible();
  await expect(page.getByText("+6", { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("整体止盈金额")).toHaveCount(0);
  await page.getByRole("button", { name: "调整仓位", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await expect(dialog.getByText("5000", { exact: true })).toBeVisible();
  await expect(dialog.getByText("与其他 Pair 的 BTC 永续仓位分开", { exact: false })).toBeVisible();
  await expect(dialog.getByText("不会自动从永续账户划转", { exact: false })).toBeVisible();
});

test("Pair 风险规则保存后展示触发提醒和人工平仓预览", async ({ page }) => {
  await login(page);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await page.getByLabel("整体止盈金额").fill("300");
  await page.getByLabel("整体止损金额").fill("500");
  await page.getByLabel("启用止盈止损监控").check();
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect(page.getByText("规则已保存；监控 worker 将从新规则重新检查。")).toBeVisible();
  await expect(page.getByText("监控 worker 未运行或状态已过期；旧读数不会继续触发，也不能代替最新平仓预览。")).toBeVisible();

  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/risk?*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data: {
      configured: true,
      pair_id: "nbis-crwv",
      account_address: "0x0000000000000000000000000000000000000043",
      enabled: true,
      take_profit_usd: "300",
      stop_loss_usd: "500",
      rule_revision: 1,
      status: "triggered",
      worker_available: true,
      last_attempt_at: "2026-11-11T00:00:00Z",
      last_checked_at: "2026-11-11T00:00:00Z",
      pair_unrealized_pnl: "300",
      position_state: "opposite",
      trigger_kind: "take_profit",
      triggered_at: "2026-11-11T00:00:00Z",
      trigger_pnl: "300",
      last_action_id: null,
      last_request_id: null,
      last_error: null,
      events: [],
    } }),
  }));
  await page.reload();
  await expect(page.getByText("已达到 Pair 整体止盈条件", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "预览并人工平仓", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("基准目标名义")).toHaveValue("0");
  await expect(dialog.getByRole("button", { name: "预览调仓差额" })).toBeVisible();
});

test("阈值再平衡保存规则并仅打开候选腿的人工预览", async ({ page }) => {
  await login(page);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await page.getByLabel("再平衡基准目标名义").fill("2000");
  await page.getByLabel("再平衡偏离阈值").fill("10");
  await page.getByLabel("启用阈值再平衡监控").check();
  await page.getByRole("button", { name: "保存再平衡规则", exact: true }).click();
  await expect(page.getByText("规则已保存；连续确认和冷却状态已重新开始。")).toBeVisible();

  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/rebalance?*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data: {
      configured: true,
      pair_id: "nbis-crwv",
      account_address: "0x0000000000000000000000000000000000000043",
      enabled: true,
      target_notional: "2000",
      threshold_pct: "10",
      rule_revision: 1,
      status: "candidate",
      worker_available: true,
      last_attempt_at: "2026-11-12T00:00:00Z",
      last_checked_at: "2026-11-12T00:00:00Z",
      consecutive_count: 2,
      current_notionals: ["2300", "1980"],
      drift_pct: ["15", "1"],
      open_orders: 0,
      position_state: "opposite",
      candidate_leg_indices: [0],
      candidate_preview: null,
      candidate_at: "2026-11-12T00:00:00Z",
      cooldown_until: null,
      last_action_id: null,
      last_request_id: null,
      last_error: null,
      risk_blocked: false,
      events: [],
    } }),
  }));
  await page.reload();
  await page.getByRole("button", { name: "重新预览并人工再平衡", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "调整指定腿仓位", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("基准目标名义", { exact: true })).toHaveValue("2000");
  await expect(dialog.getByLabel("目标名义比例", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("本次仅调整 xyz:NBIS，另一腿保持不动。")).toBeVisible();
});

test("单合约杠杆展示并经人工确认完成托管调整", async ({ page }) => {
  const actionId = `leverage-0x${"cd".repeat(16)}`;
  let requestBody;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/leverage/managed-execute", async (route) => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: {
        schema_version: 1, status: "succeeded", action_id: actionId,
        request_id: requestBody.request_id, pair_id: "nbis-crwv", network: "mainnet",
        config_revision: requestBody.config_revision, account_address: requestBody.account_address,
        coin: "xyz:NBIS", current_leverage: 3, current_margin_mode: "cross",
        leverage: 2, margin_mode: "isolated", max_leverage: 5,
        result: "已设置 xyz:NBIS isolated 2x", managed_status: "succeeded",
      } }),
    });
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data: {
      configured: true, network: "mainnet", pair_id: "nbis-crwv",
      account_address: "0x0000000000000000000000000000000000000043",
      wallet_address: "0x1111111111111111111111111111111111111111", wallet_version: 1,
      authorization_checked_at: "2026-11-11T00:00:00Z", created_at: null, updated_at: null,
      active_execution: null,
    } }),
  }));
  await login(page);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await page.getByRole("button", { name: "调整仓位", exact: true }).click();
  const adjustmentDialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await adjustmentDialog.getByRole("button", { name: "调整 xyz:NBIS 杠杆", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "调整 xyz:NBIS 杠杆", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("目标杠杆").fill("2");
  await dialog.getByLabel("保证金模式").selectOption("isolated");
  await dialog.getByLabel("确认杠杆调整").fill("xyz:NBIS isolated 2x");
  await dialog.getByRole("button", { name: "确认调整杠杆", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(requestBody.leverage).toBe(2);
  expect(requestBody.margin_mode).toBe("isolated");
  expect(requestBody.confirmation).toBe("xyz:NBIS isolated 2x");
});

test("pair 页面底部展示调仓交易历史", async ({ page }) => {
  const actionId = `adjust-0x${"ab".repeat(16)}`;
  await page.route("**/api/v1/hyperliquid/pairs/hype-btc/trade-history?*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data: {
      pair_id: "hype-btc",
      account_address: "0x0000000000000000000000000000000000000001",
      items: [{
        action_id: actionId,
        request_id: "4d37d2a5-1da5-47a1-a2ce-b17365ea566f",
        execution_mode: "managed",
        status: "succeeded",
        target_notional: "2000",
        created_at: "2026-11-04T02:00:00Z",
        legs: [{
          coin: "HYPE", position_side: "long", action: "buy", reduce_only: false,
          order_qty: "10", protect_px: "41", status: "filled", confirmed_qty: "10",
          avg_px: "40.5", oid: 12345, cloid: null, result: "全部成交",
        }, {
          coin: "BTC", position_side: "short", action: "sell", reduce_only: false,
          order_qty: "0.02", protect_px: "100000", status: "filled", confirmed_qty: "0.02",
          avg_px: "100100", oid: 12346, cloid: null, result: "全部成交",
        }],
        diagnostics: [],
      }],
      has_more: false,
      skipped_reports: 0,
    } }),
  }));
  await login(page);
  await page.goto("/hyperliquid/pairs/hype-btc");

  const history = page.getByRole("region", { name: `调仓 ${actionId}` });
  await expect(history).toBeVisible();
  await expect(history).toContainText("全部成交");
  await expect(history).toContainText("12345");
  await expect(history).toContainText("2000 USD");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= (visualViewport?.width ?? innerWidth) + 1)).toBe(true);
});

test("关注元数据编辑、AI 草稿修改保存且无外部分析入口", async ({ page }, testInfo) => {
  await login(page);
  await page.goto("/watchlist");
  await page.getByRole("button", { name: "编辑ORCL" }).click();
  await page.getByRole("button", { name: "AI 生成理由草稿" }).click();
  const reason = page.getByLabel("关注理由");
  await expect(reason).toHaveValue("研究草稿");
  await reason.fill("人工修改后的理由");
  await page.getByRole("button", { name: "保存元数据" }).click();
  await expect(page.getByRole("cell", { name: "人工修改后的理由" })).toBeVisible();
  await expect(page.getByRole("button", { name: "添加股票" })).toBeVisible();
  await expect(page.locator("a[href*='/analyzer']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除ORCL" })).toBeVisible();
  await page.screenshot({ path: `${evidence}/${testInfo.project.name}-watchlist.png`, fullPage: true });
});

test("新增关注登记待采集、重复校验、停用与恢复", async ({ page }, testInfo) => {
  const stockCode = testInfo.project.name === "desktop" ? "AAPL" : "MSFT";
  const stockName = testInfo.project.name === "desktop" ? "Apple" : "Microsoft";
  await login(page);
  await page.goto("/watchlist");
  await page.getByRole("button", { name: "添加股票" }).click();
  await page.getByLabel("证券代码", { exact: true }).fill(stockCode);
  await page.getByLabel("证券名称", { exact: true }).fill(stockName);
  await page.getByLabel("腾讯行情代码", { exact: true }).fill(`${stockCode}.OQ`);
  await page.getByLabel("CIK（可选）", { exact: true }).fill("320193");
  await page.getByLabel("分组", { exact: true }).fill("科技");
  await page.getByRole("button", { name: "保存并等待回补" }).click();
  await expect(page.getByRole("status")).toContainText("等待 worker 回补历史日线");
  const row = page.locator("tr").filter({ hasText: stockCode });
  await expect(row.getByRole("cell", { name: stockName })).toBeVisible();
  await expect(row.getByText("待首次采集，等待 worker 执行")).toBeVisible();

  await page.getByRole("button", { name: "添加股票" }).click();
  await page.getByLabel("证券代码", { exact: true }).fill(stockCode);
  await page.getByLabel("证券名称", { exact: true }).fill(stockName);
  await page.getByLabel("腾讯行情代码", { exact: true }).fill(`${stockCode}.OQ`);
  await page.getByRole("button", { name: "保存并等待回补" }).click();
  await expect(page.getByRole("alert")).toContainText("该证券已在关注列表中");
  await page.getByRole("button", { name: "取消", exact: true }).click();

  await page.getByRole("button", { name: `移除${stockCode}` }).click();
  await page.getByRole("button", { name: "确认停用" }).click();
  await expect(page.getByRole("status")).toContainText("已停用关注");
  await expect(page.getByRole("button", { name: `恢复${stockCode}` })).toBeVisible();
  await page.getByRole("button", { name: `恢复${stockCode}` }).click();
  await expect(page.getByRole("status")).toContainText("已恢复关注");
  await expect(page.getByRole("button", { name: `移除${stockCode}` })).toBeVisible();
});

test("资讯筛选、置顶与来源状态", async ({ page }, testInfo) => {
  await login(page);
  await page.goto("/news");
  await expect(page.locator("a[href='https://example.com/story-1']").last()).toBeVisible();
  await page.getByLabel("筛选公司").selectOption("ORCL");
  await page.getByLabel("筛选类型").selectOption("media");
  await expect(page.locator("a[href='https://example.com/story-1']").last()).toBeVisible();
  await expect(page.getByText("来源状态")).toBeVisible();
  await page.screenshot({ path: `${evidence}/${testInfo.project.name}-news.png`, fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
});

test("更新日志可从主导航访问并展示功能记录", async ({ page }, testInfo) => {
  await login(page);
  await page.getByRole("link", { name: "更新日志", exact: true }).click();
  await expect(page).toHaveURL(/\/changelog$/);
  await expect(page.getByRole("heading", { name: "更新日志", exact: true })).toBeVisible();
  await expect(page.getByText("AI 泡沫专题与软银风险模块", { exact: true })).toBeVisible();
  await expect(page.getByText("调仓过程与结果更清晰", { exact: true })).toBeVisible();
  await expect(page.getByText("目标仓位调整与托管 API Wallet", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: `${evidence}/${testInfo.project.name}-changelog.png`, fullPage: true });
});

test("退出后受保护页面重新进入登录", async ({ page }) => {
  await login(page);
  await page.getByRole("button", { name: "退出", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/watchlist");
  await expect(page).toHaveURL(/\/login$/);
});


test("调仓弹窗轮询盘口并使过期预览失效", async ({ page }) => {
  await mockManagedWallet(page);
  let mid = "123.29";
  let quoteCalls = 0;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustment-quote?*", (route) => {
    quoteCalls += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: {
        schema_version: 1,
        pair_id: "nbis-crwv",
        network: "mainnet",
        config_revision: "test-revision",
        queried_at: "2026-11-10T03:34:27Z",
        legs: [
          { coin: "xyz:NBIS", bid: String(Number(mid) - 0.01), ask: String(Number(mid) + 0.01), mid, book_time: "2026-11-10T03:34:26Z" },
          { coin: "xyz:CRWV", bid: "44.64", ask: "44.66", mid: "44.65", book_time: "2026-11-10T03:34:26Z" },
        ],
      } }),
    });
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data: {
      schema_version: 1,
      status: "preview", managed_status: "previewed", request_id: "00000000-0000-4000-8000-000000000001", wallet_version: 1,
      pair_id: "nbis-crwv",
      network: "mainnet",
      account_address: "0x0000000000000000000000000000000000000002",
      target_notional: "2000",
      config_revision: "test-revision",
      action_id: null,
      legs: [
        { coin: "xyz:NBIS", position_side: "long", current_size: "0", current_notional: "0", mid_px: mid,
          target_size: "16", estimated_target_notional: "2000", action: "buy", order_qty: "16", protect_px: (Number(mid) + 0.02).toFixed(2),
          reduce_only: false, asset: 110086, nonce: null, cloid: null, status: "prepared", confirmed_qty: "0",
          avg_px: null, oid: null, result: null, final_size: null, final_notional: null },
        { coin: "xyz:CRWV", position_side: "short", current_size: "0", current_notional: "0", mid_px: "44.65",
          target_size: "45", estimated_target_notional: "2000", action: "sell", order_qty: "45", protect_px: "44.63",
          reduce_only: false, asset: 110037, nonce: null, cloid: null, status: "prepared", confirmed_qty: "0",
          avg_px: null, oid: null, result: null, final_size: null, final_notional: null },
      ],
      diagnostics: [],
    } }),
  }));

  await login(page);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await page.getByRole("button", { name: "调整仓位", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await expect(dialog.getByText("实时盘口（每 5 秒更新）")).toBeVisible();
  await expect(dialog.getByText("中 123.29", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  await dialog.getByLabel("确认基准目标金额", { exact: true }).fill("2000");
  const execute = dialog.getByRole("button", { name: "使用托管钱包下单" });
  await expect(execute).toBeEnabled();

  mid = "123.40";
  await expect(dialog.getByText("盘口已超出保护价，当前预览已过期，请重新预览后再执行。", { exact: true })).toBeVisible({ timeout: 9000 });
  await expect(execute).toBeDisabled();
  await dialog.getByRole("button", { name: "按最新盘口重新预览" }).click();
  await expect(execute).toBeDisabled();
  await dialog.getByLabel("确认基准目标金额", { exact: true }).fill("2000");
  await expect(execute).toBeEnabled();
  expect(quoteCalls).toBeGreaterThanOrEqual(2);

  await dialog.getByRole("button", { name: "关闭弹窗" }).click();
  const callsAfterClose = quoteCalls;
  await page.waitForTimeout(5500);
  expect(quoteCalls).toBe(callsAfterClose);
});
