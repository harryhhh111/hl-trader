use std::fs::{self, OpenOptions};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use alloy::dyn_abi::TypedData;
use hypersdk::Address;
use hypersdk::hypercore::api::{Action, ActionRequest};
use hypersdk::hypercore::{Chain, Cloid, PrivateKeySigner, Signature};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::dashboard::config::{self, DashboardPair};
use crate::execution_price::{self, DepthCheck};
use crate::hyperliquid::{
    AccountView, Adapter, AdapterError, BboView, FillView, OrderIntent, PlaceOutcome, TradeMarket,
    cloid_hex, parse_cloid,
};
use crate::pair::{self, LegResult};
use crate::write_lock::WriteLock;

#[derive(Debug, thiserror::Error)]
pub enum AdjustError {
    #[error(transparent)]
    Adapter(#[from] AdapterError),
    #[error("操作被拒绝: {0}")]
    Refused(String),
    #[error("调仓结果待核对: {0}")]
    Unresolved(String),
    #[error("本地调仓状态错误: {0}")]
    State(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdjustmentStatus {
    Preview,
    Prepared,
    Executing,
    Succeeded,
    Incomplete,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdjustmentLegStatus {
    NotRequired,
    Prepared,
    NotSent,
    Pending,
    Filled,
    PartiallyFilled,
    Rejected,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SigningRequest {
    pub leg_index: usize,
    pub nonce: u64,
    pub typed_data: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdjustmentLeg {
    pub coin: String,
    #[serde(default = "perp_market_type")]
    pub market_type: String,
    #[serde(default)]
    pub asset: usize,
    #[serde(default)]
    pub nonce: Option<u64>,
    pub position_side: String,
    pub current_size: Decimal,
    pub current_notional: Decimal,
    pub mid_px: Decimal,
    pub target_size: Decimal,
    pub estimated_target_notional: Decimal,
    pub action: String,
    pub order_qty: Decimal,
    pub protect_px: Decimal,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<DepthCheck>,
    pub reduce_only: bool,
    #[serde(default)]
    pub reduces_position: bool,
    pub cloid: Option<String>,
    pub status: AdjustmentLegStatus,
    pub confirmed_qty: Decimal,
    pub avg_px: Option<Decimal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slippage_pct: Option<Decimal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slippage_usd: Option<Decimal>,
    pub oid: Option<u64>,
    pub result: Option<String>,
    pub final_size: Option<Decimal>,
    pub final_notional: Option<Decimal>,
}

fn perp_market_type() -> String {
    "perp".into()
}

impl AdjustmentLeg {
    pub fn reduces_exposure(&self) -> bool {
        self.reduces_position || self.reduce_only
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdjustmentReport {
    pub schema_version: u8,
    pub status: AdjustmentStatus,
    pub action_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub pair_id: String,
    pub network: String,
    pub config_revision: String,
    pub account_address: String,
    pub target_notional: Decimal,
    #[serde(default = "config::default_target_leg_weights")]
    pub target_leg_weights: [Decimal; 2],
    #[serde(default)]
    pub max_slippage_bps: u32,
    #[serde(default = "default_leg_indices")]
    pub leg_indices: Vec<usize>,
    pub created_at: String,
    pub legs: Vec<AdjustmentLeg>,
    pub diagnostics: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_signer: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub signing_requests: Vec<SigningRequest>,
}

fn default_leg_indices() -> Vec<usize> {
    vec![0, 1]
}

fn selected_leg_indices(request: &AdjustRequest<'_>) -> Vec<usize> {
    request
        .leg_indices
        .iter()
        .enumerate()
        .filter_map(|(index, selected)| selected.then_some(index))
        .collect()
}

pub struct AdjustRequest<'a> {
    pub pair: &'a DashboardPair,
    pub config_path: &'a Path,
    pub config_revision: &'a str,
    pub account: Address,
    pub target_notional: Decimal,
    pub max_notional: Decimal,
    pub max_slippage_bps: u32,
    pub leg_indices: [bool; 2],
    pub state_dir: &'a Path,
    pub request_id: Option<&'a str>,
}

struct AdjustStore {
    dir: PathBuf,
}

impl AdjustStore {
    fn new(base: &Path, pair_id: &str, account: Address) -> Self {
        Self {
            dir: base.join(pair_id).join(format!("{account}").to_lowercase()),
        }
    }

    fn state_path(&self) -> PathBuf {
        self.dir.join("adjust-state.json")
    }

    fn acquire(&self) -> Result<WriteLock, AdjustError> {
        fs::create_dir_all(&self.dir).map_err(|e| AdjustError::State(e.to_string()))?;
        let mut permissions = fs::metadata(&self.dir)
            .map_err(|e| AdjustError::State(e.to_string()))?
            .permissions();
        permissions.set_mode(0o700);
        fs::set_permissions(&self.dir, permissions)
            .map_err(|e| AdjustError::State(e.to_string()))?;
        WriteLock::at(&self.dir.join("adjust.lock")).map_err(AdjustError::State)
    }

    fn load(&self) -> Result<Option<AdjustmentReport>, AdjustError> {
        let path = self.state_path();
        if !path.exists() {
            return Ok(None);
        }
        let text = fs::read_to_string(path).map_err(|e| AdjustError::State(e.to_string()))?;
        serde_json::from_str(&text)
            .map(Some)
            .map_err(|e| AdjustError::State(format!("解析调仓回执失败: {e}")))
    }

    fn save(&self, report: &AdjustmentReport) -> Result<(), AdjustError> {
        fs::create_dir_all(&self.dir).map_err(|e| AdjustError::State(e.to_string()))?;
        let json =
            serde_json::to_string_pretty(report).map_err(|e| AdjustError::State(e.to_string()))?;
        let temporary = self
            .dir
            .join(format!("adjust-state.tmp.{}", std::process::id()));
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)
            .map_err(|e| AdjustError::State(format!("写入调仓回执失败: {e}")))?;
        use std::io::Write as _;
        file.write_all(json.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| AdjustError::State(format!("保存调仓回执失败: {e}")))?;
        fs::rename(&temporary, self.state_path()).map_err(|e| AdjustError::State(e.to_string()))?;
        fs::File::open(&self.dir)
            .and_then(|dir| dir.sync_all())
            .map_err(|e| AdjustError::State(format!("同步调仓回执目录失败: {e}")))
    }

    fn archive(&self) -> Result<(), AdjustError> {
        let Some(report) = self.load()? else {
            return Ok(());
        };
        let action_id = report
            .action_id
            .ok_or_else(|| AdjustError::State("旧调仓回执缺少 action_id".into()))?;
        let source = self.state_path();
        let target = self
            .dir
            .join(format!("adjust-{action_id}-{:?}.json", report.status).to_lowercase());
        let bytes = fs::read(&source).map_err(|e| AdjustError::State(e.to_string()))?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&target)
            .map_err(|e| AdjustError::State(format!("归档旧调仓回执失败: {e}")))?;
        use std::io::Write as _;
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| AdjustError::State(format!("保存归档回执失败: {e}")))?;
        fs::File::open(&self.dir)
            .and_then(|dir| dir.sync_all())
            .map_err(|e| AdjustError::State(e.to_string()))
    }
}

pub(crate) fn now_utc() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub(crate) fn new_cloid() -> Result<Cloid, AdjustError> {
    pair::gen_cloid().map_err(|e| AdjustError::State(e.to_string()))
}

pub(crate) fn signed_position(account: &AccountView, coin: &str) -> Decimal {
    account
        .positions
        .iter()
        .find(|position| position.coin == coin)
        .map(|position| position.size)
        .unwrap_or(Decimal::ZERO)
}

fn mid(book: &BboView, coin: &str) -> Result<Decimal, AdjustError> {
    match (book.bid, book.ask) {
        (Some(bid), Some(ask)) if bid > Decimal::ZERO && ask >= bid => {
            Ok((bid + ask) / Decimal::TWO)
        }
        _ => Err(AdjustError::Refused(format!("{coin} 盘口不完整或价格非法"))),
    }
}

fn fill_slippage(mid_px: Decimal, avg_px: Decimal, qty: Decimal, buy: bool) -> (Decimal, Decimal) {
    let signed = if buy {
        avg_px - mid_px
    } else {
        mid_px - avg_px
    };
    (signed / mid_px * Decimal::from(100), signed * qty)
}

async fn spot_fills_for_report(
    adapter: &Adapter,
    account: hypersdk::Address,
    report: &AdjustmentReport,
) -> Result<Vec<FillView>, AdjustError> {
    if !report
        .legs
        .iter()
        .any(|leg| leg.market_type == "spot" && leg.confirmed_qty > Decimal::ZERO)
    {
        return Ok(Vec::new());
    }
    let created = chrono::DateTime::parse_from_rfc3339(&report.created_at)
        .map_err(|error| AdjustError::State(format!("调仓时间无法解析: {error}")))?
        .timestamp_millis()
        .max(0) as u64;
    adapter
        .user_fills_since(account, created.saturating_sub(1000))
        .await
        .map_err(AdjustError::from)
}

fn expected_after_fill(
    leg: &AdjustmentLeg,
    start: Decimal,
    fills: &[FillView],
) -> Result<(Decimal, Decimal), String> {
    let signed_fill = if leg.action == "buy" {
        leg.confirmed_qty
    } else if leg.action == "sell" {
        -leg.confirmed_qty
    } else {
        Decimal::ZERO
    };
    if leg.market_type != "spot" || leg.confirmed_qty.is_zero() {
        return Ok((start + signed_fill, Decimal::ZERO));
    }
    let oid = leg
        .oid
        .ok_or_else(|| format!("{} 缺少现货成交订单 ID", leg.coin))?;
    let matching: Vec<&FillView> = fills.iter().filter(|fill| fill.oid == oid).collect();
    if matching.is_empty() {
        return Err(format!("{} 的官方成交记录缺失", leg.coin));
    }
    if matching
        .iter()
        .any(|fill| fill.buy != (leg.action == "buy"))
    {
        return Err(format!("{} 的官方成交方向不一致", leg.coin));
    }
    let filled_qty: Decimal = matching.iter().map(|fill| fill.sz).sum();
    if filled_qty != leg.confirmed_qty {
        return Err(format!(
            "{} 官方成交数量 {filled_qty} 与订单确认数量 {} 不一致",
            leg.coin, leg.confirmed_qty
        ));
    }
    let base_fee: Decimal = matching
        .iter()
        .filter(|fill| fill.fee_token == leg.coin)
        .map(|fill| fill.fee)
        .sum();
    if leg.action == "sell" && base_fee > Decimal::ZERO {
        return Err(format!(
            "{} 现货卖出收取基础资产手续费，需人工核对余额变化",
            leg.coin
        ));
    }
    let net_fill = signed_fill
        - if leg.action == "buy" {
            base_fee
        } else {
            Decimal::ZERO
        };
    Ok((start + net_fill, base_fee))
}

async fn reconcile_report_positions(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    report: &mut AdjustmentReport,
    start_positions: [Decimal; 2],
    actual: &AccountView,
) -> Result<(), String> {
    let fills = spot_fills_for_report(adapter, request.account, report)
        .await
        .map_err(|error| format!("成交后无法读取现货手续费记录: {error}"))?;
    for (index, start) in start_positions.iter().enumerate() {
        let leg = &mut report.legs[index];
        let (expected, base_fee) = expected_after_fill(leg, *start, &fills)?;
        let actual_size = signed_position(actual, &leg.coin);
        if actual_size != expected {
            return Err(format!(
                "{} 实际持仓 {actual_size} 与已确认动作推导值 {expected} 不一致",
                leg.coin
            ));
        }
        if base_fee > Decimal::ZERO {
            report.diagnostics.push(format!(
                "{} 现货买入已按官方成交记录扣除基础资产手续费 {base_fee}",
                leg.coin
            ));
        }
        leg.final_size = Some(actual_size.abs());
        leg.final_notional = Some(actual_size.abs() * leg.mid_px);
    }
    Ok(())
}

const QUOTE_METADATA_CACHE_TTL_SECONDS: u64 = 300;
const QUOTE_METADATA_CACHE_SCHEMA_VERSION: u8 = 1;

#[derive(Clone, Serialize, Deserialize)]
struct CachedQuoteLeg {
    leg: config::PairLeg,
    book_coin: String,
}

#[derive(Serialize, Deserialize)]
struct CachedQuoteMarkets {
    schema_version: u8,
    network: String,
    pair_id: String,
    config_revision: String,
    expires_at_epoch_s: u64,
    legs: [CachedQuoteLeg; 2],
}

fn quote_metadata_cache_path(
    directory: &Path,
    pair: &DashboardPair,
    config_revision: &str,
) -> PathBuf {
    directory.join(format!(
        "{}-{}-{config_revision}.json",
        pair.descriptor.network.label(),
        pair.descriptor.id
    ))
}

fn quote_cache_legs_match(pair: &DashboardPair, cached: &[CachedQuoteLeg; 2]) -> bool {
    pair.descriptor
        .resolved_legs()
        .iter()
        .zip(cached.iter())
        .all(|(expected, cached)| {
            cached.leg == *expected
                && match expected.kind {
                    config::LegKind::Perp => cached.book_coin == expected.coin,
                    config::LegKind::Spot => {
                        cached.book_coin.strip_prefix('@').is_some_and(|index| {
                            !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())
                        })
                    }
                }
        })
}

fn load_cached_quote_book_coins(
    directory: &Path,
    pair: &DashboardPair,
    config_revision: &str,
) -> Option<[String; 2]> {
    let text =
        fs::read_to_string(quote_metadata_cache_path(directory, pair, config_revision)).ok()?;
    let cached: CachedQuoteMarkets = serde_json::from_str(&text).ok()?;
    let now = crate::hyperliquid::now_epoch_ms().ok()? / 1000;
    if cached.schema_version != QUOTE_METADATA_CACHE_SCHEMA_VERSION
        || cached.network != pair.descriptor.network.label()
        || cached.pair_id != pair.descriptor.id
        || cached.config_revision != config_revision
        || cached.expires_at_epoch_s <= now
        || !quote_cache_legs_match(pair, &cached.legs)
    {
        return None;
    }
    Some(cached.legs.map(|leg| leg.book_coin))
}

fn save_cached_quote_markets(
    directory: &Path,
    pair: &DashboardPair,
    config_revision: &str,
    legs: &[CachedQuoteLeg; 2],
) {
    let path = quote_metadata_cache_path(directory, pair, config_revision);
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let result = (|| -> Result<(), Box<dyn std::error::Error>> {
        fs::create_dir_all(directory)?;
        let cached = CachedQuoteMarkets {
            schema_version: QUOTE_METADATA_CACHE_SCHEMA_VERSION,
            network: pair.descriptor.network.label().into(),
            pair_id: pair.descriptor.id.clone(),
            config_revision: config_revision.into(),
            expires_at_epoch_s: crate::hyperliquid::now_epoch_ms()? / 1000
                + QUOTE_METADATA_CACHE_TTL_SECONDS,
            legs: legs.clone(),
        };
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        use std::io::Write as _;
        file.write_all(serde_json::to_string(&cached)?.as_bytes())?;
        drop(file);
        fs::rename(&temporary, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
}

async fn quote_book_coins(
    adapter: &Adapter,
    pair: &DashboardPair,
    config_revision: &str,
    cache_directory: Option<&Path>,
) -> Result<[String; 2], AdjustError> {
    if let Some(directory) = cache_directory
        && let Some(coins) = load_cached_quote_book_coins(directory, pair, config_revision)
    {
        return Ok(coins);
    }
    let markets = adapter.trade_markets(&pair.descriptor).await?;
    let configured = pair.descriptor.resolved_legs();
    let legs = [
        CachedQuoteLeg {
            leg: configured[0].clone(),
            book_coin: markets[0].api_coin().into(),
        },
        CachedQuoteLeg {
            leg: configured[1].clone(),
            book_coin: markets[1].api_coin().into(),
        },
    ];
    if let Some(directory) = cache_directory {
        save_cached_quote_markets(directory, pair, config_revision, &legs);
    }
    Ok([legs[0].book_coin.clone(), legs[1].book_coin.clone()])
}

#[derive(Debug, Serialize)]
pub struct AdjustmentQuoteLeg {
    pub coin: String,
    pub bid: Decimal,
    pub ask: Decimal,
    pub mid: Decimal,
    pub book_time: String,
}

#[derive(Debug, Serialize)]
pub struct AdjustmentQuote {
    pub schema_version: u8,
    pub pair_id: String,
    pub network: String,
    pub config_revision: String,
    pub queried_at: String,
    pub legs: Vec<AdjustmentQuoteLeg>,
}

fn is_transient_null_response(error: &AdjustError) -> bool {
    matches!(
        error,
        AdjustError::Adapter(AdapterError::BadResponse(message))
            if message.contains("invalid type: null")
    )
}

async fn with_null_response_retry<T, F, Fut>(mut operation: F) -> Result<T, AdjustError>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, AdjustError>>,
{
    let first = operation().await;
    if first.as_ref().is_err_and(is_transient_null_response) {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        return operation().await;
    }
    first
}

pub async fn collect_adjustment_quote(
    adapter: &Adapter,
    pair: &DashboardPair,
    config_path: &Path,
    config_revision: &str,
    metadata_cache_directory: Option<&Path>,
) -> Result<AdjustmentQuote, AdjustError> {
    with_null_response_retry(|| {
        collect_adjustment_quote_once(
            adapter,
            pair,
            config_path,
            config_revision,
            metadata_cache_directory,
        )
    })
    .await
}

async fn collect_adjustment_quote_once(
    adapter: &Adapter,
    pair: &DashboardPair,
    config_path: &Path,
    config_revision: &str,
    metadata_cache_directory: Option<&Path>,
) -> Result<AdjustmentQuote, AdjustError> {
    let mut legs = Vec::with_capacity(2);
    let book_coins =
        quote_book_coins(adapter, pair, config_revision, metadata_cache_directory).await?;
    for (coin, book_coin) in pair.descriptor.coins.iter().zip(book_coins.iter()) {
        let book = adapter.bbo(book_coin).await?;
        let mid = mid(&book, coin)?;
        let book_time = chrono::DateTime::from_timestamp_millis(book.time_ms as i64)
            .ok_or_else(|| AdjustError::Refused(format!("{coin} 盘口时间非法")))?
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        legs.push(AdjustmentQuoteLeg {
            coin: coin.clone(),
            bid: book.bid.expect("mid checked bid"),
            ask: book.ask.expect("mid checked ask"),
            mid,
            book_time,
        });
    }
    let current =
        config::revision_at(config_path).map_err(|error| AdjustError::State(error.to_string()))?;
    if current != config_revision {
        return Err(AdjustError::Refused(
            "pair 配置已变化，请重新读取盘口".into(),
        ));
    }
    Ok(AdjustmentQuote {
        schema_version: 1,
        pair_id: pair.descriptor.id.clone(),
        network: pair.descriptor.network.label().into(),
        config_revision: config_revision.into(),
        queried_at: now_utc(),
        legs,
    })
}

fn check_prior(store: &AdjustStore, request: &AdjustRequest<'_>) -> Result<(), AdjustError> {
    let Some(prior) = store.load()? else {
        return Ok(());
    };
    if prior.pair_id != request.pair.descriptor.id
        || prior.account_address != format!("{}", request.account).to_lowercase()
    {
        return Err(AdjustError::Unresolved(
            "已有回执的 pair 或账户身份与当前请求不一致".into(),
        ));
    }
    let awaiting_browser_signatures = prior.status == AdjustmentStatus::Prepared
        && prior.expected_signer.is_some()
        && prior.legs.iter().all(|leg| {
            matches!(
                leg.status,
                AdjustmentLegStatus::Prepared | AdjustmentLegStatus::NotRequired
            )
        });
    let unresolved = !awaiting_browser_signatures
        && (matches!(
            prior.status,
            AdjustmentStatus::Prepared | AdjustmentStatus::Executing | AdjustmentStatus::Unknown
        ) || prior.legs.iter().any(|leg| {
            matches!(
                leg.status,
                AdjustmentLegStatus::Pending | AdjustmentLegStatus::Unknown
            )
        }));
    if unresolved && prior.config_revision != request.config_revision {
        return Err(AdjustError::Unresolved(
            "未核清动作的配置版本已变化，禁止根据新配置继续写入".into(),
        ));
    }
    if unresolved {
        return Err(AdjustError::Unresolved(format!(
            "动作 {} 的结果尚未核清，禁止再次提交；请先按回执中的 cloid 和交易所持仓人工核对",
            prior.action_id.unwrap_or_else(|| "unknown".into())
        )));
    }
    Ok(())
}

struct Plan {
    report: AdjustmentReport,
    markets: [TradeMarket; 2],
    start_positions: [Decimal; 2],
}

async fn build_plan(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    action_id: Option<String>,
) -> Result<Plan, AdjustError> {
    with_null_response_retry(|| build_plan_once(adapter, request, action_id.clone())).await
}

async fn build_plan_once(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    action_id: Option<String>,
) -> Result<Plan, AdjustError> {
    if !(1..=execution_price::MAX_SLIPPAGE_BPS).contains(&request.max_slippage_bps) {
        return Err(AdjustError::Refused("最大滑点必须为 1–50 个基点".into()));
    }
    if request.max_notional <= Decimal::ZERO {
        return Err(AdjustError::Refused("每腿名义上限必须为正数".into()));
    }
    if !request.leg_indices.contains(&true) {
        return Err(AdjustError::Refused("至少选择一条调仓腿".into()));
    }
    if request.target_notional < Decimal::ZERO || request.target_notional > request.max_notional {
        return Err(AdjustError::Refused(format!(
            "基准目标名义必须在 0 到 {} USD 之间",
            request.max_notional
        )));
    }
    let descriptor = &request.pair.descriptor;
    let target_notionals = descriptor
        .target_leg_weights
        .map(|weight| request.target_notional * weight);
    let markets = adapter.trade_markets(descriptor).await?;
    let account = adapter.pair_account(request.account, descriptor).await?;
    let coins = &descriptor.coins;
    if account.open_orders.iter().any(|order| {
        markets
            .iter()
            .any(|market| market.matches_order_coin(&order.coin))
    }) {
        return Err(AdjustError::Refused(
            "当前账户在目标两腿仍有挂单，请先处理挂单再调仓".into(),
        ));
    }
    let start_positions = [
        signed_position(&account, &coins[0]),
        signed_position(&account, &coins[1]),
    ];
    if start_positions[0] < Decimal::ZERO || start_positions[1] > Decimal::ZERO {
        return Err(AdjustError::Refused(format!(
            "现有方向不符合 {} 多 / {} 空，拒绝反向或改向交易",
            coins[0], coins[1]
        )));
    }
    if markets.iter().any(TradeMarket::delisted) {
        return Err(AdjustError::Refused("目标市场已退市，拒绝调仓".into()));
    }

    let mut legs = Vec::with_capacity(2);
    for index in 0..2 {
        let market = &markets[index];
        let book = adapter.order_book(market.api_coin()).await?;
        let mid = mid(&book.bbo(), market.coin())?;
        let current_signed = start_positions[index];
        let current_size = current_signed.abs();
        let selected = request.leg_indices[index];
        let target_notional = target_notionals[index];
        if selected && target_notional > Decimal::ZERO && target_notional < Decimal::TEN {
            return Err(AdjustError::Refused(format!(
                "{} 按目标权重计算的名义低于 10 USD",
                market.coin()
            )));
        }
        let target_size = if selected {
            pair::floor_qty(target_notional / mid, market.sz_decimals())
        } else {
            current_size
        };
        if selected
            && target_notional > Decimal::ZERO
            && (target_size <= Decimal::ZERO || target_size * mid < Decimal::TEN)
        {
            return Err(AdjustError::Refused(format!(
                "{} 按市场精度换算后低于最小名义，无法达到目标",
                market.coin()
            )));
        }
        let delta = target_size - current_size;
        let (mut action, mut order_qty, mut reduces_position) = if delta > Decimal::ZERO {
            (if index == 0 { "buy" } else { "sell" }, delta, false)
        } else if delta < Decimal::ZERO {
            (if index == 0 { "sell" } else { "buy" }, -delta, true)
        } else {
            ("none", Decimal::ZERO, false)
        };
        order_qty = pair::floor_qty(order_qty, market.sz_decimals());
        if order_qty == Decimal::ZERO {
            action = "none";
            reduces_position = false;
        }
        let reduce_only = reduces_position && market.kind() == config::LegKind::Perp;
        let mut protect = if order_qty > Decimal::ZERO {
            execution_price::limit_price(market, action == "buy", mid, request.max_slippage_bps)
                .map_err(|error| AdjustError::Refused(error.to_string()))?
        } else {
            Decimal::ZERO
        };
        let mut result = (!selected).then_some(format!(
            "{} 不在本次调仓范围内，保持当前仓位",
            market.coin()
        ));
        if order_qty > Decimal::ZERO && order_qty * protect < Decimal::TEN {
            result = Some(format!(
                "{} 的调仓差额低于最小下单名义 10 USD，已跳过该腿",
                market.coin()
            ));
            action = "none";
            order_qty = Decimal::ZERO;
            protect = Decimal::ZERO;
        }
        let depth = if order_qty > Decimal::ZERO {
            Some(
                execution_price::check_depth(
                    &book,
                    action == "buy",
                    order_qty,
                    protect,
                    crate::hyperliquid::now_epoch_ms()?,
                )
                .map_err(AdjustError::Refused)?,
            )
        } else {
            None
        };
        let cloid = if action_id.is_some() && order_qty > Decimal::ZERO {
            Some(cloid_hex(new_cloid()?))
        } else {
            None
        };
        legs.push(AdjustmentLeg {
            coin: market.coin().to_string(),
            market_type: match market.kind() {
                config::LegKind::Spot => "spot",
                config::LegKind::Perp => "perp",
            }
            .into(),
            asset: market.asset(),
            nonce: None,
            position_side: if index == 0 { "long" } else { "short" }.into(),
            current_size,
            current_notional: current_size * mid,
            mid_px: mid,
            target_size,
            estimated_target_notional: target_size * mid,
            action: action.into(),
            order_qty,
            protect_px: protect,
            depth,
            reduce_only,
            reduces_position,
            cloid,
            status: if order_qty > Decimal::ZERO {
                AdjustmentLegStatus::Prepared
            } else {
                AdjustmentLegStatus::NotRequired
            },
            confirmed_qty: Decimal::ZERO,
            avg_px: None,
            slippage_pct: None,
            slippage_usd: None,
            oid: None,
            result,
            final_size: None,
            final_notional: None,
        });
    }
    let status = if action_id.is_some() {
        AdjustmentStatus::Prepared
    } else {
        AdjustmentStatus::Preview
    };
    let diagnostics = [
        format!(
            "每腿目标名义 = 基准目标 × 本次目标权重（{}: {}，{}: {}）；数量按市场精度向下取整",
            coins[0], descriptor.target_leg_weights[0], coins[1], descriptor.target_leg_weights[1]
        ),
        "IOC 未全部成交、拒单或结果未知时停止后续写操作，不自动追单或反向补偿".into(),
    ]
    .into_iter()
    .chain(legs.iter().filter_map(|leg| leg.result.clone()))
    .collect();
    Ok(Plan {
        report: AdjustmentReport {
            schema_version: 1,
            status,
            action_id,
            request_id: request.request_id.map(str::to_owned),
            pair_id: descriptor.id.clone(),
            network: descriptor.network.label().into(),
            config_revision: request.config_revision.into(),
            account_address: format!("{}", request.account).to_lowercase(),
            target_notional: request.target_notional,
            target_leg_weights: descriptor.target_leg_weights,
            max_slippage_bps: request.max_slippage_bps,
            leg_indices: selected_leg_indices(request),
            created_at: now_utc(),
            legs,
            diagnostics,
            expected_signer: None,
            signing_requests: Vec::new(),
        },
        markets,
        start_positions,
    })
}

fn ensure_config_unchanged(request: &AdjustRequest<'_>) -> Result<(), AdjustError> {
    let current =
        config::revision_at(request.config_path).map_err(|e| AdjustError::State(e.to_string()))?;
    if current != request.config_revision {
        return Err(AdjustError::Refused(
            "pair 配置已变化，请重新预览后再确认".into(),
        ));
    }
    Ok(())
}

fn mark_unsent(report: &mut AdjustmentReport) {
    for leg in &mut report.legs {
        if leg.status == AdjustmentLegStatus::Prepared {
            leg.status = AdjustmentLegStatus::NotSent;
            leg.result = Some("本次执行已停止，订单未发送".into());
        }
    }
}

fn finish_known(report: &mut AdjustmentReport, detail: String) {
    mark_unsent(report);
    report.status = AdjustmentStatus::Incomplete;
    report.diagnostics.push(detail);
    report
        .diagnostics
        .push("本次为已知未完成状态；重新预览会按最新实际仓位计算差额".into());
}

fn finish_unknown(report: &mut AdjustmentReport, detail: String) {
    mark_unsent(report);
    report.status = AdjustmentStatus::Unknown;
    report.diagnostics.push(detail);
    report
        .diagnostics
        .push("结果未知，禁止直接重试；请先按 cloid、成交记录和实际持仓人工核对".into());
}

async fn latest_depth(adapter: &Adapter, leg: &AdjustmentLeg) -> Result<DepthCheck, AdjustError> {
    let book_coin = if leg.market_type == "spot" {
        let index = leg
            .asset
            .checked_sub(10000)
            .ok_or_else(|| AdjustError::State("现货资产 ID 非法".into()))?;
        format!("@{index}")
    } else {
        leg.coin.clone()
    };
    let book = adapter.order_book(&book_coin).await?;
    execution_price::check_depth(
        &book,
        leg.action == "buy",
        leg.order_qty,
        leg.protect_px,
        crate::hyperliquid::now_epoch_ms()?,
    )
    .map_err(AdjustError::Refused)
}

fn stop_before_send(
    store: &AdjustStore,
    mut report: AdjustmentReport,
    detail: String,
) -> Result<AdjustmentReport, AdjustError> {
    finish_known(&mut report, detail);
    save_after_write(store, &report)?;
    Ok(report)
}

fn save_after_write(store: &AdjustStore, report: &AdjustmentReport) -> Result<(), AdjustError> {
    store.save(report).map_err(|error| {
        AdjustError::Unresolved(format!(
            "订单已发送，但调仓回执保存失败；禁止继续写入或重试: {error}"
        ))
    })
}

fn apply_leg_result(leg: &mut AdjustmentLeg, result: LegResult) {
    match result {
        LegResult::Filled { oid, qty, avg_px } => {
            leg.status = AdjustmentLegStatus::Filled;
            leg.confirmed_qty = qty;
            leg.avg_px = Some(avg_px);
            let (pct, usd) = fill_slippage(leg.mid_px, avg_px, qty, leg.action == "buy");
            (leg.slippage_pct, leg.slippage_usd) = (Some(pct), Some(usd));
            leg.oid = Some(oid);
            leg.result = Some("全部成交".into());
        }
        LegResult::PartFilled { oid, qty, avg_px } => {
            leg.status = AdjustmentLegStatus::PartiallyFilled;
            leg.confirmed_qty = qty;
            leg.avg_px = Some(avg_px);
            let (pct, usd) = fill_slippage(leg.mid_px, avg_px, qty, leg.action == "buy");
            (leg.slippage_pct, leg.slippage_usd) = (Some(pct), Some(usd));
            leg.oid = Some(oid);
            leg.result = Some("部分成交，剩余 IOC 数量已终结".into());
        }
        LegResult::Rejected(message) => {
            leg.status = AdjustmentLegStatus::Rejected;
            leg.result = Some(message);
        }
        LegResult::Unknown(message) => {
            leg.status = AdjustmentLegStatus::Unknown;
            leg.result = Some(message);
        }
    }
}

fn ensure_order_precision(
    report: &AdjustmentReport,
    markets: &[TradeMarket],
) -> Result<(), AdjustError> {
    for (leg, market) in report.legs.iter().zip(markets) {
        if leg.order_qty > Decimal::ZERO
            && pair::floor_qty(leg.order_qty, market.sz_decimals()) != leg.order_qty
        {
            return Err(AdjustError::Refused(format!(
                "{} 下单数量精度校验失败，未发送订单",
                market.coin()
            )));
        }
    }
    Ok(())
}

pub async fn run_adjust(
    adapter: &Adapter,
    signer: Option<&PrivateKeySigner>,
    request: &AdjustRequest<'_>,
    execute: bool,
) -> Result<AdjustmentReport, AdjustError> {
    if execute != signer.is_some() {
        return Err(AdjustError::State(
            "execute 与 signer 必须同时提供或省略".into(),
        ));
    }
    ensure_config_unchanged(request)?;
    let store = AdjustStore::new(
        request.state_dir,
        &request.pair.descriptor.id,
        request.account,
    );
    let _guard = if execute {
        Some(store.acquire()?)
    } else {
        None
    };
    check_prior(&store, request)?;
    let action_id = if execute {
        Some(format!("adjust-{}", cloid_hex(new_cloid()?)))
    } else {
        None
    };
    let plan = build_plan(adapter, request, action_id).await?;
    ensure_order_precision(&plan.report, &plan.markets)?;
    let mut report = plan.report;
    if report.legs.iter().all(|leg| leg.order_qty == Decimal::ZERO) {
        report.status = if execute {
            AdjustmentStatus::Succeeded
        } else {
            AdjustmentStatus::Preview
        };
        for leg in &mut report.legs {
            leg.final_size = Some(leg.current_size);
            leg.final_notional = Some(leg.current_notional);
        }
        report
            .diagnostics
            .push("两腿已处于精度允许的目标数量，或差额低于最小下单名义，无需下单".into());
        return Ok(report);
    }
    if !execute {
        return Ok(report);
    }
    let signer = signer.expect("checked above");
    store.archive()?;
    store.save(&report)?;

    let mut order_indices: Vec<usize> = report
        .legs
        .iter()
        .enumerate()
        .filter(|(_, leg)| leg.reduces_exposure() && leg.order_qty > Decimal::ZERO)
        .map(|(index, _)| index)
        .collect();
    order_indices.extend(
        report
            .legs
            .iter()
            .enumerate()
            .filter(|(_, leg)| !leg.reduces_exposure() && leg.order_qty > Decimal::ZERO)
            .map(|(index, _)| index),
    );
    if let Err(error) = ensure_config_unchanged(request) {
        finish_known(&mut report, error.to_string());
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    if let Err(error) = with_null_response_retry(|| {
        crate::preflight::guard_increase(adapter, request, &report.legs)
    })
    .await
    {
        finish_known(&mut report, error.to_string());
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    for index in &order_indices {
        let latest =
            match with_null_response_retry(|| latest_depth(adapter, &report.legs[*index])).await {
                Ok(price) => price,
                Err(error) => {
                    report.legs[*index].depth = None;
                    return stop_before_send(
                        &store,
                        report,
                        format!(
                            "{} 发送前刷新盘口失败，已取消本次两腿提交: {error}",
                            plan.markets[*index].coin()
                        ),
                    );
                }
            };
        report.legs[*index].depth = Some(latest);
        if report.legs[*index].order_qty * report.legs[*index].protect_px < Decimal::TEN {
            return stop_before_send(
                &store,
                report,
                format!(
                    "{} 按发送前保护价计算低于最小下单名义 10 USD，已取消本次两腿提交",
                    plan.markets[*index].coin()
                ),
            );
        }
    }

    report.status = AdjustmentStatus::Executing;
    let split_asset_classes = order_indices
        .iter()
        .any(|index| matches!(plan.markets[*index], TradeMarket::Spot(_)))
        && order_indices
            .iter()
            .any(|index| matches!(plan.markets[*index], TradeMarket::Perp(_)));
    report.diagnostics.push(if split_asset_classes {
        "Spot 与 Perp 属于不同资产类别，按减仓优先逐腿分批提交；前一批未全部成交或结果未知时停止后续发送".into()
    } else {
        "本次 IOC 订单在同一批量请求中提交；批量不代表原子成交，结果逐腿核对".into()
    });
    let mut order_groups: Vec<Vec<(usize, OrderIntent)>> = Vec::new();
    for index in order_indices.iter().copied() {
        let leg = &mut report.legs[index];
        let cloid = parse_cloid(
            leg.cloid
                .as_deref()
                .ok_or_else(|| AdjustError::State("待执行腿缺少 cloid".into()))?,
        )
        .map_err(AdjustError::State)?;
        leg.status = AdjustmentLegStatus::Pending;
        let intent = OrderIntent {
            asset: leg.asset,
            buy: leg.action == "buy",
            price: leg.protect_px,
            size: leg.order_qty,
            cloid,
            tif: hypersdk::hypercore::types::TimeInForce::Ioc,
            reduce_only: leg.reduce_only,
        };
        if split_asset_classes || order_groups.is_empty() {
            order_groups.push(vec![(index, intent)]);
        } else {
            order_groups
                .last_mut()
                .expect("checked above")
                .push((index, intent));
        }
    }
    store.save(&report)?;
    for group in order_groups {
        let (indices, intents): (Vec<usize>, Vec<OrderIntent>) = group.into_iter().unzip();
        let outcomes = adapter.place_orders(signer, &intents).await;
        match outcomes {
            Ok(outcomes) => {
                for (index, outcome) in indices.iter().zip(outcomes) {
                    let leg = &mut report.legs[*index];
                    let result = classify_place_result(Ok(outcome), leg.order_qty);
                    apply_leg_result(leg, result);
                }
            }
            Err(error) => {
                let rejected = matches!(
                    error,
                    AdapterError::Permission(_) | AdapterError::Rejected(_)
                );
                let detail = error.to_string();
                for index in &indices {
                    let leg = &mut report.legs[*index];
                    if rejected {
                        leg.status = AdjustmentLegStatus::Rejected;
                    } else {
                        leg.status = AdjustmentLegStatus::Unknown;
                    }
                    leg.result = Some(detail.clone());
                }
            }
        }
        save_after_write(&store, &report)?;
        if indices
            .iter()
            .any(|index| report.legs[*index].status != AdjustmentLegStatus::Filled)
        {
            for leg in &mut report.legs {
                if leg.status == AdjustmentLegStatus::Pending {
                    leg.status = AdjustmentLegStatus::NotSent;
                    leg.result = Some("前一批订单未全部成交或结果未知，本腿未发送".into());
                }
            }
            save_after_write(&store, &report)?;
            break;
        }
    }
    let unknown_details: Vec<String> = order_indices
        .iter()
        .filter(|index| report.legs[**index].status == AdjustmentLegStatus::Unknown)
        .map(|index| {
            let leg = &report.legs[*index];
            format!(
                "{}: {}",
                leg.coin,
                leg.result.as_deref().unwrap_or("结果未知")
            )
        })
        .collect();
    if !unknown_details.is_empty() {
        finish_unknown(
            &mut report,
            format!("订单存在待核对结果：{}", unknown_details.join("；")),
        );
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    let incomplete_details: Vec<String> = order_indices
        .iter()
        .filter(|index| {
            matches!(
                report.legs[**index].status,
                AdjustmentLegStatus::PartiallyFilled | AdjustmentLegStatus::Rejected
            )
        })
        .map(|index| {
            let leg = &report.legs[*index];
            format!(
                "{}: {}",
                leg.coin,
                leg.result.as_deref().unwrap_or("未全部成交")
            )
        })
        .collect();
    if !incomplete_details.is_empty() {
        finish_known(
            &mut report,
            format!(
                "订单未全部成交或已被拒绝：{}",
                incomplete_details.join("；")
            ),
        );
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    save_after_write(&store, &report)?;

    let actual = match with_null_response_retry(|| async {
        adapter
            .pair_account(request.account, &request.pair.descriptor)
            .await
            .map_err(AdjustError::from)
    })
    .await
    {
        Ok(account) => account,
        Err(error) => {
            finish_unknown(&mut report, format!("成交后无法核对实际持仓: {error}"));
            save_after_write(&store, &report)?;
            return Ok(report);
        }
    };
    if let Err(error) =
        reconcile_report_positions(adapter, request, &mut report, plan.start_positions, &actual)
            .await
    {
        finish_unknown(&mut report, error);
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    report.status = AdjustmentStatus::Succeeded;
    report
        .diagnostics
        .push("所有需下单腿均已全部成交，并已核对交易所实际持仓".into());
    save_after_write(&store, &report)?;
    Ok(report)
}

alloy::sol! {
    #[derive(serde::Serialize)]
    struct Agent {
        string source;
        bytes32 connectionId;
    }
}

fn action_for_leg(leg: &AdjustmentLeg) -> Result<Action, AdjustError> {
    use hypersdk::hypercore::types::{
        BatchOrder, OrderGrouping, OrderRequest, OrderTypePlacement, TimeInForce,
    };

    let cloid = parse_cloid(
        leg.cloid
            .as_deref()
            .ok_or_else(|| AdjustError::State("待签名腿缺少 cloid".into()))?,
    )
    .map_err(AdjustError::State)?;
    Ok(Action::Order(BatchOrder {
        orders: vec![OrderRequest {
            asset: leg.asset,
            is_buy: leg.action == "buy",
            limit_px: leg.protect_px,
            sz: leg.order_qty,
            reduce_only: leg.reduce_only,
            order_type: OrderTypePlacement::Limit {
                tif: TimeInForce::Ioc,
            },
            cloid,
        }],
        grouping: OrderGrouping::Na,
        builder: None,
    }))
}

fn chain_for(request: &AdjustRequest<'_>) -> Chain {
    match request.pair.descriptor.network {
        config::Network::Mainnet => Chain::Mainnet,
        config::Network::Testnet => Chain::Testnet,
    }
}

pub(crate) fn typed_data_for(
    action: &Action,
    nonce: u64,
    chain: Chain,
) -> Result<serde_json::Value, AdjustError> {
    let connection_id = action
        .hash(nonce, None, None)
        .map_err(|error| AdjustError::State(format!("计算订单签名哈希失败: {error}")))?;
    let agent = Agent {
        source: if chain.is_mainnet() { "a" } else { "b" }.into(),
        connectionId: connection_id,
    };
    let domain = alloy::sol_types::eip712_domain! {
        name: "Exchange",
        version: "1",
        chain_id: 1337,
        verifying_contract: Address::ZERO,
    };
    serde_json::to_value(TypedData::from_struct(&agent, Some(domain)))
        .map_err(|error| AdjustError::State(format!("生成钱包签名数据失败: {error}")))
}

fn deserialize_hex_signature<'de, D>(deserializer: D) -> Result<Signature, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let encoded = String::deserialize(deserializer)?;
    encoded.parse().map_err(serde::de::Error::custom)
}

#[derive(Deserialize)]
pub struct BrowserSignature {
    pub leg_index: usize,
    #[serde(deserialize_with = "deserialize_hex_signature")]
    pub signature: Signature,
}

pub async fn prepare_browser_adjustment(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    expected_signer: Address,
) -> Result<AdjustmentReport, AdjustError> {
    if expected_signer == Address::ZERO || expected_signer == request.account {
        return Err(AdjustError::Refused(
            "必须使用与原交易账户不同的 API Wallet 地址".into(),
        ));
    }
    ensure_config_unchanged(request)?;
    let _agent_guard = WriteLock::agent(expected_signer).map_err(AdjustError::State)?;
    let store = AdjustStore::new(
        request.state_dir,
        &request.pair.descriptor.id,
        request.account,
    );
    let _guard = store.acquire()?;
    check_prior(&store, request)?;
    let action_id = Some(format!("adjust-{}", cloid_hex(new_cloid()?)));
    let plan = build_plan(adapter, request, action_id).await?;
    ensure_order_precision(&plan.report, &plan.markets)?;
    let mut report = plan.report;
    report.expected_signer = Some(format!("{expected_signer}").to_lowercase());
    if report.legs.iter().all(|leg| leg.order_qty == Decimal::ZERO) {
        report.status = AdjustmentStatus::Succeeded;
        for leg in &mut report.legs {
            leg.final_size = Some(leg.current_size);
            leg.final_notional = Some(leg.current_notional);
        }
        report
            .diagnostics
            .push("两腿已处于精度允许的目标数量，或差额低于最小下单名义，无需下单".into());
        return Ok(report);
    }
    crate::preflight::guard_increase(adapter, request, &report.legs).await?;
    store.archive()?;
    for index in 0..report.legs.len() {
        if report.legs[index].order_qty == Decimal::ZERO {
            continue;
        }
        let nonce = adapter.next_nonce()?;
        let action = action_for_leg(&report.legs[index])?;
        report.legs[index].nonce = Some(nonce);
        report.signing_requests.push(SigningRequest {
            leg_index: index,
            nonce,
            typed_data: typed_data_for(&action, nonce, chain_for(request))?,
        });
    }
    report
        .diagnostics
        .push("等待浏览器中的 API Wallet 签名；签名收集完成前不会发送订单".into());
    store.save(&report)?;
    Ok(report)
}

fn classify_place_result(result: Result<PlaceOutcome, AdapterError>, qty: Decimal) -> LegResult {
    match result {
        Ok(PlaceOutcome::Filled {
            oid,
            total_sz,
            avg_px,
        }) if total_sz == qty && avg_px > Decimal::ZERO => LegResult::Filled {
            oid,
            qty: total_sz,
            avg_px,
        },
        Ok(PlaceOutcome::Filled {
            total_sz, avg_px, ..
        }) if total_sz.is_zero() && avg_px.is_zero() => {
            LegResult::Rejected("IOC 零成交且订单已终结".into())
        }
        Ok(PlaceOutcome::Filled {
            oid,
            total_sz,
            avg_px,
        }) if total_sz >= Decimal::ZERO && total_sz < qty && avg_px > Decimal::ZERO => {
            LegResult::PartFilled {
                oid,
                qty: total_sz,
                avg_px,
            }
        }
        Ok(PlaceOutcome::Filled { .. }) => LegResult::Unknown("成交数量或价格不合法".into()),
        Ok(PlaceOutcome::Rejected(message)) => LegResult::Rejected(message),
        Ok(PlaceOutcome::Resting { oid }) => {
            LegResult::Unknown(format!("IOC 单意外挂单 oid={oid}，结果未知，请核对"))
        }
        Err(error @ (AdapterError::Unknown(_) | AdapterError::BadResponse(_))) => {
            LegResult::Unknown(error.to_string())
        }
        Err(AdapterError::Permission(message)) => {
            LegResult::Rejected(format!("权限拒绝: {message}"))
        }
        Err(AdapterError::Rejected(message)) => LegResult::Rejected(message),
        Err(error) => LegResult::Unknown(error.to_string()),
    }
}

pub(crate) fn normalize_signature(mut signature: Signature) -> Result<Signature, AdjustError> {
    signature.v = match signature.v {
        0 => 27,
        1 => 28,
        27 | 28 => signature.v,
        other => {
            return Err(AdjustError::Refused(format!(
                "签名恢复标识 {other} 不受支持"
            )));
        }
    };
    Ok(signature)
}

pub async fn submit_browser_adjustment(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    expected_signer: Address,
    action_id: &str,
    signatures: Vec<BrowserSignature>,
) -> Result<AdjustmentReport, AdjustError> {
    if expected_signer == Address::ZERO || expected_signer == request.account {
        return Err(AdjustError::Refused(
            "必须使用与原交易账户不同的 API Wallet 地址".into(),
        ));
    }
    ensure_config_unchanged(request)?;
    let _agent_guard = WriteLock::agent(expected_signer).map_err(AdjustError::State)?;
    let store = AdjustStore::new(
        request.state_dir,
        &request.pair.descriptor.id,
        request.account,
    );
    let _guard = store.acquire()?;
    let mut report = store
        .load()?
        .ok_or_else(|| AdjustError::Refused("找不到待签名调仓动作，请重新预览".into()))?;
    let expected_signer_text = format!("{expected_signer}").to_lowercase();
    if report.action_id.as_deref() != Some(action_id)
        || report.status != AdjustmentStatus::Prepared
        || report.expected_signer.as_deref() != Some(expected_signer_text.as_str())
        || report.pair_id != request.pair.descriptor.id
        || report.account_address != format!("{}", request.account).to_lowercase()
        || report.config_revision != request.config_revision
        || report.leg_indices != selected_leg_indices(request)
        || report.max_slippage_bps != request.max_slippage_bps
        || report.target_notional != request.target_notional
        || report.target_leg_weights != request.pair.descriptor.target_leg_weights
    {
        return Err(AdjustError::Refused(
            "调仓动作身份或状态已变化，请重新预览并签名".into(),
        ));
    }
    let provided: std::collections::BTreeMap<usize, Signature> = signatures
        .into_iter()
        .map(|item| Ok((item.leg_index, normalize_signature(item.signature)?)))
        .collect::<Result<_, AdjustError>>()?;
    let order_indices: Vec<usize> = report
        .legs
        .iter()
        .enumerate()
        .filter(|(_, leg)| leg.order_qty > Decimal::ZERO)
        .map(|(index, _)| index)
        .collect();
    if provided.len() != order_indices.len()
        || order_indices
            .iter()
            .any(|index| !provided.contains_key(index))
    {
        return Err(AdjustError::Refused(
            "每条待执行腿必须恰好提供一份签名".into(),
        ));
    }
    let chain = chain_for(request);
    let mut signed_requests = std::collections::BTreeMap::new();
    for index in &order_indices {
        let leg = &report.legs[*index];
        let signature = provided
            .get(index)
            .ok_or_else(|| AdjustError::Refused(format!("{} 缺少 API Wallet 签名", leg.coin)))?;
        let nonce = leg
            .nonce
            .ok_or_else(|| AdjustError::State("待签名腿缺少 nonce".into()))?;
        let signed = ActionRequest {
            action: action_for_leg(leg)?,
            nonce,
            signature: *signature,
            vault_address: None,
            expires_after: None,
        };
        let recovered = signed
            .recover(chain)
            .map_err(|error| AdjustError::Refused(format!("签名无法验证: {error}")))?;
        if recovered != expected_signer {
            return Err(AdjustError::Refused(format!(
                "{} 的签名地址不是所选 API Wallet，已拒绝提交",
                leg.coin
            )));
        }
        signed_requests.insert(*index, signed);
    }

    let markets = adapter.trade_markets(&request.pair.descriptor).await?;
    let account = adapter
        .pair_account(request.account, &request.pair.descriptor)
        .await?;
    if account.open_orders.iter().any(|order| {
        markets
            .iter()
            .any(|market| market.matches_order_coin(&order.coin))
    }) {
        return Err(AdjustError::Refused(
            "签名后目标两腿出现挂单，请处理后重新预览".into(),
        ));
    }
    let start_positions = [
        signed_position(&account, &report.legs[0].coin),
        signed_position(&account, &report.legs[1].coin),
    ];
    for (index, start) in start_positions.iter().enumerate() {
        let leg = &report.legs[index];
        let expected = if leg.position_side == "long" {
            leg.current_size
        } else {
            -leg.current_size
        };
        if *start != expected {
            return Err(AdjustError::Refused(format!(
                "{} 的仓位在签名前后发生变化，请重新预览并签名",
                leg.coin
            )));
        }
    }
    if markets.iter().enumerate().any(|(index, market)| {
        market.delisted()
            || market.asset() != report.legs[index].asset
            || market.kind() != request.pair.descriptor.resolved_legs()[index].kind
    }) {
        return Err(AdjustError::Refused(
            "市场资产 ID 或上市状态已变化，请重新预览并签名".into(),
        ));
    }
    crate::preflight::guard_increase(adapter, request, &report.legs).await?;
    report.signing_requests.clear();

    let mut execution_order: Vec<usize> = order_indices
        .iter()
        .copied()
        .filter(|index| report.legs[*index].reduce_only)
        .collect();
    execution_order.extend(
        order_indices
            .iter()
            .copied()
            .filter(|index| !report.legs[*index].reduce_only),
    );
    for index in execution_order {
        if let Err(error) = ensure_config_unchanged(request) {
            finish_known(&mut report, error.to_string());
            save_after_write(&store, &report)?;
            return Ok(report);
        }
        let latest = match latest_depth(adapter, &report.legs[index]).await {
            Ok(price) => price,
            Err(error) => {
                report.legs[index].depth = None;
                return stop_before_send(
                    &store,
                    report,
                    format!("{} 发送前刷新盘口失败: {error}", markets[index].coin()),
                );
            }
        };
        report.legs[index].depth = Some(latest);
        report.status = AdjustmentStatus::Executing;
        report.legs[index].status = AdjustmentLegStatus::Pending;
        store.save(&report)?;
        let signed = signed_requests
            .remove(&index)
            .ok_or_else(|| AdjustError::State("已验证签名缺失".into()))?;
        let result = classify_place_result(
            adapter.place_signed_order(signed).await,
            report.legs[index].order_qty,
        );
        let (stop, unknown, coin, detail) = {
            let leg = &mut report.legs[index];
            let stop = match result {
                LegResult::Filled { oid, qty, avg_px } => {
                    leg.status = AdjustmentLegStatus::Filled;
                    leg.confirmed_qty = qty;
                    leg.avg_px = Some(avg_px);
                    let (pct, usd) = fill_slippage(leg.mid_px, avg_px, qty, leg.action == "buy");
                    (leg.slippage_pct, leg.slippage_usd) = (Some(pct), Some(usd));
                    leg.oid = Some(oid);
                    leg.result = Some("全部成交".into());
                    false
                }
                LegResult::PartFilled { oid, qty, avg_px } => {
                    leg.status = AdjustmentLegStatus::PartiallyFilled;
                    leg.confirmed_qty = qty;
                    leg.avg_px = Some(avg_px);
                    let (pct, usd) = fill_slippage(leg.mid_px, avg_px, qty, leg.action == "buy");
                    (leg.slippage_pct, leg.slippage_usd) = (Some(pct), Some(usd));
                    leg.oid = Some(oid);
                    leg.result = Some("部分成交，剩余 IOC 数量已终结".into());
                    true
                }
                LegResult::Rejected(message) => {
                    leg.status = AdjustmentLegStatus::Rejected;
                    leg.result = Some(message);
                    true
                }
                LegResult::Unknown(message) => {
                    leg.status = AdjustmentLegStatus::Unknown;
                    leg.result = Some(message);
                    true
                }
            };
            (
                stop,
                leg.status == AdjustmentLegStatus::Unknown,
                leg.coin.clone(),
                leg.result.clone().unwrap_or_else(|| "未全部成交".into()),
            )
        };
        if unknown {
            finish_unknown(&mut report, format!("{coin} 的结果未知: {detail}"));
            save_after_write(&store, &report)?;
            return Ok(report);
        }
        if stop {
            finish_known(&mut report, format!("{coin}: {detail}；已停止后续写操作"));
        }
        save_after_write(&store, &report)?;
        if stop {
            return Ok(report);
        }
    }

    let actual = match with_null_response_retry(|| async {
        adapter
            .pair_account(request.account, &request.pair.descriptor)
            .await
            .map_err(AdjustError::from)
    })
    .await
    {
        Ok(account) => account,
        Err(error) => {
            finish_unknown(&mut report, format!("成交后无法核对实际持仓: {error}"));
            save_after_write(&store, &report)?;
            return Ok(report);
        }
    };
    if let Err(error) =
        reconcile_report_positions(adapter, request, &mut report, start_positions, &actual).await
    {
        finish_unknown(&mut report, error);
        save_after_write(&store, &report)?;
        return Ok(report);
    }
    report.status = AdjustmentStatus::Succeeded;
    report
        .diagnostics
        .push("所有需下单腿均已全部成交，并已核对交易所实际持仓".into());
    save_after_write(&store, &report)?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::MockServer;
    use std::collections::{HashMap, VecDeque};
    use std::str::FromStr;
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    static DIR_SEQ: AtomicU64 = AtomicU64::new(0);
    const USER: &str = "0x7f2120f612b78d579197762196b8a202ab654096";
    type BookQueues = Arc<Mutex<HashMap<String, VecDeque<(String, String)>>>>;

    struct Fixture {
        config: config::DashboardConfig,
        pair: DashboardPair,
        path: PathBuf,
        state_dir: PathBuf,
        leverage: Arc<AtomicUsize>,
        margin_mode: Arc<Mutex<String>>,
        settings_reads: Arc<AtomicUsize>,
        books: BookQueues,
        metadata_calls: Arc<AtomicUsize>,
        reject_spot_order: Arc<AtomicBool>,
    }

    impl Fixture {
        fn request(&self) -> AdjustRequest<'_> {
            AdjustRequest {
                pair: &self.pair,
                config_path: &self.path,
                config_revision: &self.config.revision,
                account: USER.parse().unwrap(),
                target_notional: Decimal::new(2000, 0),
                max_notional: Decimal::new(5000, 0),
                max_slippage_bps: execution_price::DEFAULT_SLIPPAGE_BPS,
                leg_indices: [true, true],
                state_dir: &self.state_dir,
                request_id: None,
            }
        }
    }

    fn signer() -> PrivateKeySigner {
        PrivateKeySigner::from_str(
            "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        )
        .unwrap()
    }

    fn account(nbis: &str, crwv: &str) -> String {
        let position = |coin: &str, size: &str| {
            serde_json::json!({"type": "oneWay", "position": {
                "coin": coin, "szi": size,
                "leverage": {"type": "cross", "value": 3}, "entryPx": "10",
                "positionValue": "1000", "unrealizedPnl": "0", "returnOnEquity": "0",
                "liquidationPx": null, "marginUsed": "100", "maxLeverage": 5,
                "cumFunding": {"allTime": "0", "sinceOpen": "0", "sinceChange": "0"}
            }})
        };
        serde_json::json!({
            "marginSummary": {"accountValue": "10000", "totalNtlPos": "0", "totalRawUsd": "10000", "totalMarginUsed": "0"},
            "crossMarginSummary": {"accountValue": "10000", "totalNtlPos": "0", "totalRawUsd": "10000", "totalMarginUsed": "0"},
            "crossMaintenanceMarginUsed": "0", "withdrawable": "9000", "time": 1760000000000u64,
            "assetPositions": [position("xyz:NBIS", nbis), position("xyz:CRWV", crwv)]
        })
        .to_string()
    }

    fn mock_accounts(server: &MockServer, accounts: Vec<String>, open_orders: Vec<String>) {
        let next = AtomicUsize::new(0);
        server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("clearinghouseState")
                .body_includes(r#""dex":"xyz""#);
            then.respond_with(move |_| {
                let index = next.fetch_add(1, Ordering::SeqCst).min(accounts.len() - 1);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(accounts[index].clone())
                    .build()
            });
        });
        let next = AtomicUsize::new(0);
        server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("frontendOpenOrders")
                .body_includes(r#""dex":"xyz""#);
            then.respond_with(move |_| {
                let index = next
                    .fetch_add(1, Ordering::SeqCst)
                    .min(open_orders.len() - 1);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(open_orders[index].clone())
                    .build()
            });
        });
    }

    fn mock_markets(
        server: &MockServer,
        margin_mode: Option<&str>,
    ) -> (BookQueues, Arc<AtomicUsize>) {
        let metadata_calls = Arc::new(AtomicUsize::new(0));
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes(r#""type":"perpDexs""#);
            let calls = calls.clone();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(r#"[null,{"name":"xyz"}]"#)
                    .build()
            });
        });
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes(r#""type":"spotMeta""#);
            let calls = calls.clone();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(
                        r#"{
                        "universe": [],
                        "tokens": [{"name":"USDC","index":0,"tokenId":"0x00000000000000000000000000000000",
                            "szDecimals":8,"weiDecimals":8,"evmContract":null}]
                    }"#,
                    )
                    .build()
            });
        });
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes(r#""type":"meta""#)
                .body_includes(r#""dex":"xyz""#);
            let calls = calls.clone();
            let body = serde_json::json!({
                "universe": (["xyz:NBIS", "xyz:CRWV"].map(|coin| serde_json::json!({
                    "szDecimals": 2, "name": coin, "maxLeverage": 5,
                    "onlyIsolated": margin_mode == Some("onlyIsolated"),
                    "marginMode": margin_mode.filter(|mode| *mode != "onlyIsolated")
                }))), "collateralToken": 0
            })
            .to_string();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(body.clone())
                    .build()
            });
        });
        let books: BookQueues = Arc::new(Mutex::new(HashMap::from([
            (
                "xyz:NBIS".into(),
                VecDeque::from([("9.999".into(), "10.001".into())]),
            ),
            (
                "xyz:CRWV".into(),
                VecDeque::from([("49.999".into(), "50.001".into())]),
            ),
        ])));
        for coin in ["xyz:NBIS", "xyz:CRWV"] {
            let books = books.clone();
            server.mock(|when, then| {
                when.method(httpmock::Method::POST)
                    .path("/info")
                    .body_includes(r#""type":"l2Book""#)
                    .body_includes(coin);
                then.respond_with(move |_| {
                    let mut all = books.lock().unwrap();
                    let queue = all.get_mut(coin).unwrap();
                    let (bid, ask) = if queue.len() > 1 {
                        queue.pop_front().unwrap()
                    } else {
                        queue.front().unwrap().clone()
                    };
                    httpmock::HttpMockResponse::builder()
                        .status(200)
                        .body(format!(
                            r#"{{"coin":"{coin}","time":{book_time},"snapshot":true,
                                "levels":[[{{"px":"{bid}","sz":"1000","n":1}}],[{{"px":"{ask}","sz":"1000","n":1}}]]}}"#, book_time = crate::hyperliquid::now_epoch_ms().unwrap()
                        ))
                        .build()
                });
            });
        }
        (books, metadata_calls)
    }

    async fn setup(accounts: Vec<String>) -> (MockServer, Fixture) {
        setup_market_mode(accounts, None).await
    }

    async fn setup_market_mode(
        accounts: Vec<String>,
        margin_mode: Option<&str>,
    ) -> (MockServer, Fixture) {
        setup_with_open_orders(accounts, margin_mode, vec!["[]".into()]).await
    }

    async fn setup_with_open_orders(
        accounts: Vec<String>,
        margin_mode: Option<&str>,
        open_orders: Vec<String>,
    ) -> (MockServer, Fixture) {
        let server = MockServer::start_async().await;
        let (books, metadata_calls) = mock_markets(&server, margin_mode);
        mock_accounts(&server, accounts, open_orders);
        let leverage = Arc::new(AtomicUsize::new(3));
        let margin_mode = Arc::new(Mutex::new("cross".to_string()));
        let settings_reads = Arc::new(AtomicUsize::new(0));
        let (value, mode, reads) = (
            leverage.clone(),
            margin_mode.clone(),
            settings_reads.clone(),
        );
        server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/info").body_includes("activeAssetData");
            then.respond_with(move |req| {
                reads.fetch_add(1, Ordering::SeqCst);
                let v: serde_json::Value = serde_json::from_str(&req.body_string()).unwrap();
                httpmock::HttpMockResponse::builder().status(200).body(serde_json::json!({
                    "user": v["user"], "coin": v["coin"],
                    "leverage": {"type": mode.lock().unwrap().clone(), "value": value.load(Ordering::SeqCst)}
                }).to_string()).build()
            });
        });
        let dir = std::env::temp_dir().join(format!(
            "hltrader-adjust-{}-{}",
            std::process::id(),
            DIR_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pairs.json");
        fs::write(
            &path,
            format!(
                r#"{{"config_version":1,"pairs":[{{"id":"nbis-crwv","label":"NBIS / CRWV",
                    "enabled":true,"network":"mainnet","dex":"xyz","coins":["xyz:NBIS","xyz:CRWV"],
                    "account_address":"{USER}","unlock_anchors":null}}]}}"#
            ),
        )
        .unwrap();
        let config = config::load(&path).unwrap();
        let pair = config.enabled_pair("nbis-crwv").unwrap().clone();
        (
            server,
            Fixture {
                config,
                pair,
                path: path.clone(),
                state_dir: dir.join("state"),
                leverage,
                margin_mode,
                settings_reads,
                books,
                metadata_calls,
                reject_spot_order: Arc::new(AtomicBool::new(false)),
            },
        )
    }

    async fn mixed_setup(usdc: &str) -> (MockServer, Fixture) {
        mixed_setup_with_ubtc(usdc, "0.02").await
    }

    async fn mixed_setup_with_ubtc(usdc: &str, initial_ubtc: &str) -> (MockServer, Fixture) {
        mixed_setup_with_options(usdc, initial_ubtc, None).await
    }

    async fn mixed_setup_with_options(
        usdc: &str,
        initial_ubtc: &str,
        null_open_order_call: Option<usize>,
    ) -> (MockServer, Fixture) {
        let server = MockServer::start_async().await;
        let metadata_calls = Arc::new(AtomicUsize::new(0));
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes(r#""type":"perpDexs""#);
            let calls = calls.clone();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(r#"[null,{"name":"xyz"}]"#)
                    .build()
            });
        });
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST).path("/info").body_includes(r#""type":"spotMeta""#);
            let calls = calls.clone();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(serde_json::json!({
                        "universe": [{"name":"@142","index":142,"tokens":[197,0],"isCanonical":false}],
                        "tokens": [
                            {"name":"USDC","index":0,"tokenId":"0x00000000000000000000000000000000","szDecimals":8,"weiDecimals":8,"evmContract":null},
                            {"name":"UBTC","index":197,"tokenId":"0x8f254b963e8468305d409b33aa137c67","szDecimals":5,"weiDecimals":10,"evmContract":null,"fullName":"Unit Bitcoin"}
                        ]
                    }).to_string())
                    .build()
            });
        });
        let calls = metadata_calls.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST).path("/info")
                .body_includes(r#""type":"meta""#).body_includes(r#""dex":"xyz""#);
            let calls = calls.clone();
            then.respond_with(move |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(serde_json::json!({
                        "universe": [{"szDecimals":3,"name":"xyz:MSTR","maxLeverage":10,"onlyIsolated":true,"marginMode":"noCross"}],
                        "collateralToken":0
                    }).to_string())
                    .build()
            });
        });
        let spot_filled = Arc::new(AtomicBool::new(false));
        let perp_filled = Arc::new(AtomicBool::new(false));
        let filled_flag = spot_filled.clone();
        let quote = usdc.to_string();
        let initial_ubtc = initial_ubtc.to_string();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("spotClearinghouseState");
            let filled = filled_flag.clone();
            let quote = quote.clone();
            let initial_ubtc = initial_ubtc.clone();
            then.respond_with(move |_| {
                let ubtc = if filled.load(Ordering::SeqCst) {
                    "0.039999".to_string()
                } else {
                    initial_ubtc.clone()
                };
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(
                        serde_json::json!({
                            "balances": [
                                {"coin":"UBTC","token":197,"hold":"0","total":ubtc,"entryNtl":"0"},
                                {"coin":"USDC","token":0,"hold":"0","total":quote,"entryNtl":"0"}
                            ]
                        })
                        .to_string(),
                    )
                    .build()
            });
        });
        let filled_flag = perp_filled.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST).path("/info")
                .body_includes("clearinghouseState").body_includes(r#""dex":"xyz""#);
            let filled = filled_flag.clone();
            then.respond_with(move |_| {
                let size = if filled.load(Ordering::SeqCst) { "-20" } else { "-10" };
                httpmock::HttpMockResponse::builder().status(200).body(serde_json::json!({
                    "marginSummary":{"accountValue":"10000","totalNtlPos":"1000","totalRawUsd":"10000","totalMarginUsed":"100"},
                    "crossMarginSummary":{"accountValue":"10000","totalNtlPos":"1000","totalRawUsd":"10000","totalMarginUsed":"100"},
                    "crossMaintenanceMarginUsed":"0","withdrawable":"9000","time":1760000000000u64,
                    "assetPositions":[{"type":"oneWay","position":{
                        "coin":"xyz:MSTR","szi":size,"leverage":{"type":"isolated","value":3},"entryPx":"100",
                        "positionValue":"1000","unrealizedPnl":"0","returnOnEquity":"0","liquidationPx":null,
                        "marginUsed":"100","maxLeverage":10,"cumFunding":{"allTime":"0","sinceOpen":"0","sinceChange":"0"}
                    }}]
                }).to_string()).build()
            });
        });
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("frontendOpenOrders");
            let calls = Arc::new(AtomicUsize::new(0));
            then.respond_with(move |_| {
                let call = calls.fetch_add(1, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(if null_open_order_call == Some(call) {
                        "null"
                    } else {
                        "[]"
                    })
                    .build()
            });
        });
        for (coin, bid, ask) in [
            ("@142", "49999", "50001"),
            ("xyz:MSTR", "99.999", "100.001"),
        ] {
            server.mock(|when, then| {
                when.method(httpmock::Method::POST).path("/info")
                    .body_includes(r#""type":"l2Book""#).body_includes(coin);
                then.status(200).body(format!(
                    r#"{{"coin":"{coin}","time":{},"snapshot":true,"levels":[[{{"px":"{bid}","sz":"1000","n":1}}],[{{"px":"{ask}","sz":"1000","n":1}}]]}}"#,
                    crate::hyperliquid::now_epoch_ms().unwrap()
                ));
            });
        }
        server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("activeAssetData");
            then.status(200).json_body(serde_json::json!({
                "user":USER,"coin":"xyz:MSTR","leverage":{"type":"isolated","value":3}
            }));
        });
        server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("userFillsByTime");
            let time = crate::hyperliquid::now_epoch_ms().unwrap();
            then.status(200).json_body(serde_json::json!([
                {"coin":"@142","px":"50000","sz":"0.01","side":"B","time":time,"startPosition":"0.02","dir":"Buy","closedPnl":"0","hash":"0x1111111111111111111111111111111111111111111111111111111111111111","oid":1,"crossed":true,"fee":"0.0000005","tid":1,"cloid":null,"feeToken":"UBTC"},
                {"coin":"@142","px":"50000","sz":"0.01","side":"B","time":time,"startPosition":"0.03","dir":"Buy","closedPnl":"0","hash":"0x2222222222222222222222222222222222222222222222222222222222222222","oid":1,"crossed":true,"fee":"0.0000005","tid":2,"cloid":null,"feeToken":"UBTC"}
            ]));
        });
        let spot_flag = spot_filled.clone();
        let reject_spot = Arc::new(AtomicBool::new(false));
        let reject_flag = reject_spot.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":10142"#)
                .body_excludes(r#""a":110000"#)
                .body_includes(r#""r":false"#);
            let spot_flag = spot_flag.clone();
            let reject_flag = reject_flag.clone();
            then.respond_with(move |_| {
                let rejected = reject_flag.load(Ordering::SeqCst);
                if !rejected {
                    spot_flag.store(true, Ordering::SeqCst);
                }
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(order_batch(vec![if rejected {
                        serde_json::json!({"error":"spot rejected"})
                    } else {
                        fill_status(1, "0.02", "50000")
                    }]))
                    .build()
            });
        });
        let perp_flag = perp_filled.clone();
        server.mock(move |when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_excludes(r#""a":10142"#)
                .body_includes(r#""r":false"#);
            let perp_flag = perp_flag.clone();
            then.respond_with(move |_| {
                perp_flag.store(true, Ordering::SeqCst);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(order_batch(vec![fill_status(2, "10", "100")]))
                    .build()
            });
        });
        let dir = std::env::temp_dir().join(format!(
            "hltrader-mixed-adjust-{}-{}",
            std::process::id(),
            DIR_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("pairs.json");
        fs::write(&path, format!(r#"{{"config_version":1,"pairs":[{{"id":"btc-mstr","label":"BTC / MSTR",
            "enabled":true,"network":"mainnet","dex":"","coins":["UBTC","xyz:MSTR"],
            "legs":[{{"kind":"spot","dex":"","coin":"UBTC","quote":"USDC","token_id":"0x8f254b963e8468305d409b33aa137c67"}},
            {{"kind":"perp","dex":"xyz","coin":"xyz:MSTR"}}],"account_address":"{USER}","unlock_anchors":null}}]}}"#)).unwrap();
        let config = config::load(&path).unwrap();
        let pair = config.enabled_pair("btc-mstr").unwrap().clone();
        let books = Arc::new(Mutex::new(HashMap::new()));
        (
            server,
            Fixture {
                config,
                pair,
                path: path.clone(),
                state_dir: dir.join("state"),
                leverage: Arc::new(AtomicUsize::new(3)),
                margin_mode: Arc::new(Mutex::new("isolated".into())),
                settings_reads: Arc::new(AtomicUsize::new(0)),
                books,
                metadata_calls,
                reject_spot_order: reject_spot,
            },
        )
    }

    fn fill_status(oid: u64, qty: &str, price: &str) -> serde_json::Value {
        serde_json::json!({"filled": {"totalSz": qty, "avgPx": price, "oid": oid}})
    }

    fn order_batch(statuses: Vec<serde_json::Value>) -> String {
        serde_json::json!({
            "status": "ok",
            "response": {"type": "order", "data": {"statuses": statuses}}
        })
        .to_string()
    }

    fn filled(oid: u64, qty: &str, price: &str) -> String {
        order_batch(vec![fill_status(oid, qty, price)])
    }

    #[tokio::test]
    async fn unsafe_settings_block_execution_and_browser_prepare_without_exchange() {
        for (value, mode) in [(4, "cross"), (3, "isolated"), (0, "cross")] {
            let (server, fixture) = setup(vec![account("0", "0")]).await;
            fixture.leverage.store(value, Ordering::SeqCst);
            *fixture.margin_mode.lock().unwrap() = mode.into();
            let exchange = server.mock(|when, then| {
                when.method(httpmock::Method::POST).path("/exchange");
                then.status(500);
            });
            let adapter = Adapter::with_base_url(&server.base_url());
            let report = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
                .await
                .unwrap();
            assert_eq!(report.status, AdjustmentStatus::Incomplete);
            assert!(
                report
                    .legs
                    .iter()
                    .all(|leg| leg.status == AdjustmentLegStatus::NotSent)
            );
            assert!(
                prepare_browser_adjustment(&adapter, &fixture.request(), signer().address())
                    .await
                    .is_err()
            );
            assert_eq!(exchange.calls(), 0);
        }
    }

    #[tokio::test]
    async fn isolated_only_modes_allow_exception_but_still_enforce_three_x() {
        for mode in ["onlyIsolated", "strictIsolated", "noCross"] {
            let (server, fixture) = setup_market_mode(vec![account("0", "0")], Some(mode)).await;
            *fixture.margin_mode.lock().unwrap() = "isolated".into();
            let adapter = Adapter::with_base_url(&server.base_url());
            let check = || {
                crate::preflight::collect(
                    &adapter,
                    &fixture.pair,
                    USER.parse().unwrap(),
                    &fixture.config.revision,
                )
            };
            let report = check().await.unwrap();
            assert!(report.ready_for_increase, "{mode}");
            assert!(report.legs.iter().all(|leg| !leg.cross_available));
            fixture.leverage.store(4, Ordering::SeqCst);
            assert!(!check().await.unwrap().ready_for_increase);
            fixture.leverage.store(3, Ordering::SeqCst);
            *fixture.margin_mode.lock().unwrap() = "cross".into();
            assert!(!check().await.unwrap().ready_for_increase);
        }
    }

    #[tokio::test]
    async fn settings_changed_after_signing_block_browser_submit() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let adapter = Adapter::with_base_url(&server.base_url());
        let wallet = signer();
        let prepared = prepare_browser_adjustment(&adapter, &fixture.request(), wallet.address())
            .await
            .unwrap();
        fixture.leverage.store(4, Ordering::SeqCst);
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let result = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &wallet),
        )
        .await;
        assert!(result.is_err());
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn close_remains_available_when_settings_are_unreadable() {
        let (server, fixture) = setup(vec![account("10", "-2"), account("0", "0")]).await;
        fixture.leverage.store(0, Ordering::SeqCst);
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#)
                .body_includes(r#""r":true"#);
            then.status(200).body(order_batch(vec![
                fill_status(110000, "10", "10"),
                fill_status(110001, "2", "50"),
            ]));
        });
        let mut request = fixture.request();
        request.target_notional = Decimal::ZERO;
        let result = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &request,
            true,
        )
        .await
        .unwrap();
        assert_eq!(result.status, AdjustmentStatus::Succeeded);
        assert_eq!(exchange.calls(), 1);
        assert_eq!(fixture.settings_reads.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn mixed_spot_perp_executes_without_touching_native_btc_perp() {
        let (server, fixture) = mixed_setup("10000").await;
        let native_perp = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/info")
                .body_includes("clearinghouseState")
                .body_excludes(r#""dex":"xyz""#);
            then.status(500);
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(report.legs[0].market_type, "spot");
        assert_eq!(report.legs[0].asset, 10142);
        assert!(!report.legs[0].reduce_only);
        assert_eq!(report.legs[0].final_size, Some(Decimal::new(39999, 6)));
        assert!(
            report
                .diagnostics
                .iter()
                .any(|message| message.contains("0.000001"))
        );
        assert_eq!(report.legs[1].market_type, "perp");
        assert_eq!(report.legs[1].final_size, Some(Decimal::new(20, 0)));
        assert_eq!(native_perp.calls(), 0);

        let mut production_leg = report.legs[0].clone();
        production_leg.confirmed_qty = "0.01049".parse().unwrap();
        let fill = |size: &str, fee: &str| FillView {
            coin: "@142".into(),
            px: "47658".parse().unwrap(),
            sz: size.parse().unwrap(),
            buy: true,
            time_ms: 1,
            fee: fee.parse().unwrap(),
            fee_token: "UBTC".into(),
            closed_pnl: Decimal::ZERO,
            oid: production_leg.oid.unwrap(),
        };
        let fills = vec![fill("0.01", "0.000007"), fill("0.00049", "0.000000343")];
        let (expected, base_fee) =
            expected_after_fill(&production_leg, Decimal::ZERO, &fills).unwrap();
        assert_eq!(expected, "0.010482657".parse().unwrap());
        assert_eq!(base_fee, "0.000007343".parse().unwrap());
        assert!(expected_after_fill(&production_leg, Decimal::ZERO, &[]).is_err());
    }

    #[tokio::test]
    async fn mixed_spot_rejection_stops_perp_order() {
        let (_server, fixture) = mixed_setup("10000").await;
        fixture.reject_spot_order.store(true, Ordering::SeqCst);
        let report = run_adjust(
            &Adapter::with_base_url(&_server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::Rejected);
        assert_eq!(report.legs[0].result.as_deref(), Some("spot rejected"));
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::NotSent);
        assert_eq!(report.legs[1].confirmed_qty, Decimal::ZERO);
        assert!(
            report
                .diagnostics
                .iter()
                .any(|item| item.contains("不同资产类别"))
        );
    }

    #[tokio::test]
    async fn mixed_preflight_null_retries_before_either_order() {
        let (server, fixture) = mixed_setup_with_options("10000", "0.02", Some(1)).await;
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded, "{report:?}");
        assert!(
            report
                .legs
                .iter()
                .all(|leg| leg.status == AdjustmentLegStatus::Filled)
        );
    }

    #[tokio::test]
    async fn spot_fee_balance_delta_is_floored_to_lot_size() {
        let (_server, fixture) = mixed_setup_with_ubtc("10000", "0.0210052861").await;
        let mut request = fixture.request();
        request.target_notional = "1341.5".parse().unwrap();
        let report = run_adjust(
            &Adapter::with_base_url(&_server.base_url()),
            None,
            &request,
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.legs[0].current_size, "0.0210052861".parse().unwrap());
        assert_eq!(report.legs[0].target_size, "0.02683".parse().unwrap());
        assert_eq!(report.legs[0].order_qty, "0.00582".parse().unwrap());
        assert_eq!(report.legs[0].action, "buy");
    }

    #[tokio::test]
    async fn sub_lot_balance_delta_becomes_no_action() {
        let (server, fixture) = mixed_setup_with_ubtc("10000", "0.0400000001").await;
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            None,
            &fixture.request(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.legs[0].order_qty, Decimal::ZERO);
        assert_eq!(report.legs[0].action, "none");
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::NotRequired);
        assert!(!report.legs[0].reduces_position);
    }

    #[tokio::test]
    async fn mixed_spot_close_is_reduction_without_perp_reduce_only_flag() {
        let (server, fixture) = mixed_setup("10000").await;
        let mut request = fixture.request();
        request.target_notional = Decimal::ZERO;
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            None,
            &request,
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.legs[0].action, "sell");
        assert!(report.legs[0].reduces_position);
        assert!(!report.legs[0].reduce_only);
        assert_eq!(report.legs[1].action, "buy");
        assert!(report.legs[1].reduce_only);
    }

    #[tokio::test]
    async fn insufficient_spot_quote_blocks_before_any_exchange_write() {
        let (server, fixture) = mixed_setup("100").await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert!(
            report
                .legs
                .iter()
                .all(|leg| leg.status == AdjustmentLegStatus::NotSent)
        );
        assert!(
            report
                .diagnostics
                .iter()
                .any(|item| item.contains("现货 USDC 可用余额"))
        );
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn transient_null_quote_response_is_retried_once() {
        let calls = AtomicUsize::new(0);
        let result = with_null_response_retry(|| {
            let attempt = calls.fetch_add(1, Ordering::SeqCst) + 1;
            async move {
                if attempt == 1 {
                    Err(AdjustError::Adapter(AdapterError::BadResponse(
                        "invalid type: null, expected a sequence".into(),
                    )))
                } else {
                    Ok(attempt)
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(result, 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let calls = AtomicUsize::new(0);
        let other = with_null_response_retry(|| {
            calls.fetch_add(1, Ordering::SeqCst);
            async move {
                Err::<usize, _>(AdjustError::Adapter(AdapterError::BadResponse(
                    "other malformed response".into(),
                )))
            }
        })
        .await;
        assert!(other.is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn preview_retries_transient_null_open_orders_response() {
        let (_server, fixture) = setup_with_open_orders(
            vec![account("0", "0")],
            None,
            vec!["null".into(), "[]".into()],
        )
        .await;
        let report = run_adjust(
            &Adapter::with_base_url(&_server.base_url()),
            None,
            &fixture.request(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Preview);
    }

    #[tokio::test]
    async fn execute_retries_transient_null_account_read() {
        let (server, fixture) = setup_with_open_orders(
            vec![account("0", "0"), account("200", "-40")],
            None,
            vec!["[]".into(), "null".into(), "[]".into()],
        )
        .await;
        {
            let mut books = fixture.books.lock().unwrap();
            books
                .get_mut("xyz:NBIS")
                .unwrap()
                .push_back(("10".into(), "10.002".into()));
            books
                .get_mut("xyz:CRWV")
                .unwrap()
                .push_back(("49.998".into(), "50.002".into()));
        }
        server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(200).body(order_batch(vec![
                fill_status(11, "200", "10.002"),
                fill_status(12, "40", "49.998"),
            ]));
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded, "{report:?}");
    }

    #[tokio::test]
    async fn quote_returns_both_books_without_exchange_requests() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let quote = collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            None,
        )
        .await
        .unwrap();
        assert_eq!(quote.pair_id, "nbis-crwv");
        assert_eq!(quote.legs.len(), 2);
        assert_eq!(quote.legs[0].mid, Decimal::TEN);
        assert_eq!(quote.legs[1].mid, Decimal::new(50, 0));
        assert!(quote.legs[0].book_time.ends_with('Z'));
    }

    #[tokio::test]
    async fn quote_reuses_cached_metadata_across_adapters_but_refreshes_books() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        fixture
            .books
            .lock()
            .unwrap()
            .get_mut("xyz:NBIS")
            .unwrap()
            .push_back(("10.999".into(), "11.001".into()));
        let cache = fixture.state_dir.join("metadata-cache");
        let first = collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        let second = collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        assert_eq!(first.legs[0].mid, Decimal::TEN);
        assert_eq!(second.legs[0].mid, Decimal::new(11, 0));
        assert_eq!(fixture.metadata_calls.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn quote_rejects_cached_book_coin_identity_mismatch() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let cache = fixture.state_dir.join("metadata-cache");
        collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        let path = quote_metadata_cache_path(&cache, &fixture.pair, &fixture.config.revision);
        let mut cached: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        cached["legs"][0]["book_coin"] = "xyz:CRWV".into();
        fs::write(&path, serde_json::to_string(&cached).unwrap()).unwrap();
        collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        assert_eq!(fixture.metadata_calls.load(Ordering::SeqCst), 6);
        let restored: CachedQuoteMarkets =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(restored.legs[0].book_coin, "xyz:NBIS");
    }

    #[tokio::test]
    async fn quote_refreshes_expired_metadata() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let cache = fixture.state_dir.join("metadata-cache");
        collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        let path = quote_metadata_cache_path(&cache, &fixture.pair, &fixture.config.revision);
        let mut cached: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        cached["expires_at_epoch_s"] = 0.into();
        fs::write(&path, serde_json::to_string(&cached).unwrap()).unwrap();
        collect_adjustment_quote(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.pair,
            &fixture.path,
            &fixture.config.revision,
            Some(&cache),
        )
        .await
        .unwrap();
        assert_eq!(fixture.metadata_calls.load(Ordering::SeqCst), 6);
    }

    #[tokio::test]
    async fn mixed_quote_reuses_spot_and_perp_metadata() {
        let (server, fixture) = mixed_setup("1000").await;
        let cache = fixture.state_dir.join("metadata-cache");
        for expected in [Decimal::new(50000, 0), Decimal::new(50000, 0)] {
            let quote = collect_adjustment_quote(
                &Adapter::with_base_url(&server.base_url()),
                &fixture.pair,
                &fixture.path,
                &fixture.config.revision,
                Some(&cache),
            )
            .await
            .unwrap();
            assert_eq!(quote.legs[0].mid, expected);
            assert_eq!(quote.legs[1].mid, Decimal::new(100, 0));
        }
        assert_eq!(fixture.metadata_calls.load(Ordering::SeqCst), 4);
        let cached: CachedQuoteMarkets = serde_json::from_str(
            &fs::read_to_string(quote_metadata_cache_path(
                &cache,
                &fixture.pair,
                &fixture.config.revision,
            ))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(cached.legs[0].book_coin, "@142");
        assert_eq!(cached.legs[1].book_coin, "xyz:MSTR");
    }

    #[test]
    fn slippage_is_signed_by_execution_direction() {
        let (buy_pct, buy_usd) =
            fill_slippage(Decimal::TEN, Decimal::new(102, 1), Decimal::TWO, true);
        assert_eq!(buy_pct, Decimal::TWO);
        assert_eq!(buy_usd, Decimal::new(4, 1));
        let (sell_pct, sell_usd) =
            fill_slippage(Decimal::TEN, Decimal::new(102, 1), Decimal::TWO, false);
        assert_eq!(sell_pct, Decimal::new(-2, 0));
        assert_eq!(sell_usd, Decimal::new(-4, 1));
    }

    #[tokio::test]
    async fn preview_computes_hip3_target_delta_without_writing() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            None,
            &fixture.request(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Preview);
        assert_eq!(report.legs[0].target_size, Decimal::new(200, 0));
        assert_eq!(report.legs[1].target_size, Decimal::new(40, 0));
        assert_eq!(report.legs[0].action, "buy");
        assert_eq!(report.legs[1].action, "sell");
        assert!(report.legs.iter().all(|leg| leg.cloid.is_none()));
        assert_eq!(exchange.calls(), 0);
        assert!(!fixture.state_dir.exists());
    }

    #[tokio::test]
    async fn preview_applies_pair_target_leg_weights_in_coin_order() {
        let (server, mut fixture) = setup(vec![account("0", "0")]).await;
        fixture.pair.descriptor.target_leg_weights = [Decimal::new(8, 1), Decimal::ONE];
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            None,
            &fixture.request(),
            false,
        )
        .await
        .unwrap();
        assert_eq!(report.target_notional, Decimal::new(2000, 0));
        assert_eq!(
            report.target_leg_weights,
            [Decimal::new(8, 1), Decimal::ONE]
        );
        assert_eq!(report.legs[0].target_size, Decimal::new(160, 0));
        assert_eq!(report.legs[1].target_size, Decimal::new(40, 0));
        assert_eq!(
            report.legs[0].estimated_target_notional,
            Decimal::new(1600, 0)
        );
        assert_eq!(
            report.legs[1].estimated_target_notional,
            Decimal::new(2000, 0)
        );
    }

    #[tokio::test]
    async fn selected_leg_execution_leaves_the_other_leg_unchanged() {
        let (server, fixture) = setup(vec![account("250", "-30"), account("200", "-30")]).await;
        let selected = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""s":"50""#);
            then.status(200).body(filled(11, "50", "10"));
        });
        let untouched = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#);
            then.status(500);
        });
        let mut request = fixture.request();
        request.leg_indices = [true, false];
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &request,
            true,
        )
        .await
        .unwrap();

        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(report.leg_indices, vec![0]);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::Filled);
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::NotRequired);
        assert_eq!(report.legs[1].action, "none");
        assert_eq!(report.legs[1].target_size, Decimal::new(30, 0));
        assert_eq!(report.legs[1].final_size, Some(Decimal::new(30, 0)));
        assert_eq!(selected.calls(), 1);
        assert_eq!(untouched.calls(), 0);
    }

    #[tokio::test]
    async fn below_minimum_delta_skips_only_that_leg() {
        let (server, fixture) = setup(vec![account("200.4", "-30"), account("200.4", "-40")]).await;
        let skipped = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#);
            then.status(500);
        });
        let executed = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#)
                .body_includes(r#""s":"10""#);
            then.status(200).body(filled(12, "10", "50"));
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::NotRequired);
        assert_eq!(report.legs[0].action, "none");
        assert_eq!(report.legs[0].order_qty, Decimal::ZERO);
        assert!(
            report.legs[0]
                .result
                .as_deref()
                .unwrap()
                .contains("已跳过该腿")
        );
        assert!(
            report
                .diagnostics
                .iter()
                .any(|line| line.contains("已跳过该腿"))
        );
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::Filled);
        assert_eq!(report.legs[0].final_size, Some(Decimal::new(2004, 1)));
        assert_eq!(report.legs[1].final_size, Some(Decimal::new(40, 0)));
        assert_eq!(skipped.calls(), 0);
        assert_eq!(executed.calls(), 1);
    }

    #[tokio::test]
    async fn execute_batches_reduce_first_and_checks_actual_positions() {
        let (server, fixture) = setup(vec![account("250", "-30"), account("200", "-40")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#)
                .body_includes(r#""s":"50""#)
                .body_includes(r#""s":"10""#);
            then.respond_with(|request| {
                let body: serde_json::Value = serde_json::from_str(&request.body_string()).unwrap();
                let orders = body["action"]["orders"].as_array().unwrap();
                assert_eq!(orders[0]["a"], 110000);
                assert_eq!(orders[1]["a"], 110001);
                httpmock::HttpMockResponse::builder()
                    .status(200)
                    .body(order_batch(vec![
                        fill_status(11, "50", "10"),
                        fill_status(12, "10", "50"),
                    ]))
                    .build()
            });
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(exchange.calls(), 1);
        assert_eq!(report.legs[0].final_size, Some(Decimal::new(200, 0)));
        assert_eq!(report.legs[1].final_size, Some(Decimal::new(40, 0)));
        assert!(fixture.state_dir.exists());
    }

    #[tokio::test]
    async fn batch_rejection_preserves_other_leg_result_and_allows_fresh_preview() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#);
            then.status(200).body(order_batch(vec![
                serde_json::json!({"error": "rejected"}),
                fill_status(12, "10", "50"),
            ]));
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let report = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
            .await
            .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::Rejected);
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::Filled);
        assert_eq!(report.legs[1].confirmed_qty, Decimal::TEN);
        assert_eq!(exchange.calls(), 1);
        let preview = run_adjust(&adapter, None, &fixture.request(), false)
            .await
            .unwrap();
        assert_eq!(preview.status, AdjustmentStatus::Preview);
    }

    #[tokio::test]
    async fn single_batch_error_rejects_every_leg_with_exchange_reason() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(200).body(order_batch(vec![serde_json::json!({
                "error": "Order price too far from oracle"
            })]));
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let report = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
            .await
            .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert_eq!(exchange.calls(), 1);
        for leg in &report.legs {
            assert_eq!(leg.status, AdjustmentLegStatus::Rejected);
            assert_eq!(leg.confirmed_qty, Decimal::ZERO);
            assert_eq!(
                leg.result.as_deref(),
                Some("Order price too far from oracle")
            );
        }
        let preview = run_adjust(&adapter, None, &fixture.request(), false)
            .await
            .unwrap();
        assert_eq!(preview.status, AdjustmentStatus::Preview);
    }

    #[tokio::test]
    async fn batch_deserialization_rejection_is_known_and_allows_fresh_preview() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(422).body(
                "Failed to deserialize the JSON body into the target type: action: Invalid number of decimals at line 1 column 310",
            );
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let report = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
            .await
            .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert!(
            report
                .legs
                .iter()
                .all(|leg| leg.status == AdjustmentLegStatus::Rejected)
        );
        assert!(
            report
                .diagnostics
                .iter()
                .any(|line| line.contains("Invalid number of decimals"))
        );
        assert_eq!(exchange.calls(), 1);
        let preview = run_adjust(&adapter, None, &fixture.request(), false)
            .await
            .unwrap();
        assert_eq!(preview.status, AdjustmentStatus::Preview);
    }

    #[tokio::test]
    async fn managed_execution_rechecks_both_depths_and_submits_one_batch() {
        let (server, fixture) = setup(vec![account("0", "0"), account("200", "-40")]).await;
        {
            let mut books = fixture.books.lock().unwrap();
            books
                .get_mut("xyz:NBIS")
                .unwrap()
                .push_back(("10".into(), "10.002".into()));
            books
                .get_mut("xyz:CRWV")
                .unwrap()
                .push_back(("49.998".into(), "50.002".into()));
        }
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#)
                .body_includes(r#""p":"10.01""#)
                .body_includes(r#""p":"49.95""#);
            then.status(200).body(order_batch(vec![
                fill_status(11, "200", "10.002"),
                fill_status(12, "40", "49.998"),
            ]));
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();

        assert_eq!(report.status, AdjustmentStatus::Succeeded, "{report:?}");
        assert_eq!(report.legs[0].mid_px, Decimal::TEN);
        assert_eq!(report.legs[0].protect_px, Decimal::new(10010, 3));
        assert_eq!(report.legs[1].protect_px, Decimal::new(49950, 3));
        assert_eq!(exchange.calls(), 1);
        assert_eq!(
            report.legs[0].depth.as_ref().unwrap().worst_fill_px,
            Decimal::new(10002, 3)
        );
        assert_eq!(report.max_slippage_bps, 10);
    }

    #[tokio::test]
    async fn insufficient_depth_in_plan_sends_no_orders() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        // Visible liquidity has 1000 units, while the order requires 2000.
        let mut request = fixture.request();
        request.target_notional = Decimal::new(20000, 0);
        request.max_notional = Decimal::new(25000, 0);
        let error = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &request,
            true,
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("深度不足"));
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn second_leg_depth_loss_blocks_entire_batch_before_send() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        fixture
            .books
            .lock()
            .unwrap()
            .get_mut("xyz:CRWV")
            .unwrap()
            .push_back(("49.940".into(), "50.001".into()));
        let first = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#);
            then.status(200).body(filled(11, "200", "10.001"));
        });
        let second = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#);
            then.status(500);
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::NotSent);
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::NotSent);
        assert!(report.legs[1].depth.is_none());
        assert!(
            report
                .diagnostics
                .iter()
                .any(|line| line.contains("深度不足"))
        );
        assert_eq!(first.calls(), 0);
        assert_eq!(second.calls(), 0);
    }

    #[tokio::test]
    async fn browser_rejects_policy_change_after_signing() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let wallet = test_wallet();
        let prepared = prepare_browser_adjustment(&adapter, &fixture.request(), wallet.address())
            .await
            .unwrap();
        let mut request = fixture.request();
        request.max_slippage_bps = 20;
        let error = submit_browser_adjustment(
            &adapter,
            &request,
            wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &wallet),
        )
        .await
        .unwrap_err();
        assert!(error.to_string().contains("身份或状态已变化"));
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn partial_fill_preserves_both_batch_results() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#);
            then.status(200).body(order_batch(vec![
                fill_status(11, "25", "10"),
                fill_status(12, "10", "50"),
            ]));
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Incomplete);
        assert_eq!(report.legs[0].status, AdjustmentLegStatus::PartiallyFilled);
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::Filled);
        assert_eq!(exchange.calls(), 1);
    }

    #[tokio::test]
    async fn incomplete_batch_response_marks_all_legs_unknown() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""a":110001"#);
            then.status(200).body(filled(11, "50", "10"));
        });
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &fixture.request(),
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Unknown);
        assert!(
            report
                .legs
                .iter()
                .all(|leg| leg.status == AdjustmentLegStatus::Unknown)
        );
        assert_eq!(exchange.calls(), 1);
    }

    #[tokio::test]
    async fn unknown_result_blocks_another_submission() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#);
            then.status(500).body("timeout");
        });
        let second = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#);
            then.status(200).body(filled(12, "10", "50"));
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let report = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
            .await
            .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Unknown);
        assert_eq!(second.calls(), 0);
        let error = run_adjust(&adapter, None, &fixture.request(), false)
            .await
            .unwrap_err();
        assert!(matches!(error, AdjustError::Unresolved(_)));
        assert_eq!(second.calls(), 0);
    }

    #[tokio::test]
    async fn reconciled_rejection_allows_fresh_preview() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500).body("timeout");
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let mut rejected = run_adjust(&adapter, Some(&signer()), &fixture.request(), true)
            .await
            .unwrap();
        assert_eq!(rejected.status, AdjustmentStatus::Unknown);
        rejected.status = AdjustmentStatus::Incomplete;
        for leg in &mut rejected.legs {
            leg.status = AdjustmentLegStatus::Rejected;
            leg.result = Some("交易所已拒绝，cloid 核对无订单".into());
        }
        AdjustStore::new(
            fixture.state_dir.as_path(),
            "nbis-crwv",
            USER.parse().unwrap(),
        )
        .save(&rejected)
        .unwrap();

        let preview = run_adjust(&adapter, None, &fixture.request(), false)
            .await
            .unwrap();
        assert_eq!(preview.status, AdjustmentStatus::Preview);
        assert_eq!(exchange.calls(), 1);
    }

    #[tokio::test]
    async fn no_op_execute_does_not_create_order_or_state() {
        let (server, fixture) = setup(vec![account("200", "-40")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let mut request = fixture.request();
        request.request_id = Some("123e4567-e89b-42d3-a456-426614174000");
        let report = run_adjust(
            &Adapter::with_base_url(&server.base_url()),
            Some(&signer()),
            &request,
            true,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(request.request_id, report.request_id.as_deref());
        assert!(
            report
                .diagnostics
                .iter()
                .any(|line| line.contains("无需下单"))
        );
        assert_eq!(exchange.calls(), 0);
        assert!(
            !fixture
                .state_dir
                .join("nbis-crwv")
                .join(USER)
                .join("adjust-state.json")
                .exists()
        );
    }

    static BROWSER_WALLET_SEQ: AtomicU64 = AtomicU64::new(0);

    fn test_wallet() -> PrivateKeySigner {
        let number = BROWSER_WALLET_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        PrivateKeySigner::from_str(&format!("{number:064x}")).unwrap()
    }

    fn sign_browser_requests(
        report: &AdjustmentReport,
        signer: &PrivateKeySigner,
    ) -> Vec<BrowserSignature> {
        report
            .signing_requests
            .iter()
            .map(|request| {
                let action = action_for_leg(&report.legs[request.leg_index]).unwrap();
                let signed = action
                    .sign_sync(signer, request.nonce, None, None, Chain::Mainnet)
                    .unwrap();
                BrowserSignature {
                    leg_index: request.leg_index,
                    signature: signed.signature,
                }
            })
            .collect()
    }

    #[test]
    fn browser_signature_accepts_hex_json() {
        let encoded = format!("0x{}{}1b", "11".repeat(32), "22".repeat(32));
        let json = format!(r#"[{{"leg_index":0,"signature":"{encoded}"}}]"#);
        let parsed: Vec<BrowserSignature> = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].leg_index, 0);
        let expected = encoded.parse::<Signature>().unwrap();
        assert_eq!(parsed[0].signature.r, expected.r);
        assert_eq!(parsed[0].signature.s, expected.s);
        assert_eq!(parsed[0].signature.v, expected.v);
        assert_eq!(normalize_signature(parsed[0].signature).unwrap().v, 27);
    }

    #[tokio::test]
    async fn browser_typed_data_matches_hyperliquid_signing_hash_without_exchange() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let api_wallet = test_wallet();
        let report = prepare_browser_adjustment(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.request(),
            api_wallet.address(),
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Prepared);
        assert_eq!(report.signing_requests.len(), 2);
        for request in &report.signing_requests {
            let action = action_for_leg(&report.legs[request.leg_index]).unwrap();
            let typed: TypedData = serde_json::from_value(request.typed_data.clone()).unwrap();
            assert_eq!(
                typed.eip712_signing_hash().unwrap(),
                action
                    .prehash(request.nonce, None, None, Chain::Mainnet)
                    .unwrap()
            );
        }
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn browser_adjustment_signs_and_submits_only_leg_above_minimum() {
        let (server, fixture) = setup(vec![
            account("200.4", "-30"),
            account("200.4", "-30"),
            account("200.4", "-40"),
        ])
        .await;
        let skipped = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#);
            then.status(500);
        });
        let executed = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#)
                .body_includes(r#""s":"10""#);
            then.status(200).body(filled(12, "10", "50"));
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let api_wallet = test_wallet();
        let prepared =
            prepare_browser_adjustment(&adapter, &fixture.request(), api_wallet.address())
                .await
                .unwrap();
        assert_eq!(prepared.signing_requests.len(), 1);
        assert_eq!(prepared.signing_requests[0].leg_index, 1);
        assert_eq!(prepared.legs[0].status, AdjustmentLegStatus::NotRequired);
        assert!(
            prepared.legs[0]
                .result
                .as_deref()
                .unwrap()
                .contains("已跳过该腿")
        );
        let report = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            api_wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &api_wallet),
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(report.legs[1].status, AdjustmentLegStatus::Filled);
        assert_eq!(skipped.calls(), 0);
        assert_eq!(executed.calls(), 1);
    }

    #[tokio::test]
    async fn browser_price_change_requires_new_signatures_without_exchange() {
        let (server, fixture) = setup(vec![account("0", "0")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let api_wallet = test_wallet();
        let prepared =
            prepare_browser_adjustment(&adapter, &fixture.request(), api_wallet.address())
                .await
                .unwrap();
        {
            let mut books = fixture.books.lock().unwrap();
            let queue = books.get_mut("xyz:NBIS").unwrap();
            queue.clear();
            queue.push_back(("10".into(), "10.2".into()));
        }

        let report = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            api_wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &api_wallet),
        )
        .await
        .unwrap();

        assert_eq!(report.status, AdjustmentStatus::Incomplete, "{report:?}");
        assert!(
            report
                .legs
                .iter()
                .all(|leg| leg.status == AdjustmentLegStatus::NotSent)
        );
        assert_eq!(report.legs[0].protect_px, Decimal::new(10010, 3));
        assert!(
            report
                .diagnostics
                .iter()
                .any(|line| line.contains("深度不足"))
        );
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn browser_signatures_are_recovered_and_submitted_only_once() {
        let (server, fixture) = setup(vec![
            account("250", "-30"),
            account("250", "-30"),
            account("200", "-40"),
        ])
        .await;
        let reduce = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110000"#)
                .body_includes(r#""r":true"#);
            then.status(200).body(filled(11, "50", "10"));
        });
        let increase = server.mock(|when, then| {
            when.method(httpmock::Method::POST)
                .path("/exchange")
                .body_includes(r#""a":110001"#)
                .body_includes(r#""r":false"#);
            then.status(200).body(filled(12, "10", "50"));
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let api_wallet = test_wallet();
        let prepared =
            prepare_browser_adjustment(&adapter, &fixture.request(), api_wallet.address())
                .await
                .unwrap();
        let mut signatures = sign_browser_requests(&prepared, &api_wallet);
        signatures[0].signature.v -= 27;
        let report = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            api_wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            signatures,
        )
        .await
        .unwrap();
        assert_eq!(report.status, AdjustmentStatus::Succeeded);
        assert_eq!(reduce.calls(), 1);
        assert_eq!(increase.calls(), 1);
        let replay = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            api_wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &api_wallet),
        )
        .await;
        assert!(matches!(replay, Err(AdjustError::Refused(_))));
        assert_eq!(reduce.calls(), 1);
        assert_eq!(increase.calls(), 1);
    }

    #[tokio::test]
    async fn wrong_wallet_signature_is_rejected_before_exchange() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let adapter = Adapter::with_base_url(&server.base_url());
        let api_wallet = test_wallet();
        let wrong_wallet = PrivateKeySigner::from_str(
            "0x1111111111111111111111111111111111111111111111111111111111111111",
        )
        .unwrap();
        let prepared =
            prepare_browser_adjustment(&adapter, &fixture.request(), api_wallet.address())
                .await
                .unwrap();
        let error = submit_browser_adjustment(
            &adapter,
            &fixture.request(),
            api_wallet.address(),
            prepared.action_id.as_deref().unwrap(),
            sign_browser_requests(&prepared, &wrong_wallet),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, AdjustError::Refused(_)));
        assert_eq!(exchange.calls(), 0);
    }

    #[tokio::test]
    async fn original_account_cannot_be_used_as_browser_signer() {
        let (server, fixture) = setup(vec![account("250", "-30")]).await;
        let exchange = server.mock(|when, then| {
            when.method(httpmock::Method::POST).path("/exchange");
            then.status(500);
        });
        let error = prepare_browser_adjustment(
            &Adapter::with_base_url(&server.base_url()),
            &fixture.request(),
            USER.parse().unwrap(),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, AdjustError::Refused(_)));
        assert_eq!(exchange.calls(), 0);
    }
}
