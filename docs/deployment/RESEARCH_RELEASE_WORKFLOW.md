# 公司研究页面：核验与发布

应用核验与部署使用 `deploy/research_release.py`，研究内容同步使用 `deploy/sync_research_reports.py`，不再为每轮修改生成 `/tmp` 发布脚本。命令可从任意目录调用；默认项目根目录由脚本位置确定。依赖见对应流程。

## 查看计划和只读核验

在项目根目录运行：

```sh
make research-plan
make research-verify
make test-release-tools
```

`research-plan` 离线输出命令，不修改服务或文件。`research-verify` 读取现有容器、通过内网 gateway 检查健康、研究页面及前端资源、匿名研究接口的拒绝状态，核验当前快照白名单文件的哈希，并记录交易 CLI 哈希。公司数量、报告数量和快照标识均从当前 manifest 读取。

核验输出不含原始环境变量或凭据。其范围是内网服务与挂载文件；不代表公网真实账号的浏览器阅读验收，也不验证研究内容中的财务事实。页面交互仍需运行项目 E2E 或另行进行经授权的实际浏览器验收。

## 经授权后发布

部署、重启仍须遵守 `AGENTS.md` 的明确授权要求。以下示例仅说明用法，默认 `deploy` 也只输出计划；只有 `--apply` 执行发布。

```sh
# 默认只更新 gateway，保留 Web 和 worker
python3 deploy/research_release.py deploy --apply

# 同时修改后端时，显式选择 web 和 gateway；worker 始终保留
python3 deploy/research_release.py deploy --scope web --apply

# 可额外核对新前端产物中的文案
python3 deploy/research_release.py verify --expect-text '新页面阅读'
```

默认沿用 `.runtime/docker.env` 和 `compose.yaml`、`compose.managed-wallets.yaml`、`compose.research-reports.yaml`，不会修改这些配置。自定义项目、环境文件或 Compose 文件时，将 `--root`、`--env-file`、可重复的 `--compose-file` 放在子命令之前；指定 Compose 文件会替换默认文件列表。

流程使用锁避免本工具并发发布，检查运行配置和挂载、保留旧镜像标签、构建指定服务，通过 `up --no-deps` 切换并复验。Web 发布额外核对新旧交易 CLI 一致，并在切换前只读确认没有运行中的执行请求。它不执行迁移、密钥初始化、订单或 Git 推送，也不负责生成或切换研究快照。

每次发布使用时间、提交和随机后缀生成独立记录与回退标签，私有记录存入 `.runtime/deployments/`，包含配置指纹而非配置原文。失败会留下 `.failed.json`，不会自动回退；构建失败时可能尚未切换，切换后失败时应检查实际容器状态。按记录中的镜像标签恢复需要部署授权，Web 回退同样需核对运行中的执行请求。

### 已验证的 Web 修复镜像

已有隔离构建和验证记录时，使用预构建发布模式，避免重新构建时混入工作区其他改动：

```sh
# 默认只展示计划；经授权加 --apply 才更新 Web
python3 deploy/research_release.py deploy-prepared-web \
  --build-record .runtime/deployments/research-standalone-build-5a81b3259cf5.json --apply

# 只读检查运行中 Web 的独立 HTML 处理函数与挂载内容
python3 deploy/verify_research_standalone.py \
  --snapshot s7658fcec893ae6e0a4ff5f57acdc32f0 --report-id sndk-main
```

发布工具要求线上 Web 与构建记录中的基础镜像一致、候选 CLI 与线上一致、没有运行中的执行请求，先保留回退镜像，再用 `up --no-deps --no-build` 仅替换 Web。gateway 和 worker 容器保留。当前 gateway 配置通过 Docker DNS 在请求时解析新 Web 地址；发布工具仍重新加载 nginx，以兼容旧的静态解析镜像。切换后比较配置/挂载、CLI、研究快照及服务状态并记录证据。失败记录不代表已回退，须按 `.before.json` 中的回退标签核对实际状态。

独立 HTML 核验在容器内创建隔离的 TestClient，使用测试鉴权调用已安装的报告路由，不创建真实账号会话，也不改变线上鉴权；范围是处理函数与挂载文件，不等于公网登录后的浏览器检查。可加 `--record .runtime/deployments/文件名.json` 保存私有证据。

## 同步研究库与线上内容

研究库更新不会自动改变网页：线上读取独立快照。只更新报告与列表时，使用 `deploy/sync_research_reports.py`，无需构建应用镜像或重启 Web、gateway、worker。

