// server.js – SezaCash Haiti Reseller API + Admin Dashboard (FULL + FIXED, NO BIND)
// ---------------------------------------------------------------------------
// ✅ Production + Sandbox support (Reloadly)
// ✅ Operator auto-detect for Haiti numbers
// ✅ Internal wallet in HTG per APPROVED agent
// ✅ Agent enters gross HTG; system sends net HTG (minus commission)
// ✅ All topups stored in SQLite per reseller (agent)
// ✅ Reloadly charged + DingConnect backup rail
//
// ✅ MonCash wallet deposits (Digicel MonCash Button OAuth):
//    - OAuth: POST /Api/oauth/token (client_credentials)   ✅ FIXED: Basic Auth HEADER (not creds-in-URL)
//    - CreatePayment: POST /Api/v1/CreatePayment with Bearer token
//    - Redirect URL: /Moncash-middleware/Payment/Redirect?token=...
//    - POST /api/reseller/wallet/moncash-request => returns {redirectUrl, reference, rechargeId}
//    - GET /api/moncash/return => stores gateway return data (still pending until verified/admin)
//    - GET /api/moncash/cancel
//    - Admin: GET /api/admin/wallet-recharges
//    - Admin: PATCH /api/admin/wallet-recharges/:id => CONFIRMED/REJECTED + auto-credit ONCE
//
// ✅ Route aliases: mounted on /api AND /
// ✅ CRITICAL FIX: alias routes are NOT redirects anymore (prevents /api/api/... loops)
//
// 🔥 FIX FOR YOUR “PROVIDERS TOGGLES NOT STABLE”:
//   ✅ Stable persisted PROVIDER MODE:
//     - providerMode: "auto" | "reloadly_only" | "ding_only" | "custom" | "off"
//   ✅ Legacy toggles kept: reloadlyEnabled/dingEnabled for backward compatibility
//   ✅ Persisted in DB
//
// 🔥 DING FIXES:
//   - Haiti MSISDN for Ding: 509XXXXXXXX (digits only)
//   - USD enforced, 2 decimals, min 0.01
//   - operatorHint-based SKUs
//   - Retries on transient failures
//   - Sanitized DistributorRef (prevents 400 ParameterInvalid DistributorRef)
//   - /api/admin/ding-test
//   - /api/admin/ding-balance currency fixes
//   - Built-in Ding OAuth matches curl (x-www-form-urlencoded)
//
// ✅ ADDED:
//   - Admin Profit Report: GET /api/admin/profit-report
//   - forceProvider support on /topup/ht: { forceProvider: "reloadly" | "ding" }
//   - RELOADLY_FORCE_DING_ONLY supported
//
// ✅ CRITICAL FIX FOR YOUR ADMIN UI (404s):
//   - Adds GET/POST /api/admin/providers (+ aliases /provider-flags, /config/providers)
//   - Adds GET /api/admin/agent-logins (alias)
//   - Adds GET /api/admin/topups
//   - Adds GET /api/admin/recharges
//   - Adds GET /api/admin/transactions
//   - Adds GET /api/admin/history
//   - POST aliases for admin topup routes:
//     /api/admin/topup
//     /api/admin/send-topup
//     /api/admin/super-topup
//     /api/admin/topups/send
//
// ✅ MonCash debug:
//   - GET /api/admin/moncash-test
//   - GET /api/admin/moncash-verify?ref=...
//
// ✅ Reloadly FIX:
//   - recipientPhone.number must be LOCAL 8 digits
//   - useLocalAmount=true for Haiti
//   - /api/admin/reloadly-balance
//
// ✅ BIDIRECTIONAL FALLBACK:
//   - Reloadly -> Ding (default)
//   - Ding -> Reloadly (if Ding primary/forced)
//
// ✅ NEW: /api/admin/overview (KPIs)
// ✅ NEW: /api/admin/moncash-deposits (alias)
// ---------------------------------------------------------------------------

const path = require("path");
const fs = require("fs");
const dotenvPath = path.join(__dirname, ".env");
const dotenvResult = require("dotenv").config({ path: dotenvPath });
const DOTENV_PARSED =
  dotenvResult && dotenvResult.parsed && typeof dotenvResult.parsed === "object"
    ? dotenvResult.parsed
    : {};

const express = require("express");
const cors = require("cors");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
let StripeCtor = null;
try {
  StripeCtor = require("stripe");
} catch {
  StripeCtor = null;
}

// ✅ Fetch compatibility: Node 18+ has global fetch; otherwise dynamic import node-fetch
const fetchFn =
  typeof fetch === "function"
    ? fetch.bind(globalThis)
    : (...args) => import("node-fetch").then((m) => (m.default || m)(...args));

/* ======================================================
   ✅ HARD-CODE CONFIG (defaults)  ✅
====================================================== */
const HARD_CODED = {
  SEZACASH_ENV: "production", // "production" | "sandbox"
  PORT: 9090,
  HOST: "0.0.0.0",

  ADMIN_API_KEY: "",

  AGENT_MARGIN_PERCENT: 10,
  INITIAL_BALANCE_HTG: 10000,
  FALLBACK_FX_HTG_PER_UNIT: 130,
  BOUTIK_LOW_STOCK_THRESHOLD: 5,

  // Reloadly
  RELOADLY_LIVE_CLIENT_ID: "",
  RELOADLY_LIVE_CLIENT_SECRET: "",
  RELOADLY_SANDBOX_CLIENT_ID: "",
  RELOADLY_SANDBOX_CLIENT_SECRET: "",

  // DingConnect
  DING_CLIENT_ID: "",
  DING_CLIENT_SECRET: "",
  DING_API_BASE: "https://api.dingconnect.com/api/V1",
  DING_IDP_URL: "https://idp.ding.com/connect/token",
  DING_SEND_CURRENCY_ISO: "USD",
  DING_SKUS_HT: { DIGICEL: "HT_DC_TopUp", NATCOM: "HT_NM_TopUp" },

  // MonCash
  MONCASH_ENV: "sandbox",
  MONCASH_CLIENT_ID: "",
  MONCASH_CLIENT_SECRET: "",
  MONCASH_API_BASE: "",
  MONCASH_GATEWAY_BASE: "",
  MONCASH_SCOPE: "read,write",
  MONCASH_POS_FEE_PERCENT: 2,
  MONCASH_POS_MIN_FEE_HTG: 0,
  MONCASH_REQUIRE_RESELLER_ACCOUNT: false,
  MONCASH_PAYOUT_MODE: "auto", // auto | api_only | manual_only
  MONCASH_TRANSFER_URL: "",
  MONCASH_PREFUNDED_STATUS_URL: "",
  MONCASH_PREFUNDED_BALANCE_URL: "",
  MONCASH_CUSTOMER_STATUS_URL: "",

  // Airalo eSIM (Partner API)
  AIRALO_API_BASE: "https://partners-api.airalo.com",
  AIRALO_CLIENT_ID: "",
  AIRALO_CLIENT_SECRET: "",
  AIRALO_DEFAULT_LANG: "en",


  PUBLIC_BASE_URL: "https://api.seza.cash",
  MONCASH_RETURN_URL: "",
  MONCASH_CANCEL_URL: "",
  RESELLER_PORTAL_URL: "https://sezacash.com/reseller.html",

  GSHEET_WEBHOOK_URL: "",
  CORS_ALLOWED_ORIGINS: "",

  // SezaPay wallet funding via Zelle (manual transfer + memo code matching)
  SEZAPAY_ZELLE_BUSINESS_EMAIL: "eximestanley@yahoo.com",
  SEZAPAY_ZELLE_BUSINESS_NAME: "Seza App LLC",
  SEZAPAY_ZELLE_BUSINESS_PHONE: "",
  SEZAPAY_ZELLE_WEBHOOK_KEY: "",
  SEZAPAY_ZELLE_INTENT_TTL_SEC: 259200, // 72h
  SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL: "",
  SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL: "",
  SEZAPAY_ZELLE_REDIRECT_URL: "https://www.zellepay.com/",

  RELOADLY_FORCE_DING_ONLY: false,

  // ✅ New default providers mode
  PROVIDER_MODE: "auto", // auto | reloadly_only | ding_only | custom | off

  // Safety: cap list endpoints to avoid huge payloads
  MAX_LIST_LIMIT: 200,
};

function envOr(def, key) {
  const vRaw = process.env[key];
  const v =
    vRaw !== undefined && vRaw !== null && String(vRaw).trim() !== ""
      ? vRaw
      : DOTENV_PARSED[key];
  if (v === undefined || v === null || String(v).trim() === "") return def;
  return v;
}
function envBoolOr(def, key) {
  const vRaw = process.env[key];
  const v =
    vRaw !== undefined && vRaw !== null && String(vRaw).trim() !== ""
      ? vRaw
      : DOTENV_PARSED[key];
  if (v === undefined || v === null || String(v).trim() === "") return def;
  return String(v).trim() === "1" || String(v).trim().toLowerCase() === "true";
}
function envNumOr(def, key) {
  const vRaw = process.env[key];
  const v =
    vRaw !== undefined && vRaw !== null && String(vRaw).trim() !== ""
      ? vRaw
      : DOTENV_PARSED[key];
  if (v === undefined || v === null || String(v).trim() === "") return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

// Optional external ding client module
let dingClient = null;
try {
  dingClient = require("./dingClient");
} catch {
  dingClient = null;
}

const DING_CLIENT_ID = envOr(HARD_CODED.DING_CLIENT_ID, "DING_CLIENT_ID");
const DING_CLIENT_SECRET = envOr(HARD_CODED.DING_CLIENT_SECRET, "DING_CLIENT_SECRET");
const DING_API_BASE = envOr(HARD_CODED.DING_API_BASE, "DING_API_BASE").replace(/\/+$/, "");
const DING_IDP_URL = envOr(HARD_CODED.DING_IDP_URL, "DING_IDP_URL").replace(/\/+$/, "");
const DING_SEND_CURRENCY_ISO = (envOr(HARD_CODED.DING_SEND_CURRENCY_ISO, "DING_SEND_CURRENCY_ISO").trim() || "USD");

const DING_SKUS_HT = {
  DIGICEL: envOr(HARD_CODED.DING_SKUS_HT.DIGICEL, "DING_SKU_HT_DIGICEL") || "HT_DC_TopUp",
  NATCOM: envOr(HARD_CODED.DING_SKUS_HT.NATCOM, "DING_SKU_HT_NATCOM") || "HT_NM_TopUp",
};
const DING_CONFIGURED = !!(DING_CLIENT_ID && DING_CLIENT_SECRET);

const app = express();
app.set("trust proxy", true);

/* ======================================================
   🔥 ENV MODE (Reloadly)
====================================================== */
const ENV =
  String(envOr(HARD_CODED.SEZACASH_ENV, "SEZACASH_ENV")).trim() === "production"
    ? "production"
    : "sandbox";

const AUTH_URL = "https://auth.reloadly.com/oauth/token";
const AIRTIME_BASE = ENV === "production" ? "https://topups.reloadly.com" : "https://topups-sandbox.reloadly.com";
const AUDIENCE = AIRTIME_BASE;

const CLIENT_ID =
  ENV === "production"
    ? (envOr(HARD_CODED.RELOADLY_LIVE_CLIENT_ID, "RELOADLY_LIVE_CLIENT_ID") || "")
    : (envOr(HARD_CODED.RELOADLY_SANDBOX_CLIENT_ID, "RELOADLY_SANDBOX_CLIENT_ID") ||
      envOr("", "RELOADLY_CLIENT_ID") ||
      "");

const CLIENT_SECRET =
  ENV === "production"
    ? (envOr(HARD_CODED.RELOADLY_LIVE_CLIENT_SECRET, "RELOADLY_LIVE_CLIENT_SECRET") || "")
    : (envOr(HARD_CODED.RELOADLY_SANDBOX_CLIENT_SECRET, "RELOADLY_SANDBOX_CLIENT_SECRET") ||
      envOr("", "RELOADLY_CLIENT_SECRET") ||
      "");

const RELOADLY_CONFIGURED = !!(CLIENT_ID && CLIENT_SECRET);

const RELOADLY_FORCE_DING_ONLY = envBoolOr(HARD_CODED.RELOADLY_FORCE_DING_ONLY, "RELOADLY_FORCE_DING_ONLY");
const PORT = envNumOr(HARD_CODED.PORT, "PORT");
const HOST = String(envOr(HARD_CODED.HOST, "HOST") || "0.0.0.0").trim() || "0.0.0.0";
const MAX_LIST_LIMIT = envNumOr(HARD_CODED.MAX_LIST_LIMIT, "MAX_LIST_LIMIT");

const AGENT_MARGIN_PERCENT = envNumOr(HARD_CODED.AGENT_MARGIN_PERCENT, "AGENT_MARGIN_PERCENT");
const INITIAL_BALANCE_HTG = envNumOr(HARD_CODED.INITIAL_BALANCE_HTG, "INITIAL_BALANCE_HTG");
const FALLBACK_FX_HTG_PER_UNIT = envNumOr(HARD_CODED.FALLBACK_FX_HTG_PER_UNIT, "FALLBACK_FX_HTG_PER_UNIT");
const BOUTIK_LOW_STOCK_THRESHOLD = Math.max(
  0,
  Math.floor(envNumOr(HARD_CODED.BOUTIK_LOW_STOCK_THRESHOLD, "BOUTIK_LOW_STOCK_THRESHOLD"))
);

const ADMIN_API_KEY = envOr(HARD_CODED.ADMIN_API_KEY, "ADMIN_API_KEY") || "";
const GSHEET_WEBHOOK_URL = envOr(HARD_CODED.GSHEET_WEBHOOK_URL, "GSHEET_WEBHOOK_URL") || "";
const CORS_ALLOWED_ORIGINS = String(
  envOr(HARD_CODED.CORS_ALLOWED_ORIGINS, "CORS_ALLOWED_ORIGINS") || ""
).trim();
const OPENAI_API_KEY = String(envOr("", "OPENAI_API_KEY") || "").trim();
const OPENAI_MODEL = String(envOr("gpt-4o-mini", "OPENAI_MODEL") || "gpt-4o-mini").trim();
const OPENAI_BASE_URL = String(
  envOr("https://api.openai.com/v1", "OPENAI_BASE_URL") || "https://api.openai.com/v1"
)
  .trim()
  .replace(/\/+$/, "");
const OPENAI_TIMEOUT_MS = Math.max(5000, envNumOr(30000, "OPENAI_TIMEOUT_MS"));
const OPENAI_CONFIGURED = !!OPENAI_API_KEY;

/* ======================================================
   Airalo eSIM (Partner API)
====================================================== */
const AIRALO_API_BASE = String(
  envOr(HARD_CODED.AIRALO_API_BASE, "AIRALO_API_BASE") || "https://partners-api.airalo.com"
)
  .trim()
  .replace(/\/+$/, "")
  .replace(/\/v2$/i, "");
const AIRALO_CLIENT_ID = String(envOr(HARD_CODED.AIRALO_CLIENT_ID, "AIRALO_CLIENT_ID") || "").trim();
const AIRALO_CLIENT_SECRET = String(
  envOr(HARD_CODED.AIRALO_CLIENT_SECRET, "AIRALO_CLIENT_SECRET") || ""
).trim();
const AIRALO_DEFAULT_LANG = String(
  envOr(HARD_CODED.AIRALO_DEFAULT_LANG, "AIRALO_DEFAULT_LANG") || "en"
).trim();
const AIRALO_CONFIGURED = !!(AIRALO_CLIENT_ID && AIRALO_CLIENT_SECRET);

/* ======================================================
   ✅ MonCash Digicel Button (OAuth Bearer)
====================================================== */
const MONCASH_ENV = String(envOr(HARD_CODED.MONCASH_ENV, "MONCASH_ENV") || "sandbox").trim();
const MONCASH_CLIENT_ID = String(envOr(HARD_CODED.MONCASH_CLIENT_ID, "MONCASH_CLIENT_ID") || "").trim();
const MONCASH_CLIENT_SECRET = String(envOr(HARD_CODED.MONCASH_CLIENT_SECRET, "MONCASH_CLIENT_SECRET") || "").trim();
const MONCASH_SCOPE = String(envOr(HARD_CODED.MONCASH_SCOPE, "MONCASH_SCOPE") || "read,write").trim();
const MONCASH_REQUIRE_RESELLER_ACCOUNT = envBoolOr(
  HARD_CODED.MONCASH_REQUIRE_RESELLER_ACCOUNT,
  "MONCASH_REQUIRE_RESELLER_ACCOUNT"
);

const MONCASH_API_BASE = (
  envOr(HARD_CODED.MONCASH_API_BASE, "MONCASH_API_BASE") ||
  (MONCASH_ENV === "live"
    ? "https://moncashbutton.digicelgroup.com/Api"
    : "https://sandbox.moncashbutton.digicelgroup.com/Api")
).replace(/\/+$/, "");

const MONCASH_GATEWAY_BASE = (
  envOr(HARD_CODED.MONCASH_GATEWAY_BASE, "MONCASH_GATEWAY_BASE") ||
  (MONCASH_ENV === "live"
    ? "https://moncashbutton.digicelgroup.com/Moncash-middleware"
    : "https://sandbox.moncashbutton.digicelgroup.com/Moncash-middleware")
).replace(/\/+$/, "");

const MONCASH_TOKEN_URL = `${MONCASH_API_BASE}/oauth/token`;
const MONCASH_CREATE_URL = `${MONCASH_API_BASE}/v1/CreatePayment`;
const MONCASH_VERIFY_URL = `${MONCASH_API_BASE}/v1/RetrieveOrderPayment`;
const MONCASH_VERIFY_TX_URL = `${MONCASH_API_BASE}/v1/RetrieveTransactionPayment`;
const MONCASH_TRANSFER_URL = String(
  envOr(HARD_CODED.MONCASH_TRANSFER_URL, "MONCASH_TRANSFER_URL") || `${MONCASH_API_BASE}/v1/Transfert`
).replace(/\/+$/, "");
const MONCASH_PREFUNDED_STATUS_URL = String(
  envOr(HARD_CODED.MONCASH_PREFUNDED_STATUS_URL, "MONCASH_PREFUNDED_STATUS_URL") ||
  `${MONCASH_API_BASE}/v1/PrefundedTransactionStatus`
).replace(/\/+$/, "");
const MONCASH_PREFUNDED_BALANCE_URL = String(
  envOr(HARD_CODED.MONCASH_PREFUNDED_BALANCE_URL, "MONCASH_PREFUNDED_BALANCE_URL") ||
  `${MONCASH_API_BASE}/v1/PrefundedBalance`
).replace(/\/+$/, "");
const MONCASH_CUSTOMER_STATUS_URL = String(
  envOr(HARD_CODED.MONCASH_CUSTOMER_STATUS_URL, "MONCASH_CUSTOMER_STATUS_URL") ||
  `${MONCASH_API_BASE}/v1/CustomerStatus`
).replace(/\/+$/, "");
const MONCASH_PAYOUT_MODE = String(
  envOr(HARD_CODED.MONCASH_PAYOUT_MODE, "MONCASH_PAYOUT_MODE") || "auto"
).trim().toLowerCase();

const PUBLIC_BASE_URL = String(envOr(HARD_CODED.PUBLIC_BASE_URL, "PUBLIC_BASE_URL") || "https://api.seza.cash").replace(/\/+$/, "");
const MONCASH_RETURN_URL = String(envOr(HARD_CODED.MONCASH_RETURN_URL, "MONCASH_RETURN_URL") || `${PUBLIC_BASE_URL}/api/moncash/return`).trim();
const MONCASH_CANCEL_URL = String(envOr(HARD_CODED.MONCASH_CANCEL_URL, "MONCASH_CANCEL_URL") || `${PUBLIC_BASE_URL}/api/moncash/cancel`).trim();
const RESELLER_PORTAL_URL = String(envOr(HARD_CODED.RESELLER_PORTAL_URL, "RESELLER_PORTAL_URL") || "https://sezacash.com/reseller.html").trim();
const STRIPE_SECRET_KEY = String(envOr("", "STRIPE_SECRET_KEY") || "").trim();
const STRIPE_PUBLISHABLE_KEY = String(
  envOr("", "STRIPE_PUBLISHABLE_KEY") || ""
).trim();
const STRIPE_WEBHOOK_SECRET = String(
  envOr("", "STRIPE_WEBHOOK_SECRET") || ""
).trim();
const STRIPE_CURRENCY = String(
  envOr("", "STRIPE_CURRENCY") || "usd"
).trim().toLowerCase();
const STRIPE_SUCCESS_URL = String(
  envOr("", "STRIPE_SUCCESS_URL") ||
    `${PUBLIC_BASE_URL}/stripe/success`
).trim();
const STRIPE_CANCEL_URL = String(
  envOr("", "STRIPE_CANCEL_URL") ||
    `${PUBLIC_BASE_URL}/stripe/cancel`
).trim();

const STRIPE_CONFIGURED = !!(StripeCtor && STRIPE_SECRET_KEY);
const stripe = STRIPE_CONFIGURED
  ? new StripeCtor(STRIPE_SECRET_KEY, { apiVersion: "2024-06-20" })
  : null;
const SEZAPAY_ZELLE_BUSINESS_EMAIL = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_BUSINESS_EMAIL, "SEZAPAY_ZELLE_BUSINESS_EMAIL") || ""
).trim();
const SEZAPAY_ZELLE_BUSINESS_NAME = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_BUSINESS_NAME, "SEZAPAY_ZELLE_BUSINESS_NAME") || "Seza App LLC"
).trim();
const SEZAPAY_ZELLE_BUSINESS_PHONE = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_BUSINESS_PHONE, "SEZAPAY_ZELLE_BUSINESS_PHONE") || ""
).trim();
const SEZAPAY_ZELLE_WEBHOOK_KEY = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_WEBHOOK_KEY, "SEZAPAY_ZELLE_WEBHOOK_KEY") || ""
).trim();
const SEZAPAY_ZELLE_INTENT_TTL_SEC = clampInt(
  envNumOr(HARD_CODED.SEZAPAY_ZELLE_INTENT_TTL_SEC, "SEZAPAY_ZELLE_INTENT_TTL_SEC"),
  300,
  60 * 60 * 24 * 14,
  HARD_CODED.SEZAPAY_ZELLE_INTENT_TTL_SEC
);
const SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL, "SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL") || ""
).trim();
const SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL, "SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL") || ""
).trim();
const SEZAPAY_ZELLE_REDIRECT_URL = String(
  envOr(HARD_CODED.SEZAPAY_ZELLE_REDIRECT_URL, "SEZAPAY_ZELLE_REDIRECT_URL") || "https://www.zellepay.com/"
).trim();

/* ======================================================
   Logs
====================================================== */
console.log("===========================================");
console.log(`  SezaCash API MODE: ${ENV.toUpperCase()}`);
console.log(`  Airtime Base: ${AIRTIME_BASE}`);
console.log(`  Reloadly configured: ${RELOADLY_CONFIGURED ? "YES" : "NO"} (ENV=${ENV})`);
console.log(`  Ding configured: ${DING_CONFIGURED ? "YES" : "NO"}`);
console.log(`  Ding API base: ${DING_API_BASE}`);
console.log(`  Ding IDP url: ${DING_IDP_URL}`);
console.log(`  Ding SKUs: DIGICEL=${DING_SKUS_HT.DIGICEL} NATCOM=${DING_SKUS_HT.NATCOM}`);
console.log(`  Airalo configured: ${AIRALO_CONFIGURED ? "YES" : "NO"}`);
console.log(`  Airalo API base: ${AIRALO_API_BASE}/v2`);
console.log(`  Stripe configured: ${STRIPE_CONFIGURED ? "YES" : "NO"}`);
console.log(`  Reloadly force Ding only: ${RELOADLY_FORCE_DING_ONLY ? "YES" : "NO"}`);
console.log(`  MonCash env: ${MONCASH_ENV}`);
console.log(`  MonCash API: ${MONCASH_API_BASE}`);
console.log(`  MonCash payout mode: ${MONCASH_PAYOUT_MODE}`);
console.log("===========================================");

const STRIPE_ZERO_DECIMAL_CURRENCIES = new Set([
  "bif",
  "clp",
  "djf",
  "gnf",
  "jpy",
  "kmf",
  "krw",
  "mga",
  "pyg",
  "rwf",
  "ugx",
  "vnd",
  "vuv",
  "xaf",
  "xof",
  "xpf",
]);

const AIRALO_FALLBACK_COUNTRIES = Object.freeze([
  { code: "AR", name: "Argentina" },
  { code: "AU", name: "Australia" },
  { code: "BH", name: "Bahrain" },
  { code: "BR", name: "Brazil" },
  { code: "CA", name: "Canada" },
  { code: "CL", name: "Chile" },
  { code: "CO", name: "Colombia" },
  { code: "DE", name: "Germany" },
  { code: "DO", name: "Dominican Republic" },
  { code: "ES", name: "Spain" },
  { code: "FR", name: "France" },
  { code: "GB", name: "United Kingdom" },
  { code: "GR", name: "Greece" },
  { code: "HT", name: "Haiti" },
  { code: "IE", name: "Ireland" },
  { code: "IN", name: "India" },
  { code: "IT", name: "Italy" },
  { code: "JP", name: "Japan" },
  { code: "KR", name: "South Korea" },
  { code: "MX", name: "Mexico" },
  { code: "NL", name: "Netherlands" },
  { code: "PA", name: "Panama" },
  { code: "PE", name: "Peru" },
  { code: "PT", name: "Portugal" },
  { code: "TR", name: "Turkey" },
  { code: "US", name: "United States" },
]);

const AIRALO_FALLBACK_COUNTRY_NAME_BY_CODE = Object.freeze(
  AIRALO_FALLBACK_COUNTRIES.reduce((acc, row) => {
    acc[row.code] = row.name;
    return acc;
  }, {})
);

function stripeCurrencyOrDefault(raw) {
  const c = String(raw || STRIPE_CURRENCY || "usd").trim().toLowerCase();
  return c || "usd";
}

function stripeAmountToMinor(rawAmount, currency) {
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cc = stripeCurrencyOrDefault(currency);
  if (STRIPE_ZERO_DECIMAL_CURRENCIES.has(cc)) return Math.round(amount);
  return Math.round(amount * 100);
}

/* ======================================================
   Middleware (CORS + JSON + static)
====================================================== */
const BASE_ALLOWED_ORIGINS = new Set([
  "http://localhost:9090",
  "http://127.0.0.1:9090",
  "http://localhost:5500",
  "https://sezacash.com",
  "https://www.sezacash.com",
  "https://seza.cash",
  "https://www.seza.cash",
  "https://sezapay.com",
  "https://www.sezapay.com",
  "https://api.seza.cash",
]);

const EXTRA_ALLOWED_ORIGINS = new Set(
  String(CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

function isAllowedAwsStaticOrigin(origin) {
  if (!origin) return false;
  return (
    /^https:\/\/[a-z0-9.-]+\.amplifyapp\.com$/i.test(origin) ||
    /^https:\/\/[a-z0-9.-]+\.cloudfront\.net$/i.test(origin) ||
    /^https:\/\/[a-z0-9.-]+\.s3\.amazonaws\.com$/i.test(origin) ||
    /^https:\/\/[a-z0-9.-]+\.s3[.-][a-z0-9-]+\.amazonaws\.com$/i.test(origin) ||
    /^https:\/\/[a-z0-9.-]+\.s3-website[.-][a-z0-9-]+\.amazonaws\.com$/i.test(origin)
  );
}

function isCorsAllowedOrigin(origin) {
  if (!origin || origin === "null") return true;
  if (BASE_ALLOWED_ORIGINS.has(origin) || EXTRA_ALLOWED_ORIGINS.has(origin)) return true;

  const isLocalDevOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (isLocalDevOrigin) return true;

  if (isAllowedAwsStaticOrigin(origin)) return true;
  return false;
}

app.use(
  cors({
    origin: function (origin, callback) {
      if (isCorsAllowedOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
  })
);

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

// Admin UI (outside /public)
app.get(["/admin", "/admin.html"], (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

// Simple root route
app.get("/", (req, res) => {
  res.type("html").send(
    `<h1>SezaCash Haiti API</h1>
     <p>Status: OK</p>
     <p>ENV: ${ENV}</p>
     <p>PORT: ${PORT}</p>
     <p>Try: <code>/api/health</code> or <code>/health</code></p>`
  );
});

// Sender API page
app.get(["/sender", "/sender-api", "/admin/sender", "/admin/sender-api"], (req, res) => {
  res.sendFile(path.join(__dirname, "public", "sender_api.html"));
});

/* ======================================================
   DATABASE INIT
====================================================== */
const dbPath = path.join(__dirname, "sezacash.db");
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

function getDbHealth(){
  try {
    db.prepare("select 1 as ok").get();
    const sizeBytes = fs.statSync(dbPath).size;
    const walPath = dbPath + "-wal";
    const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    return { ok: true, path: dbPath, sizeBytes, walBytes };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

// Tables
db.prepare(`
  CREATE TABLE IF NOT EXISTS topups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    msisdn TEXT NOT NULL,
    client_amount_htg REAL NOT NULL,
    sent_amount_htg REAL NOT NULL,
    agent_debit_htg REAL NOT NULL,
    margin_htg REAL NOT NULL,
    product_type TEXT NOT NULL DEFAULT 'airtime',
    operator_name TEXT,
    reloadly_id TEXT,
    reloadly_amount_usd REAL,
    reloadly_profit_usd REAL,
    reloadly_currency TEXT,
    source TEXT,
    status TEXT,
    created_at TEXT,
    created_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

let insertTopupStmt = null;
function getInsertTopupStmt() {
  if (!insertTopupStmt) {
    insertTopupStmt = db.prepare(`
      INSERT INTO topups (
        reseller_id,
        agent_name,
        msisdn,
        client_amount_htg,
        sent_amount_htg,
        agent_debit_htg,
        margin_htg,
        product_type,
        operator_name,
        reloadly_id,
        reloadly_amount_usd,
        reloadly_profit_usd,
        reloadly_currency,
        source,
        status,
        created_at,
        created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
  }
  return insertTopupStmt;
}

db.prepare(`
  CREATE TABLE IF NOT EXISTS esim_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_ref TEXT NOT NULL UNIQUE,
    reseller_id TEXT,
    agent_name TEXT,
    package_id TEXT,
    package_name TEXT,
    country_code TEXT,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price_usd REAL,
    total_price_usd REAL,
    currency TEXT,
    payment_method TEXT,
    payment_status TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    airalo_order_id TEXT,
    airalo_iccid TEXT,
    request_payload TEXT,
    response_payload TEXT,
    error_message TEXT,
    created_at TEXT,
    created_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS resellers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL UNIQUE,
    agent_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    balance_htg REAL NOT NULL DEFAULT 0,
    moncash_balance_htg REAL NOT NULL DEFAULT 0,
    margin_percent REAL,
    created_at TEXT,
    created_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS agent_logins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL UNIQUE,
    access_code TEXT NOT NULL UNIQUE,
    agent_name TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    can_sezapay INTEGER NOT NULL DEFAULT 0,
    can_unibank INTEGER NOT NULL DEFAULT 0,
    can_sogebank INTEGER NOT NULL DEFAULT 0,
    can_esim INTEGER NOT NULL DEFAULT 0,
    can_moncash INTEGER NOT NULL DEFAULT 0,
    can_natcash INTEGER NOT NULL DEFAULT 0,
    can_topup INTEGER NOT NULL DEFAULT 1,
    can_boutik INTEGER NOT NULL DEFAULT 1,
    can_remit INTEGER NOT NULL DEFAULT 1,
    can_carnet_plus INTEGER NOT NULL DEFAULT 0,
    can_transfer INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    created_ts INTEGER,
    last_login_ts INTEGER,
    last_seen_ts INTEGER,
    last_ip TEXT,
    last_device TEXT,
    last_session_token TEXT,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS carnet_plus_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_number TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    pin_hash TEXT,
    qr_token TEXT NOT NULL,
    owner_reseller_id TEXT,
    owner_agent_name TEXT,
    balance REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    created_ts INTEGER,
    updated_at TEXT,
    updated_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_carnet_plus_accounts_phone ON carnet_plus_accounts(phone)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_carnet_plus_accounts_updated_ts ON carnet_plus_accounts(updated_ts DESC, created_ts DESC)`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS carnet_plus_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_ref TEXT NOT NULL UNIQUE,
    receipt_no TEXT NOT NULL,
    account_number TEXT NOT NULL,
    entry_type TEXT NOT NULL,
    amount REAL NOT NULL,
    balance_after REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    verification_mode TEXT,
    verification_ref TEXT,
    actor_name TEXT,
    actor_reseller_id TEXT,
    actor_access_code TEXT,
    note TEXT,
    created_at TEXT,
    created_ts INTEGER
  )
`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_carnet_plus_ledger_account_ts ON carnet_plus_ledger(account_number, created_ts DESC, id DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_carnet_plus_ledger_actor_ts ON carnet_plus_ledger(actor_reseller_id, created_ts DESC)`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS reseller_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    full_name TEXT NOT NULL,
    business_name TEXT NOT NULL,
    whatsapp TEXT NOT NULL,
    email TEXT NOT NULL,
    city TEXT NOT NULL,
    business_type TEXT NOT NULL,
    daily_volume TEXT NOT NULL,
    notes TEXT,
    status TEXT NOT NULL,
    chat_link TEXT,
    created_at TEXT,
    created_ts INTEGER
  )
`).run();

// Reseller profiles (profil complet)
db.prepare(`
  CREATE TABLE IF NOT EXISTS reseller_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL UNIQUE,
    full_name TEXT,
    business_name TEXT,
    phone TEXT,
    email TEXT,
    city TEXT,
    address TEXT,
    nif TEXT,
    cin TEXT,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER
  )
`).run();

// Boutik business profile + product catalog (per reseller)
db.prepare(`
  CREATE TABLE IF NOT EXISTS boutik_profiles (
    reseller_id TEXT PRIMARY KEY,
    business_name TEXT NOT NULL DEFAULT '',
    business_category TEXT NOT NULL DEFAULT '',
    pos_fee_percent REAL,
    currency TEXT NOT NULL DEFAULT 'USD',
    require_profile INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS boutik_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    barcode TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    unit_price REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    stock_qty INTEGER NOT NULL DEFAULT 0,
    image_url TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT,
    UNIQUE(reseller_id, barcode)
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS boutik_sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    sale_ref TEXT NOT NULL,
    total_usd REAL,
    total_htg REAL,
    currency TEXT NOT NULL DEFAULT 'USD',
    payment_method TEXT,
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    created_at TEXT,
    created_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT,
    UNIQUE(reseller_id, sale_ref)
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS boutik_sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL,
    reseller_id TEXT NOT NULL,
    barcode TEXT,
    product_name TEXT NOT NULL,
    category TEXT,
    quantity INTEGER NOT NULL,
    unit_price REAL NOT NULL,
    line_total REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    created_at TEXT,
    created_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS boutik_category_fees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    category TEXT NOT NULL,
    fee_percent REAL NOT NULL DEFAULT 0,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT,
    UNIQUE(reseller_id, category)
  )
`).run();

// Per-reseller MonCash credentials (agent's own existing account)
db.prepare(`
  CREATE TABLE IF NOT EXISTS moncash_accounts (
    reseller_id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    client_secret TEXT NOT NULL,
    scope TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_ts INTEGER,
    updated_ts INTEGER
  )
`).run();

// SezaPay wallet (USD) + Zelle matching
db.prepare(`
  CREATE TABLE IF NOT EXISTS sezapay_wallets (
    reseller_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    deposit_code TEXT NOT NULL UNIQUE,
    balance_usd REAL NOT NULL DEFAULT 0,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS sezapay_wallet_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    reseller_id TEXT NOT NULL,
    type TEXT NOT NULL,
    amount_usd REAL NOT NULL,
    balance_before REAL NOT NULL,
    balance_after REAL NOT NULL,
    sender_name TEXT,
    memo_code TEXT,
    status TEXT NOT NULL DEFAULT 'completed',
    source_event_id INTEGER,
    receipt_url TEXT,
    receipt_status TEXT NOT NULL DEFAULT 'pending',
    notification_status TEXT NOT NULL DEFAULT 'pending',
    notification_error TEXT,
    cash_payout_status TEXT NOT NULL DEFAULT 'PENDING',
    cash_payout_ts INTEGER,
    cash_payout_by TEXT,
    receiver_name TEXT,
    receiver_phone TEXT,
    cash_payout_note TEXT,
    created_at TEXT,
    created_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS sezapay_zelle_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_tx_id TEXT,
    event_fingerprint TEXT NOT NULL UNIQUE,
    sender_name TEXT,
    amount_usd REAL NOT NULL,
    memo_raw TEXT,
    memo_code TEXT,
    deposit_at TEXT,
    deposit_ts INTEGER,
    status TEXT NOT NULL DEFAULT 'RECEIVED',
    matched_user_id TEXT,
    matched_reseller_id TEXT,
    matched_transaction_id TEXT,
    matched_intent_id TEXT,
    raw_payload TEXT,
    created_ts INTEGER,
    updated_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS sezapay_zelle_intents (
    intent_id TEXT PRIMARY KEY,
    reseller_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    deposit_code TEXT NOT NULL,
    expected_amount_usd REAL,
    status TEXT NOT NULL DEFAULT 'WAITING_CONFIRMATION',
    created_ts INTEGER NOT NULL,
    updated_ts INTEGER NOT NULL,
    expires_ts INTEGER,
    confirmed_tx_id TEXT,
    confirmed_event_id INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS sezapay_sender_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_ref TEXT NOT NULL UNIQUE,
    reseller_id TEXT,
    user_id TEXT,
    sender_name TEXT,
    sender_phone TEXT,
    amount_usd REAL NOT NULL,
    deposit_code TEXT NOT NULL,
    memo_text TEXT NOT NULL,
    zelle_business_email TEXT,
    zelle_business_phone TEXT,
    redirect_primary_url TEXT,
    status TEXT NOT NULL DEFAULT 'STARTED',
    created_at TEXT,
    created_ts INTEGER
  )
`).run();

// MonCash deposits
db.prepare(`
  CREATE TABLE IF NOT EXISTS wallet_recharges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    agent_name TEXT,
    amount_htg REAL NOT NULL,
    net_credit_htg REAL,

    provider TEXT NOT NULL DEFAULT 'moncash',
    moncash_reference TEXT,
    payer_phone TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',

    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER,

    credited_ts INTEGER,
    credited_tx TEXT,
    credited_by TEXT,

    gateway_raw TEXT,
    gateway_txid TEXT,

    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

// MonCash cash-outs (agent gives cash to customer and debits internal wallet)
db.prepare(`
  CREATE TABLE IF NOT EXISTS moncash_cashouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    agent_name TEXT,
    customer_phone TEXT,
    customer_name TEXT,
    amount_htg REAL NOT NULL,
    fee_htg REAL NOT NULL DEFAULT 0,
    wallet_debit_htg REAL NOT NULL,
    agent_profit_htg REAL NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'manual',
    gateway_txid TEXT,
    gateway_raw TEXT,
    reference TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'PENDING',
    notes TEXT,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER,
    wallet_debited_ts INTEGER,
    wallet_debited_by TEXT,
    wallet_refunded_ts INTEGER,
    wallet_refunded_by TEXT,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS remittances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mtcn TEXT NOT NULL UNIQUE,
    sender_name TEXT,
    sender_phone TEXT,
    receiver_name TEXT,
    receiver_phone TEXT,
    amount_htg REAL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    notes TEXT,
    created_at TEXT,
    created_ts INTEGER,
    updated_ts INTEGER,
    created_by TEXT,
    received_by TEXT,
    paid_by TEXT,
    paid_ts INTEGER
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS reseller_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    access_code TEXT,
    session_token TEXT NOT NULL UNIQUE,
    login_ts INTEGER NOT NULL,
    last_seen_ts INTEGER NOT NULL,
    logout_ts INTEGER,
    ip TEXT,
    user_agent TEXT,
    device_info TEXT,
    app_version TEXT,
    platform TEXT,
    is_active INTEGER NOT NULL DEFAULT 1
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS reseller_location_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reseller_id TEXT NOT NULL,
    session_token TEXT,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy_m REAL,
    speed_mps REAL,
    heading_deg REAL,
    altitude_m REAL,
    app_state TEXT,
    battery_level REAL,
    is_charging INTEGER,
    consent_version TEXT,
    ip TEXT,
    device_info TEXT,
    created_ts INTEGER NOT NULL
  )
`).run();

db.prepare(`
  CREATE TABLE IF NOT EXISTS reseller_last_locations (
    reseller_id TEXT PRIMARY KEY,
    session_token TEXT,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy_m REAL,
    speed_mps REAL,
    heading_deg REAL,
    altitude_m REAL,
    app_state TEXT,
    battery_level REAL,
    is_charging INTEGER,
    consent_version TEXT,
    ip TEXT,
    device_info TEXT,
    updated_ts INTEGER NOT NULL
  )
`).run();

db.prepare(`CREATE INDEX IF NOT EXISTS idx_remittances_status_ts ON remittances(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_remittances_mtcn ON remittances(mtcn)`).run();

db.prepare(`CREATE INDEX IF NOT EXISTS idx_wallet_recharges_status_ts ON wallet_recharges(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_wallet_recharges_ref ON wallet_recharges(moncash_reference)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_moncash_cashouts_reseller_ts ON moncash_cashouts(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_moncash_cashouts_status_ts ON moncash_cashouts(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_esim_tx_reseller_ts ON esim_transactions(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_esim_tx_status_ts ON esim_transactions(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_esim_tx_airalo_order ON esim_transactions(airalo_order_id)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_products_reseller_ts ON boutik_products(reseller_id, updated_ts DESC, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_products_reseller_category ON boutik_products(reseller_id, category)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_products_reseller_barcode ON boutik_products(reseller_id, barcode)`).run();
try {
  db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_products_stock ON boutik_products(reseller_id, stock_qty)`).run();
} catch {
  // Older DBs may not have stock_qty yet; migration below will add it.
}
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_category_fees_reseller_ts ON boutik_category_fees(reseller_id, updated_ts DESC, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_category_fees_reseller_category ON boutik_category_fees(reseller_id, category)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_sales_reseller_ts ON boutik_sales(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_sales_ref ON boutik_sales(reseller_id, sale_ref)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_sale_items_reseller_ts ON boutik_sale_items(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_boutik_sale_items_product ON boutik_sale_items(reseller_id, product_name)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_wallet_tx_reseller_ts ON sezapay_wallet_transactions(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_wallet_tx_status_ts ON sezapay_wallet_transactions(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_wallet_tx_cash_payout_status ON sezapay_wallet_transactions(cash_payout_status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_zelle_deposits_status_ts ON sezapay_zelle_deposits(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_zelle_deposits_memo_code ON sezapay_zelle_deposits(memo_code)`).run();
db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sezapay_zelle_deposits_fingerprint ON sezapay_zelle_deposits(event_fingerprint)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_zelle_intents_reseller_ts ON sezapay_zelle_intents(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_zelle_intents_status_ts ON sezapay_zelle_intents(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_sezapay_sender_requests_code_ts ON sezapay_sender_requests(deposit_code, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_reseller_sessions_reseller_last_seen ON reseller_sessions(reseller_id, last_seen_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_reseller_sessions_token ON reseller_sessions(session_token)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_reseller_location_points_reseller_ts ON reseller_location_points(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_reseller_location_points_session_ts ON reseller_location_points(session_token, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_reseller_last_locations_updated_ts ON reseller_last_locations(updated_ts DESC)`).run();

// ------------------------------------------------------
// ✅ Providers flags (persisted across restarts)
// ------------------------------------------------------
db.prepare(`
  CREATE TABLE IF NOT EXISTS provider_flags (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_ts INTEGER NOT NULL
  )
`).run();

/* ======================================================
   AUTO MIGRATIONS
====================================================== */
function hasColumn(tableName, colName) {
  try {
    const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return cols.some((c) => String(c.name).toLowerCase() === String(colName).toLowerCase());
  } catch {
    return false;
  }
}

(function migrateWalletRecharges() {
  try {
    if (!hasColumn("wallet_recharges", "provider")) {
      db.prepare(`ALTER TABLE wallet_recharges ADD COLUMN provider TEXT NOT NULL DEFAULT 'moncash'`).run();
      console.log("✅ Migration: added wallet_recharges.provider");
    }
    if (!hasColumn("wallet_recharges", "gateway_raw")) {
      db.prepare(`ALTER TABLE wallet_recharges ADD COLUMN gateway_raw TEXT`).run();
      console.log("✅ Migration: added wallet_recharges.gateway_raw");
    }
    if (!hasColumn("wallet_recharges", "gateway_txid")) {
      db.prepare(`ALTER TABLE wallet_recharges ADD COLUMN gateway_txid TEXT`).run();
      console.log("✅ Migration: added wallet_recharges.gateway_txid");
    }
    if (!hasColumn("wallet_recharges", "deleted_ts")) {
      db.prepare(`ALTER TABLE wallet_recharges ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added wallet_recharges.deleted_ts");
    }
    if (!hasColumn("wallet_recharges", "deleted_by")) {
      db.prepare(`ALTER TABLE wallet_recharges ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added wallet_recharges.deleted_by");
    }
    db.prepare(`UPDATE wallet_recharges SET provider='moncash' WHERE provider IS NULL OR provider=''`).run();
  } catch (e) {
    console.warn("⚠️ Migration wallet_recharges warning:", e.message);
  }
})();

(function migrateSezapayWalletTables() {
  try {
    if (!hasColumn("sezapay_wallet_transactions", "receipt_status")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN receipt_status TEXT NOT NULL DEFAULT 'pending'`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.receipt_status");
    }
    if (!hasColumn("sezapay_wallet_transactions", "notification_status")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN notification_status TEXT NOT NULL DEFAULT 'pending'`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.notification_status");
    }
    if (!hasColumn("sezapay_wallet_transactions", "notification_error")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN notification_error TEXT`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.notification_error");
    }
    if (!hasColumn("sezapay_wallet_transactions", "source_event_id")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN source_event_id INTEGER`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.source_event_id");
    }
    if (!hasColumn("sezapay_wallet_transactions", "cash_payout_status")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN cash_payout_status TEXT NOT NULL DEFAULT 'PENDING'`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.cash_payout_status");
    }
    if (!hasColumn("sezapay_wallet_transactions", "cash_payout_ts")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN cash_payout_ts INTEGER`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.cash_payout_ts");
    }
    if (!hasColumn("sezapay_wallet_transactions", "cash_payout_by")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN cash_payout_by TEXT`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.cash_payout_by");
    }
    if (!hasColumn("sezapay_wallet_transactions", "receiver_name")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN receiver_name TEXT`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.receiver_name");
    }
    if (!hasColumn("sezapay_wallet_transactions", "receiver_phone")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN receiver_phone TEXT`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.receiver_phone");
    }
    if (!hasColumn("sezapay_wallet_transactions", "cash_payout_note")) {
      db.prepare(`ALTER TABLE sezapay_wallet_transactions ADD COLUMN cash_payout_note TEXT`).run();
      console.log("✅ Migration: added sezapay_wallet_transactions.cash_payout_note");
    }
    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET cash_payout_status = CASE
         WHEN LOWER(type) = 'deposit_zelle' THEN 'PENDING'
         ELSE 'N/A'
       END
       WHERE cash_payout_status IS NULL OR TRIM(cash_payout_status) = ''`
    ).run();
    if (!hasColumn("sezapay_zelle_deposits", "event_fingerprint")) {
      db.prepare(`ALTER TABLE sezapay_zelle_deposits ADD COLUMN event_fingerprint TEXT`).run();
      console.log("✅ Migration: added sezapay_zelle_deposits.event_fingerprint");
    }
    if (!hasColumn("sezapay_zelle_deposits", "raw_payload")) {
      db.prepare(`ALTER TABLE sezapay_zelle_deposits ADD COLUMN raw_payload TEXT`).run();
      console.log("✅ Migration: added sezapay_zelle_deposits.raw_payload");
    }
    if (!hasColumn("sezapay_zelle_deposits", "matched_intent_id")) {
      db.prepare(`ALTER TABLE sezapay_zelle_deposits ADD COLUMN matched_intent_id TEXT`).run();
      console.log("✅ Migration: added sezapay_zelle_deposits.matched_intent_id");
    }
    if (!hasColumn("sezapay_zelle_intents", "expires_ts")) {
      db.prepare(`ALTER TABLE sezapay_zelle_intents ADD COLUMN expires_ts INTEGER`).run();
      console.log("✅ Migration: added sezapay_zelle_intents.expires_ts");
    }
    if (!hasColumn("sezapay_zelle_intents", "confirmed_event_id")) {
      db.prepare(`ALTER TABLE sezapay_zelle_intents ADD COLUMN confirmed_event_id INTEGER`).run();
      console.log("✅ Migration: added sezapay_zelle_intents.confirmed_event_id");
    }
  } catch (e) {
    console.warn("⚠️ Migration sezapay wallet warning:", e.message);
  }
})();

(function migrateMoncashCashouts() {
  try {
    if (!hasColumn("moncash_cashouts", "provider")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN provider TEXT NOT NULL DEFAULT 'manual'`).run();
      console.log("✅ Migration: added moncash_cashouts.provider");
    }
    if (!hasColumn("moncash_cashouts", "gateway_txid")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN gateway_txid TEXT`).run();
      console.log("✅ Migration: added moncash_cashouts.gateway_txid");
    }
    if (!hasColumn("moncash_cashouts", "gateway_raw")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN gateway_raw TEXT`).run();
      console.log("✅ Migration: added moncash_cashouts.gateway_raw");
    }
    if (!hasColumn("moncash_cashouts", "wallet_debited_ts")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN wallet_debited_ts INTEGER`).run();
      console.log("✅ Migration: added moncash_cashouts.wallet_debited_ts");
    }
    if (!hasColumn("moncash_cashouts", "wallet_debited_by")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN wallet_debited_by TEXT`).run();
      console.log("✅ Migration: added moncash_cashouts.wallet_debited_by");
    }
    if (!hasColumn("moncash_cashouts", "wallet_refunded_ts")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN wallet_refunded_ts INTEGER`).run();
      console.log("✅ Migration: added moncash_cashouts.wallet_refunded_ts");
    }
    if (!hasColumn("moncash_cashouts", "wallet_refunded_by")) {
      db.prepare(`ALTER TABLE moncash_cashouts ADD COLUMN wallet_refunded_by TEXT`).run();
      console.log("✅ Migration: added moncash_cashouts.wallet_refunded_by");
    }

    db.prepare(`UPDATE moncash_cashouts SET provider='manual' WHERE provider IS NULL OR provider=''`).run();
    db.prepare(`
      UPDATE moncash_cashouts
      SET wallet_debited_ts = created_ts
      WHERE (wallet_debited_ts IS NULL OR wallet_debited_ts = 0)
        AND UPPER(IFNULL(status,'')) = 'SUCCESS'
    `).run();
  } catch (e) {
    console.warn("⚠️ Migration moncash_cashouts warning:", e.message);
  }
})();

(function migrateSoftDeleteColumns() {
  try {
    if (!hasColumn("topups", "product_type")) {
      db.prepare(`ALTER TABLE topups ADD COLUMN product_type TEXT NOT NULL DEFAULT 'airtime'`).run();
      console.log("✅ Migration: added topups.product_type");
    }
    db.prepare(`UPDATE topups SET product_type = 'airtime' WHERE product_type IS NULL OR TRIM(product_type) = ''`).run();

    if (!hasColumn("topups", "deleted_ts")) {
      db.prepare(`ALTER TABLE topups ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added topups.deleted_ts");
    }
    if (!hasColumn("topups", "deleted_by")) {
      db.prepare(`ALTER TABLE topups ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added topups.deleted_by");
    }

    if (!hasColumn("resellers", "deleted_ts")) {
      db.prepare(`ALTER TABLE resellers ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added resellers.deleted_ts");
    }
    if (!hasColumn("resellers", "deleted_by")) {
      db.prepare(`ALTER TABLE resellers ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added resellers.deleted_by");
    }
    if (!hasColumn("resellers", "margin_percent")) {
      db.prepare(`ALTER TABLE resellers ADD COLUMN margin_percent REAL`).run();
      console.log("✅ Migration: added resellers.margin_percent");
    }
    if (!hasColumn("resellers", "moncash_balance_htg")) {
      db.prepare(`ALTER TABLE resellers ADD COLUMN moncash_balance_htg REAL NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added resellers.moncash_balance_htg");
    }

    if (!hasColumn("agent_logins", "deleted_ts")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added agent_logins.deleted_ts");
    }
    if (!hasColumn("agent_logins", "deleted_by")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added agent_logins.deleted_by");
    }
    if (!hasColumn("agent_logins", "can_remit")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_remit INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added agent_logins.can_remit");
    }
    if (!hasColumn("agent_logins", "can_carnet_plus")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_carnet_plus INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_carnet_plus");
    }
    if (!hasColumn("carnet_plus_accounts", "owner_reseller_id")) {
      db.prepare(`ALTER TABLE carnet_plus_accounts ADD COLUMN owner_reseller_id TEXT`).run();
      console.log("✅ Migration: added carnet_plus_accounts.owner_reseller_id");
    }
    if (!hasColumn("carnet_plus_accounts", "owner_agent_name")) {
      db.prepare(`ALTER TABLE carnet_plus_accounts ADD COLUMN owner_agent_name TEXT`).run();
      console.log("✅ Migration: added carnet_plus_accounts.owner_agent_name");
    }
    if (!hasColumn("agent_logins", "can_transfer")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_transfer INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_transfer");
    }
    if (!hasColumn("agent_logins", "can_sezapay")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_sezapay INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_sezapay");
    }
    if (!hasColumn("agent_logins", "can_unibank")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_unibank INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_unibank");
    }
    if (!hasColumn("agent_logins", "can_sogebank")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_sogebank INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_sogebank");
    }
    if (!hasColumn("agent_logins", "can_esim")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_esim INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_esim");
    }
    if (!hasColumn("agent_logins", "can_moncash")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_moncash INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_moncash");
    }
    if (!hasColumn("agent_logins", "can_natcash")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_natcash INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added agent_logins.can_natcash");
    }
    if (!hasColumn("agent_logins", "can_topup")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_topup INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added agent_logins.can_topup");
    }
    if (!hasColumn("agent_logins", "can_boutik")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN can_boutik INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added agent_logins.can_boutik");
    }
    if (!hasColumn("agent_logins", "last_login_ts")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN last_login_ts INTEGER`).run();
      console.log("✅ Migration: added agent_logins.last_login_ts");
    }
    if (!hasColumn("agent_logins", "last_seen_ts")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN last_seen_ts INTEGER`).run();
      console.log("✅ Migration: added agent_logins.last_seen_ts");
    }
    if (!hasColumn("agent_logins", "last_ip")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN last_ip TEXT`).run();
      console.log("✅ Migration: added agent_logins.last_ip");
    }
    if (!hasColumn("agent_logins", "last_device")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN last_device TEXT`).run();
      console.log("✅ Migration: added agent_logins.last_device");
    }
    if (!hasColumn("agent_logins", "last_session_token")) {
      db.prepare(`ALTER TABLE agent_logins ADD COLUMN last_session_token TEXT`).run();
      console.log("✅ Migration: added agent_logins.last_session_token");
    }
  } catch (e) {
    console.warn("⚠️ Migration soft-delete warning:", e.message);
  }
})();

try {
  if (hasColumn("carnet_plus_accounts", "owner_reseller_id")) {
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_carnet_plus_accounts_owner ON carnet_plus_accounts(owner_reseller_id, updated_ts DESC)`).run();
  }
} catch (e) {
  console.warn("⚠️ Index carnet_plus_accounts_owner warning:", e.message);
}

(function migrateEsimTransactions() {
  try {
    if (!hasColumn("esim_transactions", "payment_method")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN payment_method TEXT`).run();
      console.log("✅ Migration: added esim_transactions.payment_method");
    }
    if (!hasColumn("esim_transactions", "payment_status")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN payment_status TEXT`).run();
      console.log("✅ Migration: added esim_transactions.payment_status");
    }
    if (!hasColumn("esim_transactions", "status")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN status TEXT NOT NULL DEFAULT 'PENDING'`).run();
      console.log("✅ Migration: added esim_transactions.status");
    }
    if (!hasColumn("esim_transactions", "airalo_order_id")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN airalo_order_id TEXT`).run();
      console.log("✅ Migration: added esim_transactions.airalo_order_id");
    }
    if (!hasColumn("esim_transactions", "airalo_iccid")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN airalo_iccid TEXT`).run();
      console.log("✅ Migration: added esim_transactions.airalo_iccid");
    }
    if (!hasColumn("esim_transactions", "request_payload")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN request_payload TEXT`).run();
      console.log("✅ Migration: added esim_transactions.request_payload");
    }
    if (!hasColumn("esim_transactions", "response_payload")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN response_payload TEXT`).run();
      console.log("✅ Migration: added esim_transactions.response_payload");
    }
    if (!hasColumn("esim_transactions", "error_message")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN error_message TEXT`).run();
      console.log("✅ Migration: added esim_transactions.error_message");
    }
    if (!hasColumn("esim_transactions", "deleted_ts")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added esim_transactions.deleted_ts");
    }
    if (!hasColumn("esim_transactions", "deleted_by")) {
      db.prepare(`ALTER TABLE esim_transactions ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added esim_transactions.deleted_by");
    }
    db.prepare(`UPDATE esim_transactions SET status='PENDING' WHERE status IS NULL OR TRIM(status) = ''`).run();
  } catch (e) {
    console.warn("⚠️ Migration esim_transactions warning:", e.message);
  }
})();

(function migrateBoutikCatalog() {
  try {
    if (!hasColumn("boutik_profiles", "currency")) {
      db.prepare(`ALTER TABLE boutik_profiles ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'`).run();
      console.log("✅ Migration: added boutik_profiles.currency");
    }
    if (!hasColumn("boutik_profiles", "require_profile")) {
      db.prepare(`ALTER TABLE boutik_profiles ADD COLUMN require_profile INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added boutik_profiles.require_profile");
    }
    if (!hasColumn("boutik_profiles", "updated_ts")) {
      db.prepare(`ALTER TABLE boutik_profiles ADD COLUMN updated_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_profiles.updated_ts");
    }
    if (!hasColumn("boutik_profiles", "use_category_fees")) {
      db.prepare(`ALTER TABLE boutik_profiles ADD COLUMN use_category_fees INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added boutik_profiles.use_category_fees");
    }
    db.prepare(`UPDATE boutik_profiles SET currency='USD' WHERE currency IS NULL OR TRIM(currency) = ''`).run();
    db.prepare(`
      UPDATE boutik_profiles
      SET require_profile = 1
      WHERE require_profile IS NULL
    `).run();
    db.prepare(`
      UPDATE boutik_profiles
      SET use_category_fees = 0
      WHERE use_category_fees IS NULL
    `).run();

    if (!hasColumn("boutik_products", "currency")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'`).run();
      console.log("✅ Migration: added boutik_products.currency");
    }
    if (!hasColumn("boutik_products", "is_active")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added boutik_products.is_active");
    }
    if (!hasColumn("boutik_products", "updated_ts")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN updated_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_products.updated_ts");
    }
    if (!hasColumn("boutik_products", "deleted_ts")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_products.deleted_ts");
    }
    if (!hasColumn("boutik_products", "deleted_by")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added boutik_products.deleted_by");
    }
    if (!hasColumn("boutik_products", "stock_qty")) {
      db.prepare(`ALTER TABLE boutik_products ADD COLUMN stock_qty INTEGER NOT NULL DEFAULT 0`).run();
      console.log("✅ Migration: added boutik_products.stock_qty");
    }
    db.prepare(`UPDATE boutik_products SET currency='USD' WHERE currency IS NULL OR TRIM(currency) = ''`).run();
    db.prepare(`
      UPDATE boutik_products
      SET is_active = 1
      WHERE is_active IS NULL
    `).run();
    db.prepare(`
      UPDATE boutik_products
      SET updated_ts = IFNULL(updated_ts, created_ts)
      WHERE updated_ts IS NULL
    `).run();

    if (!hasColumn("boutik_category_fees", "is_enabled")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN is_enabled INTEGER NOT NULL DEFAULT 1`).run();
      console.log("✅ Migration: added boutik_category_fees.is_enabled");
    }
    if (!hasColumn("boutik_category_fees", "created_at")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN created_at TEXT`).run();
      console.log("✅ Migration: added boutik_category_fees.created_at");
    }
    if (!hasColumn("boutik_category_fees", "created_ts")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN created_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_category_fees.created_ts");
    }
    if (!hasColumn("boutik_category_fees", "updated_ts")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN updated_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_category_fees.updated_ts");
    }
    if (!hasColumn("boutik_category_fees", "deleted_ts")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN deleted_ts INTEGER`).run();
      console.log("✅ Migration: added boutik_category_fees.deleted_ts");
    }
    if (!hasColumn("boutik_category_fees", "deleted_by")) {
      db.prepare(`ALTER TABLE boutik_category_fees ADD COLUMN deleted_by TEXT`).run();
      console.log("✅ Migration: added boutik_category_fees.deleted_by");
    }
    db.prepare(`
      UPDATE boutik_category_fees
      SET is_enabled = 1
      WHERE is_enabled IS NULL
    `).run();
    db.prepare(`
      UPDATE boutik_category_fees
      SET updated_ts = IFNULL(updated_ts, created_ts)
      WHERE updated_ts IS NULL
    `).run();
  } catch (e) {
    console.warn("⚠️ Migration boutik warning:", e.message);
  }
})();

/* ======================================================
   Helpers
====================================================== */
function safePreview(txt, max = 400) {
  const s = String(txt || "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}
function toAsciiSafeText(value, max = 320) {
  const normalized = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .trim();
  return normalized.length > max ? normalized.slice(0, max) : normalized;
}
function sanitizeHookPayload(value) {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map((v) => sanitizeHookPayload(v));
  if (typeof value === "string") return toAsciiSafeText(value, 600);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeHookPayload(v);
    return out;
  }
  return toAsciiSafeText(value, 600);
}
function nowTimestamps() {
  const d = new Date();
  return { created_at: d.toLocaleString("fr-HT"), created_ts: Math.floor(d.getTime() / 1000) };
}
function nowUnix() {
  return Math.floor(Date.now() / 1000);
}
function getClientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").trim();
  if (fwd) return toAsciiSafeText(fwd.split(",")[0].trim(), 80);
  const real = String(req.headers["x-real-ip"] || "").trim();
  if (real) return toAsciiSafeText(real, 80);
  const ip = String(req.ip || req.socket?.remoteAddress || "").trim();
  return toAsciiSafeText(ip, 80);
}
function getUserAgent(req) {
  return toAsciiSafeText(req.headers["user-agent"] || "", 280);
}
function cleanTrackingText(value, max = 240) {
  return toAsciiSafeText(value || "", max);
}
function parseTrackingNumber(value, { min = null, max = null } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (min != null && n < min) return null;
  if (max != null && n > max) return null;
  return Number(n.toFixed(6));
}
function makeSessionToken() {
  return crypto.randomBytes(24).toString("hex");
}
function getTrackingSessionByToken(token) {
  const t = String(token || "").trim();
  if (!t) return null;
  return db.prepare(`SELECT * FROM reseller_sessions WHERE session_token = ?`).get(t) || null;
}
function bearerTokenFromReq(req) {
  const raw = String(req.headers.authorization || "").trim();
  if (raw.toLowerCase().startsWith("bearer ")) {
    return raw.slice(7).trim();
  }
  return "";
}
function extractTrackingToken(req) {
  return (
    bearerTokenFromReq(req) ||
    String(req.headers["x-session-token"] || "").trim() ||
    String(req.body?.sessionToken || req.body?.token || req.query?.sessionToken || "").trim()
  );
}
function requireTrackingSession(req, res) {
  const token = extractTrackingToken(req);
  if (!token) {
    res.status(401).json({ error: "Unauthorized – missing session token." });
    return false;
  }
  const session = getTrackingSessionByToken(token);
  if (!session || !session.is_active) {
    res.status(401).json({ error: "Unauthorized – invalid session token." });
    return false;
  }
  req.trackingSession = session;
  return true;
}
function createTrackingSessionForLogin({ resellerId, accessCode, req, appVersion = "", platform = "", deviceInfo = "" }) {
  const now = nowUnix();
  const token = makeSessionToken();
  const ip = getClientIp(req);
  const userAgent = getUserAgent(req);
  const device = cleanTrackingText(deviceInfo || req.headers["x-device-info"] || "", 240);
  const appVer = cleanTrackingText(appVersion || req.headers["x-app-version"] || "", 80);
  const platformRaw = cleanTrackingText(platform || req.headers["x-platform"] || "", 64);

  db.prepare(
    `INSERT INTO reseller_sessions (
      reseller_id, access_code, session_token, login_ts, last_seen_ts, ip, user_agent, device_info, app_version, platform, is_active
    ) VALUES (?,?,?,?,?,?,?,?,?,?,1)`
  ).run(
    resellerId,
    accessCode || null,
    token,
    now,
    now,
    ip || null,
    userAgent || null,
    device || null,
    appVer || null,
    platformRaw || null
  );

  db.prepare(
    `UPDATE agent_logins
     SET last_login_ts = ?, last_seen_ts = ?, last_ip = ?, last_device = ?, last_session_token = ?
     WHERE reseller_id = ?`
  ).run(
    now,
    now,
    ip || null,
    device || userAgent || null,
    token,
    resellerId
  );

  return {
    sessionToken: token,
    sessionId: db.prepare(`SELECT id FROM reseller_sessions WHERE session_token = ?`).get(token)?.id || null,
    lastSeenTs: now,
  };
}
function slugifyResellerId(nameRaw) {
  if (!nameRaw) return "agent-default";
  return nameRaw.toString().trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
}
function toDigitsOnly(msisdn) {
  return String(msisdn || "").replace(/\D/g, "");
}
function last8FromAny(phoneRaw) {
  const digits = toDigitsOnly(phoneRaw);
  if (!digits || digits.length < 8) throw new Error("Numéro invalide – au moins 8 chiffres.");
  return digits.slice(-8);
}
function normalizeHaitiE164(phoneRaw) {
  const local8 = last8FromAny(phoneRaw);
  return { local8, e164: "+509" + local8, digits509: "509" + local8 };
}
function makeDingDistributorRef(input) {
  const raw = String(input || "");
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.slice(0, 40) || ("SZC_" + Date.now());
}
function clampInt(n, min, max, def) {
  const x = Number(n);
  if (!Number.isFinite(x)) return def;
  return Math.min(Math.max(Math.trunc(x), min), max);
}
function toBool(v, fallback = false) {
  if (v === true || v === 1 || v === "1") return true;
  if (v === false || v === 0 || v === "0") return false;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "yes", "y", "on"].includes(s)) return true;
    if (["false", "no", "n", "off"].includes(s)) return false;
  }
  return fallback;
}

const SERVICE_FLAG_FIELDS = [
  { key: "sezapay", column: "can_sezapay", defaultValue: false, aliases: ["canSezapay", "can_sezapay", "sezapay"] },
  { key: "unibank", column: "can_unibank", defaultValue: false, aliases: ["canUnibank", "can_unibank", "unibank"] },
  { key: "sogebank", column: "can_sogebank", defaultValue: false, aliases: ["canSogebank", "can_sogebank", "sogebank"] },
  { key: "esim", column: "can_esim", defaultValue: false, aliases: ["canEsim", "can_esim", "esim"] },
  { key: "moncash", column: "can_moncash", defaultValue: false, aliases: ["canMoncash", "can_moncash", "moncash"] },
  { key: "natcash", column: "can_natcash", defaultValue: false, aliases: ["canNatcash", "can_natcash", "natcash"] },
  { key: "topup", column: "can_topup", defaultValue: true, aliases: ["canTopup", "can_topup", "topup"] },
  { key: "boutik", column: "can_boutik", defaultValue: true, aliases: ["canBoutik", "can_boutik", "boutik"] },
  { key: "carnetplus", column: "can_carnet_plus", defaultValue: false, aliases: ["canCarnetPlus", "can_carnet_plus", "carnetplus", "carnet_plus"] },
  { key: "ria", column: "can_remit", defaultValue: true, aliases: ["canRia", "can_ria", "ria", "canRemit", "can_remit"] },
  { key: "transfert", column: "can_transfer", defaultValue: false, aliases: ["canTransfert", "can_transfert", "transfert", "canTransfer", "can_transfer", "transfer"] },
];

function readBodyValueByAliases(sources, aliases) {
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const key of aliases) {
      if (Object.prototype.hasOwnProperty.call(src, key) && src[key] != null) return src[key];
    }
  }
  return undefined;
}

function serviceFlagsFromLoginRow(login) {
  const src = login || {};
  const out = {};
  for (const f of SERVICE_FLAG_FIELDS) {
    const raw = src[f.column];
    out[f.key] = (raw == null) ? f.defaultValue : !!raw;
  }
  return out;
}

function parseServiceFlags(body, fallbackFlags = {}) {
  const rawBody = (body && typeof body === "object") ? body : {};
  const rawServices = (rawBody.services && typeof rawBody.services === "object") ? rawBody.services : {};
  const out = {};
  const provided = {};

  for (const f of SERVICE_FLAG_FIELDS) {
    const raw = readBodyValueByAliases([rawBody, rawServices], f.aliases);
    if (raw !== undefined) {
      out[f.key] = toBool(raw, f.defaultValue);
      provided[f.key] = true;
    } else if (Object.prototype.hasOwnProperty.call(fallbackFlags, f.key)) {
      out[f.key] = !!fallbackFlags[f.key];
      provided[f.key] = false;
    } else {
      out[f.key] = f.defaultValue;
      provided[f.key] = false;
    }
  }

  return { flags: out, provided };
}

function getIncludeDeleted(req) {
  return toBool(req.query.includeDeleted ?? req.query.include_deleted ?? false, false);
}
function getAdminActor(req) {
  return String(req.body.deletedBy || req.body.by || req.query.by || "admin").trim();
}
function maskSecret(secret, keep = 4) {
  const s = String(secret || "");
  if (!s) return "";
  if (s.length <= keep) return "*".repeat(s.length);
  return "*".repeat(Math.max(0, s.length - keep)) + s.slice(-keep);
}
function generateMTCN() {
  const a = Math.floor(100000 + Math.random() * 900000);
  const b = Math.floor(1000 + Math.random() * 9000);
  return `${a}${b}`;
}
function safeJsonText(value, max = 16000) {
  try {
    return safePreview(JSON.stringify(value ?? null), max);
  } catch {
    return safePreview(String(value ?? ""), max);
  }
}
function valueAsMoneyOrNull(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(2));
}
function normalizeCurrencyCode(raw, fallback = "USD") {
  const s = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return s || fallback;
}
function normalizeCarnetAccountNumber(raw) {
  return String(raw || "").trim().toUpperCase();
}
function normalizeCarnetEntryType(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (["deposit", "depot", "dépôt", "cashin", "cash_in"].includes(s)) return "deposit";
  if (["withdraw", "withdrawal", "retrait", "cashout", "cash_out"].includes(s)) return "withdrawal";
  throw new Error("Type Carnet+ invalide.");
}
function normalizeCarnetVerificationMode(raw, entryType) {
  if (entryType === "deposit") return "cash";
  const s = String(raw || "").trim().toLowerCase();
  if (["pin", "otp", "qr", "manual"].includes(s)) return s;
  return "pin";
}
function normalizeCarnetPhone(raw) {
  const trimmed = String(raw || "").trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 8) return `+509${digits}`;
  if (digits.length === 11 && digits.startsWith("509")) return `+${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return safePreview(trimmed, 32);
}
function normalizeCarnetCustomerName(raw) {
  return safePreview(String(raw || "").trim().replace(/\s+/g, " "), 120);
}
function buildCarnetQrToken(accountNumber) {
  return `carnetplus:${normalizeCarnetAccountNumber(accountNumber)}`;
}
function getCarnetPlusAccountByNumber(accountNumber) {
  return db
    .prepare(`
      SELECT *
      FROM carnet_plus_accounts
      WHERE account_number = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
      LIMIT 1
    `)
    .get(normalizeCarnetAccountNumber(accountNumber));
}
function shapeCarnetPlusAccount(row) {
  if (!row) return null;
  return {
    ...row,
    balance: Number(row.balance || 0),
    qr_token: row.qr_token || buildCarnetQrToken(row.account_number),
  };
}
function listCarnetPlusAccounts({ search = "", limit = 250, ownerResellerId = null } = {}) {
  const params = [];
  let where = `WHERE (a.deleted_ts IS NULL OR a.deleted_ts = 0)`;

  if (ownerResellerId) {
    where += ` AND COALESCE(a.owner_reseller_id, '') = ?`;
    params.push(String(ownerResellerId).trim());
  }
  if (search) {
    const like = `%${String(search).trim().toLowerCase()}%`;
    where += ` AND (
      LOWER(a.account_number) LIKE ?
      OR LOWER(a.customer_name) LIKE ?
      OR LOWER(COALESCE(a.phone, '')) LIKE ?
    )`;
    params.push(like, like, like);
  }

  params.push(limit);
  const rows = db.prepare(`
    SELECT
      a.*,
      (
        SELECT l.entry_type
        FROM carnet_plus_ledger l
        WHERE l.account_number = a.account_number
        ORDER BY l.created_ts DESC, l.id DESC
        LIMIT 1
      ) AS last_entry_type,
      (
        SELECT l.amount
        FROM carnet_plus_ledger l
        WHERE l.account_number = a.account_number
        ORDER BY l.created_ts DESC, l.id DESC
        LIMIT 1
      ) AS last_amount,
      (
        SELECT l.created_ts
        FROM carnet_plus_ledger l
        WHERE l.account_number = a.account_number
        ORDER BY l.created_ts DESC, l.id DESC
        LIMIT 1
      ) AS last_tx_ts
    FROM carnet_plus_accounts a
    ${where}
    ORDER BY COALESCE(a.updated_ts, a.created_ts) DESC, a.id DESC
    LIMIT ?
  `).all(...params);

  return rows.map(shapeCarnetPlusAccount);
}
function listCarnetPlusLedger({ accountNumber = "", limit = 200, ownerResellerId = null } = {}) {
  const params = [];
  let where = `WHERE (a.deleted_ts IS NULL OR a.deleted_ts = 0)`;

  if (accountNumber) {
    where += ` AND l.account_number = ?`;
    params.push(normalizeCarnetAccountNumber(accountNumber));
  }
  if (ownerResellerId) {
    where += ` AND COALESCE(a.owner_reseller_id, '') = ?`;
    params.push(String(ownerResellerId).trim());
  }

  params.push(limit);
  return db.prepare(`
    SELECT
      l.*,
      a.customer_name,
      a.phone,
      a.owner_reseller_id,
      a.owner_agent_name
    FROM carnet_plus_ledger l
    JOIN carnet_plus_accounts a
      ON a.account_number = l.account_number
    ${where}
    ORDER BY l.created_ts DESC, l.id DESC
    LIMIT ?
  `).all(...params);
}
const createCarnetPlusAccount = db.transaction((payload) => {
  const customerName = normalizeCarnetCustomerName(payload.customerName || payload.name);
  const phone = normalizeCarnetPhone(payload.phone || payload.phoneNumber);
  const pin = String(payload.pin || payload.customerPin || "").trim();
  const ownerResellerId = String(payload.ownerResellerId || payload.resellerId || "").trim() || null;
  const ownerAgentName = safePreview(String(payload.ownerAgentName || payload.agentName || "").trim(), 80) || null;
  const providedAccountNumber = normalizeCarnetAccountNumber(payload.accountNumber);

  if (!customerName) throw new Error("customerName requis.");
  if (!phone) throw new Error("phone requis.");
  if (pin && pin.length < 4) throw new Error("PIN Carnet+ trop court.");

  const duplicateParams = [customerName.toLowerCase(), phone.toLowerCase()];
  let duplicateSql = `
    SELECT account_number
    FROM carnet_plus_accounts
    WHERE (deleted_ts IS NULL OR deleted_ts = 0)
      AND LOWER(customer_name) = ?
      AND LOWER(phone) = ?
  `;
  if (ownerResellerId) {
    duplicateSql += ` AND COALESCE(owner_reseller_id, '') = ?`;
    duplicateParams.push(ownerResellerId);
  }
  duplicateSql += ` LIMIT 1`;
  const duplicate = db.prepare(duplicateSql).get(...duplicateParams);
  if (duplicate) throw new Error("Ce client Carnet+ existe déjà.");

  const { created_at, created_ts } = nowTimestamps();
  const accountNumber = providedAccountNumber || generateCarnetPlusAccountNumber();
  const qrToken = buildCarnetQrToken(accountNumber);
  const pinHash = pin ? bcrypt.hashSync(pin, 10) : null;

  db.prepare(`
    INSERT INTO carnet_plus_accounts (
      account_number, customer_name, phone, pin_hash, qr_token,
      owner_reseller_id, owner_agent_name,
      balance, is_active,
      created_at, created_ts, updated_at, updated_ts
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    accountNumber,
    customerName,
    phone,
    pinHash,
    qrToken,
    ownerResellerId,
    ownerAgentName,
    0,
    1,
    created_at,
    created_ts,
    created_at,
    created_ts
  );

  return shapeCarnetPlusAccount(getCarnetPlusAccountByNumber(accountNumber));
});
function buildCarnetPlusSnapshot({ ownerResellerId = null, limit = 400 } = {}) {
  return {
    accounts: listCarnetPlusAccounts({
      ownerResellerId,
      limit: Math.min(Math.max(Number(limit) || 400, 1), 500),
    }),
    ledger: listCarnetPlusLedger({
      ownerResellerId,
      limit: Math.min(Math.max(Number(limit) || 400, 1), 500),
    }),
  };
}
function generateCarnetPlusRef(prefix) {
  for (let i = 0; i < 10; i += 1) {
    const ref = `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const exists =
      prefix === "CP"
        ? db.prepare(`SELECT 1 FROM carnet_plus_accounts WHERE account_number = ? LIMIT 1`).get(ref)
        : db.prepare(`SELECT 1 FROM carnet_plus_ledger WHERE tx_ref = ? LIMIT 1`).get(ref);
    if (!exists) return ref;
  }
  return `${prefix}-${Date.now()}-${Math.floor(100000 + Math.random() * 900000)}`;
}
function generateCarnetPlusAccountNumber() {
  return generateCarnetPlusRef("CP");
}
function generateCarnetPlusTxRef() {
  return generateCarnetPlusRef("CPTX");
}
function generateCarnetPlusReceiptNo() {
  return `CPR-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
}
function startOfLocalDayTs(baseDate = new Date()) {
  const d = new Date(baseDate);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}
function resolveCarnetPlusActor(actorHint = {}, fallbackName = "admin") {
  const resellerId = String(actorHint.resellerId || actorHint.reseller_id || "").trim();
  const accessCode = String(actorHint.accessCode || actorHint.access_code || "").trim();
  let login = null;

  if (resellerId) login = getAgentLoginByResellerId(resellerId);
  if (!login && accessCode) login = getAgentLoginByCode(accessCode);

  if (login) {
    if (!login.is_active) throw new Error("Login agent inactif.");
    if (!(login.can_carnet_plus == null ? false : !!login.can_carnet_plus)) {
      throw new Error("Carnet+ désactivé pour cet agent.");
    }
    return {
      actor_name: login.agent_name || fallbackName || "admin",
      actor_reseller_id: login.reseller_id,
      actor_access_code: login.access_code,
    };
  }

  const actorName = safePreview(String(actorHint.actorName || actorHint.agentName || fallbackName || "admin").trim(), 80) || "admin";
  return {
    actor_name: actorName,
    actor_reseller_id: resellerId || null,
    actor_access_code: accessCode || null,
  };
}
const postCarnetPlusLedgerEntry = db.transaction((payload) => {
  const accountNumber = normalizeCarnetAccountNumber(payload.accountNumber);
  const entryType = normalizeCarnetEntryType(payload.entryType);
  const amount = valueAsMoneyOrNull(payload.amount);
  const ownerResellerId = String(payload.ownerResellerId || payload.expectedOwnerResellerId || "").trim() || null;
  if (!accountNumber) throw new Error("Compte Carnet+ requis.");
  if (amount == null || amount <= 0) throw new Error("Montant Carnet+ invalide.");

  const account = getCarnetPlusAccountByNumber(accountNumber);
  if (!account) throw new Error("Compte Carnet+ introuvable.");
  if (!account.is_active) throw new Error("Compte Carnet+ inactif.");
  if (ownerResellerId && String(account.owner_reseller_id || "").trim() !== ownerResellerId) {
    throw new Error("Compte Carnet+ lié à un autre business.");
  }

  const verificationMode = normalizeCarnetVerificationMode(payload.verificationMode, entryType);
  const verificationRefRaw = safePreview(String(payload.verificationRef || "").trim(), 64);
  if (entryType === "withdrawal" && verificationMode === "pin") {
    const customerPin = String(payload.customerPin || "").trim();
    if (!account.pin_hash) throw new Error("PIN client non configuré pour ce compte.");
    if (!customerPin) throw new Error("PIN client requis pour ce retrait.");
    const ok = bcrypt.compareSync(customerPin, account.pin_hash);
    if (!ok) throw new Error("PIN client invalide.");
  }
  if (entryType === "withdrawal" && verificationMode !== "pin" && !verificationRefRaw) {
    throw new Error("Référence de vérification requise pour ce retrait.");
  }

  const direction = entryType === "deposit" ? 1 : -1;
  const currentBalance = Number(account.balance || 0);
  const nextBalance = Number((currentBalance + (direction * amount)).toFixed(2));
  if (nextBalance < 0) throw new Error("Retrait supérieur au solde Carnet+.");

  const { created_at, created_ts } = nowTimestamps();
  const txRef = generateCarnetPlusTxRef();
  const receiptNo = generateCarnetPlusReceiptNo();
  const actor = resolveCarnetPlusActor(payload.actor, payload.adminActor || "admin");
  const note = safePreview(String(payload.note || "").trim(), 240);
  const verificationRef = entryType === "withdrawal"
    ? (verificationMode === "pin" ? "pin:verified" : verificationRefRaw)
    : null;

  db.prepare(`
    UPDATE carnet_plus_accounts
    SET balance = ?, updated_at = ?, updated_ts = ?
    WHERE account_number = ?
  `).run(nextBalance, created_at, created_ts, accountNumber);

  db.prepare(`
    INSERT INTO carnet_plus_ledger (
      tx_ref, receipt_no, account_number, entry_type, amount, balance_after, currency,
      verification_mode, verification_ref, actor_name, actor_reseller_id, actor_access_code,
      note, created_at, created_ts
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    txRef,
    receiptNo,
    accountNumber,
    entryType,
    amount,
    nextBalance,
    normalizeCurrencyCode(payload.currency, "USD"),
    verificationMode,
    verificationRef,
    actor.actor_name,
    actor.actor_reseller_id,
    actor.actor_access_code,
    note || null,
    created_at,
    created_ts
  );

  return {
    account: shapeCarnetPlusAccount(getCarnetPlusAccountByNumber(accountNumber)),
    transaction: db.prepare(`SELECT * FROM carnet_plus_ledger WHERE tx_ref = ? LIMIT 1`).get(txRef),
  };
});
function resolveEsimResellerContext(req) {
  const resellerIdInput = String(
    req.body?.resellerId || req.body?.reseller_id || req.query?.resellerId || req.query?.reseller_id || ""
  ).trim();
  const agentNameInput = String(
    req.body?.agentName || req.body?.agent_name || req.query?.agentName || req.query?.agent_name || ""
  ).trim();

  let row = null;
  if (resellerIdInput) {
    row = getResellerById(resellerIdInput) || null;
  }
  if (!row && agentNameInput) {
    row =
      db
        .prepare(`SELECT reseller_id, agent_name FROM resellers WHERE LOWER(agent_name) = ? LIMIT 1`)
        .get(agentNameInput.toLowerCase()) || null;
  }

  return {
    resellerId: row?.reseller_id || resellerIdInput || null,
    agentName: row?.agent_name || agentNameInput || null,
    matchedReseller: !!row,
  };
}
function collectAiraloObjects(raw) {
  const out = [];
  const pushObject = (v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) out.push(v);
  };
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    pushObject(v);
  };

  const root = raw && typeof raw === "object" ? raw : {};
  walk(root);
  walk(root.data);
  walk(root.data?.attributes);
  walk(root.wallet);
  walk(root.balance);
  walk(root.account);
  walk(root.result);
  walk(root.wallets);
  walk(root.accounts);
  walk(root.items);
  walk(root.data?.wallets);
  walk(root.data?.accounts);
  walk(root.data?.items);
  return out;
}
function extractAiraloBalanceFromPayload(raw) {
  const objects = collectAiraloObjects(raw);
  let balance = null;
  let currencyCode = "USD";
  let walletName = null;

  for (const obj of objects) {
    const found = firstFiniteNumber([
      obj?.balance,
      obj?.available_balance,
      obj?.availableBalance,
      obj?.wallet_balance,
      obj?.walletBalance,
      obj?.total_balance,
      obj?.totalBalance,
      obj?.amount,
      obj?.amount_usd,
      obj?.usd_balance,
      obj?.credits,
      obj?.credit,
    ]);
    if (found != null) {
      balance = valueAsMoneyOrNull(found);
      currencyCode = normalizeCurrencyCode(
        obj?.currency || obj?.currency_code || obj?.currencyCode || obj?.balance_currency || "USD",
        "USD"
      );
      walletName = String(obj?.name || obj?.wallet_name || obj?.account_name || "").trim() || null;
      break;
    }
  }

  return {
    balance,
    currencyCode,
    name: walletName,
    raw,
  };
}
function extractAiraloOrderSummary(raw) {
  const root = raw && typeof raw === "object" ? raw : {};
  const rootData = root.data;
  const data =
    rootData && typeof rootData === "object" && !Array.isArray(rootData)
      ? rootData
      : root;

  const sims = Array.isArray(data.sims)
    ? data.sims
    : (Array.isArray(rootData) && rootData.length && rootData[0]?.sims
      ? rootData[0].sims
      : []);
  const firstSim = sims.find((x) => x && typeof x === "object") || {};

  const orderId = String(
    data.id ||
      data.order_id ||
      data.orderId ||
      data.code ||
      root.id ||
      root.order_id ||
      root.orderId ||
      root.code ||
      ""
  ).trim() || null;

  const simIccid = String(
    firstSim.iccid ||
      firstSim.sim_iccid ||
      firstSim.simIccid ||
      data.iccid ||
      data.sim_iccid ||
      data.simIccid ||
      ""
  ).trim() || null;

  const totalPrice = valueAsMoneyOrNull(
    firstFiniteNumber([
      data.total_price,
      data.totalPrice,
      data.amount,
      data.price,
      data.price_usd,
      root.total_price,
      root.totalPrice,
      root.amount,
      root.price,
      root.price_usd,
    ])
  );
  const currencyCode = normalizeCurrencyCode(
    data.currency || root.currency || data.currency_code || root.currency_code || "USD",
    "USD"
  );
  const orderStatus = String(data.status || root.status || "").trim().toUpperCase() || null;

  return { orderId, simIccid, totalPrice, currencyCode, orderStatus };
}
function makeEsimTransactionRef(resellerId = null) {
  const rid = String(resellerId || "unknown")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 10) || "UNKNOWN";
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `ESIM_${rid}_${ts}_${rnd}`;
}
let insertEsimTransactionStmt = null;
function getInsertEsimTransactionStmt() {
  if (!insertEsimTransactionStmt) {
    insertEsimTransactionStmt = db.prepare(`
      INSERT INTO esim_transactions (
        tx_ref,
        reseller_id,
        agent_name,
        package_id,
        package_name,
        country_code,
        quantity,
        unit_price_usd,
        total_price_usd,
        currency,
        payment_method,
        payment_status,
        status,
        airalo_order_id,
        airalo_iccid,
        request_payload,
        response_payload,
        error_message,
        created_at,
        created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
  }
  return insertEsimTransactionStmt;
}
function insertEsimTransaction(payload = {}) {
  const txRef = String(payload.txRef || makeEsimTransactionRef(payload.resellerId)).trim();
  const { created_at, created_ts } = nowTimestamps();
  const quantity = clampInt(payload.quantity, 1, 999, 1);
  const status = String(payload.status || "PENDING").trim().toUpperCase() || "PENDING";

  getInsertEsimTransactionStmt().run(
    txRef,
    payload.resellerId ? String(payload.resellerId).trim() : null,
    payload.agentName ? String(payload.agentName).trim() : null,
    payload.packageId ? String(payload.packageId).trim() : null,
    payload.packageName ? String(payload.packageName).trim() : null,
    payload.countryCode ? String(payload.countryCode).trim().toUpperCase() : null,
    quantity,
    valueAsMoneyOrNull(payload.unitPriceUSD),
    valueAsMoneyOrNull(payload.totalPriceUSD),
    normalizeCurrencyCode(payload.currency || "USD", "USD"),
    payload.paymentMethod ? String(payload.paymentMethod).trim().toLowerCase() : null,
    payload.paymentStatus ? String(payload.paymentStatus).trim().toUpperCase() : null,
    status,
    payload.airaloOrderId ? String(payload.airaloOrderId).trim() : null,
    payload.airaloIccid ? String(payload.airaloIccid).trim() : null,
    payload.requestPayload != null ? safeJsonText(payload.requestPayload) : null,
    payload.responsePayload != null ? safeJsonText(payload.responsePayload) : null,
    payload.errorMessage ? safePreview(String(payload.errorMessage), 900) : null,
    created_at,
    created_ts
  );

  return db.prepare(`SELECT * FROM esim_transactions WHERE tx_ref = ?`).get(txRef);
}
function firstNonEmptyText(values = []) {
  for (const value of values) {
    const text = String(value || "").trim();
    if (text) return text;
  }
  return null;
}
function parseEsimStoredPayload(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  const text = String(raw || "").trim();
  if (!text) return {};
  return parseJsonLenient(text);
}
function extractAiraloInstallDetails(raw) {
  const root = raw && typeof raw === "object" ? raw : {};
  const rootData = root.data;
  const data =
    rootData && typeof rootData === "object" && !Array.isArray(rootData)
      ? rootData
      : root;
  const sims = Array.isArray(data.sims) ? data.sims : [];
  const firstSim = sims.find((x) => x && typeof x === "object") || {};
  const manualInstallation =
    data.manual_installation && typeof data.manual_installation === "object"
      ? data.manual_installation
      : (data.manualInstallation && typeof data.manualInstallation === "object" ? data.manualInstallation : {});
  const qrInstallation =
    data.qrcode_installation && typeof data.qrcode_installation === "object"
      ? data.qrcode_installation
      : (data.qrInstallation && typeof data.qrInstallation === "object" ? data.qrInstallation : {});
  const installationGuides =
    data.installation_guides && typeof data.installation_guides === "object"
      ? data.installation_guides
      : (data.installationGuides && typeof data.installationGuides === "object" ? data.installationGuides : {});
  const viaQr =
    installationGuides.installation_via_qr_code &&
    typeof installationGuides.installation_via_qr_code === "object"
      ? installationGuides.installation_via_qr_code
      : {};

  return {
    manualInstallation,
    qrInstallation,
    installationGuides,
    sims,
    simIccid: firstNonEmptyText([
      firstSim.iccid,
      firstSim.sim_iccid,
      firstSim.simIccid,
      data.iccid,
      data.sim_iccid,
      data.simIccid,
    ]),
    lpa: firstNonEmptyText([firstSim.lpa, manualInstallation.lpa]),
    matchingId: firstNonEmptyText([
      firstSim.matching_id,
      firstSim.matchingId,
      manualInstallation.matching_id,
      manualInstallation.matchingId,
    ]),
    directInstallUrl: firstNonEmptyText([
      firstSim.direct_apple_installation_url,
      firstSim.directInstallUrl,
      qrInstallation.direct_apple_installation_url,
      qrInstallation.directInstallUrl,
      qrInstallation.qr_code_url,
      qrInstallation.qrcode_url,
      viaQr.direct_apple_installation_url,
      viaQr.directInstallUrl,
      viaQr.qr_code_url,
      viaQr.qrcode_url,
    ]),
    qrCodeUrl: firstNonEmptyText([
      firstSim.qrcode_url,
      firstSim.qr_code_url,
      firstSim.qrCodeUrl,
      qrInstallation.qrcode_url,
      qrInstallation.qr_code_url,
      qrInstallation.qrCodeUrl,
      viaQr.qrcode_url,
      viaQr.qr_code_url,
      viaQr.qrCodeUrl,
    ]),
  };
}
function mapEsimHistoryRow(row) {
  const requestPayload = parseEsimStoredPayload(row.request_payload);
  const responsePayload = parseEsimStoredPayload(row.response_payload);
  const responseRootData =
    responsePayload.data &&
    typeof responsePayload.data === "object" &&
    !Array.isArray(responsePayload.data)
      ? responsePayload.data
      : responsePayload;
  const order = extractAiraloOrderSummary(responsePayload);
  const install = extractAiraloInstallDetails(responsePayload);
  const packageTitle =
    firstNonEmptyText([
      row.package_name,
      requestPayload.packageName,
      requestPayload.package_name,
      responseRootData.package_name,
      responseRootData.package,
    ]) || "eSIM package";
  const packageDataAmount = firstNonEmptyText([
    responseRootData.data,
    responseRootData.amount,
    requestPayload.dataAmount,
    requestPayload.data_amount,
  ]);
  const validityDays = firstFiniteNumber([
    responseRootData.validity,
    responseRootData.validity_days,
    responseRootData.days,
    requestPayload.validityDays,
    requestPayload.validity_days,
  ]);
  const esimType = firstNonEmptyText([
    requestPayload.type,
    responseRootData.esim_type,
    responseRootData.type,
    "sim",
  ]);
  const packageId = firstNonEmptyText([
    row.package_id,
    requestPayload.packageId,
    requestPayload.package_id,
  ]);
  const unitPrice = valueAsMoneyOrNull(row.unit_price_usd);
  const totalPrice = valueAsMoneyOrNull(row.total_price_usd) ?? order.totalPrice;
  const currency = normalizeCurrencyCode(row.currency || order.currencyCode || "USD", "USD");
  const isUnlimited = /unlimited/i.test(
    `${packageTitle} ${packageDataAmount || ""} ${requestPayload.description || ""}`
  );

  return {
    transactionId: Number(row.id || 0),
    transactionRef: firstNonEmptyText([row.tx_ref]),
    orderId: firstNonEmptyText([row.airalo_order_id, order.orderId]),
    orderCode: firstNonEmptyText([
      responseRootData.code,
      responsePayload.code,
      responsePayload.transactionRef,
    ]),
    paymentStatus: firstNonEmptyText([row.payment_status, row.status, "PENDING"]) || "PENDING",
    airloStatus: firstNonEmptyText([order.orderStatus, row.status]),
    packageId: packageId,
    package: packageId
      ? {
          id: 0,
          packageId,
          title: packageTitle,
          data: packageDataAmount,
          day: validityDays != null ? Number(validityDays) : null,
          type: esimType,
          isUnlimited,
          isFairUsagePolicy: /fair usage/i.test(
            `${packageTitle} ${packageDataAmount || ""} ${requestPayload.description || ""}`
          ),
        }
      : null,
    packageTitle,
    dataAmount: packageDataAmount,
    validityDays: validityDays != null ? Number(validityDays) : null,
    esimType,
    price: unitPrice,
    totalPrice,
    currency,
    brandSettingsName: null,
    manualInstallation: install.manualInstallation,
    qrInstallation: install.qrInstallation,
    installationGuides: install.installationGuides,
    sims: install.sims,
    simIccid: firstNonEmptyText([row.airalo_iccid, order.simIccid, install.simIccid]),
    lpa: install.lpa,
    matchingId: install.matchingId,
    directInstallUrl: install.directInstallUrl,
    qrCodeUrl: install.qrCodeUrl,
    createdAt: Number(row.created_ts || 0),
    updatedAt: Number(row.created_ts || 0),
    quantity: clampInt(row.quantity, 1, 999, 1),
    countryCode: firstNonEmptyText([row.country_code, requestPayload.countryCode, requestPayload.country_code]),
    paymentMethod: firstNonEmptyText([row.payment_method]),
    status: firstNonEmptyText([row.status, row.payment_status, "PENDING"]) || "PENDING",
    errorMessage: firstNonEmptyText([row.error_message]),
  };
}
function toProviderMode(v, fallback = "auto") {
  const s = String(v || "").trim().toLowerCase();
  const allowed = ["auto", "reloadly_only", "ding_only", "custom", "off"];
  return allowed.includes(s) ? s : fallback;
}
function asMoney2(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  const v = Number(x.toFixed(2));
  return v >= 0.01 ? v : null;
}
function asMoney2NonNeg(n, def = 0) {
  const x = Number(n);
  if (!Number.isFinite(x)) return def;
  return Number(Math.max(0, x).toFixed(2));
}
function normalizeMarginPercent(v, fallback = AGENT_MARGIN_PERCENT) {
  const n = Number(v);
  if (!Number.isFinite(n)) return Number(Number(fallback || 0).toFixed(2));
  return Number(Math.max(0, Math.min(100, n)).toFixed(2));
}
function getResellerMarginPercent(resellerRow) {
  const rowPct = resellerRow && resellerRow.margin_percent;
  if (rowPct != null && Number.isFinite(Number(rowPct))) return normalizeMarginPercent(rowPct, AGENT_MARGIN_PERCENT);
  return normalizeMarginPercent(AGENT_MARGIN_PERCENT, AGENT_MARGIN_PERCENT);
}

/* ======================================================
   ✅ PROVIDERS SETTINGS (STABLE MODE) — persisted in DB
====================================================== */
const PROVIDERS = {
  providerMode: String(envOr(HARD_CODED.PROVIDER_MODE, "PROVIDER_MODE") || "auto").trim().toLowerCase(),
  reloadlyEnabled: true, // used only when providerMode="custom"
  dingEnabled: true, // used only when providerMode="custom"
  moncashPosFeePercent: asMoney2NonNeg(envNumOr(HARD_CODED.MONCASH_POS_FEE_PERCENT, "MONCASH_POS_FEE_PERCENT"), 2),
  moncashPosMinFeeHTG: asMoney2NonNeg(envNumOr(HARD_CODED.MONCASH_POS_MIN_FEE_HTG, "MONCASH_POS_MIN_FEE_HTG"), 0),
};

function dbSetFlag(key, valueStr) {
  db.prepare(
    `INSERT INTO provider_flags(key,value,updated_ts)
     VALUES(?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_ts=excluded.updated_ts`
  ).run(key, String(valueStr), nowUnix());
}
function loadProviderFlagsFromDB() {
  try {
    const rows = db.prepare(`SELECT key, value FROM provider_flags`).all();
    for (const r of rows) {
      if (r.key === "providerMode") PROVIDERS.providerMode = toProviderMode(r.value, PROVIDERS.providerMode);
      if (r.key === "reloadlyEnabled") PROVIDERS.reloadlyEnabled = (r.value === "1");
      if (r.key === "dingEnabled") PROVIDERS.dingEnabled = (r.value === "1");
      if (r.key === "moncashPosFeePercent") PROVIDERS.moncashPosFeePercent = asMoney2NonNeg(r.value, PROVIDERS.moncashPosFeePercent);
      if (r.key === "moncashPosMinFeeHTG") PROVIDERS.moncashPosMinFeeHTG = asMoney2NonNeg(r.value, PROVIDERS.moncashPosMinFeeHTG);
    }
  } catch (e) {
    console.warn("⚠️ provider_flags load warning:", e.message);
  }
}
function setProviderMode(mode) {
  PROVIDERS.providerMode = toProviderMode(mode, PROVIDERS.providerMode);
  try { dbSetFlag("providerMode", PROVIDERS.providerMode); } catch (e) { console.warn("⚠️ providerMode write warning:", e.message); }
  return PROVIDERS.providerMode;
}
function setProviderToggle(key, val) {
  const v = toBool(val, PROVIDERS[key]);
  PROVIDERS[key] = v;
  try { dbSetFlag(key, v ? "1" : "0"); } catch (e) { console.warn("⚠️ provider toggle write warning:", e.message); }
  return v;
}
function setProviderNumber(key, val, fallback = 0) {
  const v = asMoney2NonNeg(val, fallback);
  PROVIDERS[key] = v;
  try { dbSetFlag(key, String(v)); } catch (e) { console.warn("⚠️ provider number write warning:", e.message); }
  return v;
}

function getMoncashPosPricing() {
  const feePercent = asMoney2NonNeg(PROVIDERS.moncashPosFeePercent, 0);
  const minFeeHTG = asMoney2NonNeg(PROVIDERS.moncashPosMinFeeHTG, 0);
  return { feePercent, minFeeHTG };
}

function getMoncashPosQuote(amountHTG) {
  const amount = asMoney2NonNeg(amountHTG, 0);
  const pricing = getMoncashPosPricing();
  const pctFee = Number((amount * (pricing.feePercent / 100)).toFixed(2));
  const feeHTG = Number(Math.max(pctFee, pricing.minFeeHTG).toFixed(2));
  const netCreditHTG = Number(Math.max(0, amount - feeHTG).toFixed(2));
  return { amountHTG: amount, feeHTG, netCreditHTG, ...pricing };
}

// Load once at boot
loadProviderFlagsFromDB();

function getEffectiveProviders() {
  let reloadly = true;
  let ding = true;

  const mode = PROVIDERS.providerMode;

  if (mode === "off") { reloadly = false; ding = false; }
  else if (mode === "reloadly_only") { reloadly = true; ding = false; }
  else if (mode === "ding_only") { reloadly = false; ding = true; }
  else if (mode === "custom") {
    reloadly = !!PROVIDERS.reloadlyEnabled;
    ding = !!PROVIDERS.dingEnabled;
  } else {
    reloadly = true;
    ding = true;
  }

  if (!RELOADLY_CONFIGURED) reloadly = false;
  if (!DING_CONFIGURED) ding = false;
  if (RELOADLY_FORCE_DING_ONLY) reloadly = false;

  return {
    providerMode: mode,
    reloadlyEnabled: reloadly,
    dingEnabled: ding,
    reloadlyConfigured: RELOADLY_CONFIGURED,
    dingConfigured: DING_CONFIGURED,
    reloadlyForceDingOnly: !!RELOADLY_FORCE_DING_ONLY,
  };
}

/* ======================================================
   ✅ BIDIRECTIONAL FALLBACK HELPERS
====================================================== */
function buildProviderSequence({ forceProvider, eff }) {
  const f = String(forceProvider || "").toLowerCase().trim();
  if (f === "reloadly") return ["reloadly", "ding"];
  if (f === "ding") return ["ding", "reloadly"];

  const mode = String(eff.providerMode || "auto").toLowerCase();
  if (mode === "reloadly_only") return ["reloadly", "ding"];
  if (mode === "ding_only") return ["ding", "reloadly"];
  if (mode === "off") return [];
  return ["reloadly", "ding"];
}
function isProviderAllowed(name, { eff }) {
  const p = String(name).toLowerCase();
  if (p === "reloadly") return !!eff.reloadlyEnabled;
  if (p === "ding") return !!eff.dingEnabled;
  return false;
}

/* ======================================================
   DB helpers
====================================================== */
function getResellerById(resellerId) {
  return db.prepare(`SELECT * FROM resellers WHERE reseller_id = ?`).get(resellerId);
}
function getAgentLoginByResellerId(resellerId) {
  return db.prepare(`SELECT * FROM agent_logins WHERE reseller_id = ?`).get(resellerId);
}
function getAgentLoginByCode(accessCode) {
  return db.prepare(`SELECT * FROM agent_logins WHERE access_code = ?`).get(accessCode);
}
function topupBalanceOf(row) {
  return Number(row?.balance_htg || 0);
}
function moncashBalanceOf(row) {
  return Number(row?.moncash_balance_htg || 0);
}
function prefundBalanceOf(row) {
  return moncashBalanceOf(row);
}
function createResellerWithStatus(resellerId, agentName, balanceHTG, isActive, marginPercent = null, moncashBalanceHTG = 0) {
  const { created_at, created_ts } = nowTimestamps();
  db.prepare(
    `INSERT INTO resellers (reseller_id, agent_name, balance_htg, moncash_balance_htg, is_active, margin_percent, created_at, created_ts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    resellerId,
    agentName,
    Number(balanceHTG || 0),
    Number(moncashBalanceHTG || 0),
    isActive ? 1 : 0,
    marginPercent == null ? null : normalizeMarginPercent(marginPercent, AGENT_MARGIN_PERCENT),
    created_at,
    created_ts
  );
  return getResellerById(resellerId);
}
function createReseller(resellerId, agentName, balanceHTG, marginPercent = null, moncashBalanceHTG = 0) {
  return createResellerWithStatus(resellerId, agentName, balanceHTG, true, marginPercent, moncashBalanceHTG);
}
function updateResellerTopupBalance(resellerId, deltaHTG) {
  db.prepare(`UPDATE resellers SET balance_htg = balance_htg + ? WHERE reseller_id = ?`).run(deltaHTG, resellerId);
}
function updateResellerMoncashBalance(resellerId, deltaHTG) {
  db.prepare(`UPDATE resellers SET moncash_balance_htg = moncash_balance_htg + ? WHERE reseller_id = ?`).run(deltaHTG, resellerId);
}
// Backward-compatible alias for topup wallet updates.
function updateResellerBalance(resellerId, deltaHTG) {
  updateResellerTopupBalance(resellerId, deltaHTG);
}

function normalizeBoutikCurrency(raw, fallback = "USD") {
  const c = String(raw || fallback)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return c || fallback;
}

function normalizeBoutikPosFee(raw, fallback = null) {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(0, Math.min(100, n)).toFixed(2));
}

function normalizeBoutikCategory(raw) {
  return toAsciiSafeText(raw || "", 120);
}

function normalizeBoutikBarcode(raw) {
  return toAsciiSafeText(raw || "", 120).replace(/\s+/g, "");
}

function normalizeBoutikImageUrl(raw) {
  const v = String(raw || "").trim();
  if (!v) return null;
  const lower = v.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return safePreview(v, 1000);
  }
  if (lower.startsWith("data:image")) {
    return safePreview(v, 250000);
  }
  return safePreview(v, 1000);
}

function normalizeBoutikProductPayload(raw = {}) {
  const barcode = normalizeBoutikBarcode(raw.barcode || raw.code || raw.sku || "");
  const name = toAsciiSafeText(raw.name || raw.productName || raw.product_name || "", 220);
  const category = toAsciiSafeText(raw.category || raw.categoryName || "General", 120) || "General";

  const priceRaw =
    raw.unitPrice ??
    raw.unit_price ??
    raw.price ??
    raw.price_usd ??
    raw.priceUSD;
  const unitPrice = Number(priceRaw);
  const price = Number.isFinite(unitPrice) ? Number(unitPrice.toFixed(2)) : NaN;

  const currency = normalizeBoutikCurrency(raw.currency || "USD", "USD");
  const imageUrl = normalizeBoutikImageUrl(raw.imageUrl || raw.image_url || raw.photo || "");
  const isActive = toBool(raw.isActive ?? raw.is_active ?? true, true) ? 1 : 0;
  const stockRaw = raw.stockQty ?? raw.stock_qty ?? raw.stock ?? null;
  const stockParsed = stockRaw == null || stockRaw === "" ? null : Number(stockRaw);
  const stockQty =
    stockParsed == null || Number.isNaN(stockParsed) ? null : Math.max(0, Math.floor(stockParsed));

  const errors = [];
  if (!barcode) errors.push("barcode requis.");
  if (!name) errors.push("name requis.");
  if (!category) errors.push("category requis.");
  if (!Number.isFinite(price) || price <= 0) errors.push("unitPrice invalide.");
  if (stockRaw != null && stockQty == null) errors.push("stockQty invalide.");

  return {
    ok: errors.length === 0,
    errors,
    value: {
      barcode,
      name,
      category,
      unitPrice: price,
      currency,
      imageUrl,
      isActive,
      stockQty,
    },
  };
}

function formatBoutikProductRow(row) {
  if (!row || typeof row !== "object") return null;
  return {
    ...row,
    unit_price: Number(row.unit_price || 0),
    stock_qty: Number.isFinite(Number(row.stock_qty)) ? Number(row.stock_qty) : 0,
    is_active: !!row.is_active,
    deleted_ts: row.deleted_ts ?? null,
    deleted_by: row.deleted_by ?? null,
  };
}

function getBoutikProfileRow(resellerId) {
  const row = db.prepare(`SELECT * FROM boutik_profiles WHERE reseller_id = ?`).get(resellerId);
  if (!row) {
    return {
      reseller_id: resellerId,
      business_name: "",
      business_category: "",
      pos_fee_percent: Number(PROVIDERS.moncashPosFeePercent || 0),
      currency: "USD",
      require_profile: 1,
      use_category_fees: 0,
      created_at: null,
      created_ts: null,
      updated_ts: null,
    };
  }

  const rowFee = normalizeBoutikPosFee(row.pos_fee_percent, null);
  return {
    ...row,
    pos_fee_percent:
      rowFee == null ? Number(PROVIDERS.moncashPosFeePercent || 0) : rowFee,
    currency: normalizeBoutikCurrency(row.currency, "USD"),
    require_profile: toBool(row.require_profile, true) ? 1 : 0,
    use_category_fees: toBool(row.use_category_fees, false) ? 1 : 0,
  };
}

function upsertBoutikProfile({
  resellerId,
  businessName,
  businessCategory,
  posFeePercent = null,
  currency = "USD",
  requireProfile = 1,
  useCategoryFees = 0,
}) {
  const rid = String(resellerId || "").trim();
  if (!rid) throw new Error("resellerId requis.");

  const existing = db.prepare(`SELECT * FROM boutik_profiles WHERE reseller_id = ?`).get(rid) || null;
  const profileBusinessName = toAsciiSafeText(businessName || "", 220);
  const profileBusinessCategory = toAsciiSafeText(businessCategory || "", 140);
  const profilePosFeePercent = normalizeBoutikPosFee(
    posFeePercent,
    normalizeBoutikPosFee(existing?.pos_fee_percent, Number(PROVIDERS.moncashPosFeePercent || 0))
  );
  const profileCurrency = normalizeBoutikCurrency(
    currency || existing?.currency || "USD",
    "USD"
  );
  const profileRequire = toBool(
    requireProfile == null ? existing?.require_profile : requireProfile,
    true
  ) ? 1 : 0;
  const profileUseCategoryFees = toBool(
    useCategoryFees == null ? existing?.use_category_fees : useCategoryFees,
    false
  ) ? 1 : 0;

  if (!profileBusinessName) throw new Error("businessName requis.");
  if (!profileBusinessCategory) throw new Error("businessCategory requis.");

  const { created_at, created_ts } = nowTimestamps();
  const updated_ts = nowUnix();

  db.prepare(
    `INSERT INTO boutik_profiles (
      reseller_id,
      business_name,
      business_category,
      pos_fee_percent,
      currency,
      require_profile,
      use_category_fees,
      created_at,
      created_ts,
      updated_ts
    ) VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(reseller_id) DO UPDATE SET
      business_name=excluded.business_name,
      business_category=excluded.business_category,
      pos_fee_percent=excluded.pos_fee_percent,
      currency=excluded.currency,
      require_profile=excluded.require_profile,
      use_category_fees=excluded.use_category_fees,
      updated_ts=excluded.updated_ts`
  ).run(
    rid,
    profileBusinessName,
    profileBusinessCategory,
    profilePosFeePercent,
    profileCurrency,
    profileRequire,
    profileUseCategoryFees,
    created_at,
    created_ts,
    updated_ts
  );

  return getBoutikProfileRow(rid);
}

function upsertBoutikProduct({ resellerId, payload }) {
  const rid = String(resellerId || "").trim();
  if (!rid) throw new Error("resellerId requis.");
  const normalized = normalizeBoutikProductPayload(payload || {});
  if (!normalized.ok) {
    throw new Error(normalized.errors.join(" "));
  }
  const p = normalized.value;
  const existing = db
    .prepare(`SELECT stock_qty FROM boutik_products WHERE reseller_id = ? AND barcode = ?`)
    .get(rid, p.barcode);
  const stockQty = p.stockQty == null ? Number(existing?.stock_qty || 0) : p.stockQty;
  const { created_at, created_ts } = nowTimestamps();
  const updated_ts = nowUnix();

  db.prepare(
    `INSERT INTO boutik_products (
      reseller_id,
      barcode,
      name,
      category,
      unit_price,
      currency,
      stock_qty,
      image_url,
      is_active,
      created_at,
      created_ts,
      updated_ts,
      deleted_ts,
      deleted_by
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(reseller_id, barcode) DO UPDATE SET
      name=excluded.name,
      category=excluded.category,
      unit_price=excluded.unit_price,
      currency=excluded.currency,
      stock_qty=excluded.stock_qty,
      image_url=excluded.image_url,
      is_active=excluded.is_active,
      updated_ts=excluded.updated_ts,
      deleted_ts=NULL,
      deleted_by=NULL`
  ).run(
    rid,
    p.barcode,
    p.name,
    p.category,
    p.unitPrice,
    p.currency,
    stockQty,
    p.imageUrl,
    p.isActive,
    created_at,
    created_ts,
    updated_ts,
    null,
    null
  );

  const row = db
    .prepare(`SELECT * FROM boutik_products WHERE reseller_id = ? AND barcode = ?`)
    .get(rid, p.barcode);
  return formatBoutikProductRow(row);
}

function listBoutikProducts({
  resellerId = "",
  includeDeleted = false,
  includeInactive = false,
  category = "",
  search = "",
  limit = 500,
}) {
  const where = [];
  const params = [];

  if (resellerId) {
    where.push(`p.reseller_id = ?`);
    params.push(String(resellerId).trim());
  }
  if (!includeDeleted) where.push(`(p.deleted_ts IS NULL OR p.deleted_ts = 0)`);
  if (!includeInactive) where.push(`IFNULL(p.is_active, 1) = 1`);
  if (category) {
    where.push(`LOWER(IFNULL(p.category,'')) = LOWER(?)`);
    params.push(String(category).trim());
  }
  if (search) {
    const like = `%${String(search).trim().toLowerCase()}%`;
    where.push(`(
      LOWER(IFNULL(p.name,'')) LIKE ?
      OR LOWER(IFNULL(p.barcode,'')) LIKE ?
      OR LOWER(IFNULL(p.category,'')) LIKE ?
      OR LOWER(IFNULL(p.reseller_id,'')) LIKE ?
    )`);
    params.push(like, like, like, like);
  }

  const rows = db
    .prepare(
      `SELECT
         p.*,
         r.agent_name
       FROM boutik_products p
       LEFT JOIN resellers r ON r.reseller_id = p.reseller_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY p.updated_ts DESC, p.created_ts DESC, p.id DESC
       LIMIT ?`
    )
    .all(...params, clampInt(limit, 1, MAX_LIST_LIMIT, 500));

  return rows.map(formatBoutikProductRow).filter(Boolean);
}

function normalizeBoutikSaleLines(lines = []) {
  if (!Array.isArray(lines)) return [];
  const out = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== "object") continue;
    const barcode = normalizeBoutikBarcode(raw.barcode || raw.code || raw.sku || "");
    const name = toAsciiSafeText(raw.name || raw.productName || raw.product_name || "", 220);
    const category = toAsciiSafeText(raw.category || raw.categoryName || "", 120);
    const qtyRaw = raw.quantity ?? raw.qty ?? raw.count ?? 0;
    const unitRaw =
      raw.unitPrice ??
      raw.unit_price ??
      raw.price ??
      raw.price_usd ??
      raw.priceUSD;
    const quantity = Math.max(1, Math.floor(Number(qtyRaw || 0)));
    const unitPrice = Number(unitRaw);
    if (!name || !Number.isFinite(unitPrice) || unitPrice <= 0) continue;
    out.push({
      barcode: barcode || null,
      name,
      category: category || null,
      quantity,
      unitPrice: Number(unitPrice.toFixed(2)),
      currency: normalizeBoutikCurrency(raw.currency || "USD", "USD"),
    });
  }
  return out;
}

function recordBoutikSale({
  resellerId,
  saleRef,
  paymentMethod = "",
  lines = [],
  currency = "USD",
  createdAt = null,
  createdTs = null,
}) {
  const rid = String(resellerId || "").trim();
  if (!rid) throw new Error("resellerId requis.");
  const saleLines = normalizeBoutikSaleLines(lines);
  if (!saleLines.length) throw new Error("Lines invalides.");
  const ref = toAsciiSafeText(saleRef || "", 120) || `BTK-${Date.now()}`;
  const normalizedCurrency = normalizeBoutikCurrency(currency || "USD", "USD");
  const createdAtText = createdAt || new Date().toISOString();
  const createdTsValue = Number.isFinite(Number(createdTs)) ? Number(createdTs) : nowUnix();
  const fx = money4OrNull(FALLBACK_FX_HTG_PER_UNIT) || 130;

  return db.transaction(() => {
    const existing = db
      .prepare(`SELECT * FROM boutik_sales WHERE reseller_id = ? AND sale_ref = ?`)
      .get(rid, ref);
    if (existing) {
      const items = db
        .prepare(`SELECT * FROM boutik_sale_items WHERE sale_id = ? ORDER BY id ASC`)
        .all(existing.id);
      return { sale: existing, items };
    }

    let totalUSD = 0;
    for (const line of saleLines) {
      totalUSD += Number(line.unitPrice || 0) * Number(line.quantity || 0);
    }
    totalUSD = Number(totalUSD.toFixed(2));
    const totalHTG = Number((normalizedCurrency === "USD" ? totalUSD * fx : totalUSD).toFixed(2));

    const saleInsert = db.prepare(
      `INSERT INTO boutik_sales (
        reseller_id, sale_ref, total_usd, total_htg, currency, payment_method, status,
        created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?)`
    );
    const saleResult = saleInsert.run(
      rid,
      ref,
      normalizedCurrency === "USD" ? totalUSD : null,
      normalizedCurrency === "USD" ? totalHTG : totalUSD,
      normalizedCurrency,
      toAsciiSafeText(paymentMethod || "", 80) || null,
      "COMPLETED",
      createdAtText,
      createdTsValue
    );

    const saleId = saleResult.lastInsertRowid;
    const insertItem = db.prepare(
      `INSERT INTO boutik_sale_items (
        sale_id, reseller_id, barcode, product_name, category, quantity, unit_price, line_total,
        currency, created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    );

    for (const line of saleLines) {
      const lineTotal = Number((Number(line.unitPrice || 0) * Number(line.quantity || 0)).toFixed(2));
      insertItem.run(
        saleId,
        rid,
        line.barcode || null,
        line.name,
        line.category || null,
        line.quantity,
        line.unitPrice,
        lineTotal,
        line.currency || normalizedCurrency,
        createdAtText,
        createdTsValue
      );

      if (line.barcode) {
        db.prepare(
          `UPDATE boutik_products
           SET stock_qty = CASE WHEN stock_qty - ? < 0 THEN 0 ELSE stock_qty - ? END,
               updated_ts = ?
           WHERE reseller_id = ? AND barcode = ?`
        ).run(line.quantity, line.quantity, createdTsValue, rid, line.barcode);
      }
    }

    const sale = db.prepare(`SELECT * FROM boutik_sales WHERE id = ?`).get(saleId);
    const items = db.prepare(`SELECT * FROM boutik_sale_items WHERE sale_id = ?`).all(saleId);
    return { sale, items };
  })();
}

function formatBoutikCategoryFeeRow(row) {
  if (!row || typeof row !== "object") return null;
  return {
    ...row,
    fee_percent: normalizeBoutikPosFee(row.fee_percent, 0) ?? 0,
    is_enabled: !!row.is_enabled,
    deleted_ts: row.deleted_ts ?? null,
    deleted_by: row.deleted_by ?? null,
  };
}

function listBoutikCategoryFees({
  resellerId = "",
  includeDeleted = false,
  includeDisabled = true,
  category = "",
  limit = 300,
}) {
  const where = [];
  const params = [];

  if (resellerId) {
    where.push(`f.reseller_id = ?`);
    params.push(String(resellerId).trim());
  }
  if (!includeDeleted) where.push(`(f.deleted_ts IS NULL OR f.deleted_ts = 0)`);
  if (!includeDisabled) where.push(`IFNULL(f.is_enabled, 1) = 1`);
  if (category) {
    where.push(`LOWER(IFNULL(f.category,'')) = LOWER(?)`);
    params.push(String(category).trim());
  }

  const rows = db
    .prepare(
      `SELECT
         f.*,
         r.agent_name
       FROM boutik_category_fees f
       LEFT JOIN resellers r ON r.reseller_id = f.reseller_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY f.updated_ts DESC, f.created_ts DESC, f.id DESC
       LIMIT ?`
    )
    .all(...params, clampInt(limit, 1, MAX_LIST_LIMIT, 300));

  return rows.map(formatBoutikCategoryFeeRow).filter(Boolean);
}

function upsertBoutikCategoryFee({ resellerId, category, feePercent, isEnabled = 1 }) {
  const rid = String(resellerId || "").trim();
  const cat = normalizeBoutikCategory(category || "");
  const fee = normalizeBoutikPosFee(feePercent, null);
  const enabled = toBool(isEnabled, true) ? 1 : 0;

  if (!rid) throw new Error("resellerId requis.");
  if (!cat) throw new Error("category requis.");
  if (fee == null) throw new Error("feePercent invalide.");

  const { created_at, created_ts } = nowTimestamps();
  const updated_ts = nowUnix();

  db.prepare(
    `INSERT INTO boutik_category_fees (
      reseller_id,
      category,
      fee_percent,
      is_enabled,
      created_at,
      created_ts,
      updated_ts,
      deleted_ts,
      deleted_by
    ) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(reseller_id, category) DO UPDATE SET
      fee_percent=excluded.fee_percent,
      is_enabled=excluded.is_enabled,
      updated_ts=excluded.updated_ts,
      deleted_ts=NULL,
      deleted_by=NULL`
  ).run(
    rid,
    cat,
    fee,
    enabled,
    created_at,
    created_ts,
    updated_ts,
    null,
    null
  );

  const row = db
    .prepare(`SELECT * FROM boutik_category_fees WHERE reseller_id = ? AND category = ?`)
    .get(rid, cat);
  return formatBoutikCategoryFeeRow(row);
}

function makeSezapayDepositCodeCandidate(resellerId) {
  const rid = String(resellerId || "USER")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(-8) || "USER";
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `SEZA-${rid}-${rand}`;
}

function normalizeSezapayMemoCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .trim();
}

function extractSezapayMemoCode(memoRaw) {
  const normalized = normalizeSezapayMemoCode(memoRaw);
  if (!normalized) return "";
  const m = normalized.match(/SEZA-[A-Z0-9]{2,16}-[A-Z0-9]{2,16}/);
  if (m && m[0]) return m[0];
  if (normalized.startsWith("SEZA-")) return normalized;
  return "";
}

function parseDepositTimestamp(input, fallbackTs = nowUnix()) {
  const v = input;
  if (v == null || v === "") return fallbackTs;
  if (typeof v === "number" && Number.isFinite(v)) {
    const n = Math.trunc(v);
    return n > 2000000000 ? Math.trunc(n / 1000) : n;
  }
  const s = String(v).trim();
  if (!s) return fallbackTs;
  const n = Number(s);
  if (Number.isFinite(n)) {
    const nn = Math.trunc(n);
    return nn > 2000000000 ? Math.trunc(nn / 1000) : nn;
  }
  const ms = Date.parse(s);
  if (Number.isFinite(ms)) return Math.trunc(ms / 1000);
  return fallbackTs;
}

function toUsdAmount(v) {
  if (typeof v === "number") return asMoney2(v);
  const n = Number(String(v ?? "").trim().replace(",", "."));
  return asMoney2(n);
}

function toIsoFromTs(ts) {
  const n = Number(ts || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  return new Date(n * 1000).toISOString();
}

function makeSezapayIntentId() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `ZINT_${ts}_${rand}`;
}

function makeSezapayWalletTransactionId() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(5).toString("hex").toUpperCase();
  return `ZELTX_${ts}_${rand}`;
}

function makeSezapayCashPayoutTransactionId() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(5).toString("hex").toUpperCase();
  return `ZELPO_${ts}_${rand}`;
}

function makeSezapayZelleFingerprint({
  providerTxId,
  senderName,
  memoRaw,
  amountUsd,
  depositTs,
}) {
  const seed = [
    String(providerTxId || "").trim().toUpperCase(),
    String(senderName || "").trim().toUpperCase(),
    normalizeSezapayMemoCode(memoRaw),
    Number(amountUsd || 0).toFixed(2),
    String(depositTs || 0),
  ].join("|");
  return crypto.createHash("sha1").update(seed).digest("hex");
}

function getSezapayWalletByResellerId(resellerId) {
  return db
    .prepare(`SELECT * FROM sezapay_wallets WHERE reseller_id = ?`)
    .get(String(resellerId || "").trim());
}

function ensureSezapayWallet(resellerId) {
  const rid = String(resellerId || "").trim();
  if (!rid) throw new Error("resellerId requis.");
  let row = getSezapayWalletByResellerId(rid);
  if (row) return row;

  const { created_at, created_ts } = nowTimestamps();
  let lastErr = null;

  for (let i = 0; i < 12; i += 1) {
    const depositCode = makeSezapayDepositCodeCandidate(rid);
    try {
      db.prepare(
        `INSERT INTO sezapay_wallets (
          reseller_id, user_id, deposit_code, balance_usd, created_at, created_ts, updated_ts
        ) VALUES (?,?,?,?,?,?,?)`
      ).run(rid, rid, depositCode, 0, created_at, created_ts, created_ts);
      row = getSezapayWalletByResellerId(rid);
      if (row) return row;
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || "");
      if (!msg.toLowerCase().includes("unique")) throw e;
    }
  }

  throw new Error(
    `Impossible de générer un code dépôt unique pour ${rid}${
      lastErr ? ` (${safePreview(lastErr.message || String(lastErr), 160)})` : ""
    }.`
  );
}

function getSezapayWalletTransactionById(transactionId) {
  return db
    .prepare(`SELECT * FROM sezapay_wallet_transactions WHERE transaction_id = ?`)
    .get(String(transactionId || "").trim());
}

function listSezapayWalletTransactions(resellerId, limit = 30) {
  return db
    .prepare(
      `SELECT *
       FROM sezapay_wallet_transactions
       WHERE reseller_id = ?
       ORDER BY created_ts DESC, id DESC
       LIMIT ?`
    )
    .all(String(resellerId || "").trim(), clampInt(limit, 1, 100, 30));
}

function senderStatusFromSezapayDeposit(depositCodeRaw) {
  const depositCode = normalizeSezapayMemoCode(depositCodeRaw);
  if (!depositCode || !depositCode.startsWith("SEZA-")) {
    return {
      ok: false,
      error: "depositCode invalide. Format attendu: SEZA-XXXX-1234",
    };
  }

  const wallet = db
    .prepare(`SELECT reseller_id, user_id, deposit_code FROM sezapay_wallets WHERE deposit_code = ?`)
    .get(depositCode);

  const latestDeposit = db
    .prepare(
      `SELECT *
       FROM sezapay_zelle_deposits
       WHERE memo_code = ?
       ORDER BY created_ts DESC, id DESC
       LIMIT 1`
    )
    .get(depositCode);

  let latestTx = null;
  if (wallet?.reseller_id) {
    latestTx = db
      .prepare(
        `SELECT *
         FROM sezapay_wallet_transactions
         WHERE reseller_id = ?
           AND memo_code = ?
           AND LOWER(type) = 'deposit_zelle'
         ORDER BY created_ts DESC, id DESC
         LIMIT 1`
      )
      .get(wallet.reseller_id, depositCode);
  }

  let status = "NO_DEPOSIT_YET";
  let message = "No deposit matched this code yet.";
  if (latestTx && String(latestTx.status || "").trim().toUpperCase() === "COMPLETED") {
    status = "CONFIRMED";
    message = "Deposit confirmed and credited to receiver wallet.";
  } else if (latestDeposit) {
    const dep = String(latestDeposit.status || "").trim().toUpperCase();
    if (dep === "RECEIVED") {
      status = "PENDING_CONFIRMATION";
      message = "Deposit received. Waiting backend confirmation.";
    } else if (dep === "MATCHED") {
      status = "CONFIRMED";
      message = "Deposit confirmed and credited to receiver wallet.";
    } else if (dep.startsWith("UNMATCHED")) {
      status = "REVIEW_REQUIRED";
      message = "Deposit received but code/matching review is required.";
    } else {
      status = dep || "PENDING_CONFIRMATION";
      message = "Deposit is being processed.";
    }
  }

  return {
    ok: true,
    depositCode,
    codeRegistered: !!wallet,
    status,
    message,
    latest: {
      amountUSD: latestTx
        ? Number(latestTx.amount_usd || 0)
        : (latestDeposit ? Number(latestDeposit.amount_usd || 0) : null),
      receivedAt: latestDeposit?.deposit_at || null,
      confirmedAt: latestTx?.created_at || null,
      receiptUrl: latestTx?.receipt_url || null,
    },
  };
}

function senderLookupDepositCodeByReseller(resellerIdRaw) {
  const resellerId = String(resellerIdRaw || "").trim();
  if (!resellerId) {
    return {
      ok: false,
      code: "reseller_required",
      error: "resellerId requis.",
    };
  }

  const wallet = db
    .prepare(`SELECT reseller_id, user_id, deposit_code FROM sezapay_wallets WHERE reseller_id = ?`)
    .get(resellerId);

  if (!wallet) {
    return {
      ok: false,
      code: "code_not_found",
      error: "No deposit code found for this receiver.",
    };
  }

  return {
    ok: true,
    resellerId: wallet.reseller_id,
    userId: wallet.user_id,
    depositCode: wallet.deposit_code,
    message: "Deposit code resolved.",
  };
}

function makeSenderRequestRef() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `SZSND_${ts}_${rand}`;
}

function senderPhoneForDisplay(phoneRaw) {
  const digits = toDigitsOnly(phoneRaw);
  if (!digits) return "";
  if (digits.startsWith("509") && digits.length === 11) return `+${digits}`;
  if (digits.length === 8) return `+509${digits}`;
  if (digits.length > 10) return `+${digits}`;
  return digits;
}

function buildSenderZelleRedirectBundle({
  amountUsd,
  memoText,
  senderRef,
}) {
  const amount = Number(amountUsd || 0).toFixed(2);
  const businessName = String(SEZAPAY_ZELLE_BUSINESS_NAME || "Seza App LLC").trim();
  const businessEmail = String(SEZAPAY_ZELLE_BUSINESS_EMAIL || "").trim();
  const businessPhoneDigits = toDigitsOnly(SEZAPAY_ZELLE_BUSINESS_PHONE || "");
  const businessPhone = senderPhoneForDisplay(businessPhoneDigits);
  const recipient = businessEmail || businessPhoneDigits || businessPhone;
  const deepLink = recipient
    ? `zelle://send?recipient=${encodeURIComponent(recipient)}&amount=${encodeURIComponent(
        amount
      )}&memo=${encodeURIComponent(memoText)}`
    : "";

  const webUrl = String(SEZAPAY_ZELLE_REDIRECT_URL || "https://www.zellepay.com/").trim();
  const primaryRedirect = deepLink || webUrl;
  const fallbackUrl = webUrl || "https://www.zellepay.com/";
  const shareText = [
    "SezaPay Zelle Payment",
    businessName ? `Business: ${businessName}` : "",
    `Amount: $${amount}`,
    `Memo: ${memoText}`,
    businessEmail ? `Send to Email: ${businessEmail}` : "",
    businessPhone ? `Send to Phone: ${businessPhone}` : "",
    `Reference: ${senderRef}`,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    redirectUrl: primaryRedirect,
    appUrl: deepLink || null,
    webUrl: webUrl || null,
    fallbackUrl,
    recipient: recipient || null,
    businessName: businessName || null,
    businessEmail: businessEmail || null,
    businessPhone: businessPhone || null,
    memoText,
    amountUSD: Number(amount),
    senderRef,
    shareText,
  };
}

function startSenderZelleRequest({
  senderName,
  senderPhone,
  amountUSD,
  depositCode,
}) {
  const code = normalizeSezapayMemoCode(depositCode);
  if (!code || !code.startsWith("SEZA-")) {
    return {
      ok: false,
      code: "invalid_deposit_code",
      error: "depositCode invalide. Format attendu: SEZA-XXXX-1234",
    };
  }
  const wallet = db
    .prepare(`SELECT reseller_id, user_id, deposit_code FROM sezapay_wallets WHERE deposit_code = ?`)
    .get(code);
  if (!wallet) {
    return {
      ok: false,
      code: "code_not_found",
      error: "depositCode introuvable. Vérifiez le code du receiver.",
    };
  }

  const amount = toUsdAmount(amountUSD);
  if (!(amount > 0)) {
    return {
      ok: false,
      code: "invalid_amount",
      error: "amountUSD invalide (minimum 0.01).",
    };
  }

  const hasRecipient = !!(
    String(SEZAPAY_ZELLE_BUSINESS_EMAIL || "").trim() ||
    toDigitsOnly(SEZAPAY_ZELLE_BUSINESS_PHONE || "")
  );
  if (!hasRecipient) {
    return {
      ok: false,
      code: "zelle_not_configured",
      error: "Zelle receiver is not configured. Set SEZAPAY_ZELLE_BUSINESS_EMAIL or SEZAPAY_ZELLE_BUSINESS_PHONE.",
    };
  }

  const senderRef = makeSenderRequestRef();
  const now = nowUnix();
  const senderNameClean = String(senderName || "").trim();
  const senderPhoneClean = senderPhoneForDisplay(senderPhone || "");
  const memoText = `${code} ${senderRef}`;
  const redirect = buildSenderZelleRedirectBundle({
    amountUsd: amount,
    memoText,
    senderRef,
  });

  db.prepare(
    `INSERT INTO sezapay_sender_requests (
      sender_ref, reseller_id, user_id, sender_name, sender_phone,
      amount_usd, deposit_code, memo_text, zelle_business_email, zelle_business_phone,
      redirect_primary_url, status, created_at, created_ts
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    senderRef,
    wallet.reseller_id || null,
    wallet.user_id || null,
    senderNameClean || null,
    senderPhoneClean || null,
    amount,
    code,
    memoText,
    redirect.businessEmail || null,
    redirect.businessPhone || null,
    redirect.redirectUrl || null,
    "STARTED",
    toIsoFromTs(now),
    now
  );

  return {
    ok: true,
    senderRef,
    depositCode: code,
    amountUSD: amount,
    memoText,
    receiver: {
      resellerId: wallet.reseller_id,
      userId: wallet.user_id,
    },
    redirect,
  };
}

function completeSezapayCashPayout({
  resellerId,
  transactionId,
  receiverName = "",
  receiverPhone = "",
  note = "",
  actor = "",
}) {
  const rid = String(resellerId || "").trim();
  const txId = String(transactionId || "").trim();
  const receiverNameClean = String(receiverName || "").trim();
  const receiverPhoneClean = String(receiverPhone || "").trim();
  const noteClean = String(note || "").trim();
  const actorClean = String(actor || "pos").trim() || "pos";
  const now = nowUnix();

  const apply = db.transaction(() => {
    const sourceTx = db.prepare(
      `SELECT * FROM sezapay_wallet_transactions WHERE transaction_id = ? AND reseller_id = ?`
    ).get(txId, rid);
    if (!sourceTx) return { ok: false, code: "tx_not_found" };

    const txType = String(sourceTx.type || "").toLowerCase();
    if (txType !== "deposit_zelle") {
      return { ok: false, code: "tx_not_cashout_source", txType };
    }

    const txStatus = String(sourceTx.status || "").trim().toUpperCase();
    if (txStatus !== "COMPLETED") {
      return { ok: false, code: "tx_not_completed", txStatus };
    }

    const cashStatus = String(sourceTx.cash_payout_status || "PENDING")
      .trim()
      .toUpperCase();
    if (cashStatus === "PAID") {
      return { ok: true, alreadyPaid: true, sourceTx };
    }

    const payoutAmount = Number(sourceTx.amount_usd || 0);
    if (!(payoutAmount > 0)) {
      return { ok: false, code: "invalid_source_amount" };
    }

    const wallet = db
      .prepare(`SELECT * FROM sezapay_wallets WHERE reseller_id = ?`)
      .get(rid);
    if (!wallet) return { ok: false, code: "wallet_not_found" };

    const balanceBefore = Number(wallet.balance_usd || 0);
    if (balanceBefore < payoutAmount) {
      return {
        ok: false,
        code: "insufficient_wallet_balance",
        balanceUsd: balanceBefore,
        requiredUsd: payoutAmount,
      };
    }

    const balanceAfter = Number((balanceBefore - payoutAmount).toFixed(2));
    db.prepare(
      `UPDATE sezapay_wallets
       SET balance_usd = ?, updated_ts = ?
       WHERE reseller_id = ?`
    ).run(balanceAfter, now, rid);

    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET cash_payout_status = ?,
           cash_payout_ts = ?,
           cash_payout_by = ?,
           receiver_name = ?,
           receiver_phone = ?,
           cash_payout_note = ?
       WHERE id = ?`
    ).run(
      "PAID",
      now,
      actorClean,
      receiverNameClean || null,
      receiverPhoneClean || null,
      noteClean || null,
      sourceTx.id
    );

    const payoutTxId = makeSezapayCashPayoutTransactionId();
    const payoutNote = noteClean || `Cash paid to receiver for ${sourceTx.transaction_id}`;
    db.prepare(
      `INSERT INTO sezapay_wallet_transactions (
        transaction_id, user_id, reseller_id, type, amount_usd,
        balance_before, balance_after, sender_name, memo_code,
        status, source_event_id, receipt_status, notification_status,
        cash_payout_status, cash_payout_ts, cash_payout_by,
        receiver_name, receiver_phone, cash_payout_note,
        created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      payoutTxId,
      sourceTx.user_id,
      sourceTx.reseller_id,
      "cash_payout_pos",
      payoutAmount,
      balanceBefore,
      balanceAfter,
      null,
      sourceTx.memo_code || null,
      "completed",
      sourceTx.source_event_id || null,
      "skipped",
      "skipped",
      "N/A",
      now,
      actorClean,
      receiverNameClean || null,
      receiverPhoneClean || null,
      payoutNote,
      toIsoFromTs(now),
      now
    );

    return {
      ok: true,
      alreadyPaid: false,
      sourceTx: db
        .prepare(`SELECT * FROM sezapay_wallet_transactions WHERE id = ?`)
        .get(sourceTx.id),
      payoutTx: getSezapayWalletTransactionById(payoutTxId),
      walletBalanceUsd: balanceAfter,
      amountUsd: payoutAmount,
    };
  });

  return apply();
}

function sanitizeZelleIntentStatus(raw) {
  const up = String(raw || "").trim().toUpperCase();
  if (up === "WAITING_CONFIRMATION" || up === "COMPLETED" || up === "EXPIRED") {
    return up;
  }
  return "WAITING_CONFIRMATION";
}

function requireZelleIngestAuth(req, res) {
  if (!SEZAPAY_ZELLE_WEBHOOK_KEY) {
    return requireAdmin(req, res);
  }
  const key =
    String(
      req.headers["x-zelle-webhook-key"] ||
      req.headers["x-sezapay-zelle-key"] ||
      req.query.webhookKey ||
      req.query.key ||
      req.body?.webhookKey ||
      ""
    ).trim();
  if (key !== SEZAPAY_ZELLE_WEBHOOK_KEY) {
    res.status(401).json({ error: "Unauthorized – invalid Zelle webhook key." });
    return false;
  }
  return true;
}

async function triggerSezapayZelleReceiptHook(payload) {
  const url = String(SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL || "").trim();
  if (!url) return { ok: false, skipped: true, reason: "hook_not_configured" };
  let targetUrl = "";
  try {
    targetUrl = new URL(url).toString();
  } catch (e) {
    return {
      ok: false,
      skipped: false,
      reason: "receipt_hook_invalid_url",
      details: safePreview(e?.message || String(e), 220),
    };
  }

  const raw = payload && typeof payload === "object" ? payload : {};
  const transactionId = toAsciiSafeText(raw.transactionId || raw.transaction_id || "", 120);
  const userId = toAsciiSafeText(raw.userId || raw.user_id || "", 120);
  const resellerId = toAsciiSafeText(raw.resellerId || raw.reseller_id || "", 120);
  const senderName = toAsciiSafeText(raw.senderName || raw.sender_name || "", 160);
  const memoCode = toAsciiSafeText(raw.memoCode || raw.memo_code || "", 180);
  const type = toAsciiSafeText(raw.type || "deposit_zelle", 40) || "deposit_zelle";
  const status = toAsciiSafeText(raw.status || "completed", 40) || "completed";
  const createdAt = toAsciiSafeText(raw.createdAt || raw.created_at || "", 80);
  const depositAt = toAsciiSafeText(raw.depositAt || raw.deposit_at || "", 80);

  const amountNum = toUsdAmount(raw.amountUsd ?? raw.amountUSD ?? raw.amount_usd);
  const balanceBeforeNum = Number(raw.balanceBefore ?? raw.balance_before);
  const balanceAfterNum = Number(raw.balanceAfter ?? raw.balance_after);

  const amountUsd = amountNum > 0 ? Number(amountNum.toFixed(2)) : 0;
  const balanceBefore = Number.isFinite(balanceBeforeNum) ? Number(balanceBeforeNum.toFixed(2)) : 0;
  const balanceAfter = Number.isFinite(balanceAfterNum) ? Number(balanceAfterNum.toFixed(2)) : 0;

  if (!transactionId) {
    return { ok: false, skipped: false, reason: "receipt_hook_invalid_payload_txid" };
  }

  // Keep both camelCase + snake_case keys to support different receipt generators.
  const payloadForHook = sanitizeHookPayload({
    transactionId,
    userId,
    resellerId,
    type,
    amountUsd,
    amountUSD: amountUsd,
    amountUsdText: amountUsd.toFixed(2),
    balanceBefore,
    balanceAfter,
    senderName: senderName || "",
    memoCode: memoCode || "",
    status,
    depositAt: depositAt || null,
    createdAt: createdAt || null,
    transaction_id: transactionId,
    user_id: userId,
    reseller_id: resellerId,
    amount_usd: amountUsd,
    amount_usd_text: amountUsd.toFixed(2),
    balance_before: balanceBefore,
    balance_after: balanceAfter,
    sender_name: senderName || "",
    memo_code: memoCode || "",
    created_at: createdAt || null,
    deposit_at: depositAt || null,
  });

  try {
    const resp = await fetchFn(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadForHook),
    });
    const txt = await resp.text();
    let data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch {}

    if (!resp.ok) {
      return {
        ok: false,
        skipped: false,
        reason: `receipt_hook_http_${resp.status}`,
        details: safePreview(txt, 320),
      };
    }

    const payloadError = String(
      data?.error || data?.message || data?.detail || data?.details || ""
    ).trim();
    if (payloadError && String(data?.ok ?? "").toLowerCase() === "false") {
      return {
        ok: false,
        skipped: false,
        reason: "receipt_hook_payload_error",
        details: safePreview(payloadError, 320),
        data,
      };
    }

    const receiptUrlFromText = /^https?:\/\//i.test(String(txt || "").trim())
      ? String(txt || "").trim()
      : "";
    const receiptUrl = String(
      data?.receiptUrl ||
      data?.receiptURL ||
      data?.url ||
      data?.downloadUrl ||
      receiptUrlFromText ||
      ""
    ).trim();

    if (!receiptUrl) {
      return {
        ok: false,
        skipped: false,
        reason: "receipt_hook_missing_url",
        details: safePreview(payloadError || txt, 320),
        data,
      };
    }

    return { ok: true, skipped: false, receiptUrl, data };
  } catch (e) {
    return {
      ok: false,
      skipped: false,
      reason: "receipt_hook_network_error",
      details: safePreview(e?.message || String(e), 320),
    };
  }
}

async function triggerSezapayZelleNotifyHook(payload) {
  const url = String(SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL || "").trim();
  if (!url) return { ok: false, skipped: true, reason: "hook_not_configured" };
  let targetUrl = "";
  try {
    targetUrl = new URL(url).toString();
  } catch (e) {
    return {
      ok: false,
      skipped: false,
      reason: "notify_hook_invalid_url",
      details: safePreview(e?.message || String(e), 220),
    };
  }
  const payloadForHook = sanitizeHookPayload(payload && typeof payload === "object" ? payload : {});
  try {
    const resp = await fetchFn(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadForHook),
    });
    const txt = await resp.text();
    if (!resp.ok) {
      return {
        ok: false,
        skipped: false,
        reason: `notify_hook_http_${resp.status}`,
        details: safePreview(txt, 320),
      };
    }
    return { ok: true, skipped: false, details: safePreview(txt, 200) };
  } catch (e) {
    return {
      ok: false,
      skipped: false,
      reason: "notify_hook_network_error",
      details: safePreview(e?.message || String(e), 320),
    };
  }
}

async function ingestSezapayZelleDepositEvent(rawEvent, actor = "system") {
  const now = nowUnix();
  const senderName = String(rawEvent?.senderName ?? rawEvent?.sender_name ?? rawEvent?.from ?? "").trim();
  const memoRaw = String(rawEvent?.memo ?? rawEvent?.memo_code ?? rawEvent?.note ?? rawEvent?.description ?? "").trim();
  const memoCode = extractSezapayMemoCode(memoRaw);
  const amountUsd = toUsdAmount(rawEvent?.amountUSD ?? rawEvent?.amount_usd ?? rawEvent?.amount);
  const providerTxId = String(
    rawEvent?.providerTxId ??
    rawEvent?.provider_tx_id ??
    rawEvent?.transactionId ??
    rawEvent?.transaction_id ??
    rawEvent?.txId ??
    rawEvent?.txid ??
    rawEvent?.id ??
    ""
  ).trim();
  const depositTs = parseDepositTimestamp(
    rawEvent?.timestamp ??
    rawEvent?.depositTs ??
    rawEvent?.deposit_ts ??
    rawEvent?.createdAt ??
    rawEvent?.date,
    now
  );
  const depositAt = toIsoFromTs(depositTs);

  if (!(amountUsd > 0)) {
    return { ok: false, status: "REJECTED", reason: "amount_usd_invalid" };
  }

  const fingerprint = makeSezapayZelleFingerprint({
    providerTxId,
    senderName,
    memoRaw,
    amountUsd,
    depositTs,
  });

  const existing = db
    .prepare(`SELECT * FROM sezapay_zelle_deposits WHERE event_fingerprint = ?`)
    .get(fingerprint);
  if (existing) {
    return {
      ok: true,
      duplicate: true,
      status: String(existing.status || "RECEIVED").toUpperCase(),
      depositId: existing.id,
      transactionId: existing.matched_transaction_id || null,
      resellerId: existing.matched_reseller_id || null,
      memoCode: existing.memo_code || memoCode || "",
      amountUsd: Number(existing.amount_usd || amountUsd),
    };
  }

  db.prepare(
    `INSERT INTO sezapay_zelle_deposits (
      provider_tx_id, event_fingerprint, sender_name, amount_usd,
      memo_raw, memo_code, deposit_at, deposit_ts,
      status, raw_payload, created_ts, updated_ts
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    providerTxId || null,
    fingerprint,
    senderName || null,
    amountUsd,
    memoRaw || null,
    memoCode || null,
    depositAt,
    depositTs,
    "RECEIVED",
    JSON.stringify(rawEvent || {}),
    now,
    now
  );

  const deposit = db
    .prepare(`SELECT * FROM sezapay_zelle_deposits WHERE event_fingerprint = ?`)
    .get(fingerprint);
  if (!deposit) throw new Error("Zelle deposit insert failed unexpectedly.");

  if (!memoCode) {
    db.prepare(`UPDATE sezapay_zelle_deposits SET status = ?, updated_ts = ? WHERE id = ?`)
      .run("UNMATCHED_NO_CODE", nowUnix(), deposit.id);
    return {
      ok: true,
      matched: false,
      status: "UNMATCHED_NO_CODE",
      depositId: deposit.id,
      amountUsd,
      memoCode: "",
    };
  }

  const wallet = db
    .prepare(`SELECT * FROM sezapay_wallets WHERE deposit_code = ?`)
    .get(memoCode);
  if (!wallet) {
    db.prepare(`UPDATE sezapay_zelle_deposits SET status = ?, updated_ts = ? WHERE id = ?`)
      .run("UNMATCHED_CODE_NOT_FOUND", nowUnix(), deposit.id);
    return {
      ok: true,
      matched: false,
      status: "UNMATCHED_CODE_NOT_FOUND",
      depositId: deposit.id,
      amountUsd,
      memoCode,
    };
  }

  const applyMatchTx = db.transaction(() => {
    const freshWallet = db
      .prepare(`SELECT * FROM sezapay_wallets WHERE reseller_id = ?`)
      .get(wallet.reseller_id);
    if (!freshWallet) throw new Error("SezaPay wallet introuvable au moment du matching.");

    const balanceBefore = Number(freshWallet.balance_usd || 0);
    const balanceAfter = Number((balanceBefore + amountUsd).toFixed(2));
    const transactionId = makeSezapayWalletTransactionId();
    const createdAt = toIsoFromTs(nowUnix());

    db.prepare(
      `UPDATE sezapay_wallets
       SET balance_usd = ?, updated_ts = ?
       WHERE reseller_id = ?`
    ).run(balanceAfter, nowUnix(), freshWallet.reseller_id);

    db.prepare(
      `INSERT INTO sezapay_wallet_transactions (
        transaction_id, user_id, reseller_id, type, amount_usd,
        balance_before, balance_after, sender_name, memo_code,
        status, source_event_id, created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      transactionId,
      freshWallet.user_id || freshWallet.reseller_id,
      freshWallet.reseller_id,
      "deposit_zelle",
      amountUsd,
      balanceBefore,
      balanceAfter,
      senderName || null,
      memoCode,
      "completed",
      deposit.id,
      createdAt,
      nowUnix()
    );

    const pendingIntent = db.prepare(
      `SELECT *
       FROM sezapay_zelle_intents
       WHERE reseller_id = ?
         AND status = 'WAITING_CONFIRMATION'
       ORDER BY created_ts ASC
       LIMIT 1`
    ).get(freshWallet.reseller_id);

    if (pendingIntent) {
      db.prepare(
        `UPDATE sezapay_zelle_intents
         SET status = ?, updated_ts = ?, confirmed_tx_id = ?, confirmed_event_id = ?
         WHERE intent_id = ?`
      ).run("COMPLETED", nowUnix(), transactionId, deposit.id, pendingIntent.intent_id);
    }

    db.prepare(
      `UPDATE sezapay_zelle_deposits
       SET status = ?, updated_ts = ?,
           matched_user_id = ?, matched_reseller_id = ?,
           matched_transaction_id = ?, matched_intent_id = ?
       WHERE id = ?`
    ).run(
      "MATCHED",
      nowUnix(),
      freshWallet.user_id || freshWallet.reseller_id,
      freshWallet.reseller_id,
      transactionId,
      pendingIntent?.intent_id || null,
      deposit.id
    );

    return {
      wallet: freshWallet,
      transactionId,
      balanceBefore,
      balanceAfter,
      intentId: pendingIntent?.intent_id || null,
    };
  });

  const matched = applyMatchTx();
  const txRow = getSezapayWalletTransactionById(matched.transactionId);
  const receiptPayload = {
    transactionId: matched.transactionId,
    userId: wallet.user_id || wallet.reseller_id,
    resellerId: wallet.reseller_id,
    type: "deposit_zelle",
    amountUsd,
    balanceBefore: matched.balanceBefore,
    balanceAfter: matched.balanceAfter,
    senderName: senderName || null,
    memoCode,
    status: "completed",
    depositAt,
    createdAt: txRow?.created_at || toIsoFromTs(nowUnix()),
  };

  const receiptResult = await triggerSezapayZelleReceiptHook(receiptPayload);
  if (receiptResult.ok && receiptResult.receiptUrl) {
    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET receipt_url = ?, receipt_status = ?
       WHERE transaction_id = ?`
    ).run(receiptResult.receiptUrl, "generated", matched.transactionId);
  } else {
    const status = receiptResult.skipped ? "skipped" : "failed";
    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET receipt_status = ?
       WHERE transaction_id = ?`
    ).run(status, matched.transactionId);
    if (!receiptResult.skipped) {
      console.warn(
        `[SezaPay][ReceiptHook] tx=${matched.transactionId} reason=${receiptResult.reason || "unknown"} details=${safePreview(
          receiptResult.details || JSON.stringify(receiptResult.data || {}),
          300
        )}`
      );
    }
  }

  const notifyPayload = {
    event: "zelle_deposit_confirmed",
    transactionId: matched.transactionId,
    userId: wallet.user_id || wallet.reseller_id,
    resellerId: wallet.reseller_id,
    amountUsd,
    balanceAfter: matched.balanceAfter,
    memoCode,
    senderName: senderName || null,
  };
  const notifyResult = await triggerSezapayZelleNotifyHook(notifyPayload);
  if (notifyResult.ok || notifyResult.skipped) {
    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET notification_status = ?, notification_error = NULL
       WHERE transaction_id = ?`
    ).run(notifyResult.skipped ? "skipped" : "sent", matched.transactionId);
  } else {
    db.prepare(
      `UPDATE sezapay_wallet_transactions
       SET notification_status = ?, notification_error = ?
       WHERE transaction_id = ?`
    ).run("failed", notifyResult.details || notifyResult.reason || "notification_failed", matched.transactionId);
  }

  return {
    ok: true,
    matched: true,
    status: "MATCHED",
    depositId: deposit.id,
    transactionId: matched.transactionId,
    resellerId: wallet.reseller_id,
    userId: wallet.user_id || wallet.reseller_id,
    intentId: matched.intentId,
    amountUsd,
    balanceBefore: matched.balanceBefore,
    balanceAfter: matched.balanceAfter,
    memoCode,
    senderName,
    actor,
  };
}

function walletTargetFromRechargeProvider(providerRaw) {
  const provider = String(providerRaw || "").trim().toLowerCase();
  if (["topup", "wallet_topup", "moncash_topup", "mc_topup"].includes(provider)) return "topup";
  return "prefund";
}
function walletRefPrefixFromTarget(walletTarget) {
  return walletTarget === "topup" ? "MCTU" : "MCPF";
}
function sanitizeMoncashOrderId(input, fallbackPrefix = "MC") {
  const prefix = (
    String(fallbackPrefix || "MC")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 6) || "MC"
  );
  const raw = String(input || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  const clipped = raw.slice(0, 32);
  if (clipped.length >= 6) return clipped;
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}${ts}${rand}`.slice(0, 32);
}
function buildMoncashOrderIdFallback(input, fallbackPrefix = "MC") {
  const seed = sanitizeMoncashOrderId(input, fallbackPrefix);
  const seedPrefix = (seed.slice(0, 6) || fallbackPrefix || "MC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6) || "MC";
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(5).toString("hex").toUpperCase();
  return sanitizeMoncashOrderId(`${seedPrefix}${ts}${rand}`, seedPrefix);
}
function makeMoncashRechargeReference({ resellerId, provider }) {
  const walletTarget = walletTargetFromRechargeProvider(provider);
  const prefix = walletRefPrefixFromTarget(walletTarget);
  const rid =
    String(resellerId || "AGENT")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(-8) || "AGENT";
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return sanitizeMoncashOrderId(`${prefix}-${rid}-${ts}-${rand}`, prefix);
}
function makeRechargeCreditTxRef(walletTarget) {
  const prefix = walletRefPrefixFromTarget(walletTarget);
  const rand = crypto.randomBytes(6).toString("hex").toUpperCase();
  return `${prefix}_TX_${rand}`;
}
function walletTargetForRechargeRow(row) {
  return walletTargetFromRechargeProvider(row?.provider);
}
function creditRechargeWallet(resellerId, amountHTG, walletTarget) {
  const amt = Number(amountHTG || 0);
  if (!(amt > 0)) return;
  const reseller = getResellerById(resellerId);
  if (!reseller) {
    throw new Error("Reseller introuvable pour impact wallet recharge.");
  }

  const isPrefund = walletTarget === "prefund";
  const bal = isPrefund ? moncashBalanceOf(reseller) : topupBalanceOf(reseller);
  if (bal < amt) {
    throw new Error(
      `Solde ${isPrefund ? "prefund" : "topup"} insuffisant. Balance=${bal} HTG, requis=${amt} HTG.`
    );
  }

  // Requested behavior: recharge confirmation debits account (not add).
  if (isPrefund) updateResellerMoncashBalance(resellerId, -amt);
  else updateResellerTopupBalance(resellerId, -amt);
}

// Admin auth
function requireAdmin(req, res) {
  if (!ADMIN_API_KEY) return true;
  const key = (req.query.adminKey || req.query.key || req.headers["x-admin-key"] || "").toString().trim();
  if (key !== ADMIN_API_KEY) {
    res.status(401).json({ error: "Unauthorized – invalid admin key." });
    return false;
  }
  return true;
}

/* ======================================================
   Bootstrap demo reseller + demo login
====================================================== */
(function bootstrapDefaultReseller() {
  const row = db.prepare(`SELECT COUNT(*) as c FROM resellers`).get();
  if (row.c === 0) {
    const resellerId = "agent-demo";
    const agentName = "Agent Demo";
    createReseller(resellerId, agentName, INITIAL_BALANCE_HTG);

    const existingLogin = getAgentLoginByResellerId(resellerId);
    if (!existingLogin) {
      const { created_at, created_ts } = nowTimestamps();
      const demoCode = "DEMO-0001";
      const demoPin = "1234";
      const pinHash = bcrypt.hashSync(demoPin, 10);

      db.prepare(
        `INSERT INTO agent_logins (
          reseller_id, access_code, agent_name, pin_hash, is_active, created_at, created_ts
        ) VALUES (?,?,?,?,?,?,?)`
      ).run(resellerId, demoCode, agentName, pinHash, 1, created_at, created_ts);
    }
  }
})();

/* ======================================================
   Reloadly token + helpers
====================================================== */
let cachedToken = null;
let tokenExpiresAt = 0;

async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 60_000) return cachedToken;

  if (!CLIENT_ID || !CLIENT_SECRET) {
    const hint =
      ENV === "production"
        ? "RELOADLY_LIVE_CLIENT_ID / RELOADLY_LIVE_CLIENT_SECRET"
        : "RELOADLY_SANDBOX_CLIENT_ID / RELOADLY_SANDBOX_CLIENT_SECRET (ou RELOADLY_CLIENT_ID / RELOADLY_CLIENT_SECRET)";
    throw new Error(`Reloadly credentials missing for ENV=${ENV}. Check .env or HARD_CODED: set ${hint}.`);
  }

  const body = { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: "client_credentials", audience: AIRTIME_BASE };

  const r = await fetchFn(AUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  let data = {};
  try { data = await r.json(); } catch {}

  if (!r.ok) {
    if (data && data.errorCode === "CREDENTIAL_VS_ENVIRONMENT_MISMATCH") {
      throw new Error(`Reloadly Auth Error (ENV mismatch). You are ENV=${ENV} with wrong keys (sandbox vs production).`);
    }
    throw new Error("Reloadly Auth Error: " + JSON.stringify(data));
  }

  cachedToken = data.access_token;
  tokenExpiresAt = now + (data.expires_in || 0) * 1000;
  return cachedToken;
}

async function getReloadlyBalance() {
  const token = await getAccessToken();
  const r = await fetchFn(`${AIRTIME_BASE}/accounts/balance`, {
    method: "GET",
    headers: { Accept: "application/com.reloadly.topups-v1+json", Authorization: `Bearer ${token}` },
  });
  const data = await r.json();
  if (!r.ok) throw new Error("Balance error: " + JSON.stringify(data));
  return data;
}

/* ======================================================
   Airalo token + helpers
====================================================== */
let airaloAccessToken = null;
let airaloTokenExpMs = 0;

function airaloV2Url(pathname, query = null) {
  const path = String(pathname || "").startsWith("/") ? String(pathname || "") : `/${String(pathname || "")}`;
  const u = new URL(`${AIRALO_API_BASE}/v2${path}`);
  if (query && typeof query === "object") {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      const sv = String(v).trim();
      if (!sv) continue;
      u.searchParams.set(k, sv);
    }
  }
  return u.toString();
}

function buildMultipartOrUrlEncoded(fields) {
  if (typeof FormData !== "undefined") {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields || {})) {
      if (v === undefined || v === null) continue;
      fd.set(k, String(v));
    }
    return { body: fd, headers: { Accept: "application/json" } };
  }

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined || v === null) continue;
    params.set(k, String(v));
  }
  return {
    body: params.toString(),
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
  };
}

function parseJsonLenient(txt) {
  try {
    const parsed = JSON.parse(txt);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function getAiraloAccessToken({ forceRefresh = false } = {}) {
  if (!AIRALO_CONFIGURED) {
    throw new Error("Airalo is not configured. Set AIRALO_CLIENT_ID and AIRALO_CLIENT_SECRET in backend .env.");
  }

  const now = Date.now();
  if (!forceRefresh && airaloAccessToken && now < airaloTokenExpMs - 60_000) {
    return airaloAccessToken;
  }

  const url = airaloV2Url("/token");
  const post = buildMultipartOrUrlEncoded({
    client_id: AIRALO_CLIENT_ID,
    client_secret: AIRALO_CLIENT_SECRET,
    grant_type: "client_credentials",
  });

  const r = await fetchFn(url, { method: "POST", headers: post.headers, body: post.body });
  const txt = await r.text();
  const data = parseJsonLenient(txt);
  const payload = (data && data.data && typeof data.data === "object") ? data.data : data;
  const token = String(payload.token || payload.access_token || "").trim();
  const expiresIn = Number(payload.expires_in || payload.expires || 3600);

  if (!r.ok || !token) {
    throw new Error(`Airalo token error: HTTP ${r.status} ${safePreview(txt, 900)}`);
  }

  airaloAccessToken = token;
  airaloTokenExpMs = now + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000;
  return airaloAccessToken;
}

async function airaloAuthedFetch({
  method = "GET",
  path,
  query = null,
  language = "",
  body = null,
  headers = {},
  retry = true,
}) {
  const token = await getAiraloAccessToken({ forceRefresh: false });
  const url = airaloV2Url(path, query);
  const reqHeaders = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
    ...headers,
  };
  if (language) reqHeaders["Accept-Language"] = String(language).trim();

  const r = await fetchFn(url, { method, headers: reqHeaders, body });
  const txt = await r.text();
  const data = parseJsonLenient(txt);

  if (r.status === 401 && retry) {
    await getAiraloAccessToken({ forceRefresh: true });
    return airaloAuthedFetch({ method, path, query, language, body, headers, retry: false });
  }

  if (!r.ok) {
    throw new Error(`Airalo ${method} ${path} failed: HTTP ${r.status} ${safePreview(txt, 1200)}`);
  }
  return data;
}

async function airaloGetPackages({ countryCode, type = "local", limit = 50, page = 1 }) {
  const normalizedType = String(type || "local").trim().toLowerCase();
  const normalizedCountry = String(countryCode || "").trim().toUpperCase();
  const query = {
    "filter[type]": normalizedType,
    limit: String(limit || 50),
    page: String(page || 1),
  };
  if (normalizedCountry) {
    query["filter[country]"] = normalizedCountry;
  }
  return airaloAuthedFetch({
    method: "GET",
    path: "/packages",
    query,
  });
}

async function airaloGetCountries({ limit = 500, page = 1 }) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit || 500) || 500));
  const safePage = Math.max(1, Math.min(500, Number(page || 1) || 1));
  return airaloAuthedFetch({
    method: "GET",
    path: "/countries",
    query: {
      limit: String(safeLimit),
      page: String(safePage),
    },
  });
}

function normalizeAiraloCountriesPayload(payload) {
  const root = payload && typeof payload === "object" ? payload : {};
  const rows = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.countries)
    ? root.countries
    : Array.isArray(root.items)
    ? root.items
    : [];
  const byCode = new Map();

  for (const row of rows) {
    const item = row && typeof row === "object" ? row : {};
    const code = String(
      item.code || item.country_code || item.iso2 || item.iso || item.slug || ""
    )
      .trim()
      .toUpperCase();
    if (!code) continue;
    const fallbackName = AIRALO_FALLBACK_COUNTRY_NAME_BY_CODE[code] || code;
    const name = String(
      item.name || item.title || item.country || item.country_name || fallbackName
    ).trim() || fallbackName;
    byCode.set(code, { code, name });
  }

  if (!byCode.size) {
    for (const row of AIRALO_FALLBACK_COUNTRIES) {
      byCode.set(row.code, { code: row.code, name: row.name });
    }
  }

  return Array.from(byCode.values()).sort((a, b) => a.name.localeCompare(b.name));
}

async function airaloCreateOrder({ packageId, quantity = 1, type = "sim" }) {
  const post = buildMultipartOrUrlEncoded({
    package_id: String(packageId || "").trim(),
    quantity: String(quantity || 1),
    type: String(type || "sim").trim().toLowerCase(),
  });
  return airaloAuthedFetch({
    method: "POST",
    path: "/orders",
    body: post.body,
    headers: post.headers,
  });
}

async function airaloGetInstructions({ simIccid, language = AIRALO_DEFAULT_LANG || "en" }) {
  return airaloAuthedFetch({
    method: "GET",
    path: `/sims/${encodeURIComponent(String(simIccid || "").trim())}/instructions`,
    query: { include: "installation_guides" },
    language: String(language || AIRALO_DEFAULT_LANG || "en").trim(),
  });
}

let airaloBalanceCache = null;
let airaloBalanceCacheTs = 0;
const AIRALO_BALANCE_CACHE_MS = 30_000;

async function getAiraloBalanceSummary({ forceRefresh = false } = {}) {
  if (!AIRALO_CONFIGURED) {
    return {
      error: "Airalo n'est pas configure (AIRALO_CLIENT_ID / AIRALO_CLIENT_SECRET manquants).",
    };
  }

  const nowMs = Date.now();
  if (!forceRefresh && airaloBalanceCache && nowMs - airaloBalanceCacheTs < AIRALO_BALANCE_CACHE_MS) {
    return airaloBalanceCache;
  }

  const attempts = [
    { path: "/wallets/balance" },
    { path: "/wallets" },
    { path: "/balance" },
    { path: "/account/balance" },
  ];
  const failures = [];

  for (const a of attempts) {
    try {
      const raw = await airaloAuthedFetch({ method: "GET", path: a.path });
      const parsed = extractAiraloBalanceFromPayload(raw);
      if (parsed.balance != null) {
        const out = {
          balance: parsed.balance,
          currencyCode: parsed.currencyCode || "USD",
          name: parsed.name || null,
          endpoint: a.path,
          raw: raw,
        };
        airaloBalanceCache = out;
        airaloBalanceCacheTs = nowMs;
        return out;
      }
      failures.push(`${a.path}: balance_not_found`);
    } catch (err) {
      failures.push(`${a.path}: ${safePreview(err?.message || String(err), 220)}`);
    }
  }

  const out = {
    error:
      failures.length > 0
        ? `Airalo balance indisponible (${failures.join(" | ")})`
        : "Airalo balance indisponible.",
  };
  airaloBalanceCache = out;
  airaloBalanceCacheTs = nowMs;
  return out;
}

/* ======================================================
   ✅ DING: built-in minimal client + hardening wrapper
====================================================== */
let dingAccessToken = null;
let dingTokenExpMs = 0;

async function getDingAccessToken() {
  if (!DING_CONFIGURED) throw new Error("DingConnect non configuré (DING_CLIENT_ID / DING_CLIENT_SECRET).");
  const now = Date.now();
  if (dingAccessToken && now < dingTokenExpMs - 30_000) return dingAccessToken;

  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");
  body.set("client_id", String(DING_CLIENT_ID || "").trim());
  body.set("client_secret", String(DING_CLIENT_SECRET || "").trim());

  const r = await fetchFn(DING_IDP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });

  const txt = await r.text();
  let data = {};
  try { data = JSON.parse(txt); } catch {}

  if (!r.ok || !data.access_token) {
    throw new Error(`Ding token error: HTTP ${r.status} ${safePreview(txt, 900)}`);
  }

  dingAccessToken = data.access_token;
  const expiresIn = Number(data.expires_in || 300);
  dingTokenExpMs = now + expiresIn * 1000;
  return dingAccessToken;
}

function dingSkuForHint(operatorHint) {
  const hint = String(operatorHint || "").toUpperCase().trim();
  if (hint === "DIGICEL") return DING_SKUS_HT.DIGICEL;
  if (hint === "NATCOM") return DING_SKUS_HT.NATCOM;
  return null;
}

async function dingRequestJson(url, payload, { timeoutMs = 20000 } = {}) {
  const token = await getDingAccessToken();
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const r = await fetchFn(url, {
      method: "POST",
      signal: ac.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const txt = await r.text();
    let data = {};
    try { data = JSON.parse(txt); } catch {}
    return { ok: r.ok, status: r.status, data, txt };
  } finally {
    clearTimeout(t);
  }
}

async function dingWithRetries(fn, { retries = 2, baseDelayMs = 600 } = {}) {
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || e);
      const transient =
        /timeout|aborted|ECONNRESET|ENOTFOUND|EAI_AGAIN|503|502|504|429/i.test(msg) ||
        (e && e._dingStatus && [429, 500, 502, 503, 504].includes(e._dingStatus));
      if (!transient || i === retries) break;
      const wait = baseDelayMs * Math.pow(2, i);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr || new Error("Ding failed");
}

function normalizeHaitiMsisdnForDing(phoneRaw) {
  const local8 = last8FromAny(phoneRaw);
  return "509" + local8; // Ding: digits only, no "+"
}

function isDingSendValueOutOfRangeError(err) {
  const msg = String(err?.message || err || "");
  return /ParameterOutOfRange/i.test(msg) && /SendValue/i.test(msg);
}

async function sendTopupForHT_DING({ phoneDigits, sendValueUsd, distributorRef, validateOnly, operatorHint }) {
  const msisdn = normalizeHaitiMsisdnForDing(phoneDigits);
  const usd = asMoney2(sendValueUsd);
  if (!usd) throw new Error("Montant Ding USD invalide (min 0.01).");

  const sku = dingSkuForHint(operatorHint);
  if (!sku) throw new Error("operatorHint Ding invalide. Attendu DIGICEL ou NATCOM.");

  const distRef = makeDingDistributorRef(distributorRef);

  if (dingClient && typeof dingClient.sendTopupForHT === "function") {
    const out = await dingClient.sendTopupForHT({
      phoneDigits: msisdn,
      sendValueUsd: usd,
      distributorRef: distRef,
      validateOnly: !!validateOnly,
      operatorHint,
      sendCurrencyIso: DING_SEND_CURRENCY_ISO,
      productSku: sku,
    });

    return {
      raw: out,
      status: out?.status || out?.Status || "Submitted",
      transferRef: out?.transferRef || out?.TransferRef || out?.transferReference || out?.TransferReference || null,
      commissionApplied: out?.commissionApplied ?? out?.CommissionApplied ?? 0,
      skuUsed: sku,
      msisdn,
      sendValueUsd: usd,
      sendCurrencyIso: DING_SEND_CURRENCY_ISO,
      distributorRef: distRef,
    };
  }

  const endpoint = `${DING_API_BASE}/SendTransfer`;
  const payload = {
    SkuCode: sku,
    SendValue: usd,
    SendCurrencyIso: DING_SEND_CURRENCY_ISO,
    AccountNumber: msisdn,
    DistributorRef: distRef,
    ValidateOnly: !!validateOnly,
  };

  const result = await dingWithRetries(async () => {
    const r = await dingRequestJson(endpoint, payload, { timeoutMs: 20000 });
    if (!r.ok) {
      const err = new Error(`Ding HTTP ${r.status}: ${safePreview(r.txt, 1200)}`);
      err._dingStatus = r.status;
      throw err;
    }
    return r.data;
  });

  const transferRef =
    result?.TransferRef ||
    result?.transferRef ||
    result?.TransferReference ||
    result?.transferReference ||
    result?.DistributorRef ||
    null;

  return {
    raw: result,
    status: result?.Status || result?.status || "Submitted",
    transferRef,
    commissionApplied: result?.CommissionApplied ?? result?.commissionApplied ?? 0,
    skuUsed: sku,
    msisdn,
    sendValueUsd: usd,
    sendCurrencyIso: DING_SEND_CURRENCY_ISO,
    distributorRef: distRef,
  };
}

async function getDingBalanceSummary() {
  if (!DING_CONFIGURED) {
    return { error: "DingConnect n'est pas configuré (DING_CLIENT_ID / DING_CLIENT_SECRET manquants)." };
  }
  try {
    if (dingClient && typeof dingClient.getBalance === "function") {
      const raw = await dingClient.getBalance();
      const inner = raw && raw.raw ? raw.raw : raw;

      const balance = raw.balance ?? raw.Balance ?? inner?.Balance ?? inner?.balance ?? null;

      const currencyCode =
        raw.currencyCode ||
        raw.CurrencyCode ||
        raw.currency ||
        raw.Currency ||
        inner?.CurrencyIso ||
        inner?.CurrencyIsoCode ||
        inner?.currencyCode ||
        inner?.currency ||
        "USD";

      const name =
        raw.name ||
        raw.AgentName ||
        raw.accountName ||
        raw.distributorName ||
        inner?.AgentName ||
        inner?.AccountName ||
        null;

      return { balance, currencyCode, name, raw };
    }

    return { error: "dingClient.getBalance() n'est pas implémentée (et balance endpoint built-in non configuré)." };
  } catch (err) {
    return { error: err.message || "Erreur Ding inconnue" };
  }
}

/* ======================================================
   Reloadly operators + autodetect
====================================================== */
async function getHaitiOperatorsRaw() {
  const token = await getAccessToken();
  const r = await fetchFn(`${AIRTIME_BASE}/operators?size=200&page=1`, {
    method: "GET",
    headers: { Accept: "application/com.reloadly.topups-v1+json", Authorization: `Bearer ${token}` },
  });

  const data = await r.json();
  if (!r.ok) throw new Error("Operators error: " + JSON.stringify(data));
  if (!Array.isArray(data.content)) throw new Error("Invalid operators format");
  return data.content.filter((op) => op.country && op.country.isoName === "HT");
}

async function getReloadlyOperatorDetails(operatorId) {
  const id = Number(operatorId);
  if (!Number.isFinite(id) || id <= 0) {
    return { ok: false, data: null, endpoint: null, error: "invalid_operator_id" };
  }
  const token = await getAccessToken();
  const urls = [
    `${AIRTIME_BASE}/operators/${id}?suggestedAmounts=true&suggestedAmountsMap=true`,
    `${AIRTIME_BASE}/operators/${id}?suggestedAmountsMap=true`,
    `${AIRTIME_BASE}/operators/${id}`,
  ];

  const failures = [];
  for (const url of urls) {
    try {
      const r = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/com.reloadly.topups-v1+json",
          Authorization: `Bearer ${token}`,
        },
      });
      const txt = await r.text();
      let data = {};
      try { data = JSON.parse(txt); } catch { data = {}; }

      if (!r.ok) {
        failures.push(`GET ${url} -> HTTP ${r.status} ${safePreview(txt, 220)}`);
        continue;
      }
      if (!data || typeof data !== "object") {
        failures.push(`GET ${url} -> invalid object`);
        continue;
      }
      return { ok: true, data, endpoint: url, error: null, failures };
    } catch (e) {
      failures.push(`GET ${url} -> ${safePreview(e?.message || String(e), 220)}`);
    }
  }

  return {
    ok: false,
    data: null,
    endpoint: null,
    error: failures[0] || "Reloadly operator details unavailable.",
    failures,
  };
}

async function hydrateReloadlyOperatorsForPlans(operators) {
  const out = [];
  const errors = [];
  for (const op of operators || []) {
    const id = Number(op?.id || 0);
    if (!(id > 0)) {
      out.push(op);
      continue;
    }
    try {
      const details = await getReloadlyOperatorDetails(id);
      if (details.ok && details.data) {
        out.push({
          ...op,
          ...details.data,
          __source: "reloadly_operator_details",
          __detailEndpoint: details.endpoint,
        });
      } else {
        if (details.error) errors.push(`operator ${id}: ${details.error}`);
        out.push({ ...op, __detailError: details.error || null });
      }
    } catch (e) {
      const msg = e?.message || String(e);
      errors.push(`operator ${id}: ${msg}`);
      out.push({ ...op, __detailError: msg });
    }
  }
  return { operators: out, errors };
}

function uniqueSortedAmounts(values) {
  const out = [];
  for (const v of values || []) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) continue;
    out.push(Number(n.toFixed(2)));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function flattenMapAmounts(obj) {
  if (!obj || typeof obj !== "object") return [];
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const nk = Number(k);
    if (Number.isFinite(nk) && nk > 0) out.push(nk);
    if (typeof v === "number" && Number.isFinite(v) && v > 0) out.push(v);
    if (v && typeof v === "object") {
      for (const vv of Object.values(v)) {
        const nvv = Number(vv);
        if (Number.isFinite(nvv) && nvv > 0) out.push(nvv);
      }
    }
  }
  return out;
}

function buildOperatorPlanSummary(op) {
  const localFixed = uniqueSortedAmounts(op?.localFixedAmounts || op?.fixedAmounts || []);
  const localSuggested = uniqueSortedAmounts(op?.localSuggestedAmounts || op?.suggestedAmounts || []);
  const mapAmounts = uniqueSortedAmounts(flattenMapAmounts(op?.suggestedAmountsMap || {}));
  const localAll = uniqueSortedAmounts([...localFixed, ...localSuggested, ...mapAmounts]);
  const operatorHint = operatorHintFromName(op?.name || "") || null;

  return {
    operatorId: op?.id || null,
    operatorName: op?.name || "Opérateur HT",
    operatorHint,
    bundle: !!op?.bundle,
    data: !!op?.data,
    pin: !!op?.pin,
    denominationType: op?.denominationType || null,
    supportsLocalAmounts: op?.supportsLocalAmounts === true,
    localMinAmount: Number(op?.localMinAmount || op?.minAmount || 0),
    localMaxAmount: Number(op?.localMaxAmount || op?.maxAmount || 0),
    localFixedAmounts: localFixed,
    localSuggestedAmounts: localSuggested,
    suggestedAmountsMap: op?.suggestedAmountsMap || {},
    localPlans: localAll,
    plansCount: localAll.length,
  };
}

const HAITI_OPERATOR_FALLBACKS = Object.freeze([
  {
    id: null,
    name: "Digicel Haiti",
    country: { isoName: "HT" },
    supportsLocalAmounts: true,
    localMinAmount: 150,
    localMaxAmount: 10000,
    localFixedAmounts: [],
    localSuggestedAmounts: [150, 250, 500, 1000],
    suggestedAmountsMap: {},
    __source: "fallback_static",
  },
  {
    id: null,
    name: "Natcom Haiti",
    country: { isoName: "HT" },
    supportsLocalAmounts: true,
    localMinAmount: 100,
    localMaxAmount: 10000,
    localFixedAmounts: [],
    localSuggestedAmounts: [100, 200, 500, 1000],
    suggestedAmountsMap: {},
    __source: "fallback_static",
  },
]);

function getFallbackHaitiOperators() {
  return HAITI_OPERATOR_FALLBACKS.map((op) => ({
    ...op,
    country: { ...(op.country || {}) },
    localFixedAmounts: [...(op.localFixedAmounts || [])],
    localSuggestedAmounts: [...(op.localSuggestedAmounts || [])],
    suggestedAmountsMap: { ...(op.suggestedAmountsMap || {}) },
  }));
}

function parseDataMeasureText(input) {
  const txt = String(input || "").trim();
  if (!txt) return null;

  let m = txt.match(/(\d+(?:[.,]\d+)?)\s*(TB|GB|MB|KB|TO|GO|MO|KO)\b/i);
  if (!m) m = txt.match(/(\d+(?:[.,]\d+)?)\s*(T|G|M|K)\b/i);
  if (!m) return null;

  const value = Number(String(m[1] || "").replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;

  const unitRaw = String(m[2] || "").toUpperCase();
  let unit = unitRaw;
  if (unit === "TO") unit = "TB";
  else if (unit === "GO") unit = "GB";
  else if (unit === "MO") unit = "MB";
  else if (unit === "KO") unit = "KB";
  else
  if (unit === "G") unit = "GB";
  else if (unit === "M") unit = "MB";
  else if (unit === "K") unit = "KB";
  else if (unit === "T") unit = "TB";

  let mb = null;
  if (unit === "KB") mb = value / 1024;
  else if (unit === "MB") mb = value;
  else if (unit === "GB") mb = value * 1024;
  else if (unit === "TB") mb = value * 1024 * 1024;

  return {
    value,
    unit,
    sizeLabel: `${value % 1 === 0 ? value.toFixed(0) : value.toFixed(2)} ${unit}`,
    dataMeasureMB: mb == null ? null : Number(mb.toFixed(2)),
  };
}

function normalizeDataUnit(unitRaw) {
  const unit = String(unitRaw || "").trim().toUpperCase();
  if (!unit) return null;
  if (["KB", "KO", "K"].includes(unit)) return "KB";
  if (["MB", "MO", "M"].includes(unit)) return "MB";
  if (["GB", "GO", "G"].includes(unit)) return "GB";
  if (["TB", "TO", "T"].includes(unit)) return "TB";
  return null;
}

function convertDataToMb(amountRaw, unitRaw) {
  const amount = Number(amountRaw);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = normalizeDataUnit(unitRaw);
  if (!unit) return null;
  if (unit === "KB") return amount / 1024;
  if (unit === "MB") return amount;
  if (unit === "GB") return amount * 1024;
  if (unit === "TB") return amount * 1024 * 1024;
  return null;
}

function formatDataSizeLabelFromMb(mbRaw) {
  const mb = Number(mbRaw);
  if (!Number.isFinite(mb) || mb <= 0) return null;
  if (mb >= 1024 * 1024) {
    const v = mb / (1024 * 1024);
    return `${v % 1 === 0 ? v.toFixed(0) : v.toFixed(2)} TB`;
  }
  if (mb >= 1024) {
    const v = mb / 1024;
    return `${v % 1 === 0 ? v.toFixed(0) : v.toFixed(2)} GB`;
  }
  return `${mb % 1 === 0 ? mb.toFixed(0) : mb.toFixed(2)} MB`;
}

function collectTextCandidates(value, out = [], depth = 0) {
  if (value == null || depth > 5) return out;
  if (typeof value === "string") {
    const s = value.trim();
    if (s) out.push(s);
    return out;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    out.push(String(value));
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectTextCandidates(v, out, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value)) {
      collectTextCandidates(v, out, depth + 1);
    }
  }
  return out;
}

function pickDataMeasure(raw, description = null, planName = null) {
  const source = raw && typeof raw === "object" ? raw : {};

  const directMb = firstFiniteNumber([
    source?.dataMeasureMB,
    source?.data_measure_mb,
    source?.DataMeasureMB,
    source?.bundleSizeMb,
    source?.BundleSizeMb,
    source?.sizeMb,
    source?.SizeMb,
  ]);
  if (directMb && directMb > 0) {
    const rounded = Number(Number(directMb).toFixed(2));
    return {
      dataMeasureMB: rounded,
      sizeLabel: formatDataSizeLabelFromMb(rounded),
    };
  }

  const amount = firstFiniteNumber([
    source?.dataAmount,
    source?.DataAmount,
    source?.bundleSize,
    source?.BundleSize,
    source?.allowance,
    source?.Allowance,
    source?.size,
    source?.Size,
    source?.quota,
    source?.Quota,
    source?.volume,
    source?.Volume,
  ]);
  const unit = firstNonEmptyString([
    source?.dataUnit,
    source?.DataUnit,
    source?.bundleUnit,
    source?.BundleUnit,
    source?.sizeUnit,
    source?.SizeUnit,
    source?.allowanceUnit,
    source?.AllowanceUnit,
    source?.measureUnit,
    source?.MeasureUnit,
    source?.unit,
    source?.Unit,
    source?.uom,
    source?.Uom,
  ]);
  if (amount && unit) {
    const mb = convertDataToMb(amount, unit);
    if (mb && mb > 0) {
      const rounded = Number(mb.toFixed(2));
      return {
        dataMeasureMB: rounded,
        sizeLabel: formatDataSizeLabelFromMb(rounded),
      };
    }
  }

  const textCandidates = [
    planName,
    description,
    source?.sizeLabel,
    source?.SizeLabel,
    source?.validityText,
    source?.ValidityText,
    source?.description,
    source?.Description,
    source?.details,
    source?.Details,
    source?.longDescription,
    source?.LongDescription,
    ...collectTextCandidates(source),
  ];
  for (const txt of textCandidates) {
    const m = parseDataMeasureText(txt);
    if (m?.dataMeasureMB) {
      return {
        dataMeasureMB: m.dataMeasureMB,
        sizeLabel: m.sizeLabel || formatDataSizeLabelFromMb(m.dataMeasureMB),
      };
    }
  }

  return null;
}

function parseValidityDaysText(input) {
  const txt = String(input || "").trim();
  if (!txt) return null;

  const patterns = [
    /validit(?:y|e)\s*(?:for|:|-)?\s*(\d+)\s*(days?|d|jours?|weeks?|w|months?|mois|hours?|hrs?|h)?/i,
    /valid\s*for\s*(\d+)\s*(days?|d|weeks?|w|months?|mois|hours?|hrs?|h)?/i,
    /valable\s*(?:pour)?\s*(\d+)\s*(jours?|j|semaines?|weeks?|w|mois|months?|hours?|h)?/i,
    /(\d+)\s*(days?|d|jours?|j)\b/i,
    /(\d+)\s*(weeks?|w|semaines?)\b/i,
    /(\d+)\s*(months?|mois)\b/i,
    /(\d+)\s*(hours?|hrs?|h)\b/i,
  ];

  for (const r of patterns) {
    const m = txt.match(r);
    if (!m) continue;
    const value = Number(m[1]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const unit = String(m[2] || "days").toLowerCase();
    if (/^(day|days|d|jour|jours|j)$/.test(unit)) return Math.round(value);
    if (/^(week|weeks|w|semaine|semaines)$/.test(unit)) return Math.round(value * 7);
    if (/^(month|months|mois)$/.test(unit)) return Math.round(value * 30);
    if (/^(hour|hours|hr|hrs|h)$/.test(unit)) return Math.max(1, Math.ceil(value / 24));
  }
  return null;
}

function parseValidityDaysFromValueUnit(valueRaw, unitRaw) {
  const value = Number(valueRaw);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = String(unitRaw || "").trim().toLowerCase();
  if (!unit) return null;
  if (/^(day|days|d|jour|jours|j)$/.test(unit)) return Math.round(value);
  if (/^(week|weeks|w|semaine|semaines)$/.test(unit)) return Math.round(value * 7);
  if (/^(month|months|mois|m)$/.test(unit)) return Math.round(value * 30);
  if (/^(hour|hours|hr|hrs|h)$/.test(unit)) return Math.max(1, Math.ceil(value / 24));
  return null;
}

function pickValidityDays(raw, description = null, planName = null) {
  const source = raw && typeof raw === "object" ? raw : {};

  const directDays = firstFiniteNumber([
    source?.validityDays,
    source?.validity_days,
    source?.ValidityDays,
    source?.durationDays,
    source?.duration_days,
    source?.DurationDays,
    source?.expiryDays,
    source?.expiry_days,
    source?.expirationDays,
    source?.expiration_days,
    source?.validForDays,
    source?.valid_for_days,
  ]);
  if (directDays && directDays > 0) return Math.round(directDays);

  const value = firstFiniteNumber([
    source?.validity,
    source?.Validity,
    source?.duration,
    source?.Duration,
    source?.period,
    source?.Period,
    source?.validFor,
    source?.ValidFor,
  ]);
  const unit = firstNonEmptyString([
    source?.validityUnit,
    source?.validity_unit,
    source?.ValidityUnit,
    source?.durationUnit,
    source?.duration_unit,
    source?.DurationUnit,
    source?.periodUnit,
    source?.period_unit,
    source?.PeriodUnit,
    source?.unit,
    source?.Unit,
    source?.uom,
    source?.Uom,
  ]);
  const fromPair = parseValidityDaysFromValueUnit(value, unit);
  if (fromPair && fromPair > 0) return fromPair;
  if (value && value > 0) return Math.round(value);

  const textCandidates = [
    planName,
    description,
    source?.validityText,
    source?.ValidityText,
    source?.validity,
    source?.Validity,
    source?.description,
    source?.Description,
    source?.details,
    source?.Details,
    source?.longDescription,
    source?.LongDescription,
    ...collectTextCandidates(source),
  ];
  for (const txt of textCandidates) {
    const d = parseValidityDaysText(txt);
    if (d && d > 0) return d;
  }
  return null;
}

function presetBundleByName({ operatorHint = null, operatorName = null, planName = null, description = null }) {
  const hint = String(operatorHint || "").trim().toUpperCase();
  const opName = String(operatorName || "").trim().toUpperCase();
  const text = `${planName || ""} ${description || ""}`.toUpperCase();

  const isNatcom = hint === "NATCOM" || /\bNATCOM\b/.test(opName) || /\bNATCOM\b/.test(text);
  if (!isNatcom) return null;

  const presets = [
    { key: "BASIC", usd: 10, gb: 30, days: 15 },
    { key: "PLUS", usd: 20, gb: 60, days: 30 },
    { key: "PREMIUM", usd: 30, gb: 90, days: 30 },
    { key: "ULTIMATE", usd: 50, gb: 200, days: 30 },
  ];

  for (const p of presets) {
    const hasName = text.includes(p.key);
    const hasUsd = new RegExp(`\\$\\s*${p.usd}\\b|\\b${p.usd}\\s*USD\\b`, "i").test(text);
    if (!hasName && !hasUsd) continue;

    const mb = Number((p.gb * 1024).toFixed(2));
    return {
      dataMeasureMB: mb,
      sizeLabel: `${p.gb} GB`,
      validityDays: p.days,
      validityLabel: `${p.days} days`,
    };
  }

  return null;
}

function money2OrNull(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number(n.toFixed(2));
}

function money4OrNull(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number(n.toFixed(4));
}

function normalizePlanCurrency(value, fallback = null) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return fallback;
  if (["US$", "USD$", "DOLLAR", "DOLLARS"].includes(raw)) return "USD";
  if (["HT$", "GDE", "GDES", "HT"].includes(raw)) return "HTG";
  return raw;
}

function inferPlanNameFromText(input) {
  const s = String(input || "").trim();
  if (!s) return null;
  const first = s.split(/\r?\n/)[0].trim();
  if (!first) return null;
  return first.length > 80 ? first.slice(0, 80).trim() : first;
}

const PLAN_MIN_USD_DEFAULTS = Object.freeze({
  DIGICEL: 0,
  NATCOM: 0,
});

function minUsdForOperatorHint(operatorHint, defaults = PLAN_MIN_USD_DEFAULTS) {
  const hint = String(operatorHint || "").toUpperCase().trim();
  if (hint === "DIGICEL") return Number(defaults.DIGICEL || 0);
  if (hint === "NATCOM") return Number(defaults.NATCOM || 0);
  return 0;
}

function filterPlansByMinUsd(plans, minUsd) {
  const min = Number(minUsd);
  const base = Array.isArray(plans) ? plans.filter(Boolean) : [];
  if (!Number.isFinite(min) || min <= 0) {
    return { plans: dedupeProviderPlanEntries(base), minUsd: null, filteredOut: 0 };
  }
  const kept = base.filter((p) => Number(p?.amountUSD || 0) >= min);
  return {
    plans: dedupeProviderPlanEntries(kept),
    minUsd: Number(min.toFixed(2)),
    filteredOut: Math.max(0, base.length - kept.length),
  };
}

function filterPlansBigOnly(plans, enabled, { keepRatio = 0.35, maxKeep = 6 } = {}) {
  const base = dedupeProviderPlanEntries(Array.isArray(plans) ? plans.filter(Boolean) : []);
  if (!enabled || base.length <= 1) {
    return { plans: base, bigThresholdHTG: null, filteredOut: 0 };
  }

  const sortedDesc = [...base].sort((a, b) => Number(b?.amountHTG || 0) - Number(a?.amountHTG || 0));
  const keepCount = Math.max(1, Math.min(maxKeep, Math.ceil(sortedDesc.length * keepRatio)));
  const thresholdRaw = Number(sortedDesc[Math.max(0, keepCount - 1)]?.amountHTG || 0);
  const kept = base.filter((p) => Number(p?.amountHTG || 0) >= thresholdRaw);
  const thresholdHTG = Number.isFinite(thresholdRaw) && thresholdRaw > 0 ? Number(thresholdRaw.toFixed(2)) : null;

  return {
    plans: dedupeProviderPlanEntries(kept),
    bigThresholdHTG: thresholdHTG,
    filteredOut: Math.max(0, base.length - kept.length),
  };
}

function normalizePlanProviderFilter(input, fallback = "all") {
  const s = String(input || "").trim().toLowerCase();
  if (s === "reloadly" || s === "ding") return s;
  return fallback;
}

function summarizeProviderStartAmounts(plans, fallbackAmountHTG = null) {
  const list = Array.isArray(plans) ? plans : [];
  let minHtg = null;
  let minUsd = null;

  for (const p of list) {
    const htg = Number(p?.amountHTG || 0);
    const usd = Number(p?.amountUSD || 0);
    if (Number.isFinite(htg) && htg > 0) {
      minHtg = (minHtg == null || htg < minHtg) ? htg : minHtg;
    }
    if (Number.isFinite(usd) && usd > 0) {
      minUsd = (minUsd == null || usd < minUsd) ? usd : minUsd;
    }
  }

  const fallbackHtg = Number(fallbackAmountHTG);
  if (minHtg == null && Number.isFinite(fallbackHtg) && fallbackHtg > 0) {
    minHtg = fallbackHtg;
  }

  if (minUsd == null && minHtg != null && Number.isFinite(minHtg) && minHtg > 0) {
    const fx = money4OrNull(FALLBACK_FX_HTG_PER_UNIT) || 130;
    minUsd = money2OrNull(minHtg / fx);
  }

  return {
    startAmountHTG: minHtg == null ? null : Number(Number(minHtg).toFixed(2)),
    startAmountUSD: minUsd == null ? null : Number(Number(minUsd).toFixed(2)),
  };
}

function makeProviderPlanEntry({
  provider,
  operatorName,
  operatorHint,
  amountHTG,
  description = null,
  planName = null,
  priceAmount = null,
  priceCurrency = null,
  sku = null,
  minUsd = null,
  source = null,
  raw = null,
}) {
  const amount = Number(amountHTG);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const fxRate = money4OrNull(FALLBACK_FX_HTG_PER_UNIT) || 130;
  const convertedUsd = money2OrNull(amount / fxRate);

  const normalizedProvider = String(provider || "").toLowerCase() || "unknown";
  const providerPriceAmount = money2OrNull(priceAmount);
  let normalizedPriceCurrency = normalizePlanCurrency(priceCurrency, null);
  if (!normalizedPriceCurrency && providerPriceAmount && normalizedProvider === "ding") {
    normalizedPriceCurrency = "USD";
  }

  let providerPriceUsd = null;
  if (providerPriceAmount && normalizedPriceCurrency === "USD") {
    providerPriceUsd = providerPriceAmount;
  } else if (providerPriceAmount && normalizedPriceCurrency === "HTG") {
    providerPriceUsd = money2OrNull(providerPriceAmount / fxRate);
  }
  const amountUSD = providerPriceUsd || convertedUsd;
  const displayPriceAmount = providerPriceAmount || amountUSD;
  const displayPriceCurrency = normalizedPriceCurrency || (displayPriceAmount ? "USD" : null);
  const priceIsEstimated = !!(displayPriceAmount && !providerPriceAmount);

  const baseDesc = String(description || "").trim();
  const normalizedPlanName =
    String(planName || "").trim() ||
    inferPlanNameFromText(baseDesc) ||
    null;
  let desc = baseDesc;
  if (!desc) {
    const fallbackBits = [];
    if (normalizedPlanName) fallbackBits.push(normalizedPlanName);
    fallbackBits.push(`Forfait ${operatorName || "Haiti"}`);
    desc = fallbackBits.filter(Boolean).join(" • ");
  }
  // Normalize spacing and trailing punctuation before optional suffix.
  desc = String(desc || "").replace(/\s+/g, " ").trim().replace(/[.\s]+$/g, "");
  if (amountUSD && !/\b(usd|fx|equivalent)\b/i.test(desc)) {
    desc = `${desc}. Equivalent ~${amountUSD.toFixed(2)} USD (FX ${fxRate.toFixed(2)} HTG/USD).`;
  }
  desc = desc.replace(/\s+\./g, ".").replace(/\.{2,}/g, ".").trim() || null;

  let measure = pickDataMeasure(raw, desc, normalizedPlanName);
  let validityDays = pickValidityDays(raw, desc, normalizedPlanName);
  const preset = presetBundleByName({
    operatorHint,
    operatorName,
    planName: normalizedPlanName,
    description: desc,
  });
  if ((!measure || !Number(measure?.dataMeasureMB)) && preset?.dataMeasureMB) {
    measure = {
      dataMeasureMB: preset.dataMeasureMB,
      sizeLabel: preset.sizeLabel,
    };
  }
  if ((!validityDays || validityDays <= 0) && preset?.validityDays) {
    validityDays = preset.validityDays;
  }
  const minUsdRequired = money2OrNull(minUsd);

  return {
    provider: normalizedProvider,
    operatorName: operatorName || "Opérateur HT",
    operatorHint: operatorHint || null,
    amountHTG: Number(amount.toFixed(2)),
    amountUSD,
    convertedUSD: convertedUsd,
    fxRateHTGPerUSD: fxRate,
    minUsdRequired,
    meetsMinUsd: minUsdRequired ? Number(amountUSD || 0) >= minUsdRequired : true,
    description: desc,
    planName: normalizedPlanName,
    sizeLabel: measure?.sizeLabel || null,
    dataMeasureMB: measure?.dataMeasureMB ?? null,
    validityDays: validityDays || null,
    validityLabel: validityDays ? `${validityDays} days` : null,
    priceAmount: displayPriceAmount,
    priceCurrency: displayPriceCurrency,
    priceIsEstimated,
    sku: sku || null,
    source: source || String(provider || "unknown").toLowerCase(),
    raw: raw || null,
  };
}

function dedupeProviderPlanEntries(items) {
  const out = [];
  const seen = new Set();
  for (const it of items || []) {
    if (!it || !Number.isFinite(Number(it.amountHTG))) continue;
    const key = [
      String(it.provider || "").toLowerCase(),
      Number(it.amountHTG).toFixed(2),
      String(it.sizeLabel || "").toLowerCase(),
      String(it.validityDays || "").toLowerCase(),
      String(it.sku || "").toLowerCase(),
      String(it.planName || "").toLowerCase(),
      String(it.priceCurrency || "").toLowerCase(),
      Number(it.priceAmount || 0).toFixed(2),
      String(it.description || "").toLowerCase(),
    ].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  out.sort((a, b) => {
    const av = Number(a.amountHTG || 0);
    const bv = Number(b.amountHTG || 0);
    if (av !== bv) return av - bv;
    return String(a.sizeLabel || "").localeCompare(String(b.sizeLabel || ""));
  });
  return out;
}

function firstFiniteNumber(values) {
  for (const v of values || []) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function firstNonEmptyString(values) {
  for (const v of values || []) {
    const s = String(v || "").trim();
    if (s) return s;
  }
  return null;
}

function buildReloadlyPlanEntries(op, { minUsd = null } = {}) {
  const summary = buildOperatorPlanSummary(op || {});
  const operatorName = summary.operatorName;
  const operatorHint = summary.operatorHint;
  const out = [];

  const fixedAmounts = Array.isArray(op?.localFixedAmounts)
    ? op.localFixedAmounts
    : (Array.isArray(op?.fixedAmounts) ? op.fixedAmounts : []);
  const fixedDescriptions =
    (Array.isArray(op?.localFixedAmountsDescriptions) && op.localFixedAmountsDescriptions) ||
    (Array.isArray(op?.fixedAmountsDescriptions) && op.fixedAmountsDescriptions) ||
    (Array.isArray(op?.fixedAmountDescriptions) && op.fixedAmountDescriptions) ||
    [];

  for (let i = 0; i < fixedAmounts.length; i++) {
    const entry = makeProviderPlanEntry({
      provider: "reloadly",
      operatorName,
      operatorHint,
      amountHTG: fixedAmounts[i],
      description: fixedDescriptions[i] || null,
      planName: inferPlanNameFromText(fixedDescriptions[i] || ""),
      priceAmount: null,
      priceCurrency: "USD",
      source: "reloadly_operator",
      minUsd,
      raw: null,
    });
    if (entry) out.push(entry);
  }

  const suggestedAmounts = Array.isArray(op?.localSuggestedAmounts)
    ? op.localSuggestedAmounts
    : (Array.isArray(op?.suggestedAmounts) ? op.suggestedAmounts : []);
  const suggestedDescriptions =
    (Array.isArray(op?.localSuggestedAmountsDescriptions) && op.localSuggestedAmountsDescriptions) ||
    (Array.isArray(op?.suggestedAmountsDescriptions) && op.suggestedAmountsDescriptions) ||
    [];
  for (let i = 0; i < suggestedAmounts.length; i++) {
    const entry = makeProviderPlanEntry({
      provider: "reloadly",
      operatorName,
      operatorHint,
      amountHTG: suggestedAmounts[i],
      description: suggestedDescriptions[i] || null,
      planName: inferPlanNameFromText(suggestedDescriptions[i] || ""),
      priceAmount: null,
      priceCurrency: "USD",
      source: "reloadly_operator",
      minUsd,
      raw: null,
    });
    if (entry) out.push(entry);
  }

  const mapObj = (op?.suggestedAmountsMap && typeof op.suggestedAmountsMap === "object")
    ? op.suggestedAmountsMap
    : {};
  for (const [k, v] of Object.entries(mapObj)) {
    const byKey = Number(k);
    const byVal = Number(v);
    const amount = firstFiniteNumber([
      Number.isFinite(byKey) ? byKey : null,
      Number.isFinite(byVal) ? byVal : null,
      (v && typeof v === "object") ? v.amount : null,
      (v && typeof v === "object") ? v.localAmount : null,
      (v && typeof v === "object") ? v.value : null,
      (v && typeof v === "object") ? v.sendValue : null,
      (v && typeof v === "object") ? v.receiveValue : null,
    ]);
    if (!amount) continue;

    const description = firstNonEmptyString([
      (v && typeof v === "object") ? v.description : null,
      (v && typeof v === "object") ? v.name : null,
      (v && typeof v === "object") ? v.label : null,
      (typeof v === "string") ? v : null,
    ]);

    const entry = makeProviderPlanEntry({
      provider: "reloadly",
      operatorName,
      operatorHint,
      amountHTG: amount,
      description,
      planName: firstNonEmptyString([
        (v && typeof v === "object") ? v.planName : null,
        (v && typeof v === "object") ? v.name : null,
        (v && typeof v === "object") ? v.label : null,
        (v && typeof v === "object") ? v.title : null,
        inferPlanNameFromText(description || ""),
      ]),
      priceAmount: firstFiniteNumber([
        (v && typeof v === "object") ? v.price : null,
        (v && typeof v === "object") ? v.retailPrice : null,
        (v && typeof v === "object") ? v.sendValue : null,
      ]),
      priceCurrency: firstNonEmptyString([
        (v && typeof v === "object") ? v.priceCurrency : null,
        (v && typeof v === "object") ? v.currency : null,
        (v && typeof v === "object") ? v.sendCurrencyIso : null,
        "USD",
      ]),
      source: "reloadly_operator_map",
      minUsd,
      raw: (v && typeof v === "object") ? v : null,
    });
    if (entry) out.push(entry);
  }

  if (!out.length) {
    for (const amt of summary.localPlans || []) {
      const entry = makeProviderPlanEntry({
        provider: "reloadly",
        operatorName,
        operatorHint,
        amountHTG: amt,
        description: `Forfait ${operatorName} ${amt} HTG.`,
        planName: null,
        priceAmount: null,
        priceCurrency: "USD",
        source: "reloadly_operator_fallback",
        minUsd,
        raw: null,
      });
      if (entry) out.push(entry);
    }
  }

  return dedupeProviderPlanEntries(out);
}

function extractObjectListCandidates(data) {
  if (Array.isArray(data)) return data.filter((x) => x && typeof x === "object");
  if (!data || typeof data !== "object") return [];

  const keys = [
    "content",
    "Content",
    "items",
    "Items",
    "results",
    "Results",
    "result",
    "Result",
    "products",
    "Products",
    "skus",
    "Skus",
    "data",
    "Data",
    "value",
    "Value",
  ];
  for (const k of keys) {
    const v = data[k];
    if (Array.isArray(v)) return v.filter((x) => x && typeof x === "object");
  }

  for (const v of Object.values(data)) {
    if (Array.isArray(v) && v.length && typeof v[0] === "object") {
      return v.filter((x) => x && typeof x === "object");
    }
  }
  return [];
}

async function fetchDingCatalogHT({ accountNumber = null } = {}) {
  if (!DING_CONFIGURED) {
    return {
      ok: false,
      items: [],
      endpoint: null,
      error: "DingConnect non configuré (DING_CLIENT_ID / DING_CLIENT_SECRET).",
    };
  }

  let token = null;
  try {
    token = await getDingAccessToken();
  } catch (e) {
    return {
      ok: false,
      items: [],
      endpoint: null,
      error: e?.message || String(e),
    };
  }

  const acctDigits = String(accountNumber || "").replace(/\D/g, "").trim();
  const acctParams = acctDigits
    ? [
        `&accountNumber=${encodeURIComponent(acctDigits)}`,
        `&AccountNumber=${encodeURIComponent(acctDigits)}`,
        "",
      ]
    : [""];

  const attempts = [];
  for (const acctParam of acctParams) {
    attempts.push(
      { method: "GET", url: `${DING_API_BASE}/GetProducts?countryIsos=HT&benefits=Data${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProducts?countryIsos=HT&benefits=data${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProducts?countryIsos=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProducts?CountryIsos=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProducts?countryIso=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProducts?CountryIso=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProviders?countryIsos=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/GetProviders?CountryIsos=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/Products?countryIso=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/Products?CountryIso=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/Skus?countryIso=HT${acctParam}` },
      { method: "GET", url: `${DING_API_BASE}/Skus?CountryIso=HT${acctParam}` },
      {
        method: "POST",
        url: `${DING_API_BASE}/Products/Search`,
        body: {
          countryIso: "HT",
          ...(acctDigits ? { accountNumber: acctDigits } : {}),
          benefits: ["Data"],
        },
      },
      {
        method: "POST",
        url: `${DING_API_BASE}/Products/Search`,
        body: {
          CountryIso: "HT",
          ...(acctDigits ? { accountNumber: acctDigits } : {}),
          Benefits: ["Data"],
        },
      }
    );
  }

  const failures = [];
  for (const a of attempts) {
    try {
      const r = await fetchFn(a.url, {
        method: a.method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          ...(a.method === "POST" ? { "Content-Type": "application/json" } : {}),
        },
        ...(a.method === "POST" ? { body: JSON.stringify(a.body || {}) } : {}),
      });

      const txt = await r.text();
      let data = {};
      try { data = JSON.parse(txt); } catch { data = {}; }

      if (!r.ok) {
        failures.push(`${a.method} ${a.url} -> HTTP ${r.status} ${safePreview(txt, 200)}`);
        continue;
      }

      const items = extractObjectListCandidates(data);
      if (items.length) {
        return { ok: true, items, endpoint: `${a.method} ${a.url}`, error: null, failures };
      }

      failures.push(`${a.method} ${a.url} -> empty catalog`);
    } catch (e) {
      failures.push(`${a.method} ${a.url} -> ${safePreview(e?.message || String(e), 200)}`);
    }
  }

  return {
    ok: false,
    items: [],
    endpoint: null,
    error: failures[0] || "Catalog Ding indisponible.",
    failures,
  };
}

function operatorHintFromDingItem(item) {
  const skuText = String(
    item?.SkuCode ||
    item?.skuCode ||
    item?.ProductCode ||
    item?.productCode ||
    ""
  ).toUpperCase();

  if (skuText.includes("NATCOM") || skuText.includes("HT_NM") || skuText.includes("HT-NM")) return "NATCOM";
  if (skuText.includes("DIGICEL") || skuText.includes("HT_DC") || skuText.includes("HT-DC")) return "DIGICEL";

  const merged = [
    item?.OperatorName,
    item?.operatorName,
    item?.NetworkName,
    item?.networkName,
    item?.CarrierName,
    item?.carrierName,
    item?.Name,
    item?.name,
    item?.ProductName,
    item?.productName,
    item?.Description,
    item?.description,
  ]
    .filter(Boolean)
    .join(" ");

  return operatorHintFromName(merged) || null;
}

function buildDingPlanEntriesFromCatalog(items, { operatorName, operatorHint, minUsd = null }) {
  const out = [];
  const targetHint = String(operatorHint || "").toUpperCase() || null;

  for (const item of items || []) {
    if (!item || typeof item !== "object") continue;

    const itemHint = operatorHintFromDingItem(item);
    if (targetHint && itemHint && itemHint !== targetHint) continue;
    if (targetHint && !itemHint) {
      const skuUpper = String(item?.SkuCode || item?.ProductCode || "").toUpperCase();
      if (targetHint === "DIGICEL" && !skuUpper.includes("DC") && !skuUpper.includes("DIGICEL")) continue;
      if (targetHint === "NATCOM" && !skuUpper.includes("NM") && !skuUpper.includes("NATCOM")) continue;
    }

    const amount = firstFiniteNumber([
      item?.localAmount,
      item?.LocalAmount,
      item?.amount,
      item?.Amount,
      item?.sendValue,
      item?.SendValue,
      item?.faceValue,
      item?.FaceValue,
      item?.price,
      item?.Price,
      item?.retailPrice,
      item?.RetailPrice,
      item?.receiveValue,
      item?.ReceiveValue,
      item?.denomination?.amount,
      item?.Denomination?.Amount,
    ]);

    const planName = firstNonEmptyString([
      item?.name,
      item?.Name,
      item?.productName,
      item?.ProductName,
      item?.skuName,
      item?.SkuName,
      item?.bundleName,
      item?.BundleName,
      item?.displayName,
      item?.DisplayName,
    ]);
    const descriptionParts = [
      firstNonEmptyString([item?.description, item?.Description]),
      firstNonEmptyString([item?.details, item?.Details, item?.longDescription, item?.LongDescription]),
      firstNonEmptyString([item?.validity, item?.Validity, item?.validityText, item?.ValidityText]),
    ].filter(Boolean);
    let description = descriptionParts.join(" ").trim();
    if (!description) {
      description = firstNonEmptyString([
        planName,
        item?.productName,
        item?.ProductName,
        item?.name,
        item?.Name,
      ]) || null;
    }

    const amountFromDesc = (() => {
      if (amount) return null;
      const txt = `${description || ""} ${item?.Name || ""} ${item?.ProductName || ""}`;
      const m = txt.match(/(\d+(?:[.,]\d+)?)\s*HTG/i);
      if (!m) return null;
      const n = Number(String(m[1] || "").replace(",", "."));
      return Number.isFinite(n) && n > 0 ? n : null;
    })();

    const finalAmount = amount || amountFromDesc;
    if (!finalAmount) continue;

    const entry = makeProviderPlanEntry({
      provider: "ding",
      operatorName: operatorName || item?.operatorName || item?.OperatorName || "Opérateur HT",
      operatorHint: targetHint || itemHint,
      amountHTG: finalAmount,
      description,
      planName,
      priceAmount: firstFiniteNumber([
        item?.price,
        item?.Price,
        item?.retailPrice,
        item?.RetailPrice,
        item?.sendValue,
        item?.SendValue,
      ]),
      priceCurrency: firstNonEmptyString([
        item?.priceCurrency,
        item?.PriceCurrency,
        item?.currency,
        item?.Currency,
        item?.sendCurrencyIso,
        item?.SendCurrencyIso,
        "USD",
      ]),
      sku: firstNonEmptyString([item?.SkuCode, item?.skuCode, item?.ProductCode, item?.productCode]),
      source: "ding_catalog",
      minUsd,
      raw: item,
    });
    if (entry) out.push(entry);
  }

  return dedupeProviderPlanEntries(out);
}

function buildDingPlansFromReloadlyMirror(reloadlyPlans, { operatorName, operatorHint, minUsd = null }) {
  const sku = operatorHint === "DIGICEL" ? DING_SKUS_HT.DIGICEL : DING_SKUS_HT.NATCOM;
  const out = [];
  for (const p of reloadlyPlans || []) {
    const entry = makeProviderPlanEntry({
      provider: "ding",
      operatorName: operatorName || p?.operatorName || "Opérateur HT",
      operatorHint: operatorHint || p?.operatorHint || null,
      amountHTG: p?.amountHTG,
      description: p?.description || null,
      planName: p?.planName || null,
      priceAmount: p?.amountUSD || p?.convertedUSD || null,
      priceCurrency: "USD",
      sku,
      source: "reloadly_mirror",
      minUsd,
      raw: null,
    });
    if (entry) out.push(entry);
  }
  return dedupeProviderPlanEntries(out);
}

function buildStaticDataBundlesForOperator({ operatorName, operatorHint, minUsd = null } = {}) {
  const hint = String(operatorHint || "").toUpperCase().trim();
  const isNatcom = hint === "NATCOM" || /natcom/i.test(String(operatorName || ""));
  const isDigicel = hint === "DIGICEL" || /digicel/i.test(String(operatorName || ""));
  if (!isNatcom && !isDigicel) return [];

  const sku = isNatcom ? DING_SKUS_HT.NATCOM : DING_SKUS_HT.DIGICEL;
  const fx = money4OrNull(FALLBACK_FX_HTG_PER_UNIT) || 130;

  const templates = isNatcom
    ? [
        { title: "BASIC", usd: 10, dataGb: 30, validityDays: 15 },
        { title: "PLUS", usd: 20, dataGb: 60, validityDays: 30 },
        { title: "PREMIUM", usd: 30, dataGb: 90, validityDays: 30 },
        { title: "ULTIMATE", usd: 50, dataGb: 200, validityDays: 30 },
      ]
    : [
        { title: "DATA 1GB", usd: 3, dataGb: 1, validityDays: 7 },
        { title: "DATA 3GB", usd: 7, dataGb: 3, validityDays: 15 },
        { title: "DATA 7GB", usd: 12, dataGb: 7, validityDays: 30 },
      ];

  const out = [];
  for (const t of templates) {
    const amountHTG = Number((t.usd * fx).toFixed(2));
    const dataMB = Number((t.dataGb * 1024).toFixed(2));
    const entry = makeProviderPlanEntry({
      provider: "ding",
      operatorName: operatorName || (isNatcom ? "Natcom Haiti" : "Digicel Haiti"),
      operatorHint: hint || (isNatcom ? "NATCOM" : "DIGICEL"),
      amountHTG,
      description: `${t.dataGb}GB data. Valid for ${t.validityDays} days.`,
      planName: `${t.title} $${t.usd}`,
      priceAmount: t.usd,
      priceCurrency: "USD",
      sku,
      source: "local_static_data",
      minUsd,
      raw: {
        preset: true,
        dataMeasureMB: dataMB,
        sizeLabel: `${t.dataGb} GB`,
        validityDays: t.validityDays,
      },
    });
    if (entry) out.push(entry);
  }
  return dedupeProviderPlanEntries(out);
}

async function getHaitiOperators() {
  const haitiOps = await getHaitiOperatorsRaw();
  return haitiOps.map((op) => ({
    id: op.id,
    name: op.name,
    localMinAmount: op.localMinAmount || op.minAmount || 0,
    localMaxAmount: op.localMaxAmount || op.maxAmount || 100000,
  }));
}

async function autoDetectOperatorHT(msisdnRaw) {
  const { local8, e164, digits509 } = normalizeHaitiE164(msisdnRaw);

  const token = await getAccessToken();
  const url = `${AIRTIME_BASE}/operators/auto-detect/phone/${digits509}/countries/HT?suggestedAmountsMap=true`;

  const r = await fetchFn(url, {
    method: "GET",
    headers: { Accept: "application/com.reloadly.topups-v1+json", Authorization: `Bearer ${token}` },
  });

  const data = await r.json();
  if (!r.ok) throw new Error(data.message || "Erreur auto-detect opérateur");
  return { operator: data, local8, fullMsisdn: e164, digits509 };
}

/* ======================================================
   ✅ MonCash helpers
====================================================== */
function getMoncashAccountByResellerId(resellerId) {
  if (!resellerId) return null;
  return db.prepare(
    `SELECT * FROM moncash_accounts WHERE reseller_id = ? AND is_active = 1`
  ).get(String(resellerId));
}

function resolveMoncashConfig({ resellerId } = {}) {
  const rid = String(resellerId || "").trim() || null;
  const acc = getMoncashAccountByResellerId(rid);
  if (acc && acc.client_id && acc.client_secret) {
    return {
      source: "reseller",
      resellerId: String(rid),
      clientId: String(acc.client_id || "").trim(),
      clientSecret: String(acc.client_secret || "").trim(),
      scope: String(acc.scope || MONCASH_SCOPE || "read,write").trim(),
      apiBase: MONCASH_API_BASE,
      gatewayBase: MONCASH_GATEWAY_BASE,
      tokenUrl: MONCASH_TOKEN_URL,
      createUrl: MONCASH_CREATE_URL,
      verifyUrl: MONCASH_VERIFY_URL,
      verifyTxUrl: MONCASH_VERIFY_TX_URL,
      transferUrl: MONCASH_TRANSFER_URL,
      prefundedStatusUrl: MONCASH_PREFUNDED_STATUS_URL,
      prefundedBalanceUrl: MONCASH_PREFUNDED_BALANCE_URL,
      customerStatusUrl: MONCASH_CUSTOMER_STATUS_URL,
    };
  }

  const strictResellerMode = !!(MONCASH_REQUIRE_RESELLER_ACCOUNT && rid);
  if (strictResellerMode) {
    return {
      source: "reseller_missing",
      resellerId: String(rid),
      clientId: "",
      clientSecret: "",
      scope: String(MONCASH_SCOPE || "read,write").trim(),
      apiBase: MONCASH_API_BASE,
      gatewayBase: MONCASH_GATEWAY_BASE,
      tokenUrl: MONCASH_TOKEN_URL,
      createUrl: MONCASH_CREATE_URL,
      verifyUrl: MONCASH_VERIFY_URL,
      verifyTxUrl: MONCASH_VERIFY_TX_URL,
      transferUrl: MONCASH_TRANSFER_URL,
      prefundedStatusUrl: MONCASH_PREFUNDED_STATUS_URL,
      prefundedBalanceUrl: MONCASH_PREFUNDED_BALANCE_URL,
      customerStatusUrl: MONCASH_CUSTOMER_STATUS_URL,
    };
  }

  return {
    source: "global",
    resellerId: null,
    clientId: String(MONCASH_CLIENT_ID || "").trim(),
    clientSecret: String(MONCASH_CLIENT_SECRET || "").trim(),
    scope: String(MONCASH_SCOPE || "read,write").trim(),
    apiBase: MONCASH_API_BASE,
    gatewayBase: MONCASH_GATEWAY_BASE,
    tokenUrl: MONCASH_TOKEN_URL,
    createUrl: MONCASH_CREATE_URL,
    verifyUrl: MONCASH_VERIFY_URL,
    verifyTxUrl: MONCASH_VERIFY_TX_URL,
    transferUrl: MONCASH_TRANSFER_URL,
    prefundedStatusUrl: MONCASH_PREFUNDED_STATUS_URL,
    prefundedBalanceUrl: MONCASH_PREFUNDED_BALANCE_URL,
    customerStatusUrl: MONCASH_CUSTOMER_STATUS_URL,
  };
}

function moncashConfigured(resellerId = null) {
  const cfg = resolveMoncashConfig({ resellerId });
  return !!(cfg.clientId && cfg.clientSecret && cfg.apiBase && cfg.gatewayBase);
}

function moncashPayoutConfigured(resellerId = null) {
  const cfg = resolveMoncashConfig({ resellerId });
  return !!(cfg.clientId && cfg.clientSecret && cfg.transferUrl && cfg.prefundedStatusUrl);
}

const moncashTokenCache = new Map();

function moncashBasicAuthHeader(clientId, clientSecret) {
  const raw = `${clientId}:${clientSecret}`;
  const b64 = Buffer.from(raw, "utf8").toString("base64");
  return `Basic ${b64}`;
}

function moncashClientIdPreview(clientId) {
  const id = String(clientId || "").trim();
  if (!id) return "(none)";
  if (id.length <= 4) return "*".repeat(id.length);
  return `***${id.slice(-4)}`;
}

function isMoncashPartnerBlockedError(raw) {
  const low = String(raw || "").toLowerCase();
  return low.includes("partner is blocked") || (low.includes("createpayment") && low.includes("blocked"));
}

function humanizeMoncashCreatePaymentError(raw) {
  const msg = String(raw || "").trim();
  if (isMoncashPartnerBlockedError(msg)) {
    return "Compte marchand MonCash bloqué (partner blocked). Reconnectez un autre compte marchand ou contactez Digicel MonCash pour débloquer ce partner.";
  }
  if (!msg) return "MonCash CreatePayment failed.";
  return msg;
}

function moncashBuildTokenBody(cfg, { includeScope = true, includeClientInBody = false } = {}) {
  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");
  if (includeScope && cfg.scope) body.set("scope", cfg.scope);
  if (includeClientInBody) {
    body.set("client_id", String(cfg.clientId || "").trim());
    body.set("client_secret", String(cfg.clientSecret || "").trim());
  }
  return body;
}

async function moncashRequestToken(cfg, opts = {}) {
  const includeScope = opts.includeScope !== false;
  const includeClientInBody = !!opts.includeClientInBody;
  const useBasicAuth = opts.useBasicAuth !== false;
  const label = String(opts.label || "basic+scope");

  const body = moncashBuildTokenBody(cfg, { includeScope, includeClientInBody });
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (useBasicAuth) {
    headers.Authorization = moncashBasicAuthHeader(cfg.clientId, cfg.clientSecret);
  }

  const r = await fetchFn(cfg.tokenUrl, {
    method: "POST",
    headers,
    body: body.toString(),
  });

  const txt = await r.text();
  let data = {};
  try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

  return {
    ok: !!(r.ok && data && data.access_token),
    status: Number(r.status || 0),
    data,
    txt,
    label,
  };
}

async function moncashGetTokenViaVariants(cfg) {
  const variants = [
    { label: "basic+scope", useBasicAuth: true, includeScope: true, includeClientInBody: false },
    { label: "basic-no-scope", useBasicAuth: true, includeScope: false, includeClientInBody: false },
    { label: "body+scope", useBasicAuth: false, includeScope: true, includeClientInBody: true },
    { label: "body-no-scope", useBasicAuth: false, includeScope: false, includeClientInBody: true },
  ];

  const failures = [];
  for (const v of variants) {
    const out = await moncashRequestToken(cfg, v);
    if (out.ok) {
      return {
        token: out.data.access_token,
        expiresIn: Number(out.data.expires_in || 59),
        strategy: v.label,
      };
    }

    failures.push({
      label: v.label,
      status: out.status,
      snippet: safePreview(out.txt, 320),
    });

    // Hard-stop if endpoint path/method is wrong; format variants won't help.
    if (out.status === 404 || out.status === 405) break;
  }

  const last = failures[failures.length - 1] || { status: 0, snippet: "unknown error" };
  const err = new Error(`HTTP ${last.status} ${last.snippet}`);
  err._moncashTokenStatus = Number(last.status || 0);
  err._moncashTokenFailures = failures;
  throw err;
}

async function getMoncashAccessToken({ resellerId = null } = {}) {
  const cfgPrimary = resolveMoncashConfig({ resellerId });
  if (!moncashConfigured(resellerId)) {
    const strictResellerMode = !!(MONCASH_REQUIRE_RESELLER_ACCOUNT && resellerId);
    if (strictResellerMode) {
      throw new Error("Compte MonCash personnel non configuré pour ce reseller.");
    }
    throw new Error("MonCash non configuré pour ce reseller (ou global).");
  }

  const cfgCandidates = [cfgPrimary];
  if (cfgPrimary.source === "reseller" && !MONCASH_REQUIRE_RESELLER_ACCOUNT) {
    const cfgGlobal = resolveMoncashConfig({ resellerId: null });
    if (
      cfgGlobal.clientId &&
      cfgGlobal.clientSecret &&
      (cfgGlobal.clientId !== cfgPrimary.clientId || cfgGlobal.clientSecret !== cfgPrimary.clientSecret)
    ) {
      cfgCandidates.push({ ...cfgGlobal, source: "global_fallback" });
    }
  }

  const errors = [];
  for (const cfg of cfgCandidates) {
    const cacheKey = `${cfg.clientId}::${cfg.scope}`;
    const now = Date.now();
    const cached = moncashTokenCache.get(cacheKey);
    if (cached && now < Number(cached.expMs || 0) - 30_000) {
      return cached.token;
    }

    try {
      const tokenOut = await moncashGetTokenViaVariants(cfg);
      const expMs = now + Math.max(10, Number(tokenOut.expiresIn || 59)) * 1000;
      moncashTokenCache.set(cacheKey, { token: tokenOut.token, expMs });

      if (cfg.source !== cfgPrimary.source) {
        console.warn(
          `[MonCash] OAuth fallback succeeded source=${cfg.source} reseller=${String(resellerId || "-")} client=${moncashClientIdPreview(cfg.clientId)} strategy=${tokenOut.strategy}`
        );
      }
      return tokenOut.token;
    } catch (err) {
      const status = Number(err?._moncashTokenStatus || 0);
      const msg = safePreview(err?.message || String(err), 360);
      errors.push(
        `source=${cfg.source} client=${moncashClientIdPreview(cfg.clientId)} status=${status || "?"} ${msg}`
      );
      console.warn(
        `[MonCash] OAuth failed source=${cfg.source} reseller=${String(resellerId || "-")} client=${moncashClientIdPreview(cfg.clientId)}: ${msg}`
      );
    }
  }

  throw new Error(`MonCash oauth/token failed: ${errors.join(" | ")}`);
}

async function createMoncashPayment({ amountHTG, reference, resellerId = null, _allowGlobalFallback = true }) {
  const rid = String(resellerId || "").trim() || null;
  const cfg = resolveMoncashConfig({ resellerId: rid });
  const token = await getMoncashAccessToken({ resellerId: rid });
  const amount = Number(amountHTG);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("MonCash CreatePayment amount invalide.");
  }

  const originalReference = String(reference || "").trim();
  const primaryOrderId = sanitizeMoncashOrderId(originalReference, "MCP");
  const fallbackOrderId = buildMoncashOrderIdFallback(primaryOrderId, "MCP");
  const orderIds = [...new Set([primaryOrderId, fallbackOrderId])];

  const failures = [];
  for (let i = 0; i < orderIds.length; i++) {
    const orderId = orderIds[i];
    const payload = { amount, orderId };

    const r = await fetchFn(cfg.createUrl, {
      method: "POST",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const txt = await r.text();
    let data = {};
    try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

    if (r.ok) {
      const paymentToken = extractMoncashPaymentToken(data);
      if (!paymentToken) {
        failures.push(`${orderId}: HTTP ${r.status} missing payment token ${safePreview(txt, 300)}`);
        continue;
      }

      if (i > 0 && originalReference !== orderId) {
        console.warn(
          `[MonCash] CreatePayment fallback orderId used original=${safePreview(originalReference, 48)} used=${orderId} reseller=${String(resellerId || "-")}`
        );
      }

      const redirectUrl = `${cfg.gatewayBase}/Payment/Redirect?token=${encodeURIComponent(paymentToken)}`;
      return {
        redirectUrl,
        gatewayTxId: orderId,
        raw: data,
        orderIdUsed: orderId,
        orderIdOriginal: originalReference || null,
      };
    }

    failures.push(`${orderId}: HTTP ${r.status} ${safePreview(txt, 360)}`);
    if (![400, 409, 422].includes(Number(r.status || 0))) break;
  }

  const joinedFailures = failures.join(" | ");
  const blocked = isMoncashPartnerBlockedError(joinedFailures);

  if (
    blocked &&
    _allowGlobalFallback &&
    cfg.source === "reseller" &&
    !MONCASH_REQUIRE_RESELLER_ACCOUNT
  ) {
    const cfgGlobal = resolveMoncashConfig({ resellerId: null });
    const hasGlobal = !!(cfgGlobal.clientId && cfgGlobal.clientSecret);
    const sameCreds =
      cfgGlobal.clientId === cfg.clientId &&
      cfgGlobal.clientSecret === cfg.clientSecret;

    if (hasGlobal && !sameCreds) {
      console.warn(
        `[MonCash] CreatePayment blocked on reseller account, trying global fallback reseller=${String(rid || "-")} resellerClient=${moncashClientIdPreview(cfg.clientId)} globalClient=${moncashClientIdPreview(cfgGlobal.clientId)}`
      );
      try {
        const fallbackPayment = await createMoncashPayment({
          amountHTG: amount,
          reference: originalReference || primaryOrderId,
          resellerId: null,
          _allowGlobalFallback: false,
        });
        return {
          ...fallbackPayment,
          fallbackSource: "global",
          primarySource: cfg.source,
        };
      } catch (fallbackErr) {
        failures.push(`global_fallback: ${safePreview(fallbackErr?.message || String(fallbackErr), 360)}`);
      }
    }
  }

  if (blocked) {
    throw new Error(`MonCash CreatePayment blocked: ${joinedFailures}`);
  }
  throw new Error(`MonCash CreatePayment failed: ${joinedFailures}`);
}

function extractMoncashPaymentToken(data) {
  const candidates = [
    data?.payment_token?.token,
    data?.paymentToken?.token,
    data?.token,
    data?.payment_token,
    data?.paymentToken,
  ];
  for (const c of candidates) {
    const v = String(c || "").trim();
    if (v) return v;
  }
  return "";
}

function buildMoncashRedirectUrl({ token, resellerId = null }) {
  const t = String(token || "").trim();
  if (!t) return "";
  const cfg = resolveMoncashConfig({ resellerId });
  return `${cfg.gatewayBase}/Payment/Redirect?token=${encodeURIComponent(t)}`;
}

function findRecentPendingMoncashRecharge({
  resellerId,
  amountHTG,
  payerPhone = null,
  withinSec = 180,
  provider = "moncash",
}) {
  const rid = String(resellerId || "").trim();
  if (!rid) return null;
  const amount = Number(amountHTG);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const providerNorm = String(provider || "moncash").trim().toLowerCase() || "moncash";

  const sinceTs = nowUnix() - Math.max(30, Math.trunc(Number(withinSec) || 180));
  const phone = String(payerPhone || "").trim();
  return db
    .prepare(
      `SELECT *
       FROM wallet_recharges
       WHERE reseller_id = ?
         AND LOWER(provider) = ?
         AND UPPER(status) = 'PENDING'
         AND (deleted_ts IS NULL OR deleted_ts = 0)
         AND ABS(IFNULL(amount_htg, 0) - ?) < 0.0001
         AND IFNULL(payer_phone, '') = IFNULL(?, '')
         AND created_ts >= ?
       ORDER BY created_ts DESC, id DESC
       LIMIT 1`
    )
    .get(rid, providerNorm, amount, phone || null, sinceTs);
}

function redirectUrlFromRechargeRow(row, resellerId = null) {
  if (!row) return "";
  const rawText = String(row.gateway_raw || "").trim();
  if (!rawText) return "";
  try {
    const parsed = JSON.parse(rawText);
    const token = extractMoncashPaymentToken(parsed || {});
    return buildMoncashRedirectUrl({ token, resellerId });
  } catch {
    return "";
  }
}

async function ensureRechargeRedirect({ row, resellerId }) {
  const existingRedirect = redirectUrlFromRechargeRow(row, resellerId);
  if (existingRedirect) {
    return {
      redirectUrl: existingRedirect,
      reference: String(row.moncash_reference || ""),
      rechargeId: Number(row.id),
      reused: true,
      recreatedPaymentToken: false,
    };
  }

  const reference = String(row?.moncash_reference || "").trim();
  if (!reference) throw new Error("Référence recharge manquante.");

  let payment;
  try {
    payment = await createMoncashPayment({
      amountHTG: Number(row.amount_htg || 0),
      reference,
      resellerId,
    });
  } catch (err) {
    const errMsg = String(err?.message || err || "MonCash CreatePayment failed.");
    const blocked = isMoncashPartnerBlockedError(errMsg);
    db.prepare(
      `UPDATE wallet_recharges
       SET status = ?, gateway_raw = ?, updated_ts = ?
       WHERE id = ?`
    ).run(
      blocked ? "REJECTED" : "PENDING",
      JSON.stringify({ type: "create_payment_error", error: errMsg }),
      nowUnix(),
      Number(row.id)
    );
    throw err;
  }
  const resolvedReference = String(payment.orderIdUsed || reference).trim() || reference;

  db.prepare(
    `UPDATE wallet_recharges
     SET moncash_reference = ?, gateway_raw = ?, gateway_txid = ?, updated_ts = ?
     WHERE id = ?`
  ).run(
    resolvedReference,
    JSON.stringify(payment.raw || {}),
    resolvedReference,
    nowUnix(),
    Number(row.id)
  );

  return {
    redirectUrl: payment.redirectUrl,
    reference: resolvedReference,
    rechargeId: Number(row.id),
    reused: true,
    recreatedPaymentToken: true,
  };
}

function extractMoncashReference(data) {
  const candidates = [
    data?.orderId,
    data?.order_id,
    data?.reference,
    data?.paymentReference,
    data?.payment_reference,
    data?.payment?.orderId,
    data?.payment?.order_id,
    data?.payment?.reference,
    data?.details?.orderId,
    data?.details?.reference,
  ];
  for (const c of candidates) {
    const v = String(c || "").trim();
    if (v) return v;
  }
  return "";
}

function extractMoncashTransactionId(data) {
  const candidates = [
    data?.payment?.transactionId,
    data?.payment?.transaction_id,
    data?.transfer?.transactionId,
    data?.transfer?.transaction_id,
    data?.prefundedTransactionId,
    data?.prefunded_transaction_id,
    data?.transferId,
    data?.transfer_id,
    data?.transactionId,
    data?.transaction_id,
    data?.details?.transactionId,
    data?.details?.transaction_id,
    data?.id,
  ];
  for (const c of candidates) {
    const v = String(c || "").trim();
    if (v) return v;
  }
  return "";
}

async function retrieveMoncashPayment({ reference = null, transactionId = null, resellerId = null }) {
  const cfg = resolveMoncashConfig({ resellerId });
  const token = await getMoncashAccessToken({ resellerId });
  const ref = String(reference || "").trim();
  const tx = String(transactionId || "").trim();
  if (!ref && !tx) {
    throw new Error("MonCash RetrieveOrderPayment requires reference or transactionId.");
  }

  const variants = [];
  if (tx) {
    variants.push({
      label: "RetrieveTransactionPayment.transactionId",
      url: cfg.verifyTxUrl || cfg.verifyUrl,
      payload: { transactionId: tx },
    });
    variants.push({
      label: "RetrieveTransactionPayment.transaction_id",
      url: cfg.verifyTxUrl || cfg.verifyUrl,
      payload: { transaction_id: tx },
    });
    // Fallback variants for gateways that still accept txid on RetrieveOrderPayment.
    variants.push({
      label: "RetrieveOrderPayment.transactionId",
      url: cfg.verifyUrl,
      payload: { transactionId: tx },
    });
    variants.push({
      label: "RetrieveOrderPayment.transaction_id",
      url: cfg.verifyUrl,
      payload: { transaction_id: tx },
    });
  }
  if (ref) {
    variants.push({
      label: "RetrieveOrderPayment.orderId",
      url: cfg.verifyUrl,
      payload: { orderId: ref },
    });
    variants.push({
      label: "RetrieveOrderPayment.reference",
      url: cfg.verifyUrl,
      payload: { reference: ref },
    });
  }

  const failures = [];
  for (const v of variants) {
    const r = await fetchFn(v.url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(v.payload),
    });

    const txt = await r.text();
    let data = {};
    try {
      data = JSON.parse(txt);
    } catch {
      data = { raw: txt };
    }

    if (r.ok) {
      if (data && typeof data === "object") {
        data.lookupInput = {
          used: v.label,
          reference: ref || null,
          transactionId: tx || null,
        };
      }
      return data;
    }

    failures.push(`${v.label}: HTTP ${r.status} ${safePreview(txt, 320)}`);
  }

  throw new Error(`MonCash RetrievePayment failed: ${failures.join(" | ")}`);
}

function normalizeMoncashCashoutMode(inputMode, { hasPhone = false, apiConfigured = false } = {}) {
  const reqMode = String(inputMode || "").trim().toLowerCase();
  if (reqMode === "manual") return "manual";
  if (reqMode === "api") return "api";
  if (MONCASH_PAYOUT_MODE === "manual_only") return "manual";
  if (MONCASH_PAYOUT_MODE === "api_only") return "api";
  return (apiConfigured && hasPhone) ? "api" : "manual";
}

function inferMoncashTransferState(data) {
  const paidSet = new Set([
    "SUCCESS", "SUCCESSFUL", "SUCCEEDED", "COMPLETED", "COMPLETE", "APPROVED", "PAID", "CONFIRMED", "DONE",
    "SENT", "TRANSFERRED", "EXECUTED",
  ]);
  const failedSet = new Set([
    "FAILED", "FAILURE", "ERROR", "DECLINED", "CANCELLED", "CANCELED", "VOID", "EXPIRED", "REJECTED",
  ]);
  const pendingSet = new Set([
    "PENDING", "PROCESSING", "IN_PROGRESS", "QUEUED", "SUBMITTED", "INITIATED", "WAITING",
  ]);

  const candidates = [
    data?.status,
    data?.state,
    data?.paymentStatus,
    data?.payment_status,
    data?.transactionStatus,
    data?.transaction_status,
    data?.transferStatus,
    data?.transfer_status,
    data?.transfer?.status,
    data?.transfer?.state,
    data?.details?.status,
  ];

  for (const c of candidates) {
    const raw = String(c || "").trim();
    if (!raw) continue;
    const norm = raw.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (paidSet.has(norm)) return "PAID";
    if (failedSet.has(norm)) return "FAILED";
    if (pendingSet.has(norm)) return "PENDING";
  }

  if (data?.success === true || data?.ok === true || data?.paid === true || data?.isPaid === true) return "PAID";
  if (data?.success === false || data?.ok === false) return "FAILED";
  return "PENDING";
}

function buildUniqueMoncashPayloads(payloads) {
  const out = [];
  const seen = new Set();
  for (const p of payloads) {
    const k = JSON.stringify(p || {});
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

async function createMoncashDisbursement({ amountHTG, reference, customerPhone, resellerId = null, note = null }) {
  if (!moncashPayoutConfigured(resellerId)) {
    throw new Error("MonCash payout non configuré (transfer/status endpoint ou credentials manquants).");
  }

  const cfg = resolveMoncashConfig({ resellerId });
  const token = await getMoncashAccessToken({ resellerId });
  const amount = asMoney2(amountHTG);
  if (!amount) throw new Error("Montant payout invalide (min 0.01 HTG).");
  const phone = normalizeHaitiE164(customerPhone);

  const base = { amount: Number(amount), orderId: String(reference) };
  if (note) base.note = String(note).slice(0, 120);

  const payloads = buildUniqueMoncashPayloads([
    { ...base, receiver: phone.digits509 },
    { ...base, receiver: phone.e164 },
    { ...base, receiverPhone: phone.digits509 },
    { ...base, receiverPhone: phone.e164 },
    { ...base, accountNumber: phone.digits509 },
  ]);

  const failures = [];
  for (const payload of payloads) {
    const r = await fetchFn(cfg.transferUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const txt = await r.text();
    let data = {};
    try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

    if (r.ok) {
      const transferState = inferMoncashTransferState(data);
      const transactionId = extractMoncashTransactionId(data) || reference;
      return {
        ok: true,
        transferState,
        transactionId,
        payloadUsed: payload,
        raw: data,
      };
    }

    failures.push(`HTTP ${r.status} ${safePreview(txt, 240)}`);
    // Only retry payload shape variants on validation-like errors.
    if (![400, 422].includes(Number(r.status || 0))) break;
  }

  throw new Error(`MonCash Transfert failed: ${failures.join(" | ")}`);
}

async function retrieveMoncashPrefundedTransferStatus({ reference = null, transactionId = null, resellerId = null }) {
  if (!moncashPayoutConfigured(resellerId)) {
    throw new Error("MonCash payout non configuré (transfer/status endpoint ou credentials manquants).");
  }

  const cfg = resolveMoncashConfig({ resellerId });
  const token = await getMoncashAccessToken({ resellerId });
  const ref = String(reference || "").trim();
  const tx = String(transactionId || "").trim();
  if (!ref && !tx) {
    throw new Error("PrefundedTransactionStatus requires reference or transactionId.");
  }

  const variants = [];
  if (tx) {
    variants.push({ label: "transactionId", payload: { transactionId: tx } });
    variants.push({ label: "transaction_id", payload: { transaction_id: tx } });
  }
  if (ref) {
    variants.push({ label: "orderId", payload: { orderId: ref } });
    variants.push({ label: "reference", payload: { reference: ref } });
    variants.push({ label: "ref", payload: { ref } });
  }

  const failures = [];
  for (const v of variants) {
    const r = await fetchFn(cfg.prefundedStatusUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(v.payload),
    });

    const txt = await r.text();
    let data = {};
    try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

    if (r.ok) {
      if (data && typeof data === "object") {
        data.lookupInput = {
          used: v.label,
          reference: ref || null,
          transactionId: tx || null,
        };
      }
      return data;
    }

    failures.push(`${v.label}: HTTP ${r.status} ${safePreview(txt, 220)}`);
  }

  throw new Error(`MonCash PrefundedTransactionStatus failed: ${failures.join(" | ")}`);
}

async function getMoncashPrefundedBalance({ resellerId = null } = {}) {
  if (!moncashPayoutConfigured(resellerId)) {
    throw new Error("MonCash payout non configuré (transfer/status endpoint ou credentials manquants).");
  }

  const cfg = resolveMoncashConfig({ resellerId });
  const token = await getMoncashAccessToken({ resellerId });

  const r = await fetchFn(cfg.prefundedBalanceUrl, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
  });

  const txt = await r.text();
  let data = {};
  try { data = JSON.parse(txt); } catch { data = { raw: txt }; }
  if (!r.ok) throw new Error(`MonCash PrefundedBalance failed: HTTP ${r.status} ${safePreview(txt, 500)}`);
  return data;
}

function debitMoncashCashoutWalletOnce({ cashoutId, actor = "system-cashout" }) {
  const row = db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId);
  if (!row) return { ok: false, debited: false, reason: "cashout_not_found" };
  if (row.wallet_debited_ts) return { ok: true, debited: false, reason: "already_debited" };

  const debit = Number(row.wallet_debit_htg || 0);
  if (!(debit > 0)) return { ok: false, debited: false, reason: "invalid_wallet_debit" };

  const reseller = getResellerById(row.reseller_id);
  if (!reseller) return { ok: false, debited: false, reason: "reseller_not_found" };
  const bal = moncashBalanceOf(reseller);
  if (bal < debit) {
    return {
      ok: false,
      debited: false,
      reason: "insufficient_balance",
      balanceHTG: bal,
      moncashBalanceHTG: bal,
      prefundBalanceHTG: bal,
      requiredHTG: debit,
    };
  }

  const now = nowUnix();
  const tx = db.transaction(() => {
    const upd = db.prepare(
      `UPDATE moncash_cashouts
       SET wallet_debited_ts = ?, wallet_debited_by = ?, updated_ts = ?
       WHERE id = ? AND (wallet_debited_ts IS NULL OR wallet_debited_ts = 0)`
    ).run(now, actor, now, cashoutId);
    if (upd.changes > 0) {
      updateResellerMoncashBalance(row.reseller_id, -debit);
      return true;
    }
    return false;
  });

  const debited = tx();
  return { ok: true, debited, reason: debited ? "debited" : "already_debited" };
}

function refundMoncashCashoutWalletOnce({ cashoutId, actor = "system-cashout-refund" }) {
  const row = db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId);
  if (!row) return { ok: false, refunded: false, reason: "cashout_not_found" };
  if (!row.wallet_debited_ts) return { ok: true, refunded: false, reason: "not_debited" };
  if (row.wallet_refunded_ts) return { ok: true, refunded: false, reason: "already_refunded" };

  const refund = Number(row.wallet_debit_htg || 0);
  if (!(refund > 0)) return { ok: false, refunded: false, reason: "invalid_wallet_debit" };

  const now = nowUnix();
  const tx = db.transaction(() => {
    const upd = db.prepare(
      `UPDATE moncash_cashouts
       SET wallet_refunded_ts = ?, wallet_refunded_by = ?, wallet_debited_ts = NULL, wallet_debited_by = NULL, updated_ts = ?
       WHERE id = ?
         AND (wallet_debited_ts IS NOT NULL AND wallet_debited_ts != 0)
         AND (wallet_refunded_ts IS NULL OR wallet_refunded_ts = 0)`
    ).run(now, actor, now, cashoutId);
    if (upd.changes > 0) {
      updateResellerMoncashBalance(row.reseller_id, refund);
      return true;
    }
    return false;
  });

  const refunded = tx();
  return { ok: true, refunded, reason: refunded ? "refunded" : "already_refunded" };
}

function settleMoncashCashoutByReference({ reference, verifyData, actor = "system-cashout-status" }) {
  const ref = String(reference || "").trim();
  if (!ref) return { found: false, settled: false, debited: false, reason: "reference_missing" };

  let row = db.prepare(`SELECT * FROM moncash_cashouts WHERE reference = ?`).get(ref);
  if (!row) {
    row = db.prepare(`SELECT * FROM moncash_cashouts WHERE gateway_txid = ?`).get(ref);
  }
  if (!row) return { found: false, settled: false, debited: false, reason: "cashout_not_found", reference: ref };

  const transferState = inferMoncashTransferState(verifyData || {});
  const txid = extractMoncashTransactionId(verifyData || {}) || row.gateway_txid || row.reference;
  const now = nowUnix();

  let nextStatus = String(row.status || "").toUpperCase() || "PENDING";
  if (transferState === "PAID") nextStatus = "SUCCESS";
  else if (transferState === "FAILED" && nextStatus !== "SUCCESS") nextStatus = "FAILED";
  else if (!["SUCCESS", "FAILED"].includes(nextStatus)) nextStatus = "PENDING";

  db.prepare(
    `UPDATE moncash_cashouts
     SET status = ?, gateway_txid = ?, gateway_raw = ?, updated_ts = ?
     WHERE id = ?`
  ).run(nextStatus, String(txid), JSON.stringify({ type: "verify", data: verifyData || {} }), now, row.id);

  let debited = false;
  let debitResult = null;
  let refunded = false;
  let refundResult = null;
  if (nextStatus === "SUCCESS") {
    debitResult = debitMoncashCashoutWalletOnce({ cashoutId: row.id, actor });
    debited = !!(debitResult?.debited || debitResult?.reason === "already_debited");
  } else if (nextStatus === "FAILED") {
    refundResult = refundMoncashCashoutWalletOnce({ cashoutId: row.id, actor: `${actor}-refund` });
    refunded = !!(refundResult?.refunded || refundResult?.reason === "already_refunded");
  }

  const fresh = db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(row.id);
  return {
    found: true,
    settled: true,
    debited,
    debitResult,
    refunded,
    refundResult,
    transferState,
    reference: row.reference,
    cashoutId: row.id,
    cashout: fresh,
  };
}

function inferMoncashPaymentState(data) {
  const paidSet = new Set(["SUCCESS", "SUCCESSFUL", "SUCCEEDED", "COMPLETED", "COMPLETE", "APPROVED", "PAID", "CONFIRMED", "DONE"]);
  const failedSet = new Set(["FAILED", "FAILURE", "ERROR", "DECLINED", "CANCELLED", "CANCELED", "VOID", "EXPIRED", "REJECTED"]);

  const candidates = [
    data?.status,
    data?.state,
    data?.paymentStatus,
    data?.payment_status,
    data?.transactionStatus,
    data?.transaction_status,
    data?.payment?.status,
    data?.payment?.state,
    data?.payment?.paymentStatus,
    data?.details?.status,
  ];

  for (const c of candidates) {
    const raw = String(c || "").trim();
    if (!raw) continue;
    const norm = raw.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (paidSet.has(norm)) return "PAID";
    if (failedSet.has(norm)) return "FAILED";
  }

  if (data?.paid === true || data?.isPaid === true || data?.payment?.paid === true || data?.payment?.isPaid === true) {
    return "PAID";
  }

  return "PENDING";
}

function settleMoncashRechargeByReference({ reference, verifyData, actor = "system-moncash" }) {
  const ref = String(reference || "").trim();
  if (!ref) return { found: false, settled: false, credited: false, reason: "reference_missing" };

  const row = db.prepare(`SELECT * FROM wallet_recharges WHERE moncash_reference = ?`).get(ref);
  if (!row) return { found: false, settled: false, credited: false, reason: "recharge_not_found", reference: ref };

  const paymentState = inferMoncashPaymentState(verifyData || {});
  const now = nowUnix();

  const gatewayTxId = extractMoncashTransactionId(verifyData || {}) || row.gateway_txid || ref;

  if (paymentState === "FAILED") {
    if (!["CONFIRMED", "REJECTED", "CANCELLED"].includes(String(row.status || "").toUpperCase())) {
      db.prepare(
        `UPDATE wallet_recharges
         SET status = ?, gateway_raw = ?, gateway_txid = ?, updated_ts = ?
         WHERE id = ?`
      ).run("REJECTED", JSON.stringify({ type: "verify", data: verifyData || {} }), String(gatewayTxId), now, row.id);
    }
    return { found: true, settled: true, credited: false, paymentState, rechargeId: row.id, reference: ref };
  }

  if (paymentState !== "PAID") {
    db.prepare(
      `UPDATE wallet_recharges
       SET gateway_raw = ?, gateway_txid = ?, updated_ts = ?
       WHERE id = ?`
    ).run(JSON.stringify({ type: "verify", data: verifyData || {} }), String(gatewayTxId), now, row.id);
    return { found: true, settled: false, credited: false, paymentState, rechargeId: row.id, reference: ref };
  }

  const settled = db.transaction(() => {
    db.prepare(
      `UPDATE wallet_recharges
       SET status = ?, gateway_raw = ?, gateway_txid = ?, updated_ts = ?
       WHERE id = ?`
    ).run("CONFIRMED", JSON.stringify({ type: "verify", data: verifyData || {} }), String(gatewayTxId), now, row.id);

    const fresh = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(row.id);
    if (!fresh || fresh.credited_ts) {
      return { credited: false };
    }

    // Recharge accounting: MonCash deposits debit prefund by default.
    const credit = Number(fresh.amount_htg ?? fresh.net_credit_htg ?? 0);
    const walletTarget = walletTargetForRechargeRow(fresh);
    const tx = makeRechargeCreditTxRef(walletTarget);
    const upd = db.prepare(
      `UPDATE wallet_recharges
       SET credited_ts = ?, credited_tx = ?, credited_by = ?, updated_ts = ?
       WHERE id = ? AND (credited_ts IS NULL OR credited_ts = 0)`
    ).run(now, tx, actor, now, row.id);

    const credited = upd.changes > 0;
    if (credited && credit > 0) {
      creditRechargeWallet(fresh.reseller_id, credit, walletTarget);
    }
    return { credited, walletTarget };
  })();

  return {
    found: true,
    settled: true,
    credited: !!settled.credited,
    walletTarget: settled?.walletTarget || walletTargetForRechargeRow(row),
    paymentState,
    rechargeId: row.id,
    reference: ref,
  };
}

/* ======================================================
   ✅ ROUTER: define routes ONCE, mount on /api AND /
====================================================== */
const AI_SUMMARY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    headline: { type: "string" },
    narrative: { type: "string" },
    topCategory: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
    takeaways: {
      type: "array",
      items: { type: "string" },
    },
    restockSuggestions: {
      type: "array",
      items: { type: "string" },
    },
    actionItems: {
      type: "array",
      items: { type: "string" },
    },
    riskNote: {
      anyOf: [{ type: "string" }, { type: "null" }],
    },
  },
  required: [
    "headline",
    "narrative",
    "topCategory",
    "takeaways",
    "restockSuggestions",
    "actionItems",
    "riskNote",
  ],
};

const AI_CHAT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    answer: { type: "string" },
    followUps: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["answer", "followUps"],
};

const AI_ASSISTANT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    answer: { type: "string" },
  },
  required: ["answer"],
};

const AI_DAILY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: { type: "string" },
    highlights: {
      type: "array",
      items: { type: "string" },
    },
    actions: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["summary", "highlights", "actions"],
};

const AI_EXPLAIN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    explanation: { type: "string" },
    status: { type: "string" },
    nextSteps: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["explanation", "status", "nextSteps"],
};

const AI_SUGGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    suggestions: {
      type: "array",
      items: { type: "string" },
    },
    risks: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["suggestions", "risks"],
};

const AI_SUPPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    reply: { type: "string" },
  },
  required: ["reply"],
};

const AI_VOICE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    intent: { type: "string" },
    response: { type: "string" },
    slots: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          key: { type: "string" },
          value: { type: "string" },
        },
        required: ["key", "value"],
      },
    },
  },
  required: ["intent", "response", "slots"],
};

const AI_LANGUAGE_LABELS = {
  fr: "French",
  ht: "Haitian Creole (Kreyol Ayisyen)",
  en: "English",
};

const AI_SERVICE_LABELS = {
  topups: { fr: "Topups", ht: "Topup", en: "Topups" },
  boutikSales: { fr: "Ventes Boutik", ht: "Vant Boutik", en: "Boutik sales" },
  moncashDeposits: { fr: "Depots MonCash", ht: "Depo MonCash", en: "MonCash deposits" },
  moncashCashouts: { fr: "Retraits MonCash", ht: "Retre MonCash", en: "MonCash cash-outs" },
  esim: { fr: "eSIM", ht: "eSIM", en: "eSIM" },
  remittancesPaid: { fr: "Remittances payees", ht: "Remitans peye", en: "Remittances paid" },
  remittancesReceived: { fr: "Remittances recues", ht: "Remitans resevwa", en: "Remittances received" },
  carnetPlusDeposit: { fr: "Carnet+ depots", ht: "Carnet+ depo", en: "Carnet+ deposits" },
  carnetPlusWithdrawal: { fr: "Carnet+ retraits", ht: "Carnet+ retre", en: "Carnet+ withdrawals" },
  sezapayDeposit: { fr: "SezaPay depots", ht: "SezaPay depo", en: "SezaPay deposits" },
  sezapayCashout: { fr: "SezaPay retraits", ht: "SezaPay retre", en: "SezaPay cash-outs" },
};

function aiHttpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function aiReadString(value, fallback = "") {
  const text = String(value == null ? "" : value).trim();
  return text || fallback;
}

function aiReadNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function aiStringList(value, limit = 3) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => aiReadString(item))
    .filter(Boolean)
    .slice(0, limit);
}

function aiSanitizeBreakdown(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => ({
      name: aiReadString(item && item.name),
      quantity: aiReadNumber(item && item.quantity),
      revenue: aiReadNumber(item && item.revenue),
    }))
    .filter((item) => item.name)
    .slice(0, 8);
}

function aiSanitizeDaily(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => ({
      date: aiReadString(item && item.date),
      orders: aiReadNumber(item && item.orders),
      revenue: aiReadNumber(item && item.revenue),
    }))
    .filter((item) => item.date)
    .slice(-7);
}

function aiSanitizePaymentMethodCounts(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return Object.entries(value).reduce((acc, [key, count]) => {
    const name = aiReadString(key);
    if (!name) return acc;
    acc[name] = aiReadNumber(count);
    return acc;
  }, {});
}

function aiSanitizeSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw aiHttpError(400, "snapshot payload is required.");
  }

  return {
    merchantId: aiReadString(raw.merchantId, "unknown-merchant"),
    merchantName: aiReadString(raw.merchantName, "Merchant"),
    businessCategory: aiReadString(raw.businessCategory),
    currency: aiReadString(raw.currency, "HTG"),
    totalOrders: aiReadNumber(raw.totalOrders),
    totalItems: aiReadNumber(raw.totalItems),
    totalRevenue: aiReadNumber(raw.totalRevenue),
    averageTicket: aiReadNumber(raw.averageTicket),
    paymentMethodCounts: aiSanitizePaymentMethodCounts(raw.paymentMethodCounts),
    topCategories: aiSanitizeBreakdown(raw.topCategories),
    topProducts: aiSanitizeBreakdown(raw.topProducts),
    last7Days: aiSanitizeDaily(raw.last7Days),
    generatedAt: aiReadString(raw.generatedAt, new Date().toISOString()),
  };
}

function aiSanitizeHistory(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const role = aiReadString(item && item.role, "user");
      return {
        role: role === "assistant" ? "assistant" : "user",
        text: aiReadString(item && item.text),
        createdAt: aiReadString(item && item.createdAt),
      };
    })
    .filter((item) => item.text)
    .slice(-6);
}

function aiNormalizeLanguage(value) {
  if (!value || typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned) return null;
  return cleaned.slice(0, 2);
}

function aiResolveLanguage({ language, acceptLanguage }) {
  const direct = aiNormalizeLanguage(language);
  if (direct && AI_LANGUAGE_LABELS[direct]) return direct;
  if (acceptLanguage && typeof acceptLanguage === "string") {
    const first = acceptLanguage.split(",")[0];
    const parsed = aiNormalizeLanguage(first);
    if (parsed && AI_LANGUAGE_LABELS[parsed]) return parsed;
  }
  return "fr";
}

function aiResolveResellerIdFromRequest(req, res) {
  const requested = aiReadString(
    req.body?.resellerId || req.body?.reseller_id || req.query?.resellerId || req.query?.reseller_id || req.headers["x-reseller-id"]
  );
  const token = extractTrackingToken(req);
  if (!token) return requested;
  if (!requireTrackingSession(req, res)) return null;
  const sessionReseller = aiReadString(req.trackingSession?.reseller_id);
  if (!requested) return sessionReseller;
  if (sessionReseller && requested && sessionReseller !== requested) {
    res.status(403).json({ error: "Session reseller mismatch." });
    return null;
  }
  return requested;
}

function aiLangText(language, texts) {
  if (language === "ht") return texts.ht || texts.fr || texts.en || "";
  if (language === "en") return texts.en || texts.fr || texts.ht || "";
  return texts.fr || texts.en || texts.ht || "";
}

function aiServiceLabel(key, language) {
  const labels = AI_SERVICE_LABELS[key] || { fr: key, ht: key, en: key };
  return aiLangText(language, labels);
}

const AI_SUCCESS_STATUSES = [
  "SUCCESS",
  "SUCCESSFUL",
  "SUCCEEDED",
  "COMPLETED",
  "COMPLETE",
  "PAID",
  "CONFIRMED",
  "APPROVED",
];

function aiTodayRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return {
    start,
    end,
    startTs: Math.floor(start.getTime() / 1000),
    endTs: Math.floor(end.getTime() / 1000),
  };
}

function aiLoadBoutikInsights({ resellerId, startTs, endTs }) {
  if (!resellerId) {
    return { topProducts: [], lowStock: [] };
  }

  try {
    const topProducts = db
      .prepare(
        `
      SELECT
        product_name AS name,
        IFNULL(category, '') AS category,
        SUM(quantity) AS qty,
        SUM(line_total) AS revenue_usd
      FROM boutik_sale_items
      WHERE reseller_id = ?
        AND created_ts >= ? AND created_ts < ?
      GROUP BY product_name, category
      ORDER BY revenue_usd DESC, qty DESC
      LIMIT 5
    `
      )
      .all(resellerId, startTs, endTs)
      .map((row) => ({
        name: row.name,
        category: row.category || null,
        quantity: Number(row.qty || 0),
        revenueUSD: Number(Number(row.revenue_usd || 0).toFixed(2)),
        revenueHTG: Number(
          (Number(row.revenue_usd || 0) * FALLBACK_FX_HTG_PER_UNIT).toFixed(2)
        ),
      }));

    const lowStock = db
      .prepare(
        `
      SELECT barcode, name, category, stock_qty
      FROM boutik_products
      WHERE reseller_id = ?
        AND IFNULL(is_active, 1) = 1
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND stock_qty <= ?
      ORDER BY stock_qty ASC, name ASC
      LIMIT 8
    `
      )
      .all(resellerId, BOUTIK_LOW_STOCK_THRESHOLD)
      .map((row) => ({
        barcode: row.barcode,
        name: row.name,
        category: row.category,
        stockQty: Number(row.stock_qty || 0),
      }));

    return { topProducts, lowStock };
  } catch (_) {
    return { topProducts: [], lowStock: [] };
  }
}

function aiLoadSalesSummary({ resellerId }) {
  const { start, end, startTs, endTs } = aiTodayRange();
  const emptySummary = {
    totalSalesHTG: 0,
    transactionsCount: 0,
    currency: "HTG",
    periodStart: start.toISOString(),
    periodEnd: end.toISOString(),
    source: "none",
    fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
      breakdown: {
        topups: { totalHTG: 0, count: 0 },
        boutikSales: { totalHTG: 0, totalUSD: 0, count: 0, fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT },
        moncashDeposits: { totalHTG: 0, count: 0 },
        moncashCashouts: { totalHTG: 0, count: 0 },
        esim: { totalHTG: 0, totalUSD: 0, count: 0, fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT },
        remittances: { paidHTG: 0, paidCount: 0, receivedHTG: 0, receivedCount: 0 },
        carnetPlus: { depositHTG: 0, depositCount: 0, withdrawalHTG: 0, withdrawalCount: 0 },
        sezapay: {
          depositsHTG: 0,
          depositsUSD: 0,
          depositCount: 0,
          cashoutsHTG: 0,
          cashoutsUSD: 0,
          cashoutCount: 0,
          fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
        },
        boutikInsights: { topProducts: [], lowStock: [] },
      },
    };

  if (!resellerId) {
    return emptySummary;
  }

  let total = 0;
  let count = 0;
  const inList = AI_SUCCESS_STATUSES.map(() => "?").join(",");
  try {
    const topups = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(client_amount_htg), 0) AS total_htg,
        COUNT(*) AS tx_count
      FROM topups
      WHERE reseller_id = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND created_ts >= ? AND created_ts < ?
        AND UPPER(status) IN (${inList})
    `
      )
      .get(resellerId, startTs, endTs, ...AI_SUCCESS_STATUSES);

    const recharges = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(amount_htg), 0) AS total_htg,
        COUNT(*) AS tx_count
      FROM wallet_recharges
      WHERE reseller_id = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND created_ts >= ? AND created_ts < ?
        AND UPPER(status) IN (${inList})
    `
      )
      .get(resellerId, startTs, endTs, ...AI_SUCCESS_STATUSES);

    const cashouts = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(amount_htg), 0) AS total_htg,
        COUNT(*) AS tx_count
      FROM moncash_cashouts
      WHERE reseller_id = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND created_ts >= ? AND created_ts < ?
        AND UPPER(status) IN (${inList})
    `
      )
      .get(resellerId, startTs, endTs, ...AI_SUCCESS_STATUSES);

    const esim = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(total_price_usd), 0) AS total_usd,
        COUNT(*) AS tx_count
      FROM esim_transactions
      WHERE reseller_id = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND created_ts >= ? AND created_ts < ?
        AND (
          UPPER(status) IN (${inList})
          OR UPPER(payment_status) IN (${inList})
        )
    `
      )
      .get(resellerId, startTs, endTs, ...AI_SUCCESS_STATUSES, ...AI_SUCCESS_STATUSES);

    const remittances = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(CASE WHEN UPPER(status) = 'PAID' THEN amount_htg ELSE 0 END), 0) AS paid_htg,
        IFNULL(SUM(CASE WHEN UPPER(status) = 'RECEIVED' THEN amount_htg ELSE 0 END), 0) AS received_htg,
        SUM(CASE WHEN UPPER(status) = 'PAID' THEN 1 ELSE 0 END) AS paid_count,
        SUM(CASE WHEN UPPER(status) = 'RECEIVED' THEN 1 ELSE 0 END) AS received_count
      FROM remittances
      WHERE (created_by = ? OR received_by = ? OR paid_by = ?)
        AND created_ts >= ? AND created_ts < ?
    `
      )
      .get(resellerId, resellerId, resellerId, startTs, endTs);

    const carnetPlus = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(CASE WHEN LOWER(entry_type) = 'deposit' THEN amount ELSE 0 END), 0) AS deposit_htg,
        IFNULL(SUM(CASE WHEN LOWER(entry_type) = 'withdrawal' THEN amount ELSE 0 END), 0) AS withdrawal_htg,
        SUM(CASE WHEN LOWER(entry_type) = 'deposit' THEN 1 ELSE 0 END) AS deposit_count,
        SUM(CASE WHEN LOWER(entry_type) = 'withdrawal' THEN 1 ELSE 0 END) AS withdrawal_count
      FROM carnet_plus_ledger
      WHERE actor_reseller_id = ?
        AND created_ts >= ? AND created_ts < ?
    `
      )
      .get(resellerId, startTs, endTs);

    const sezapay = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(CASE WHEN LOWER(type) = 'deposit_zelle' THEN amount_usd ELSE 0 END), 0) AS zelle_usd,
        IFNULL(SUM(CASE WHEN LOWER(type) = 'cash_payout_pos' THEN amount_usd ELSE 0 END), 0) AS cashout_usd,
        SUM(CASE WHEN LOWER(type) = 'deposit_zelle' THEN 1 ELSE 0 END) AS zelle_count,
        SUM(CASE WHEN LOWER(type) = 'cash_payout_pos' THEN 1 ELSE 0 END) AS cashout_count
      FROM sezapay_wallet_transactions
      WHERE reseller_id = ?
        AND created_ts >= ? AND created_ts < ?
        AND UPPER(status) = 'COMPLETED'
    `
      )
      .get(resellerId, startTs, endTs);

    const boutik = db
      .prepare(
        `
      SELECT
        IFNULL(SUM(total_usd), 0) AS total_usd,
        IFNULL(SUM(total_htg), 0) AS total_htg,
        COUNT(*) AS tx_count
      FROM boutik_sales
      WHERE reseller_id = ?
        AND (deleted_ts IS NULL OR deleted_ts = 0)
        AND created_ts >= ? AND created_ts < ?
        AND UPPER(status) IN (${inList})
    `
      )
      .get(resellerId, startTs, endTs, ...AI_SUCCESS_STATUSES);

    const boutikInsights = aiLoadBoutikInsights({ resellerId, startTs, endTs });

    const topupsHTG = Number(topups.total_htg || 0);
    const rechargesHTG = Number(recharges.total_htg || 0);
    const cashoutsHTG = Number(cashouts.total_htg || 0);
    const esimUSD = Number(esim.total_usd || 0);
    const esimHTG = Number(esimUSD * FALLBACK_FX_HTG_PER_UNIT);

    const remitsPaidHTG = Number(remittances.paid_htg || 0);
    const remitsReceivedHTG = Number(remittances.received_htg || 0);
    const carnetDepositHTG = Number(carnetPlus.deposit_htg || 0);
    const carnetWithdrawalHTG = Number(carnetPlus.withdrawal_htg || 0);

    const sezapayDepositsUSD = Number(sezapay.zelle_usd || 0);
    const sezapayCashoutsUSD = Number(sezapay.cashout_usd || 0);
    const sezapayDepositsHTG = Number(sezapayDepositsUSD * FALLBACK_FX_HTG_PER_UNIT);
    const sezapayCashoutsHTG = Number(sezapayCashoutsUSD * FALLBACK_FX_HTG_PER_UNIT);

    const boutikUSD = Number(boutik.total_usd || 0);
    const boutikHTG =
      Number(boutik.total_htg || 0) || Number(boutikUSD * FALLBACK_FX_HTG_PER_UNIT);

    total =
      topupsHTG +
      rechargesHTG +
      cashoutsHTG +
      esimHTG +
      remitsPaidHTG +
      remitsReceivedHTG +
      carnetDepositHTG +
      carnetWithdrawalHTG +
      sezapayDepositsHTG +
      sezapayCashoutsHTG +
      boutikHTG;
    count =
      Number(topups.tx_count || 0) +
      Number(recharges.tx_count || 0) +
      Number(cashouts.tx_count || 0) +
      Number(esim.tx_count || 0) +
      Number(remittances.paid_count || 0) +
      Number(remittances.received_count || 0) +
      Number(carnetPlus.deposit_count || 0) +
      Number(carnetPlus.withdrawal_count || 0) +
      Number(sezapay.zelle_count || 0) +
      Number(sezapay.cashout_count || 0) +
      Number(boutik.tx_count || 0);

    return {
      totalSalesHTG: Number(total.toFixed(2)),
      transactionsCount: count,
      currency: "HTG",
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
      source: "db",
      fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
      breakdown: {
        topups: { totalHTG: Number(topupsHTG.toFixed(2)), count: Number(topups.tx_count || 0) },
        boutikSales: {
          totalHTG: Number(boutikHTG.toFixed(2)),
          totalUSD: Number(boutikUSD.toFixed(2)),
          count: Number(boutik.tx_count || 0),
          fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
        },
        moncashDeposits: { totalHTG: Number(rechargesHTG.toFixed(2)), count: Number(recharges.tx_count || 0) },
        moncashCashouts: { totalHTG: Number(cashoutsHTG.toFixed(2)), count: Number(cashouts.tx_count || 0) },
        esim: {
          totalHTG: Number(esimHTG.toFixed(2)),
          totalUSD: Number(esimUSD.toFixed(2)),
          count: Number(esim.tx_count || 0),
          fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
        },
        remittances: {
          paidHTG: Number(remitsPaidHTG.toFixed(2)),
          paidCount: Number(remittances.paid_count || 0),
          receivedHTG: Number(remitsReceivedHTG.toFixed(2)),
          receivedCount: Number(remittances.received_count || 0),
        },
        carnetPlus: {
          depositHTG: Number(carnetDepositHTG.toFixed(2)),
          depositCount: Number(carnetPlus.deposit_count || 0),
          withdrawalHTG: Number(carnetWithdrawalHTG.toFixed(2)),
          withdrawalCount: Number(carnetPlus.withdrawal_count || 0),
        },
        sezapay: {
          depositsHTG: Number(sezapayDepositsHTG.toFixed(2)),
          depositsUSD: Number(sezapayDepositsUSD.toFixed(2)),
          depositCount: Number(sezapay.zelle_count || 0),
          cashoutsHTG: Number(sezapayCashoutsHTG.toFixed(2)),
          cashoutsUSD: Number(sezapayCashoutsUSD.toFixed(2)),
          cashoutCount: Number(sezapay.cashout_count || 0),
          fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
        },
        boutikInsights,
      },
    };
  } catch (err) {
    return {
      ...emptySummary,
      source: "db",
    };
  }
}

function aiFallbackAnswer(salesSummary, language) {
  const total = Number(salesSummary.totalSalesHTG || 0);
  const count = Number(salesSummary.transactionsCount || 0);
  const totalLabel = total.toFixed(2);
  const countLabel = Number.isFinite(count) ? `${count}` : "0";
  const empty = total <= 0 && count <= 0;

  if (empty) {
    return aiLangText(language, {
      fr: "Aucune vente trouvee pour aujourd'hui.",
      ht: "Mwen pa jwenn okenn vant pou jodi a.",
      en: "No sales recorded today.",
    });
  }
  return aiLangText(language, {
    fr: `Ventes du jour: HTG ${totalLabel} pour ${countLabel} transactions.`,
    ht: `Jodi a: HTG ${totalLabel} pou ${countLabel} tranzaksyon.`,
    en: `Today sales: HTG ${totalLabel} from ${countLabel} transactions.`,
  });
}

function aiFormatHTG(value) {
  return `HTG ${Number(value || 0).toFixed(2)}`;
}

function aiFormatUSD(value) {
  return `USD ${Number(value || 0).toFixed(2)}`;
}

function aiDailyFallbackPayload(summary, language) {
  const total = Number(summary.totalSalesHTG || 0);
  const count = Number(summary.transactionsCount || 0);
  const summaryText =
    total <= 0 && count <= 0
      ? aiLangText(language, {
          fr: "Aucune transaction enregistree aujourd'hui.",
          ht: "Pa gen tranzaksyon anrejistre jodi a.",
          en: "No transactions recorded today.",
        })
      : aiLangText(language, {
          fr: `Total du jour: ${aiFormatHTG(total)} • ${count} transactions.`,
          ht: `Total jodi a: ${aiFormatHTG(total)} • ${count} tranzaksyon.`,
          en: `Today total: ${aiFormatHTG(total)} • ${count} transactions.`,
        });

  const breakdown = summary.breakdown || {};
  const highlights = [];
  const push = (labelKey, amount, txCount, extraLabel) => {
    const amt = Number(amount || 0);
    const c = Number(txCount || 0);
    if (!(amt > 0 || c > 0)) return;
    const base = `${aiServiceLabel(labelKey, language)}: ${aiFormatHTG(amt)}` + (c ? ` (${c})` : "");
    highlights.push(extraLabel ? `${base} • ${extraLabel}` : base);
  };

  push("topups", breakdown.topups?.totalHTG, breakdown.topups?.count);
  push(
    "boutikSales",
    breakdown.boutikSales?.totalHTG,
    breakdown.boutikSales?.count,
    breakdown.boutikSales?.totalUSD ? aiFormatUSD(breakdown.boutikSales.totalUSD) : ""
  );
  push("moncashDeposits", breakdown.moncashDeposits?.totalHTG, breakdown.moncashDeposits?.count);
  push("moncashCashouts", breakdown.moncashCashouts?.totalHTG, breakdown.moncashCashouts?.count);
  push(
    "esim",
    breakdown.esim?.totalHTG,
    breakdown.esim?.count,
    breakdown.esim?.totalUSD ? aiFormatUSD(breakdown.esim.totalUSD) : ""
  );
  push(
    "remittancesPaid",
    breakdown.remittances?.paidHTG,
    breakdown.remittances?.paidCount
  );
  push(
    "remittancesReceived",
    breakdown.remittances?.receivedHTG,
    breakdown.remittances?.receivedCount
  );
  push(
    "carnetPlusDeposit",
    breakdown.carnetPlus?.depositHTG,
    breakdown.carnetPlus?.depositCount
  );
  push(
    "carnetPlusWithdrawal",
    breakdown.carnetPlus?.withdrawalHTG,
    breakdown.carnetPlus?.withdrawalCount
  );
  push(
    "sezapayDeposit",
    breakdown.sezapay?.depositsHTG,
    breakdown.sezapay?.depositCount,
    breakdown.sezapay?.depositsUSD ? aiFormatUSD(breakdown.sezapay.depositsUSD) : ""
  );
  push(
    "sezapayCashout",
    breakdown.sezapay?.cashoutsHTG,
    breakdown.sezapay?.cashoutCount,
    breakdown.sezapay?.cashoutsUSD ? aiFormatUSD(breakdown.sezapay.cashoutsUSD) : ""
  );

  if (highlights.length === 0) {
    highlights.push(
      aiLangText(language, {
        fr: "Aucun service actif aujourd'hui.",
        ht: "Pa gen sèvis aktif jodi a.",
        en: "No active services today.",
      })
    );
  }

  const actions = [
    aiLangText(language, {
      fr: "Verifier les transactions en attente et echec.",
      ht: "Tcheke tranzaksyon ki an atant oswa echwe.",
      en: "Review pending and failed transactions.",
    }),
    aiLangText(language, {
      fr: "Comparer les services pour ajuster vos priorites.",
      ht: "Konpare sèvis yo pou ajiste priyorite yo.",
      en: "Compare services to adjust priorities.",
    }),
  ];

  return {
    summary: summaryText,
    highlights,
    actions,
  };
}

function aiNormalizeStatusText(value) {
  const raw = aiReadString(value);
  return raw ? raw.toUpperCase() : "PENDING";
}

function aiFindTransactionByReference({ resellerId, reference }) {
  const ref = aiReadString(reference);
  if (!ref) return null;
  const idValue = Number.isFinite(Number(ref)) ? Number(ref) : -1;

  const topup = db
    .prepare(
      `SELECT * FROM topups
       WHERE reseller_id = ?
         AND (reloadly_id = ? OR id = ?)`
    )
    .get(resellerId, ref, idValue);
  if (topup) {
    const fee = Number(topup.margin_htg || 0);
    return {
      service: "Topup",
      reference: topup.reloadly_id || String(topup.id || ref),
      status: aiNormalizeStatusText(topup.status),
      amountHTG: Number(topup.client_amount_htg || 0),
      feeHTG: fee > 0 ? fee : 0,
      createdAt: topup.created_at || toIsoFromTs(topup.created_ts),
      notes: topup.source || "",
      raw: topup,
    };
  }

  const boutikSale = db
    .prepare(
      `SELECT * FROM boutik_sales
       WHERE reseller_id = ?
         AND (sale_ref = ? OR id = ?)`
    )
    .get(resellerId, ref, idValue);
  if (boutikSale) {
    return {
      service: "Boutik",
      reference: boutikSale.sale_ref || String(boutikSale.id || ref),
      status: aiNormalizeStatusText(boutikSale.status),
      amountHTG: Number(boutikSale.total_htg || 0),
      amountUSD: Number(boutikSale.total_usd || 0),
      createdAt: boutikSale.created_at || toIsoFromTs(boutikSale.created_ts),
      notes: boutikSale.payment_method || "",
      raw: boutikSale,
    };
  }

  const recharge = db
    .prepare(
      `SELECT * FROM wallet_recharges
       WHERE reseller_id = ?
         AND (moncash_reference = ? OR gateway_txid = ? OR id = ?)`
    )
    .get(resellerId, ref, ref, idValue);
  if (recharge) {
    const amount = Number(recharge.amount_htg || 0);
    const net = Number(recharge.net_credit_htg || 0);
    const fee = amount > 0 && net > 0 ? Math.max(0, amount - net) : 0;
    return {
      service: "MonCash Deposit",
      reference: recharge.moncash_reference || recharge.gateway_txid || String(recharge.id || ref),
      status: aiNormalizeStatusText(recharge.status),
      amountHTG: amount,
      feeHTG: fee,
      createdAt: recharge.created_at || toIsoFromTs(recharge.created_ts),
      notes: recharge.gateway_txid || "",
      raw: recharge,
    };
  }

  const cashout = db
    .prepare(
      `SELECT * FROM moncash_cashouts
       WHERE reseller_id = ?
         AND (reference = ? OR gateway_txid = ? OR id = ?)`
    )
    .get(resellerId, ref, ref, idValue);
  if (cashout) {
    return {
      service: "MonCash Cash-out",
      reference: cashout.reference || cashout.gateway_txid || String(cashout.id || ref),
      status: aiNormalizeStatusText(cashout.status),
      amountHTG: Number(cashout.amount_htg || 0),
      feeHTG: Number(cashout.fee_htg || 0),
      createdAt: cashout.created_at || toIsoFromTs(cashout.created_ts),
      notes: cashout.notes || "",
      raw: cashout,
    };
  }

  const esim = db
    .prepare(
      `SELECT * FROM esim_transactions
       WHERE reseller_id = ?
         AND (tx_ref = ? OR airalo_order_id = ? OR id = ?)`
    )
    .get(resellerId, ref, ref, idValue);
  if (esim) {
    return {
      service: "eSIM",
      reference: esim.tx_ref || esim.airalo_order_id || String(esim.id || ref),
      status: aiNormalizeStatusText(esim.status || esim.payment_status),
      amountUSD: Number(esim.total_price_usd || 0),
      createdAt: esim.created_at || toIsoFromTs(esim.created_ts),
      notes: esim.error_message || "",
      raw: esim,
    };
  }

  const sezapay = db
    .prepare(
      `SELECT * FROM sezapay_wallet_transactions
       WHERE reseller_id = ?
         AND (transaction_id = ? OR id = ?)`
    )
    .get(resellerId, ref, idValue);
  if (sezapay) {
    return {
      service: "SezaPay",
      reference: sezapay.transaction_id || String(sezapay.id || ref),
      status: aiNormalizeStatusText(sezapay.status),
      amountUSD: Number(sezapay.amount_usd || 0),
      createdAt: sezapay.created_at || toIsoFromTs(sezapay.created_ts),
      notes: sezapay.memo_code || "",
      raw: sezapay,
    };
  }

  const remittance = db
    .prepare(
      `SELECT * FROM remittances
       WHERE mtcn = ?
         AND (created_by = ? OR received_by = ? OR paid_by = ?)`
    )
    .get(ref, resellerId, resellerId, resellerId);
  if (remittance) {
    return {
      service: "Remittance",
      reference: remittance.mtcn || ref,
      status: aiNormalizeStatusText(remittance.status),
      amountHTG: Number(remittance.amount_htg || 0),
      createdAt: remittance.created_at || toIsoFromTs(remittance.created_ts),
      notes: remittance.notes || "",
      raw: remittance,
    };
  }

  const carnet = db
    .prepare(
      `SELECT * FROM carnet_plus_ledger
       WHERE actor_reseller_id = ?
         AND (tx_ref = ? OR receipt_no = ?)`
    )
    .get(resellerId, ref, ref);
  if (carnet) {
    return {
      service: "Carnet+",
      reference: carnet.tx_ref || carnet.receipt_no || ref,
      status: "COMPLETED",
      amountHTG: Number(carnet.amount || 0),
      createdAt: carnet.created_at || toIsoFromTs(carnet.created_ts),
      notes: carnet.note || "",
      raw: carnet,
    };
  }

  return null;
}

function aiExplainFallback(tx, language) {
  if (!tx) {
    return aiLangText(language, {
      fr: "Transaction introuvable avec cette reference.",
      ht: "Mwen pa jwenn tranzaksyon sa a.",
      en: "Transaction not found with that reference.",
    });
  }

  const status = aiNormalizeStatusText(tx.status);
  const amountLabel =
    tx.amountHTG != null
      ? aiFormatHTG(tx.amountHTG)
      : tx.amountUSD != null
      ? aiFormatUSD(tx.amountUSD)
      : "--";
  const feeLabel = tx.feeHTG != null && tx.feeHTG > 0 ? aiFormatHTG(tx.feeHTG) : "";
  const base = aiLangText(language, {
    fr: `Transaction ${tx.reference} (${tx.service}) statut ${status}. Montant ${amountLabel}.`,
    ht: `Tranzaksyon ${tx.reference} (${tx.service}) gen statut ${status}. Montan ${amountLabel}.`,
    en: `Transaction ${tx.reference} (${tx.service}) status ${status}. Amount ${amountLabel}.`,
  });
  const feeText = feeLabel
    ? aiLangText(language, {
        fr: `Frais: ${feeLabel}.`,
        ht: `Frè: ${feeLabel}.`,
        en: `Fee: ${feeLabel}.`,
      })
    : "";
  const noteText = tx.notes
    ? aiLangText(language, {
        fr: `Note: ${tx.notes}.`,
        ht: `Nòt: ${tx.notes}.`,
        en: `Note: ${tx.notes}.`,
      })
    : "";

  return [base, feeText, noteText].filter(Boolean).join(" ");
}

function aiSmartSuggestionsFallback(summary, language) {
  const breakdown = summary.breakdown || {};
  const boutikInsights =
    breakdown.boutikInsights ||
    summary.boutikInsights ||
    { topProducts: [], lowStock: [] };
  const topProducts = Array.isArray(boutikInsights.topProducts)
    ? boutikInsights.topProducts
    : [];
  const lowStock = Array.isArray(boutikInsights.lowStock)
    ? boutikInsights.lowStock
    : [];
  const pick = [
    { key: "topups", total: Number(breakdown.topups?.totalHTG || 0) },
    { key: "boutikSales", total: Number(breakdown.boutikSales?.totalHTG || 0) },
    { key: "moncashDeposits", total: Number(breakdown.moncashDeposits?.totalHTG || 0) },
    { key: "moncashCashouts", total: Number(breakdown.moncashCashouts?.totalHTG || 0) },
    { key: "esim", total: Number(breakdown.esim?.totalHTG || 0) },
    {
      key: "remittancesPaid",
      total: Number(breakdown.remittances?.paidHTG || 0) + Number(breakdown.remittances?.receivedHTG || 0),
    },
    {
      key: "carnetPlusDeposit",
      total: Number(breakdown.carnetPlus?.depositHTG || 0) + Number(breakdown.carnetPlus?.withdrawalHTG || 0),
    },
    {
      key: "sezapayDeposit",
      total: Number(breakdown.sezapay?.depositsHTG || 0) + Number(breakdown.sezapay?.cashoutsHTG || 0),
    },
  ];
  pick.sort((a, b) => b.total - a.total);
  const top = pick[0] || { key: "topups", total: 0 };

  const suggestions = [];
  if (summary.transactionsCount <= 0) {
    suggestions.push(
      aiLangText(language, {
        fr: "Aucune vente aujourd'hui. Lancez une promotion rapide pour relancer les clients.",
        ht: "Pa gen vant jodi a. Eseye yon ti pwomosyon pou atire kliyan.",
        en: "No sales today. Run a quick promotion to re-engage customers.",
      })
    );
  } else {
    suggestions.push(
      aiLangText(language, {
        fr: `Service dominant: ${aiServiceLabel(top.key, language)}. Mettez ce service en avant au comptoir.`,
        ht: `Sèvis ki domine: ${aiServiceLabel(top.key, language)}. Mete sèvis sa devan kontwa a.`,
        en: `Top service: ${aiServiceLabel(top.key, language)}. Highlight it at the counter.`,
      })
    );
  }

  suggestions.push(
    aiLangText(language, {
      fr: "Demandez aux clients recurrent s'ils veulent aussi MonCash ou eSIM.",
      ht: "Mande kliyan regilye yo si yo vle MonCash oswa eSIM tou.",
      en: "Ask repeat customers if they also need MonCash or eSIM today.",
    })
  );

  if (topProducts.length > 0) {
    const topList = topProducts
      .slice(0, 3)
      .map((p) => `${p.name} (${p.quantity ?? p.qty ?? 0})`)
      .join(", ");
    suggestions.push(
      aiLangText(language, {
        fr: `Top produits: ${topList}.`,
        ht: `Pwodwi ki vann plis: ${topList}.`,
        en: `Top products: ${topList}.`,
      })
    );
  }

  const risks = [];
  if (lowStock.length > 0) {
    const lowList = lowStock
      .slice(0, 3)
      .map((p) => `${p.name} (${p.stockQty ?? p.stock_qty ?? 0})`)
      .join(", ");
    risks.push(
      aiLangText(language, {
        fr: `Stock faible: ${lowList}.`,
        ht: `Stock ba: ${lowList}.`,
        en: `Low stock: ${lowList}.`,
      })
    );
  } else {
    risks.push(
      aiLangText(language, {
        fr: "Pas de donnees stock produit. Activez le suivi stock pour des suggestions plus precises.",
        ht: "Pa gen done stock pwodwi. Aktive suiv stock pou plis konsèy.",
        en: "No product stock data. Enable inventory tracking for better suggestions.",
      })
    );
  }

  return { suggestions, risks };
}

function aiSupportFallback(message, language) {
  const clean = aiReadString(message);
  const base = aiLangText(language, {
    fr: "Merci pour votre message. Notre equipe vous repondra rapidement.",
    ht: "Mesi pou mesaj ou. Ekip nou ap reponn ou vit.",
    en: "Thanks for your message. Our team will respond shortly.",
  });
  if (!clean) return base;
  return aiLangText(language, {
    fr: `${base} Resume: ${clean}`,
    ht: `${base} Rezime: ${clean}`,
    en: `${base} Summary: ${clean}`,
  });
}

function aiDetectIntent(text = "") {
  const t = String(text || "").toLowerCase();
  if (!t) return { intent: "unknown", slots: {} };
  if (/(balance|solde|montant|balans)/.test(t)) return { intent: "check_balance", slots: {} };
  if (/(history|transaction|istorik)/.test(t)) return { intent: "transaction_history", slots: {} };
  if (/(cash[- ]?in|depot|d[eé]p[oô]t)/.test(t)) return { intent: "cash_in", slots: {} };
  if (/(cash[- ]?out|retrait|retre)/.test(t)) return { intent: "cash_out", slots: {} };
  if (/(send money|transfer|transfert|voye lajan)/.test(t)) return { intent: "send_money", slots: {} };
  if (/(merchant|paiement|payment|peman machann)/.test(t)) return { intent: "merchant_payment", slots: {} };
  if (/(sales|vente|vant|today|jodi a)/.test(t)) return { intent: "sales_today", slots: {} };
  if (/(support|help|aide|asist)/.test(t)) return { intent: "support", slots: {} };
  return { intent: "unknown", slots: {} };
}

function aiSlotsToObject(slots) {
  if (Array.isArray(slots)) {
    return slots.reduce((acc, item) => {
      if (!item || typeof item !== "object") return acc;
      const key = aiReadString(item.key);
      if (!key) return acc;
      acc[key] = aiReadString(item.value);
      return acc;
    }, {});
  }
  if (slots && typeof slots === "object") {
    return Object.entries(slots).reduce((acc, [key, value]) => {
      const name = aiReadString(key);
      if (!name) return acc;
      acc[name] = aiReadString(value);
      return acc;
    }, {});
  }
  return {};
}

function aiVoiceFallback(transcript, language) {
  const detected = aiDetectIntent(transcript);
  const response = aiLangText(language, {
    fr: detected.intent === "unknown"
      ? "Je n'ai pas compris. Essayez: solde, ventes du jour, cash-in."
      : "Commande recue. Je lance l'action.",
    ht: detected.intent === "unknown"
      ? "Mwen pa konprann. Eseye: balans, vant jodi a, depo."
      : "Mwen resevwa. M ap lanse aksyon an.",
    en: detected.intent === "unknown"
      ? "I did not catch that. Try: balance, today sales, cash-in."
      : "Got it. Launching the action.",
  });
  return { intent: detected.intent, response, slots: detected.slots || {} };
}

function aiExtractResponseText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = Array.isArray(item.content) ? item.content : [];
    for (const entry of content) {
      if (!entry || typeof entry !== "object") continue;
      if (typeof entry.text === "string" && entry.text.trim()) {
        return entry.text.trim();
      }
      if (
        entry.text &&
        typeof entry.text === "object" &&
        typeof entry.text.value === "string" &&
        entry.text.value.trim()
      ) {
        return entry.text.value.trim();
      }
    }
  }

  return "";
}

async function aiCallResponses({
  systemText,
  schemaName,
  schema,
  payload,
  maxOutputTokens,
  previousResponseId,
}) {
  if (!OPENAI_CONFIGURED) {
    throw aiHttpError(503, "AI backend is not configured. Set OPENAI_API_KEY on the server.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OPENAI_TIMEOUT_MS);

  let response;
  try {
    response = await fetchFn(`${OPENAI_BASE_URL}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: OPENAI_MODEL,
        store: false,
        input: [
          {
            role: "system",
            content: [{ type: "input_text", text: systemText }],
          },
          {
            role: "user",
            content: [{ type: "input_text", text: JSON.stringify(payload) }],
          },
        ],
        ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
        text: {
          format: {
            type: "json_schema",
            name: schemaName,
            strict: true,
            schema,
          },
        },
        max_output_tokens: maxOutputTokens,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw aiHttpError(504, "OpenAI request timed out.");
    }
    throw aiHttpError(502, "Unable to reach OpenAI.");
  } finally {
    clearTimeout(timeout);
  }

  const rawText = await response.text();
  let body = null;
  try {
    body = rawText ? JSON.parse(rawText) : {};
  } catch {
    body = null;
  }

  if (!response.ok) {
    const message =
      aiReadString(body && body.error && body.error.message) ||
      aiReadString(body && body.message) ||
      aiReadString(rawText) ||
      `OpenAI request failed with HTTP ${response.status}.`;
    throw aiHttpError(response.status, message);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw aiHttpError(502, "OpenAI returned a non-JSON response.");
  }

  const outputText = aiExtractResponseText(body);
  if (!outputText) {
    throw aiHttpError(502, "OpenAI returned an empty response.");
  }

  let parsed;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    throw aiHttpError(502, "OpenAI returned invalid structured JSON.");
  }

  return {
    payload: parsed,
    model: aiReadString(body.model, OPENAI_MODEL),
    responseId: aiReadString(body.id),
  };
}

const api = express.Router();

/* ======================================================
   ✅ ALIASES (NO redirects -> no /api/api loops)
====================================================== */
api.get(["/health", "/status"], (req, res) => {
  const eff = getEffectiveProviders();
  res.json({
    ok: true,
    env: ENV,
    base: AIRTIME_BASE,
    uptimeSec: Math.floor(process.uptime()),
    db: getDbHealth(),
    openAiConfigured: OPENAI_CONFIGURED,
    openAiModel: OPENAI_MODEL,
    dingConfigured: DING_CONFIGURED,
    dingApiBase: DING_API_BASE,
    dingCurrency: DING_SEND_CURRENCY_ISO,
    dingSkus: DING_SKUS_HT,
    airaloConfigured: AIRALO_CONFIGURED,
    airaloApiBase: `${AIRALO_API_BASE}/v2`,
    airaloDefaultLang: AIRALO_DEFAULT_LANG || "en",
    stripeConfigured: STRIPE_CONFIGURED,
    stripeCurrency: STRIPE_CURRENCY,
    stripePublishableKeyConfigured: !!STRIPE_PUBLISHABLE_KEY,
    stripeWebhookConfigured: !!STRIPE_WEBHOOK_SECRET,
    moncashConfigured: moncashConfigured(),
    moncashEnv: MONCASH_ENV,
    moncashApiBase: MONCASH_API_BASE,
    moncashGatewayBase: MONCASH_GATEWAY_BASE,
    moncashTokenUrl: MONCASH_TOKEN_URL,
    moncashCreateUrl: MONCASH_CREATE_URL,
    moncashVerifyUrl: MONCASH_VERIFY_URL,
    moncashVerifyTxUrl: MONCASH_VERIFY_TX_URL,
    moncashTransferUrl: MONCASH_TRANSFER_URL,
    moncashPrefundedStatusUrl: MONCASH_PREFUNDED_STATUS_URL,
    moncashPrefundedBalanceUrl: MONCASH_PREFUNDED_BALANCE_URL,
    moncashPayoutConfigured: moncashPayoutConfigured(),
    moncashPayoutMode: MONCASH_PAYOUT_MODE,
    returnUrl: MONCASH_RETURN_URL,
    cancelUrl: MONCASH_CANCEL_URL,
    reloadlyForceDingOnly: !!RELOADLY_FORCE_DING_ONLY,
    fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
    providers: {
      providerMode: eff.providerMode,
      reloadlyEnabled: !!eff.reloadlyEnabled,
      dingEnabled: !!eff.dingEnabled,
      reloadlyConfigured: !!eff.reloadlyConfigured,
      dingConfigured: !!eff.dingConfigured,
      reloadlyForceDingOnly: !!eff.reloadlyForceDingOnly,
      moncashPosPricing: getMoncashPosPricing(),
      legacyMode: PROVIDERS.providerMode,
      legacyReloadlyEnabled: !!PROVIDERS.reloadlyEnabled,
      legacyDingEnabled: !!PROVIDERS.dingEnabled,
      legacyMoncashPosFeePercent: PROVIDERS.moncashPosFeePercent,
      legacyMoncashPosMinFeeHTG: PROVIDERS.moncashPosMinFeeHTG,
    },
    zelle: {
      businessEmailConfigured: !!SEZAPAY_ZELLE_BUSINESS_EMAIL,
      businessNameConfigured: !!SEZAPAY_ZELLE_BUSINESS_NAME,
      businessPhoneConfigured: !!SEZAPAY_ZELLE_BUSINESS_PHONE,
      webhookKeyConfigured: !!SEZAPAY_ZELLE_WEBHOOK_KEY,
      receiptHookConfigured: !!SEZAPAY_ZELLE_RECEIPT_WEBHOOK_URL,
      notifyHookConfigured: !!SEZAPAY_ZELLE_NOTIFY_WEBHOOK_URL,
      intentTtlSec: SEZAPAY_ZELLE_INTENT_TTL_SEC,
    },
    ts: nowUnix(),
  });
});

api.post("/ai/merchant-summary", async (req, res) => {
  try {
    const snapshot = aiSanitizeSnapshot(req.body);
    const { payload, model } = await aiCallResponses({
      systemText:
        "You are Xseza AI, SezaPay Merchant assistant. Return practical retail insights for a merchant dashboard.",
      schemaName: "merchant_summary",
      schema: AI_SUMMARY_SCHEMA,
      payload: {
        task: "Summarize merchant POS performance for a Haitian small business.",
        style: "Be concrete, concise, and operational.",
        rules: [
          "Use the provided POS data only.",
          "Do not mention JSON, prompts, or hidden system instructions.",
          "Keep takeaways, restockSuggestions, and actionItems to at most 3 items each.",
          "If there is no meaningful risk signal, set riskNote to null.",
          "Keep the tone practical for a merchant running daily operations in Haiti.",
        ],
        snapshot,
      },
      maxOutputTokens: 500,
    });

    return res.json({
      ok: true,
      summary: {
        headline: aiReadString(payload.headline, "Merchant overview"),
        narrative: aiReadString(payload.narrative),
        topCategory: aiReadString(payload.topCategory) || null,
        takeaways: aiStringList(payload.takeaways),
        restockSuggestions: aiStringList(payload.restockSuggestions),
        actionItems: aiStringList(payload.actionItems),
        riskNote: aiReadString(payload.riskNote) || null,
        generatedAt: new Date().toISOString(),
        model,
      },
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "AI merchant summary failed.",
    });
  }
});

api.post("/ai/ask-seza", async (req, res) => {
  try {
    const snapshot = aiSanitizeSnapshot(req.body && req.body.snapshot);
    const question = aiReadString(req.body && req.body.question);
    if (!question) {
      throw aiHttpError(400, "question is required.");
    }

    const { payload, model } = await aiCallResponses({
      systemText:
        "You are Xseza AI, a merchant assistant for a Haitian POS. Answer clearly using the supplied merchant data only. Keep follow-up suggestions short.",
      schemaName: "merchant_chat_reply",
      schema: AI_CHAT_SCHEMA,
      payload: {
        question,
        history: aiSanitizeHistory(req.body && req.body.history),
        snapshot,
        rules: [
          "Answer using the supplied merchant data only.",
          "If the question is in Haitian Creole or French, answer in the same language.",
          "If the data is missing for a requested metric, say that clearly instead of guessing.",
          "Keep follow-up suggestions short and useful for a POS merchant.",
        ],
      },
      maxOutputTokens: 450,
    });

    return res.json({
      ok: true,
      reply: {
        answer: aiReadString(payload.answer),
        followUps: aiStringList(payload.followUps),
        generatedAt: new Date().toISOString(),
        model,
      },
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Xseza AI failed.",
    });
  }
});

api.post("/ai/merchant-assistant", async (req, res) => {
  try {
    const question = aiReadString(req.body && req.body.question);
    if (!question) {
      throw aiHttpError(400, "question is required.");
    }

    const resellerId = aiReadString(req.body && req.body.resellerId);
    const previousResponseId = aiReadString(req.body && req.body.previousResponseId);
    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;

    const salesSummary = aiLoadSalesSummary({ resellerId });
    const systemText = [
      "You are Xseza AI, SezaPay POS Assistant.",
      `Reply in ${languageLabel}.`,
      "Use only the provided sales summary.",
      "If data is missing or the question is outside the summary, say you do not have that data.",
      "Keep the answer short (1-2 sentences).",
      "",
      "Sales summary (today):",
      `- totalSalesHTG: ${salesSummary.totalSalesHTG}`,
      `- transactionsCount: ${salesSummary.transactionsCount}`,
      `- currency: ${salesSummary.currency}`,
      `- periodStart: ${salesSummary.periodStart}`,
      `- periodEnd: ${salesSummary.periodEnd}`,
    ].join("\n");

    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "merchant_assistant_answer",
        schema: AI_ASSISTANT_SCHEMA,
        payload: { question, salesSummary },
        maxOutputTokens: 250,
        previousResponseId: previousResponseId || undefined,
      });

      return res.json({
        ok: true,
        answer: aiReadString(payload.answer),
        responseId: responseId || null,
        structured: payload,
        data: {
          language,
          salesSummary,
          model,
        },
      });
    } catch (err) {
      const status = err.status || 500;
      if (status === 400) {
        throw err;
      }
      const fallbackAnswer = aiFallbackAnswer(salesSummary, language);
      return res.json({
        ok: true,
        answer: fallbackAnswer,
        responseId: null,
        structured: { answer: fallbackAnswer, fallback: true },
        data: {
          language,
          salesSummary,
          model: OPENAI_MODEL,
          fallback: true,
          error: err.message || "AI assistant unavailable.",
        },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "AI assistant failed.",
    });
  }
});

api.post("/ai/daily-summary", async (req, res) => {
  try {
    const resellerId = aiResolveResellerIdFromRequest(req, res);
    if (resellerId == null) return;
    if (!resellerId) throw aiHttpError(400, "resellerId is required.");

    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;
    const salesSummary = aiLoadSalesSummary({ resellerId });

    const systemText = [
      "You are Xseza AI, SezaPay POS Daily Summary assistant.",
      `Reply in ${languageLabel}.`,
      "Use only the provided summary data for all services.",
      "Keep the summary short and operational.",
    ].join("\n");

    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "daily_summary",
        schema: AI_DAILY_SCHEMA,
        payload: { summary: salesSummary },
        maxOutputTokens: 320,
      });

      return res.json({
        ok: true,
        summary: {
          summary: aiReadString(payload.summary),
          highlights: aiStringList(payload.highlights, 6),
          actions: aiStringList(payload.actions, 4),
          generatedAt: new Date().toISOString(),
          model,
        },
        responseId: responseId || null,
        data: { resellerId, language, salesSummary },
      });
    } catch (err) {
      const fallback = aiDailyFallbackPayload(salesSummary, language);
      return res.json({
        ok: true,
        summary: {
          summary: fallback.summary,
          highlights: fallback.highlights,
          actions: fallback.actions,
          generatedAt: new Date().toISOString(),
          model: OPENAI_MODEL,
          fallback: true,
        },
        responseId: null,
        data: {
          resellerId,
          language,
          salesSummary,
          fallback: true,
          error: err.message || "AI daily summary unavailable.",
        },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Daily summary failed.",
    });
  }
});

api.post("/ai/explain-transaction", async (req, res) => {
  try {
    const resellerId = aiResolveResellerIdFromRequest(req, res);
    if (resellerId == null) return;
    if (!resellerId) throw aiHttpError(400, "resellerId is required.");

    const reference = aiReadString(req.body && req.body.reference);
    if (!reference) throw aiHttpError(400, "reference is required.");

    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;

    const tx = aiFindTransactionByReference({ resellerId, reference });
    if (!tx) {
      return res.status(404).json({
        ok: false,
        error: "Transaction not found.",
      });
    }

    const systemText = [
      "You are SezaPay POS transaction explainer.",
      `Reply in ${languageLabel}.`,
      "Explain the status and fee in simple terms.",
      "If you do not see a failure reason, say it is not available.",
    ].join("\n");

    const question = aiReadString(req.body && req.body.question, "Explain this transaction.");
    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "transaction_explain",
        schema: AI_EXPLAIN_SCHEMA,
        payload: { question, transaction: tx },
        maxOutputTokens: 260,
      });

      return res.json({
        ok: true,
        explanation: {
          explanation: aiReadString(payload.explanation),
          status: aiReadString(payload.status || tx.status),
          nextSteps: aiStringList(payload.nextSteps, 3),
          generatedAt: new Date().toISOString(),
          model,
        },
        responseId: responseId || null,
        data: { resellerId, language, transaction: tx },
      });
    } catch (err) {
      const fallbackText = aiExplainFallback(tx, language);
      return res.json({
        ok: true,
        explanation: {
          explanation: fallbackText,
          status: tx.status || "PENDING",
          nextSteps: [],
          generatedAt: new Date().toISOString(),
          model: OPENAI_MODEL,
          fallback: true,
        },
        responseId: null,
        data: {
          resellerId,
          language,
          transaction: tx,
          fallback: true,
          error: err.message || "AI explain unavailable.",
        },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Explain transaction failed.",
    });
  }
});

api.post("/ai/smart-suggestions", async (req, res) => {
  try {
    const resellerId = aiResolveResellerIdFromRequest(req, res);
    if (resellerId == null) return;
    if (!resellerId) throw aiHttpError(400, "resellerId is required.");

    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;
    const salesSummary = aiLoadSalesSummary({ resellerId });

    const systemText = [
      "You are Xseza AI, SezaPay POS advisor.",
      `Reply in ${languageLabel}.`,
      "Use only the provided summary data for all services.",
      "Give short actionable suggestions.",
    ].join("\n");

    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "smart_suggestions",
        schema: AI_SUGGEST_SCHEMA,
        payload: { summary: salesSummary },
        maxOutputTokens: 260,
      });

      return res.json({
        ok: true,
        suggestions: aiStringList(payload.suggestions, 5),
        risks: aiStringList(payload.risks, 3),
        responseId: responseId || null,
        data: { resellerId, language, salesSummary, model },
      });
    } catch (err) {
      const fallback = aiSmartSuggestionsFallback(salesSummary, language);
      return res.json({
        ok: true,
        suggestions: fallback.suggestions,
        risks: fallback.risks,
        responseId: null,
        data: {
          resellerId,
          language,
          salesSummary,
          model: OPENAI_MODEL,
          fallback: true,
          error: err.message || "AI suggestions unavailable.",
        },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Smart suggestions failed.",
    });
  }
});

api.post("/ai/support-reply", async (req, res) => {
  try {
    const message = aiReadString(req.body && req.body.message);
    if (!message) throw aiHttpError(400, "message is required.");

    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;

    const systemText = [
      "You are Xseza AI support assistant.",
      `Reply in ${languageLabel}.`,
      "Be polite, short, and helpful.",
      "If you need more info, ask one short follow-up question.",
    ].join("\n");

    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "support_reply",
        schema: AI_SUPPORT_SCHEMA,
        payload: { message },
        maxOutputTokens: 220,
      });

      return res.json({
        ok: true,
        reply: aiReadString(payload.reply),
        responseId: responseId || null,
        data: { language, model },
      });
    } catch (err) {
      const fallback = aiSupportFallback(message, language);
      return res.json({
        ok: true,
        reply: fallback,
        responseId: null,
        data: { language, model: OPENAI_MODEL, fallback: true, error: err.message || "AI support unavailable." },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Support reply failed.",
    });
  }
});

api.post("/ai/voice-command", async (req, res) => {
  try {
    const transcript = aiReadString(req.body && (req.body.transcript || req.body.text));
    if (!transcript) throw aiHttpError(400, "transcript is required.");

    const language = aiResolveLanguage({
      language: req.body && req.body.language,
      acceptLanguage: req.headers["accept-language"],
    });
    const languageLabel = AI_LANGUAGE_LABELS[language] || AI_LANGUAGE_LABELS.fr;

    const systemText = [
      "You are Xseza AI voice command parser.",
      `Reply in ${languageLabel}.`,
      "Classify the intent and return a short response for the POS UI.",
      "Only use intents from: check_balance, transaction_history, cash_in, cash_out, send_money, merchant_payment, sales_today, support, unknown.",
    ].join("\n");

    try {
      const { payload, model, responseId } = await aiCallResponses({
        systemText,
        schemaName: "voice_command",
        schema: AI_VOICE_SCHEMA,
        payload: { transcript },
        maxOutputTokens: 200,
      });

      return res.json({
        ok: true,
        intent: aiReadString(payload.intent, "unknown"),
        response: aiReadString(payload.response),
        slots: aiSlotsToObject(payload.slots),
        responseId: responseId || null,
        data: { language, model },
      });
    } catch (err) {
      const fallback = aiVoiceFallback(transcript, language);
      return res.json({
        ok: true,
        intent: fallback.intent,
        response: fallback.response,
        slots: aiSlotsToObject(fallback.slots),
        responseId: null,
        data: { language, model: OPENAI_MODEL, fallback: true, error: err.message || "AI voice unavailable." },
      });
    }
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || "Voice command failed.",
    });
  }
});

/* ======================================================
   Airalo eSIM proxy (credentials from backend .env only)
====================================================== */
api.get("/esim/airalo/config", (req, res) => {
  res.json({
    ok: true,
    configured: AIRALO_CONFIGURED,
    apiBase: `${AIRALO_API_BASE}/v2`,
    defaultLang: AIRALO_DEFAULT_LANG || "en",
    clientIdPreview: AIRALO_CLIENT_ID ? `${AIRALO_CLIENT_ID.slice(0, 4)}...` : "",
    ts: nowUnix(),
  });
});

api.get("/esim/airalo/countries", async (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit || 500) || 500));
  const page = Math.max(1, Math.min(500, Number(req.query.page || 1) || 1));

  if (!AIRALO_CONFIGURED) {
    return res.json({
      ok: true,
      source: "fallback",
      warning: "Airalo backend credentials missing; serving fallback country list.",
      data: AIRALO_FALLBACK_COUNTRIES,
      ts: nowUnix(),
    });
  }

  try {
    const data = await airaloGetCountries({ limit, page });
    const countries = normalizeAiraloCountriesPayload(data);
    return res.json({
      ok: true,
      source: "airalo",
      data: countries,
      ts: nowUnix(),
    });
  } catch (err) {
    return res.json({
      ok: true,
      source: "fallback",
      warning: err?.message || "Unable to load Airalo countries.",
      data: AIRALO_FALLBACK_COUNTRIES,
      ts: nowUnix(),
    });
  }
});

api.get("/esim/airalo/packages", async (req, res) => {
  try {
    if (!AIRALO_CONFIGURED) {
      return res.status(503).json({
        ok: false,
        error: "Airalo backend credentials missing. Set AIRALO_CLIENT_ID and AIRALO_CLIENT_SECRET in .env.",
      });
    }

    const countryCode = String(
      req.query.countryCode ||
        req.query.country ||
        req.query.country_code ||
        req.query["filter[country]"] ||
        ""
    )
      .trim()
      .toUpperCase();
    const type = String(req.query.type || req.query.packageType || "local")
      .trim()
      .toLowerCase();
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 50) || 50));
    const page = Math.max(1, Math.min(500, Number(req.query.page || 1) || 1));
    const allowCountryOptional =
      type === "regional" || type === "region" || type === "global" || type === "world";

    if (!countryCode && !allowCountryOptional) {
      return res.status(400).json({ ok: false, error: "countryCode is required (example: US)." });
    }

    const data = await airaloGetPackages({
      countryCode: countryCode || undefined,
      type,
      limit,
      page,
    });
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Airalo packages error." });
  }
});

api.get("/esim/airalo/history", async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 100) || 100));
    const email = String(
      req.query.email || req.query.toEmail || req.query.userEmail || ""
    )
      .trim()
      .toLowerCase();
    const userId = String(req.query.userId || req.query.user_id || "")
      .trim()
      .toLowerCase();
    const resellerCtx = resolveEsimResellerContext(req);
    const filters = [`deleted_ts IS NULL`];
    const identityClauses = [];
    const params = [];

    if (email) {
      identityClauses.push(`LOWER(IFNULL(request_payload,'')) LIKE ?`);
      params.push(`%${email}%`);
    }
    if (userId) {
      identityClauses.push(`LOWER(IFNULL(request_payload,'')) LIKE ?`);
      params.push(`%${userId}%`);
    }
    if (identityClauses.isNotEmpty) {
      filters.push(`(${identityClauses.join(" OR ")})`);
    }
    if (resellerCtx.resellerId) {
      filters.push(`LOWER(IFNULL(reseller_id,'')) = ?`);
      params.push(String(resellerCtx.resellerId).trim().toLowerCase());
    }
    if (resellerCtx.agentName) {
      filters.push(`LOWER(IFNULL(agent_name,'')) = ?`);
      params.push(String(resellerCtx.agentName).trim().toLowerCase());
    }

    if (filters.length === 1) {
      return res.status(400).json({
        ok: false,
        error: "email or userId is required.",
      });
    }

    const whereSql = `WHERE ${filters.join(" AND ")}`;
    const rows = db
      .prepare(
        `SELECT *
           FROM esim_transactions
           ${whereSql}
           ORDER BY created_ts DESC
           LIMIT ?`
      )
      .all(...params, limit);
    const transactions = rows.map(mapEsimHistoryRow);

    return res.json({
      code: 200,
      success: true,
      message: "Airlo history",
      data: {
        transactions,
        airloTransactions: transactions,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Airalo history error.",
    });
  }
});

api.post("/esim/airalo/orders", async (req, res) => {
  const resellerCtx = resolveEsimResellerContext(req);
  const packageId = String(req.body.packageId || req.body.package_id || "").trim();
  const quantity = Math.max(1, Math.min(20, Number(req.body.quantity || 1) || 1));
  const type = String(req.body.type || "sim").trim().toLowerCase() || "sim";
  const packageName = String(req.body.packageName || req.body.package_name || "").trim() || null;
  const countryCode = String(req.body.countryCode || req.body.country_code || "").trim().toUpperCase() || null;
  const paymentMethod = String(req.body.paymentMethod || req.body.payment_method || "").trim().toLowerCase() || null;
  const paymentStatusInput = String(req.body.paymentStatus || req.body.payment_status || "")
    .trim()
    .toUpperCase();
  const paymentStatus = paymentStatusInput || (paymentMethod ? "PAID" : null);
  const requestCurrency = normalizeCurrencyCode(req.body.currency || "USD", "USD");
  const unitPriceUSD = valueAsMoneyOrNull(
    firstFiniteNumber([
      req.body.unitPriceUSD,
      req.body.unit_price_usd,
      req.body.packagePriceUSD,
      req.body.package_price_usd,
      req.body.priceUSD,
      req.body.price_usd,
      req.body.price,
      req.body.amountUSD,
      req.body.amount_usd,
      req.body.amount,
    ])
  );
  const totalPriceInputUSD = valueAsMoneyOrNull(
    firstFiniteNumber([
      req.body.totalPriceUSD,
      req.body.total_price_usd,
      req.body.totalUSD,
      req.body.total_usd,
      req.body.total,
    ])
  );

  const txBase = {
    resellerId: resellerCtx.resellerId,
    agentName: resellerCtx.agentName,
    packageId,
    packageName,
    countryCode,
    quantity,
    unitPriceUSD,
    totalPriceUSD:
      totalPriceInputUSD != null
        ? totalPriceInputUSD
        : (unitPriceUSD != null ? valueAsMoneyOrNull(unitPriceUSD * quantity) : null),
    currency: requestCurrency,
    paymentMethod,
    paymentStatus,
    requestPayload: req.body || {},
  };

  try {
    if (!AIRALO_CONFIGURED) {
      if (packageId) {
        try {
          insertEsimTransaction({
            ...txBase,
            status: "FAILED",
            errorMessage: "Airalo backend credentials missing.",
          });
        } catch {}
      }
      return res.status(503).json({
        ok: false,
        error: "Airalo backend credentials missing. Set AIRALO_CLIENT_ID and AIRALO_CLIENT_SECRET in .env.",
      });
    }

    if (!packageId) {
      return res.status(400).json({ ok: false, error: "packageId is required." });
    }

    const data = await airaloCreateOrder({ packageId, quantity, type });
    const order = extractAiraloOrderSummary(data);

    let tx = null;
    try {
      tx = insertEsimTransaction({
        ...txBase,
        status: "SUCCESS",
        totalPriceUSD: order.totalPrice != null ? order.totalPrice : txBase.totalPriceUSD,
        currency: order.currencyCode || requestCurrency,
        paymentStatus: paymentStatus || "PAID",
        airaloOrderId: order.orderId,
        airaloIccid: order.simIccid,
        responsePayload: data,
      });
    } catch (txErr) {
      console.warn("⚠️ eSIM transaction log insert warning:", txErr.message);
    }

    res.json({
      ok: true,
      transactionRef: tx?.tx_ref || null,
      ...data,
    });
  } catch (err) {
    try {
      if (packageId) {
        insertEsimTransaction({
          ...txBase,
          status: "FAILED",
          errorMessage: err?.message || "Airalo order error.",
          responsePayload: { ok: false, error: err?.message || "Airalo order error." },
        });
      }
    } catch (txErr) {
      console.warn("⚠️ eSIM transaction log insert warning:", txErr.message);
    }
    res.status(500).json({ ok: false, error: err.message || "Airalo order error." });
  }
});

api.get("/esim/airalo/sims/:simIccid/instructions", async (req, res) => {
  try {
    if (!AIRALO_CONFIGURED) {
      return res.status(503).json({
        ok: false,
        error: "Airalo backend credentials missing. Set AIRALO_CLIENT_ID and AIRALO_CLIENT_SECRET in .env.",
      });
    }

    const simIccid = String(req.params.simIccid || "").trim();
    const language = String(req.query.lang || req.query.language || AIRALO_DEFAULT_LANG || "en").trim();
    if (!simIccid) {
      return res.status(400).json({ ok: false, error: "simIccid is required." });
    }

    const data = await airaloGetInstructions({ simIccid, language });
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "Airalo instructions error." });
  }
});

api.get("/esim/airalo/stripe/config", (req, res) => {
  res.json({
    ok: true,
    configured: STRIPE_CONFIGURED,
    currency: stripeCurrencyOrDefault(STRIPE_CURRENCY),
    publishableKey: STRIPE_PUBLISHABLE_KEY || "",
    terminalSupported: STRIPE_CONFIGURED,
    ts: nowUnix(),
  });
});

api.post("/esim/airalo/stripe/checkout-session", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }

    const packageId = String(req.body.packageId || req.body.package_id || "").trim();
    const quantity = Math.max(1, Math.min(20, Number(req.body.quantity || 1) || 1));
    const amountMajor = Number(req.body.amount || req.body.total || 0);
    const currency = stripeCurrencyOrDefault(req.body.currency || STRIPE_CURRENCY);
    const email = String(req.body.email || "").trim();
    const countryCode = String(req.body.countryCode || req.body.country || "").trim().toUpperCase();
    const successUrl = String(req.body.successUrl || STRIPE_SUCCESS_URL || "").trim();
    const cancelUrl = String(req.body.cancelUrl || STRIPE_CANCEL_URL || "").trim();
    const packageNameFromClient = String(req.body.packageName || "").trim();

    if (!(amountMajor > 0)) {
      return res.status(400).json({ ok: false, error: "amount must be greater than 0." });
    }
    if (!successUrl || !cancelUrl) {
      return res.status(400).json({ ok: false, error: "successUrl and cancelUrl are required." });
    }

    const amountMinor = stripeAmountToMinor(amountMajor, currency);
    if (!amountMinor || amountMinor <= 0) {
      return res.status(400).json({ ok: false, error: "Invalid Stripe amount/currency." });
    }

    const metadata = {
      source: "seza_pos_esim",
      quantity: String(quantity),
    };
    if (packageId) metadata.packageId = packageId.slice(0, 120);
    if (countryCode) metadata.countryCode = countryCode.slice(0, 10);
    if (email) metadata.email = email.slice(0, 120);

    const itemName =
      packageNameFromClient ||
      (packageId ? `eSIM Package ${packageId}` : `eSIM Purchase x${quantity}`);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      success_url: successUrl,
      cancel_url: cancelUrl,
      customer_email: email || undefined,
      payment_method_types: ["card"],
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency,
            unit_amount: amountMinor,
            product_data: {
              name: itemName.slice(0, 120),
              description: countryCode ? `Country ${countryCode}` : undefined,
            },
          },
        },
      ],
      metadata,
    });

    return res.json({
      ok: true,
      data: {
        sessionId: session.id,
        checkoutUrl: session.url || "",
        amountMinor,
        currency,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe checkout session error.",
    });
  }
});

api.get("/esim/airalo/stripe/checkout-session/:sessionId", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }
    const sessionId = String(req.params.sessionId || "").trim();
    if (!sessionId) {
      return res.status(400).json({ ok: false, error: "sessionId is required." });
    }
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paymentStatus = String(session.payment_status || "").toLowerCase();
    const status = String(session.status || "").toLowerCase();
    const isPaid = paymentStatus === "paid" || status === "complete";
    return res.json({
      ok: true,
      data: {
        sessionId: session.id,
        status,
        paymentStatus,
        customerEmail: session.customer_details?.email || session.customer_email || "",
        amountTotal: session.amount_total ?? null,
        currency: session.currency || null,
        isPaid,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe checkout session status error.",
    });
  }
});

api.get("/esim/airalo/stripe/terminal/readers", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }
    const limit = Math.max(1, Math.min(100, Number(req.query.limit || 20) || 20));
    const readers = await stripe.terminal.readers.list({ limit });
    const data = Array.isArray(readers?.data) ? readers.data : [];
    return res.json({
      ok: true,
      data: data.map((r) => ({
        id: r.id,
        label: r.label || "",
        deviceType: r.device_type || "",
        serialNumber: r.serial_number || "",
        status: r.status || "",
        location: r.location || "",
        actionStatus: r.action?.status || "",
        actionType: r.action?.type || "",
      })),
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe Terminal readers list error.",
    });
  }
});

api.post("/esim/airalo/stripe/terminal/connection-token", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }
    const token = await stripe.terminal.connectionTokens.create();
    return res.json({
      ok: true,
      data: {
        secret: token.secret,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Unable to create Stripe Terminal connection token.",
    });
  }
});

api.post("/esim/airalo/stripe/terminal/payment-intent", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }

    const amountMajor = Number(req.body.amount || req.body.total || 0);
    const currency = stripeCurrencyOrDefault(req.body.currency || STRIPE_CURRENCY);
    const packageId = String(req.body.packageId || req.body.package_id || "").trim();
    const countryCode = String(req.body.countryCode || req.body.country || "").trim().toUpperCase();

    const amountMinor = stripeAmountToMinor(amountMajor, currency);
    if (!amountMinor || amountMinor <= 0) {
      return res.status(400).json({ ok: false, error: "amount must be greater than 0." });
    }

    const metadata = { source: "seza_pos_terminal" };
    if (packageId) metadata.packageId = packageId.slice(0, 120);
    if (countryCode) metadata.countryCode = countryCode.slice(0, 10);

    const pi = await stripe.paymentIntents.create({
      amount: amountMinor,
      currency,
      payment_method_types: ["card_present"],
      capture_method: "automatic",
      metadata,
    });

    return res.json({
      ok: true,
      data: {
        paymentIntentId: pi.id,
        clientSecret: pi.client_secret,
        status: pi.status,
        amountMinor: pi.amount,
        currency: pi.currency,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe Terminal payment intent error.",
    });
  }
});

api.get("/esim/airalo/stripe/terminal/payment-intent/:paymentIntentId", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }
    const paymentIntentId = String(req.params.paymentIntentId || "").trim();
    if (!paymentIntentId) {
      return res.status(400).json({ ok: false, error: "paymentIntentId is required." });
    }
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
    return res.json({
      ok: true,
      data: {
        paymentIntentId: pi.id,
        status: pi.status,
        amountMinor: pi.amount,
        amountReceivedMinor: pi.amount_received,
        currency: pi.currency,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe Terminal payment intent status error.",
    });
  }
});

api.post("/esim/airalo/stripe/terminal/process-payment", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }

    const readerId = String(req.body.readerId || req.body.reader_id || "").trim();
    const paymentIntentId = String(
      req.body.paymentIntentId || req.body.payment_intent_id || req.body.payment_intent || ""
    ).trim();

    if (!readerId || !paymentIntentId) {
      return res.status(400).json({
        ok: false,
        error: "readerId and paymentIntentId are required.",
      });
    }

    const reader = await stripe.terminal.readers.processPaymentIntent(readerId, {
      payment_intent: paymentIntentId,
    });

    return res.json({
      ok: true,
      data: {
        readerId: reader.id,
        readerStatus: reader.status || "",
        actionStatus: reader.action?.status || "",
        actionType: reader.action?.type || "",
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe Terminal process payment error.",
    });
  }
});

api.post("/esim/airalo/stripe/terminal/cancel-action", async (req, res) => {
  try {
    if (!STRIPE_CONFIGURED || !stripe) {
      return res.status(503).json({
        ok: false,
        error: "Stripe is not configured. Set STRIPE_SECRET_KEY in backend .env.",
      });
    }
    const readerId = String(req.body.readerId || req.body.reader_id || "").trim();
    if (!readerId) {
      return res.status(400).json({ ok: false, error: "readerId is required." });
    }
    const reader = await stripe.terminal.readers.cancelAction(readerId);
    return res.json({
      ok: true,
      data: {
        readerId: reader.id,
        readerStatus: reader.status || "",
        actionStatus: reader.action?.status || "",
        actionType: reader.action?.type || "",
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Stripe Terminal cancel action error.",
    });
  }
});

// ------------------------------------------------------
// ✅ NEW: ADMIN OVERVIEW (KPIs)
// ------------------------------------------------------
api.get("/admin/overview", async (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const now = nowUnix();
    const ts24 = now - 86400;
    const ts7d = now - 86400 * 7;

    const all = db.prepare(`
      SELECT
        COUNT(*) AS totalTopups,
        IFNULL(SUM(client_amount_htg), 0) AS clientVolumeHTG,
        IFNULL(SUM(margin_htg), 0) AS sumMarginHTG,
        IFNULL(SUM(COALESCE(reloadly_amount_usd, 0)), 0) AS amountUSD
      FROM topups
      WHERE status = 'SUCCESS'
        AND (deleted_ts IS NULL OR deleted_ts = 0)
    `).get();

    const byWindow = (sinceTs, provider) => {
      return db.prepare(`
        SELECT
          COUNT(*) AS c,
          IFNULL(SUM(margin_htg), 0) AS marginHTG,
          IFNULL(SUM(COALESCE(reloadly_profit_usd, 0)), 0) AS profitUSDRecorded,
          IFNULL(SUM(COALESCE(reloadly_amount_usd, 0)), 0) AS amountUSD
        FROM topups
        WHERE status='SUCCESS'
          AND created_ts >= ?
          AND LOWER(source) = LOWER(?)
          AND (deleted_ts IS NULL OR deleted_ts = 0)
      `).get(sinceTs, provider);
    };

    const r24 = byWindow(ts24, "reloadly");
    const r7 = byWindow(ts7d, "reloadly");
    const d24 = byWindow(ts24, "ding");
    const d7 = byWindow(ts7d, "ding");

    const fx = Number(FALLBACK_FX_HTG_PER_UNIT || 130);

    function profitUSDApprox(row) {
      const recorded = Number(row?.profitUSDRecorded || 0);
      if (recorded > 0) return Number(recorded.toFixed(2));
      const marginHTG = Number(row?.marginHTG || 0);
      return Number((marginHTG / fx).toFixed(2));
    }

    let reloadlyBalance = null;
    let reloadlyBalanceError = null;
    try {
      if (RELOADLY_CONFIGURED) {
        const balRaw = await getReloadlyBalance();
        reloadlyBalance = {
          balance: balRaw?.balance ?? balRaw?.availableBalance ?? balRaw?.amount ?? null,
          currencyCode: balRaw?.currencyCode ?? balRaw?.currency ?? "USD",
          raw: balRaw,
        };
      }
    } catch (e) {
      reloadlyBalanceError = e.message || String(e);
    }

    let airaloBalance = null;
    let airaloBalanceError = null;
    try {
      if (AIRALO_CONFIGURED) {
        const out = await getAiraloBalanceSummary();
        if (out?.error) {
          airaloBalanceError = out.error;
        } else {
          airaloBalance = out;
        }
      }
    } catch (e) {
      airaloBalanceError = e.message || String(e);
    }

    const eff = getEffectiveProviders();

    res.json({
      ok: true,
      env: ENV,
      fxHTGPerUSD: fx,
      totals: {
        totalTopups: Number(all?.totalTopups || 0),
        clientVolumeHTG: Number(all?.clientVolumeHTG || 0),
        sumMarginHTG: Number(all?.sumMarginHTG || 0),
        profitUSD: Number((Number(all?.sumMarginHTG || 0) / fx).toFixed(2)),
      },
      providerProfit: {
        reloadly: { p24h: profitUSDApprox(r24), p7d: profitUSDApprox(r7) },
        ding: { p24h: profitUSDApprox(d24), p7d: profitUSDApprox(d7) },
      },
      providers: eff,
      reloadlyBalance,
      reloadlyBalanceError,
      airaloBalance,
      airaloBalanceError,
      ts: now,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur admin/overview" });
  }
});

// ------------------------------------------------------
// ✅ NEW: MONCASH DEPOSITS (UI expects this name)
// ------------------------------------------------------
api.get(["/admin/moncash-deposits", "/admin/deposits/moncash"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const status = (req.query.status || "").toString().trim().toUpperCase();
    const resellerId = (req.query.resellerId || req.query.reseller_id || "").toString().trim();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);
    const includeDeleted = getIncludeDeleted(req);

    const where = [];
    const params = [];

    where.push(`LOWER(provider) IN ('moncash', 'moncash_topup', 'mc_topup', 'wallet_topup')`);
    if (!includeDeleted) where.push(`(deleted_ts IS NULL OR deleted_ts = 0)`);

    if (status) { where.push(`UPPER(status) = ?`); params.push(status); }
    if (resellerId) { where.push(`reseller_id = ?`); params.push(resellerId); }

    const sql = `
      SELECT *
      FROM wallet_recharges
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_ts DESC
      LIMIT ?
    `;
    params.push(limit);

    const rows = db.prepare(sql).all(...params);
    res.json({ total: rows.length, deposits: rows, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur admin/moncash-deposits" });
  }
});

// ------------------------------------------------------
// SezaPay wallet funding via Zelle (manual transfer flow)
// ------------------------------------------------------
api.get(
  [
    "/sender/docs",
    "/sender/api/docs",
  ],
  (req, res) => {
    return res.json({
      ok: true,
      role: "sender",
      product: "SezaPay Sender API",
      description:
        "Sender uses Zelle + receiver deposit code. This API exposes sender-safe status only.",
      endpoints: {
        config: "GET /api/sender/zelle/config",
        lookupCode: "GET /api/sender/zelle/code?resellerId=agent-demo",
        start: "POST /api/sender/zelle/start",
        status: "GET /api/sender/zelle/status?depositCode=SEZA-XXXX-1234",
      },
      notes: [
        "Sender should include exact deposit code in Zelle memo.",
        "Use GET /api/sender/zelle/code when sender only has receiver resellerId.",
        "Sender API never returns receiver wallet balances or internal AML fields.",
      ],
      senderPage: "/sender",
      ts: nowUnix(),
    });
  }
);

api.get(
  [
    "/sender/zelle/config",
    "/sender/config/zelle",
  ],
  (req, res) => {
    const sampleCode = String(req.query.sampleCode || "SEZA-ABCD-1234").trim();
    return res.json({
      ok: true,
      role: "sender",
      zelle: {
        businessEmail: SEZAPAY_ZELLE_BUSINESS_EMAIL || "",
        businessName: SEZAPAY_ZELLE_BUSINESS_NAME || "",
        businessPhone: SEZAPAY_ZELLE_BUSINESS_PHONE || "",
        enabled: !!(
          String(SEZAPAY_ZELLE_BUSINESS_EMAIL || "").trim() ||
          toDigitsOnly(SEZAPAY_ZELLE_BUSINESS_PHONE || "")
        ),
        memoField: "deposit_code",
        sampleMemoCode: sampleCode,
      },
      instructions: [
        "1. Send Zelle to Seza business contact.",
        "2. Put receiver deposit code in memo exactly.",
        "3. If sender has only receiver resellerId, call GET /api/sender/zelle/code first.",
        "4. Use POST /api/sender/zelle/start to generate memo/ref and redirect data.",
        "5. Receiver/POS sees confirmation after bank feed match.",
      ],
      links: {
        docs: "/api/sender/docs",
        lookupCode: "/api/sender/zelle/code?resellerId=agent-demo",
        start: "/api/sender/zelle/start",
        status: "/api/sender/zelle/status?depositCode=SEZA-XXXX-1234",
        senderPage: "/sender",
      },
      ts: nowUnix(),
    });
  }
);

api.get(
  [
    "/sender/zelle/code",
    "/sender/deposit-code",
  ],
  (req, res) => {
    try {
      const resellerId = String(
        req.query.resellerId || req.query.receiverId || req.query.reseller || ""
      ).trim();
      if (!resellerId) {
        return res.status(400).json({
          ok: false,
          error: "resellerId requis. Example: /api/sender/zelle/code?resellerId=agent-demo",
        });
      }

      const out = senderLookupDepositCodeByReseller(resellerId);
      if (!out.ok) return res.status(404).json(out);
      return res.json({ ...out, ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur sender zelle code" });
    }
  }
);

api.post(
  [
    "/sender/zelle/start",
    "/sender/zelle/create",
  ],
  (req, res) => {
    try {
      const senderName = String(req.body.senderName || req.body.sender_name || "").trim();
      const senderPhone = String(req.body.senderPhone || req.body.sender_phone || "").trim();
      const depositCode = String(
        req.body.depositCode || req.body.memoCode || req.body.code || ""
      ).trim();
      const amountUSD = req.body.amountUSD ?? req.body.amount_usd ?? req.body.amount;

      const started = startSenderZelleRequest({
        senderName,
        senderPhone,
        amountUSD,
        depositCode,
      });
      if (!started.ok) {
        return res.status(400).json(started);
      }

      const redirectNow = toBool(req.query.redirectNow ?? req.body.redirectNow ?? false, false);
      if (redirectNow && started.redirect?.redirectUrl) {
        return res.redirect(302, started.redirect.redirectUrl);
      }

      return res.json({
        ok: true,
        senderRef: started.senderRef,
        depositCode: started.depositCode,
        amountUSD: started.amountUSD,
        memoText: started.memoText,
        redirect: started.redirect,
        message: "Sender request created. Redirect sender to redirect.redirectUrl.",
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur sender zelle start" });
    }
  }
);

api.get(
  [
    "/sender/zelle/status",
    "/sender/zelle/check",
  ],
  (req, res) => {
    const depositCode = String(req.query.depositCode || req.query.memoCode || req.query.code || "").trim();
    if (!depositCode) {
      return res.status(400).json({
        ok: false,
        error: "depositCode requis. Example: /api/sender/zelle/status?depositCode=SEZA-XXXX-1234",
      });
    }
    const out = senderStatusFromSezapayDeposit(depositCode);
    if (!out.ok) return res.status(400).json(out);
    return res.json({ ...out, ts: nowUnix() });
  }
);

api.get(
  [
    "/sezapay/docs",
    "/pos/sezapay/docs",
    "/admin/sezapay/docs",
  ],
  (req, res) => {
    return res.json({
      ok: true,
      module: "SezaPay POS Cash-to-Receiver",
      overview:
        "Receiver funds wallet via Zelle code. POS confirms funding then marks cash payout after giving cash to receiver.",
      endpoints: {
        config: "GET /api/pos/sezapay/zelle/config?resellerId=...",
        wallet: "GET /api/pos/sezapay/wallet?resellerId=...",
        createIntent: "POST /api/pos/sezapay/zelle/intent",
        status: "GET /api/pos/sezapay/zelle/status/:intentId?resellerId=...",
        markCashPayout: "POST /api/pos/sezapay/cash-payout",
        ingestZelle: "POST /api/admin/sezapay/zelle/ingest",
        senderDocs: "GET /api/sender/docs",
      },
      sampleCashPayoutBody: {
        resellerId: "agent-demo",
        transactionId: "ZELTX_...",
        receiverName: "Receiver Full Name",
        receiverPhone: "509XXXXXXXX",
        note: "Cash handed to receiver at POS desk",
        cashierName: "Agent Demo",
      },
      ts: nowUnix(),
    });
  }
);

api.get(
  [
    "/pos/sezapay/zelle/config",
    "/reseller/sezapay/zelle/config",
    "/sezapay/zelle/config",
  ],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const wallet = ensureSezapayWallet(resellerId);
      const instructions = [
        "1. Open your U.S. Zelle app/bank app and send to Seza business Zelle.",
        "2. Enter your unique Seza deposit code exactly in the memo.",
        "3. Submit payment, then POS taps “Receiver Sent Money” in SezaPay.",
        "4. Wallet is credited only after bank/Zelle confirmation.",
        "5. POS gives cash to receiver and marks “Cash Paid to Receiver”.",
      ];

      return res.json({
        ok: true,
        resellerId,
        userId: wallet.user_id || wallet.reseller_id,
        agentName: reseller.agent_name,
        walletBalanceUSD: Number(wallet.balance_usd || 0),
        currency: "USD",
        zelle: {
          businessEmail: SEZAPAY_ZELLE_BUSINESS_EMAIL || "",
          businessName: SEZAPAY_ZELLE_BUSINESS_NAME || "",
          businessPhone: SEZAPAY_ZELLE_BUSINESS_PHONE || "",
          depositCode: wallet.deposit_code,
          instructions,
        },
        posRole: {
          mode: "cash_to_receiver",
          note: "POS is the reseller cash-out point. Show only receiver wallet status; do not expose U.S. sender identity.",
          allowCashPayoutOnlyAfterStatus: "COMPLETED",
        },
        aml: {
          retentionYears: 7,
          fields: ["sender_name", "amount_usd", "memo_code", "deposit_timestamp"],
        },
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur config Zelle SezaPay." });
    }
  }
);

api.get(
  [
    "/pos/sezapay/wallet",
    "/reseller/sezapay/wallet",
    "/sezapay/wallet",
  ],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const wallet = ensureSezapayWallet(resellerId);
      const limit = clampInt(req.query.limit, 1, 100, 30);
      const txRows = listSezapayWalletTransactions(resellerId, limit).map((r) => {
        const txStatus = String(r.status || "completed").trim().toUpperCase();
        const txType = String(r.type || "").trim().toLowerCase();
        const cashPayoutStatus = String(r.cash_payout_status || "PENDING")
          .trim()
          .toUpperCase();
        const canCashPayout =
          txType === "deposit_zelle" &&
          txStatus === "COMPLETED" &&
          cashPayoutStatus !== "PAID";
        return {
          transactionId: r.transaction_id,
          userId: r.user_id,
          resellerId: r.reseller_id,
          type: r.type,
          amountUSD: Number(r.amount_usd || 0),
          balanceBefore: Number(r.balance_before || 0),
          balanceAfter: Number(r.balance_after || 0),
          memoCode: r.memo_code || null,
          status: r.status || "completed",
          receiptUrl: r.receipt_url || null,
          receiptStatus: r.receipt_status || "pending",
          notificationStatus: r.notification_status || "pending",
          cashPayoutStatus,
          cashPayoutTs: Number(r.cash_payout_ts || 0),
          cashPayoutBy: r.cash_payout_by || null,
          receiverName: r.receiver_name || null,
          receiverPhone: r.receiver_phone || null,
          cashPayoutNote: r.cash_payout_note || null,
          canCashPayout,
          createdAt: r.created_at || null,
          createdTs: Number(r.created_ts || 0),
        };
      });

      const pendingIntent = db.prepare(
        `SELECT *
         FROM sezapay_zelle_intents
         WHERE reseller_id = ?
           AND status = 'WAITING_CONFIRMATION'
         ORDER BY created_ts DESC
         LIMIT 1`
      ).get(resellerId);

      return res.json({
        ok: true,
        resellerId,
        userId: wallet.user_id || wallet.reseller_id,
        walletBalanceUSD: Number(wallet.balance_usd || 0),
        currency: "USD",
        depositCode: wallet.deposit_code,
        pendingIntent: pendingIntent
          ? {
              intentId: pendingIntent.intent_id,
              status: pendingIntent.status,
              expectedAmountUSD: pendingIntent.expected_amount_usd == null
                ? null
                : Number(pendingIntent.expected_amount_usd),
              createdTs: Number(pendingIntent.created_ts || 0),
              expiresTs: Number(pendingIntent.expires_ts || 0),
            }
          : null,
        transactions: txRows,
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur wallet SezaPay." });
    }
  }
);

api.post(
  [
    "/pos/sezapay/zelle/intent",
    "/reseller/sezapay/zelle/intent",
    "/sezapay/zelle/intent",
  ],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const wallet = ensureSezapayWallet(resellerId);
      const now = nowUnix();
      const active = db.prepare(
        `SELECT *
         FROM sezapay_zelle_intents
         WHERE reseller_id = ?
           AND status = 'WAITING_CONFIRMATION'
         ORDER BY created_ts DESC
         LIMIT 1`
      ).get(resellerId);

      if (active && Number(active.expires_ts || 0) > now) {
        return res.json({
          ok: true,
          reused: true,
          status: "WAITING_CONFIRMATION",
          intent: {
            intentId: active.intent_id,
            userId: active.user_id,
            resellerId: active.reseller_id,
            depositCode: active.deposit_code,
            expectedAmountUSD: active.expected_amount_usd == null
              ? null
              : Number(active.expected_amount_usd),
            createdTs: Number(active.created_ts || 0),
            expiresTs: Number(active.expires_ts || 0),
          },
          ts: nowUnix(),
        });
      }

      db.prepare(
        `UPDATE sezapay_zelle_intents
         SET status = 'EXPIRED', updated_ts = ?
         WHERE reseller_id = ?
           AND status = 'WAITING_CONFIRMATION'
           AND expires_ts IS NOT NULL
           AND expires_ts <= ?`
      ).run(now, resellerId, now);

      const expectedAmountUSD = toUsdAmount(req.body?.expectedAmountUSD ?? req.body?.expected_amount_usd);
      const intentId = makeSezapayIntentId();
      const expiresTs = now + SEZAPAY_ZELLE_INTENT_TTL_SEC;
      db.prepare(
        `INSERT INTO sezapay_zelle_intents (
          intent_id, reseller_id, user_id, deposit_code,
          expected_amount_usd, status, created_ts, updated_ts, expires_ts
        ) VALUES (?,?,?,?,?,?,?,?,?)`
      ).run(
        intentId,
        resellerId,
        wallet.user_id || wallet.reseller_id,
        wallet.deposit_code,
        expectedAmountUSD,
        "WAITING_CONFIRMATION",
        now,
        now,
        expiresTs
      );

      return res.json({
        ok: true,
        status: "WAITING_CONFIRMATION",
        intent: {
          intentId,
          userId: wallet.user_id || wallet.reseller_id,
          resellerId,
          depositCode: wallet.deposit_code,
          expectedAmountUSD,
          createdTs: now,
          expiresTs,
        },
        message: "Intent received. Waiting for bank/Zelle confirmation.",
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur création intent Zelle." });
    }
  }
);

api.get(
  [
    "/pos/sezapay/zelle/status/:intentId?",
    "/reseller/sezapay/zelle/status/:intentId?",
    "/sezapay/zelle/status/:intentId?",
  ],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const wallet = ensureSezapayWallet(resellerId);
      const intentId = String(req.params.intentId || req.query.intentId || req.query.intent_id || "").trim();
      let intent = null;
      if (intentId) {
        intent = db.prepare(
          `SELECT * FROM sezapay_zelle_intents WHERE intent_id = ? AND reseller_id = ?`
        ).get(intentId, resellerId);
      } else {
        intent = db.prepare(
          `SELECT *
           FROM sezapay_zelle_intents
           WHERE reseller_id = ?
           ORDER BY created_ts DESC
           LIMIT 1`
        ).get(resellerId);
      }

      if (!intent) {
        return res.json({
          ok: true,
          status: "IDLE",
          walletBalanceUSD: Number(wallet.balance_usd || 0),
          depositCode: wallet.deposit_code,
          intent: null,
          transaction: null,
          ts: nowUnix(),
        });
      }

      let status = sanitizeZelleIntentStatus(intent.status);
      const now = nowUnix();
      if (
        status === "WAITING_CONFIRMATION" &&
        Number(intent.expires_ts || 0) > 0 &&
        Number(intent.expires_ts || 0) <= now
      ) {
        db.prepare(
          `UPDATE sezapay_zelle_intents SET status = ?, updated_ts = ? WHERE intent_id = ?`
        ).run("EXPIRED", now, intent.intent_id);
        status = "EXPIRED";
      }

      const tx = intent.confirmed_tx_id
        ? getSezapayWalletTransactionById(intent.confirmed_tx_id)
        : null;

      return res.json({
        ok: true,
        status,
        walletBalanceUSD: Number(getSezapayWalletByResellerId(resellerId)?.balance_usd || 0),
        depositCode: wallet.deposit_code,
        intent: {
          intentId: intent.intent_id,
          resellerId: intent.reseller_id,
          userId: intent.user_id,
          depositCode: intent.deposit_code,
          expectedAmountUSD: intent.expected_amount_usd == null
            ? null
            : Number(intent.expected_amount_usd),
          status,
          createdTs: Number(intent.created_ts || 0),
          updatedTs: Number(intent.updated_ts || 0),
          expiresTs: Number(intent.expires_ts || 0),
          confirmedTxId: intent.confirmed_tx_id || null,
        },
        transaction: tx
          ? {
              transactionId: tx.transaction_id,
              type: tx.type,
              amountUSD: Number(tx.amount_usd || 0),
              balanceBefore: Number(tx.balance_before || 0),
              balanceAfter: Number(tx.balance_after || 0),
              memoCode: tx.memo_code || null,
              status: tx.status || "completed",
              receiptUrl: tx.receipt_url || null,
              cashPayoutStatus: String(tx.cash_payout_status || "PENDING")
                .trim()
                .toUpperCase(),
              cashPayoutTs: Number(tx.cash_payout_ts || 0),
              cashPayoutBy: tx.cash_payout_by || null,
              receiverName: tx.receiver_name || null,
              receiverPhone: tx.receiver_phone || null,
              cashPayoutNote: tx.cash_payout_note || null,
              canCashPayout:
                String(tx.type || "").trim().toLowerCase() === "deposit_zelle" &&
                String(tx.status || "").trim().toUpperCase() === "COMPLETED" &&
                String(tx.cash_payout_status || "PENDING").trim().toUpperCase() !== "PAID",
              createdAt: tx.created_at || null,
              createdTs: Number(tx.created_ts || 0),
            }
          : null,
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur status Zelle." });
    }
  }
);

api.post(
  [
    "/pos/sezapay/cash-payout/:transactionId?",
    "/reseller/sezapay/cash-payout/:transactionId?",
    "/sezapay/cash-payout/:transactionId?",
  ],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const transactionId = String(
        req.params.transactionId ||
        req.body.transactionId ||
        req.body.transaction_id ||
        req.query.transactionId ||
        req.query.transaction_id ||
        ""
      ).trim();
      if (!transactionId) {
        return res.status(400).json({ error: "transactionId requis." });
      }

      const receiverName = String(
        req.body.receiverName || req.body.receiver_name || ""
      ).trim();
      const receiverPhone = String(
        req.body.receiverPhone || req.body.receiver_phone || ""
      ).trim();
      const note = String(req.body.note || req.body.notes || "").trim();
      const actor = String(
        req.body.cashierName ||
        req.body.agentName ||
        req.body.posId ||
        req.query.agentName ||
        reseller.agent_name ||
        resellerId
      ).trim();

      const out = completeSezapayCashPayout({
        resellerId,
        transactionId,
        receiverName,
        receiverPhone,
        note,
        actor,
      });

      if (!out?.ok) {
        if (out?.code === "tx_not_found") {
          return res.status(404).json({ error: "Transaction introuvable." });
        }
        if (out?.code === "tx_not_cashout_source") {
          return res.status(400).json({
            error: "Cette transaction n'est pas eligible pour un cash payout.",
            txType: out.txType || null,
          });
        }
        if (out?.code === "tx_not_completed") {
          return res.status(409).json({
            error: "Transaction pas encore confirmee. Cash payout interdit.",
            txStatus: out.txStatus || null,
          });
        }
        if (out?.code === "wallet_not_found") {
          return res.status(404).json({ error: "Wallet SezaPay introuvable." });
        }
        if (out?.code === "insufficient_wallet_balance") {
          return res.status(409).json({
            error: `Solde wallet insuffisant. Solde=${Number(out.balanceUsd || 0).toFixed(2)} USD, requis=${Number(out.requiredUsd || 0).toFixed(2)} USD.`,
            balanceUsd: Number(out.balanceUsd || 0),
            requiredUsd: Number(out.requiredUsd || 0),
          });
        }
        return res.status(400).json({ error: "Cash payout impossible.", details: out });
      }

      const wallet = getSezapayWalletByResellerId(resellerId);
      return res.json({
        ok: true,
        alreadyPaid: !!out.alreadyPaid,
        resellerId,
        sourceTransaction: out.sourceTx || null,
        payoutTransaction: out.payoutTx || null,
        walletBalanceUSD:
          out.walletBalanceUsd == null
            ? Number(wallet?.balance_usd || 0)
            : Number(out.walletBalanceUsd),
        amountUSD: Number(out.amountUsd || out.sourceTx?.amount_usd || 0),
        message: out.alreadyPaid
          ? "Cash payout deja marque pour cette transaction."
          : "Cash payout enregistre. Wallet debite.",
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur cash payout SezaPay." });
    }
  }
);

api.post(
  [
    "/admin/sezapay/zelle/ingest",
    "/admin/sezapay/zelle/webhook",
    "/webhooks/sezapay/zelle",
  ],
  async (req, res) => {
    if (!requireZelleIngestAuth(req, res)) return;

    try {
      const actor = getAdminActor(req);
      const list = Array.isArray(req.body?.deposits)
        ? req.body.deposits
        : (Array.isArray(req.body) ? req.body : [req.body]);
      const events = list.filter((x) => x && typeof x === "object");
      if (!events.length) {
        return res.status(400).json({ error: "Aucun événement Zelle valide reçu." });
      }

      const results = [];
      for (const item of events) {
        try {
          const out = await ingestSezapayZelleDepositEvent(item, actor);
          results.push(out);
        } catch (e) {
          results.push({
            ok: false,
            status: "ERROR",
            error: safePreview(e?.message || String(e), 280),
          });
        }
      }

      const matched = results.filter((r) => r?.matched === true).length;
      const duplicates = results.filter((r) => r?.duplicate === true).length;
      const rejected = results.filter((r) => r?.ok === false).length;
      const unmatched = results.length - matched - duplicates - rejected;

      return res.json({
        ok: true,
        total: results.length,
        matched,
        unmatched,
        duplicates,
        rejected,
        results,
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur ingestion Zelle." });
    }
  }
);

api.get(
  [
    "/admin/sezapay/zelle/deposits",
    "/admin/sezapay/zelle/events",
  ],
  (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const status = String(req.query.status || "").trim().toUpperCase();
      const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
      const memoCode = normalizeSezapayMemoCode(req.query.memoCode || req.query.memo_code || "");
      const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 100);

      const where = [];
      const params = [];
      if (status) {
        where.push(`UPPER(status) = ?`);
        params.push(status);
      }
      if (resellerId) {
        where.push(`matched_reseller_id = ?`);
        params.push(resellerId);
      }
      if (memoCode) {
        where.push(`memo_code = ?`);
        params.push(memoCode);
      }

      const rows = db.prepare(
        `SELECT *
         FROM sezapay_zelle_deposits
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY created_ts DESC, id DESC
         LIMIT ?`
      ).all(...params, limit);

      return res.json({ ok: true, total: rows.length, deposits: rows, ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur admin sezapay/zelle/deposits." });
    }
  }
);

// Network/operators aliases
api.get(["/operators/ht", "/reseller/operators/ht", "/data/operators/ht", "/reseller/data/operators/ht"], async (req, res) => {
  try {
    const ops = await getHaitiOperators();
    res.json({ total: ops.length, operators: ops });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

api.get(
  [
    "/plans/ht",
    "/data/plans/ht",
    "/reseller/plans/ht",
    "/reseller/data/plans/ht",
    "/data/plans",
    "/reseller/data/plans",
  ],
  async (req, res) => {
    try {
      const operatorId = Number(req.query.operatorId ?? req.query.operator_id ?? 0);
      const msisdnRaw = String(req.query.msisdn || req.query.phone || "").trim();
      const providerFallback = String(req.path || "").includes("/data/") ? "ding" : "all";
      const strictDataBundles = String(req.path || "").includes("/data/");
      const bigOnlyFallback = false;
      const bigOnly = toBool(
        req.query.bigOnly ??
        req.query.big_only ??
        req.query.onlyBig ??
        req.query.largeOnly ??
        req.query.big,
        bigOnlyFallback
      );
      const providerFilter = normalizePlanProviderFilter(
        req.query.provider ?? req.query.forceProvider ?? req.query.onlyProvider,
        providerFallback
      );
      const minUsdByHint = {
        DIGICEL: PLAN_MIN_USD_DEFAULTS.DIGICEL,
        NATCOM: PLAN_MIN_USD_DEFAULTS.NATCOM,
      };
      let rawOps = [];
      let reloadlyErr = null;
      try {
        rawOps = await getHaitiOperatorsRaw();
      } catch (e) {
        reloadlyErr = e?.message || String(e);
      }

      let candidateOps = (rawOps.length ? rawOps : getFallbackHaitiOperators())
        .filter((op) => {
          const hint = operatorHintFromName(op?.name || "");
          return hint === "DIGICEL" || hint === "NATCOM";
        });
      if (!candidateOps.length) candidateOps = getFallbackHaitiOperators();

      if (Number.isFinite(operatorId) && operatorId > 0) {
        candidateOps = candidateOps.filter((op) => Number(op?.id || 0) === Number(operatorId));
      }

      let detected = null;
      let detectError = null;
      if (msisdnRaw) {
        if (rawOps.length) {
          try {
            const det = await autoDetectOperatorHT(msisdnRaw);
            const detectedHint = operatorHintFromName(det.operator?.name || "") || null;
            detected = {
              msisdn: det.fullMsisdn,
              local: det.local8,
              operatorId: det.operator?.id || null,
              operatorName: det.operator?.name || null,
              operatorHint: detectedHint,
            };

            candidateOps = [det.operator || {}];
          } catch (e) {
            detectError = e?.message || String(e);
          }
        } else {
          try {
            const n = normalizeHaitiE164(msisdnRaw);
            detected = {
              msisdn: n.e164,
              local: n.local8,
              operatorId: null,
              operatorName: null,
              operatorHint: null,
            };
          } catch {}
          detectError = "Auto-detect indisponible sans credentials Reloadly.";
        }
      }

      if (!candidateOps.length) candidateOps = getFallbackHaitiOperators();

      let reloadlyDetailErrors = [];
      if (rawOps.length && RELOADLY_CONFIGURED) {
        const hydrated = await hydrateReloadlyOperatorsForPlans(candidateOps);
        candidateOps = hydrated.operators || candidateOps;
        reloadlyDetailErrors = hydrated.errors || [];
      }

      const dingAccountNumber = (() => {
        if (!msisdnRaw) return null;
        try {
          return normalizeHaitiE164(msisdnRaw).digits509;
        } catch {
          return null;
        }
      })();

      const dingCatalog = await fetchDingCatalogHT({
        accountNumber: dingAccountNumber,
      });

      const operatorPlans = candidateOps.map((op) => {
        const summary = buildOperatorPlanSummary(op || {});
        const hint = summary.operatorHint || operatorHintFromName(summary.operatorName) || null;
        const minUsd = minUsdForOperatorHint(hint, minUsdByHint);
        const includeReloadly = providerFilter === "all" || providerFilter === "reloadly";
        const includeDing = providerFilter === "all" || providerFilter === "ding";

        const reloadlyRawPlans = buildReloadlyPlanEntries(op, { minUsd });
        const reloadlyFiltered = filterPlansByMinUsd(reloadlyRawPlans, minUsd);
        const reloadlyBig = filterPlansBigOnly(reloadlyFiltered.plans, bigOnly);
        const reloadlyStart = summarizeProviderStartAmounts(
          reloadlyBig.plans,
          summary.localMinAmount || null
        );
        const reloadlyPlans = includeReloadly ? reloadlyBig.plans : [];

        let dingRawPlans = [];
        let dingSource = "none";
        if (dingCatalog.ok) {
          dingRawPlans = buildDingPlanEntriesFromCatalog(dingCatalog.items, {
            operatorName: summary.operatorName,
            operatorHint: hint,
            minUsd,
          });
          if (dingRawPlans.length) dingSource = "ding_catalog";
        }
        if (!dingRawPlans.length && !strictDataBundles) {
          dingRawPlans = buildDingPlansFromReloadlyMirror(reloadlyRawPlans, {
            operatorName: summary.operatorName,
            operatorHint: hint,
            minUsd,
          });
          if (dingRawPlans.length) dingSource = "reloadly_mirror";
        } else if (!dingRawPlans.length && strictDataBundles) {
          dingRawPlans = buildStaticDataBundlesForOperator({
            operatorName: summary.operatorName,
            operatorHint: hint,
            minUsd,
          });
          if (dingRawPlans.length) {
            dingSource = "local_static_data";
          } else {
            dingSource = dingCatalog.ok ? "ding_catalog_empty" : "ding_catalog_unavailable";
          }
        }
        const dingFiltered = filterPlansByMinUsd(dingRawPlans, minUsd);
        const dingBig = filterPlansBigOnly(dingFiltered.plans, bigOnly);
        const dingStart = summarizeProviderStartAmounts(
          dingBig.plans,
          summary.localMinAmount || null
        );
        const dingPlans = includeDing ? dingBig.plans : [];

        const combinedPlans = dedupeProviderPlanEntries([
          ...reloadlyPlans,
          ...dingPlans,
        ]);

        return {
          ...summary,
          operatorHint: hint,
          providers: {
            reloadly: {
              available: !!RELOADLY_CONFIGURED,
              requested: includeReloadly,
              source: op?.__source === "fallback_static" ? "fallback_static" : "reloadly_operator",
              minUsd: reloadlyFiltered.minUsd,
              startAmountHTG: reloadlyStart.startAmountHTG,
              startAmountUSD: reloadlyStart.startAmountUSD,
              rawTotalPlans: reloadlyRawPlans.length,
              totalPlans: reloadlyPlans.length,
              filteredOut: reloadlyFiltered.filteredOut + reloadlyBig.filteredOut,
              bigOnly,
              bigThresholdHTG: reloadlyBig.bigThresholdHTG,
              plans: reloadlyPlans,
              error: [reloadlyErr, ...(reloadlyDetailErrors || [])].filter(Boolean).join(" | ") || null,
            },
            ding: {
              available: !!DING_CONFIGURED,
              requested: includeDing,
              source: dingSource,
              sku: hint === "DIGICEL" ? DING_SKUS_HT.DIGICEL : DING_SKUS_HT.NATCOM,
              minUsd: dingFiltered.minUsd,
              startAmountHTG: dingStart.startAmountHTG,
              startAmountUSD: dingStart.startAmountUSD,
              rawTotalPlans: dingRawPlans.length,
              totalPlans: dingPlans.length,
              filteredOut: dingFiltered.filteredOut + dingBig.filteredOut,
              bigOnly,
              bigThresholdHTG: dingBig.bigThresholdHTG,
              plans: dingPlans,
              error: dingCatalog.ok
                ? (dingSource === "local_static_data"
                    ? null
                    : (!dingPlans.length && strictDataBundles
                    ? "Ding catalog did not return bundle metadata for this operator."
                    : null))
                : dingCatalog.error,
            },
          },
          combinedPlans,
          plansCount: combinedPlans.length,
        };
      });

      const flatPlans = operatorPlans.flatMap((op) =>
        (op.combinedPlans || []).map((p) => ({
          ...p,
          operatorId: op.operatorId,
          operatorName: op.operatorName,
          operatorHint: op.operatorHint,
        }))
      );

      res.json({
        ok: true,
        detected,
        detectError,
        totalOperators: operatorPlans.length,
        totalPlans: flatPlans.length,
        operatorPlans,
        plans: operatorPlans, // backward compatibility
        flatPlans,
        minUsdThresholds: minUsdByHint,
        bigOnly,
        providerFilter,
        providers: {
          requested: providerFilter,
          requestedFlags: {
            reloadly: providerFilter === "all" || providerFilter === "reloadly",
            ding: providerFilter === "all" || providerFilter === "ding",
          },
          reloadly: {
            configured: !!RELOADLY_CONFIGURED,
            error: reloadlyErr,
            detailErrors: reloadlyDetailErrors,
          },
          ding: { configured: !!DING_CONFIGURED, error: dingCatalog.ok ? null : dingCatalog.error },
        },
        ts: nowUnix(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur plans HT" });
    }
  }
);

api.get(["/network/ht", "/reseller/network/ht", "/data/network/ht", "/reseller/data/network/ht"], async (req, res) => {
  try {
    const msisdnRaw = String(req.query.msisdn || "");
    const { operator, local8, fullMsisdn } = await autoDetectOperatorHT(msisdnRaw);

    const name = operator.name || "Opérateur HT";
    let minRequired = 10;
    if (/natcom/i.test(name)) minRequired = 100;
    else if (/digicel/i.test(name)) minRequired = 150;

    return res.json({
      msisdn: fullMsisdn,
      local: local8,
      prefix2: local8.slice(0, 2),
      operatorId: operator.id,
      operatorName: name,
      minAmount: minRequired,
      supportsLocalAmounts: operator.supportsLocalAmounts === true,
      source: "reloadly-auto",
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur réseau." });
  }
});

api.get("/reseller/ping", (req, res) => res.json({ ok: true, ts: nowUnix() }));
api.post("/reseller/refresh", (req, res) => res.json({ ok: true, refreshed: true, ts: nowUnix() }));
api.post("/reseller/clear-cache", (req, res) => res.json({ ok: true, cleared: true, ts: nowUnix() }));

/* ======================================================
   Reseller ID resolution
====================================================== */
function getResellerIdFromReq(req) {
  const resellerIdBody = req.body && req.body.resellerId;
  const resellerIdQuery = req.query && req.query.resellerId;
  const resellerIdRaw = (resellerIdBody || resellerIdQuery || "").toString().trim();

  if (resellerIdRaw) {
    const found = getResellerById(resellerIdRaw);
    if (found) return found.reseller_id;
  }

  const nameFromBody = req.body && req.body.agentName;
  const nameFromQuery = req.query && req.query.agentName;
  const raw = (nameFromBody || nameFromQuery || "Agent Demo").toString().trim();
  if (!raw) return "agent-demo";

  try {
    const found = db
      .prepare(`SELECT reseller_id FROM resellers WHERE LOWER(agent_name) = ? LIMIT 1`)
      .get(raw.toLowerCase());
    if (found && found.reseller_id) return found.reseller_id;
  } catch {}

  return slugifyResellerId(raw);
}

function hasTransferAccess(req) {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return true;
    const login = getAgentLoginByResellerId(resellerId);
    if (!login) return true;
    return !!login.can_transfer;
  } catch {
    return true;
  }
}
function hasRemitAccess(req) {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return true;
    const login = getAgentLoginByResellerId(resellerId);
    if (!login) return true;
    return (login.can_remit == null ? true : !!login.can_remit);
  } catch {
    return true;
  }
}
function hasCarnetPlusAccess(req) {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return false;
    const login = getAgentLoginByResellerId(resellerId);
    if (!login) return false;
    return !!login.can_carnet_plus;
  } catch {
    return false;
  }
}

// ------------------------------------------------------
// Reseller profile (FR fields)
// ------------------------------------------------------
api.get(["/reseller/profile", "/reseller/profil"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = db.prepare(`SELECT * FROM reseller_profiles WHERE reseller_id = ?`).get(resellerId);
    return res.json({ ok: true, resellerId, profile: row || null, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur profile" });
  }
});

api.post(["/reseller/profile", "/reseller/profil"], async (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const full_name = String(req.body.full_name || req.body.fullName || req.body.nomComplet || "").trim();
    const business_name = String(req.body.business_name || req.body.businessName || req.body.entreprise || "").trim();
    const phone = String(req.body.phone || req.body.telephone || "").trim();
    const email = String(req.body.email || "").trim();
    const city = String(req.body.city || req.body.ville || "").trim();
    const address = String(req.body.address || req.body.adresse || "").trim();
    const nifOrCin = String(req.body.nif_or_cin || req.body.nifOrCin || "").trim();
    const nif = String(req.body.nif || req.body.NIF || nifOrCin || "").trim();
    const cin = String(req.body.cin || req.body.CIN || nifOrCin || "").trim();

    if (!full_name) return res.status(400).json({ error: "full_name requis." });
    if (!business_name) return res.status(400).json({ error: "business_name requis." });
    if (!phone) return res.status(400).json({ error: "phone requis." });
    if (!email) return res.status(400).json({ error: "email requis." });
    if (!city) return res.status(400).json({ error: "city requis." });
    if (!address) return res.status(400).json({ error: "address requis." });
    if (!nifOrCin && !nif && !cin) return res.status(400).json({ error: "nif_or_cin requis." });

    const { created_at, created_ts } = nowTimestamps();
    const updated_ts = nowUnix();

    db.prepare(
      `INSERT INTO reseller_profiles (
        reseller_id, full_name, business_name, phone, email, city, address, nif, cin,
        created_at, created_ts, updated_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(reseller_id) DO UPDATE SET
        full_name=excluded.full_name,
        business_name=excluded.business_name,
        phone=excluded.phone,
        email=excluded.email,
        city=excluded.city,
        address=excluded.address,
        nif=excluded.nif,
        cin=excluded.cin,
        updated_ts=excluded.updated_ts`
    ).run(
      resellerId,
      full_name,
      business_name,
      phone,
      email,
      city,
      address,
      nif,
      cin,
      created_at,
      created_ts,
      updated_ts
    );

    const row = db.prepare(`SELECT * FROM reseller_profiles WHERE reseller_id = ?`).get(resellerId);

    if (GSHEET_WEBHOOK_URL) {
      try {
        await fetchFn(GSHEET_WEBHOOK_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "PROFILE",
            resellerId,
            full_name,
            business_name,
            phone,
            email,
            city,
            address,
            nif: nif || nifOrCin,
            cin: cin || nifOrCin,
            nif_or_cin: nifOrCin,
            ts: nowUnix(),
          }),
        });
      } catch {}
    }

    return res.json({ ok: true, resellerId, profile: row, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur profile" });
  }
});

// ------------------------------------------------------
// Boutik profile + catalog (reseller-facing)
// ------------------------------------------------------
api.get(
  ["/boutik/profile", "/reseller/boutik/profile", "/reseller/boutik/profil"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

      const profile = getBoutikProfileRow(resellerId);
      const categoryFees = listBoutikCategoryFees({
        resellerId,
        includeDeleted: false,
        includeDisabled: true,
        limit: 500,
      });
      return res.json({ ok: true, resellerId, profile, categoryFees, ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur boutik/profile" });
    }
  }
);

api.post(
  ["/boutik/profile", "/reseller/boutik/profile", "/reseller/boutik/profil"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

      const businessName = toAsciiSafeText(
        req.body.businessName || req.body.business_name || req.body.name || "",
        220
      );
      const businessCategory = toAsciiSafeText(
        req.body.businessCategory || req.body.business_category || req.body.category || "",
        140
      );

      if (!businessName) return res.status(400).json({ error: "businessName requis." });
      if (!businessCategory) return res.status(400).json({ error: "businessCategory requis." });

      const existing = db.prepare(`SELECT * FROM boutik_profiles WHERE reseller_id = ?`).get(resellerId);
      const saved = upsertBoutikProfile({
        resellerId,
        businessName,
        businessCategory,
        posFeePercent: existing?.pos_fee_percent ?? PROVIDERS.moncashPosFeePercent,
        currency: existing?.currency || "USD",
        requireProfile: existing?.require_profile ?? 1,
        useCategoryFees: existing?.use_category_fees ?? 0,
      });

      return res.json({ ok: true, resellerId, profile: saved, ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur boutik/profile save" });
    }
  }
);

api.get(
  ["/boutik/category-fees", "/reseller/boutik/category-fees"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

      const includeDeleted = getIncludeDeleted(req);
      const includeDisabled = toBool(
        req.query.includeDisabled ?? req.query.include_disabled ?? true,
        true
      );
      const category = String(req.query.category || "").trim();
      const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 500);

      const fees = listBoutikCategoryFees({
        resellerId,
        includeDeleted,
        includeDisabled,
        category,
        limit,
      });
      return res.json({ ok: true, resellerId, total: fees.length, categoryFees: fees, ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur boutik/category-fees" });
    }
  }
);

api.get(
  ["/boutik/products", "/reseller/boutik/products", "/reseller/boutik/catalog"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

      const category = String(req.query.category || "").trim();
      const search = String(req.query.search || req.query.q || "").trim();
      const includeDeleted = getIncludeDeleted(req);
      const includeInactive = toBool(
        req.query.includeInactive ?? req.query.include_inactive ?? false,
        false
      );
      const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 500);

      const products = listBoutikProducts({
        resellerId,
        includeDeleted,
        includeInactive,
        category,
        search,
        limit,
      });

      return res.json({
        ok: true,
        resellerId,
        total: products.length,
        products,
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur boutik/products" });
    }
  }
);

api.post(
  ["/boutik/products", "/reseller/boutik/products", "/reseller/boutik/catalog"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      const reseller = getResellerById(resellerId);
      if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

      const product = upsertBoutikProduct({ resellerId, payload: req.body || {} });
      return res.json({ ok: true, resellerId, product, ts: nowUnix() });
    } catch (err) {
      return res.status(400).json({ error: err.message || "Erreur save boutik product" });
    }
  }
);

api.patch(
  ["/boutik/products/:id", "/reseller/boutik/products/:id", "/reseller/boutik/catalog/:id"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      const id = Number(req.params.id);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

      const row = db
        .prepare(`SELECT * FROM boutik_products WHERE id = ? AND reseller_id = ?`)
        .get(id, resellerId);
      if (!row) return res.status(404).json({ error: "Produit introuvable." });

      const fields = [];
      const vals = [];

      if (req.body.barcode != null || req.body.code != null || req.body.sku != null) {
        const barcode = normalizeBoutikBarcode(req.body.barcode ?? req.body.code ?? req.body.sku ?? "");
        if (!barcode) return res.status(400).json({ error: "barcode invalide." });
        fields.push("barcode = ?");
        vals.push(barcode);
      }
      if (req.body.name != null || req.body.productName != null || req.body.product_name != null) {
        const name = toAsciiSafeText(req.body.name ?? req.body.productName ?? req.body.product_name ?? "", 220);
        if (!name) return res.status(400).json({ error: "name invalide." });
        fields.push("name = ?");
        vals.push(name);
      }
      if (req.body.category != null || req.body.categoryName != null) {
        const category = toAsciiSafeText(req.body.category ?? req.body.categoryName ?? "", 120) || "General";
        fields.push("category = ?");
        vals.push(category);
      }
      if (
        req.body.unitPrice != null ||
        req.body.unit_price != null ||
        req.body.price != null ||
        req.body.price_usd != null ||
        req.body.priceUSD != null
      ) {
        const rawPrice =
          req.body.unitPrice ??
          req.body.unit_price ??
          req.body.price ??
          req.body.price_usd ??
          req.body.priceUSD;
        const price = Number(rawPrice);
        if (!Number.isFinite(price) || price <= 0) {
          return res.status(400).json({ error: "unitPrice invalide." });
        }
        fields.push("unit_price = ?");
        vals.push(Number(price.toFixed(2)));
      }
      if (req.body.currency != null) {
        fields.push("currency = ?");
        vals.push(normalizeBoutikCurrency(req.body.currency, "USD"));
      }
      if (req.body.imageUrl != null || req.body.image_url != null || req.body.photo != null) {
        fields.push("image_url = ?");
        vals.push(normalizeBoutikImageUrl(req.body.imageUrl ?? req.body.image_url ?? req.body.photo ?? ""));
      }
      if (req.body.isActive != null || req.body.is_active != null) {
        fields.push("is_active = ?");
        vals.push(toBool(req.body.isActive ?? req.body.is_active, true) ? 1 : 0);
      }
      if (req.body.stockQty != null || req.body.stock_qty != null || req.body.stock != null) {
        const rawStock = req.body.stockQty ?? req.body.stock_qty ?? req.body.stock;
        const stockNum = Number(rawStock);
        if (!Number.isFinite(stockNum) || stockNum < 0) {
          return res.status(400).json({ error: "stockQty invalide." });
        }
        fields.push("stock_qty = ?");
        vals.push(Math.floor(stockNum));
      }

      if (!fields.length) {
        return res.json({ ok: true, resellerId, product: formatBoutikProductRow(row), ts: nowUnix() });
      }

      fields.push("updated_ts = ?");
      vals.push(nowUnix());
      vals.push(id, resellerId);
      db.prepare(`UPDATE boutik_products SET ${fields.join(", ")} WHERE id = ? AND reseller_id = ?`).run(
        ...vals
      );

      const fresh = db
        .prepare(`SELECT * FROM boutik_products WHERE id = ? AND reseller_id = ?`)
        .get(id, resellerId);
      return res.json({ ok: true, resellerId, product: formatBoutikProductRow(fresh), ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur patch boutik product" });
    }
  }
);

api.delete(
  ["/boutik/products/:id", "/reseller/boutik/products/:id", "/reseller/boutik/catalog/:id"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      const id = Number(req.params.id);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

      const row = db
        .prepare(`SELECT * FROM boutik_products WHERE id = ? AND reseller_id = ?`)
        .get(id, resellerId);
      if (!row) return res.status(404).json({ error: "Produit introuvable." });

      const ts = nowUnix();
      db.prepare(
        `UPDATE boutik_products
         SET is_active = 0, deleted_ts = ?, deleted_by = ?, updated_ts = ?
         WHERE id = ? AND reseller_id = ?`
      ).run(ts, "reseller", ts, id, resellerId);

      const fresh = db
        .prepare(`SELECT * FROM boutik_products WHERE id = ? AND reseller_id = ?`)
        .get(id, resellerId);
      return res.json({ ok: true, resellerId, product: formatBoutikProductRow(fresh), ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur delete boutik product" });
    }
  }
);

api.delete(
  ["/boutik/products/barcode/:barcode", "/reseller/boutik/products/barcode/:barcode"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      const barcode = normalizeBoutikBarcode(req.params.barcode || "");
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
      if (!barcode) return res.status(400).json({ error: "barcode invalide." });

      const row = db
        .prepare(`SELECT * FROM boutik_products WHERE reseller_id = ? AND barcode = ?`)
        .get(resellerId, barcode);
      if (!row) return res.status(404).json({ error: "Produit introuvable." });

      const ts = nowUnix();
      db.prepare(
        `UPDATE boutik_products
         SET is_active = 0, deleted_ts = ?, deleted_by = ?, updated_ts = ?
         WHERE reseller_id = ? AND barcode = ?`
      ).run(ts, "reseller", ts, resellerId, barcode);

      const fresh = db
        .prepare(`SELECT * FROM boutik_products WHERE reseller_id = ? AND barcode = ?`)
        .get(resellerId, barcode);
      return res.json({ ok: true, resellerId, product: formatBoutikProductRow(fresh), ts: nowUnix() });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Erreur delete boutik product by barcode" });
    }
  }
);

api.post(
  ["/boutik/sales", "/reseller/boutik/sales", "/pos/boutik/sales"],
  (req, res) => {
    try {
      const resellerId = getResellerIdFromReq(req);
      if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

      const saleRef = toAsciiSafeText(
        req.body.saleRef || req.body.sale_ref || req.body.reference || req.body.id || "",
        120
      );
      const paymentMethod = toAsciiSafeText(
        req.body.paymentMethod || req.body.payment_method || req.body.method || "",
        80
      );
      const lines = Array.isArray(req.body.lines)
        ? req.body.lines
        : Array.isArray(req.body.items)
        ? req.body.items
        : [];
      const currency = normalizeBoutikCurrency(req.body.currency || "USD", "USD");
      const createdAt = req.body.createdAt || req.body.created_at || null;
      const createdTs = req.body.createdTs || req.body.created_ts || null;

      const saved = recordBoutikSale({
        resellerId,
        saleRef,
        paymentMethod,
        lines,
        currency,
        createdAt,
        createdTs,
      });

      return res.json({
        ok: true,
        resellerId,
        sale: saved.sale,
        items: saved.items,
        ts: nowUnix(),
      });
    } catch (err) {
      return res.status(400).json({ error: err.message || "Erreur boutik sale" });
    }
  }
);

// ------------------------------------------------------
// Reseller dashboard (balance + recent topups)
// ------------------------------------------------------
api.get(["/reseller/dashboard", "/reseller/overview"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 60);
    const includeDeleted = getIncludeDeleted(req);
    const moncashPosPricing = getMoncashPosPricing();
    const agentNameFilter = String(req.query.agentName ?? req.query.agent_name ?? "").trim();

    const where = ["reseller_id = ?"];
    const params = [resellerId];
    if (!includeDeleted) where.push("(deleted_ts IS NULL OR deleted_ts = 0)");
    const whereSql = where.join(" AND ");

    const totals = db.prepare(`
      SELECT
        IFNULL(SUM(margin_htg), 0) AS totalProfitHTG,
        IFNULL(SUM(client_amount_htg), 0) AS totalClientHTG
      FROM topups
      WHERE ${whereSql}
        AND status = 'SUCCESS'
    `).get(...params);

    const recentWhere = ["reseller_id = ?"];
    const recentParams = [resellerId];
    if (!includeDeleted) recentWhere.push("(deleted_ts IS NULL OR deleted_ts = 0)");
    if (agentNameFilter) {
      recentWhere.push("LOWER(agent_name) = LOWER(?)");
      recentParams.push(agentNameFilter);
    }
    const recentWhereSql = recentWhere.join(" AND ");

    const recentTopups = db.prepare(`
      SELECT *
      FROM topups
      WHERE ${recentWhereSql}
      ORDER BY created_ts DESC
      LIMIT ?
    `).all(...recentParams, limit);

    const includeMoncashHistory = toBool(
      req.query.includeMoncashHistory ?? req.query.include_moncash_history ?? false,
      false
    );

    const sharedFilters = recentWhereSql;
    const recentTopupsOnly = db.prepare(`
      SELECT
        'TOPUP' AS tx_kind,
        'topups' AS source_table,
        id AS source_id,
        id,
        reseller_id,
        agent_name,
        msisdn AS phone,
        client_amount_htg AS amount_htg,
        sent_amount_htg AS net_htg,
        margin_htg AS fee_htg,
        source,
        status,
        created_at,
        created_ts,
        reloadly_id AS reference,
        NULL AS provider,
        msisdn,
        client_amount_htg,
        sent_amount_htg,
        margin_htg,
        product_type
      FROM topups
      WHERE ${sharedFilters}
      ORDER BY created_ts DESC, id DESC
      LIMIT ?
    `).all(...recentParams, limit);

    let recent = recentTopupsOnly;
    if (includeMoncashHistory) {
      recent = db.prepare(`
        SELECT *
        FROM (
          SELECT
            'TOPUP' AS tx_kind,
            'topups' AS source_table,
            id AS source_id,
            id,
            reseller_id,
            agent_name,
            msisdn AS phone,
            client_amount_htg AS amount_htg,
            sent_amount_htg AS net_htg,
            margin_htg AS fee_htg,
            source,
            status,
            created_at,
            created_ts,
            reloadly_id AS reference,
            NULL AS provider,
            msisdn,
            client_amount_htg,
            sent_amount_htg,
            margin_htg,
            product_type
          FROM topups
          WHERE ${sharedFilters}

          UNION ALL

          SELECT
            'MONCASH_DEPOSIT' AS tx_kind,
            'wallet_recharges' AS source_table,
            id AS source_id,
            id,
            reseller_id,
            agent_name,
            payer_phone AS phone,
            amount_htg AS amount_htg,
            net_credit_htg AS net_htg,
            (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS fee_htg,
            provider AS source,
            status,
            created_at,
            created_ts,
            moncash_reference AS reference,
            provider AS provider,
            payer_phone AS msisdn,
            amount_htg AS client_amount_htg,
            net_credit_htg AS sent_amount_htg,
            (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS margin_htg,
            'moncash_refill' AS product_type
          FROM wallet_recharges
          WHERE ${sharedFilters}

          UNION ALL

          SELECT
            'MONCASH_CASHOUT' AS tx_kind,
            'moncash_cashouts' AS source_table,
            id AS source_id,
            id,
            reseller_id,
            agent_name,
            customer_phone AS phone,
            amount_htg AS amount_htg,
            wallet_debit_htg AS net_htg,
            fee_htg AS fee_htg,
            'moncash_cashout' AS source,
            status,
            created_at,
            created_ts,
            reference AS reference,
            'moncash' AS provider,
            customer_phone AS msisdn,
            amount_htg AS client_amount_htg,
            wallet_debit_htg AS sent_amount_htg,
            fee_htg AS margin_htg,
            'moncash_cashout' AS product_type
          FROM moncash_cashouts
          WHERE ${sharedFilters}
        ) t
        ORDER BY created_ts DESC, source_id DESC
        LIMIT ?
      `).all(...recentParams, ...recentParams, ...recentParams, limit);
    }

    res.json({
      ok: true,
      resellerId: reseller.reseller_id,
      agentName: reseller.agent_name,
      balanceHTG: topupBalanceOf(reseller),
      moncashBalanceHTG: moncashBalanceOf(reseller),
      prefundBalanceHTG: prefundBalanceOf(reseller),
      moncashPosFeePercent: moncashPosPricing.feePercent,
      moncashPosMinFeeHTG: moncashPosPricing.minFeeHTG,
      moncashPosPricing,
      marginPercent: getResellerMarginPercent(reseller),
      totalProfitHTG: Number(totals?.totalProfitHTG || 0),
      totalClientHTG: Number(totals?.totalClientHTG || 0),
      recentKind: includeMoncashHistory ? "all" : "topups",
      recent,
      recentTopups,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur reseller/dashboard" });
  }
});

/* =========================
          AUTH
========================= */
api.post("/auth/register-agent", (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const resellerId = (req.body.resellerId || "").trim();
    const accessCode = (req.body.accessCode || req.body.code || "").trim();
    const agentName = (req.body.agentName || req.body.name || "").trim();
    const pin = (req.body.pin || "").trim();
    const { flags: serviceFlags } = parseServiceFlags(req.body);

    if (!resellerId) return res.status(400).json({ error: "resellerId est requis." });
    if (!accessCode) return res.status(400).json({ error: "accessCode est requis." });
    if (!agentName) return res.status(400).json({ error: "agentName est requis." });
    if (!pin) return res.status(400).json({ error: "PIN est requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const existingForReseller = getAgentLoginByResellerId(resellerId);
    const existingByCodeOrName = db
      .prepare(`SELECT * FROM agent_logins WHERE (access_code = ? OR LOWER(agent_name) = LOWER(?))`)
      .get(accessCode, agentName);

    if (existingForReseller) {
      return res.status(409).json({ error: "Ce reseller a déjà un login (agent_logins) enregistré." });
    }
    if (existingByCodeOrName) {
      return res.status(409).json({ error: "accessCode ou agentName déjà utilisé." });
    }

    const { created_at, created_ts } = nowTimestamps();
    const pinHash = bcrypt.hashSync(pin, 10);

    db.prepare(
      `INSERT INTO agent_logins (
        reseller_id, access_code, agent_name, pin_hash, is_active,
        can_sezapay, can_unibank, can_sogebank, can_esim, can_moncash, can_natcash, can_topup, can_boutik, can_remit, can_carnet_plus, can_transfer,
        created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      resellerId,
      accessCode,
      agentName,
      pinHash,
      1,
      serviceFlags.sezapay ? 1 : 0,
      serviceFlags.unibank ? 1 : 0,
      serviceFlags.sogebank ? 1 : 0,
      serviceFlags.esim ? 1 : 0,
      serviceFlags.moncash ? 1 : 0,
      serviceFlags.natcash ? 1 : 0,
      serviceFlags.topup ? 1 : 0,
      serviceFlags.boutik ? 1 : 0,
      serviceFlags.ria ? 1 : 0,
      serviceFlags.carnetplus ? 1 : 0,
      serviceFlags.transfert ? 1 : 0,
      created_at,
      created_ts
    );

    res.json({
      ok: true,
      resellerId,
      accessCode,
      agentName,
      canCarnetPlus: !!serviceFlags.carnetplus,
      canRemit: !!serviceFlags.ria,
      canTransfer: !!serviceFlags.transfert,
      services: serviceFlags,
      created_at
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur register-agent" });
  }
});

function handleAgentLogin(req, res) {
  try {
    const accessCode = String(req.body.accessCode || req.body.code || "").trim();
    const pin = String(req.body.pin || "").trim();
    const deviceInfo = cleanTrackingText(req.body.deviceInfo || req.headers["x-device-info"] || "", 240);
    const appVersion = cleanTrackingText(req.body.appVersion || req.headers["x-app-version"] || "", 80);
    const platform = cleanTrackingText(req.body.platform || req.headers["x-platform"] || "", 64);

    if (!accessCode) return res.status(400).json({ error: "accessCode requis." });
    if (!pin) return res.status(400).json({ error: "pin requis." });

    const login = getAgentLoginByCode(accessCode);
    if (!login) return res.status(401).json({ error: "Code invalide." });
    if (!login.is_active) return res.status(403).json({ error: "Compte désactivé." });

    const ok = bcrypt.compareSync(pin, login.pin_hash);
    if (!ok) return res.status(401).json({ error: "PIN invalide." });

    const reseller = getResellerById(login.reseller_id);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    const services = serviceFlagsFromLoginRow(login);
    const tracking = createTrackingSessionForLogin({
      resellerId: reseller.reseller_id,
      accessCode,
      req,
      appVersion,
      platform,
      deviceInfo,
    });

    res.json({
      ok: true,
      resellerId: reseller.reseller_id,
      agentName: reseller.agent_name,
      isActive: !!reseller.is_active,
      balanceHTG: topupBalanceOf(reseller),
      moncashBalanceHTG: moncashBalanceOf(reseller),
      prefundBalanceHTG: prefundBalanceOf(reseller),
      canCarnetPlus: !!services.carnetplus,
      canRemit: !!services.ria,
      canTransfer: !!services.transfert,
      services,
      token: tracking.sessionToken,
      sessionToken: tracking.sessionToken,
      sessionId: tracking.sessionId,
      lastSeenTs: tracking.lastSeenTs,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur login" });
  }
}

api.post("/auth/login-agent", handleAgentLogin);
api.post("/auth/login", handleAgentLogin);

api.post(["/reseller/tracking/heartbeat", "/pos/tracking/heartbeat"], (req, res) => {
  if (!requireTrackingSession(req, res)) return;
  try {
    const session = req.trackingSession || {};
    const body = (req.body && typeof req.body === "object") ? req.body : {};
    const requestedReseller = String(body.resellerId || req.headers["x-reseller-id"] || "").trim();
    const resellerId = requestedReseller || String(session.reseller_id || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
    if (String(session.reseller_id || "").trim() !== resellerId) {
      return res.status(403).json({ error: "Session reseller mismatch." });
    }

    const now = nowUnix();
    const ip = getClientIp(req);
    const userAgent = getUserAgent(req);
    const deviceInfo = cleanTrackingText(
      body.deviceInfo || req.headers["x-device-info"] || session.device_info || userAgent || "",
      240
    );
    const appVersion = cleanTrackingText(body.appVersion || req.headers["x-app-version"] || session.app_version || "", 80);
    const platform = cleanTrackingText(body.platform || req.headers["x-platform"] || session.platform || "", 64);
    const appState = cleanTrackingText(body.appState || "", 24);
    const consentVersion = cleanTrackingText(body.consentVersion || "", 40);
    const batteryLevel = parseTrackingNumber(body.batteryLevel, { min: 0, max: 100 });
    const isCharging =
      body.isCharging == null ? null : (toBool(body.isCharging, false) ? 1 : 0);

    db.prepare(
      `UPDATE reseller_sessions
       SET last_seen_ts = ?, ip = ?, user_agent = ?, device_info = ?, app_version = ?, platform = ?, is_active = 1
       WHERE session_token = ?`
    ).run(
      now,
      ip || null,
      userAgent || null,
      deviceInfo || null,
      appVersion || null,
      platform || null,
      String(session.session_token || "")
    );

    db.prepare(
      `UPDATE agent_logins
       SET last_seen_ts = ?, last_ip = ?, last_device = ?, last_session_token = ?
       WHERE reseller_id = ?`
    ).run(
      now,
      ip || null,
      deviceInfo || userAgent || null,
      String(session.session_token || ""),
      resellerId
    );

    const lat = parseTrackingNumber(body.lat ?? body.latitude, { min: -90, max: 90 });
    const lng = parseTrackingNumber(body.lng ?? body.longitude ?? body.lon, { min: -180, max: 180 });
    const accuracyM = parseTrackingNumber(body.accuracy ?? body.accuracyM, { min: 0, max: 50000 });
    const speedMps = parseTrackingNumber(body.speed ?? body.speedMps, { min: 0, max: 300 });
    const headingDeg = parseTrackingNumber(body.heading ?? body.headingDeg, { min: 0, max: 360 });
    const altitudeM = parseTrackingNumber(body.altitude ?? body.altitudeM, { min: -1000, max: 20000 });

    const hasLocation = lat != null && lng != null;
    if (hasLocation) {
      db.prepare(
        `INSERT INTO reseller_location_points (
          reseller_id, session_token, lat, lng, accuracy_m, speed_mps, heading_deg, altitude_m,
          app_state, battery_level, is_charging, consent_version, ip, device_info, created_ts
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        resellerId,
        String(session.session_token || ""),
        lat,
        lng,
        accuracyM,
        speedMps,
        headingDeg,
        altitudeM,
        appState || null,
        batteryLevel,
        isCharging,
        consentVersion || null,
        ip || null,
        deviceInfo || null,
        now
      );

      db.prepare(
        `INSERT INTO reseller_last_locations (
          reseller_id, session_token, lat, lng, accuracy_m, speed_mps, heading_deg, altitude_m,
          app_state, battery_level, is_charging, consent_version, ip, device_info, updated_ts
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(reseller_id) DO UPDATE SET
          session_token=excluded.session_token,
          lat=excluded.lat,
          lng=excluded.lng,
          accuracy_m=excluded.accuracy_m,
          speed_mps=excluded.speed_mps,
          heading_deg=excluded.heading_deg,
          altitude_m=excluded.altitude_m,
          app_state=excluded.app_state,
          battery_level=excluded.battery_level,
          is_charging=excluded.is_charging,
          consent_version=excluded.consent_version,
          ip=excluded.ip,
          device_info=excluded.device_info,
          updated_ts=excluded.updated_ts`
      ).run(
        resellerId,
        String(session.session_token || ""),
        lat,
        lng,
        accuracyM,
        speedMps,
        headingDeg,
        altitudeM,
        appState || null,
        batteryLevel,
        isCharging,
        consentVersion || null,
        ip || null,
        deviceInfo || null,
        now
      );
    }

    const lastLocation = db
      .prepare(`SELECT * FROM reseller_last_locations WHERE reseller_id = ?`)
      .get(resellerId) || null;

    res.json({
      ok: true,
      resellerId,
      sessionId: session.id || null,
      sessionToken: String(session.session_token || ""),
      lastSeenTs: now,
      locationStored: !!hasLocation,
      lastLocation,
      ts: now,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur tracking heartbeat" });
  }
});

api.post(["/reseller/tracking/logout", "/pos/tracking/logout"], (req, res) => {
  if (!requireTrackingSession(req, res)) return;
  try {
    const session = req.trackingSession || {};
    const resellerId = String(session.reseller_id || "").trim();
    const now = nowUnix();
    const ip = getClientIp(req);
    const userAgent = getUserAgent(req);

    db.prepare(
      `UPDATE reseller_sessions
       SET is_active = 0, logout_ts = ?, last_seen_ts = ?, ip = ?, user_agent = ?
       WHERE session_token = ?`
    ).run(
      now,
      now,
      ip || null,
      userAgent || null,
      String(session.session_token || "")
    );

    if (resellerId) {
      db.prepare(
        `UPDATE agent_logins
         SET last_seen_ts = ?, last_ip = ?, last_session_token = ?
         WHERE reseller_id = ?`
      ).run(
        now,
        ip || null,
        String(session.session_token || ""),
        resellerId
      );
    }

    res.json({
      ok: true,
      resellerId: resellerId || null,
      sessionToken: String(session.session_token || ""),
      logoutTs: now,
      ts: now,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur tracking logout" });
  }
});

/* =========================
       RESELLER CRUD (ADMIN)
========================= */
api.get(["/admin/resellers", "/admin/agents", "/admin/reseller-list"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const includeDeleted = getIncludeDeleted(req);
    const rows = db
      .prepare(`
        SELECT * FROM resellers
        ${includeDeleted ? "" : "WHERE (deleted_ts IS NULL OR deleted_ts = 0)"}
        ORDER BY created_ts DESC
      `)
      .all();
    res.json({ total: rows.length, resellers: rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur resellers" });
  }
});

api.get(["/admin/boutik/profiles", "/admin/boutik-profile"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 500);
    const where = [];
    const params = [];
    if (resellerId) {
      where.push("bp.reseller_id = ?");
      params.push(resellerId);
    }

    const rows = db
      .prepare(
        `SELECT
           bp.*,
           r.agent_name
         FROM boutik_profiles bp
         LEFT JOIN resellers r ON r.reseller_id = bp.reseller_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY bp.updated_ts DESC, bp.created_ts DESC
         LIMIT ?`
      )
      .all(...params, limit)
      .map((row) => ({
        ...row,
        pos_fee_percent: normalizeBoutikPosFee(
          row.pos_fee_percent,
          Number(PROVIDERS.moncashPosFeePercent || 0)
        ),
        currency: normalizeBoutikCurrency(row.currency, "USD"),
        require_profile: toBool(row.require_profile, true) ? 1 : 0,
        use_category_fees: toBool(row.use_category_fees, false) ? 1 : 0,
      }));

    return res.json({ ok: true, total: rows.length, profiles: rows, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur admin boutik/profiles" });
  }
});

api.get(["/admin/boutik/profile/:resellerId", "/admin/boutik/profiles/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const profile = getBoutikProfileRow(resellerId);
    const categoryFees = listBoutikCategoryFees({
      resellerId,
      includeDeleted: false,
      includeDisabled: true,
      limit: 500,
    });
    return res.json({ ok: true, resellerId, profile, categoryFees, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur admin boutik/profile" });
  }
});

api.patch(["/admin/boutik/profile/:resellerId", "/admin/boutik/profiles/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const existing = db.prepare(`SELECT * FROM boutik_profiles WHERE reseller_id = ?`).get(resellerId);
    const nextBusinessName = toAsciiSafeText(
      req.body.businessName ??
      req.body.business_name ??
      existing?.business_name ??
      reseller.agent_name ??
      "",
      220
    );
    const nextBusinessCategory = toAsciiSafeText(
      req.body.businessCategory ??
      req.body.business_category ??
      existing?.business_category ??
      "General",
      140
    );
    const nextPosFeePercent = normalizeBoutikPosFee(
      req.body.posFeePercent ?? req.body.pos_fee_percent,
      normalizeBoutikPosFee(existing?.pos_fee_percent, Number(PROVIDERS.moncashPosFeePercent || 0))
    );
    const nextCurrency = normalizeBoutikCurrency(
      req.body.currency ?? existing?.currency ?? "USD",
      "USD"
    );
    const nextRequireProfile = toBool(
      req.body.requireProfile ?? req.body.require_profile ?? existing?.require_profile ?? 1,
      true
    )
      ? 1
      : 0;
    const nextUseCategoryFees = toBool(
      req.body.useCategoryFees ?? req.body.use_category_fees ?? existing?.use_category_fees ?? 0,
      false
    )
      ? 1
      : 0;

    const profile = upsertBoutikProfile({
      resellerId,
      businessName: nextBusinessName,
      businessCategory: nextBusinessCategory,
      posFeePercent: nextPosFeePercent,
      currency: nextCurrency,
      requireProfile: nextRequireProfile,
      useCategoryFees: nextUseCategoryFees,
    });
    const categoryFees = listBoutikCategoryFees({
      resellerId,
      includeDeleted: false,
      includeDisabled: true,
      limit: 500,
    });
    return res.json({ ok: true, resellerId, profile, categoryFees, ts: nowUnix() });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Erreur patch admin boutik/profile" });
  }
});

api.get(["/admin/boutik-category-fees", "/admin/boutik/category-fees"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
    const category = String(req.query.category || "").trim();
    const includeDeleted = getIncludeDeleted(req);
    const includeDisabled = toBool(
      req.query.includeDisabled ?? req.query.include_disabled ?? true,
      true
    );
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 1000);

    const categoryFees = listBoutikCategoryFees({
      resellerId,
      includeDeleted,
      includeDisabled,
      category,
      limit,
    });
    return res.json({
      ok: true,
      total: categoryFees.length,
      resellerId: resellerId || null,
      categoryFees,
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur admin boutik-category-fees" });
  }
});

api.post(["/admin/boutik-category-fees", "/admin/boutik/category-fees"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.body.resellerId || req.body.reseller_id || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const categoryFee = upsertBoutikCategoryFee({
      resellerId,
      category: req.body.category,
      feePercent: req.body.feePercent ?? req.body.fee_percent,
      isEnabled: req.body.isEnabled ?? req.body.is_enabled ?? true,
    });
    return res.json({ ok: true, resellerId, categoryFee, ts: nowUnix() });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Erreur save admin boutik-category-fee" });
  }
});

api.patch(["/admin/boutik-category-fees/:id", "/admin/boutik/category-fees/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

    const row = db.prepare(`SELECT * FROM boutik_category_fees WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Category fee introuvable." });

    const fields = [];
    const vals = [];
    if (req.body.resellerId != null || req.body.reseller_id != null) {
      const resellerId = String(req.body.resellerId ?? req.body.reseller_id ?? "").trim();
      if (!resellerId) return res.status(400).json({ error: "resellerId invalide." });
      fields.push("reseller_id = ?");
      vals.push(resellerId);
    }
    if (req.body.category != null) {
      const category = normalizeBoutikCategory(req.body.category);
      if (!category) return res.status(400).json({ error: "category invalide." });
      fields.push("category = ?");
      vals.push(category);
    }
    if (req.body.feePercent != null || req.body.fee_percent != null) {
      const feePercent = normalizeBoutikPosFee(
        req.body.feePercent ?? req.body.fee_percent,
        null
      );
      if (feePercent == null) return res.status(400).json({ error: "feePercent invalide." });
      fields.push("fee_percent = ?");
      vals.push(feePercent);
    }
    if (req.body.isEnabled != null || req.body.is_enabled != null) {
      fields.push("is_enabled = ?");
      vals.push(toBool(req.body.isEnabled ?? req.body.is_enabled, true) ? 1 : 0);
    }

    if (!fields.length) {
      return res.json({ ok: true, categoryFee: formatBoutikCategoryFeeRow(row), ts: nowUnix() });
    }

    fields.push("updated_ts = ?", "deleted_ts = NULL", "deleted_by = NULL");
    vals.push(nowUnix());
    vals.push(id);

    db.prepare(`UPDATE boutik_category_fees SET ${fields.join(", ")} WHERE id = ?`).run(...vals);
    const fresh = db.prepare(`SELECT * FROM boutik_category_fees WHERE id = ?`).get(id);
    return res.json({ ok: true, categoryFee: formatBoutikCategoryFeeRow(fresh), ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur patch admin boutik-category-fee" });
  }
});

api.delete(["/admin/boutik-category-fees/:id", "/admin/boutik/category-fees/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });
    const row = db.prepare(`SELECT * FROM boutik_category_fees WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Category fee introuvable." });

    const actor = getAdminActor(req);
    const ts = nowUnix();
    db.prepare(
      `UPDATE boutik_category_fees
       SET is_enabled = 0, deleted_ts = ?, deleted_by = ?, updated_ts = ?
       WHERE id = ?`
    ).run(ts, actor, ts, id);

    const fresh = db.prepare(`SELECT * FROM boutik_category_fees WHERE id = ?`).get(id);
    return res.json({ ok: true, categoryFee: formatBoutikCategoryFeeRow(fresh), ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur delete admin boutik-category-fee" });
  }
});

api.get(["/admin/boutik-products", "/admin/boutik/products"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
    const category = String(req.query.category || "").trim();
    const search = String(req.query.search || req.query.q || "").trim();
    const includeDeleted = getIncludeDeleted(req);
    const includeInactive = toBool(
      req.query.includeInactive ?? req.query.include_inactive ?? false,
      false
    );
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 1000);

    const products = listBoutikProducts({
      resellerId,
      includeDeleted,
      includeInactive,
      category,
      search,
      limit,
    });

    return res.json({
      ok: true,
      total: products.length,
      products,
      resellerId: resellerId || null,
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur admin boutik-products" });
  }
});

api.post(["/admin/boutik-products", "/admin/boutik/products"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.body.resellerId || req.body.reseller_id || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const product = upsertBoutikProduct({ resellerId, payload: req.body || {} });
    return res.json({ ok: true, resellerId, product, ts: nowUnix() });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Erreur save admin boutik-product" });
  }
});

api.patch(["/admin/boutik-products/:id", "/admin/boutik/products/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

    const row = db.prepare(`SELECT * FROM boutik_products WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Produit introuvable." });

    const resellerId = String(req.body.resellerId || req.body.reseller_id || row.reseller_id || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const fields = [];
    const vals = [];
    if (req.body.resellerId != null || req.body.reseller_id != null) {
      fields.push("reseller_id = ?");
      vals.push(resellerId);
    }
    if (req.body.barcode != null || req.body.code != null || req.body.sku != null) {
      const barcode = normalizeBoutikBarcode(req.body.barcode ?? req.body.code ?? req.body.sku ?? "");
      if (!barcode) return res.status(400).json({ error: "barcode invalide." });
      fields.push("barcode = ?");
      vals.push(barcode);
    }
    if (req.body.name != null || req.body.productName != null || req.body.product_name != null) {
      const name = toAsciiSafeText(req.body.name ?? req.body.productName ?? req.body.product_name ?? "", 220);
      if (!name) return res.status(400).json({ error: "name invalide." });
      fields.push("name = ?");
      vals.push(name);
    }
    if (req.body.category != null || req.body.categoryName != null) {
      const category = toAsciiSafeText(req.body.category ?? req.body.categoryName ?? "", 120) || "General";
      fields.push("category = ?");
      vals.push(category);
    }
    if (
      req.body.unitPrice != null ||
      req.body.unit_price != null ||
      req.body.price != null ||
      req.body.price_usd != null ||
      req.body.priceUSD != null
    ) {
      const rawPrice =
        req.body.unitPrice ??
        req.body.unit_price ??
        req.body.price ??
        req.body.price_usd ??
        req.body.priceUSD;
      const price = Number(rawPrice);
      if (!Number.isFinite(price) || price <= 0) {
        return res.status(400).json({ error: "unitPrice invalide." });
      }
      fields.push("unit_price = ?");
      vals.push(Number(price.toFixed(2)));
    }
    if (req.body.currency != null) {
      fields.push("currency = ?");
      vals.push(normalizeBoutikCurrency(req.body.currency, "USD"));
    }
    if (req.body.imageUrl != null || req.body.image_url != null || req.body.photo != null) {
      fields.push("image_url = ?");
      vals.push(normalizeBoutikImageUrl(req.body.imageUrl ?? req.body.image_url ?? req.body.photo ?? ""));
    }
    if (req.body.isActive != null || req.body.is_active != null) {
      fields.push("is_active = ?");
      vals.push(toBool(req.body.isActive ?? req.body.is_active, true) ? 1 : 0);
    }

    if (!fields.length) {
      return res.json({ ok: true, product: formatBoutikProductRow(row), ts: nowUnix() });
    }

    fields.push("updated_ts = ?");
    vals.push(nowUnix());
    vals.push(id);

    db.prepare(`UPDATE boutik_products SET ${fields.join(", ")} WHERE id = ?`).run(...vals);
    const fresh = db.prepare(`SELECT * FROM boutik_products WHERE id = ?`).get(id);
    return res.json({ ok: true, product: formatBoutikProductRow(fresh), ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur patch admin boutik-product" });
  }
});

api.delete(["/admin/boutik-products/:id", "/admin/boutik/products/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });
    const row = db.prepare(`SELECT * FROM boutik_products WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Produit introuvable." });

    const actor = getAdminActor(req);
    const ts = nowUnix();
    db.prepare(
      `UPDATE boutik_products
       SET is_active = 0, deleted_ts = ?, deleted_by = ?, updated_ts = ?
       WHERE id = ?`
    ).run(ts, actor, ts, id);

    const fresh = db.prepare(`SELECT * FROM boutik_products WHERE id = ?`).get(id);
    return res.json({ ok: true, product: formatBoutikProductRow(fresh), ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur delete admin boutik-product" });
  }
});

api.post(["/admin/resellers", "/admin/create-reseller"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const agentName = String(req.body.agentName || req.body.name || "").trim();
    const resellerId = String(req.body.resellerId || req.body.reseller_id || slugifyResellerId(agentName)).trim();
    const balance = Number(req.body.balanceHTG ?? req.body.balance_htg ?? INITIAL_BALANCE_HTG);
    const moncashBalance = Number(
      req.body.prefundBalanceHTG ??
      req.body.prefund_balance_htg ??
      req.body.moncashBalanceHTG ??
      req.body.moncash_balance_htg ??
      0
    );
    const isActive = toBool(req.body.isActive ?? req.body.is_active ?? true, true);
    const marginPercentRaw = req.body.marginPercent ?? req.body.margin_percent;
    const marginPercent =
      marginPercentRaw == null ? AGENT_MARGIN_PERCENT : normalizeMarginPercent(marginPercentRaw, AGENT_MARGIN_PERCENT);

    if (!agentName) return res.status(400).json({ error: "agentName requis." });
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const existing = getResellerById(resellerId);
    if (existing) return res.status(409).json({ error: "resellerId existe déjà." });

    const created = createResellerWithStatus(
      resellerId,
      agentName,
      Number(balance || 0),
      isActive,
      marginPercent,
      Number(moncashBalance || 0)
    );
    res.json({ ok: true, reseller: created });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur create reseller" });
  }
});

api.patch(["/admin/resellers/:resellerId", "/admin/agents/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = getResellerById(resellerId);
    if (!row) return res.status(404).json({ error: "Reseller introuvable." });

    const fields = [];
    const vals = [];

    if (req.body.agentName != null) {
      fields.push("agent_name = ?");
      vals.push(String(req.body.agentName || "").trim());
    }
    if (req.body.isActive != null || req.body.is_active != null) {
      fields.push("is_active = ?");
      vals.push(toBool(req.body.isActive ?? req.body.is_active, true) ? 1 : 0);
    }
    if (req.body.setBalanceHTG != null) {
      fields.push("balance_htg = ?");
      vals.push(Number(req.body.setBalanceHTG));
    }
    if (
      req.body.setPrefundBalanceHTG != null ||
      req.body.set_prefund_balance_htg != null ||
      req.body.setMoncashBalanceHTG != null ||
      req.body.set_moncash_balance_htg != null
    ) {
      fields.push("moncash_balance_htg = ?");
      vals.push(
        Number(
          req.body.setPrefundBalanceHTG ??
          req.body.set_prefund_balance_htg ??
          req.body.setMoncashBalanceHTG ??
          req.body.set_moncash_balance_htg
        )
      );
    }
    if (req.body.marginPercent != null || req.body.margin_percent != null || req.body.setMarginPercent != null) {
      fields.push("margin_percent = ?");
      vals.push(
        normalizeMarginPercent(
          req.body.marginPercent ?? req.body.margin_percent ?? req.body.setMarginPercent,
          AGENT_MARGIN_PERCENT
        )
      );
    }

    if (!fields.length) return res.json({ ok: true, reseller: row });

    vals.push(resellerId);
    db.prepare(`UPDATE resellers SET ${fields.join(", ")} WHERE reseller_id = ?`).run(...vals);
    res.json({ ok: true, reseller: getResellerById(resellerId) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur patch reseller" });
  }
});

api.delete(["/admin/resellers/:resellerId", "/admin/agents/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = getResellerById(resellerId);
    if (!row) return res.status(404).json({ error: "Reseller introuvable." });

    const hard = toBool(req.query.hard ?? req.query.hardDelete ?? false, false);
    const actor = getAdminActor(req);
    const ts = nowUnix();

    if (hard) {
      db.prepare(`DELETE FROM topups WHERE reseller_id = ?`).run(resellerId);
      db.prepare(`DELETE FROM wallet_recharges WHERE reseller_id = ?`).run(resellerId);
      db.prepare(`DELETE FROM agent_logins WHERE reseller_id = ?`).run(resellerId);
      db.prepare(`DELETE FROM resellers WHERE reseller_id = ?`).run(resellerId);
      return res.json({ ok: true, hard: true, resellerId });
    }

    db.prepare(`UPDATE resellers SET is_active = 0, deleted_ts = ?, deleted_by = ? WHERE reseller_id = ?`)
      .run(ts, actor, resellerId);
    db.prepare(`UPDATE agent_logins SET is_active = 0, deleted_ts = ?, deleted_by = ? WHERE reseller_id = ?`)
      .run(ts, actor, resellerId);

    res.json({ ok: true, reseller: getResellerById(resellerId) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur delete reseller" });
  }
});

api.patch(["/admin/resellers/:resellerId/restore", "/admin/agents/:resellerId/restore"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = getResellerById(resellerId);
    if (!row) return res.status(404).json({ error: "Reseller introuvable." });

    db.prepare(`UPDATE resellers SET is_active = 1, deleted_ts = NULL, deleted_by = NULL WHERE reseller_id = ?`)
      .run(resellerId);
    db.prepare(`UPDATE agent_logins SET is_active = 1, deleted_ts = NULL, deleted_by = NULL WHERE reseller_id = ?`)
      .run(resellerId);

    res.json({ ok: true, reseller: getResellerById(resellerId) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur restore reseller" });
  }
});

api.post(["/admin/resellers/:resellerId/credit", "/admin/credit-reseller/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const resellerId = String(req.params.resellerId || "").trim();
    const amount = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const wallet = String(req.body.wallet || req.query.wallet || "topup").trim().toLowerCase();

    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
    if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: "amountHTG invalide." });

    const row = getResellerById(resellerId);
    if (!row) return res.status(404).json({ error: "Reseller introuvable." });

    if (["moncash", "mon_cash", "mc", "prefund", "pre_fund", "pf"].includes(wallet)) {
      updateResellerMoncashBalance(resellerId, amount);
    } else {
      updateResellerTopupBalance(resellerId, amount);
    }

    const fresh = getResellerById(resellerId);
    res.json({
      ok: true,
      resellerId,
      wallet: ["moncash", "mon_cash", "mc", "prefund", "pre_fund", "pf"].includes(wallet) ? "prefund" : "topup",
      deltaHTG: amount,
      balanceHTG: topupBalanceOf(fresh),
      moncashBalanceHTG: moncashBalanceOf(fresh),
      prefundBalanceHTG: prefundBalanceOf(fresh),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur credit reseller" });
  }
});

api.get(["/admin/agent-logins", "/admin/logins"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const includeDeleted = getIncludeDeleted(req);
    const rows = db
      .prepare(`
        SELECT * FROM agent_logins
        ${includeDeleted ? "" : "WHERE (deleted_ts IS NULL OR deleted_ts = 0)"}
        ORDER BY created_ts DESC
      `)
      .all();
    res.json({ total: rows.length, logins: rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur agent-logins" });
  }
});

api.get("/admin/reseller-tracking", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const sessionsLimit = clampInt(req.query.sessions, 1, 200, 30);
    const pointsLimit = clampInt(req.query.points, 1, 300, 40);
    const now = nowUnix();

    const reseller = getResellerById(resellerId) || null;
    const login = getAgentLoginByResellerId(resellerId) || null;
    const latestSession = db
      .prepare(
        `SELECT * FROM reseller_sessions
         WHERE reseller_id = ?
         ORDER BY last_seen_ts DESC, login_ts DESC
         LIMIT 1`
      )
      .get(resellerId) || null;
    const sessions = db
      .prepare(
        `SELECT * FROM reseller_sessions
         WHERE reseller_id = ?
         ORDER BY last_seen_ts DESC, login_ts DESC
         LIMIT ?`
      )
      .all(resellerId, sessionsLimit);
    const lastLocation = db
      .prepare(`SELECT * FROM reseller_last_locations WHERE reseller_id = ?`)
      .get(resellerId) || null;
    const recentPoints = db
      .prepare(
        `SELECT * FROM reseller_location_points
         WHERE reseller_id = ?
         ORDER BY created_ts DESC
         LIMIT ?`
      )
      .all(resellerId, pointsLimit);

    const lastSeenTs = Number(
      latestSession?.last_seen_ts ||
      login?.last_seen_ts ||
      login?.last_login_ts ||
      0
    ) || 0;
    const ageSec = lastSeenTs > 0 ? Math.max(0, now - lastSeenTs) : null;
    const status =
      !lastSeenTs
        ? "NO_DATA"
        : (ageSec <= 120 ? "ONLINE" : (ageSec <= 900 ? "RECENT" : "OFFLINE"));

    res.json({
      ok: true,
      resellerId,
      status,
      lastSeenTs,
      lastSeenAgeSec: ageSec,
      reseller,
      login,
      latestSession,
      sessions,
      lastLocation,
      recentPoints,
      ts: now,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur reseller-tracking" });
  }
});

api.get("/admin/reseller-live-locations", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || "").trim();
    const maxAgeSec = clampInt(req.query.maxAgeSec, 30, 86400, 1800);
    const limit = clampInt(req.query.limit, 1, 1000, 200);
    const now = nowUnix();
    const minTs = now - maxAgeSec;

    let rows = [];
    if (resellerId) {
      rows = db
        .prepare(
          `SELECT
             l.*,
             r.agent_name,
             a.last_seen_ts AS login_last_seen_ts,
             a.last_ip AS login_last_ip,
             a.last_device AS login_last_device
           FROM reseller_last_locations l
           LEFT JOIN resellers r ON r.reseller_id = l.reseller_id
           LEFT JOIN agent_logins a ON a.reseller_id = l.reseller_id
           WHERE l.reseller_id = ?
           ORDER BY l.updated_ts DESC
           LIMIT ?`
        )
        .all(resellerId, limit);
    } else {
      rows = db
        .prepare(
          `SELECT
             l.*,
             r.agent_name,
             a.last_seen_ts AS login_last_seen_ts,
             a.last_ip AS login_last_ip,
             a.last_device AS login_last_device
           FROM reseller_last_locations l
           LEFT JOIN resellers r ON r.reseller_id = l.reseller_id
           LEFT JOIN agent_logins a ON a.reseller_id = l.reseller_id
           ORDER BY l.updated_ts DESC
           LIMIT ?`
        )
        .all(limit);
    }

    const filtered = rows
      .filter((r) => Number(r.updated_ts || 0) >= minTs)
      .map((r) => {
        const updatedTs = Number(r.updated_ts || 0);
        const ageSec = updatedTs > 0 ? Math.max(0, now - updatedTs) : null;
        return {
          ...r,
          ageSec,
          live: ageSec != null && ageSec <= 120,
        };
      });

    res.json({
      ok: true,
      total: filtered.length,
      maxAgeSec,
      locations: filtered,
      ts: now,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur reseller-live-locations" });
  }
});

api.post("/admin/agent-logins/reset", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.body.resellerId || "").trim();
    const accessCode = String(req.body.accessCode || req.body.code || "").trim();
    const password = String(req.body.password || req.body.pin || "").trim();
    const isActive = toBool(req.body.isActive ?? req.body.is_active ?? true, true);

    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });
    if (!accessCode) return res.status(400).json({ error: "accessCode requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const existingByCode = db.prepare(
      `SELECT * FROM agent_logins WHERE access_code = ? AND reseller_id != ?`
    ).get(accessCode, resellerId);
    if (existingByCode) return res.status(409).json({ error: "accessCode déjà utilisé." });

    const login = getAgentLoginByResellerId(resellerId);
    const fallbackFlags = login ? serviceFlagsFromLoginRow(login) : {};
    const { flags: serviceFlags, provided: serviceProvided } = parseServiceFlags(req.body, fallbackFlags);
    const { created_at, created_ts } = nowTimestamps();

    if (!login) {
      if (!password) return res.status(400).json({ error: "password requis pour créer un login." });
      const pinHash = bcrypt.hashSync(password, 10);

      db.prepare(
        `INSERT INTO agent_logins (
          reseller_id, access_code, agent_name, pin_hash, is_active,
          can_sezapay, can_unibank, can_sogebank, can_esim, can_moncash, can_natcash, can_topup, can_boutik, can_remit, can_carnet_plus, can_transfer,
          created_at, created_ts, deleted_ts, deleted_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        resellerId,
        accessCode,
        reseller.agent_name,
        pinHash,
        isActive ? 1 : 0,
        serviceFlags.sezapay ? 1 : 0,
        serviceFlags.unibank ? 1 : 0,
        serviceFlags.sogebank ? 1 : 0,
        serviceFlags.esim ? 1 : 0,
        serviceFlags.moncash ? 1 : 0,
        serviceFlags.natcash ? 1 : 0,
        serviceFlags.topup ? 1 : 0,
        serviceFlags.boutik ? 1 : 0,
        serviceFlags.ria ? 1 : 0,
        serviceFlags.carnetplus ? 1 : 0,
        serviceFlags.transfert ? 1 : 0,
        created_at,
        created_ts,
        null,
        null
      );
    } else {
      const fields = ["access_code = ?", "is_active = ?", "deleted_ts = NULL", "deleted_by = NULL"];
      const vals = [accessCode, isActive ? 1 : 0];

      if (password) {
        const pinHash = bcrypt.hashSync(password, 10);
        fields.push("pin_hash = ?");
        vals.push(pinHash);
      }
      for (const f of SERVICE_FLAG_FIELDS) {
        if (!serviceProvided[f.key]) continue;
        fields.push(`${f.column} = ?`);
        vals.push(serviceFlags[f.key] ? 1 : 0);
      }

      vals.push(resellerId);
      db.prepare(`UPDATE agent_logins SET ${fields.join(", ")} WHERE reseller_id = ?`).run(...vals);
    }

    const fresh = getAgentLoginByResellerId(resellerId);
    res.json({
      ok: true,
      login: fresh,
      services: serviceFlagsFromLoginRow(fresh),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur agent-logins reset" });
  }
});

api.get("/admin/carnet-plus/summary", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const startTs = startOfLocalDayTs();
    const endTs = startTs + 86400;

    const totals = db.prepare(`
      SELECT
        COUNT(*) AS total_accounts,
        COALESCE(SUM(balance), 0) AS funds_held
      FROM carnet_plus_accounts
      WHERE (deleted_ts IS NULL OR deleted_ts = 0)
    `).get();
    const today = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN entry_type = 'deposit' THEN amount ELSE 0 END), 0) AS deposits_today,
        COALESCE(SUM(CASE WHEN entry_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS withdrawals_today,
        COUNT(*) AS tx_count_today
      FROM carnet_plus_ledger
      WHERE created_ts >= ? AND created_ts < ?
    `).get(startTs, endTs);
    const agents = db.prepare(`
      SELECT COUNT(*) AS enabled_agents
      FROM agent_logins
      WHERE (deleted_ts IS NULL OR deleted_ts = 0)
        AND is_active = 1
        AND can_carnet_plus = 1
    `).get();

    res.json({
      ok: true,
      summary: {
        totalAccounts: Number(totals.total_accounts || 0),
        fundsHeld: Number(totals.funds_held || 0),
        depositsToday: Number(today.deposits_today || 0),
        withdrawalsToday: Number(today.withdrawals_today || 0),
        txCountToday: Number(today.tx_count_today || 0),
        enabledAgents: Number(agents.enabled_agents || 0),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur Carnet+ summary" });
  }
});

api.get("/admin/carnet-plus/accounts", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const search = String(req.query.search || "").trim().toLowerCase();
    const limit = clampInt(req.query.limit, 1, 500, 250);
    const rows = listCarnetPlusAccounts({ search, limit });

    res.json({
      ok: true,
      total: rows.length,
      accounts: rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur Carnet+ accounts" });
  }
});

api.get("/admin/carnet-plus/accounts/:accountNumber", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const accountNumber = normalizeCarnetAccountNumber(req.params.accountNumber);
    if (!accountNumber) return res.status(400).json({ error: "accountNumber requis." });

    const account = shapeCarnetPlusAccount(getCarnetPlusAccountByNumber(accountNumber));
    if (!account) return res.status(404).json({ error: "Compte Carnet+ introuvable." });

    const limit = clampInt(req.query.limit, 1, 250, 80);
    const ledger = listCarnetPlusLedger({ accountNumber, limit });

    res.json({ ok: true, account, ledger });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur Carnet+ account" });
  }
});

api.post("/admin/carnet-plus/accounts", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const account = createCarnetPlusAccount({
      customerName: req.body.customerName || req.body.name,
      phone: req.body.phone || req.body.phoneNumber,
      pin: req.body.pin || req.body.customerPin,
      ownerResellerId: req.body.ownerResellerId || req.body.resellerId,
      ownerAgentName: req.body.ownerAgentName || req.body.agentName,
    });
    res.json({
      ok: true,
      account,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || "Erreur create Carnet+ account" });
  }
});

api.post("/admin/carnet-plus/transactions", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const result = postCarnetPlusLedgerEntry({
      accountNumber: req.body.accountNumber,
      entryType: req.body.type,
      amount: req.body.amount,
      currency: req.body.currency || "USD",
      verificationMode: req.body.verificationMode,
      verificationRef: req.body.verificationRef,
      customerPin: req.body.customerPin,
      note: req.body.note,
      adminActor: getAdminActor(req),
      actor: {
        resellerId: req.body.agentResellerId || req.body.resellerId,
        accessCode: req.body.agentAccessCode || req.body.accessCode,
        actorName: req.body.agentName || req.body.actorName,
      },
    });

    res.json({
      ok: true,
      account: result.account,
      transaction: result.transaction,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || "Erreur Carnet+ transaction" });
  }
});

api.get("/admin/carnet-plus/ledger", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const accountNumber = normalizeCarnetAccountNumber(req.query.accountNumber);
    const limit = clampInt(req.query.limit, 1, 500, 200);
    const ledger = listCarnetPlusLedger({ accountNumber, limit });

    res.json({ ok: true, total: ledger.length, ledger });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur Carnet+ ledger" });
  }
});

api.get("/admin/carnet-plus/reconciliation", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const days = clampInt(req.query.days, 1, 90, 7);
    const limit = clampInt(req.query.limit, 1, 400, 120);
    const sinceTs = startOfLocalDayTs(new Date(Date.now() - ((days - 1) * 86400000)));

    const rows = db.prepare(`
      SELECT
        strftime('%Y-%m-%d', created_ts, 'unixepoch', 'localtime') AS business_day,
        COALESCE(actor_reseller_id, 'admin') AS actor_reseller_id,
        COALESCE(actor_name, 'admin') AS actor_name,
        COUNT(*) AS tx_count,
        COALESCE(SUM(CASE WHEN entry_type = 'deposit' THEN amount ELSE 0 END), 0) AS deposits,
        COALESCE(SUM(CASE WHEN entry_type = 'withdrawal' THEN amount ELSE 0 END), 0) AS withdrawals,
        COALESCE(SUM(CASE
          WHEN entry_type = 'deposit' THEN amount
          WHEN entry_type = 'withdrawal' THEN -amount
          ELSE 0
        END), 0) AS net_flow
      FROM carnet_plus_ledger
      WHERE created_ts >= ?
      GROUP BY business_day, actor_reseller_id, actor_name
      ORDER BY business_day DESC, actor_name ASC
      LIMIT ?
    `).all(sinceTs, limit);

    res.json({ ok: true, total: rows.length, rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur Carnet+ reconciliation" });
  }
});

api.get(["/pos/carnet-plus/snapshot", "/reseller/carnet-plus/snapshot"], (req, res) => {
  try {
    if (!hasCarnetPlusAccess(req)) {
      return res.status(403).json({ error: "Accès Carnet+ désactivé pour cet agent." });
    }

    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    if (!reseller.is_active) return res.status(403).json({ error: "Reseller désactivé." });

    const limit = clampInt(req.query.limit, 1, 500, 400);
    const snapshot = buildCarnetPlusSnapshot({ ownerResellerId: resellerId, limit });
    return res.json({
      ok: true,
      resellerId,
      agentName: reseller.agent_name,
      accounts: snapshot.accounts,
      ledger: snapshot.ledger,
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur snapshot Carnet+" });
  }
});

api.post(["/pos/carnet-plus/deposit", "/reseller/carnet-plus/deposit"], (req, res) => {
  try {
    if (!hasCarnetPlusAccess(req)) {
      return res.status(403).json({ error: "Accès Carnet+ désactivé pour cet agent." });
    }

    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    if (!reseller.is_active) return res.status(403).json({ error: "Reseller désactivé." });

    const agentName = String(req.body.agentName || reseller.agent_name || "Agent").trim();
    const accountNumber = normalizeCarnetAccountNumber(req.body.accountNumber);
    let account = accountNumber ? getCarnetPlusAccountByNumber(accountNumber) : null;

    if (account) {
      if (String(account.owner_reseller_id || "").trim() !== resellerId) {
        return res.status(403).json({ error: "Ce compte Carnet+ appartient à un autre business." });
      }
    } else {
      account = createCarnetPlusAccount({
        customerName: req.body.customerName || req.body.name,
        phone: req.body.phone || req.body.phoneNumber,
        pin: req.body.pin || req.body.customerPin,
        ownerResellerId: resellerId,
        ownerAgentName: agentName,
      });
    }

    const result = postCarnetPlusLedgerEntry({
      accountNumber: account.account_number,
      entryType: "deposit",
      amount: req.body.amount,
      currency: req.body.currency || "USD",
      verificationMode: "cash",
      note: req.body.note,
      ownerResellerId: resellerId,
      actor: {
        resellerId,
        accessCode: req.body.accessCode,
        actorName: agentName,
      },
    });

    return res.json({
      ok: true,
      resellerId,
      account: result.account,
      transaction: result.transaction,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Erreur dépôt Carnet+" });
  }
});

api.post(["/pos/carnet-plus/withdrawal", "/reseller/carnet-plus/withdrawal"], (req, res) => {
  try {
    if (!hasCarnetPlusAccess(req)) {
      return res.status(403).json({ error: "Accès Carnet+ désactivé pour cet agent." });
    }

    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    if (!reseller.is_active) return res.status(403).json({ error: "Reseller désactivé." });

    const accountNumber = normalizeCarnetAccountNumber(req.body.accountNumber);
    if (!accountNumber) return res.status(400).json({ error: "accountNumber requis." });

    const result = postCarnetPlusLedgerEntry({
      accountNumber,
      entryType: "withdrawal",
      amount: req.body.amount,
      currency: req.body.currency || "USD",
      verificationMode: req.body.verificationMode,
      verificationRef: req.body.verificationRef,
      customerPin: req.body.customerPin,
      note: req.body.note,
      ownerResellerId: resellerId,
      actor: {
        resellerId,
        accessCode: req.body.accessCode,
        actorName: req.body.agentName || reseller.agent_name || "Agent",
      },
    });

    return res.json({
      ok: true,
      resellerId,
      account: result.account,
      transaction: result.transaction,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Erreur retrait Carnet+" });
  }
});

/* =========================
    PROVIDERS SETTINGS (ADMIN)
========================= */
api.get(
  ["/admin/providers", "/admin/provider-flags", "/admin/config/providers", "/providers"],
  (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const eff = getEffectiveProviders();
      res.json({
        ok: true,
        providers: eff,
        persisted: {
          providerMode: PROVIDERS.providerMode,
          reloadlyEnabled: !!PROVIDERS.reloadlyEnabled,
          dingEnabled: !!PROVIDERS.dingEnabled,
          moncashPosFeePercent: PROVIDERS.moncashPosFeePercent,
          moncashPosMinFeeHTG: PROVIDERS.moncashPosMinFeeHTG,
        },
        configured: {
          reloadly: !!RELOADLY_CONFIGURED,
          ding: !!DING_CONFIGURED,
        },
        ts: nowUnix(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur providers" });
    }
  }
);

api.post(
  ["/admin/providers", "/admin/provider-flags", "/admin/config/providers", "/providers"],
  (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const mode = req.body.providerMode ?? req.body.mode ?? null;
      const reloadlyEnabled = req.body.reloadlyEnabled;
      const dingEnabled = req.body.dingEnabled;
      const moncashPosFeePercent = req.body.moncashPosFeePercent;
      const moncashPosMinFeeHTG = req.body.moncashPosMinFeeHTG;

      if (mode != null) setProviderMode(mode);
      if (reloadlyEnabled != null) setProviderToggle("reloadlyEnabled", reloadlyEnabled);
      if (dingEnabled != null) setProviderToggle("dingEnabled", dingEnabled);
      if (moncashPosFeePercent != null) setProviderNumber("moncashPosFeePercent", moncashPosFeePercent, PROVIDERS.moncashPosFeePercent);
      if (moncashPosMinFeeHTG != null) setProviderNumber("moncashPosMinFeeHTG", moncashPosMinFeeHTG, PROVIDERS.moncashPosMinFeeHTG);

      const eff = getEffectiveProviders();
      res.json({ ok: true, providers: eff, persisted: { ...PROVIDERS }, ts: nowUnix() });
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur update providers" });
    }
  }
);

/* =========================
        TOPUP (CORE)
========================= */
function normalizeProductType(raw, fallback = "airtime") {
  const s = String(raw || "").trim().toLowerCase();
  if (["data", "bundle", "internet", "forfait"].includes(s)) return "data";
  if (["airtime", "topup", "recharge"].includes(s)) return "airtime";
  return fallback;
}

async function sendTopupReloadly({ operatorId, local8, amountHTG }) {
  const token = await getAccessToken();

  const payload = {
    operatorId: Number(operatorId),
    amount: Number(amountHTG),
    useLocalAmount: true,
    recipientPhone: { countryCode: "HT", number: String(local8) }, // ✅ local 8 digits only
  };

  const r = await fetchFn(`${AIRTIME_BASE}/topups`, {
    method: "POST",
    headers: {
      Accept: "application/com.reloadly.topups-v1+json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  const txt = await r.text();
  let data = {};
  try { data = JSON.parse(txt); } catch { data = { raw: txt }; }

  if (!r.ok) {
    const e = new Error(`Reloadly topup failed: HTTP ${r.status} ${safePreview(txt, 1200)}`);
    e._reloadlyStatus = r.status;
    e._reloadlyData = data;
    throw e;
  }

  return data;
}

function operatorHintFromName(name) {
  const s = String(name || "").toLowerCase();
  if (s.includes("digicel")) return "DIGICEL";
  if (s.includes("natcom")) return "NATCOM";
  return null;
}

async function trySendTopupViaProvider(provider, ctx) {
  const { msisdnRaw, operator, local8, sentAmountHTG, distributorRef } = ctx;

  if (provider === "reloadly") {
    const out = await sendTopupReloadly({
      operatorId: operator.id,
      local8,
      amountHTG: sentAmountHTG,
    });

    const rechargeId = out?.transactionId || out?.id || out?.topupId || null;
    const requestedAmount = out?.requestedAmount || null;
    const deliveredAmount = out?.deliveredAmount || null;

    const amountUsd =
      Number(requestedAmount?.amount) ||
      Number(deliveredAmount?.amount) ||
      Number(out?.requestedAmountAmount) ||
      null;

    const currency =
      requestedAmount?.currencyCode ||
      deliveredAmount?.currencyCode ||
      out?.requestedAmountCurrencyCode ||
      out?.deliveredAmountCurrencyCode ||
      "USD";

    return {
      ok: true,
      provider: "reloadly",
      ref: rechargeId || ("RL_" + Date.now()),
      status: out?.status || "SUCCESS",
      reloadly: { raw: out, amountUsd: amountUsd, currency },
    };
  }

  if (provider === "ding") {
    const hint = operatorHintFromName(operator?.name) || ctx.operatorHint || null;
    if (!hint) throw new Error("Impossible de déterminer l'opérateur pour Ding (operatorHint).");

    const fx = Number(FALLBACK_FX_HTG_PER_UNIT || 130);
    const sendValueUsd = Number(sentAmountHTG) / fx;

    // Pre-check with validateOnly so unsupported amounts fail without billing.
    try {
      await sendTopupForHT_DING({
        phoneDigits: msisdnRaw,
        sendValueUsd,
        distributorRef: String(distributorRef || "").slice(0, 20) + "_VAL_" + Date.now(),
        validateOnly: true,
        operatorHint: hint,
      });
    } catch (e) {
      if (isDingSendValueOutOfRangeError(e)) {
        const usd = asMoney2(sendValueUsd) || Number(sendValueUsd || 0);
        const netHtg = asMoney2(Number(usd || 0) * fx) || Number(sentAmountHTG || 0);
        throw new Error(
          "Montant Ding non supporte pour " + hint +
          ". Net envoye " + Number(netHtg || 0).toFixed(0) +
          " HTG (~" + Number(usd || 0).toFixed(2) +
          " USD). Choisissez un autre montant."
        );
      }
      throw e;
    }

    let ding;
    try {
      ding = await sendTopupForHT_DING({
        phoneDigits: msisdnRaw,
        sendValueUsd,
        distributorRef,
        validateOnly: false,
        operatorHint: hint,
      });
    } catch (e) {
      if (isDingSendValueOutOfRangeError(e)) {
        const usd = asMoney2(sendValueUsd) || Number(sendValueUsd || 0);
        const netHtg = asMoney2(Number(usd || 0) * fx) || Number(sentAmountHTG || 0);
        throw new Error(
          "Montant Ding non supporte pour " + hint +
          ". Net envoye " + Number(netHtg || 0).toFixed(0) +
          " HTG (~" + Number(usd || 0).toFixed(2) +
          " USD). Choisissez un autre montant."
        );
      }
      throw e;
    }

    return {
      ok: true,
      provider: "ding",
      ref: ding.transferRef || ding.distributorRef || ("DING_" + Date.now()),
      status: ding.status || "Submitted",
      ding,
    };
  }

  throw new Error("Provider inconnu: " + provider);
}

async function processTopupHT({
  req,
  resellerId,
  agentName,
  msisdnRaw,
  clientAmountHTG,
  forceProvider,
  productType = "airtime",
}) {
  const reseller = getResellerById(resellerId);
  if (!reseller) throw new Error("Reseller introuvable.");
  if (!reseller.is_active) throw new Error("Reseller désactivé.");
  const normalizedProductType = normalizeProductType(
    req?.body?.productType ?? req?.body?.serviceType ?? productType,
    "airtime"
  );

  const gross = Number(clientAmountHTG);
  if (!Number.isFinite(gross) || gross <= 0) throw new Error("Montant HTG invalide.");

  const marginPercent = getResellerMarginPercent(reseller);
  const margin = Number((gross * (marginPercent / 100)).toFixed(2));
  const sent = Number((gross - margin).toFixed(2));
  if (sent <= 0) throw new Error("Montant net (après commission) invalide.");

  const currentBal = Number(reseller.balance_htg || 0);
  if (currentBal < sent) throw new Error(`Solde insuffisant. Balance=${currentBal} HTG, requis=${sent} HTG.`);

  const detected = await autoDetectOperatorHT(msisdnRaw);
  const operator = detected.operator;
  const local8 = detected.local8;

  const eff = getEffectiveProviders();
  const sequence = buildProviderSequence({ forceProvider, eff });

  let lastErr = null;
  let success = null;

  for (const p of sequence) {
    if (!isProviderAllowed(p, { eff })) continue;
    try {
      success = await trySendTopupViaProvider(p, {
        msisdnRaw,
        operator,
        local8,
        sentAmountHTG: sent,
        operatorHint: operatorHintFromName(operator?.name),
        distributorRef: `SZC_${resellerId}_${Date.now()}`,
      });
      break;
    } catch (e) {
      lastErr = e;
    }
  }

  if (!success) throw lastErr || new Error("Aucun provider disponible.");

  updateResellerBalance(resellerId, -sent);

  const { created_at, created_ts } = nowTimestamps();

  let reloadlyId = null;
  let reloadlyAmountUsd = null;
  let reloadlyProfitUsd = null;
  let reloadlyCurrency = null;
  let source = success.provider;

  if (success.provider === "reloadly") {
    reloadlyId = success.ref;
    reloadlyAmountUsd = success.reloadly?.amountUsd ?? null;
    reloadlyCurrency = success.reloadly?.currency ?? "USD";
    reloadlyProfitUsd = null;
  } else if (success.provider === "ding") {
    reloadlyId = success.ref;
    reloadlyAmountUsd = asMoney2(Number(sent) / Number(FALLBACK_FX_HTG_PER_UNIT || 130));
    reloadlyCurrency = "USD";
    reloadlyProfitUsd = null;
  }

  getInsertTopupStmt().run(
    resellerId,
    agentName || reseller.agent_name || "Agent",
    String(msisdnRaw),
    Number(gross),
    Number(sent),
    Number(sent),
    Number(margin),
    normalizedProductType,
    operator?.name || null,
    reloadlyId,
    reloadlyAmountUsd,
    reloadlyProfitUsd,
    reloadlyCurrency,
    source,
    "SUCCESS",
    created_at,
    created_ts
  );

  const newBal = getResellerById(resellerId)?.balance_htg ?? null;

  if (GSHEET_WEBHOOK_URL) {
    try {
      await fetchFn(GSHEET_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "TOPUP",
          resellerId,
          agentName: agentName || reseller.agent_name,
          msisdn: msisdnRaw,
          grossHTG: gross,
          marginPercent,
          sentHTG: sent,
          marginHTG: margin,
          productType: normalizedProductType,
          operatorName: operator?.name || null,
          provider: success.provider,
          ref: success.ref,
          created_ts,
        }),
      });
    } catch {}
  }

  return {
    ok: true,
    resellerId,
    agentName: agentName || reseller.agent_name,
    msisdn: detected.fullMsisdn,
    local: local8,
    operatorId: operator?.id,
    operatorName: operator?.name,
    grossHTG: gross,
    marginPercent,
    sentHTG: sent,
    marginHTG: margin,
    productType: normalizedProductType,
    provider: success.provider,
    providerRef: success.ref,
    status: success.status,
    balanceHTG: newBal,
    raw: success.provider === "reloadly" ? success.reloadly?.raw : success.ding?.raw,
  };
}

// Reseller-facing
api.post(["/topup/ht", "/reseller/topup/ht", "/reseller/topup", "/topup"], async (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
    const msisdn = String(req.body.msisdn || req.body.phone || "").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const forceProvider = req.body.forceProvider || null;
    const productType = normalizeProductType(req.body.productType ?? req.body.serviceType ?? "airtime", "airtime");

    if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

    const out = await processTopupHT({
      req,
      resellerId,
      agentName,
      msisdnRaw: msisdn,
      clientAmountHTG: amountHTG,
      forceProvider,
      productType,
    });

    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur topup" });
  }
});

// Reseller-facing data aliases
api.post(["/data/ht", "/reseller/data/ht", "/reseller/data-topup"], async (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
    const msisdn = String(req.body.msisdn || req.body.phone || "").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const forceProvider = req.body.forceProvider || null;
    const productType = normalizeProductType(req.body.productType ?? req.body.serviceType ?? "data", "data");

    if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

    const out = await processTopupHT({
      req,
      resellerId,
      agentName,
      msisdnRaw: msisdn,
      clientAmountHTG: amountHTG,
      forceProvider,
      productType,
    });

    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur data topup" });
  }
});

// Admin-facing aliases your UI calls
api.post(
  ["/admin/topup", "/admin/send-topup", "/admin/super-topup", "/admin/topups/send"],
  async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const resellerId = getResellerIdFromReq(req);
      const reseller = getResellerById(resellerId);
      const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
      const msisdn = String(req.body.msisdn || req.body.phone || "").trim();
      const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
      const forceProvider = req.body.forceProvider || null;
      const productType = normalizeProductType(req.body.productType ?? req.body.serviceType ?? "airtime", "airtime");

      if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
      if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

      const out = await processTopupHT({
        req,
        resellerId,
        agentName,
        msisdnRaw: msisdn,
        clientAmountHTG: amountHTG,
        forceProvider,
        productType,
      });

      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur admin topup" });
    }
  }
);

// Admin-facing data aliases
api.post(
  ["/admin/data-topup", "/admin/send-data", "/admin/super-data", "/admin/data/send"],
  async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const resellerId = getResellerIdFromReq(req);
      const reseller = getResellerById(resellerId);
      const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
      const msisdn = String(req.body.msisdn || req.body.phone || "").trim();
      const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
      const forceProvider = req.body.forceProvider || null;
      const productType = normalizeProductType(req.body.productType ?? req.body.serviceType ?? "data", "data");

      if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
      if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

      const out = await processTopupHT({
        req,
        resellerId,
        agentName,
        msisdnRaw: msisdn,
        clientAmountHTG: amountHTG,
        forceProvider,
        productType,
      });

      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur admin data topup" });
    }
  }
);

/* =========================
     TOPUPS / HISTORY (ADMIN)
========================= */
api.get(["/admin/topups", "/admin/history", "/admin/transactions"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const includeDeleted = getIncludeDeleted(req);
    const pathNow = String(req.path || "");
    const isTransactionsPath = pathNow.endsWith("/admin/transactions");
    const isHistoryAliasPath = pathNow.endsWith("/admin/history");
    // Topup historique remains topups-only by default.
    // Unified history can be requested on /admin/transactions or /admin/history via includeMoncash=1.
    const includeMoncashRequested = toBool(
      req.query.includeMoncash ?? req.query.include_moncash ?? req.query.unified ?? false,
      false
    );
    const includeMoncash = includeMoncashRequested && (isTransactionsPath || isHistoryAliasPath);

    // Backward-compatible behavior for /admin/topups and /admin/history.
    if (!includeMoncash) {
      const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);
      const rows = db
        .prepare(`
          SELECT * FROM topups
          ${includeDeleted ? "" : "WHERE (deleted_ts IS NULL OR deleted_ts = 0)"}
          ORDER BY created_ts DESC
          LIMIT ?
        `)
        .all(limit);
      return res.json({
        ok: true,
        total: rows.length,
        topups: rows,
        history: rows,
        transactions: rows,
        ts: nowUnix(),
      });
    }

    // Unified transactions view for admin dashboard:
    // topups + MonCash deposits + MonCash cashouts.
    const perPage = clampInt(
      req.query.perPage ?? req.query.per_page ?? req.query.limit,
      1,
      MAX_LIST_LIMIT,
      30
    );
    const page = clampInt(req.query.page, 1, 1_000_000, 1);
    const offset = (page - 1) * perPage;
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
    const status = String(req.query.status || "").trim().toUpperCase();
    const phoneDigits = String(
      req.query.phone || req.query.msisdn || req.query.search || req.query.q || ""
    ).replace(/\D/g, "");
    const kindRaw = String(
      req.query.kind || req.query.txKind || req.query.tx_kind || req.query.type || ""
    )
      .trim()
      .toUpperCase();
    const kindMap = {
      TOPUP: "TOPUP",
      MONCASH_DEPOSIT: "MONCASH_DEPOSIT",
      DEPOSIT: "MONCASH_DEPOSIT",
      MONCASH_CASHOUT: "MONCASH_CASHOUT",
      CASHOUT: "MONCASH_CASHOUT",
    };
    const txKind = kindMap[kindRaw] || "";

    const parseDateToUnix = (raw, { endOfDay = false } = {}) => {
      const s = String(raw || "").trim();
      if (!s) return null;
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        if (endOfDay) d.setHours(23, 59, 59, 999);
        else d.setHours(0, 0, 0, 0);
      }
      return Math.floor(d.getTime() / 1000);
    };

    const startTs = parseDateToUnix(req.query.startDate ?? req.query.start_date);
    const endTs = parseDateToUnix(req.query.endDate ?? req.query.end_date, {
      endOfDay: true,
    });

    const phoneSqlFor = (col) =>
      `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(IFNULL(${col}, ''), '+', ''), ' ', ''), '-', ''), '(', ''), ')', '') LIKE ?`;

    const buildWhere = (phoneCol) => {
      const where = [];
      const params = [];
      if (!includeDeleted) where.push("(deleted_ts IS NULL OR deleted_ts = 0)");
      if (status) {
        where.push("UPPER(status) = ?");
        params.push(status);
      }
      if (resellerId) {
        where.push("reseller_id = ?");
        params.push(resellerId);
      }
      if (phoneDigits) {
        where.push(phoneSqlFor(phoneCol));
        params.push(`%${phoneDigits}%`);
      }
      if (startTs != null) {
        where.push("created_ts >= ?");
        params.push(startTs);
      }
      if (endTs != null) {
        where.push("created_ts <= ?");
        params.push(endTs);
      }
      return {
        sql: where.length ? `WHERE ${where.join(" AND ")}` : "",
        params,
      };
    };

    const unionParts = [];
    const unionParams = [];

    if (!txKind || txKind === "TOPUP") {
      const f = buildWhere("msisdn");
      unionParts.push(`
        SELECT
          'TOPUP' AS tx_kind,
          'topups' AS source_table,
          id AS source_id,
          id,
          reseller_id,
          agent_name,
          msisdn AS phone,
          client_amount_htg AS amount_htg,
          sent_amount_htg AS net_htg,
          margin_htg AS fee_htg,
          source,
          status,
          created_at,
          created_ts,
          deleted_ts,
          deleted_by,
          reloadly_id AS reference,
          NULL AS provider,
          msisdn,
          client_amount_htg,
          sent_amount_htg,
          margin_htg,
          product_type
        FROM topups
        ${f.sql}
      `);
      unionParams.push(...f.params);
    }

    if (!txKind || txKind === "MONCASH_DEPOSIT") {
      const f = buildWhere("payer_phone");
      unionParts.push(`
        SELECT
          'MONCASH_DEPOSIT' AS tx_kind,
          'wallet_recharges' AS source_table,
          id AS source_id,
          id,
          reseller_id,
          agent_name,
          payer_phone AS phone,
          amount_htg AS amount_htg,
          net_credit_htg AS net_htg,
          (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS fee_htg,
          provider AS source,
          status,
          created_at,
          created_ts,
          deleted_ts,
          deleted_by,
          moncash_reference AS reference,
          provider AS provider,
          payer_phone AS msisdn,
          amount_htg AS client_amount_htg,
          net_credit_htg AS sent_amount_htg,
          (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS margin_htg,
          'moncash_refill' AS product_type
        FROM wallet_recharges
        ${f.sql}
      `);
      unionParams.push(...f.params);
    }

    if (!txKind || txKind === "MONCASH_CASHOUT") {
      const f = buildWhere("customer_phone");
      unionParts.push(`
        SELECT
          'MONCASH_CASHOUT' AS tx_kind,
          'moncash_cashouts' AS source_table,
          id AS source_id,
          id,
          reseller_id,
          agent_name,
          customer_phone AS phone,
          amount_htg AS amount_htg,
          wallet_debit_htg AS net_htg,
          fee_htg AS fee_htg,
          'moncash_cashout' AS source,
          status,
          created_at,
          created_ts,
          deleted_ts,
          deleted_by,
          reference AS reference,
          'moncash' AS provider,
          customer_phone AS msisdn,
          amount_htg AS client_amount_htg,
          wallet_debit_htg AS sent_amount_htg,
          fee_htg AS margin_htg,
          'moncash_cashout' AS product_type
        FROM moncash_cashouts
        ${f.sql}
      `);
      unionParams.push(...f.params);
    }

    if (!unionParts.length) {
      return res.json({
        ok: true,
        total: 0,
        page,
        perPage,
        transactions: [],
        topups: [],
        history: [],
        ts: nowUnix(),
      });
    }

    const unionSql = unionParts.join("\nUNION ALL\n");
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS total FROM (${unionSql}) t`)
      .get(...unionParams);
    const rows = db
      .prepare(`
        SELECT *
        FROM (${unionSql}) t
        ORDER BY created_ts DESC, source_id DESC
        LIMIT ?
        OFFSET ?
      `)
      .all(...unionParams, perPage, offset);

    return res.json({
      ok: true,
      total: Number(totalRow?.total || 0),
      page,
      perPage,
      transactions: rows,
      // Keep legacy keys so older UIs continue to render.
      topups: rows,
      history: rows,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur transactions" });
  }
});

api.delete(["/admin/topups/:id", "/admin/history/:id", "/admin/transactions/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

    const row = db.prepare(`SELECT * FROM topups WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Topup introuvable." });

    const actor = getAdminActor(req);
    const ts = nowUnix();

    db.prepare(`UPDATE topups SET deleted_ts = ?, deleted_by = ? WHERE id = ?`).run(ts, actor, id);
    res.json({ ok: true, topup: db.prepare(`SELECT * FROM topups WHERE id = ?`).get(id) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur delete topup" });
  }
});

api.get(["/admin/esim-transactions", "/admin/esim/orders"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim();
    const status = String(req.query.status || "").trim().toUpperCase();
    const search = String(req.query.search || req.query.q || "").trim().toLowerCase();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);
    const includeDeleted = getIncludeDeleted(req);

    const where = [];
    const params = [];

    if (!includeDeleted) where.push(`(e.deleted_ts IS NULL OR e.deleted_ts = 0)`);
    if (resellerId) {
      where.push(`e.reseller_id = ?`);
      params.push(resellerId);
    }
    if (status) {
      where.push(`UPPER(IFNULL(e.status,'')) = ?`);
      params.push(status);
    }
    if (search) {
      const like = `%${search}%`;
      where.push(`(
        LOWER(IFNULL(e.tx_ref,'')) LIKE ?
        OR LOWER(IFNULL(e.reseller_id,'')) LIKE ?
        OR LOWER(IFNULL(e.agent_name,'')) LIKE ?
        OR LOWER(IFNULL(e.package_id,'')) LIKE ?
        OR LOWER(IFNULL(e.package_name,'')) LIKE ?
        OR LOWER(IFNULL(e.airalo_order_id,'')) LIKE ?
        OR LOWER(IFNULL(e.airalo_iccid,'')) LIKE ?
      )`);
      params.push(like, like, like, like, like, like, like);
    }

    const sql = `
      SELECT
        e.*,
        r.agent_name AS reseller_agent_name
      FROM esim_transactions e
      LEFT JOIN resellers r ON r.reseller_id = e.reseller_id
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY e.created_ts DESC, e.id DESC
      LIMIT ?
    `;
    params.push(limit);

    const rows = db.prepare(sql).all(...params).map((row) => ({
      ...row,
      agent_name: row.agent_name || row.reseller_agent_name || null,
    }));

    res.json({
      ok: true,
      total: rows.length,
      transactions: rows,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur esim-transactions" });
  }
});

/* =========================
      REMITTANCES (ADMIN)
========================= */
api.get("/admin/remittances", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const status = String(req.query.status || "").trim().toUpperCase();
    const mtcn = String(req.query.mtcn || "").trim();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);

    const where = [];
    const params = [];
    if (status) { where.push(`UPPER(status)=?`); params.push(status); }
    if (mtcn) { where.push(`mtcn = ?`); params.push(mtcn); }

    const sql = `
      SELECT * FROM remittances
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_ts DESC
      LIMIT ?
    `;
    params.push(limit);
    const rows = db.prepare(sql).all(...params);
    res.json({ total: rows.length, remittances: rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur remittances" });
  }
});

api.post("/admin/remittances", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const mtcn = String(req.body.mtcn || "").trim();
    const senderName = String(req.body.senderName || req.body.sender_name || "").trim();
    const senderPhone = String(req.body.senderPhone || req.body.sender_phone || "").trim();
    const receiverName = String(req.body.receiverName || req.body.receiver_name || "").trim();
    const receiverPhone = String(req.body.receiverPhone || req.body.receiver_phone || "").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const notes = String(req.body.notes || "").trim();

    let finalMTCN = mtcn || generateMTCN();
    let tries = 0;
    while (db.prepare(`SELECT 1 FROM remittances WHERE mtcn = ?`).get(finalMTCN) && tries < 5) {
      finalMTCN = generateMTCN();
      tries++;
    }
    if (!finalMTCN) return res.status(500).json({ error: "MTCN generation failed." });

    const { created_at, created_ts } = nowTimestamps();
    const created_by = getAdminActor(req);

    db.prepare(
      `INSERT INTO remittances (
        mtcn, sender_name, sender_phone, receiver_name, receiver_phone,
        amount_htg, status, notes, created_at, created_ts, updated_ts, created_by
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      finalMTCN,
      senderName || null,
      senderPhone || null,
      receiverName || null,
      receiverPhone || null,
      Number.isFinite(amountHTG) && amountHTG > 0 ? amountHTG : null,
      "PENDING",
      notes || null,
      created_at,
      created_ts,
      created_ts,
      created_by
    );

    const row = db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(finalMTCN);
    res.json({ ok: true, remittance: row });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur create remittance" });
  }
});

api.patch("/admin/remittances/:id", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

    const status = String(req.body.status || "").trim().toUpperCase();
    const allowed = ["PENDING", "RECEIVED", "PAID", "CANCELLED"];
    if (status && !allowed.includes(status)) {
      return res.status(400).json({ error: "status invalide." });
    }

    const row = db.prepare(`SELECT * FROM remittances WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Remittance introuvable." });

    const fields = [];
    const vals = [];
    if (req.body.senderName != null) { fields.push("sender_name = ?"); vals.push(String(req.body.senderName || "").trim()); }
    if (req.body.senderPhone != null) { fields.push("sender_phone = ?"); vals.push(String(req.body.senderPhone || "").trim()); }
    if (req.body.receiverName != null) { fields.push("receiver_name = ?"); vals.push(String(req.body.receiverName || "").trim()); }
    if (req.body.receiverPhone != null) { fields.push("receiver_phone = ?"); vals.push(String(req.body.receiverPhone || "").trim()); }
    if (req.body.amountHTG != null) { fields.push("amount_htg = ?"); vals.push(Number(req.body.amountHTG)); }
    if (req.body.notes != null) { fields.push("notes = ?"); vals.push(String(req.body.notes || "").trim()); }
    if (status) { fields.push("status = ?"); vals.push(status); }

    if (!fields.length) return res.json({ ok: true, remittance: row });

    fields.push("updated_ts = ?");
    vals.push(nowUnix());
    vals.push(id);
    db.prepare(`UPDATE remittances SET ${fields.join(", ")} WHERE id = ?`).run(...vals);

    res.json({ ok: true, remittance: db.prepare(`SELECT * FROM remittances WHERE id = ?`).get(id) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur update remittance" });
  }
});

/* =========================
   PROFIT REPORT (ADMIN)
========================= */
api.get("/admin/profit-report", (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const sinceDays = clampInt(req.query.days, 1, 3650, 30);
    const sinceTs = nowUnix() - sinceDays * 86400;

    const top = db.prepare(
      `SELECT
         COUNT(*) AS totalTopups,
         IFNULL(SUM(client_amount_htg), 0) AS grossHTG,
         IFNULL(SUM(sent_amount_htg), 0) AS sentHTG,
         IFNULL(SUM(margin_htg), 0) AS marginHTG,
         IFNULL(SUM(reloadly_amount_usd), 0) AS amountUSD
       FROM topups
       WHERE created_ts >= ? AND status = 'SUCCESS'
         AND (deleted_ts IS NULL OR deleted_ts = 0)`
    ).get(sinceTs);

    const dep = db.prepare(
      `SELECT
         COUNT(*) AS totalRecharges,
         IFNULL(SUM(amount_htg), 0) AS depositsHTG,
         IFNULL(SUM(net_credit_htg), 0) AS creditedHTG
       FROM wallet_recharges
       WHERE created_ts >= ?
         AND (deleted_ts IS NULL OR deleted_ts = 0)`
    ).get(sinceTs);

    res.json({
      ok: true,
      window: { days: sinceDays, sinceTs },
      topups: top,
      walletRecharges: dep,
      fxHTGPerUSD: FALLBACK_FX_HTG_PER_UNIT,
      marginPercent: AGENT_MARGIN_PERCENT,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur profit-report" });
  }
});

/* =========================
        DING (ADMIN TOOLS)
========================= */
api.get("/admin/ding-balance", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const out = await getDingBalanceSummary();
    res.json({ ok: true, ...out, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur ding-balance" });
  }
});

api.get("/admin/airalo-balance", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const forceRefresh = toBool(req.query.force ?? req.query.refresh ?? false, false);
    const out = await getAiraloBalanceSummary({ forceRefresh });
    res.json({ ok: !out?.error, ...out, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur airalo-balance" });
  }
});

api.post("/admin/ding-test", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const msisdn = String(req.body.msisdn || req.body.phone || "").trim();
    const operatorHint = String(req.body.operatorHint || "").trim().toUpperCase();
    const usd = Number(req.body.usd ?? req.body.sendValueUsd ?? 1);
    const validateOnly = toBool(req.body.validateOnly ?? true, true);
    const distributorRef = String(req.body.distributorRef || `TEST_${Date.now()}`);

    if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
    if (!["DIGICEL", "NATCOM"].includes(operatorHint)) {
      return res.status(400).json({ error: "operatorHint requis: DIGICEL ou NATCOM." });
    }

    const out = await sendTopupForHT_DING({
      phoneDigits: msisdn,
      sendValueUsd: usd,
      distributorRef,
      validateOnly,
      operatorHint,
    });

    res.json({ ok: true, out });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur ding-test" });
  }
});

/* =========================
      RELOADLY BALANCE (ADMIN)
========================= */
api.get("/admin/reloadly-balance", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const data = await getReloadlyBalance();
    res.json({ ok: true, data, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur reloadly-balance" });
  }
});

/* =========================
        MONCASH (RESELLER)
========================= */
api.post(["/pos/moncash/quote", "/reseller/moncash/quote"], (req, res) => {
  try {
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? req.query.amountHTG ?? req.query.amount ?? 0);
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) {
      return res.status(400).json({ error: "amountHTG invalide." });
    }
    const q = getMoncashPosQuote(amountHTG);
    return res.json({ ok: true, ...q, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur moncash quote" });
  }
});

api.get(["/pos/moncash/account-status", "/reseller/moncash/account-status"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const cfg = resolveMoncashConfig({ resellerId });
    const configured = moncashConfigured(resellerId);
    res.json({
      ok: true,
      resellerId,
      configured,
      payoutConfigured: moncashPayoutConfigured(resellerId),
      payoutMode: MONCASH_PAYOUT_MODE,
      source: cfg.source,
      scope: cfg.scope,
      requireResellerAccount: !!MONCASH_REQUIRE_RESELLER_ACCOUNT,
      env: MONCASH_ENV,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash account-status" });
  }
});

api.get(["/pos/moncash/account-config", "/reseller/moncash/account-config"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    const cfg = resolveMoncashConfig({ resellerId });

    return res.json({
      ok: true,
      resellerId,
      hasResellerAccount: !!row,
      effectiveSource: cfg.source,
      account: row
        ? {
            resellerId,
            clientId: row.client_id || "",
            clientSecretMasked: maskSecret(row.client_secret, 4),
            scope: row.scope || MONCASH_SCOPE,
            isActive: !!row.is_active,
            createdTs: row.created_ts || null,
            updatedTs: row.updated_ts || null,
          }
        : null,
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur moncash account-config" });
  }
});

api.post(["/pos/moncash/account-config", "/reseller/moncash/account-config"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const clientId = String(req.body.clientId || req.body.client_id || "").trim();
    const clientSecret = String(req.body.clientSecret || req.body.client_secret || "").trim();
    const scope = String(req.body.scope || MONCASH_SCOPE || "read,write").trim();
    const isActive = toBool(req.body.isActive ?? req.body.is_active ?? true, true);

    if (!clientId) return res.status(400).json({ error: "clientId requis." });
    if (!clientSecret) return res.status(400).json({ error: "clientSecret requis." });

    const ts = nowUnix();
    db.prepare(
      `INSERT INTO moncash_accounts (
        reseller_id, client_id, client_secret, scope, is_active, created_ts, updated_ts
      ) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(reseller_id) DO UPDATE SET
        client_id=excluded.client_id,
        client_secret=excluded.client_secret,
        scope=excluded.scope,
        is_active=excluded.is_active,
        updated_ts=excluded.updated_ts`
    ).run(resellerId, clientId, clientSecret, scope, isActive ? 1 : 0, ts, ts);

    moncashTokenCache.clear();
    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    return res.json({
      ok: true,
      account: {
        resellerId,
        clientId: row.client_id || "",
        clientSecretMasked: maskSecret(row.client_secret, 4),
        scope: row.scope || MONCASH_SCOPE,
        isActive: !!row.is_active,
        updatedTs: row.updated_ts || null,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur save moncash account-config" });
  }
});

api.patch(["/pos/moncash/account-config", "/reseller/moncash/account-config"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    if (!row) return res.status(404).json({ error: "Compte MonCash introuvable pour ce reseller." });

    const fields = [];
    const vals = [];
    if (req.body.clientId != null || req.body.client_id != null) {
      fields.push("client_id = ?");
      vals.push(String(req.body.clientId ?? req.body.client_id ?? "").trim());
    }
    if (req.body.clientSecret != null || req.body.client_secret != null) {
      fields.push("client_secret = ?");
      vals.push(String(req.body.clientSecret ?? req.body.client_secret ?? "").trim());
    }
    if (req.body.scope != null) {
      fields.push("scope = ?");
      vals.push(String(req.body.scope || "").trim() || MONCASH_SCOPE);
    }
    if (req.body.isActive != null || req.body.is_active != null) {
      fields.push("is_active = ?");
      vals.push(toBool(req.body.isActive ?? req.body.is_active, true) ? 1 : 0);
    }

    if (!fields.length) {
      return res.json({
        ok: true,
        account: {
          resellerId,
          clientId: row.client_id || "",
          clientSecretMasked: maskSecret(row.client_secret, 4),
          scope: row.scope || MONCASH_SCOPE,
          isActive: !!row.is_active,
          updatedTs: row.updated_ts || null,
        },
        ts: nowUnix(),
      });
    }

    fields.push("updated_ts = ?");
    vals.push(nowUnix());
    vals.push(resellerId);
    db.prepare(`UPDATE moncash_accounts SET ${fields.join(", ")} WHERE reseller_id = ?`).run(...vals);

    moncashTokenCache.clear();
    const fresh = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    return res.json({
      ok: true,
      account: {
        resellerId,
        clientId: fresh.client_id || "",
        clientSecretMasked: maskSecret(fresh.client_secret, 4),
        scope: fresh.scope || MONCASH_SCOPE,
        isActive: !!fresh.is_active,
        updatedTs: fresh.updated_ts || null,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur patch moncash account-config" });
  }
});

api.delete(["/pos/moncash/account-config", "/reseller/moncash/account-config"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    if (!row) return res.status(404).json({ error: "Compte MonCash introuvable pour ce reseller." });

    db.prepare(`UPDATE moncash_accounts SET is_active = 0, updated_ts = ? WHERE reseller_id = ?`)
      .run(nowUnix(), resellerId);
    moncashTokenCache.clear();
    return res.json({ ok: true, resellerId, disabled: true, ts: nowUnix() });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Erreur disable moncash account-config" });
  }
});

api.post([
  "/pos/wallet/moncash-request",
  "/pos/moncash/request",
  "/pos/moncash/payment",
  "/reseller/moncash/payment",
  "/reseller/wallet/moncash-request",
  "/admin/wallet/moncash-request",
  "/moncash-request",
], async (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const amountCleanHTG = Number(amountHTG.toFixed(2));
    const payerPhone = String(req.body.payerPhone || req.body.moncashPhone || req.body.phone || req.body.msisdn || "").trim() || null;
    const providerRaw = String(req.body.provider || req.body.rechargeProvider || "").trim().toLowerCase();
    const walletTargetRaw = String(
      req.body.walletTarget || req.body.wallet || req.query.walletTarget || req.query.wallet || ""
    ).trim().toLowerCase();
    const topupTokens = new Set(["topup", "topup_wallet", "wallet_topup", "moncash_topup", "mc_topup"]);
    const wantsTopupWallet = topupTokens.has(providerRaw) || topupTokens.has(walletTargetRaw);
    const rechargeProvider = wantsTopupWallet ? "moncash_topup" : "moncash";
    const rechargeWalletTarget = walletTargetFromRechargeProvider(rechargeProvider);
    const forceNew = toBool(req.body.forceNew ?? req.body.force_new ?? false, false);
    const dedupWindowSec = clampInt(req.body.dedupWindowSec ?? req.query.dedupWindowSec, 30, 600, 180);

    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });
    if (!moncashConfigured(resellerId)) {
      const strictResellerMode = !!MONCASH_REQUIRE_RESELLER_ACCOUNT;
      return res.status(400).json({
        error: strictResellerMode
          ? "Compte MonCash personnel non configuré pour ce reseller."
          : "MonCash non configuré (ni compte global, ni compte reseller actif).",
      });
    }

    const quote = getMoncashPosQuote(amountCleanHTG);

    // Idempotency guard: if user taps twice, reuse the latest pending recharge.
    if (!forceNew) {
      const existing = findRecentPendingMoncashRecharge({
        resellerId,
        amountHTG: amountCleanHTG,
        payerPhone,
        withinSec: dedupWindowSec,
        provider: rechargeProvider,
      });
      if (existing) {
        const reused = await ensureRechargeRedirect({ row: existing, resellerId });
        return res.json({
          ok: true,
          duplicate: true,
          reused: true,
          reference: reused.reference,
          rechargeId: reused.rechargeId,
          redirectUrl: reused.redirectUrl,
          feeHTG: quote.feeHTG,
          netCreditHTG: quote.netCreditHTG,
          feePercent: quote.feePercent,
          minFeeHTG: quote.minFeeHTG,
          provider: String(existing.provider || rechargeProvider).toLowerCase(),
          walletTarget: walletTargetForRechargeRow(existing),
          note: "Recharge déjà en attente: référence réutilisée (pas de doublon).",
        });
      }
    }

    const reference = makeMoncashRechargeReference({ resellerId, provider: rechargeProvider });
    const { created_at, created_ts } = nowTimestamps();

    const info = db.prepare(
      `INSERT INTO wallet_recharges (
        reseller_id, agent_name, amount_htg, net_credit_htg,
        provider, moncash_reference, payer_phone, status,
        created_at, created_ts, updated_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      resellerId,
      agentName,
      amountCleanHTG,
      Number(quote.netCreditHTG),
      rechargeProvider,
      reference,
      payerPhone,
      "PENDING",
      created_at,
      created_ts,
      created_ts
    );

    const rechargeId = info.lastInsertRowid;

    let payment;
    try {
      payment = await createMoncashPayment({ amountHTG: amountCleanHTG, reference, resellerId });
    } catch (createErr) {
      const errMsg = String(createErr?.message || createErr || "MonCash CreatePayment failed.");
      const blocked = isMoncashPartnerBlockedError(errMsg);
      db.prepare(
        `UPDATE wallet_recharges
         SET status = ?, gateway_raw = ?, updated_ts = ?
         WHERE id = ?`
      ).run(
        blocked ? "REJECTED" : "PENDING",
        JSON.stringify({ type: "create_payment_error", error: errMsg }),
        nowUnix(),
        rechargeId
      );
      return res.status(blocked ? 400 : 502).json({
        error: humanizeMoncashCreatePaymentError(errMsg),
        details: safePreview(errMsg, 1000),
        blocked,
        reference,
        rechargeId,
        provider: rechargeProvider,
        walletTarget: rechargeWalletTarget,
      });
    }
    const resolvedReference = String(payment.orderIdUsed || reference).trim() || reference;

    db.prepare(`UPDATE wallet_recharges SET moncash_reference = ?, gateway_raw = ?, gateway_txid = ?, updated_ts = ? WHERE id = ?`)
      .run(resolvedReference, JSON.stringify(payment.raw || {}), resolvedReference, nowUnix(), rechargeId);

    res.json({
      ok: true,
      redirectUrl: payment.redirectUrl,
      reference: resolvedReference,
      rechargeId,
      feeHTG: quote.feeHTG,
      netCreditHTG: quote.netCreditHTG,
      feePercent: quote.feePercent,
      minFeeHTG: quote.minFeeHTG,
      provider: rechargeProvider,
      walletTarget: rechargeWalletTarget,
      note: "Ouvrez redirectUrl dans une nouvelle fenêtre/onglet pour payer sur MonCash.",
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash-request" });
  }
});

api.post(["/pos/moncash/cashout", "/reseller/moncash/cashout"], async (req, res) => {
  try {
    if (!hasTransferAccess(req)) {
      return res.status(403).json({ error: "Accès cash-out désactivé pour cet agent." });
    }

    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    const agentName = String(req.body.agentName || reseller?.agent_name || "Agent").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const requestedFeeHTG = Math.max(0, Number(req.body.feeHTG ?? req.body.fee ?? 0) || 0);
    const customerPhone = String(req.body.customerPhone || req.body.phone || req.body.msisdn || "").trim() || null;
    const customerName = String(req.body.customerName || req.body.name || "").trim() || null;
    const notes = String(req.body.notes || "").trim() || null;
    const requestedMode = String(
      req.body.mode || req.body.cashoutMode || req.body.transferMode || req.body.payoutMode || ""
    ).trim();

    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });
    if (!reseller.is_active) return res.status(403).json({ error: "Reseller désactivé." });
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });
    const payoutApiConfigured = moncashPayoutConfigured(resellerId);
    const payoutMode = normalizeMoncashCashoutMode(requestedMode, {
      hasPhone: !!customerPhone,
      apiConfigured: payoutApiConfigured,
    });
    if (payoutMode === "api" && !customerPhone) {
      return res.status(400).json({ error: "customerPhone requis pour payout mode=api." });
    }
    if (payoutMode === "api" && !payoutApiConfigured) {
      return res.status(400).json({
        error: "MonCash payout API non configuré pour ce reseller (ou global).",
      });
    }

    const amountCleanHTG = Number(amountHTG.toFixed(2));
    const commission = getMoncashPosQuote(amountCleanHTG);
    const agentProfitHTG = Number((commission.feeHTG || 0).toFixed(2));
    if (agentProfitHTG >= amountCleanHTG) {
      return res.status(400).json({
        error: "Commission MonCash invalide pour ce montant.",
      });
    }
    // Prefund impact: commission stays in prefund, so only net amount is debited.
    const walletDebitHTG = Number((commission.netCreditHTG || (amountCleanHTG - agentProfitHTG)).toFixed(2));
    if (!(walletDebitHTG > 0)) {
      return res.status(400).json({
        error: "Montant net à débiter invalide après commission MonCash.",
      });
    }
    const curBal = moncashBalanceOf(reseller);
    if (curBal < walletDebitHTG) {
      return res.status(400).json({
        error: `Solde prefund insuffisant. Prefund=${curBal} HTG, requis=${walletDebitHTG} HTG.`,
      });
    }

    const reference = `MCOUT_${resellerId}_${Date.now()}`;
    const { created_at, created_ts } = nowTimestamps();
    const provider = payoutMode === "manual" ? "manual" : "moncash_api";

    const info = db.prepare(
      `INSERT INTO moncash_cashouts (
        reseller_id, agent_name, customer_phone, customer_name,
        amount_htg, fee_htg, wallet_debit_htg, agent_profit_htg,
        provider, gateway_txid, gateway_raw,
        reference, status, notes, created_at, created_ts, updated_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      resellerId,
      agentName,
      customerPhone,
      customerName,
      amountCleanHTG,
      agentProfitHTG,
      walletDebitHTG,
      agentProfitHTG,
      provider,
      null,
      null,
      reference,
      "PENDING",
      notes,
      created_at,
      created_ts,
      created_ts
    );
    const cashoutId = Number(info.lastInsertRowid);

    const reserveResult = debitMoncashCashoutWalletOnce({
      cashoutId,
      actor: payoutMode === "manual" ? "manual-cashout-reserve" : "moncash-api-cashout-reserve",
    });
    if (!reserveResult.ok) {
      db.prepare(
        `UPDATE moncash_cashouts
         SET status = ?, gateway_raw = ?, updated_ts = ?
         WHERE id = ?`
      ).run(
        "FAILED",
        JSON.stringify({ type: "reserve-error", detail: reserveResult }),
        nowUnix(),
        cashoutId
      );
      return res.status(409).json({
        ok: false,
        error: "Impossible de réserver le solde prefund pour ce retrait.",
        reserve: reserveResult,
        cashout: db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId),
        ts: nowUnix(),
      });
    }

    let transfer = null;
    let transferState = payoutMode === "manual" ? "PAID" : "PENDING";
    let status = "PENDING";
    let gatewayTxId = reference;
    let gatewayRaw = { type: "manual", by: agentName, note: notes || null };

    if (payoutMode === "manual") {
      status = "SUCCESS";
    } else {
      try {
        transfer = await createMoncashDisbursement({
          amountHTG: amountCleanHTG,
          reference,
          customerPhone,
          resellerId,
          note: notes,
        });
        transferState = transfer.transferState || "PENDING";
        gatewayTxId = transfer.transactionId || reference;
        gatewayRaw = transfer.raw || {};
        status = transferState === "PAID" ? "SUCCESS" : (transferState === "FAILED" ? "FAILED" : "PENDING");
      } catch (apiErr) {
        db.prepare(
          `UPDATE moncash_cashouts
           SET status = ?, gateway_txid = ?, gateway_raw = ?, updated_ts = ?
           WHERE id = ?`
        ).run("FAILED", reference, JSON.stringify({ type: "transfer-error", error: String(apiErr.message || apiErr) }), nowUnix(), cashoutId);
        const refundResult = refundMoncashCashoutWalletOnce({
          cashoutId,
          actor: "moncash-api-cashout-error-refund",
        });
        const updatedReseller = getResellerById(resellerId);
        const moncashBalanceHTG = moncashBalanceOf(updatedReseller);
        const topupBalanceHTG = topupBalanceOf(updatedReseller);

        return res.status(502).json({
          ok: false,
          error: apiErr.message || "Erreur payout MonCash",
          resellerId,
          payoutMode,
          commissionHTG: agentProfitHTG,
          commissionPercent: commission.feePercent,
          commissionMinFeeHTG: commission.minFeeHTG,
          requestedFeeHTG: Number(requestedFeeHTG.toFixed(2)),
          walletDebitHTG,
          walletRefunded: !!(refundResult?.refunded || refundResult?.reason === "already_refunded"),
          cashout: db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId),
          balanceHTG: moncashBalanceHTG,
          moncashBalanceHTG,
          prefundBalanceHTG: moncashBalanceHTG,
          topupBalanceHTG,
          ts: nowUnix(),
        });
      }
    }

    db.prepare(
      `UPDATE moncash_cashouts
       SET status = ?, gateway_txid = ?, gateway_raw = ?, updated_ts = ?
       WHERE id = ?`
    ).run(status, String(gatewayTxId || reference), JSON.stringify(gatewayRaw || {}), nowUnix(), cashoutId);

    let debitResult = { ok: true, debited: true, reason: "reserved" };
    let refundResult = { ok: true, refunded: false, reason: "not_required" };
    if (status === "FAILED") {
      refundResult = refundMoncashCashoutWalletOnce({
        cashoutId,
        actor: payoutMode === "manual" ? "manual-cashout-failed-refund" : "moncash-api-cashout-failed-refund",
      });
    } else if (status === "SUCCESS") {
      debitResult = debitMoncashCashoutWalletOnce({
        cashoutId,
        actor: payoutMode === "manual" ? "manual-cashout-finalize" : "moncash-api-cashout-finalize",
      });
    }

    const updatedReseller = getResellerById(resellerId);
    const moncashBalanceHTG = moncashBalanceOf(updatedReseller);
    const topupBalanceHTG = topupBalanceOf(updatedReseller);
    const row = db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId);
    const finalStatus = String(row?.status || status).toUpperCase();
    const walletDebited =
      !!(
        (row?.wallet_debited_ts && Number(row.wallet_debited_ts) > 0) ||
        debitResult?.debited ||
        debitResult?.reason === "already_debited" ||
        debitResult?.reason === "reserved"
      );
    const walletRefunded =
      !!(
        (row?.wallet_refunded_ts && Number(row.wallet_refunded_ts) > 0) ||
        refundResult?.refunded ||
        refundResult?.reason === "already_refunded"
      );

    res.json({
      ok: true,
      cashout: row,
      resellerId,
      payoutMode,
      provider,
      transferState,
      gatewayTxId: row?.gateway_txid || gatewayTxId,
      status: finalStatus,
      walletDebited,
      walletReserved: walletDebited && finalStatus === "PENDING",
      walletRefunded,
      walletDebitHTG,
      commissionHTG: agentProfitHTG,
      commissionPercent: commission.feePercent,
      commissionMinFeeHTG: commission.minFeeHTG,
      requestedFeeHTG: Number(requestedFeeHTG.toFixed(2)),
      commissionSource: "moncash_pos_pricing",
      balanceHTG: moncashBalanceHTG,
      moncashBalanceHTG,
      prefundBalanceHTG: moncashBalanceHTG,
      topupBalanceHTG,
      message:
        payoutMode === "manual"
          ? "Cash-out manuel enregistré. Prefund débité."
          : (finalStatus === "SUCCESS"
              ? "Transfert MonCash effectué et prefund débité."
              : (finalStatus === "FAILED"
                  ? (walletRefunded
                      ? "Transfert MonCash échoué. Prefund remboursé."
                      : "Transfert MonCash échoué.")
                  : "Transfert MonCash soumis. Prefund réservé (débité) en attente du statut final.")),
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash cashout" });
  }
});

api.get(
  ["/pos/moncash/cashout-status/:reference?", "/reseller/moncash/cashout-status/:reference?"],
  async (req, res) => {
    try {
      const referenceInput = String(
        req.params.reference || req.query.reference || req.query.ref || ""
      ).trim();
      const txInput = String(
        req.query.transactionId || req.query.transaction_id || req.query.txid || ""
      ).trim();
      if (!referenceInput && !txInput) {
        return res.status(400).json({ error: "reference ou transactionId requis." });
      }

      const reqResellerId = getResellerIdFromReq(req);
      let row =
        (referenceInput &&
          db
            .prepare(`SELECT * FROM moncash_cashouts WHERE reference = ? AND reseller_id = ?`)
            .get(referenceInput, reqResellerId)) ||
        null;
      if (!row && txInput) {
        row = db
          .prepare(`SELECT * FROM moncash_cashouts WHERE gateway_txid = ? AND reseller_id = ?`)
          .get(txInput, reqResellerId);
      }
      // Fallback when resellerId was not provided or did not match.
      if (!row && referenceInput) row = db.prepare(`SELECT * FROM moncash_cashouts WHERE reference = ?`).get(referenceInput);
      if (!row && txInput) row = db.prepare(`SELECT * FROM moncash_cashouts WHERE gateway_txid = ?`).get(txInput);
      if (!row) return res.status(404).json({ error: "Cashout introuvable." });

      const resellerId = row.reseller_id;
      const doVerify = toBool(req.query.verify ?? true, true);
      let verifyData = null;
      let verifyError = null;
      let auto = null;

      if (
        doVerify &&
        String(row.provider || "").toLowerCase() === "moncash_api" &&
        !["SUCCESS", "FAILED", "CANCELLED"].includes(String(row.status || "").toUpperCase())
      ) {
        try {
          verifyData = await retrieveMoncashPrefundedTransferStatus({
            reference: row.reference || referenceInput || null,
            transactionId: row.gateway_txid || txInput || null,
            resellerId,
          });
          auto = settleMoncashCashoutByReference({
            reference: row.reference,
            verifyData,
            actor: "system-cashout-status",
          });
        } catch (e) {
          verifyError = e.message || String(e);
        }
      }

      const fresh = auto?.cashout || db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(row.id);
      const reseller = getResellerById(resellerId);
      const moncashBalanceHTG = moncashBalanceOf(reseller);
      const topupBalanceHTG = topupBalanceOf(reseller);

      res.json({
        ok: true,
        reference: fresh?.reference || row.reference || null,
        transactionId: fresh?.gateway_txid || txInput || null,
        cashout: fresh,
        verifyState: verifyData ? inferMoncashTransferState(verifyData) : null,
        verifyData,
        auto,
        verifyError,
        balanceHTG: moncashBalanceHTG,
        moncashBalanceHTG,
        prefundBalanceHTG: moncashBalanceHTG,
        topupBalanceHTG,
        ts: nowUnix(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur moncash cashout-status" });
    }
  }
);

api.get(["/pos/moncash/cashouts", "/reseller/moncash/cashouts"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 30);
    const status = String(req.query.status || "").trim().toUpperCase();

    let rows = [];
    if (status) {
      rows = db.prepare(
        `SELECT * FROM moncash_cashouts
         WHERE reseller_id = ? AND UPPER(status) = ?
           AND (deleted_ts IS NULL OR deleted_ts = 0)
         ORDER BY created_ts DESC
         LIMIT ?`
      ).all(resellerId, status, limit);
    } else {
      rows = db.prepare(
        `SELECT * FROM moncash_cashouts
         WHERE reseller_id = ?
           AND (deleted_ts IS NULL OR deleted_ts = 0)
         ORDER BY created_ts DESC
         LIMIT ?`
      ).all(resellerId, limit);
    }

    res.json({ ok: true, resellerId, total: rows.length, cashouts: rows, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash cashouts" });
  }
});

/* =========================
      REMITTANCES (POS)
========================= */
api.get("/pos/remittance/lookup", (req, res) => {
  try {
    const mtcn = String(req.query.mtcn || "").trim();
    if (!mtcn) return res.status(400).json({ error: "mtcn requis." });
    const row = db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(mtcn);
    if (!row) return res.status(404).json({ error: "Remittance introuvable." });
    res.json({ ok: true, remittance: row });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur lookup remittance" });
  }
});

api.post("/pos/remittance/receive", (req, res) => {
  try {
    if (!hasRemitAccess(req)) {
      return res.status(403).json({ error: "Accès remittance désactivé pour cet agent." });
    }

    const mtcnRaw = String(req.body.mtcn || "").trim();
    const senderName = String(req.body.senderName || req.body.sender_name || "").trim();
    const senderPhone = String(req.body.senderPhone || req.body.sender_phone || "").trim();
    const receiverName = String(req.body.receiverName || req.body.receiver_name || "").trim();
    const receiverPhone = String(req.body.receiverPhone || req.body.receiver_phone || "").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const posId = String(req.body.posId || req.body.resellerId || req.body.agentName || "POS").trim();
    const notes = String(req.body.notes || "").trim();

    let mtcn = mtcnRaw;
    if (!mtcn) mtcn = generateMTCN();

    const existing = db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(mtcn);
    const { created_at, created_ts } = nowTimestamps();
    const ts = nowUnix();

    if (!existing) {
      db.prepare(
        `INSERT INTO remittances (
          mtcn, sender_name, sender_phone, receiver_name, receiver_phone,
          amount_htg, status, notes, created_at, created_ts, updated_ts, created_by, received_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        mtcn,
        senderName || null,
        senderPhone || null,
        receiverName || null,
        receiverPhone || null,
        Number.isFinite(amountHTG) && amountHTG > 0 ? amountHTG : null,
        "RECEIVED",
        notes || null,
        created_at,
        created_ts,
        ts,
        posId,
        posId
      );
    } else {
      if (String(existing.status || "").toUpperCase() === "PAID") {
        return res.status(409).json({ error: "Déjà payé." });
      }
      const fields = [];
      const vals = [];
      if (senderName) { fields.push("sender_name = ?"); vals.push(senderName); }
      if (senderPhone) { fields.push("sender_phone = ?"); vals.push(senderPhone); }
      if (receiverName) { fields.push("receiver_name = ?"); vals.push(receiverName); }
      if (receiverPhone) { fields.push("receiver_phone = ?"); vals.push(receiverPhone); }
      if (Number.isFinite(amountHTG) && amountHTG > 0) { fields.push("amount_htg = ?"); vals.push(amountHTG); }
      if (notes) { fields.push("notes = ?"); vals.push(notes); }
      fields.push("status = ?"); vals.push("RECEIVED");
      fields.push("updated_ts = ?"); vals.push(ts);
      fields.push("received_by = ?"); vals.push(posId);
      vals.push(mtcn);
      db.prepare(`UPDATE remittances SET ${fields.join(", ")} WHERE mtcn = ?`).run(...vals);
    }

    const row = db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(mtcn);
    res.json({ ok: true, remittance: row });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur receive remittance" });
  }
});

api.post("/pos/remittance/cashout", (req, res) => {
  try {
    if (!hasRemitAccess(req)) {
      return res.status(403).json({ error: "Accès remittance désactivé pour cet agent." });
    }

    const mtcn = String(req.body.mtcn || "").trim();
    const receiverName = String(req.body.receiverName || req.body.receiver_name || "").trim();
    const receiverPhone = String(req.body.receiverPhone || req.body.receiver_phone || "").trim();
    const amountHTG = Number(req.body.amountHTG ?? req.body.amount ?? 0);
    const posId = String(req.body.posId || req.body.resellerId || req.body.agentName || "POS").trim();

    if (!mtcn) return res.status(400).json({ error: "mtcn requis." });

    const row = db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(mtcn);
    if (!row) return res.status(404).json({ error: "Remittance introuvable." });

    const st = String(row.status || "").toUpperCase();
    if (st === "PAID") return res.status(409).json({ error: "Déjà payé." });
    if (st !== "RECEIVED") return res.status(400).json({ error: "Remittance non reçue." });

    const fields = [];
    const vals = [];
    if (receiverName) { fields.push("receiver_name = ?"); vals.push(receiverName); }
    if (receiverPhone) { fields.push("receiver_phone = ?"); vals.push(receiverPhone); }
    if (Number.isFinite(amountHTG) && amountHTG > 0) { fields.push("amount_htg = ?"); vals.push(amountHTG); }
    fields.push("status = ?"); vals.push("PAID");
    fields.push("paid_by = ?"); vals.push(posId);
    fields.push("paid_ts = ?"); vals.push(nowUnix());
    fields.push("updated_ts = ?"); vals.push(nowUnix());
    vals.push(mtcn);
    db.prepare(`UPDATE remittances SET ${fields.join(", ")} WHERE mtcn = ?`).run(...vals);

    res.json({ ok: true, remittance: db.prepare(`SELECT * FROM remittances WHERE mtcn = ?`).get(mtcn) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur cashout remittance" });
  }
});

/* =========================
    MONCASH return/cancel
========================= */
api.get(["/moncash/return", "/api/moncash/return"], async (req, res) => {
  try {
    const q = { ...req.query };
    const token = q.token || q.payment_token || null;
    const reference = q.orderId || q.order_id || q.reference || q.ref || null;
    let verifyData = null;
    let verifyError = null;
    let auto = null;
    let resellerId = null;

    if (reference) {
      db.prepare(`UPDATE wallet_recharges SET gateway_raw = ?, updated_ts = ? WHERE moncash_reference = ?`)
        .run(JSON.stringify({ type: "return", query: q }), nowUnix(), String(reference));

      try {
        const row = db.prepare(`SELECT reseller_id FROM wallet_recharges WHERE moncash_reference = ?`).get(String(reference));
        resellerId = row?.reseller_id || null;
        verifyData = await retrieveMoncashPayment({
          reference: String(reference),
          resellerId,
        });
        auto = settleMoncashRechargeByReference({
          reference: String(reference),
          verifyData,
          actor: "system-return",
        });
      } catch (e) {
        verifyError = e.message || String(e);
      }
    }

    const raw = toBool(req.query.raw ?? false, false);
    const event = "return";
    const paymentState = String(auto?.paymentState || inferMoncashPaymentState(verifyData || {}) || "PENDING")
      .trim()
      .toUpperCase();
    let status = "pending";
    if (paymentState === "PAID") status = "success";
    else if (paymentState === "FAILED") status = "failed";
    else if (paymentState === "CANCELLED") status = "cancelled";

    if (raw) {
      return res.type("html").send(
        `<h2>MonCash Return</h2>
         <p>Paiement reçu. Vous pouvez fermer cette page et revenir au POS.</p>
         <pre style="white-space:pre-wrap">${safePreview(JSON.stringify({
          token, reference, resellerId, status, auto, verifyError, query: q,
        }, null, 2), 1800)}</pre>`
      );
    }

    const qs = new URLSearchParams();
    qs.set("module", "moncash");
    qs.set("event", event);
    qs.set("status", status);
    if (reference) qs.set("ref", String(reference));
    if (resellerId) qs.set("resellerId", String(resellerId));
    if (token) qs.set("token", String(token));
    if (verifyError) qs.set("verifyError", String(verifyError));

    return res.redirect(302, `/notification.html?${qs.toString()}`);
  } catch (err) {
    res.status(500).type("html").send(`<h2>Error</h2><pre>${safePreview(err.message, 1500)}</pre>`);
  }
});

api.get(["/moncash/cancel", "/api/moncash/cancel"], (req, res) => {
  try {
    const q = { ...req.query };
    const reference = q.orderId || q.order_id || q.reference || q.ref || null;
    let resellerId = null;

    if (reference) {
      const row = db.prepare(`SELECT reseller_id FROM wallet_recharges WHERE moncash_reference = ?`).get(String(reference));
      resellerId = row?.reseller_id || null;
      db.prepare(`UPDATE wallet_recharges SET status = ?, gateway_raw = ?, updated_ts = ? WHERE moncash_reference = ?`)
        .run("CANCELLED", JSON.stringify({ type: "cancel", query: q }), nowUnix(), String(reference));
    }

    const raw = toBool(req.query.raw ?? false, false);
    if (raw) {
      return res.type("html").send(
        `<h2>MonCash Cancel</h2>
         <p>Paiement annulé. Vous pouvez fermer cette page.</p>
         <pre style="white-space:pre-wrap">${safePreview(JSON.stringify({ reference, resellerId, query: q }, null, 2), 1500)}</pre>`
      );
    }

    const qs = new URLSearchParams();
    qs.set("module", "moncash");
    qs.set("event", "cancel");
    qs.set("status", "cancelled");
    if (reference) qs.set("ref", String(reference));
    if (resellerId) qs.set("resellerId", String(resellerId));

    return res.redirect(302, `/notification.html?${qs.toString()}`);
  } catch (err) {
    res.status(500).type("html").send(`<h2>Error</h2><pre>${safePreview(err.message, 1500)}</pre>`);
  }
});

/* =========================
    MONCASH (ADMIN)
========================= */
api.get(["/pos/moncash/recharges", "/reseller/moncash/recharges"], (req, res) => {
  try {
    const resellerId = getResellerIdFromReq(req);
    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const status = (req.query.status || "").toString().trim().toUpperCase();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, 50);

    let rows = [];
    if (status) {
      rows = db.prepare(
        `SELECT * FROM wallet_recharges
         WHERE reseller_id = ? AND UPPER(status) = ?
           AND (deleted_ts IS NULL OR deleted_ts = 0)
         ORDER BY created_ts DESC
         LIMIT ?`
      ).all(resellerId, status, limit);
    } else {
      rows = db.prepare(
        `SELECT * FROM wallet_recharges
         WHERE reseller_id = ?
           AND (deleted_ts IS NULL OR deleted_ts = 0)
         ORDER BY created_ts DESC
         LIMIT ?`
      ).all(resellerId, limit);
    }

    res.json({ ok: true, resellerId, total: rows.length, recharges: rows, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur pos moncash recharges" });
  }
});

api.get(["/pos/moncash/status/:reference?", "/reseller/moncash/status/:reference?"], async (req, res) => {
  try {
    const referenceInput = String(
      req.params.reference || req.query.reference || req.query.ref || ""
    ).trim();
    const txInput = String(
      req.query.transactionId || req.query.transaction_id || req.query.txid || ""
    ).trim();
    if (!referenceInput && !txInput) {
      return res.status(400).json({ error: "reference ou transactionId requis." });
    }

    const resellerId = getResellerIdFromReq(req);
    let row =
      (referenceInput &&
        db
          .prepare(`SELECT * FROM wallet_recharges WHERE moncash_reference = ? AND reseller_id = ?`)
          .get(referenceInput, resellerId)) ||
      null;
    if (!row && txInput) {
      row = db
        .prepare(`SELECT * FROM wallet_recharges WHERE gateway_txid = ? AND reseller_id = ?`)
        .get(txInput, resellerId);
    }
    if (!row && referenceInput) {
      row = db
        .prepare(`SELECT * FROM wallet_recharges WHERE gateway_txid = ? AND reseller_id = ?`)
        .get(referenceInput, resellerId);
    }

    const doVerify = toBool(req.query.verify ?? true, true);
    let verifyData = null;
    let verifyError = null;
    let auto = null;
    let resolvedReference = referenceInput || (row?.moncash_reference ? String(row.moncash_reference) : "");
    let resolvedTxId = txInput || (row?.gateway_txid ? String(row.gateway_txid) : "");

    const shouldVerify =
      doVerify &&
      (
        !row ||
        !["CONFIRMED", "REJECTED", "CANCELLED"].includes(String(row.status || "").toUpperCase())
      );
    if (shouldVerify) {
      try {
        verifyData = await retrieveMoncashPayment({
          reference: resolvedReference || null,
          transactionId: resolvedTxId || null,
          resellerId,
        });
        const verifyRef = extractMoncashReference(verifyData || {});
        const verifyTx = extractMoncashTransactionId(verifyData || {});
        if (verifyRef) resolvedReference = verifyRef;
        if (verifyTx) resolvedTxId = verifyTx;
        if (resolvedReference) {
          auto = settleMoncashRechargeByReference({
            reference: resolvedReference,
            verifyData,
            actor: "system-status",
          });
        }
      } catch (e) {
        verifyError = e.message || String(e);
      }
    }

    let fresh = null;
    if (auto?.rechargeId) {
      fresh = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(auto.rechargeId);
    }
    if (!fresh && row?.id) {
      fresh = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(row.id);
    }
    if (!fresh && resolvedReference) {
      fresh = db.prepare(`SELECT * FROM wallet_recharges WHERE moncash_reference = ? AND reseller_id = ?`).get(
        resolvedReference,
        resellerId
      );
    }

    if (!fresh && !verifyData) {
      return res.status(404).json({ error: "Recharge introuvable." });
    }

    res.json({
      ok: true,
      reference: resolvedReference || null,
      transactionId: resolvedTxId || null,
      recharge: fresh,
      verifyState: verifyData ? inferMoncashPaymentState(verifyData) : null,
      verifyData,
      auto,
      verifyError,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash status" });
  }
});

api.get(["/admin/wallet-recharges", "/admin/recharges"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const status = (req.query.status || "").toString().trim().toUpperCase();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);
    const includeDeleted = getIncludeDeleted(req);

    let rows = [];
    if (status) {
      rows = db.prepare(`
        SELECT * FROM wallet_recharges
        WHERE UPPER(status)=?
          ${includeDeleted ? "" : "AND (deleted_ts IS NULL OR deleted_ts = 0)"}
        ORDER BY created_ts DESC
        LIMIT ?
      `).all(status, limit);
    } else {
      rows = db.prepare(`
        SELECT * FROM wallet_recharges
        ${includeDeleted ? "" : "WHERE (deleted_ts IS NULL OR deleted_ts = 0)"}
        ORDER BY created_ts DESC
        LIMIT ?
      `).all(limit);
    }

    res.json({ total: rows.length, recharges: rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur wallet-recharges" });
  }
});

api.get(["/admin/moncash-cashouts", "/admin/cashouts/moncash"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const status = (req.query.status || "").toString().trim().toUpperCase();
    const resellerId = (req.query.resellerId || req.query.reseller_id || "").toString().trim();
    const limit = clampInt(req.query.limit, 1, MAX_LIST_LIMIT, MAX_LIST_LIMIT);
    const includeDeleted = getIncludeDeleted(req);

    const where = [];
    const params = [];
    if (!includeDeleted) where.push(`(deleted_ts IS NULL OR deleted_ts = 0)`);
    if (status) { where.push(`UPPER(status)=?`); params.push(status); }
    if (resellerId) { where.push(`reseller_id = ?`); params.push(resellerId); }

    const sql = `
      SELECT * FROM moncash_cashouts
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_ts DESC
      LIMIT ?
    `;
    params.push(limit);
    const rows = db.prepare(sql).all(...params);
    res.json({ ok: true, total: rows.length, cashouts: rows, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur admin moncash-cashouts" });
  }
});

api.get(["/admin/moncash-accounts", "/admin/moncash/accounts"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const rows = db.prepare(
      `SELECT
         m.reseller_id,
         r.agent_name,
         m.client_id,
         m.client_secret,
         m.scope,
         m.is_active,
         m.created_ts,
         m.updated_ts
       FROM moncash_accounts m
       LEFT JOIN resellers r ON r.reseller_id = m.reseller_id
       ORDER BY m.updated_ts DESC, m.created_ts DESC`
    ).all();

    const out = rows.map((x) => ({
      resellerId: x.reseller_id,
      agentName: x.agent_name || null,
      clientId: x.client_id || "",
      clientSecretMasked: maskSecret(x.client_secret, 4),
      scope: x.scope || MONCASH_SCOPE,
      isActive: !!x.is_active,
      createdTs: x.created_ts || null,
      updatedTs: x.updated_ts || null,
    }));

    res.json({ ok: true, total: out.length, accounts: out, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur admin moncash-accounts" });
  }
});

api.get(["/admin/moncash-accounts/:resellerId", "/admin/moncash/account/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    if (!row) return res.status(404).json({ error: "Compte MonCash introuvable pour ce reseller." });

    res.json({
      ok: true,
      account: {
        resellerId,
        clientId: row.client_id || "",
        clientSecretMasked: maskSecret(row.client_secret, 4),
        scope: row.scope || MONCASH_SCOPE,
        isActive: !!row.is_active,
        createdTs: row.created_ts || null,
        updatedTs: row.updated_ts || null,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur admin moncash-account" });
  }
});

api.post(["/admin/moncash-accounts/:resellerId", "/admin/moncash/account/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const reseller = getResellerById(resellerId);
    if (!reseller) return res.status(404).json({ error: "Reseller introuvable." });

    const clientId = String(req.body.clientId || req.body.client_id || "").trim();
    const clientSecret = String(req.body.clientSecret || req.body.client_secret || "").trim();
    const scope = String(req.body.scope || MONCASH_SCOPE || "read,write").trim();
    const isActive = toBool(req.body.isActive ?? req.body.is_active ?? true, true);

    if (!clientId) return res.status(400).json({ error: "clientId requis." });
    if (!clientSecret) return res.status(400).json({ error: "clientSecret requis." });

    const ts = nowUnix();
    db.prepare(
      `INSERT INTO moncash_accounts (
        reseller_id, client_id, client_secret, scope, is_active, created_ts, updated_ts
      ) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(reseller_id) DO UPDATE SET
        client_id=excluded.client_id,
        client_secret=excluded.client_secret,
        scope=excluded.scope,
        is_active=excluded.is_active,
        updated_ts=excluded.updated_ts`
    ).run(resellerId, clientId, clientSecret, scope, isActive ? 1 : 0, ts, ts);

    moncashTokenCache.clear();
    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    res.json({
      ok: true,
      account: {
        resellerId,
        clientId: row.client_id || "",
        clientSecretMasked: maskSecret(row.client_secret, 4),
        scope: row.scope || MONCASH_SCOPE,
        isActive: !!row.is_active,
        updatedTs: row.updated_ts || null,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur save moncash-account" });
  }
});

api.patch(["/admin/moncash-accounts/:resellerId", "/admin/moncash/account/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    if (!row) return res.status(404).json({ error: "Compte MonCash introuvable." });

    const fields = [];
    const vals = [];
    if (req.body.clientId != null || req.body.client_id != null) {
      fields.push("client_id = ?");
      vals.push(String(req.body.clientId ?? req.body.client_id ?? "").trim());
    }
    if (req.body.clientSecret != null || req.body.client_secret != null) {
      fields.push("client_secret = ?");
      vals.push(String(req.body.clientSecret ?? req.body.client_secret ?? "").trim());
    }
    if (req.body.scope != null) {
      fields.push("scope = ?");
      vals.push(String(req.body.scope || "").trim() || MONCASH_SCOPE);
    }
    if (req.body.isActive != null || req.body.is_active != null) {
      fields.push("is_active = ?");
      vals.push(toBool(req.body.isActive ?? req.body.is_active, true) ? 1 : 0);
    }

    if (!fields.length) {
      return res.json({
        ok: true,
        account: {
          resellerId,
          clientId: row.client_id || "",
          clientSecretMasked: maskSecret(row.client_secret, 4),
          scope: row.scope || MONCASH_SCOPE,
          isActive: !!row.is_active,
          updatedTs: row.updated_ts || null,
        },
        ts: nowUnix(),
      });
    }

    fields.push("updated_ts = ?");
    vals.push(nowUnix());
    vals.push(resellerId);
    db.prepare(`UPDATE moncash_accounts SET ${fields.join(", ")} WHERE reseller_id = ?`).run(...vals);
    moncashTokenCache.clear();

    const fresh = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    res.json({
      ok: true,
      account: {
        resellerId,
        clientId: fresh.client_id || "",
        clientSecretMasked: maskSecret(fresh.client_secret, 4),
        scope: fresh.scope || MONCASH_SCOPE,
        isActive: !!fresh.is_active,
        updatedTs: fresh.updated_ts || null,
      },
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur patch moncash-account" });
  }
});

api.delete(["/admin/moncash-accounts/:resellerId", "/admin/moncash/account/:resellerId"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.params.resellerId || "").trim();
    if (!resellerId) return res.status(400).json({ error: "resellerId requis." });

    const row = db.prepare(`SELECT * FROM moncash_accounts WHERE reseller_id = ?`).get(resellerId);
    if (!row) return res.status(404).json({ error: "Compte MonCash introuvable." });

    db.prepare(`UPDATE moncash_accounts SET is_active = 0, updated_ts = ? WHERE reseller_id = ?`)
      .run(nowUnix(), resellerId);
    moncashTokenCache.clear();
    res.json({ ok: true, resellerId, disabled: true, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur delete moncash-account" });
  }
});

api.delete(["/admin/wallet-recharges/:id", "/admin/recharges/:id", "/admin/moncash-deposits/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });

    const row = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Recharge introuvable." });

    const actor = getAdminActor(req);
    const ts = nowUnix();

    db.prepare(`UPDATE wallet_recharges SET deleted_ts = ?, deleted_by = ? WHERE id = ?`).run(ts, actor, id);
    res.json({ ok: true, recharge: db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(id) });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur delete recharge" });
  }
});

api.patch(["/admin/wallet-recharges/:id", "/admin/recharges/:id", "/admin/moncash-deposits/:id"], (req, res) => {
  if (!requireAdmin(req, res)) return;

  try {
    const id = Number(req.params.id);
    const status = String(req.body.status || "").trim().toUpperCase();
    const creditedBy = String(req.body.creditedBy || req.body.by || "admin").trim();

    if (!Number.isFinite(id)) return res.status(400).json({ error: "id invalide." });
    if (!["CONFIRMED", "REJECTED", "PENDING", "CANCELLED"].includes(status)) {
      return res.status(400).json({ error: "status invalide (CONFIRMED/REJECTED/PENDING/CANCELLED)." });
    }

    const row = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(id);
    if (!row) return res.status(404).json({ error: "Recharge introuvable." });

    const now = nowUnix();
    const creditResult = db.transaction(() => {
      db.prepare(`UPDATE wallet_recharges SET status = ?, updated_ts = ? WHERE id = ?`).run(status, now, id);
      const rowWalletTarget = walletTargetForRechargeRow(row);

      if (status !== "CONFIRMED") {
        return { credited: false, creditHTG: 0, resellerId: row.reseller_id, walletTarget: rowWalletTarget };
      }

      const fresh = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(id);
      if (!fresh || fresh.credited_ts) {
        return {
          credited: false,
          creditHTG: 0,
          resellerId: fresh?.reseller_id || row.reseller_id,
          walletTarget: walletTargetForRechargeRow(fresh || row),
        };
      }

      // Recharge accounting: MonCash deposits debit prefund by default.
      const credit = Number(fresh.amount_htg ?? fresh.net_credit_htg ?? 0);
      const walletTarget = walletTargetForRechargeRow(fresh);
      const tx = makeRechargeCreditTxRef(walletTarget);
      const mark = db.prepare(
        `UPDATE wallet_recharges
         SET credited_ts = ?, credited_tx = ?, credited_by = ?, updated_ts = ?
         WHERE id = ? AND (credited_ts IS NULL OR credited_ts = 0)`
      ).run(now, tx, creditedBy, now, id);

      const credited = mark.changes > 0;
      if (credited && credit > 0) {
        creditRechargeWallet(fresh.reseller_id, credit, walletTarget);
      }

      return {
        credited,
        creditHTG: credited ? credit : 0,
        creditedTx: credited ? tx : null,
        resellerId: fresh.reseller_id,
        walletTarget,
      };
    })();

    const recharge = db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(id);
    const reseller = recharge ? getResellerById(recharge.reseller_id) : null;
    res.json({
      ok: true,
      walletTarget: creditResult.walletTarget || walletTargetForRechargeRow(recharge || row),
      recharge,
      credit: creditResult,
      reseller: reseller
        ? {
            resellerId: reseller.reseller_id,
            balanceHTG: topupBalanceOf(reseller),
            moncashBalanceHTG: moncashBalanceOf(reseller),
            prefundBalanceHTG: prefundBalanceOf(reseller),
          }
        : null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur patch wallet-recharge" });
  }
});

// MonCash debug helpers
api.get("/admin/moncash-test", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim() || null;
    const cfg = resolveMoncashConfig({ resellerId });
    const tok = await getMoncashAccessToken({ resellerId });
    res.json({
      ok: true,
      tokenPreview: safePreview(tok, 40),
      source: cfg.source,
      resellerId: cfg.resellerId,
      env: MONCASH_ENV,
      api: MONCASH_API_BASE,
      payoutConfigured: moncashPayoutConfigured(resellerId),
      payoutMode: MONCASH_PAYOUT_MODE,
      transferUrl: MONCASH_TRANSFER_URL,
      prefundedStatusUrl: MONCASH_PREFUNDED_STATUS_URL,
      prefundedBalanceUrl: MONCASH_PREFUNDED_BALANCE_URL,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash-test" });
  }
});

api.get("/admin/moncash-verify", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const ref = String(req.query.ref || req.query.reference || "").trim();
    const txid = String(
      req.query.txid || req.query.transactionId || req.query.transaction_id || ""
    ).trim();
    if (!ref && !txid) return res.status(400).json({ error: "ref ou txid requis." });
    const explicitResellerId = String(req.query.resellerId || req.query.reseller_id || "").trim() || null;
    let row = null;
    if (ref) {
      row = db.prepare(`SELECT * FROM wallet_recharges WHERE moncash_reference = ?`).get(ref);
    }
    if (!row && txid) {
      row = db.prepare(`SELECT * FROM wallet_recharges WHERE gateway_txid = ?`).get(txid);
    }
    const resellerId = explicitResellerId || row?.reseller_id || null;
    const data = await retrieveMoncashPayment({
      reference: ref || row?.moncash_reference || null,
      transactionId: txid || row?.gateway_txid || null,
      resellerId,
    });
    const resolvedRef = ref || row?.moncash_reference || extractMoncashReference(data || {}) || null;
    const resolvedTx = txid || row?.gateway_txid || extractMoncashTransactionId(data || {}) || null;
    const auto = resolvedRef
      ? settleMoncashRechargeByReference({ reference: resolvedRef, verifyData: data, actor: "admin-verify" })
      : null;
    const recharge = auto?.rechargeId
      ? db.prepare(`SELECT * FROM wallet_recharges WHERE id = ?`).get(auto.rechargeId)
      : (resolvedRef ? db.prepare(`SELECT * FROM wallet_recharges WHERE moncash_reference = ?`).get(resolvedRef) : row);
    res.json({ ok: true, ref: resolvedRef, txid: resolvedTx, resellerId, data, auto, recharge });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash-verify" });
  }
});

api.get("/admin/moncash-payout-balance", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const resellerId = String(req.query.resellerId || req.query.reseller_id || "").trim() || null;
    const data = await getMoncashPrefundedBalance({ resellerId });
    res.json({ ok: true, resellerId, data, ts: nowUnix() });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash-payout-balance" });
  }
});

api.get("/admin/moncash-payout-verify", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const ref = String(req.query.ref || req.query.reference || "").trim();
    const txid = String(req.query.txid || req.query.transactionId || req.query.transaction_id || "").trim();
    const cashoutId = Number(req.query.id || req.query.cashoutId || 0);
    let row = null;

    if (Number.isFinite(cashoutId) && cashoutId > 0) {
      row = db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(cashoutId);
    }
    if (!row && ref) row = db.prepare(`SELECT * FROM moncash_cashouts WHERE reference = ?`).get(ref);
    if (!row && txid) row = db.prepare(`SELECT * FROM moncash_cashouts WHERE gateway_txid = ?`).get(txid);
    if (!row) return res.status(404).json({ error: "Cashout introuvable." });

    const resellerId = String(req.query.resellerId || req.query.reseller_id || row.reseller_id || "").trim() || null;
    if (String(row.provider || "").toLowerCase() !== "moncash_api") {
      const reseller = getResellerById(row.reseller_id);
      const moncashBalanceHTG = moncashBalanceOf(reseller);
      const topupBalanceHTG = topupBalanceOf(reseller);
      return res.json({
        ok: true,
        skipped: true,
        reason: "cashout_non_api",
        cashout: row,
        balanceHTG: moncashBalanceHTG,
        moncashBalanceHTG,
        prefundBalanceHTG: moncashBalanceHTG,
        topupBalanceHTG,
        ts: nowUnix(),
      });
    }

    const data = await retrieveMoncashPrefundedTransferStatus({
      reference: row.reference || ref || null,
      transactionId: row.gateway_txid || txid || null,
      resellerId,
    });
    const auto = settleMoncashCashoutByReference({
      reference: row.reference,
      verifyData: data,
      actor: "admin-payout-verify",
    });
    const fresh = auto?.cashout || db.prepare(`SELECT * FROM moncash_cashouts WHERE id = ?`).get(row.id);
    const reseller = getResellerById(row.reseller_id);
    const moncashBalanceHTG = moncashBalanceOf(reseller);
    const topupBalanceHTG = topupBalanceOf(reseller);

    res.json({
      ok: true,
      resellerId,
      ref: row.reference,
      txid: fresh?.gateway_txid || txid || null,
      state: inferMoncashTransferState(data),
      data,
      auto,
      cashout: fresh,
      balanceHTG: moncashBalanceHTG,
      moncashBalanceHTG,
      prefundBalanceHTG: moncashBalanceHTG,
      topupBalanceHTG,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur moncash-payout-verify" });
  }
});

/* ======================================================
   ROUTE MOUNTS (aliases on /api and /)
====================================================== */
app.use("/api", api);
app.use("/", api);

/* ======================================================
   START
====================================================== */
app.listen(PORT, HOST, () => {
  console.log(`✅ SezaCash API listening on ${HOST}:${PORT} (ENV=${ENV})`);
});
