# hl-app 独立运行与切换手册

本文只提供部署准备，不执行部署、重启、生产迁移或真实采集。真实地址、数据库、token、研究资料和公开 pair 配置由用户提供，不写入仓库。

状态核对：2026-11-25。本手册描述当前源码提供的操作方式；历史部署记录不能证明后续功能已上线，当前运行状态须另外核对。功能与历史证据范围见[项目状态](../PROJECT_STATUS.md)。

## 1. 组件与权限

- Rust CLI：原交易功能保留；Web 由服务端选择固定的看板、盘口、调仓、签名准备或地址派生命令及参数数组，不接受任意命令、URL、未经校验的账户或秘密路径。
- 单 FastAPI 进程：持有固定 Web advisory lock，不建表、不启动采集。禁止多 workers、滚动重叠和容器副本。
- 单 worker：股票采集/增强、Pair 风险、阈值再平衡和资讯同步共用固定生命周期锁；常驻与 `--once` 互斥。各类任务有独立开关，worker 不持有交易私钥；资讯同步 token 与交易凭据分离。
- Nginx gateway：通过 Docker 内嵌 DNS `127.0.0.11` 和变量形式的 `proxy_pass` 在请求时解析 Web，地址缓存最多 5 秒。Web 重建换 IP 后无需人工 reload gateway；旧静态解析镜像仍需 reload，必须更新 gateway 镜像后才具备自动恢复能力。
- PostgreSQL：`HL_APP_DATABASE_URL` 仅运行账号；`HL_APP_MIGRATION_DATABASE_URL` 仅管理进程；`HL_APP_TEST_DATABASE_URL` 仅一次性测试。三者互不回退，Web/worker 不注入迁移账号。

Web 使用无 root 的独立 OS 身份，基础 Compose 不挂载签名秘密；浏览器签名模式由客户端持有私钥，Web 只接收订单签名。托管模式挂载加密密钥并接收浏览器加密后的私钥载荷，执行时在内存中解密并经 memfd 传给 Rust，数据库不保存明文私钥。专用回执卷不能含私钥，旧服务器签名模式需要单独显式启用，且不得使用主钱包私钥。pair JSON、二进制及其可替换父目录对 Web 不可写。生产权限必须用假秘密和临时交易资源验证，不能仅凭命令参数测试宣称隔离通过。

`deploy/database.example.sql` 是角色示例，执行前先审查权限和默认 privileges。运行账号只有必要业务读写（包含注册账号和会话），不能 DDL，也不能修改 `auth_control`、迁移账本或 `operation_control`；钱包和风险事件表只允许追加。Docker 的实际授权范围以 `deploy/docker/grant-runtime.sql` 为准。

## 2. 安装

```sh
cd /opt/hl-trader
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.lock
.venv/bin/python -m pip install --no-deps -e backend
cd frontend
npm ci
npm run build
cd ..
```

要求 Python 3.11+、Node.js 22+、PostgreSQL 和 Rust 构建产物。`.env.example` 只含占位；从秘密环境文件注入，不加载旧 `.env`，不把 DSN/token 放命令行或报告。

## 3. 初始化与启动

先执行有序 migration，再初始化高熵 token（base64url 至少 32 随机字节）：

```sh
.venv/bin/python -m hl_app.db migrate
.venv/bin/python -m hl_app.auth initialize
.venv/bin/python -m hl_app
.venv/bin/python -m hl_app.workers --dry-run
```

管理进程注入 `HL_APP_MIGRATION_DATABASE_URL` 和 `HL_APP_AUTH_TOKEN`；Web 仅注入运行 DSN。轮换使用 `auth rotate`，不能只换环境变量。旧配置进程会拒绝读取数据。

认证默认 `HL_APP_AUTH_MODE=token`，上述初始化与轮换流程不变。切换为 `cloudflare_access` 时，配置 `HL_APP_CF_TEAM_DOMAIN=https://<team>.cloudflareaccess.com` 和当前 Access Application 的 `HL_APP_CF_ACCESS_AUD`；Web 逐请求验证 `Cf-Access-Jwt-Assertion` 的 RS256 签名、签发方、AUD 和有效期，不能只信任邮箱请求头。此模式不需要应用 token 或执行 token 初始化/轮换。