```sh
# 只读检查来源分支、上游、线上挂载及当前快照，不 fetch
make research-sync-plan

# 用户明确要求同步/更新线上研究页面后执行
make research-sync

# 自定义来源；默认 ~/projects/stock-research
python3 deploy/sync_research_reports.py --source /absolute/stock-research sync --apply
```

`sync` 未加 `--apply` 也只显示计划。脚本依赖 Python 3 标准库、Git 和现有 Docker Compose；快照构建使用正在运行的 Web 镜像中的 Python 依赖与当前工作区的消费端代码，不执行研究库脚本，不安装宿主依赖。可从任意工作目录执行，默认项目根目录由脚本位置定位。

同步固定使用来源仓库**当前分支的跟踪上游**，先 fetch，再只允许 fast-forward；不自动选另一分支。未提交修改（含未跟踪文件）、本地领先、分支分叉、脱离分支或没有上游时停止，不 stash/reset 或推送。来源首选 `研究流程/index/html-index.json`，仅在新路径不存在时兼容旧 `研究流程/索引/html-index.json`；新路径无效时不退回旧索引。

工具从运行中 Web 的只读 bind mount 找到真实快照根目录，沿用发布锁，先验证旧线上内容，然后在快照根目录内自动清理的暂存目录构建候选（本机位于 `.runtime/research-reports/`，保证与目标处于同一文件系统）。发布前检查展示文件及原件哈希、来源提交未变化、应展示的公司 HTML 没有被异常排除，拒绝空快照；demo、归档和非公司报告正常排除，draft 可展示。每家公司保留一个列表入口。

候选目录进入原有 `snapshots/` 后，只原子替换该目录内的 `current.json`，不替换 bind mount 根目录。发布后核对现有 Web 实际读取的快照、gateway 页面/资源、鉴权及三个服务的实例/镜像/配置指纹；复验失败恢复旧指针，发现指针被其他流程修改则停止并报告，不覆盖他人的发布。保留历史快照以支持旧阅读链接，不自动清理。

成功或失败记录写入 `.runtime/deployments/research-sync-*.json`，不含环境变量原文或凭据。Git 拉取失败可能已更新远端跟踪引用，但不切换线上内容；复验失败回退网页内容，不撤销已完成的来源仓库快进。验证范围同上文：不冒充公网登录浏览器或研究内容验收。

对应 skill 源码为 [sync-company-research](../../skills/sync-company-research/SKILL.md)，安装到 `${CODEX_HOME:-$HOME/.codex}/skills/sync-company-research` 后可调用：`$sync-company-research 更新线上研究页面`。它自动执行一次同步流程，不创建后台轮询或定时任务。

当前环境已安装该 skill；用户直接提出“拉取最新研究并更新公司研究页面”也可触发。它只更新已登记的公司 HTML 内容，不部署应用代码。

2026-11-20 首次同步与重复同步均成功：来源 `main` / `origin/main`，提交 `79466e96da7bd416df15c6199b6400fc3a73e23f`，快照 `s7658fcec893ae6e0a4ff5f57acdc32f0`，7 家公司、21 份 HTML。服务实例/镜像/配置及交易 CLI 哈希保持一致，21 个展示文件哈希、页面与资源、匿名接口 401 核验通过；研究库工作区保持干净。证据为 `.runtime/deployments/research-sync-20261120T053317Z-f9f17542.json` 与 `research-sync-20261120T053337Z-37fd673f.json`。公网命令行请求被 Cloudflare challenge 拦截（403），未完成公网登录后浏览器验收。发布工具 24 项与研究后端 37 项测试通过。

2026-11-20 07:23 UTC 再次按用户要求同步：研究库 `main` 从 `79466e96` 快进到 `6132e968fe4c067382813f350fe114e091c0e0f0`，发布快照 `s1cee4a3ba5dcbc6b149e3a12798a688a`，7 家公司、27 份 HTML，新增 QXO 的六个独立研究模块。展示文件与保留原件哈希、内网 gateway、健康和匿名鉴权检查通过，三个服务的实例/镜像/配置与交易 CLI 保持一致，研究库工作区干净。demo 和纯行业条目继续按范围排除；没有重启服务或执行公网登录浏览器验收。证据为 `.runtime/deployments/research-sync-20261120T072336Z-97ca7fdf.json`。

