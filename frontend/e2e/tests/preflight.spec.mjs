import { test, expect } from '@playwright/test';

const account = '0x0000000000000000000000000000000000000043';
const wallet = '0x1111111111111111111111111111111111111111';
const json = (route, data) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });

async function setup(page, settings) {
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/adjustment-preflight?*', (route) => {
    if (settings.failed) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'fixture unavailable' }) });
    const url = new URL(route.request().url());
    const ready = settings.leverage <= 3 && (settings.mode === 'cross' || settings.onlyIsolated);
    return json(route, {
      schema_version: 1, pair_id: 'nbis-crwv', network: 'mainnet', account_address: account,
      config_revision: url.searchParams.get('config_revision'), queried_at: new Date().toISOString(),
      policy_max_leverage: 3, ready_for_increase: ready,
      legs: ['xyz:NBIS', 'xyz:CRWV'].map((coin) => ({
        coin, margin_mode: settings.mode, leverage: settings.leverage, market_max_leverage: 5,
        cross_available: !settings.onlyIsolated, ready_for_increase: ready,
        diagnostics: ready ? [] : ['请手动切换为全仓，并降至不超过 3x'],
      })),
    });
  });
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*', (route) => json(route, {
    configured: true, network: 'mainnet', pair_id: 'nbis-crwv', account_address: account,
    wallet_address: wallet, wallet_version: 1, active_execution: null,
  }));
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/adjustment-quote?*', (route) => json(route, {
    queried_at: new Date().toISOString(), legs: ['xyz:NBIS', 'xyz:CRWV'].map((coin) => ({ coin, mid: '100', bid: '99.99', ask: '100.01', book_time: new Date().toISOString() })),
  }));
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-preview', (route) => {
    const body = route.request().postDataJSON();
    const reducing = body.target_notional === '0';
    return json(route, {
      schema_version: 1, status: 'preview', managed_status: 'previewed', request_id: body.request_id, wallet_version: 1, target_notional: body.target_notional, diagnostics: [],
      legs: ['xyz:NBIS', 'xyz:CRWV'].map((coin, index) => ({
        coin, position_side: index ? 'short' : 'long', current_notional: '1000',
        estimated_target_notional: body.target_notional, action: index ? 'sell' : 'buy',
        reduce_only: reducing, order_qty: '1', mid_px: '100', protect_px: index ? '99.95' : '100.05', status: 'preview',
      })),
    });
  });
  await page.goto('/login');
  await page.getByLabel('登录 token').fill('a'.repeat(64));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/\/hyperliquid$/);
  await page.goto('/hyperliquid/pairs/nbis-crwv');
  await page.getByRole('button', { name: '调整仓位', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '调整两腿仓位', exact: true });
  await dialog.getByRole('button', { name: '预览调仓差额' }).click();
  await dialog.getByLabel('确认基准目标金额', { exact: true }).fill('2000');
  return dialog;
}

test('超限和逐仓只提示不锁页面，手动修改遵守 3x 上限并清除旧预览', async ({ page }) => {
  const settings = { leverage: 4, mode: 'isolated' };
  let changes = 0;
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/leverage/managed-execute', (route) => {
    const body = route.request().postDataJSON();
    expect(body.leverage).toBeLessThanOrEqual(3);
    changes += 1;
    settings.leverage = body.leverage;
    settings.mode = body.margin_mode;
    return json(route, { status: 'succeeded', managed_status: 'succeeded', result: '已核对' });
  });
  const dialog = await setup(page, settings);
  await expect(dialog.getByText('4x', { exact: true }).first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: '使用托管钱包下单', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: '调整 xyz:NBIS 杠杆', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '调整 xyz:NBIS 杠杆', exact: true });
  await expect(editor.getByLabel('保证金模式')).toHaveValue('cross');
  await expect(editor.getByLabel('目标杠杆')).toHaveValue('3');
  await editor.getByLabel('目标杠杆').fill('4');
  await expect(editor.getByRole('button', { name: '确认调整杠杆', exact: true })).toHaveCount(0);
  expect(changes).toBe(0);
  await editor.getByLabel('目标杠杆').fill('2');
  await editor.getByLabel('确认杠杆调整').fill('xyz:NBIS cross 2x');
  await editor.getByRole('button', { name: '确认调整杠杆', exact: true }).click();
  await expect(dialog.getByText('调仓预览（未下单）', { exact: true })).toHaveCount(0);
  // Updated settings can unmount the completed editor when its current-value props refresh.
  if (await editor.count()) await editor.getByRole('button', { name: '关闭弹窗', exact: true }).click();
  await dialog.getByRole('button', { name: '预览调仓差额' }).click();
  await dialog.getByLabel('确认基准目标金额', { exact: true }).fill('2000');
  await expect(dialog.getByRole('button', { name: '使用托管钱包下单', exact: true })).toBeEnabled();
  expect(changes).toBe(1);
});

