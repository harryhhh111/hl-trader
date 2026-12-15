import { test, expect } from "@playwright/test";
import { managedReport, mockManagedWallet, reply } from "../managed-adjustment-fixture.mjs";

async function open(page) {
  await page.goto("/login");
  await page.getByLabel("登录 token").fill("a".repeat(64));
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/hyperliquid$/);
  await page.goto("/hyperliquid/pairs/nbis-crwv");
  await page.getByRole("button", { name: "调整仓位", exact: true }).click();
  return page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
}

test("默认托管、金额确认及原请求轮询，不提供浏览器钱包入口", async ({ page }) => {
  await mockManagedWallet(page);
  let previewBody, executionBody, lookups = 0, executions = 0, browserCalls = 0;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/browser-*", route => {
    browserCalls += 1; return route.abort();
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    previewBody = route.request().postDataJSON();
    return reply(route, managedReport(previewBody));
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-execute", route => {
    executions += 1; executionBody = route.request().postDataJSON();
    return reply(route, managedReport(previewBody, { status: "executing", managed_status: "running" }));
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/*", route => {
    lookups += 1;
    expect(route.request().url()).toContain(previewBody.request_id);
    return reply(route, managedReport(previewBody, { status: "succeeded", managed_status: "succeeded" }));
  });
  const dialog = await open(page);
  await expect(dialog.getByLabel("签名方式")).toHaveText("签名方式：托管 API Wallet");
  await expect(dialog.getByRole("button", { name: /浏览器本地私钥|浏览器扩展钱包|连接 API Wallet/ })).toHaveCount(0);
  await expect(dialog.getByLabel("API Wallet 私钥", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  const execute = dialog.getByRole("button", { name: "使用托管钱包下单" });
  await expect(execute).toBeDisabled();
  await dialog.getByLabel("确认基准目标金额", { exact: true }).fill("1999");
  await expect(execute).toBeDisabled();
  await dialog.getByLabel("确认基准目标金额", { exact: true }).fill("2000");
  await execute.click();
  await expect(dialog.getByText("调仓已完成", { exact: true })).toBeVisible({ timeout: 8000 });
  expect(executionBody.request_id).toBe(previewBody.request_id);
  expect(executionBody.wallet_version).toBe(1);
  expect(executionBody.confirmation).toBe("2000");
  expect(executionBody.max_slippage_bps).toBe(10);
  expect(previewBody.target_leg_weights).toEqual(["1", "1"]);
  expect(executionBody.target_leg_weights).toEqual(previewBody.target_leg_weights);
  expect(executionBody).not.toHaveProperty("signatures");
  expect(executionBody).not.toHaveProperty("private_key");
  expect(executions).toBe(1); expect(lookups).toBeGreaterThan(0); expect(browserCalls).toBe(0);
});

test("目标比例可选择且修改后必须重新预览", async ({ page }) => {
  await mockManagedWallet(page);
  const requests = [];
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return reply(route, managedReport(body));
  });
  const dialog = await open(page);
  const ratio = dialog.getByLabel("目标名义比例", { exact: true });
  await expect(ratio).toHaveValue("1:1");
  await expect(dialog.getByText("xyz:NBIS × 1，xyz:CRWV × 1", { exact: false })).toBeVisible();
  await ratio.selectOption("0.9:1");
  await expect(dialog.getByText("xyz:NBIS × 0.9，xyz:CRWV × 1", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toBeVisible();
  expect(requests.at(-1).target_leg_weights).toEqual(["0.9", "1"]);
  await ratio.selectOption("1:1");
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("确认基准目标金额", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toBeVisible();
  expect(requests.at(-1).target_leg_weights).toEqual(["1", "1"]);
});

test("未配置托管钱包时提示配置并禁止预览", async ({ page }) => {
  await mockManagedWallet(page, { configured: false });
  const dialog = await open(page);
  await expect(dialog.getByText("当前账户未配置托管 API Wallet，请先在账户配置中添加。", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "预览调仓差额" })).toBeDisabled();
  await expect(dialog.getByRole("textbox", { name: /私钥/ })).toHaveCount(0);
});

test("打开弹框恢复已有执行请求，只查询原请求不重新提交", async ({ page }) => {
  const requestId = "00000000-0000-4000-8000-000000000003";
  await mockManagedWallet(page, { activeExecution: { request_id: requestId, status: "running" } });
  let lookups = 0, writes = 0;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => { writes += 1; return route.abort(); });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-execute", route => { writes += 1; return route.abort(); });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/*", route => {
    lookups += 1;
    expect(route.request().url()).toContain(requestId);
    const pending = lookups === 1;
    return reply(route, managedReport({ target_notional: "2000", request_id: requestId }, {
      status: pending ? "executing" : "succeeded", managed_status: pending ? "running" : "succeeded",
    }));
  });
  const dialog = await open(page);
  await expect(dialog.getByText("调仓已完成", { exact: true })).toBeVisible({ timeout: 8000 });
  expect(lookups).toBeGreaterThanOrEqual(2); expect(writes).toBe(0);
});

test("发送前结果未知可核对未发送、解除阻塞并重新预览", async ({ page }) => {
  const requestId = "00000000-0000-4000-8000-000000000004";
  let activeExecution = { request_id: requestId, status: "unknown" };
  let resolved = false;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*", route => reply(route, {
    configured: true, network: "mainnet", pair_id: "nbis-crwv",
    account_address: "0x0000000000000000000000000000000000000043",
    wallet_address: "0x1111111111111111111111111111111111111111", wallet_version: 1,
    active_execution: activeExecution,
  }));
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/**", route => {
    if (route.request().method() === "POST" && route.request().url().endsWith("/resolve-not-sent")) {
      resolved = true;
      activeExecution = null;
      return reply(route, managedReport({ request_id: requestId }, {
        status: "incomplete", managed_status: "failed", error_code: "not_sent_confirmed",
      }));
    }
    const current = managedReport({ request_id: requestId }, resolved
      ? { status: "incomplete", managed_status: "failed", error_code: "not_sent_confirmed" }
      : { status: "unknown", managed_status: "unknown", error_code: "execution_unresolved" });
    current.legs[0] = { ...current.legs[0], status: "not_required", action: "none", order_qty: "0" };
    return reply(route, current);
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    return reply(route, managedReport(route.request().postDataJSON()));
  });

  const dialog = await open(page);
  await expect(dialog.getByText("调仓结果未知", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "核对未发送并解除阻塞" }).click();
  await expect(dialog.getByText("托管调仓未执行", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toBeVisible();
  expect(resolved).toBe(true);
});


test("带 cloid 的明确格式拒单可向交易所核对、解除阻塞并重新预览", async ({ page }) => {
  const requestId = "00000000-0000-4000-8000-000000000006";
  let activeExecution = { request_id: requestId, status: "unknown" };
  let resolved = false;
  let reconciliations = 0;
  let previews = 0;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*", route => reply(route, {
    configured: true, network: "mainnet", pair_id: "nbis-crwv",
    account_address: "0x0000000000000000000000000000000000000043",
    wallet_address: "0x1111111111111111111111111111111111111111", wallet_version: 1,
    active_execution: activeExecution,
  }));
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/**", route => {
    if (route.request().method() === "POST" && route.request().url().endsWith("/reconcile-rejection")) {
      reconciliations += 1;
      resolved = true;
      activeExecution = null;
    }
    const result = managedReport({ request_id: requestId }, resolved
      ? { status: "incomplete", managed_status: "incomplete", error_code: "exchange_rejected" }
      : {
          status: "unknown", managed_status: "unknown", action_id: `adjust-0x${"d".repeat(32)}`,
          error_code: "execution_unresolved",
        });
    result.legs = result.legs.map((leg, index) => ({
      ...leg,
      status: resolved ? "rejected" : "unknown",
      cloid: `0x${index === 0 ? "a".repeat(32) : "b".repeat(32)}`,
      oid: null,
      confirmed_qty: "0",
      result: resolved
        ? "交易所拒绝请求格式，cloid 查询为 unknownOid；订单未被接受"
        : "结果未知: HTTP 422 Unprocessable Entity body=Failed to deserialize the JSON body into the target type: action: Invalid number of decimals",
    }));
    return reply(route, result);
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    previews += 1;
    return reply(route, managedReport(route.request().postDataJSON()));
  });

  const dialog = await open(page);
  await expect(dialog.getByText("调仓结果未知", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "核对交易所拒单并解除阻塞" }).click();
  await expect(dialog.getByText("调仓未完成", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "按最新盘口重新预览" }).click();
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toBeVisible();
  expect(reconciliations).toBe(1);
  expect(previews).toBe(1);
});


test("单腿成交后关闭及刷新页面仍保留处理入口，并按最新仓位重新预览", async ({ page }) => {
  let recoveryExecution = null;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*", route => reply(route, {
    configured: true, network: "mainnet", pair_id: "nbis-crwv",
    account_address: "0x0000000000000000000000000000000000000043",
    wallet_address: "0x1111111111111111111111111111111111111111", wallet_version: 1,
    active_execution: null, recovery_execution: recoveryExecution,
  }));
  let previews = 0;
  let previewBody;
  let failureReport;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    previews += 1;
    previewBody = route.request().postDataJSON();
    return reply(route, managedReport(previewBody));
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-execute", route => {
    const result = managedReport(previewBody, {
      status: "incomplete", managed_status: "incomplete", action_id: `adjust-0x${"a".repeat(32)}`,
      diagnostics: ["同批订单未全部成交"],
    });
    result.legs[0] = {
      ...result.legs[0], status: "filled", confirmed_qty: "1", avg_px: "100.01", oid: 12345,
      cloid: `0x${"a".repeat(64)}`, result: "全部成交",
    };
    result.legs[1] = {
      ...result.legs[1], status: "not_sent", cloid: `0x${"b".repeat(64)}`,
      result: "同批另一腿已拒绝，本腿未成交",
    };
    failureReport = result;
    recoveryExecution = { request_id: result.request_id, status: "incomplete" };
    return reply(route, result);
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/*", route => {
    return reply(route, failureReport);
  });

  let dialog = await open(page);
  await dialog.getByRole("button", { name: "预览调仓差额" }).click();
  await dialog.getByLabel("确认基准目标金额", { exact: true }).fill("2000");
  await dialog.getByRole("button", { name: "使用托管钱包下单" }).click();
  await expect(dialog.getByText("已有成交但调仓未完成，需要处理剩余仓位", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("订单核对标识")).toContainText("12345");
  await dialog.getByRole("button", { name: "关闭弹窗" }).click();
  await expect(page.getByText("上次调仓已有成交但未完成，点击查看处理流程", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "处理未完成调仓", exact: true })).toBeVisible();
  await expect(page.getByText("有未完成调仓，点击查看处理流程", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "处理未完成调仓", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "调整两腿仓位", exact: true });
  await dialog.getByRole("button", { name: "按最新仓位预览补差", exact: true }).click();
  await expect(dialog.getByText("调仓预览（未下单）", { exact: true })).toBeVisible();
  expect(previews).toBe(2);
});

test("已有订单标识的未知请求提供只读核对步骤且不允许直接重发", async ({ page }) => {
  const requestId = "00000000-0000-4000-8000-000000000005";
  await mockManagedWallet(page, { activeExecution: { request_id: requestId, status: "unknown" } });
  let lookups = 0;
  let previews = 0;
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview", route => {
    previews += 1;
    return route.abort();
  });
  await page.route("**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-executions/*", route => {
    lookups += 1;
    const result = managedReport({ request_id: requestId }, {
      status: "unknown", managed_status: "unknown", action_id: `adjust-0x${"c".repeat(32)}`,
      error_code: "execution_unresolved",
    });
    result.legs[0] = {
      ...result.legs[0], status: "unknown", cloid: `0x${"c".repeat(64)}`, oid: 67890,
      result: "响应超时",
    };
    return reply(route, result);
  });
  const dialog = await open(page);
  await expect(dialog.getByText("该请求已有动作或订单标识，不能直接重新下单。", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("订单核对标识")).toContainText("67890");
  await dialog.getByRole("button", { name: "重新读取原请求", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "重新读取原请求", exact: true })).toBeVisible();
  expect(lookups).toBe(2);
  expect(previews).toBe(0);
});
