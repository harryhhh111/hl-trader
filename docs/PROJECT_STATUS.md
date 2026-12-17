# 项目功能与验收状态

核对日期：2026-12-17。本页区分当前代码、回归和实际部署证据；真实订单仍需独立验收。早期源码归档、运行模块对照与验证结果见[交付基线](deployment/RELEASE_BASELINE_2026_11_20.md)，后续变更以各自部署记录和本页核对日期为准。

## 已实现的能力

| 能力 | 当前代码状态 | 主要提交或依据 |
| --- | --- | --- |
| 独立 Web 应用 | React、FastAPI、PostgreSQL；Hyperliquid 看板、关注股、资讯、AI 草稿；原迁移 A–H 已交付 | [迁移执行记录](migration/PROGRESS.md)、[历史验收证据](migration/ACCEPTANCE.md) |
| 目标仓位调整与托管钱包 | 公开地址切换、托管 API Wallet、交易历史；托管路径包含授权核对、challenge、钱包版本、请求幂等及 memfd 传钥；同账户可跨 pair 共享钱包并串行化写入。2026-11-20 调仓弹窗已改为仅使用托管钱包，底层浏览器签名兼容接口及其他操作的签名入口保留 | `17f530f`、`c79c441`、`3b828b6`；[弹窗部署记录](deployment/MANAGED_ONLY_ADJUSTMENT_2026_11_20.md) |
| 实时盘口、滑点和深度保护 | 弹窗每 5 秒读取两腿 BBO；当前源码最大滑点默认 10 bps（0.10%）、允许 1–50，按保护价核对所需数量深度。托管与显式 CLI 先复核所有待下单腿，任一失败则零发送，全部通过后同一批量 IOC 提交并逐腿保存结果；浏览器签名兼容接口保持逐腿合同。已知未完成可直接按最新仓位预览补差，未知请求继续按证据恢复。2026-12-16 已部署：取消页面预检对下单按钮的阻塞和定时轮询，托管执行仅在发送前做一次保证金／杠杆检查，页面显示具体读取错误；新前端资源为 `/assets/index-CkQWtk3y.js`，BTC/MSTR 真实账户只读预检为 ready，未创建请求或订单。2026-12-15 已将同批提交、默认 10 bps 和关闭／刷新后的恢复入口部署到 Web、worker、gateway；Rust 213 项、后端 358 项、数据库 104 项、Chromium 92 项通过，各 1/2 项既有忽略或跳过。线上真实账户只读预览为 10 bps，历史单腿未完成记录正确返回恢复元数据，四 Pair 核心数据块均为 ok，未创建请求或订单；真实主网同批订单尚未验收 | `src/adjust.rs`、`src/hyperliquid.rs`；[盘口与滑点合同](HYPERLIQUID_ADJUSTMENT_LIVE_QUOTES.md)、`.runtime/deployments/adjustment-batch-recovery-20261215T041108Z.deployed.json`、`.runtime/deployments/simple-preflight-20261216T025148Z.deployed.json` |
| 统一账户权益与比价展示 | Unified / Portfolio 模式读取账户级 portfolio 权益，失败时保留独立仓位并降级权益字段；比价和 30MA 使用五位有效数字。11 月 19 日执行器升级覆盖权益修复的问题已于 2026-11-20 经授权修复部署；HYPE/BTC、NBIS/CRWV 真实公开账户只读核验均返回 account=ok、账户总权益和完整来源键 | `72f3d36`；[权益修复部署记录](deployment/ACCOUNT_EQUITY_2026_11_20.md) |
| MU / SNDK Pair | `mu-sndk` 使用 `xyz:MU` 多 / `xyz:SNDK` 空，匹配现有 13 MU 多仓和 130 SNDK 空仓，Cross 2x。2026-11-25 已将 `vinci` 账户绑定到当前登录账号；Rust 与后端看板的 account/positions/ratio/funding 均为 ok，增仓前检查通过，未执行调仓。已部署 `target_leg_weights`，手动调仓、比例偏离和再平衡共用该配置，其他 Pair 默认 1:1；MU/SNDK 已启用 `["0.8","1"]`，使 SNDK:MU 目标名义比为 1:0.8。2026-11-25 线上目录、快照和后端只读预览均确认权重，未发送订单。2026-12-01 已部署普通两腿调仓比例选择（1:1、0.9:1、0.8:1），默认仍为 MU:SNDK=0.8:1，权重贯穿预览、执行与幂等校验；阈值再平衡保持固定配置。默认及 0.9:1 的真实账户只读预览通过，未创建执行请求或发送订单 | `8eb00bf`、`65beded`、`55ba3e2`；真实公开账户只读核验；`.runtime/deployments/weighted-notionals-20261125T185558Z.deployed.json`、`.runtime/deployments/adjustment-ratios-20261201T161721Z-964c2aac.deployed.json` |
| BTC / MSTR Spot–Perp Pair | 已部署 `UBTC/USDC` 现货多 / `xyz:MSTR` 永续空，逐腿 token/DEX/市场身份与 BTC 永续完全分离；现货和永续快照、盘口、目标调仓、托管/浏览器签名、余额硬检查及永续杠杆操作共用现有回执链路。真实公开账户只读快照和 2000 USD 预览通过，未创建请求或订单；MSTR 当前 isolated 3x。官方 `entryNtl` 计算现货成本与未实现盈亏，缺失时合计保持 null；Pair 止盈止损仍需独立验收，阈值再平衡按市值工作。Rust 211 项、后端 347 项、数据库 103 项、Chromium 86 项通过，各 1/2 项既有忽略或跳过；2026-12-07 已绑定 `vinci`，线上新旧 Pair 数据块均为 ok；托管钱包已配置，MSTR isolated 3x；盘口瞬时 null 重试与现货基础资产手续费对账已部署，误报未知请求已按官方成交和手续费证据核对成功并解除阻塞 | `src/dashboard/config.rs`、`src/hyperliquid.rs`、`src/adjust.rs`；[混合 Pair 边界](HYPERLIQUID_MARGIN_MODES.md#spotperp-混合-pair2026-12-07)；共享 fixture `v2_snapshot_btc_mstr.json`；`.runtime/deployments/spot-perp-20261207T104001Z-a8e9808e.deployed.json`、`.runtime/deployments/spot-execution-reconcile-20261207T110841Z-413bc166.deployed.json`、`.runtime/deployments/spot-entry-notional-20261207T152053Z-2a0ed5c4.deployed.json` |
| 组合仓位与共享市场保护（第一阶段） | 已编写策略分账、交易仓位键和统一净额执行合同；固定地址冲突在配置加载时拒绝，Web/托管/浏览器调仓按数据库激活账户返回 409，直接 CLI 对未经核对的动态共享市场拒绝继续。不同实际账户仍可复用合约，现货余额身份不包含 quote。当前四 Pair 不触发冲突；2026-12-09 已部署 Web、worker 和 Rust 执行器，线上四 Pair 仓位块均为 ok，BTC/MSTR 真实账户只读预览通过，策略分账和共享市场调仓尚未开放。Rust 213 项通过、1 项既有忽略，后端 350 项、数据库 103 项通过；动态共享市场真实 CLI 干跑在访问交易所前拒绝，未发送订单 | [组合仓位合同](HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md)；`src/dashboard/config.rs`、`src/main.rs`、`backend/hl_app/services/hyperliquid_adjustments.py`；`.runtime/deployments/shared-market-guard-20261209T035957Z.deployed.json` |
| 基金敞口只读总览（第二阶段） | 2026-12-13 已部署 Web、worker 和 gateway：`GET /api/v1/hyperliquid/portfolio/exposure` 按当前用户激活账户汇总各标的净数量、净名义、总名义和账户小计；原生 BTC 永续与指定 UBTC token 按 BTC 等值合并，实际市场跨 Pair 去重并保留来源，不同账户不去重；缺仓位或价格时对应名义及基金总计为 null，真实全空仓才为 0。Hyperliquid 总览新增只读基金卡片和更新日志，不创建执行请求。后端 356 项、数据库 103 项通过，前端单测与构建通过，Chromium 88 项通过、2 项既有跳过；候选镜像新增后端 6 项测试通过。线上真实公开账户聚合为 ok、8 个市场、诊断为空，四 Pair 核心数据块均为 ok，活动执行请求为空，未创建请求或订单 | [组合仓位合同](HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md#6-第二阶段只读基金敞口已部署)；`backend/hl_app/services/hyperliquid_portfolio.py`、`frontend/src/components/hyperliquid/portfolio-exposure.tsx`；`.runtime/deployments/portfolio-exposure-20261213T034554Z.deployed.json` |
| 账号注册与登录 | `account` 模式提供邮箱密码注册/登录，Hyperliquid 资源接入用户归属；另保留 token 和 Cloudflare Access 模式 | `0c516bb`；认证异常不回退 token 表单的修复为 `d030122` |
| 更新日志 | `/changelog` 展示人工维护的发布说明；页面条目不是完整 Git 提交清单。2026-11-26 已补齐 11 月 14–26 日的已上线功能条目并部署；总览与风险看板简化条目已于 2026-11-30 随两层页面上线；12 月 1 日调仓比例可选条目已部署；12 月 7 日 Spot–Perp 条目已随四 Pair 配置部署 | `cb3cc0e` 及后续页面更新 |
| 开发验证环境 | 提供 `make test-fast/test-db/test-e2e/test-gateway/verify`；E2E 固定 UTF-8、当前源码和非 root 镜像，Rust 工具链与 Docker Cargo 使用持久缓存 | [运行手册](deployment/INDEPENDENT_APP.md#4-标准验证) |
| Gateway 动态解析 Web 地址 | nginx 通过 Docker DNS 在请求时解析 Web，缓存 5 秒；Web 重建换 IP 后不再依赖人工 reload。2026-11-25 已部署；隔离测试验证 gateway 不 reload 自动跟随 Web 新地址 | `deploy/docker/nginx.conf`、`make test-gateway`；`.runtime/deployments/manual-recovery-20261125T162003Z.deployed.json` |
| 未知调仓恢复 | 当前源码统一使用 `POST .../managed-executions/{request_id}/reconcile`，内部处理未发送、拒单、普通超时和已有成交，同步数据库与执行器回执；页面自动核对并直接生成新预览，失败时允许重试，原请求绝不重放。2026-12-15 已部署数据库／回执双重结案、历史不一致自愈、通用 cloid 核对及单接口自动恢复，旧恢复 API 已移除；同日部署预览具体错误透传，以及纯只读预览遇到瞬时 5xx 时自动重试一次，429、超时、其他 4xx、签名准备和真实执行不自动重试。当前前端资源为 `/assets/index-Bdhuhx7D.js`，健康检查与资源访问通过，未发送真实订单 | `backend/hl_app/services/hyperliquid_managed_adjustments.py`；`.runtime/deployments/simplified-recovery-20261215T161659Z.deployed.json`、`.runtime/deployments/preview-retry-20261215T195149Z.deployed.json` |
| 小额调仓差额处理 | 某腿保护价名义不足 10 USD 时跳过并提示，不再阻止另一腿符合条件的订单 | `9e3ad44` |
| Pair 止盈止损 | 两腿当前未实现盈亏合计、USD 阈值、只读 worker、页面触发提醒和人工确认平仓；规则与事件按用户、pair 和账户关联。2026-12-17 已部署普通永续轻量监控：风控每轮只读仓位与市场，再平衡增加挂单，避免重复拉取资金费和日 K；Spot–Perp 保持完整快照。线上两条启用规则均刷新成功且无错误，risk 不查挂单、positions 正常查挂单 | `87ffcd8`；[风险监控说明](HYPERLIQUID_PAIR_RISK_AUTOMATION.md)；`.runtime/deployments/lightweight-monitoring-20261217T160700Z-96340d6b.deployed.json` |
| 杠杆与增仓前检查 | 显示并手动调整逐合约 Cross / isolated 和 1–3x；增仓在签名、提交及托管同批发送前重读设置，纯减仓和平仓不被该检查阻塞 | `5b9dbcc`、`950e9a4`；[保证金模式说明](HYPERLIQUID_MARGIN_MODES.md) |
| 逐仓保证金补足 | isolated 仓位低于名义价值 80% 时显示比例和所需金额，由用户通过托管或浏览器 API Wallet 人工确认；签名前后及执行后核对实际仓位和保证金 | `19e9ce6`；运行中 Web/worker 的保证金模块与当前源码哈希一致，真实操作尚未验收；[保证金模式说明](HYPERLIQUID_MARGIN_MODES.md) |
| 阈值再平衡（人工版） | 固定目标、连续两次偏离确认、候选腿只读预览、冷却和人工执行回写；未超阈值腿不动，风险退出优先。已部署，真实订单仍需验收 | `8f89e69`；[阈值再平衡合同](HYPERLIQUID_THRESHOLD_REBALANCING.md)；migration `012` |
| 关注管理与行情更新 | 支持新增、重复校验、停用、恢复和账号级关注隔离；证券、行情与公告共享。新增/恢复由 worker 优先回补，页面展示待采集、更新中、成功、失败及安全错误摘要。已部署；2026-11-18 独立启用行情，CRWV/NBIS 首轮真实回补成功，最新日线为 11 月 17 日，周期为一小时；公告和 stock_data 同步仍关闭 | migration `014`；[行情启用记录](deployment/WATCHLIST_QUOTES_2026_11_18.md) |
| stock_data 资讯同步消费端 | 严格 DTO、来源映射、事件收据、页事务、bootstrap/status/activate 与 worker 已实现；同步来源不进入本地直接采集。2026-12-17 已部署可选 `allowed_domain`：省略时消费端从 `entry_url` 派生 hostname，显式提供时仍校验一致性。2026-11-13 已部署 migration `013` 和消费端，后续运行模块核对一致；同步仍关闭，生产 bootstrap、激活和真实联调尚未验收 | `bed940f`；[同步合同](STOCK_DATA_NEWS_SYNC_CONTRACT.md)、[交付基线](deployment/RELEASE_BASELINE_2026_11_20.md)；`.runtime/deployments/lightweight-monitoring-20261217T160700Z-96340d6b.deployed.json` |
| 公司研究 HTML 阅读、结构化专题与同步 skill | 已部署公司单入口、隔离阅读与独立 HTML 模块导航。2026-11-30 已按[方案第 0 节](COMPANY_RESEARCH_HTML_PLAN.md#0-ai-泡沫两层信息架构2026-11-27-修订)上线 `/ai-bubble` 总览与 `/ai-bubble/modules/softbank-group` 完整风险看板两层结构：Schema 2 提供核心判断、关键观察、风险链、模块摘要、来源与局限，删除专题预览、阅读器专题模式和 AI 泡沫旧路径兼容。线上快照 `se3f2fa86af6a9b3266b10aaf3542e680` 为 8 家公司、30 篇公司报告、1 个专题；主题 API、公司报告、旧专题详情 404 和匿名 401 均已复验。2026-11-30 已同步 QXO 投资决策与估值更新，来源 `7633ee1` 已与远端一致；本轮只更新研究快照，未重启服务 | [研究发布与同步流程](deployment/RESEARCH_RELEASE_WORKFLOW.md)；`.runtime/deployments/research-20261130T031530Z-a0e0a81288e6-07257fe7.deployed.json`、`research-local-20261130T031629Z-7d5f18a0.json` |

当前有序数据库迁移为 `001`–`014`。新增代码或迁移文件不代表运行环境已经应用；执行迁移、重建容器和变更真实交易配置仍需明确授权。

运行基线的 `014_watchlist_ownership_quotes` 已于 2026-11-15 应用，本轮将此前未跟踪的迁移和配套源码纳入版本管理，不重复执行生产迁移。Web、gateway 和 worker 分别沿用已验证镜像；源码归档不代表本轮重新构建或部署全部服务。

## 尚未实现或仍需外部验收

- **组合策略分账与统一净额执行**：第一阶段共享市场保护和第二阶段基金敞口总览均已部署；策略成本与成交归属、跨 Pair 组合调仓和共享市场风险退出尚未实现。
- **全自动止盈止损**：当前 worker 只读监控，不签名、不下单。触发后由用户重新预览并人工确认；盈亏不含历史已实现盈亏、资金费和手续费。
- **stock_data 真实联调与启用**：消费端代码和离线 fixture 已实现，但源侧发布、HTTPS、专用 token、生产 bootstrap 和激活仍未验收；`allowed_domain` 不再是联调前置。该链路不依赖历史 full 包或 full lineage。
- **真实交易与公网浏览器验收**：人工调仓、风险平仓、阈值再平衡、杠杆和保证金操作仍需各自的真实订单或操作证据；研究内容同步已核验挂载文件与内网 gateway，尚未另行完成公网登录后浏览器验收。

## 验证与部署证据的适用范围

- [v2 看板记录](HYPERLIQUID_V2_ACCEPTANCE.md)保留的是 2026-10-19 的跨仓库回归与主网只读对照；其中账户配置、进程和配置哈希属于当次证据。
- [独立迁移验收](migration/ACCEPTANCE.md)记录的是 2026-10-28/29 的 A–H 基线。旧测试数量、截图和“未执行”项目不自动适用于后续提交。
- `5b47100` 的提交记录注明：仅该修复的隔离副本有 200 项后端测试通过，当时完整工作区为 234 项通过。它也不是当前 `87ffcd8` 的回归结果。
- [托管钱包文档](HYPERLIQUID_MANAGED_API_WALLET_PLAN.md)记录 2026-11-04 的本机 Docker 部署；[Cross / 3x 上线记录](deployment/CROSS_3X_2026_11_12.md)另记录 2026-11-12 的服务、资源、认证和规则装载核验。二者均不代替真实交易验收。
- 当前版本的验证命令见[运行手册](deployment/INDEPENDENT_APP.md#4-标准验证)。文档中的测试数量必须与对应提交和运行记录一起理解，不作为未来版本的永久结论。

## 文档使用顺序

1. 先看本页了解当前能力与未完成项，再看各功能说明。
2. 安装、认证、worker 和部署步骤使用[独立运行手册](deployment/INDEPENDENT_APP.md)。
3. [原迁移执行方案](INDEPENDENT_APP_MIGRATION_EXECUTION_PLAN.md)、`migration/` 的 A–H 证据和历史来源映射用于追溯原迁移范围。Web 交易与用户注册等后续能力已超出原只读迁移范围。
4. 原 full 导入/回退工具仍有独立合同；不要将其当作新资讯同步链路的启动要求，也不要将其业务 JSONL 快照当成钱包、认证或风险规则的完整备份。

多个 pair 的保证金边界和当前看板口径见[保证金模式说明](HYPERLIQUID_MARGIN_MODES.md)。
