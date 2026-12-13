//! Read-only order policy. No signer, state files or writes are used here.
use hypersdk::Address;
use hypersdk::hypercore::PerpMarket;
use rust_decimal::Decimal;
use serde::Serialize;

use crate::adjust::{AdjustError, AdjustRequest, AdjustmentLeg, now_utc};
use crate::dashboard::config::{DashboardPair, LegKind};
use crate::hyperliquid::{Adapter, TradeMarket};

pub const MAX_LEVERAGE: u32 = 3;

#[derive(Debug, Serialize)]
pub struct LegSettings {
    pub coin: String,
    pub market_type: String,
    pub margin_mode: String,
    pub leverage: u32,
    pub market_max_leverage: u64,
    pub cross_available: bool,
    pub available_quote: Option<Decimal>,
    pub ready_for_increase: bool,
    pub diagnostics: Vec<String>,
}

#[derive(Serialize)]
pub struct PreflightReport {
    pub schema_version: u8,
    pub pair_id: String,
    pub network: String,
    pub config_revision: String,
    pub account_address: String,
    pub queried_at: String,
    pub policy_max_leverage: u32,
    pub ready_for_increase: bool,
    pub legs: Vec<LegSettings>,
}

pub fn cross_available(market: &PerpMarket) -> bool {
    !market.isolated_margin && market.margin_mode.is_none()
}

pub async fn read_leg(
    adapter: &Adapter,
    account: Address,
    market: &PerpMarket,
) -> Result<LegSettings, AdjustError> {
    let value = adapter.leverage_for(account, &market.name).await?;
    if !["cross", "isolated"].contains(&value.leverage_type.as_str())
        || value.value != value.value.trunc()
        || value.value < Decimal::ONE
    {
        return Err(AdjustError::Refused(format!(
            "{} 的保证金或杠杆数据非法，禁止增仓",
            market.name
        )));
    }
    let leverage: u32 = value
        .value
        .normalize()
        .to_string()
        .parse()
        .map_err(|_| AdjustError::Refused("当前杠杆超出支持范围".into()))?;
    let cross_available = cross_available(market);
    let mut diagnostics = Vec::new();
    let ready_for_increase = !market.delisted
        && leverage <= MAX_LEVERAGE
        && u64::from(leverage) <= market.max_leverage
        && value.leverage_type == if cross_available { "cross" } else { "isolated" };
    if leverage > MAX_LEVERAGE || u64::from(leverage) > market.max_leverage {
        diagnostics.push(format!(
            "{} 当前 {}x，请手动调整至不超过 {}x",
            market.name,
            leverage,
            u64::from(MAX_LEVERAGE).min(market.max_leverage)
        ));
    }
    if cross_available && value.leverage_type != "cross" {
        diagnostics.push(format!(
            "{} 支持 cross，请手动切换为全仓后再增仓",
            market.name
        ));
    }
    if !cross_available {
        diagnostics.push(format!(
            "{} 仅支持逐仓（isolated），作为 cross 规则的例外；杠杆仍不得超过 {}x",
            market.name, MAX_LEVERAGE
        ));
        if value.leverage_type != "isolated" {
            diagnostics.push("当前模式与市场限制不一致，请手动调整后重新检查".into());
        }
    }
    if market.delisted {
        diagnostics.push("市场已退市，禁止增仓".into());
    }
    Ok(LegSettings {
        coin: market.name.clone(),
        market_type: "perp".into(),
        margin_mode: value.leverage_type,
        leverage,
        market_max_leverage: market.max_leverage,
        cross_available,
        available_quote: None,
        ready_for_increase,
        diagnostics,
    })
}