`HL_APP_AUTH_MODE=account` 启用网页邮箱注册/登录，不需要用户管理命令。密码仅保存 PBKDF2 哈希；首个注册用户接管已有 Hyperliquid 资源，后续用户的账户、托管钱包和执行记录按 `owner_account_id` 隔离。该模式不需要应用 token 初始化/轮换；切换认证模式和执行 009 migration 均须单独授权。

Web 配置 `HL_APP_TRADER_BIN`、`HL_APP_PAIRS_CONFIG`、可信 Origin、Secure cookie。只有 localhost 开发可显式关闭 Secure。生产 HTTPS 下保持 Secure。Docker 默认示例使用 HTTP 和 `Secure cookie=false`，应通过本机 localhost 或 SSH 端口转发访问；不能直接把 LAN 地址加入可信 Origin，LAN/公网入口必须另行配置 HTTPS、`Secure cookie=true` 和实际 Origin。

### Docker 可选真实调仓

基础 `compose.yaml` 不挂载任何交易私钥。页面可预览差额，并由浏览器中的 API Wallet 完成订单签名；
命名卷 `hl-adjustment-state` 用于保存 pair＋账户隔离的调仓回执，`HL_APP_EXECUTION_STATE_DIR`
必须指向该卷。`HL_APP_MAX_LEG_NOTIONAL_USD` 是每腿目标名义硬上限，默认 15000，超过时拒绝而不是
静默缩小目标。Cloudflare Access 仅允许需要交易权限的团队成员访问。

使用前，由用户在 Hyperliquid 上为原交易账户授权独立 API Wallet，并把该 API Wallet 的私钥导入自己的
浏览器钱包。不要把主钱包私钥、API Wallet 私钥、助记词或文件内容发到聊天、仓库、服务器或日志。
Hyperliquid 按签名钱包共享 nonce；同一交易账户可跨 pair 使用同一托管钱包，Rust 按钱包地址共享写锁串行化写入。禁止跨交易账户复用或重新使用已淘汰 Agent。页面逐腿生成 EIP-712 订单签名，全部签名完成后才提交；后端恢复签名地址并核对仓位和资产 ID。

旧服务器签名模式只保留给显式 CLI/兼容 API。确有需要时，可把独立 agent 私钥放到
`.runtime/hl-agent.key`（非符号链接、容器 UID 10001 所有、0600 或更严），并使用 override：

```sh
docker compose --env-file .runtime/docker.env -f compose.yaml -f compose.trading.yaml up -d --build web gateway
```

override 设置 `HL_APP_TRADING_ENABLED=true` 和 `HL_APP_AGENT_SECRET_FILE=/run/hl-app/agent.key`，移除后
重建 Web 即关闭该服务器签名入口。

#### Docker 托管 API Wallet

`compose.managed-wallets.yaml` 启用托管执行，并只向 Web 挂载数据加密密钥和 RSA 传输私钥。专用
`hl-wallet-keys` Docker 卷由 UID 10001 所有；`managed-key-init` 幂等创建两个独立密钥，已有密钥不会被覆盖，
不需要 sudo 或修改宿主机文件所有者。不要把密钥内容打印或粘贴到聊天：

```sh
docker compose --env-file .runtime/docker.env -f compose.yaml -f compose.managed-wallets.yaml up -d --build web gateway
```

`HL_APP_DATA_ENCRYPTION_KEY_ID` 默认 `local-v1`，生产应设置明确版本。密钥卷必须独立加密备份，且不与数据库
备份放在同一位置。丢失 DEK
后已有密文不可恢复。托管私钥通过 memfd fd 传给 Rust，不写临时文件。保存与执行前会实时查询官方
`userRole`；challenge 一次性消费，钱包版本变化或活动请求存在时拒绝变更。

离线 DEK 轮换默认 dry-run，确认全部 active 密文可解密后才用 `--apply` 事务性重加密：

```sh
.venv/bin/python -m hl_app.wallet_keys rotate \
  --old-key-file /secure/path/old-dek.key --new-key-file /secure/path/new-dek.key \
  --old-key-id local-v1 --new-key-id local-v2
# 上述 dry-run 成功后，追加 --apply 执行；再切换 Web 的 DEK 文件和 key_id 并重启。
```

轮换前暂停托管写入并备份；任一校验失败整体不提交。旧 DEK 离线保留用于旧备份恢复。若 DEK 和密文可能
同时泄露，仅重加密不够：必须撤销相关 Agent，并用全新地址替换。详见
[托管 API Wallet 技术方案](../HYPERLIQUID_MANAGED_API_WALLET_PLAN.md)。

