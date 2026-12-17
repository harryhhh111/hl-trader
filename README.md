# hl-trader

Hyperliquid Rust CLI 与独立 Web 应用：支持主网/测试网多 pair 看板、人工确认的目标仓位调整、托管 API Wallet、用户注册，以及 Pair 风险监控；另有关注股与每日资讯。旧 `order/open/close/cancel/margin` 交易入口仍仅使用测试网。

**交易 CLI 默认 dry-run**：`order/open/close/cancel/margin/adjust` 不加 `--execute` 时，不加载私钥、不生成签名、不发送交易写请求。Web 的浏览器签名和托管执行使用各自显式确认入口；风险监控 worker 不执行交易。

## 文档

- 当前功能、未完成项与验收记录适用范围：[PROJECT_STATUS.md](docs/PROJECT_STATUS.md)。
- 公司研究与结构化专题页面、研究库同步 skill 与发布命令：[RESEARCH_RELEASE_WORKFLOW.md](docs/deployment/RESEARCH_RELEASE_WORKFLOW.md)。
- 独立 Web 应用原迁移执行方案（A–H 已交付，保留历史范围）：[INDEPENDENT_APP_MIGRATION_EXECUTION_PLAN.md](docs/INDEPENDENT_APP_MIGRATION_EXECUTION_PLAN.md)。
- v2 看板历史验收基线与当前复验待办：[HYPERLIQUID_V2_ACCEPTANCE.md](docs/HYPERLIQUID_V2_ACCEPTANCE.md)。
- 第三方依赖与许可：[THIRD_PARTY.md](THIRD_PARTY.md)。
- 历史设计方案（仅用于追溯）：[MVP_PLAN.md](docs/archive/MVP_PLAN.md)、[PHASE2_PLAN.md](docs/archive/PHASE2_PLAN.md)。
- 独立应用迁移记录：[来源清单](docs/migration/SOURCE_MAP.md)、[执行进展](docs/migration/PROGRESS.md)、[数据与回退合同](docs/migration/DATA_CONTRACT.md)、[验收证据](docs/migration/ACCEPTANCE.md)。
- 独立运行与切换手册：[INDEPENDENT_APP.md](docs/deployment/INDEPENDENT_APP.md)。
- stock_data 资讯增量同步接口开发合同：[STOCK_DATA_NEWS_SYNC_CONTRACT.md](docs/STOCK_DATA_NEWS_SYNC_CONTRACT.md)。
- 调仓盘口轮询与成交滑点实施合同：[HYPERLIQUID_ADJUSTMENT_LIVE_QUOTES.md](docs/HYPERLIQUID_ADJUSTMENT_LIVE_QUOTES.md)。
- Pair 止盈止损监控、人工平仓与后续自动化边界：[HYPERLIQUID_PAIR_RISK_AUTOMATION.md](docs/HYPERLIQUID_PAIR_RISK_AUTOMATION.md)。
- 阈值再平衡第一版后续规划：[HYPERLIQUID_THRESHOLD_REBALANCING.md](docs/HYPERLIQUID_THRESHOLD_REBALANCING.md)。
- 多 Pair 的 cross / isolated 与跨 DEX 保证金边界：[HYPERLIQUID_MARGIN_MODES.md](docs/HYPERLIQUID_MARGIN_MODES.md)。
- 组合仓位、策略分账与共享市场保护：[HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md](docs/HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md)。

## 独立 Web 应用

原迁移 A–H 已交付，后续增加了托管调仓、账号注册、盘口深度/滑点保护、Pair 风险提醒、杠杆调整及 Cross/3x 增仓检查。阈值再平衡人工版、关注股管理与独立行情更新、公司研究阅读均已部署；调仓弹窗仅使用托管 API Wallet。stock_data 资讯同步消费端已部署但未启用，真实联调与生产 bootstrap 尚未验收。全自动止盈止损尚未实现。版本与证据范围见当前状态页。

需要 Python 3.11+、Node.js 22+ 和 PostgreSQL（Docker 示例使用现有 database 的独立 `hl_app` schema）。应用只读取显式 `HL_APP_` 环境配置，不加载旧项目 `.env`。运行、迁移和测试分别使用 `HL_APP_DATABASE_URL`、`HL_APP_MIGRATION_DATABASE_URL`、`HL_APP_TEST_DATABASE_URL`，三者互不回退；示例见 `.env.example`。

容器化开发验证提供统一入口：`make test-fast`（Rust、后端离线、前端）、`make test-db`（一次性 PostgreSQL）、`make test-e2e`（固定 Chromium 镜像）、`make test-gateway`（Web 重建后的 gateway 自动恢复）和 `make verify`（全部）。E2E 镜像由 `deploy/docker/Dockerfile.e2e` 构建，固定 UTF-8、非 root 用户和当前源码路径；Rust 使用持久 rustup 卷，Docker release 构建使用 BuildKit Cargo 缓存。首次构建需要下载工具和浏览器，后续复用缓存。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r backend/requirements.lock
.venv/bin/python -m pip install --no-deps -e backend
.venv/bin/python -m hl_app.db migrate
.venv/bin/python -m hl_app.auth initialize
.venv/bin/python -m hl_app
.venv/bin/python -m hl_app.workers --dry-run
.venv/bin/python -m hl_app.workers --once --kind quotes
.venv/bin/python -m hl_app.workers --once --kind announcements
# 只有明确启用后才使用：python -m hl_app.workers --run

cd frontend
npm ci
npm run test:unit
npm run build
npm run test:e2e
cd ..