2026-11-26 发布结构化 AI 泡沫专题及软银模块：应用 Web 镜像 `sha256:7ebbf2d6e7aebc3179f33c2f880c76d3656dad517f53837850ac4bc71a43adf7`，gateway 镜像 `sha256:99a329de98383b75626747a59b5cb5f55105ee61e9989175be30065e9e0e54c4`，前端资源 `/assets/index-n-Y9oyRe.js`；交易 CLI 哈希保持 `c3c600b946256435b18c069df15543ad2d2a24466967b33cab24515a68f5f6e5`，worker、数据库和交易配置未变。研究库提交 `3747dfcb1e1a7bbacebc1975079165a898f43806`，快照 `s87f2f832a9cba0e689adf03950e62c04`，共 8 家公司、30 篇公司报告和 1 个结构化专题，32 个展示文件通过哈希检查。安装后的主题 API 经隔离测试鉴权实际返回软银 3 篇报告、CDS 501 bps 和情景余量 2.2993 万亿日元，完整专题报告路由为 200；匿名接口继续拒绝访问。证据为 `.runtime/deployments/research-sync-20261126T150915Z-bee40570.json`。初次应用发布在切换后因动态按钮文案不是打包资源中的连续字符串而记录复验失败，随后以静态页面标识、默认复验和实际主题 API 分别核验通过；未自动回退，也不把该记录冒充一次全绿发布。公网真实账号浏览器由用户本轮验收。随后按用户验收反馈将 AI 泡沫改为主导航独立 Tab，移除研究分类二级栏；仅更新 gateway 至 `sha256:dc816b624b76ac658e58a31f0c3764c30f413b9e0622b3952ce5a11873ce4fa3`，前端资源 `/assets/index-CIEXkroM.js`，Web、worker 和上述研究快照保持不变，部署记录为 `.runtime/deployments/research-20261126T163045Z-a0e0a81288e6-d627bcbd.deployed.json`。