离线 mock 通过不代表浏览器钱包、主网成交、流动性或 API Wallet 授权已验收，首次浏览器签名、真实钱包导入
和主网小额联调必须另行明确授权。

非 Docker worker 默认 `HL_APP_COLLECTORS_ENABLED=false`、`HL_APP_SCHEDULER_ENABLED=false`、`HL_APP_RISK_MONITOR_ENABLED=false`、`HL_APP_REBALANCE_MONITOR_ENABLED=false`。真实出口、来源可达性和维护窗口确认后才可启用：

仅启用行情时设置 `HL_APP_QUOTES_ENABLED=true`，可保持 `HL_APP_COLLECTORS_ENABLED=false`，公告采集与 stock_data 同步不会因此启用。行情开关留空时沿用总采集开关；显式 `false` 可独立暂停行情。调度器仍需 `HL_APP_SCHEDULER_ENABLED=true`，采集间隔由 `HL_APP_COLLECTION_INTERVAL_SECONDS` 控制。Docker worker 可通过 `HL_APP_WORKER_IMAGE` 固定独立镜像，避免更新其他服务。

2026-11-18 已完成独立行情开关启用与首轮真实回补，见[关注股行情启用记录](WATCHLIST_QUOTES_2026_11_18.md)。

```sh
.venv/bin/python -m hl_app.workers --once --kind quotes
.venv/bin/python -m hl_app.workers --once --kind announcements
.venv/bin/python -m hl_app.workers --once --kind pair_risk
.venv/bin/python -m hl_app.workers --once --kind pair_rebalance
.venv/bin/python -m hl_app.workers --run
```

资讯同步消费端提供 `python -m hl_app.news_sync bootstrap|status|activate`：bootstrap 要求 maintenance 和空同步范围，activate 独立核对完成状态与业务 hash。普通增量由 `HL_APP_NEWS_SYNC_ENABLED=true` 显式启用，仍受 `HL_APP_COLLECTORS_ENABLED` 总开关约束，且要求关闭本地资讯增强。上游 origin 必须为 HTTPS，专用 token 只注入 worker；同步来源不会进入本地直接采集队列。

Docker worker 默认 `HL_APP_RISK_MONITOR_ENABLED=true`、`HL_APP_REBALANCE_MONITOR_ENABLED=true`，但只处理网页中显式启用的规则，不执行交易。两类监控默认间隔均为 30 秒，快照最大年龄 30 秒；普通永续风控和再平衡分别使用 risk（仓位、市场）与 positions（仓位、市场、挂单）轻量快照，Spot–Perp 仍使用完整快照。Web 用 `HL_APP_RISK_MONITOR_STALE_SECONDS=60` 判断监控是否过期。再平衡成功后默认冷却 `HL_APP_REBALANCE_COOLDOWN_SECONDS=300`。只启动 `web gateway` 的部署命令不会启动 worker，需要监控时应使用全服务命令或把 `worker` 加入启动列表。

`deploy/hl-app-web.service.example`、`hl-app-worker.service.example` 和 `nginx.conf.example` 仅为模板，不启用。代理只暴露一个同源站点：`/api/v1` 到后端，其余 SPA fallback 到 dist。

## 4. 标准验证

仓库根目录可执行 `make test-fast`、`make test-db`、`make test-e2e`、`make test-gateway` 或完整的 `make verify`。E2E 使用 `deploy/docker/Dockerfile.e2e` 固定 UTF-8、非 root 用户、PostgreSQL 和 Chromium；`HL_APP_E2E_PYTHON` 可覆盖 Python 路径。`make test-gateway` 在独立 Docker 网络内把 Web 换到不同 IP，不 reload gateway，验证代理会自动恢复；临时容器和网络自动清理，不接触运行中的服务。Rust 测试使用持久 `hl-trader-rustup` 卷，生产 Dockerfile 的 Cargo 构建使用 BuildKit 缓存。首次构建仍需下载依赖；缓存、测试镜像或临时数据库不得包含生产凭据。

`make test-rust` 先执行 `cargo clean --package hl-trader --profile dev`，仅重建本 crate 的开发产物，保留依赖和 release 缓存。隔离发布构建与工作区曾共用 target，旧 crate 产物可能被复用；不能仅凭历史测试数量或旧二进制退出码认定当前源码已验证。