async fn read_spot(
    adapter: &Adapter,
    account: Address,
    market: &hypersdk::hypercore::SpotMarket,
) -> Result<LegSettings, AdjustError> {
    let balances = adapter.spot_balances(account).await?;
    let quote = market.quote();
    let available_quote = balances
        .iter()
        .find(|balance| balance.coin == quote.name)
        .map(|balance| balance.total - balance.hold)
        .unwrap_or(Decimal::ZERO);
    if available_quote < Decimal::ZERO {
        return Err(AdjustError::Refused(format!(
            "{} 的现货可用余额非法",
            quote.name
        )));
    }
    let mut diagnostics = vec!["现货腿不使用杠杆、保证金模式或永续资金费".into()];
    if available_quote.is_zero() {
        diagnostics.push(format!("现货 {} 可用余额为 0，不能买入", quote.name));
    }
    Ok(LegSettings {
        coin: market.base().name.clone(),
        market_type: "spot".into(),
        margin_mode: "spot".into(),
        leverage: 1,
        market_max_leverage: 1,
        cross_available: false,
        available_quote: Some(available_quote),
        ready_for_increase: true,
        diagnostics,
    })
}

pub async fn collect(
    adapter: &Adapter,
    pair: &DashboardPair,
    account: Address,
    config_revision: &str,
) -> Result<PreflightReport, AdjustError> {
    let descriptor = &pair.descriptor;
    let markets = adapter.trade_markets(descriptor).await?;
    let mut legs = Vec::with_capacity(2);
    for market in &markets {
        match market {
            TradeMarket::Perp(market) => legs.push(read_leg(adapter, account, market).await?),
            TradeMarket::Spot(market) => legs.push(read_spot(adapter, account, market).await?),
        }
    }
    Ok(PreflightReport {
        schema_version: 1,
        pair_id: descriptor.id.clone(),
        network: descriptor.network.label().into(),
        config_revision: config_revision.into(),
        account_address: format!("{account}").to_lowercase(),
        queried_at: now_utc(),
        policy_max_leverage: MAX_LEVERAGE,
        ready_for_increase: legs.iter().all(|leg| leg.ready_for_increase),
        legs,
    })
}

async fn guard_spot(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    legs: &[AdjustmentLeg],
) -> Result<(), AdjustError> {
    if !request.pair.descriptor.has_spot() {
        return Ok(());
    }
    let configured = request.pair.descriptor.resolved_legs();
    let account = adapter
        .pair_account(request.account, &request.pair.descriptor)
        .await?;
    for (index, leg) in legs.iter().enumerate() {
        if configured[index].kind != LegKind::Spot || leg.order_qty.is_zero() {
            continue;
        }
        let base = account
            .spot_balances
            .iter()
            .find(|balance| balance.coin == configured[index].coin);
        let available_base = base
            .map(|balance| balance.total - balance.hold)
            .unwrap_or(Decimal::ZERO);
        if leg.action == "sell" && leg.order_qty > available_base {
            return Err(AdjustError::Refused(format!(
                "{} 现货可用数量 {available_base}，小于本次卖出 {}；请先核对冻结余额",
                leg.coin, leg.order_qty
            )));
        }
        if leg.action == "buy" {
            let quote = configured[index].quote.as_deref().unwrap_or("");
            let available_quote = account
                .spot_balances
                .iter()
                .find(|balance| balance.coin == quote)
                .map(|balance| balance.total - balance.hold)
                .unwrap_or(Decimal::ZERO);
            let required = leg.order_qty * leg.protect_px;
            if available_quote < required {
                return Err(AdjustError::Refused(format!(
                    "现货 {quote} 可用余额 {available_quote}，小于保护价最大买入金额 {required}；请先补充现货资金或降低目标"
                )));
            }
        }
    }
    Ok(())
}

pub async fn guard_increase(
    adapter: &Adapter,
    request: &AdjustRequest<'_>,
    legs: &[AdjustmentLeg],
) -> Result<(), AdjustError> {
    guard_spot(adapter, request, legs).await?;
    if !legs
        .iter()
        .any(|leg| !leg.reduce_only && leg.order_qty > Decimal::ZERO)
    {
        return Ok(());
    }
    let report = collect(
        adapter,
        request.pair,
        request.account,
        request.config_revision,
    )
    .await?;
    if !report.ready_for_increase {
        let errors: Vec<_> = report
            .legs
            .iter()
            .filter(|leg| !leg.ready_for_increase)
            .flat_map(|leg| leg.diagnostics.iter().cloned())
            .collect();
        return Err(AdjustError::Refused(format!(
            "下单前检查未通过：{}；只减仓和平仓仍可操作",
            errors.join("；")
        )));
    }
    Ok(())
}
