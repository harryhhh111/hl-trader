# 多 Pair 的保证金模式与账户边界

核对日期：2026-12-09。本文解释账户组织和风险边界，不授权修改保证金、划转资金或交易；具体合约支持的模式以交易所实时配置为准。

## Cross 与 isolated 隔离什么

Cross 让同一保证金池中的 cross 仓位共享抵押品，提高资金使用效率，也使一组仓位的亏损可能影响其他仓位。Isolated 将保证金限定在单个合约仓位；另一腿的浮盈不会自动成为该 isolated 仓位的保证金。一腿独立被清算后，pair 可能留下单腿敞口。因此，逐仓不能直接实现“每个 pair 独立承担风险”。依据：[官方 Margining](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining)。

Cross 也不保证两腿可以完全抵消风险，或会同时平仓。不同合约仍有各自价格、流动性和维持保证金要求。

## 跨 DEX 的共享范围

保证金模式还要结合账户抽象模式理解：

| 账户模式 | Cross 保证金共享范围 |
| --- | --- |
| Manual / Standard | 每个 DEX 分别管理保证金，cross 只在同一 DEX 内共享 |
| Unified account | 同一抵押资产的余额支持对应的跨 DEX cross 仓位；不能把原生 DEX 与 `xyz` 自动当成独立资金池 |
| Portfolio margin | 按支持资产与组合规则计算，不能使用普通单 DEX 的余额口径推算整体强平风险 |

