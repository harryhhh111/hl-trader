export class ApiError extends Error {
  readonly detail: string;

  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
    this.detail = message;
  }
}

function csrfToken(): string | null {
  const entry = document.cookie.split("; ").find((value) => value.startsWith("hl_csrf="));
  return entry ? decodeURIComponent(entry.slice("hl_csrf=".length)) : null;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!path.startsWith("/api/v1/")) {
    throw new Error("API paths must use the same-origin /api/v1/ prefix");
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const method = (init.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const csrf = csrfToken();
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }
  const response = await fetch(path, { ...init, credentials: "same-origin", headers });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError("服务返回了无效响应", response.status);
  }
  if (!response.ok) {
    const detail = payload && typeof payload === "object" && "detail" in payload
      ? (payload as { detail?: unknown }).detail
      : undefined;
    throw new ApiError(typeof detail === "string" ? detail : "请求失败", response.status);
  }
  if (!payload || typeof payload !== "object" || !("data" in payload)) {
    throw new ApiError("服务响应缺少 data", response.status);
  }
  return (payload as { data: T }).data;
}

export const sessionApi = {
  session: () => apiFetch<{
    authenticated: boolean;
    expires_at?: string;
    auth_mode?: "token" | "cloudflare_access" | "account";
    email?: string | null;
  }>("/api/v1/session"),
  accountLogin: (email: string, password: string) => apiFetch<{ authenticated: boolean; expires_at: string }>("/api/v1/session/account/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  }),
  accountRegister: (email: string, password: string) => apiFetch<{ authenticated: boolean; expires_at: string }>("/api/v1/session/account/register", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  }),
  login: (token: string) => apiFetch<{ authenticated: boolean; expires_at: string }>("/api/v1/session/login", {
    method: "POST",
    body: JSON.stringify({ token }),
  }),
  logout: () => apiFetch<{ authenticated: false }>("/api/v1/session/logout", { method: "POST" }),
};