```sh
cargo fmt --check
cargo test --offline
cargo clippy --offline --all-targets -- -D warnings
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -m 'not db and not live' -q
# 仅显式一次性测试库：
.venv/bin/python -m pytest -c backend/pyproject.toml backend/tests -m db -q
cd frontend
npm ci
npm run test:unit
npm run build
npm run test:e2e
npm audit
```

E2E 使用真实 Chromium 和本地临时 PostgreSQL，桌面 1440×900、移动 390×844。后端默认占用本机 8001 端口；已有服务占用时，可在 `frontend/` 下运行 `HL_APP_E2E_BACKEND_PORT=18001 npm run test:e2e`，不要停止现有服务。账号注册/登录另运行 `HL_APP_E2E_AUTH_MODE=account npm run test:e2e -- account-auth.spec.mjs`；该用例在默认 token 套件中自动跳过。真实来源/模型不属于默认回归。

## 5. 原 full 迁移的预演与停写测量

第 5–7 节只适用于[原 full 数据迁移合同](../migration/DATA_CONTRACT.md)，保留用于正式迁移和回退工具的演练。[资讯同步新合同](../STOCK_DATA_NEWS_SYNC_CONTRACT.md)是另一条已实现、已部署但尚未启用或真实联调的“空资讯范围 bootstrap + 增量”链路，不要求这里的 full 包或 full lineage，不能把两者串成同一套启动步骤。

若选择原 full 迁移，先在独立预演库完成 full 导入、基线、激活、业务变化、回退导出和源侧恢复。正式源 bundle 和源侧恢复适配由 stock_data agent 负责，未验收前不能切换。

```sh
.venv/bin/python -m hl_app.migration inspect --bundle /path/to/full
.venv/bin/python -m hl_app.migration import --bundle /path/to/full --dry-run
.venv/bin/python -m hl_app.migration import --bundle /path/to/full --apply
.venv/bin/python -m hl_app.migration export --purpose baseline --output /path/to/baseline
.venv/bin/python -m hl_app.migration activate --baseline /path/to/baseline
.venv/bin/python -m hl_app.migration maintenance --enable
.venv/bin/python -m hl_app.migration rollback-export --baseline /path/to/baseline --output /path/to/rollback
```

分别测量停写后导出、传输、导入和核对耗时；若窗口不可接受，停止准备，不擅自改增量合并。小 fixture 的本地结果不代表生产窗口。

## 6. 正式切换

1. 用户确认环境、范围、备份、截止点和窗口；源侧操作交对应 agent。正式恢复适配须已验收。
2. 正式目标业务实体为空且 maintenance，预演数据不得复制。源/目标完整备份和版本清单可用，真实采集关闭。
3. 停旧侧本迁移模块的采集和编辑，排空任务，导出一致性 full；无关财务任务继续。
4. inspect→dry-run→apply 到正式空库，核对自然键、规范值、revision、关联和 checkpoint/gap/recovery。
5. 导出并注册 baseline，保留源冻结 full。权限、页面、真实来源和回退证据满足后，用户授权 activate，再开对应任务和入口。
6. 旧入口保留回退，但不得继续产生分歧写入。未正式切换时新侧保持 maintenance；不得双侧活跃写入。

## 7. 回退

1. 获授权后目标 maintenance，停采集/编辑，排空并完整备份；旧侧仍冻结。
2. 对 cutover baseline 执行 rollback-export，保留完整 snapshot、before/after delta 和报告并交 stock_data agent。缺基线或未排空则停止。
3. 源侧备份后按三方规则恢复：before 才改、after 幂等、其他冲突。checkpoint 保守恢复并保留未证明 gap，禁止最新时间戳覆盖。
4. 所有变化恢复、复用或经用户明确处置后，核对逻辑键、revision/关联、停用和 gap，再恢复旧侧入口/写入。新侧保持停止。
5. 不得只切前端或覆盖交易账本、私钥和锁文件。正式源恢复未验收时不得宣布回退可用。

## 8. 备份与检查

独立站备份包含 PostgreSQL 一致性快照、托管钱包密钥的独立加密备份、执行回执和版本/配置清单。认证、托管钱包、执行请求和风险规则不在原迁移的十实体 JSONL 包中，不能只备份该业务包。采用原 full 迁移时，还须保留源冻结 full、注册 baseline 和目标 rollback snapshot。迁移包是私有数据，权限 0700，不提交 Git。恢复检查必须比较自然键和值，不能只看行数或 updated_at；密钥与未知执行请求的恢复规则见托管钱包说明。