cargo fmt --check
cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -m 'not db and not live' -q
# 仅显式指定一次性测试库后执行：
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -m db -q
```

Web 固定单进程，启动时持有 PostgreSQL 生命周期锁，不自动建表或启动采集；新库业务状态默认为 maintenance。后端测试、前端开发服务器和 Rust CLI 均为本机开发入口，不代表部署或真实来源验收。

### Docker Compose 本机空库部署

`compose.yaml` 提供单进程 Web、Nginx 和独立 worker，并在镜像内构建 Rust CLI 与前端；PostgreSQL 使用本机已有 database 中独立的 `hl_app` schema，不创建数据库或数据库容器。入口绑定本机内网地址 `172.25.0.94:28080`。worker 默认运行 Pair 风险和阈值再平衡只读监控，股票采集和 AI 增强默认关闭；没有启用规则的账户不会被监控。默认示例使用 HTTP 和 `Secure cookie=false`，后端因此只接受 localhost 本机 Origin；LAN 或公网访问需另行配置 HTTPS、`Secure cookie=true` 和实际可信 Origin。

```sh
mkdir -p .runtime
cp deploy/docker/runtime.env.example .runtime/docker.env
chmod 600 .runtime/docker.env
# 填写现有数据库连接、database 名称及随机秘密后：
docker compose --env-file .runtime/docker.env up --build -d
```

默认示例通过本机 `http://localhost:28080` 或 `http://127.0.0.1:28080` 访问；从其他机器操作时，先建立到该入口的 SSH 端口转发。直接把 `172.25.0.94` 加入可信 Origin 与 `Secure cookie=false` 模式不兼容。停止服务使用 `docker compose --env-file .runtime/docker.env down`；这不会停止或删除本机 PostgreSQL 中的数据。

### 可切换认证模式

默认 `HL_APP_AUTH_MODE=token`，保留数据库会话、token 初始化/轮换和 CSRF 校验。使用 `HL_APP_AUTH_MODE=account` 时，登录页直接提供邮箱注册和登录，不需要命令创建账号；注册后自动登录，首个注册用户接管已有 Hyperliquid 资源，后续用户的公开账户、托管钱包和调仓记录彼此隔离。密码只保存 PBKDF2-HMAC-SHA256 哈希，session 仍只保存哈希。

使用 Cloudflare Access 时在 `.runtime/docker.env` 设置：

```sh
HL_APP_AUTH_MODE=cloudflare_access
HL_APP_CF_TEAM_DOMAIN=https://<team>.cloudflareaccess.com
HL_APP_CF_ACCESS_AUD=<Access Application 的 AUD Tag>
HL_APP_SECURE_COOKIE=true
HL_APP_TRUSTED_ORIGINS=https://<应用域名>
```

Cloudflare 模式逐请求验证 `Cf-Access-Jwt-Assertion` 的 RS256 签名、签发方、AUD 和有效期，不信任可伪造的邮箱请求头；健康检查保持只读公开，业务 API 仍需有效 JWT。切换后重建 Web 容器即可，token 模式配置与能力保留。

## 构建

需要 Rust 1.94+（开发用的是 stable 1.99）：

```sh
cargo build --release
```

## 配置

复制 `hl-trader.example.toml` 为 `hl-trader.toml`（或任意路径，用 `--config` 指定），填写：

- `account_address`：实际交易账户地址（公共地址，查询与下单都指向它）。
- `secret_file`：**仓库外**的 agent 私钥文件路径。要求：不是符号链接、所有者是当前用户、权限 0o600 或更严。
  主钱包授权（agent 注册）请在可信设备上自行完成，本工具不接收助记词、不提供主钱包签名。
- `max_notional_usd`：单笔名义金额本地上限（防误操作，不是账户级资金保护）。
- `receipt_dir`：回执目录（默认 `.hl-trader`，权限 0700，回执 0600，已被 .gitignore 忽略）。

## 命令

底层调试命令（第一步）：

```sh
hl-trader market --coin BTC
hl-trader account --address 0x<账户地址>
hl-trader order --coin BTC --side buy --price 60000 --size 0.001 --cloid 0x<32位hex> [--tif alo|ioc]   # 预览
hl-trader order --coin BTC --side buy --price 60000 --size 0.001 --cloid 0x<32位hex> --execute          # 签名提交
hl-trader status --address 0x<账户地址> --cloid 0x<32位hex>   # 查单（兼容旧用法）
hl-trader cancel --coin BTC --oid 12345 [--execute]
```

日常 pair 操作（第二步；多 HYPE 永续 + 空 BTC 永续，等名义，taker IOC + 2 tick 保护价）：

```sh
hl-trader status                          # 看板：仓位 + 资金费 + 动态（只读，随时可跑）
hl-trader open                            # 预览开仓（dry-run）
hl-trader open --execute                  # 真实开仓（每腿 ≤ min(配置单笔上限, leg_fraction×权益)）
hl-trader open --notional 50 --execute    # 指定每腿 USD 名义
hl-trader close                           # 预览平仓（reduce-only，只减仓）
hl-trader close --execute                 # 真实平仓 + 核算（手续费/实现盈亏/资金费）
hl-trader margin --coin BTC --leverage 3 --execute  # 设置某币种为全仓(cross)杠杆（维护命令）
```

只读看板（`status`，不带 `--cloid`）：