export const hyperliquidPairsApi = {
  directory: () => apiFetch<import("@/lib/types/hyperliquid").HlPairDirectory>("/api/v1/hyperliquid/pairs"),
  portfolioExposure: () => apiFetch<import("@/lib/types/hyperliquid").HlPortfolioExposure>(
    "/api/v1/hyperliquid/portfolio/exposure",
  ),
  pairDashboard: (pairId: string) => apiFetch<import("@/lib/types/hyperliquid").HlPairSnapshot>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/dashboard`,
  ),
  tradeHistory: (pairId: string, accountAddress: string) => apiFetch<import("@/lib/types/hyperliquid").HlTradeHistory>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/trade-history?account_address=${encodeURIComponent(accountAddress)}`,
  ),
  pairRisk: (pairId: string, accountAddress: string) => apiFetch<import("@/lib/types/hyperliquid").HlPairRisk>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/risk?account_address=${encodeURIComponent(accountAddress)}`,
  ),
  savePairRisk: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    enabled: boolean;
    take_profit_usd: string | null;
    stop_loss_usd: string | null;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlPairRisk>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/risk`,
    { method: "PUT", body: JSON.stringify(body) },
  ),
  pairRebalance: (pairId: string, accountAddress: string) => apiFetch<import("@/lib/types/hyperliquid").HlPairRebalance>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/rebalance?account_address=${encodeURIComponent(accountAddress)}`,
  ),
  savePairRebalance: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    enabled: boolean;
    target_notional: string;
    threshold_pct: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlPairRebalance>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/rebalance`,
    { method: "PUT", body: JSON.stringify(body) },
  ),
  adjustmentPreflight: (pairId: string, account: string, revision: string) => apiFetch<import("@/lib/types/hyperliquid").HlOrderPreflight>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustment-preflight?${new URLSearchParams({ account_address: account, config_revision: revision })}`,
  ),
  prepareLeverage: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    leverage: number;
    margin_mode: 'cross' | 'isolated';
    expected_signer: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlLeverageReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/leverage/browser-prepare`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  submitLeverage: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    leverage: number;
    margin_mode: 'cross' | 'isolated';
    expected_signer: string;
    action_id: string;
    signature: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlLeverageReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/leverage/browser-submit`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  executeManagedLeverage: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    leverage: number;
    margin_mode: 'cross' | 'isolated';
    request_id: string;
    wallet_version: number;
    confirmation: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlLeverageReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/leverage/managed-execute`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  prepareMarginTopUp: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    expected_signer: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlMarginReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/isolated-margin/browser-prepare`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  submitMarginTopUp: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    expected_signer: string;
    action_id: string;
    signature: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlMarginReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/isolated-margin/browser-submit`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  executeManagedMarginTopUp: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    coin: string;
    request_id: string;
    wallet_version: number;
    confirmation: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlMarginReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/isolated-margin/managed-execute`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  managedMarginTopUp: (pairId: string, requestId: string) => apiFetch<import("@/lib/types/hyperliquid").HlMarginReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-executions/${encodeURIComponent(requestId)}`,
  ),
  accounts: (pairId: string) => apiFetch<import("@/lib/types/hyperliquid").HlPairAccounts>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/accounts`,
  ),
  addAccount: (pairId: string, label: string, address: string) => apiFetch<import("@/lib/types/hyperliquid").HlPairAccount>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/accounts`,
    { method: "POST", body: JSON.stringify({ label, address }) },
  ),
  activateAccount: (pairId: string, accountId: number) => apiFetch<import("@/lib/types/hyperliquid").HlPairAccount>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/accounts/${accountId}/activate`,
    { method: "PUT" },
  ),
  adjustmentQuote: (pairId: string, configRevision: string) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentQuote>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustment-quote?config_revision=${encodeURIComponent(configRevision)}`,
  ),
  previewAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/preview`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  executeAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
    confirmation: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/execute`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  prepareBrowserAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
    expected_signer: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/browser-prepare`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  submitBrowserAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
    expected_signer: string;
    action_id: string;
    signatures: { leg_index: number; signature: string }[];
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/browser-submit`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  managedWallet: (pairId: string, accountAddress: string) => apiFetch<import("@/lib/types/hyperliquid").HlManagedWallet>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/api-wallet?account_address=${encodeURIComponent(accountAddress)}`,
  ),
  walletChallenge: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    operation: 'save' | 'rotate' | 'delete';
  }) => apiFetch<import("@/lib/types/hyperliquid").HlWalletChallenge>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/api-wallet/challenge`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  saveManagedWallet: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    payload: Record<string, unknown>;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlManagedWallet>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/api-wallet`,
    { method: "PUT", body: JSON.stringify(body) },
  ),
  deleteManagedWallet: (pairId: string, body: {
    account_address: string;
    config_revision: string;
    operation: 'delete';
    challenge_id: string;
    wallet_address: string;
    wallet_version: number;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlManagedWallet>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/api-wallet/delete`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  previewManagedAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
    request_id: string;
    wallet_version: number;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-preview`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  executeManagedAdjustment: (pairId: string, body: {
    target_notional: string;
    account_address: string;
    config_revision: string;
    leg_indices?: number[];
    target_leg_weights?: [string, string];
    max_slippage_bps?: number;
    request_id: string;
    wallet_version: number;
    confirmation: string;
  }) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-execute`,
    { method: "POST", body: JSON.stringify(body) },
  ),
  managedAdjustment: (pairId: string, requestId: string) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-executions/${encodeURIComponent(requestId)}`,
  ),
  resolveManagedAdjustmentNotSent: (pairId: string, requestId: string) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-executions/${encodeURIComponent(requestId)}/resolve-not-sent`,
    { method: "POST" },
  ),
  reconcileManagedAdjustmentRejection: (pairId: string, requestId: string) => apiFetch<import("@/lib/types/hyperliquid").HlAdjustmentReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-executions/${encodeURIComponent(requestId)}/reconcile-rejection`,
    { method: "POST" },
  ),
  managedLeverage: (pairId: string, requestId: string) => apiFetch<import("@/lib/types/hyperliquid").HlLeverageReport>(
    `/api/v1/hyperliquid/pairs/${encodeURIComponent(pairId)}/adjustments/managed-executions/${encodeURIComponent(requestId)}`,
  ),
  announcements: () => apiFetch<import("@/lib/types/hyperliquid").HlV2Announcements>("/api/v1/hyperliquid/announcements"),
};

export const watchlistApi = {
  list: () => apiFetch<import("@/lib/types/watchlist").WatchItem[]>("/api/v1/watchlist?include_disabled=true"),
  add: (item: import("@/lib/types/watchlist").NewWatchItem) =>
    apiFetch<{ id: number; security_id: number; action: "created" | "restored" }>("/api/v1/watchlist", {
      method: "POST",
      body: JSON.stringify(item),
    }),
  disable: (itemId: number) => apiFetch<{ id: number; enabled: false }>(`/api/v1/watchlist/${itemId}`, { method: "DELETE" }),
  restore: (itemId: number) => apiFetch<{ id: number; enabled: true }>(`/api/v1/watchlist/${itemId}/restore`, { method: "POST" }),
  save: (item: Pick<import("@/lib/types/watchlist").WatchItem, "id" | "group_name" | "note" | "research_url" | "sort_order">) =>
    apiFetch<{ id: number }>(`/api/v1/watchlist/${item.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        group_name: item.group_name,
        note: item.note,
        research_url: item.research_url,
        sort_order: item.sort_order,
      }),
    }),
  quotes: (market: import("@/lib/types/common").Market, codes: string[]) =>
    apiFetch<import("@/lib/types/watchlist").QuoteBatch>("/api/v1/watchlist/quotes", {
      method: "POST",
      body: JSON.stringify({ market, codes }),
    }),
  suggest: (item: { market: import("@/lib/types/common").Market; stock_code: string; stock_name: string }) =>
    apiFetch<import("@/lib/types/watchlist").WatchSuggestion>("/api/v1/watchlist/suggest", {
      method: "POST",
      body: JSON.stringify(item),
    }),
  announcements: (days = 7) => apiFetch<import("@/lib/types/watchlist").AnnouncementSummary>(`/api/v1/watchlist/announcements?days=${days}`),
  itemAnnouncements: (itemId: number, params: { days?: number; offset?: number; limit?: number; source?: string } = {}) => {
    const query = new URLSearchParams({
      days: String(params.days ?? 90),
      offset: String(params.offset ?? 0),
      limit: String(params.limit ?? 20),
      source: params.source ?? "all",
    });
    return apiFetch<import("@/lib/types/watchlist").AnnouncementDetail>(`/api/v1/watchlist/${itemId}/announcements?${query}`);
  },
};

export const newsApi = {
  feed: (params: { date?: string; stock?: string; kind?: string; offset?: number; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.date) query.set("date", params.date);
    if (params.stock) query.set("stock", params.stock);
    query.set("kind", params.kind ?? "all");
    query.set("offset", String(params.offset ?? 0));
    query.set("limit", String(params.limit ?? 200));
    return apiFetch<import("@/lib/types/news").NewsFeed>(`/api/v1/news/feed?${query}`);
  },
  pinned: () => apiFetch<import("@/lib/types/news").NewsPinned>("/api/v1/news/pinned"),
};
