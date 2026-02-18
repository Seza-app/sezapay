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
require("dotenv").config({ path: path.join(__dirname, ".env") });

const express = require("express");
const cors = require("cors");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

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

  ADMIN_API_KEY: "",

  AGENT_MARGIN_PERCENT: 10,
  INITIAL_BALANCE_HTG: 10000,
  FALLBACK_FX_HTG_PER_UNIT: 130,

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

  PUBLIC_BASE_URL: "https://api.seza.cash",
  MONCASH_RETURN_URL: "",
  MONCASH_CANCEL_URL: "",
  RESELLER_PORTAL_URL: "https://sezacash.com/reseller.html",

  GSHEET_WEBHOOK_URL: "",

  RELOADLY_FORCE_DING_ONLY: false,

  // ✅ New default providers mode
  PROVIDER_MODE: "auto", // auto | reloadly_only | ding_only | custom | off

  // Safety: cap list endpoints to avoid huge payloads
  MAX_LIST_LIMIT: 200,
};

function envOr(def, key) {
  const v = process.env[key];
  if (v === undefined || v === null || String(v).trim() === "") return def;
  return v;
}
function envBoolOr(def, key) {
  const v = process.env[key];
  if (v === undefined || v === null || String(v).trim() === "") return def;
  return String(v).trim() === "1" || String(v).trim().toLowerCase() === "true";
}
function envNumOr(def, key) {
  const v = process.env[key];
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
const MAX_LIST_LIMIT = envNumOr(HARD_CODED.MAX_LIST_LIMIT, "MAX_LIST_LIMIT");

const AGENT_MARGIN_PERCENT = envNumOr(HARD_CODED.AGENT_MARGIN_PERCENT, "AGENT_MARGIN_PERCENT");
const INITIAL_BALANCE_HTG = envNumOr(HARD_CODED.INITIAL_BALANCE_HTG, "INITIAL_BALANCE_HTG");
const FALLBACK_FX_HTG_PER_UNIT = envNumOr(HARD_CODED.FALLBACK_FX_HTG_PER_UNIT, "FALLBACK_FX_HTG_PER_UNIT");

const ADMIN_API_KEY = envOr(HARD_CODED.ADMIN_API_KEY, "ADMIN_API_KEY") || "";
const GSHEET_WEBHOOK_URL = envOr(HARD_CODED.GSHEET_WEBHOOK_URL, "GSHEET_WEBHOOK_URL") || "";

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
console.log(`  Reloadly force Ding only: ${RELOADLY_FORCE_DING_ONLY ? "YES" : "NO"}`);
console.log(`  MonCash env: ${MONCASH_ENV}`);
console.log(`  MonCash API: ${MONCASH_API_BASE}`);
console.log(`  MonCash payout mode: ${MONCASH_PAYOUT_MODE}`);
console.log("===========================================");

/* ======================================================
   Middleware (CORS + JSON + static)
====================================================== */
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin || origin === "null") return callback(null, true);

      const allowedOrigins = new Set([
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

      const isLocalDevOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
      if (allowedOrigins.has(origin) || isLocalDevOrigin) return callback(null, true);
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

/* ======================================================
   DATABASE INIT
====================================================== */
const dbPath = path.join(__dirname, "sezacash.db");
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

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

const insertTopupStmt = db.prepare(`
  INSERT INTO topups (
    reseller_id,
    agent_name,
    msisdn,
    client_amount_htg,
    sent_amount_htg,
    agent_debit_htg,
    margin_htg,
    operator_name,
    reloadly_id,
    reloadly_amount_usd,
    reloadly_profit_usd,
    reloadly_currency,
    source,
    status,
    created_at,
    created_ts
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
`);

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
    can_remit INTEGER NOT NULL DEFAULT 1,
    can_transfer INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    created_ts INTEGER,
    deleted_ts INTEGER,
    deleted_by TEXT
  )
`).run();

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

db.prepare(`CREATE INDEX IF NOT EXISTS idx_remittances_status_ts ON remittances(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_remittances_mtcn ON remittances(mtcn)`).run();

db.prepare(`CREATE INDEX IF NOT EXISTS idx_wallet_recharges_status_ts ON wallet_recharges(status, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_wallet_recharges_ref ON wallet_recharges(moncash_reference)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_moncash_cashouts_reseller_ts ON moncash_cashouts(reseller_id, created_ts DESC)`).run();
db.prepare(`CREATE INDEX IF NOT EXISTS idx_moncash_cashouts_status_ts ON moncash_cashouts(status, created_ts DESC)`).run();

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
  } catch (e) {
    console.warn("⚠️ Migration soft-delete warning:", e.message);
  }
})();

/* ======================================================
   Helpers
====================================================== */
function safePreview(txt, max = 400) {
  const s = String(txt || "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}
function nowTimestamps() {
  const d = new Date();
  return { created_at: d.toLocaleString("fr-HT"), created_ts: Math.floor(d.getTime() / 1000) };
}
function nowUnix() {
  return Math.floor(Date.now() / 1000);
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
async function getHaitiOperators() {
  const token = await getAccessToken();
  const r = await fetchFn(`${AIRTIME_BASE}/operators?size=200&page=1`, {
    method: "GET",
    headers: { Accept: "application/com.reloadly.topups-v1+json", Authorization: `Bearer ${token}` },
  });

  const data = await r.json();
  if (!r.ok) throw new Error("Operators error: " + JSON.stringify(data));
  if (!Array.isArray(data.content)) throw new Error("Invalid operators format");

  const haitiOps = data.content.filter((op) => op.country && op.country.isoName === "HT");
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

async function createMoncashPayment({ amountHTG, reference, resellerId = null }) {
  const cfg = resolveMoncashConfig({ resellerId });
  const token = await getMoncashAccessToken({ resellerId });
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

  throw new Error(`MonCash CreatePayment failed: ${failures.join(" | ")}`);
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

  const payment = await createMoncashPayment({
    amountHTG: Number(row.amount_htg || 0),
    reference,
    resellerId,
  });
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
    dingConfigured: DING_CONFIGURED,
    dingApiBase: DING_API_BASE,
    dingCurrency: DING_SEND_CURRENCY_ISO,
    dingSkus: DING_SKUS_HT,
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
    ts: nowUnix(),
  });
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

// Network/operators aliases
api.get(["/operators/ht", "/reseller/operators/ht"], async (req, res) => {
  try {
    const ops = await getHaitiOperators();
    res.json({ total: ops.length, operators: ops });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

api.get(["/network/ht", "/reseller/network/ht"], async (req, res) => {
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

    const recentTopups = db.prepare(`
      SELECT *
      FROM topups
      WHERE ${whereSql}
      ORDER BY created_ts DESC
      LIMIT ?
    `).all(...params, limit);

    const includeMoncashHistory = toBool(
      req.query.includeMoncashHistory ?? req.query.include_moncash_history ?? false,
      false
    );

    const sharedFilters = `
      reseller_id = ?
      ${includeDeleted ? "" : "AND (deleted_ts IS NULL OR deleted_ts = 0)"}
    `;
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
        margin_htg
      FROM topups
      WHERE ${sharedFilters}
      ORDER BY created_ts DESC, id DESC
      LIMIT ?
    `).all(resellerId, limit);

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
            margin_htg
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
            (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS margin_htg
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
            fee_htg AS margin_htg
          FROM moncash_cashouts
          WHERE ${sharedFilters}
        ) t
        ORDER BY created_ts DESC, source_id DESC
        LIMIT ?
      `).all(resellerId, resellerId, resellerId, limit);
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
        can_sezapay, can_unibank, can_sogebank, can_esim, can_moncash, can_natcash, can_topup, can_remit, can_transfer,
        created_at, created_ts
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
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
      serviceFlags.ria ? 1 : 0,
      serviceFlags.transfert ? 1 : 0,
      created_at,
      created_ts
    );

    res.json({
      ok: true,
      resellerId,
      accessCode,
      agentName,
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

    res.json({
      ok: true,
      resellerId: reseller.reseller_id,
      agentName: reseller.agent_name,
      isActive: !!reseller.is_active,
      balanceHTG: topupBalanceOf(reseller),
      moncashBalanceHTG: moncashBalanceOf(reseller),
      prefundBalanceHTG: prefundBalanceOf(reseller),
      canRemit: !!services.ria,
      canTransfer: !!services.transfert,
      services,
      ts: nowUnix(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur login" });
  }
}

api.post("/auth/login-agent", handleAgentLogin);
api.post("/auth/login", handleAgentLogin);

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
          can_sezapay, can_unibank, can_sogebank, can_esim, can_moncash, can_natcash, can_topup, can_remit, can_transfer,
          created_at, created_ts, deleted_ts, deleted_by
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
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
        serviceFlags.ria ? 1 : 0,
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

    const sendValueUsd = Number(sentAmountHTG) / Number(FALLBACK_FX_HTG_PER_UNIT || 130);
    const ding = await sendTopupForHT_DING({
      phoneDigits: msisdnRaw,
      sendValueUsd,
      distributorRef,
      validateOnly: false,
      operatorHint: hint,
    });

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

async function processTopupHT({ req, resellerId, agentName, msisdnRaw, clientAmountHTG, forceProvider }) {
  const reseller = getResellerById(resellerId);
  if (!reseller) throw new Error("Reseller introuvable.");
  if (!reseller.is_active) throw new Error("Reseller désactivé.");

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

  insertTopupStmt.run(
    resellerId,
    agentName || reseller.agent_name || "Agent",
    String(msisdnRaw),
    Number(gross),
    Number(sent),
    Number(sent),
    Number(margin),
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

    if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
    if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

    const out = await processTopupHT({
      req,
      resellerId,
      agentName,
      msisdnRaw: msisdn,
      clientAmountHTG: amountHTG,
      forceProvider,
    });

    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message || "Erreur topup" });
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

      if (!msisdn) return res.status(400).json({ error: "msisdn requis." });
      if (!Number.isFinite(amountHTG) || amountHTG <= 0) return res.status(400).json({ error: "amountHTG invalide." });

      const out = await processTopupHT({
        req,
        resellerId,
        agentName,
        msisdnRaw: msisdn,
        clientAmountHTG: amountHTG,
        forceProvider,
      });

      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || "Erreur admin topup" });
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
    // Topup historique must remain topups-only.
    // Mixed history is allowed only on /admin/transactions with explicit opt-in.
    const includeMoncash = isTransactionsPath && toBool(
      req.query.includeMoncash ?? req.query.include_moncash ?? req.query.unified ?? false,
      false
    );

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
      return res.json({ total: rows.length, topups: rows });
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
          margin_htg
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
          (amount_htg - IFNULL(net_credit_htg, amount_htg)) AS margin_htg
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
          fee_htg AS margin_htg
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
      // Keep legacy key so older UIs continue to render.
      topups: rows,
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

    const payment = await createMoncashPayment({ amountHTG: amountCleanHTG, reference, resellerId });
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
app.listen(PORT, () => {
  console.log(`✅ SezaCash API listening on :${PORT} (ENV=${ENV})`);
});
