import { History } from 'lucide-react';

import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type ChangeKind = '新功能' | '体验优化' | '安全';

interface Change {
  kind: ChangeKind;
  text: string;
}

interface Release {
  date: string;
  title: string;
  description: string;
  changes: Change[];
}

const releases: Release[] = [
  {
    date: '2026-12-22',
    title: '混合 Pair 按资产类别提交',
    description: '修复 BTC 现货与 MSTR 永续同批提交被交易所整批拒绝的问题。',
    changes: [
      { kind: '安全', text: '同类资产仍使用批量 IOC；Spot–Perp 分批提交，前一批拒单、部分成交或结果未知时停止后续发送。' },
      { kind: '体验优化', text: '批量预检只返回一个错误时，逐腿展示交易所原始拒单原因，不再误报响应格式无法识别。' },
    ],
  },
  {
    date: '2026-12-16',
    title: '调仓检查流程简化',
    description: '去除页面预检阻塞和重复读取，让临时查询故障不再锁死调仓入口。',
    changes: [
      { kind: '体验优化', text: '下单前检查改为打开弹窗或手动点击时读取，不再自动轮询；失败时显示具体原因，预览和下单按钮保持可用。' },
      { kind: '体验优化', text: '托管执行只在发送前做一次保证金和杠杆校验，不再逐腿重复检查；失败时明确标记未发送，可按最新仓位重新预览。' },
    ],
  },
  {
    date: '2026-12-15',
    title: '两腿同批提交与失败恢复',
    description: '默认滑点调整为 0.10%，托管调仓同批提交，并为未完成调仓提供明确处理流程。',
    changes: [
      { kind: '体验优化', text: '默认最大滑点由 0.05% 调整为 0.10%，仍可手动选择 0.02%–0.50%。' },
      { kind: '安全', text: '托管调仓先复核两腿完整深度，任一腿失败则零发送；全部通过后同一批量 IOC 提交并逐腿核对。同批提交不代表原子成交。' },
      { kind: '体验优化', text: '未完成调仓只需点击“继续调仓”，即按最新仓位生成新预览；关闭弹窗或刷新页面后仍保留处理入口，后续成功调仓才清除恢复状态。' },
      { kind: '安全', text: '结果未知时系统自动核对实际订单和成交，成功后直接生成新预览；原请求绝不重放，仍有未终结挂单时保持安全限制。' },
      { kind: '体验优化', text: '恢复统一为一个自动流程，不再要求用户选择未发送、拒单或普通超时；数据库与执行器回执同步结案并自动修复历史不一致。' },
      { kind: '体验优化', text: '只读预览遇到瞬时 5xx 自动重试一次，并展示执行器的具体错误；真实执行不自动重试。' },
    ],
  },
  {
    date: '2026-12-09',
    title: '基金敞口与共享市场保护',
    description: '总览新增跨 Pair 基金净敞口，并在策略分账上线前阻止同一账户复用实际仓位。',
    changes: [
      { kind: '新功能', text: '基金敞口按标的展示净数量、净名义和总名义；原生 BTC 永续与 UBTC 现货按 BTC 等值合并，同时保留市场、账户和 Pair 来源。' },
      { kind: '新功能', text: '同一实际仓位跨 Pair 去重，不同账户不去重；仓位或价格缺失时对应名义保持未知，不按零处理。' },
      { kind: '安全', text: '同一账户的多个 Pair 在策略分账尚未启用前不能复用同一交易仓位；固定配置、动态账户和直接 CLI 均有保护，不同账户不受影响。' },
      { kind: '安全', text: '基金汇总只读，不创建调仓请求；合并经济敞口不代表交易所仓位、保证金或强平风险合并。' },
    ],
  },
  {
    date: '2026-12-07',
    title: 'BTC 现货 × MSTR 永续 Pair',
    description: '新增 Spot–Perp 混合 Pair，让 BTC 现货多头与现有 BTC 永续仓位在同一账户中分开管理。',
    changes: [
      { kind: '新功能', text: 'BTC / MSTR 使用 UBTC/USDC 现货多头和 xyz:MSTR 永续空头，展示现货总量、可用数量、市值、永续保证金、资金费和比价。' },
      { kind: '新功能', text: '混合 Pair 支持目标比例、盘口深度和托管调仓；现货买入核对 USDC 可用余额，不自动从永续账户划转。' },
      { kind: '安全', text: '现货与 BTC 永续按 token、市场类型和资产 ID 隔离；现货卖出不误用 reduce-only，永续杠杆和保证金操作不接受现货腿。' },
      { kind: '安全', text: '现货成本与未实现盈亏按官方 entryNtl 和标记价计算，entryNtl 缺失时不把合计盈亏写成 0；基于该合计的 Pair 止盈止损仍需独立验收。' },
    ],
  },
  {
    date: '2026-12-01',
    title: '调仓目标比例可选',
    description: '普通两腿调仓可选择目标名义比例，同时保留 Pair 默认配置。',
    changes: [
      { kind: '新功能', text: '调整两腿仓位时可选 1:1、0.9:1 或 0.8:1；MU / SNDK 默认仍为 MU:SNDK = 0.8:1，修改比例后需重新预览。' },
      { kind: '安全', text: '本次比例贯穿预览、执行结果身份校验和托管请求幂等校验；不会改写 Pair 配置，阈值再平衡仍使用固定权重。' },
    ],
  },
  {
    date: '2026-11-27',
    title: 'AI 泡沫总览与风险看板简化',
    description: '总览直接呈现完整研究，软银模块一步进入完整风险看板。',
    changes: [
      { kind: '体验优化', text: '移除专题预览、重复阅读入口和 AI 泡沫旧路径兼容，只保留总览与模块风险看板两层页面。' },
      { kind: '体验优化', text: '总览新增核心判断、风险传导链、关键观察、研究口径与来源；CDS 和资金情景等详细数据集中在软银风险看板。' },
    ],
  },
  {
    date: '2026-11-26',
    title: 'AI 泡沫专题与软银风险模块',
    description: '新增结构化专题研究入口，首个模块跟踪软银信用风险。',
    changes: [
      { kind: '新功能', text: '主导航新增 AI 泡沫独立页面，展示风险传导链、关键指标、资金余量情景和需要确认的下一步。' },
      { kind: '新功能', text: '首个软银模块整合 CDS 观察、融资与偿付压力信息，并可进入完整 HTML 报告核对证据和来源。' },
    ],
  },
  {
    date: '2026-11-25',
    title: '非对称 Pair 与调仓阻塞恢复',
    description: '新增 MU / SNDK 目标权重，并恢复网关及未发送调仓的处理流程。',
    changes: [
      { kind: '新功能', text: '新增 MU / SNDK Pair，展示现有两腿仓位、资金费和比例。' },
      { kind: '新功能', text: '支持按腿设置目标名义权重；MU / SNDK 已设为 0.8:1，即 SNDK:MU = 1:0.8，调仓、比例偏离和再平衡统一采用该目标。' },
      { kind: '体验优化', text: '网关动态解析 Web 地址，避免 Web 重建后继续请求旧地址，引起认证或页面服务异常。' },
      { kind: '体验优化', text: '确认两腿均未发送且没有执行回执的调仓可解除阻塞并重新预览；已有订单标识或回执的记录仍需人工核对，防止重复下单。' },
    ],
  },
  {
    date: '2026-11-20',
    title: '账户权益与研究阅读完善',
    description: '修复统一账户权益展示，并简化调仓签名和研究阅读体验。',
    changes: [
      { kind: '体验优化', text: 'Unified / Portfolio 模式恢复读取账户级总权益，比价和 30MA 统一使用五位有效数字。' },
      { kind: '体验优化', text: '调仓弹窗统一使用托管 API Wallet，不再展示本地私钥或扩展钱包签名入口。' },
      { kind: '体验优化', text: '修复独立研究页面的模块导航，并同步更新公司研究快照。' },
    ],
  },
  {
    date: '2026-11-19',
    title: '滑点上限与盘口深度保护',
    description: '加强调仓价格保护，避免可见盘口深度不足时直接下单。',
    changes: [
      { kind: '新功能', text: '最大滑点默认 5 bps，可在 1–50 bps 之间调整，并按 IOC 保护价核对盘口可用数量。' },
      { kind: '安全', text: '每腿签名和发送前重新读取盘口并更新保护价；价格或深度不满足条件时停止执行。' },
    ],
  },
  {
    date: '2026-11-18',
    title: '关注股行情独立更新',
    description: '行情采集与资讯采集解耦，关注后可以更快看到日线数据。',
    changes: [
      { kind: '新功能', text: '关注股日线可独立按小时更新，新关注优先回补，不再依赖资讯采集开关。' },
      { kind: '体验优化', text: '展示待采集、更新中、成功和失败状态，并按账号隔离关注列表。' },
    ],
  },
  {
    date: '2026-11-17',
    title: '公司研究 HTML 阅读',
    description: '上线公司研究列表和正文阅读，优化公网展示与报告切换。',
    changes: [
      { kind: '新功能', text: '新增公司研究列表及鉴权 HTML 阅读，保留报告样式、图片和章节链接。' },
      { kind: '体验优化', text: '每家公司只保留一个紧凑入口，同公司的其他报告可在阅读页切换。' },
      { kind: '体验优化', text: '支持在新标签页独立阅读，并修复公网安全策略导致正文无法显示的问题。' },
    ],
  },
  {
    date: '2026-11-14',
    title: '逐仓保证金补足',
    description: '为逐仓仓位增加人工确认的保证金补足流程。',
    changes: [
      { kind: '新功能', text: '逐仓保证金低于名义价值 80% 时显示当前比例和所需补足金额，可通过托管或浏览器 API Wallet 人工确认补足。' },
      { kind: '安全', text: '签名前后及执行后核对实际仓位和保证金，不会自动追加保证金。' },
    ],
  },
  {
    date: '2026-11-12',
    title: 'Pair 风控与下单前检查',
    description: '补充整体止盈止损、杠杆管理和共享钱包的账户边界。',
    changes: [
      { kind: '新功能', text: '新增 Pair 整体浮盈亏止盈止损监控；触发后由用户重新预览并人工确认平仓，不会自动下单。' },
      { kind: '新功能', text: '新增阈值再平衡人工版：连续两次偏离后仅生成候选腿预览，支持人工确认、风险退出优先和执行后冷却。' },
      { kind: '新功能', text: '新增逐合约杠杆和 Cross / isolated 调整；增仓前检查最高 3x，并在签名与发送前重复核对。' },
      { kind: '体验优化', text: '小于 10 USD 的单腿差额会提示并跳过，不再阻塞另一腿；杠杆修改后自动刷新检查并要求重新预览。' },
      { kind: '体验优化', text: '每腿发送前刷新盘口并更新托管订单保护价；浏览器订单价格变化时要求重新签名，未执行的腿明确显示“未发送”。' },
      { kind: '安全', text: '同一交易账户可跨 pair 共用托管 API Wallet，并通过共享写锁串行化写入；跨交易账户复用仍被禁止。' },
    ],
  },
  {
    date: '2026-11-11',
    title: '调仓过程与结果更清晰',
    description: '补充调仓时的实时价格依据和成交后的滑点信息。',
    changes: [
      { kind: '新功能', text: '新增网站更新日志页面，集中查看已经上线的功能改动。' },
      { kind: '新功能', text: '调仓弹窗每 5 秒更新两腿盘口，展示买一、卖一和中间价；盘口变化后必须重新预览。' },
      { kind: '体验优化', text: '调仓结果和交易历史展示每腿成交均价、滑点百分比与滑点金额，并标明是否有利。' },
    ],
  },
  {
    date: '2026-11-04',
    title: '目标仓位调整与托管 API Wallet',
    description: '支持按每腿目标名义调整 Hyperliquid pair 仓位。',
    changes: [
      { kind: '新功能', text: '根据实际仓位和目标名义预览两腿差额，展示交易方向、数量与 IOC 保护价。' },
      { kind: '新功能', text: '支持浏览器 API Wallet 逐腿签名，也支持添加托管 API Wallet 执行已确认的调仓。' },
      { kind: '新功能', text: '新增调仓使用说明和交易历史，保留每腿订单、成交状态与最终仓位。' },
      { kind: '安全', text: '托管私钥经浏览器和服务端双重加密保存；执行前后核对授权、仓位和签名账户，异常结果禁止直接重试。' },
    ],
  },
];

const badgeVariant: Record<ChangeKind, 'default' | 'secondary' | 'outline'> = {
  新功能: 'default',
  体验优化: 'secondary',
  安全: 'outline',
};

export function ChangelogPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={History}
        title="更新日志"
        description="按日期记录网站已经上线的功能、体验与安全改动，最新更新排在前面。"
      />

      <div className="space-y-4">
        {releases.map((release) => (
          <Card key={release.date} aria-labelledby={`release-${release.date}`}>
            <CardHeader>
              <time dateTime={release.date} className="text-xs font-medium text-muted-foreground">{release.date}</time>
              <CardTitle id={`release-${release.date}`} className="text-base">{release.title}</CardTitle>
              <CardDescription>{release.description}</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-3">
                {release.changes.map((change) => (
                  <li key={change.text} className="flex items-start gap-3 text-sm leading-relaxed">
                    <Badge variant={badgeVariant[change.kind]} className="mt-0.5 shrink-0">{change.kind}</Badge>
                    <span>{change.text}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
