import { randomUUID } from "node:crypto";

import { HttpError } from "../../common/http-error.js";
import { env } from "../../config/env.js";

export interface SslCommerzConfig {
  storeId: string;
  storePassword: string;
  isLive: boolean;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  ipnUrl: string;
}

export interface SslCommerzOverrides {
  storeId?: string;
  storePassword?: string;
  isLive?: boolean;
  serverPublicUrl?: string;
  clientUrl?: string;
}

export function getSslCommerzConfig(overrides: SslCommerzOverrides = {}): SslCommerzConfig {
  const storeId = overrides.storeId ?? env.sslCommerzStoreId;
  const storePassword = overrides.storePassword ?? env.sslCommerzStorePassword;
  const serverPublicUrl = (overrides.serverPublicUrl ?? env.serverPublicUrl)?.replace(/\/+$/, "");

  if (!storeId || !storePassword || !serverPublicUrl) {
    throw new HttpError(
      503,
      "Payment is not configured. SSLCommerz credentials and SERVER_PUBLIC_URL are required.",
    );
  }

  return {
    storeId,
    storePassword,
    isLive: overrides.isLive ?? env.sslCommerzIsLive,
    successUrl: `${serverPublicUrl}/api/payments/callback/success`,
    failUrl: `${serverPublicUrl}/api/payments/callback/fail`,
    cancelUrl: `${serverPublicUrl}/api/payments/callback/cancel`,
    ipnUrl: `${serverPublicUrl}/api/payments/callback/ipn`,
  };
}

export function sslCommerzSessionUrl(isLive: boolean): string {
  return isLive
    ? "https://securepay.sslcommerz.com/gwprocess/v4/api.php"
    : "https://sandbox.sslcommerz.com/gwprocess/v4/api.php";
}

export function sslCommerzValidationUrl(isLive: boolean): string {
  return isLive
    ? "https://securepay.sslcommerz.com/validator/api/validationserverAPI.php"
    : "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php";
}

export function generateTranId(): string {
  const unique = randomUUID().replace(/-/g, "").slice(0, 12);
  return `KH-${Date.now().toString(36).toUpperCase()}-${unique}`.slice(0, 30);
}

export interface InitiateSslSessionInput {
  amount: number;
  currency: string;
  tranId: string;
  orderId: string;
  customer: {
    name: string;
    email: string;
    phone: string;
    address: string;
    city: string;
  };
  config: SslCommerzConfig;
  fetchImpl?: typeof fetch;
}

export async function initiateSslSession(input: InitiateSslSessionInput): Promise<{ gatewayUrl: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const form = new URLSearchParams({
    store_id: input.config.storeId,
    store_passwd: input.config.storePassword,
    total_amount: input.amount.toFixed(2),
    currency: input.currency,
    tran_id: input.tranId,
    product_category: "general",
    product_name: "KrishiHaat harvest pre-order",
    product_profile: "general",
    success_url: input.config.successUrl,
    fail_url: input.config.failUrl,
    cancel_url: input.config.cancelUrl,
    ipn_url: input.config.ipnUrl,
    cus_name: input.customer.name,
    cus_email: input.customer.email,
    cus_phone: input.customer.phone,
    cus_add1: input.customer.address,
    cus_city: input.customer.city,
    cus_country: "Bangladesh",
    shipping_method: "NO",
    num_of_item: "1",
    value_a: input.orderId,
  });

  let response: Response;
  try {
    response = await fetchImpl(sslCommerzSessionUrl(input.config.isLive), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(30_000) : undefined,
    });
  } catch {
    throw new HttpError(502, "Payment gateway is unavailable right now.");
  }

  if (!response.ok) {
    throw new HttpError(502, "Payment gateway could not start checkout.");
  }

  const payload = (await response.json().catch(() => null)) as
    | { status?: string; GatewayPageURL?: string }
    | null;

  if (payload?.status !== "SUCCESS" || !payload.GatewayPageURL) {
    throw new HttpError(502, "Payment gateway could not start checkout.");
  }

  return { gatewayUrl: payload.GatewayPageURL };
}

export interface GatewayValidation {
  status: string;
  tranId: string;
  valId: string;
  amount: number;
  currency: string;
  currencyType?: string;
  currencyAmount?: number;
  bankTranId?: string;
  /** Payment method returned by SSLCommerz (e.g. bKash, VISA). */
  cardType?: string;
}

export async function validateWithGateway(
  valId: string,
  config: SslCommerzConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<GatewayValidation> {
  const url = new URL(sslCommerzValidationUrl(config.isLive));
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", config.storeId);
  url.searchParams.set("store_passwd", config.storePassword);
  url.searchParams.set("v", "1");
  url.searchParams.set("format", "json");

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(30_000) : undefined,
    });
  } catch {
    throw new HttpError(502, "Payment validation is unavailable right now.");
  }

  if (!response.ok) {
    throw new HttpError(502, "Payment validation is unavailable right now.");
  }

  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!payload) {
    throw new HttpError(502, "Payment validation returned an invalid response.");
  }

  return {
    status: typeof payload.status === "string" ? payload.status : "",
    tranId: typeof payload.tran_id === "string" ? payload.tran_id : "",
    valId: typeof payload.val_id === "string" ? payload.val_id : valId,
    amount: Number(payload.amount ?? NaN),
    currency: typeof payload.currency === "string" ? payload.currency : "",
    currencyType: typeof payload.currency_type === "string" ? payload.currency_type : undefined,
    currencyAmount:
      payload.currency_amount !== undefined ? Number(payload.currency_amount) : undefined,
    bankTranId: typeof payload.bank_tran_id === "string" ? payload.bank_tran_id : undefined,
    cardType: typeof payload.card_type === "string" ? payload.card_type : undefined,
  };
}

export interface ExpectedPayment {
  tranId: string;
  amount: number;
  currency: string;
}

export function evaluateValidation(validation: GatewayValidation, expected: ExpectedPayment): boolean {
  const status = validation.status.toUpperCase();
  if (status !== "VALID" && status !== "VALIDATED") {
    return false;
  }

  if (validation.tranId !== expected.tranId) {
    return false;
  }

  if (!Number.isFinite(validation.amount) || Math.abs(validation.amount - expected.amount) > 0.005) {
    return false;
  }

  if (validation.currency.toUpperCase() !== expected.currency.toUpperCase()) {
    return false;
  }

  if (validation.currencyType && validation.currencyType.toUpperCase() !== expected.currency.toUpperCase()) {
    return false;
  }

  if (
    validation.currencyAmount !== undefined &&
    (!Number.isFinite(validation.currencyAmount) ||
      Math.abs(validation.currencyAmount - expected.amount) > 0.005)
  ) {
    return false;
  }

  return true;
}