- 资金费分别展示两腿当前小时费率、简单年化、日净收付估算，以及过去 48 小时实际净收付和最近 3 笔记录；单个来源失败不隐藏其他有效数据。
- HYPE/BTC 使用截至昨日 UTC 的连续 30 个共同收盘日，标注收盘日期；缺日或数据过期时显示不可用。
- 解锁展示配置中未来 7 天的全部锚点（含当天，去重），附来源和人工核实日期；没有配置就明确提示，实际申领另标注未核实。
- 官方动态读取官方 Telegram [公告频道](https://t.me/hyperliquid_announcements)与 [API 更新频道](https://t.me/hyperliquid_api)的公开预览，每个频道最多展示 3 条，附发布时间、原文链接、查询时间。无需登录或 token；超时、页面变化、过旧公告明确提示。
- 行情和账户仍属于测试网；公开公告可能涉及不同网络，以原文为准。看板每次按需查询，不保存日报或后台推送。

### status --json（结构化快照，供 Web 看板调用）

```sh
hl-trader --config /固定路径/hl-trader-dashboard.toml status --json
```

- stdout 只输出**一个单行紧凑 JSON 对象**（`schema_version: 1`、固定五区块
  `positions`/`funding`/`ratio`/`unlocks`/`announcements`）；进程日志与诊断只走 stderr。
- 金额/价格/数量/费率一律十进制字符串，未知为 `null` 并附中文诊断，绝不补 0。
- 每块含 `status`（`ok`/`partial`/`unavailable`）、块级 `queried_at`、`source_queries`
  （固定来源键，单源失败只降级依赖它的字段）、`diagnostics`（`ok` 时为空数组）。
- 单源查询 8s 期限、五块并发、块内串行；不重试、不触发任何写操作。
- 退出码：`0` 快照成功（区块级降级不算失败）；`2` 配置错误等致命失败（stderr 说明，
  stdout 不出 JSON）；非 0 即失败，调用方不解析其 stdout。
- `--json` 与 `--cloid` 互斥；JSON 模式使用配置中的账户地址（忽略 `--address`），
  普通文本看板（不带 `--json`/`--cloid`）保持不变。
- 看板模式**不装载/不读取交易私钥**，即使配置里存在 `secret_file`。它用独立的只读
  配置入口：只需要 `account_address`、**绝对路径**的 `receipt_dir`（pair 状态只读位置）
  与可选 `unlock_anchors`；`secret_file`/`max_notional_usd`/`leg_fraction` 不要求、不校验。
  交易命令的严格配置校验不受影响。快照 JSON 不含私钥、秘密文件路径、完整配置、
  完整状态文件或本机路径；pair 状态不可读时动作状态降级为 `unknown`，其余数据保留。

看板专用最小配置示例（可与交易配置同文件，也可单独一份无秘密配置）：

```toml
account_address = "0x<账户地址>"
receipt_dir = "/绝对路径/到/.hl-trader"   # 必须绝对；仅读取 pair 状态

[[unlock_anchors]]
date_utc = "2026-11-06"
label = "团队份额月度解锁"
source_url = "https://example.com/verified-source"
verified_utc = "2026-10-15"
```

调用方进程契约（stock_data 侧）：参数数组调用（不经 shell），30s 进程期限、1 MiB
stdout 上限；非 0 退出码、超时或非法 JSON 均为失败，不伪造快照。

### dashboard（v2 多 pair 主网只读看板）

独立于 v1 的新入口（多 pair 方案）：同一二进制，不同的配置与网络边界。

```sh
# /path/to/pairs.json 见 hl-dashboard-pairs.example.json
hl-trader --config /固定路径/pairs.json dashboard --pair nbis-crwv --json
hl-trader --config /固定路径/pairs.json dashboard --pair nbis-crwv --address 0x<账户地址> --json
hl-trader --config /固定路径/pairs.json dashboard --pair nbis-crwv --address 0x<账户地址> --blocks risk --json
hl-trader --config /固定路径/pairs.json dashboard --announcements --json
```

- `--config` 在这个命令下是 **JSON pair 配置**；其他命令仍是原 TOML 交易配置。
- `--pair <id>` 与 `--announcements` 二选一（clap 互斥），`--json` 必带；可选 `--address`
  覆盖只读查询账户，必须是非零 EVM 地址。
- 本命令使用独立配置解析器和只读 info 客户端：**不通过交易 load_config、不实例化
  签名器、不读 agent 私钥/receipt_dir、不获取交易锁**，只发 `/info` 类请求。
- 交易 Adapter 与 `NETWORK` 常量仍为测试网；本命令的 mainnet/testnet 来自 pair 配置
  并映射固定官方 URL，无任意 URL。HIP-3 合约用完整标识（如 `xyz:NBIS`）精确匹配，
  不会简化成 `NBIS`；`userFunding` 按官方 API 不带 dex 参数。
- 输出契约为 `schema_version: 2`、固定五区块、数值一律十进制字符串、分源时间与诊断；
  完整 DTO 由 `src/dashboard/snapshot.rs` 定义，Web 契约测试实读本仓库
  `tests/fixtures/hyperliquid/` 中由 Rust 离线 mock 生成并脱敏的共享 fixture。
  `unlock_anchors=null` 的 pair 输出 `blocks.unlocks=null`；账户地址为 `null` 的 pair
  只展示公开行情，账户/仓位块明确 unavailable（`items=null`，不是空数组）。
- 退出码：`0` 成功（区块级降级不算失败）；`1` 配置非法/进程失败/采集期配置被替换
  （后端转 503）；`2` 未知或已停用 pair id（后端转 404）。stdout 只含一行 JSON，
  日志与诊断走 stderr。

JSON pair 配置字段（CLI 与独立 Web 使用同一份受控文件，Web 由 `HL_APP_PAIRS_CONFIG` 指向）：

| 字段 | 说明 |
|---|---|
| `config_version` | 固定 `1`；拒绝未知字段、重复 JSON 键、重复 pair id |
| `pairs[].id` | `^[a-z0-9]+(?:-[a-z0-9]+)*$`，≤64，全局唯一 |
| `enabled` | 布尔，必须显式；`false` 不出目录、CLI 按 404 处理 |
| `network` | 仅 `mainnet`/`testnet`，固定 URL 映射，禁止自动回退 |
| `dex` | HIP-3 DEX 名；空串 = 原生。`coins` 必须与 dex 前缀一致 |
| `coins` | 恰好两个不同的完整永续标识，顺序即比价分子/分母 |
| `account_address` | 合法非零 EVM 地址（统一小写）或显式 `null`；空串/占位/零地址是错误 |
| `unlock_anchors` | `null` = 不适用；`[]` = 适用未配置；条目字段 `date_utc/label/source_url/verified_utc` |

`config_revision` 为配置原始字节的 SHA-256（小写 hex）；采集结束会重读文件比对，
中途被替换则明确报错（非 0），旧快照不会进入新配置缓存。

独立 Web 的 pair 详情页可添加多个“名称 + 公开地址”并切换当前账户。账户存于
`hyperliquid_pair_accounts`，每个 pair 至多一个当前地址，缓存按地址隔离；JSON 中已有的
`account_address` 在首次添加时保留为“默认账户”。公开账户地址与托管 API Wallet 分表保存；托管私钥仅以密文入库。

### 关注股资讯同步

关注股页面支持新增、重复添加校验、停用和恢复。`account` 模式按登录账号隔离关注关系、分组、理由和研究链接；token 与 Cloudflare Access 继续沿用单用户边界。证券、日线和公告共享，同一证券被多个账号关注时只采集一次。移除仅停用当前账号的关注，不删除历史数据。

新增或恢复只写入待采集状态，Web 请求不访问外网。worker 优先处理待采集证券，先补近 90 天，有效收盘不足 20 条时扩展至 365 天，随后按 `HL_APP_COLLECTION_INTERVAL_SECONDS` 周期更新；页面展示最近尝试、成功时间、最新交易日、入库数量和安全错误摘要。行情可由 `HL_APP_QUOTES_ENABLED` 独立启用，留空时沿用 `HL_APP_COLLECTORS_ENABLED`；2026-11-18 已启用行情并完成首轮真实回补，公告与资讯同步仍关闭，见[启用记录](docs/deployment/WATCHLIST_QUOTES_2026_11_18.md)。

关注股和每日资讯页面只读取本仓库 PostgreSQL。`stock_data` 同步消费端使用专用 HTTPS 只读接口，按不透明 cursor 分页，将事件、收据和 cursor 在同一事务提交；严格 DTO、来源映射、原始 revision、关联和中文增强字段均保留。同步来源固定为 `ingest_mode=stock_data`，不会进入本地直接采集队列，也不会自动新增或启用关注证券。

初始化使用 `python -m hl_app.news_sync bootstrap`，再以 `status` 核对，最后单独执行 `activate`；普通 worker 只从已保存 cursor 继续。`HL_APP_NEWS_SYNC_ENABLED` 默认 false，上游 token 只注入 worker。migration `013_stock_data_news_sync.sql` 提供同步状态、事件收据、来源映射和上游 gap 投影。当前实现尚未真实联调或启用，详见 [同步合同](docs/STOCK_DATA_NEWS_SYNC_CONTRACT.md)。

### 研究 HTML 报告与结构化专题

网站主导航的「公司研究」和「AI 泡沫」是登录后的两个顶级导航入口。AI 泡沫只保留总览 `/ai-bubble` 和模块完整风险看板 `/ai-bubble/modules/:moduleId` 两层页面：总览直接呈现核心判断、风险链、关键观察、模块摘要与研究口径，不提供专题预览或第二个阅读入口；软银公司报告继续归属 `/research/reports/...`。AI 泡沫历史路径和专题阅读分支不再兼容，当前状态与契约见[研究方案第 0 节](docs/COMPANY_RESEARCH_HTML_PLAN.md#0-ai-泡沫两层信息架构2026-11-27-修订)。内容只来自研究库唯一索引 `研究流程/index/html-index.json` 已登记的 HTML 报告（新路径不存在时兼容旧 `研究流程/索引/html-index.json`）。公司纳入条件同时满足：`entity_id` 属于 `company:`、`report_type` 为 `company_research`/`topic`/`update`、`status` 为 `draft` 或 `ready`，且登记入口是真实可读取的 HTML 普通文件。`demo`、`archived`、未登记结构化看板的非公司主题、只有 Markdown 的公司都不出现；只有专题或局部更新的公司同样出现，不要求先有主报告。

研究库更新后，用 `$sync-company-research 更新线上研究页面` 或经授权运行 `make research-sync`，自动快进拉取当前上游、校验并切换展示快照，无需重启服务。只读查看用 `make research-sync-plan`；skill 源码和安装位置见[同步流程](docs/deployment/RESEARCH_RELEASE_WORKFLOW.md#同步研究库与线上内容)。

公司按 `entity_id` 合并，列表每家公司仅一行、一个阅读入口，优先进入主报告；没有主报告时进入已排序的专题或更新。同公司的其他报告在阅读页内切换，列表不展开报告标题、数量或别名。搜索专题标题只筛选公司，不改变该公司的主入口。`status` 与 `content_status` 分开展示：草稿可阅读，`partial` 显示「有研究缺口」，`unreviewed` 显示「尚未核验」。公司名称、别名和证券来自同一源快照中的 `research.yaml`（可选身份信息）；缺失时保留报告，展示名称回退为已登记报告标题，不根据目录名伪造证券代码。

结构化专题要求 `entity_id` 属于 `topic:`、`report_type=topic`，且显式登记唯一 `dashboard.json`。消费端校验看板 Schema 2、主题级 `overview`、发行人摘要及报告关联、日期、十进制金额和来源引用；总览判断、观察、风险链、来源与局限由 `overview` 提供，模块指标、信用观察、资金情景和待确认事项由发行人数据提供，不在前端硬编码研究结论。首个专题为 AI 泡沫，总览与软银完整风险看板分别使用 `/ai-bubble`、`/ai-bubble/modules/softbank-group`；软银模块只是泡沫专题的分析入口，软银完整报告继续归属 `/research/reports/softbank-group-*` 并复用隔离 HTML 阅读器，不维护第二份正文，也不执行研究库看板生成脚本。

读取方式是「源索引 → 本地生成不可变展示快照 → Web 只读提供」。浏览器请求不遍历研究库、不执行研究脚本、不访问数据商、不执行 Git pull。快照在容器外生成：

```sh
.venv/bin/python -m hl_app.research_reports snapshot \
  --source /absolute/path/to/stock-research \
  --output /absolute/path/to/research-reports
```

生成过程校验索引 Schema、必需字段、重复 ID 与路径，逐篇核对入口和获准资源，记录每篇报告的可用性与未发布链接诊断；单个报告损坏只排除该报告，索引整体损坏或候选全部失效时不切换当前快照指针，合法空索引产生明确的空快照。快照 ID 由实际复制内容的哈希派生，实际消费到的 `research.yaml` 身份信息同样参与指纹，来源记录区分已提交提交号与工作树改动，不把 HEAD 冒充当前正文版本；索引登记哈希缺失时只记录实际哈希、不回填源索引，登记的非空哈希与正文不符则排除该报告。生成产物的目录权限为 `0755`、文件权限为 `0644`，保证 Web 容器用户（UID 10001）在只读挂载下可读清单与正文；读取权限异常按服务不可用（503）返回。

展示快照格式现为 v2，研究库源索引仍为 v1。修复前生成的 v1 展示快照需用同一源库重新生成，不能直接作为新版读取器的产物；原始 HTML 与展示副本分别保存在 `originals/` 与 `content/`，正文哈希和展示哈希分别登记。仅对已登记报告启用用户点击后的外层导航，不开放脚本或同源权限。

Web 通过 `HL_APP_RESEARCH_REPORTS_PATH` 指向快照根目录，与 AI 读取 Markdown 用的 `HL_APP_RESEARCH_REPO_PATH` 分开。未配置时只有 `/api/v1/research/*` 返回 503，其余页面照常工作；空目录或无当前快照同样按不可用处理，不伪装成「没有研究」。Web 按当前快照读取列表，不要求重启；旧快照保留，已打开的报告不随新快照替换正文。

隔离口径：列表、详情、正文和每个资源请求都执行 `require_session`；正文以 `iframe sandbox="allow-top-navigation-by-user-activation"` 展示（不开放 `allow-same-origin`），响应同时带 CSP sandbox、禁用脚本/连接/表单、正确 MIME、`Cache-Control: private, no-store` 和 `X-Content-Type-Options: nosniff`，直接打开正文 URL 同样受这些响应头约束。路径归一化后必须同时命中快照目录和文件白名单，拒绝目录浏览、绝对路径、路径穿越、双重编码和符号链接越界。

阅读页在正文标题旁提供“新页面阅读”按钮，在新标签页直接显示完整 HTML，不包含 iframe 或网站侧栏；地址绑定原快照并保留章节锚点，关闭原页面后可继续阅读与刷新。默认内嵌阅读方式继续保留，两种方式都沿用现有登录鉴权。

报告详情通过现有鉴权 JSON API 同时返回 `document_html`，外层页面生成浏览器本地 Blob 文档，再交给隔离 iframe；阅读框不再直接导航到公网正文 URL。这样，公网对 HTTP 页面设置的 `frame-ancestors 'none'` 或访问验证页不会被当作报告嵌入。正文内嵌静态 CSP 仍禁止脚本、连接、表单和子框架，iframe 仍不开放 `allow-same-origin`；直接正文 URL 的鉴权与响应头保留。初始化或 API 读取失败有明确错误提示。

获准图片、CSS 及其递归依赖已内联，原始 HTML 保留在快照 `originals/`，变换记录在 manifest。已登记报告链接在浏览器中解析为本站完整阅读地址并保留快照与章节锚点，用户点击后由外层页面接管；“外部来源”和“未发布资料”不在阅读侧栏显示，后端继续保留未发布资料的登记与白名单限制。报告打印与目录高亮等脚本增强仍不执行。

Docker 用独立 override 示例把快照根目录只读挂载到 Web，不要求生产容器读取整份研究仓库，也不把研究内容打进前端包：

```sh
HL_APP_RESEARCH_REPORTS_HOST_PATH=/absolute/path/to/research-reports \
  docker compose --env-file .runtime/docker.env \
    -f compose.yaml -f compose.research-reports.yaml up -d web
```

更新报告后重新生成快照并显式同步即可，无需重建前端。完整实现边界与验收条件见 [公司研究方案](docs/COMPANY_RESEARCH_HTML_PLAN.md)。 2026-11-17 已在当前 hl-app 部署该功能，正式接入 3 家公司、5 篇报告；版本、核验范围和回退准备见[部署记录](docs/deployment/COMPANY_RESEARCH_2026_11_17.md)。

### Pair 止盈止损监控与人工平仓

pair 详情页可按当前登录用户、pair 和账户配置整体止盈/止损 USD 金额。独立 worker 默认每 30 秒读取最新两腿持仓，以未实现盈亏之和判断阈值；数据缺失、过期或身份不一致时不触发。达到条件后页面显示提醒和“预览并人工平仓”，复用目标为 `0` 的调仓弹窗，由用户重新核对并签名，监控 worker 不持有私钥、不发送订单。规则、触发和人工执行结果持久化，重复检查不会重复生成提醒；worker 停止或状态过期时页面明确提示。

该口径不包含历史已实现盈亏、资金费和手续费。全自动止盈止损尚未实现；IOC 部分成交、断线和裸露仓位风险仍按现有调仓回执处理。

### 阈值再平衡监控与人工确认

pair 详情页可按当前登录用户、pair 和账户设置基准目标 USD 名义及偏离阈值，再按 pair 的 `target_leg_weights` 换算各腿目标。worker 默认每 30 秒读取实际两腿名义，任一腿偏离达到阈值且连续两次有效检查后，只把超阈值腿列入候选，并调用只读调仓预览；未超阈值腿保持不动。空仓不会生成新开仓候选，同向持仓、数据缺失或过期不会触发。

页面展示当前偏离、连续确认、触发时预览和冷却状态。用户必须点击“重新预览并人工再平衡”，通过现有托管或浏览器签名链路确认；worker 不读取私钥、不下单。成功后默认冷却 300 秒，拒单、部分成交和未知结果沿用调仓回执；Pair 风险退出触发时取消并暂停再平衡候选。migration `012_threshold_rebalancing.sql` 保存规则、候选和事件。该功能已部署，真实订单仍需单独验收，不能视为自动交易。

### 单合约杠杆与保证金模式

调仓弹窗的“下单前检查”按需显示两腿当前保证金模式、设置杠杆、应用上限 3x、交易所上限和检查时间，不再自动轮询。增仓要求支持全仓的市场使用 `cross`，仅支持逐仓的市场（`onlyIsolated`、`noCross`、`strictIsolated`）允许 `isolated` 例外；两腿设置杠杆均须不超过 `min(3, 市场上限)`。页面检查失败只显示具体原因和重试入口，不锁定预览或下单；执行器在发送前做一次最新检查，失败则明确结案为未发送，可按最新仓位重新操作。纯 `reduce-only` 减仓和平仓不读取杠杆设置。3x 是逐合约设置上限，不是账户总名义 / 权益的有效杠杆上限。

用户可通过“调杠杆”手动选择模式和 1–3 的整数倍数，并使用托管、浏览器本地或扩展钱包签名确认。修改成功后检查会刷新，旧调仓预览清除，须重新预览。Rust 在浏览器签名准备和提交时各检查一次；托管执行只在发送前检查一次，不再逐腿重复读取。执行器不会自动改模式或杠杆。杠杆修改只作用于所选账户的所选合约，不附带下单；同账户其他 pair 若复用该合约，也会受到设置变化影响。结果未知时禁止直接重试。

逐仓仓位保证金低于名义价值 80% 时，仓位表提供“补足至 80%”人工确认入口。数据缺失时不提供入口；托管失败会展示原因。追加金额由 Rust 按最新仓位计算，支持托管和浏览器 API Wallet 签名；签名前后及执行后均核对交易所状态。同一账户合约存在执行中或未知回执时，换 pair、签名方式或 action ID 都不能再次追加，须先人工核对原动作。系统不会自动追加保证金。

### Spot–Perp 混合 Pair

混合 Pair 在原有 `coins` 顺序上增加逐腿 `legs` 身份：每条腿明确为 `spot` 或 `perp`，永续腿记录所属 DEX，现货腿记录 base/quote 和 16 字节 `token_id`。`btc-mstr` 使用 `UBTC/USDC` 现货多头与 `xyz:MSTR` 永续空头；官方界面可把它显示为 BTC/USDC，但执行器按现货 token ID 和市场 ID 识别，不与 HYPE/BTC 的原生 BTC 永续仓位混用。

混合快照分别读取 `spotClearinghouseState`、现货市场与 `xyz` 永续状态，展示现货总量、冻结后的可用数量、市值、成本、未实现盈亏、永续保证金和资金费；现货上下文按 `coin` 匹配，不能按数组下标猜测。UBTC 不适用永续资金费、杠杆或强平价。平均成本按官方 `entryNtl / total` 计算，未实现盈亏按 `total × mark_px − entryNtl` 计算；`entryNtl` 或标记价不可用时合计保持 null。该口径不包含历史已实现盈亏、资金费或其他手续费，Pair 止盈止损仍需独立风控验收；阈值再平衡仍按可核对的现货与永续名义工作。

调仓沿用同一预览、托管确认、IOC 保护价、深度、cloid 与回执链路。现货买入在签名和发送前按保护价核对可用 quote 余额，不会自动从永续账户划转资金；现货卖出核对可用 base 数量，降低敞口但不发送永续 `reduce_only` 标志。永续减仓继续使用 reduce-only，所有降低敞口的腿先于增仓腿。杠杆和逐仓保证金操作只接受永续腿。现货买入成交后按官方 `userFillsByTime` 汇总同一 oid 的成交，若 `feeToken` 为基础资产则按实际手续费扣减后核对余额，避免把全部成交误报为未知；只读盘口遇到一次瞬时 `invalid type: null` 时等待 200ms 重试一次，订单写请求不在该重试范围内。

该能力已于 2026-12-07 部署 Web、gateway、worker 和四 Pair 配置，`vinci` 已绑定到当前登录账号的 `btc-mstr` 并配置托管 API Wallet，MSTR 已调整为 isolated 3x。首次真实两腿订单均已成交，随后按官方成交与手续费证据将误报未知记录核对为成功并解除阻塞；本次修复发布未发送新订单。初次部署证据见 `.runtime/deployments/spot-perp-20261207T104001Z-a8e9808e.deployed.json`，盘口与成交对账修复及恢复证据见 `.runtime/deployments/spot-execution-reconcile-20261207T110841Z-413bc166.deployed.json`，官方 `entryNtl` 成本展示证据见 `.runtime/deployments/spot-entry-notional-20261207T152053Z-2a0ed5c4.deployed.json`。

### 基金敞口与共享市场保护

共享市场第一阶段保护已于 2026-12-09 部署：同一实际账户的多个 Pair 在策略分账尚未启用前不能复用同一交易仓位，固定配置、动态激活账户和直接 CLI 均有检查；不同账户仍可复用合约，当前四 Pair 不触发冲突。

只读基金敞口总览已于 2026-12-13 部署 Web、worker 和 gateway。`GET /api/v1/hyperliquid/portfolio/exposure` 按当前用户激活账户汇总各标的净数量、净名义和总名义，原生 BTC 永续与指定 UBTC token 按 BTC 等值合并，同时保留实际市场、账户和 Pair 来源。同一实际仓位跨 Pair 去重，不同账户不去重；仓位或价格缺失时对应名义及基金总计为 `null`，不按零处理。该汇总不修改交易执行，也不代表交易所保证金或强平风险合并。线上聚合为 ok、8 个实际市场、诊断为空，四 Pair 核心数据块均为 ok，未创建执行请求或订单。完整口径见[组合仓位合同](docs/HYPERLIQUID_PORTFOLIO_POSITION_ACCOUNTING.md)，部署证据见 `.runtime/deployments/portfolio-exposure-20261213T034554Z.deployed.json`。

### 两腿目标仓位调整

产品操作说明位于 Web 子页面 `/hyperliquid/adjustment-guide`，也可从 pair 详情页的“查看使用说明”进入。弹窗打开时每 5 秒展示两腿最新 BBO。托管和 CLI 在发送任何订单前复核所有待下单腿的完整盘口，任一腿检查失败则两腿均不发送；全部通过后，托管与显式 CLI 将本次 IOC 订单放入同一批量请求，减仓腿排在增仓腿之前。浏览器签名兼容接口仍按原逐腿签名合同执行。批量提交不代表原子成交，成交后按每腿实际结果显示滑点并保存独立 cloid、订单 ID 和成交状态。

pair 详情页可输入基准目标名义（例如 `2000` USD），普通两腿调仓可按配置顺序选择 `1:1`、`0.9:1` 或 `0.8:1`，默认沿用 Pair 的 `target_leg_weights`。执行器按该顺序把基准目标乘以本次权重，得到每腿绝对目标；权重必须大于 0、不超过 1，且至少一腿为 1。修改比例会作废旧预览，权重同时进入托管请求幂等校验和执行结果身份校验，但不改写 Pair 配置。`mu-sndk` 默认配置为 `["0.8", "1"]`，因此基准 2000 USD 默认对应 MU 1600 USD、SNDK 2000 USD；改选 `0.9:1` 后对应 MU 1800 USD、SNDK 2000 USD。阈值再平衡及其指定腿人工预览仍使用 Pair 固定权重。
系统先按当前账户的实际仓位和最新盘口计算差额，再显示两腿交易方向、数量与 IOC 保护价。默认方向为配置第一腿多、第二腿空；已有反向持仓或目标腿挂单时拒绝。
减仓先于增仓；永续减仓单使用 reduce-only，现货卖出按可用余额约束且不会错误携带永续 reduce-only 标志。数量按市场精度向下取整，因此最终名义
不保证与输入完全相等，差额低于交易所最小下单名义时不会发送订单。以目标 2000 USD 为例，
当前 1990 USD 的 10 USD 差额会尝试生成增仓单（仍须通过精度和保护价校验）；当前 1995 USD
的 5 USD 差额低于最低下单名义时，预览会提示并跳过该腿，另一腿符合条件的订单仍可继续执行。

```sh
hl-trader --config /固定路径/pairs.json adjust --pair nbis-crwv \
  --address 0x<当前账户> --notional 2000 --max-notional 15000 --json
# 再平衡等受控流程可重复传入 --leg-index 0/1，仅调整指定腿；缺省仍为两腿。
```

Web 真实执行由浏览器中的 API Wallet 完成：后端生成每腿 Hyperliquid L1 action 的 EIP-712 typed data，
页面通过 `eth_signTypedData_v4` 调起钱包逐腿签名，全部签名收集完成后才回传。后端恢复并核对签名地址、
签名前后仓位和资产 ID 后才提交，明确拒绝原交易账户或其他钱包签名。API Wallet 私钥只导入浏览器钱包，
不发送给服务器；原交易账户只需公开地址。持久回执目录由 `HL_APP_EXECUTION_STATE_DIR` 指定。

也可在账户配置中添加托管 API Wallet：私钥经浏览器 AES-GCM＋RSA-OAEP 加密传输，后端再以 AES-256-GCM
密文存入现有 PostgreSQL。保存和执行前通过固定网络官方 `userRole` 实时核对 Agent 归属；一次性 challenge
和 `wallet_version` 防止重放及覆盖新版本。同一交易账户可跨 pair 使用同一托管钱包，所有写入按钱包地址共享执行锁；系统仍禁止跨交易账户复用或重新导入已淘汰地址。托管调仓以持久化
`request_id` 绑定预览、执行与审计，重复请求返回原状态，私钥仅通过 Linux memfd fd 传给 Rust，不写临时文件。

显式 CLI 的 `adjust --execute` 直接要求 `--secret-file` 与 `--state-dir`，不读取 Web 环境开关；旧文件签名 Web API 则需要 `HL_APP_TRADING_ENABLED=true` 和 `HL_APP_AGENT_SECRET_FILE`。
三种方式可切换，互不兜底。部署、密钥轮换与恢复见 [独立运行手册](docs/deployment/INDEPENDENT_APP.md)，
完整设计见 [托管 API Wallet 技术方案](docs/HYPERLIQUID_MANAGED_API_WALLET_PLAN.md)。

每腿每次动作至多发送一笔 IOC；托管与显式 CLI 同批提交并逐腿核对，不自动追单或反向补偿。默认最大滑点为 10 bps（0.10%），仍可选择 1–50 bps。
纯只读调仓预览遇到执行器瞬时 5xx 时隔 200ms 自动重试一次，并展示执行器返回的具体错误；超时、参数错误、签名准备和真实执行不做该重试。
已知拒单、部分成交或单腿成交进入 `incomplete`，不阻塞新的预览；点击“继续调仓”即按最新仓位生成新预览。关闭或刷新页面后保留“处理未完成调仓”入口，直至后续成功调仓覆盖该恢复状态。已有成交的记录不得重复执行原请求。
超时、断线、响应无法识别或成交后持仓核对不一致为 `unknown`，绝不重放原请求。打开结果后页面自动调用唯一的 `POST .../managed-executions/{request_id}/reconcile`，成功后直接生成新预览；失败时只显示原因和“重试核对并继续调仓”。
服务端内部统一处理未发送、拒单、普通超时和已有成交，前端不区分恢复类型。没有订单标识时必须复核两腿状态和本地回执；数据库缺少标识时读取同 request_id 的本地回执，不能把已有执行回执误判为未发送。带 cloid 的请求查询订单终局和分页成交记录，补记全部、部分或零成交；仍有未终结挂单、订单身份不符或成交不完整时保持阻塞并允许稍后重试。
核对结案会同步数据库与当前执行器回执；新预览和执行也会自动修复历史上“数据库已结案、回执仍未知”的不一致。核对接口不取消或发送订单，恢复后的新预览使用新 request_id 和 cloid，仅按最新实际仓位计算差额。
两腿不是原子交易，目标仓位调整不等于无风险或保证完全成交。

pair 语义（详见 docs/archive/PHASE2_PLAN.md §2/§3）：

- 顺序执行：先 HYPE 多腿，确认全成再 BTC 空腿；两腿不原子。
- IOC 腿单「零成交且订单已终结」（totalSz=0/avgPx=0）是交易所确认的已知结局，与拒单同等
  处理（第一腿不发第二腿、第二腿只减仓撤回），不进结果未知；HTTP 401/403 权限拒绝同理
  按已知失败（退出码 1）报告。
- 第二腿失败：只减仓撤回本次已确认建立的仓位（reduce-only IOC、新 cloid、每腿至多一次）；
  即使全部撤回成功，原开仓仍记为失败。
- 任何写请求结果未知（超时/断线/无法识别）：立即停止写操作，退出码 3，按 cloid/持仓核对后再处理，
  绝不盲目反向或自动重试。
- 平仓只减仓、绝不反向开仓；两腿实际持仓均为零且订单确认终结才报成功；已知残仓退出码 1，
  可再次 `close --execute` 按最新残仓继续。
- 状态文件 `.hl-trader/pair-state.json`（0600）发送前持久化，原子替换后同步目录；保存失败即停止后续交易。
  每次平仓使用新动作和 cloid，旧动作先复制归档，保留开仓及此前平仓记录。
- 所有写命令共用按 agent 地址区分的内核锁（`/tmp/hl-trader-writers-<uid>/`），pair 状态另有 `pair.lock`。
  锁在执行前读取状态之前获取，进程退出自动释放。锁文件留在磁盘是正常现象，勿删除。

## 中断与恢复

超时或进程中断后，先用 `status --cloid` 和 `account` 查看交易所记录，再运行 `close` 预览。
`close` 会先核对旧动作中可能已经发送的订单、实际成交量和持仓；预览不修改状态、不加载私钥。
核对通过后，`close --execute` 按实际残仓创建新的只减仓动作。已确认部分成交或拒单留下的残仓允许再次平仓。

订单未找到、未终结、成交记录缺失或实际持仓与动作记录不符时，返回 3 并阻止后续交易。
例外：尚未标记 `closed` 的动作，在旧订单均已核清、交易所已无挂单、且两腿实际持仓均在外部
归零（人工或第三方平仓）时，`close` 按已平仓处理并标记 `closed`（回执与状态注明外部归零），无需手工删
状态文件；部分持仓、有挂单等其它不一致仍返回 3，不猜测仓位归属。
外部归零会保存独立的核对时间和原预期仓位，保留原始成交记录，并标注核算不完整。
后续重复 `close` 仍会重新确认零仓且无挂单；出现新仓时停止，不把新仓当作旧 pair 平掉。
旧版仅在说明中标记外部归零的 `closed` 记录，会在核对通过后由 `close --execute` 补齐记录；预览不落盘。
单次“未找到”不能证明未成交；不要删除状态文件或重发原订单。交易所数据尚未更新时，可稍后再次只读核对。
旧版或丢失状态无法完整追溯时，核算会标注不完整；无法核清的旧订单仍阻止新增写请求。

开仓检查两腿全仓模式和最小名义金额，不自动修改杠杆/保证金设置；可用 `hl-trader margin --coin X
--leverage N [--execute]` 显式设置某币种为全仓（onlyIsolated 市场会被交易所拒绝，这是交易所级限制）。
例外：市场元数据声明 onlyIsolated（如测试网 HYPE strictIsolated，交易所拒绝 "Cross margin is not
allowed for this asset"）时接受该腿逐仓并打印警告，自担单腿独立强平风险；主网 HYPE 无此限制，仍
要求全仓。历史成交和资金费分页去重；
成交按本 pair 的订单 ID 与已确认数量核对，缺失记录、分页无法推进或达到历史保留上限时不声称完整核算。

旧 `open/close/order/cancel/margin` 交易命令端点仍硬编码为 `https://api.hyperliquid-testnet.xyz`，不支持主网写操作；新 `adjust` 按受控 pair 配置选择固定官方 mainnet/testnet 端点，并支持 HIP-3 动态资产 ID。所有端点都不允许任意 URL 覆盖、不跟随重定向；v2 `dashboard` 的独立只读网络边界见上文。

## 语义与退出码

- HTTP 200 或顶层 `ok` 不等于成交；真实订单 ID、成交量、价格只来自交易所响应/查询。
- 退出码：`0` 成功；`2` 输入/配置/校验错误；`1` 明确的失败（拒单、无权限等）；
  `3` **结果未知**（超时、连接中断、响应格式无法识别）。退出码 3 时禁止直接重试下单，
  先运行 `status --cloid` 人工核对。写请求永不自动重试。
- `hypersdk` 将顶层业务错误和传输错误合并为字符串，无法可靠区分时保守返回 3；
  逐订单结构化拒单仍按明确拒绝处理，不用任意错误字符串认定交易未发生。
- `cloid` 幂等：相同 cloid 不会自动再次提交；本地回执（`.hl-trader/`）仅用于防误重发，
  不能替代交易所状态核对。
- 只撤 `--oid` 指定的订单；不批量撤单、不自动平仓；撤单失败/已成交会明确报告，
  不声称已经消除敞口。

## 离线测试

```sh
cargo test
```

测试基于本地 mock HTTP、临时文件和子进程锁，不访问主网/测试网，不需要真实私钥。
覆盖补偿未知后停止、落盘失败、残仓再次平仓、中断订单核对、最终持仓验证及分页边界。
交易 pair 的第二阶段测试网联调仍未验收；v2 主网只读看板的离线验收基线与上线前待办见[验收状态](docs/HYPERLIQUID_V2_ACCEPTANCE.md)。

手动公开来源检查不属于默认离线套件；它只读取公告网站，不加载交易配置：

```sh
cargo test intel::announcements::tests::public_sources_smoke -- --ignored --nocapture
```

公开预览不等同于完整历史 API；抓取失败不代表没有公告更新。

## 风险与已知限制（如实记录，docs/archive/PHASE2_PLAN.md §8）

- **无自动再平衡**：两腿名义随价格漂移，极端时 pair 退化近似单腿敞口；看板显示漂移%，
  由人决定是否通过 `adjust` 预览并显式执行差额调仓；系统不会定时或自动交易。
- 测试网验证不了主网的真实滑点、流动性与资金费水平；资金费净收付由当时两腿持仓和费率共同决定
  （费率正负决定多空收付方向，资金费每小时结算）。
- 两腿及补偿均非原子操作，可能留下已知残仓或结果未知；本工具不承诺自动恢复为无敞口状态。
  独立账户若同时被外部程序或人工交易，动作归属可能无法判定，此时停止写入。
- 边缘衰减：回测引用的 +90.8%/年是历史口径，未复核，不作为验收目标或未来收益承诺；
  status 仅提供观测信息。
- 官方动态依赖 Telegram 公开预览的可达性和页面结构，仅覆盖最近可见公告；失败不代表没有更新，可通过显示的原文入口或官方 X 人工核对。

## 许可与来源

- 本项目自身许可证：**待确认**（见 `docs/archive/MVP_PLAN.md` §2，未默认指定 MIT/AGPL）。
- 协议签名与类型复用社区 Rust SDK [`infinitefield/hypersdk`](https://github.com/infinitefield/hypersdk)
  （MPL-2.0，官方文档收录）。第三方许可明细见 `THIRD_PARTY.md`。