部分 HIP-3 市场使用 `noCross` 或 `strictIsolated`，不能选择 cross。不能从一个合约可用 cross 推断所有合约都支持。依据：[账户抽象模式](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)、[HIP-3 Margin Modes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining#hip-3-margin-modes)。

## 多 Pair 的组织方式

- 如果目标是让各个策略分别承担风险，且账户具备子账户使用权限，可考虑每个 pair 分配独立子账户和资金；合约允许时，在该子账户内用 cross 管理两腿。这是账户组织建议，不是交易所提供的 pair 专属保证金类型，也不能隔离主账户授权被滥用的风险。
- 如果多个 pair 共用一个交易地址，cross 更便于共享保证金，但必须按整个共享池评估风险；页面上分别设置止损不会隔离抵押品。
- 如果选择 isolated，应逐腿管理保证金并处理单腿先被清算的风险，不能仅以两腿合计浮盈为正就认为安全。
- 同一网站登录账号下添加多个公开地址，不会自动创建 Hyperliquid 子账户或隔离链上资金。是否隔离取决于真实交易地址和交易所账户关系。

多个 pair 若共享同一合约，本应用会按账户中该合约的实际仓位读取和计算；当前没有将同一合约仓位按策略拆分归属的账本。不要把不同 pair 页面误认为互不关联的独立仓位。2026-12-09 第一阶段已在固定配置和调仓前增加同账户共享市场保护，不同实际账户仍可复用合约；该保护已部署并完成四 Pair 与只读预览核验。目标策略分账、统一净额执行和后续交付边界见[组合仓位合同](HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md)。

## Spot–Perp 混合 Pair（2026-12-07）

当前应用新增并已部署逐腿 `legs` 合同，使 `btc-mstr` 能以 `UBTC/USDC` 现货多头和 `xyz:MSTR` 永续空头共存于同一交易地址。官方界面可把 UBTC/USDC 显示为 BTC/USDC；内部必须同时保留资产类型、base/quote、16 字节 token ID 和市场 ID。它与 HYPE/BTC 的原生 BTC 永续是不同资产状态，不互相净额，也不共享调仓数量。

现货腿没有永续资金费、杠杆、保证金模式或强平价。买入按 IOC 保护价核对现货 quote 可用余额，不自动从永续划款；卖出按 base 总量减冻结量核对可用数量。降低现货敞口不等于永续 reduce-only，订单 wire flag 必须保持 false。永续腿仍执行 Cross/逐仓和最高 3x 检查，杠杆调整及追加保证金接口拒绝现货腿。

`spotClearinghouseState` 同时提供 `entryNtl`。在官方持续跟踪当前净持仓的前提下，平均成本按 `entryNtl / total` 计算，未实现盈亏按 `total × mark_px − entryNtl` 计算；基础资产手续费已通过净余额体现在成本中。`entryNtl` 缺失或非正、标记价不可用时相应字段继续保留 null，不以 0 伪装。该值不包含历史已实现盈亏、资金费或其他手续费，基于合计的 Pair 止盈止损仍需独立风控验收，本期不开放。名义比和阈值再平衡只使用实际现货与永续市值。现货与永续仓位独立不代表资金或 UBTC 发行/托管风险消失，账户整体保证金仍需单独评估。

该轮已完成真实公开账户只读快照与预览、mock 执行和完整离线/浏览器回归，并于 2026-12-07 部署 Web、gateway、worker 与四 Pair 配置。线上新旧 Pair 数据块均为 ok。首次真实两腿订单均已成交，现货买入按官方成交记录扣除基础资产手续费后精确核对余额，误报未知记录已核对成功并解除阻塞；盘口瞬时 null 的只读重试也已上线。新 Pair 托管钱包已配置，MSTR 已调整为 isolated 3x。初次部署证据见 `.runtime/deployments/spot-perp-20261207T104001Z-a8e9808e.deployed.json`，修复与恢复证据见 `.runtime/deployments/spot-execution-reconcile-20261207T110841Z-413bc166.deployed.json`，官方 `entryNtl` 成本展示证据见 `.runtime/deployments/spot-entry-notional-20261207T152053Z-2a0ed5c4.deployed.json`。

## 当前应用能提供的观察

看板及调仓弹窗显示两腿实时 `cross` / `isolated`、当前设置杠杆、应用上限 3x、市场上限和检查时间。无持仓时仍查询合约设置。Unified / Portfolio 账户通过官方只读 `portfolio` 的最新账户价值展示账户总权益，查询失败时保留可核对的仓位并降级权益字段；这不等于已经实现完整的统一账户保证金率或组合强平风险监控。

增仓硬检查：支持 Cross 的市场必须使用 Cross；`onlyIsolated` / `noCross` / `strictIsolated` 市场允许逐仓例外；两腿设置杠杆均不得超过 `min(3, 市场上限)`。页面预检只提供按需展示和重试，读取失败不会禁用预览或下单；执行器发送前读取最新设置，失败时不发送订单并允许重新操作。纯减仓和平仓使用 `reduce-only`，不读取杠杆设置。3x 指逐合约设置杠杆，并未实现跨 pair、跨 DEX 的账户有效杠杆硬上限，也不会扫描或自动整改账户中的其他合约。

用户可通过“调杠杆”入口手动选择模式和 1–3 的整数倍数，使用托管或浏览器 API Wallet 签名。默认优先 Cross；仅支持逐仓时禁用 Cross 选项。修改成功后刷新检查并清除旧调仓预览，重新预览后才可执行。Rust 在浏览器签名准备和提交时各检查一次；托管执行只在发送前检查一次，不再逐腿重复读取，也不依赖页面按钮限制。

杠杆调整不附带下单，不会自动修改另一腿或其他合约。同账户的其他 pair 若复用所选合约，也共享这次设置变化。结果未知时禁止直接重试。

逐仓仓位低于名义价值 80% 时，仓位表显示当前保证金比例和“补足至 80%”入口。追加金额按最新 `名义 × 80% − 当前保证金` 计算并向上取到交易所支持的微 USD，用户通过托管或浏览器 API Wallet 人工签名；签名前后仓位、名义或保证金变化会停止提交，执行后重新读取实际保证金核对。该操作只追加保证金，不改变仓位数量。保证金或名义数据缺失时不显示补足入口；托管失败展示诊断原因。同一账户合约的 `executing` / `unknown` 回执会跨 pair 阻止新建和提交追加动作，账户内未决托管请求也会阻止切换签名方式；需先按原 action ID 或 request_id 人工核对，不自动清除未知回执。

当前 Pair 风控使用两腿未实现盈亏阈值，并由用户人工确认平仓；它不是账户强平保护，也不会自动追加保证金或切换保证金模式。