test('页面预检不代替发送前校验，超限结果由服务端返回', async ({ page }) => {
  const settings = { leverage: 3, mode: 'cross' };
  let prepares = 0;
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/adjustments/managed-execute', (route) => {
    prepares += 1;
    const body = route.request().postDataJSON();
    return json(route, {
      schema_version: 1, status: 'incomplete', managed_status: 'failed', request_id: body.request_id,
      wallet_version: 1, target_notional: body.target_notional, diagnostics: ['下单前检查未通过：xyz:NBIS 当前 4x'],
      legs: ['xyz:NBIS', 'xyz:CRWV'].map((coin, index) => ({
        coin, position_side: index ? 'short' : 'long', current_notional: '1000', estimated_target_notional: '2000',
        action: index ? 'sell' : 'buy', reduce_only: false, order_qty: '1', mid_px: '100',
        protect_px: index ? '99.95' : '100.05', status: 'not_sent',
      })),
    });
  });
  const dialog = await setup(page, settings);
  const execute = dialog.getByRole('button', { name: '使用托管钱包下单', exact: true });
  await expect(execute).toBeEnabled();
  settings.leverage = 4;
  await execute.click();
  await expect(dialog.getByText('下单前检查未通过：xyz:NBIS 当前 4x', { exact: true })).toBeVisible();
  expect(prepares).toBe(1);
});

test('检查失败不阻塞下单或纯减仓；仅逐仓市场允许例外', async ({ page }) => {
  const settings = { leverage: 3, mode: 'isolated', onlyIsolated: true };
  const dialog = await setup(page, settings);
  const execute = dialog.getByRole('button', { name: '使用托管钱包下单', exact: true });
  await expect(execute).toBeEnabled();
  settings.failed = true;
  await dialog.getByRole('button', { name: '重新检查', exact: true }).click();
  await expect(dialog.getByRole('alert').filter({ hasText: '检查暂时不可用' })).toBeVisible();
  await expect(dialog.getByRole('alert').filter({ hasText: 'fixture unavailable' })).toBeVisible();
  await expect(execute).toBeEnabled();
  await dialog.getByLabel('基准目标名义').fill('0');
  await dialog.getByRole('button', { name: '预览调仓差额' }).click();
  await dialog.getByLabel('确认基准目标金额', { exact: true }).fill('0');
  await expect(execute).toBeEnabled();
});


test('逐仓仓位显示保证金比例并可打开补足确认弹窗', async ({ page }) => {
  await setup(page, { mode: 'cross', leverage: 3, onlyIsolated: false, failed: false });
  await page.goto('/hyperliquid/pairs/nbis-crwv');
  await page.getByRole('button', { name: '补足 xyz:NBIS 逐仓保证金', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '补足 xyz:NBIS 逐仓保证金', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('70.64%', { exact: true })).toBeVisible();
  await expect(dialog.getByText('91.625579 USD', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('确认补足保证金')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认补足保证金', exact: true })).toBeDisabled();
});

async function marginPage(page, margin) {
  let snapshot;
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/dashboard', async route => {
    snapshot ??= route.fetch().then(response => response.json());
    const payload = await snapshot;
    Object.assign(payload.data.blocks.positions.items[0], { margin_mode: 'isolated', notional: '100', margin_used: margin });
    await route.fulfill({ json: payload });
  });
  await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/api-wallet?*', route => json(route, {
    configured: true, wallet_version: 1, wallet_address: wallet, active_execution: null,
  }));
  await page.goto('/login');
  await page.getByLabel('登录 token').fill('a'.repeat(64));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(/\/hyperliquid$/);
  await page.goto('/hyperliquid/pairs/nbis-crwv');
  await expect(page.getByRole('cell', { name: 'xyz:NBIS', exact: true }).first()).toBeVisible();
}

test('缺失逐仓保证金不当作零，不提供补足入口', async ({ page }) => {
  await marginPage(page, null);
  await expect(page.getByRole('button', { name: '补足 xyz:NBIS 逐仓保证金', exact: true })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

for (const status of ['failed', 'unknown']) {
  test(`逐仓追加 ${status} 显示诊断并保留执行结果`, async ({ page }) => {
    let requestId;
    await page.route('**/api/v1/hyperliquid/pairs/nbis-crwv/isolated-margin/managed-execute', route => {
      requestId = route.request().postDataJSON().request_id;
      return json(route, {
        schema_version: 1, status: status === 'failed' ? 'incomplete' : 'unknown',
        managed_status: status, request_id: requestId, action_id: null,
        diagnostics: ['未追加保证金：测试诊断，请先核对'],
      });
    });
    await marginPage(page, '50');
    await page.getByRole('button', { name: '补足 xyz:NBIS 逐仓保证金', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '补足 xyz:NBIS 逐仓保证金', exact: true });
    await dialog.getByLabel('确认补足保证金').fill('xyz:NBIS 补足逐仓保证金至80%');
    await dialog.getByRole('button', { name: '确认补足保证金', exact: true }).click();
    await expect(dialog).toContainText('未追加保证金：测试诊断，请先核对');
    await expect(dialog.getByText(status === 'failed' ? '保证金未追加' : '结果未知，禁止直接重试', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    if (status === 'unknown') {
      await expect(dialog.getByRole('button', { name: '确认补足保证金', exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: '浏览器本地私钥', exact: true })).toBeDisabled();
      await dialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await page.getByRole('button', { name: '补足 xyz:NBIS 逐仓保证金', exact: true }).click();
      await expect(dialog).toContainText(requestId);
      await expect(dialog.getByRole('button', { name: '确认补足保证金', exact: true })).toBeDisabled();
    }
    await page.unrouteAll({ behavior: 'wait' });
  });
}