路由验收纠偏：上述“独立 Tab”仅指顶部导航，**不代表页面 URL 独立**。该次验收时生产总览和模块仍分别是 `/research/ai-bubble`、`/research/ai-bubble/modules/softbank-group`，不符合用户确认的顶级页面要求。目标为 `/ai-bubble` 与 `/ai-bubble/modules/softbank-group`，旧路径只做保留查询和片段的客户端重定向，共享报告继续位于 `/research/reports/:reportId`，主题 API 不变。该迁移已按[研究方案第 0 节](../COMPANY_RESEARCH_HTML_PLAN.md#0-ai-泡沫两层信息架构2026-11-27-修订)完成并部署：gateway 镜像 `sha256:416612c6124db79a0827100af3b516dcca5fa2beb8a48678107ce3046fc18af1`，前端资源 `/assets/index-DEOdLRjK.js`，Web、worker、主题 API 和研究快照保持不变。完整浏览器回归 84 项通过、2 项既有跳过；线上新旧 URL 的网关响应及资源一致，客户端重定向由浏览器用例覆盖。部署记录为 `.runtime/deployments/research-20261126T165854Z-a0e0a81288e6-52e008f3.deployed.json`。

正文归属纠偏：此前“完整专题”进入 `/research/reports/ai-bubble-overview`，使用公司研究阅读页框架，不能因保留 `from=ai-bubble` 就视为归属正确。新规范要求专题正文使用 `/ai-bubble/reports/ai-bubble-overview`，软银公司报告继续使用 `/research/reports/softbank-group-*`；软银仅是泡沫专题的分析入口，两类正文的所有权、标题、返回和关联报告文案必须分开，底层阅读组件与 API 可以复用。该修订已按[研究方案第 0 节](../COMPANY_RESEARCH_HTML_PLAN.md#0-ai-泡沫两层信息架构2026-11-27-修订)完成并部署：gateway 镜像 `sha256:05c17eef23da30008bd7ea80cc7156a407bd8afcc8b69072218d366e9edbe0ca`，前端资源 `/assets/index-D9k7p6Hd.js`，Web、worker、主题 API 和研究快照未变。完整浏览器回归 86 项通过、2 项既有跳过；总览、软银泡沫详情、专题正文、旧专题地址及软银公司报告的网关响应与资源均已核验。部署记录为 `.runtime/deployments/research-20261126T173304Z-a0e0a81288e6-e7c48752.deployed.json`。

2026-11-27 完成两层结构：`/ai-bubble` 直接提供核心判断、风险链、关键观察、模块摘要与研究口径，`/ai-bubble/modules/softbank-group` 提供完整风险看板；专题预览、阅读器专题模式和 AI 泡沫旧路径兼容已删除。看板升级为 Schema 2，主题内容来自 `overview`，不再使用 `default_issuer_id`；公司报告详情 API 拒绝主题正文。stock-research 42 份报告检查无错误，后端 330 项、发布工具 31 项、前端完整单元测试与构建、浏览器 82 项均通过，2 项既有跳过；桌面和手机新版截图已核对。

2026-11-30 经用户授权同批部署 Web、gateway 和研究快照。Web 镜像为 `sha256:9eab020be233f4be76ebc0b141d76d5d623a97db9effd72d40f2f4debcb7fa48`，gateway 镜像为 `sha256:ad86152e27af945f1ca78a906c81a8d14d4891650e735f02147435421266a6fd`，前端资源为 `/assets/index-DVh3MxwE.js`；快照 `sa1aed1b799262fe4e410f8ee83a90649` 包含 8 家公司、30 篇公司报告、1 个结构化专题，32 个展示文件通过哈希检查。安装后的主题 API 实际返回 3 条关键观察、4 段风险链、软银 CDS 501 bps 和情景余量 2.2993 万亿日元；总览、软银看板及公司报告网关页面为 200，旧专题详情 API 为 404，匿名主题 API 为 401。worker、数据库、交易配置和交易 CLI 未变，未执行订单。应用证据为 `.runtime/deployments/research-20261130T031530Z-a0e0a81288e6-07257fe7.deployed.json`，快照及专项核验证据为 `research-local-20261130T031629Z-7d5f18a0.json` 与对应 `.verification.json`。

本次研究快照的来源是 stock-research 本地提交 `617d0612c01e97437f507f7083a1c4c1747f5c1a`。发布时 GitHub 无可用认证，经用户明确选择后使用本地干净提交构建并发布，未冒充标准上游同步；随后该提交变基为 `d49eb4b7f85cc1e757cb3a27b69debe45cb342d4` 并由用户完成推送，GitHub 实际远端与本地已核对一致。远端同时包含 QXO 和 SOP 更新，本轮未因此重新部署网站。公网命令行请求被 Cloudflare challenge 拦截，登录后的真实浏览器视觉与交互由用户验收。

2026-11-30 按 `sync-company-research` 标准流程再次同步：stock-research `main` 从 `d49eb4b7f85cc1e757cb3a27b69debe45cb342d4` 快进到 `7633ee1f2a9a0c00ae3aecb65a7fccb379c76e8d`，纳入 QXO 投资决策与估值基准更新。线上快照切换为 `se3f2fa86af6a9b3266b10aaf3542e680`，共 8 家公司、30 篇公司报告和 1 个结构化专题，32 个展示文件通过哈希检查。安装后的 QXO 估值报告和 AI 泡沫主题 API 均实际返回新快照，报告日期为 2026-11-30；健康、内网 gateway 和匿名接口 401 核验通过，Web、gateway、worker 及交易 CLI 保持不变，未重启服务。证据为 `.runtime/deployments/research-sync-20261130T040527Z-6cd00187.json`。公网登录后的浏览器视觉验收不在该工具范围内。

2026-12-01 可选调仓比例发布包含 Rust CLI 变更，未使用要求 CLI 不变的普通 `deploy --scope web`，而是按已授权的执行器升级流程单独核对候选并同时切换 Web、gateway。Web 镜像为 `sha256:8ad2fc2db811382fd21e8d3e02e3254588cd030289046f9488706d3f04716eee`，gateway 镜像为 `sha256:bb515e71623e0350dce3a8d227ee59c77b28daca1db1f07035f1807161b5e533`，CLI SHA-256 为 `3af08b0c56f66586484eee8c677295d357bc0f368f382cf0ce7032e1884c4e1c`，前端资源为 `/assets/index-CwrYgV4c.js`。切换前后运行中的执行请求均为 0；worker、数据库、Pair 配置和研究快照 `se3f2fa86af6a9b3266b10aaf3542e680` 未变。真实账户只读预览确认默认 MU:SNDK 为 0.8:1，可选 0.9:1 生效；两次预览均无 `request_id` 和 `action_id`，未创建执行请求或发送订单。证据与回退标签见 `.runtime/deployments/adjustment-ratios-20261201T161721Z-964c2aac.{before,applying,deployed}.json`。公网命令行检查受 Cloudflare 拦截/跳转，登录后的浏览器操作由用户验收。

2026-12-07 Spot–Perp 发布包含 Rust CLI 与 worker 变更，按已授权执行器升级流程同时切换 Web、gateway、worker，并启用四 Pair 配置。Web/worker 镜像为 `sha256:c2872bb0db421d14d90b06536936c4cca21f3d03141ef98017e01c227dabaeb5`，gateway 镜像为 `sha256:7417307ebce7c6e06a8f4f9c8f3f84ad13576f84731c5a6dcc1763378a47a9a0`，CLI SHA-256 为 `89f8fd23295adcd84b508b1e47d9ea4ca2b6cf01b862555936f4e869aeeb4298`，前端资源为 `/assets/index-BYERtILk.js`。配置 revision `b0c9a37d156868bb8be3a6b423d8061e9086b8addd0efa6cd628468dfd3ef318` 新增 `btc-mstr`，仅为 owner 1 绑定 `vinci`，未修改另一登录账号。线上 BTC/MSTR 与既有三个 Pair 的 account/positions/funding/ratio 均为 ok，真实只读预览为 UBTC buy、xyz:MSTR sell，request_id=null；切换前后执行中请求均为 0，未执行数据库迁移或订单。新 Pair 托管钱包未配置，MSTR 当前 isolated 10x，真实增仓前需另行手动调整。研究快照和运行环境/挂载未变。证据及回退标签见 `.runtime/deployments/spot-perp-20261207T104001Z-a8e9808e.{before,applying,switched,deployed}.json`。公网命令行受 Cloudflare 限制，登录后的浏览器由用户验收。

2026-12-07 后续盘口与成交对账修复仅更新 Web 和 worker，gateway、Pair 配置和账户绑定不变。新 Web/worker 镜像为 `sha256:fec95b76fe259e95465af32db370a57847bb5716a978f3b3796219986fa64094`，CLI SHA-256 为 `cb7638c3f3cf391183459f0a83898cb5f36d29eb4945d513434af23f0d74008c`。只读盘口遇到一次 `invalid type: null` 时等待 200ms 重试一次，不覆盖任何订单写请求；现货买入成交对账按官方 fills 汇总同 oid 数量并扣除基础资产手续费。Rust 全量 210 项通过、1 项既有 ignored。首次真实订单 request `735944b4-7243-4830-adc8-c5dfd1a3205d` 的两腿均有 action ID、cloid、oid 且全部成交；UBTC 官方手续费 `0.000007343 UBTC` 导致实际净余额为 `0.010482657`，经用户明确确认后，仅将数据库与本地回执改为 succeeded 并清除 active_execution，未发送或取消订单。修复与恢复证据见 `.runtime/deployments/spot-execution-reconcile-20261207T110841Z-413bc166.deployed.json`。

2026-12-07 官方 `entryNtl` 成本展示同时更新 Web、gateway 和 worker，Pair 配置与账户回执不变。Web/worker 镜像为 `sha256:5ebbe83ea4bdda77fbfa6d3d5c2eb224f62fb61246860f02116b6afe3892dd9d`，gateway 镜像为 `sha256:70e604833f3cdb52e9dc5ec59ace3a9e8975370da3de968e2c95cb2dfe2b25d5`，CLI SHA-256 为 `f628592cc512e079c41ddb53e15745d5bd67dfedc08a3fc548dfab274f7efc32`，前端资源为 `/assets/index-BE7Q1cXL.js`。平均成本按 `entryNtl / total`、未实现盈亏按 `total × mark_px − entryNtl` 计算，entryNtl 或价格不可用时继续保留 null。Rust 211 项、后端 347 项、Chromium 86 项通过，各 1/2 项既有忽略或跳过。线上真实 UBTC 平均成本 `47691.477456526527577884118502`、现货未实现盈亏和合计均已返回，positions 为 ok 且无诊断；未发送订单。证据见 `.runtime/deployments/spot-entry-notional-20261207T152053Z-2a0ed5c4.deployed.json`。

## 临时文件与提交

Git 分块提交使用 `git add -p` 或明确文件列表，并检查 `git diff --cached`。不再生成单次提交脚本或暂存补丁文件。

一次性探测尽量内联执行；需要文件时使用 `TemporaryDirectory` 或 `finally` 自动清理。部署证据保留在 `.runtime/deployments/`，正式验收说明保留在 `docs/`。清理仅针对本任务确认归属、没有运行引用的具体路径，不按 `/tmp` 前缀批量删除。

历史部署和验收记录见 [公司研究页面部署记录](COMPANY_RESEARCH_2026_11_17.md)。
