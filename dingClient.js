// dingClient.js — DingConnect helper (OAuth2 + Haiti topups + balance)
// ---------------------------------------------------------
// ✅ Robust token negotiation: tries multiple auth styles + (optional) audience/resource + (optional) scope
// ✅ Token cache
// ✅ Haiti SKU routing
// ✅ Balance probing + transfer endpoints
// ✅ Clear diagnostics when token fails (without leaking secrets)

const fetch = require("node-fetch");

const DING_CLIENT_ID = (process.env.DING_CLIENT_ID || "").trim();
const DING_CLIENT_SECRET = (process.env.DING_CLIENT_SECRET || "").trim();

const DING_API_BASE = (process.env.DING_API_BASE || "https://api.dingconnect.com/api/V1")
  .trim()
  .replace(/\/+$/, "");

const DING_IDP_URL = (process.env.DING_IDP_URL || "https://idp.ding.com/connect/token").trim();

// Keep your default, but we will also try "no scope"
const DING_SCOPE = (process.env.DING_SCOPE || "openid").trim();

// Some tenants require one of these. If empty, we still try without.
const DING_AUDIENCE = (process.env.DING_AUDIENCE || "").trim(); // e.g. "https://api.dingconnect.com"
const DING_RESOURCE = (process.env.DING_RESOURCE || "").trim(); // e.g. "https://api.dingconnect.com"

const DING_TIMEOUT_MS = Number(process.env.DING_TIMEOUT_MS || 30000);

// Haiti SKUs
const SKU_HT_DIGICEL = (process.env.DING_SKU_HT_DIGICEL || "HT_DC_TopUp").trim();
const SKU_HT_NATCOM = (process.env.DING_SKU_HT_NATCOM || "HT_NM_TopUp").trim();

// Token cache
let cachedToken = null;
let cachedTokenExpMs = 0;
let lastTokenDiagnostics = null;

function assertConfigured() {
  if (!DING_CLIENT_ID || !DING_CLIENT_SECRET) {
    throw new Error("Ding not configured: missing DING_CLIENT_ID or DING_CLIENT_SECRET");
  }
}

function basicAuthHeader() {
  const raw = `${DING_CLIENT_ID}:${DING_CLIENT_SECRET}`;
  return "Basic " + Buffer.from(raw, "utf8").toString("base64");
}

async function fetchWithTimeout(url, options = {}) {
  const ac = new AbortController();
  const id = setTimeout(() => ac.abort(), DING_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ac.signal });
  } finally {
    clearTimeout(id);
  }
}

function safePreview(s) {
  const t = String(s || "");
  return t.length > 420 ? t.slice(0, 420) + "…" : t;
}

function toDigitsOnly(x) {
  return String(x || "").replace(/\D/g, "");
}

async function tokenAttempt({
  label,
  useBasicAuth,
  includeClientInBody,
  includeScope,
  includeAudience,
  includeResource,
}) {
  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");

  if (includeScope && DING_SCOPE) body.set("scope", DING_SCOPE);
  if (includeAudience && DING_AUDIENCE) body.set("audience", DING_AUDIENCE);
  if (includeResource && DING_RESOURCE) body.set("resource", DING_RESOURCE);

  if (includeClientInBody) {
    body.set("client_id", DING_CLIENT_ID);
    body.set("client_secret", DING_CLIENT_SECRET);
  }

  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  if (useBasicAuth) headers.Authorization = basicAuthHeader();

  const r = await fetchWithTimeout(DING_IDP_URL, {
    method: "POST",
    headers,
    body: body.toString(),
  });

  const txt = await r.text();
  let data = {};
  try {
    data = JSON.parse(txt);
  } catch {}

  const ok = r.ok && !!data.access_token;
  return {
    label,
    ok,
    httpStatus: r.status,
    error: data.error || null,
    errorDescription: data.error_description || null,
    bodyPreview: safePreview(txt),
    hasAccessToken: !!data.access_token,
    expiresIn: data.expires_in || null,
  };
}

async function getAccessToken() {
  assertConfigured();

  const now = Date.now();
  if (cachedToken && now < cachedTokenExpMs - 10_000) return cachedToken;

  // Try a broad matrix. This is safe and fast.
  const attempts = [
    // A) Basic auth, no client in body
    { label: "basic+scope", useBasicAuth: true, includeClientInBody: false, includeScope: true, includeAudience: false, includeResource: false },
    { label: "basic+noscope", useBasicAuth: true, includeClientInBody: false, includeScope: false, includeAudience: false, includeResource: false },

    // B) Basic + client in body
    { label: "basic+body+scope", useBasicAuth: true, includeClientInBody: true, includeScope: true, includeAudience: false, includeResource: false },
    { label: "basic+body+noscope", useBasicAuth: true, includeClientInBody: true, includeScope: false, includeAudience: false, includeResource: false },

    // C) Post body only (client_secret_post)
    { label: "post+scope", useBasicAuth: false, includeClientInBody: true, includeScope: true, includeAudience: false, includeResource: false },
    { label: "post+noscope", useBasicAuth: false, includeClientInBody: true, includeScope: false, includeAudience: false, includeResource: false },

    // D) Audience / Resource variants (only matter if you set env vars)
    { label: "basic+scope+audience", useBasicAuth: true, includeClientInBody: false, includeScope: true, includeAudience: true, includeResource: false },
    { label: "basic+scope+resource", useBasicAuth: true, includeClientInBody: false, includeScope: true, includeAudience: false, includeResource: true },
  ];

  const diag = [];

  for (const a of attempts) {
    // Skip audience/resource attempts if not set
    if (a.includeAudience && !DING_AUDIENCE) continue;
    if (a.includeResource && !DING_RESOURCE) continue;

    const d = await tokenAttempt(a);
    diag.push(d);

    if (d.ok) {
      // We need the actual token. Re-run same attempt but parse JSON fully.
      // (keeps code simple while maintaining diagnostics)
      const body = new URLSearchParams();
      body.set("grant_type", "client_credentials");
      if (a.includeScope && DING_SCOPE) body.set("scope", DING_SCOPE);
      if (a.includeAudience && DING_AUDIENCE) body.set("audience", DING_AUDIENCE);
      if (a.includeResource && DING_RESOURCE) body.set("resource", DING_RESOURCE);
      if (a.includeClientInBody) {
        body.set("client_id", DING_CLIENT_ID);
        body.set("client_secret", DING_CLIENT_SECRET);
      }

      const headers = {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      };
      if (a.useBasicAuth) headers.Authorization = basicAuthHeader();

      const r = await fetchWithTimeout(DING_IDP_URL, { method: "POST", headers, body: body.toString() });
      const data = await r.json().catch(() => ({}));

      cachedToken = data.access_token;
      cachedTokenExpMs = now + Number(data.expires_in || 60) * 1000;
      lastTokenDiagnostics = diag;
      return cachedToken;
    }
  }

  lastTokenDiagnostics = diag;

  // Surface the diagnostics in the error message (compact)
  const compact = diag.map((x) => ({
    label: x.label,
    http: x.httpStatus,
    error: x.error,
    desc: x.errorDescription,
  }));

  throw new Error(`Ding token error: all attempts failed. Diagnostics=${JSON.stringify(compact)}`);
}

// Expose diagnostics (optional)
function getLastTokenDiagnostics() {
  return lastTokenDiagnostics;
}

async function getBalance() {
  const token = await getAccessToken();

  const candidates = [`${DING_API_BASE}/GetBalance`, `${DING_API_BASE}/balance`];

  let lastErr = null;

  for (const url of candidates) {
    try {
      const r = await fetchWithTimeout(url, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      });

      const txt = await r.text();
      let data = {};
      try { data = JSON.parse(txt); } catch {}

      if (!r.ok) throw new Error(`HTTP ${r.status} ${safePreview(txt)}`);
      return data;
    } catch (e) {
      lastErr = e;
    }
  }

  throw new Error(`Ding balance error: ${lastErr ? lastErr.message : "unknown"}`);
}

async function sendTopupForHT({ phoneDigits, sendValueUsd, distributorRef, validateOnly = false, operatorHint }) {
  const token = await getAccessToken();

  const digits = toDigitsOnly(phoneDigits);
  if (!digits || digits.length < 8) throw new Error("Invalid phoneDigits for Ding");

  const amount = Number(sendValueUsd);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Invalid sendValueUsd for Ding");

  const hint = (operatorHint || "").toString().trim().toUpperCase();
  const sku = hint === "NATCOM" ? SKU_HT_NATCOM : hint === "DIGICEL" ? SKU_HT_DIGICEL : SKU_HT_DIGICEL;

  const tries = [
    {
      url: `${DING_API_BASE}/Transfers`,
      payload: {
        ProductCode: sku,
        SendValue: Number(amount.toFixed(2)),
        SendCurrencyIso: "USD",
        DestinationMsisdn: digits,
        DistributorRef: String(distributorRef || "").slice(0, 120),
        ValidateOnly: !!validateOnly,
      },
      label: "Transfers",
    },
    {
      url: `${DING_API_BASE}/SendTransfer`,
      payload: {
        SkuCode: sku,
        SendValue: Number(amount.toFixed(2)),
        SendCurrencyIso: "USD",
        AccountNumber: digits,
        DistributorRef: String(distributorRef || "").slice(0, 120),
        ValidateOnly: !!validateOnly,
      },
      label: "SendTransfer",
    },
  ];

  let lastErr = null;

  for (const t of tries) {
    try {
      const r = await fetchWithTimeout(t.url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(t.payload),
      });

      const txt = await r.text();
      let data = {};
      try { data = JSON.parse(txt); } catch {}

      if (!r.ok) throw new Error(`HTTP ${r.status} ${safePreview(txt)}`);

      return {
        ok: true,
        status: data.Status || data.status || "Submitted",
        transferRef: data.TransferRef || data.transferRef || data.TransferReference || null,
        distributorRef: t.payload.DistributorRef,
        commissionApplied: data.CommissionApplied || data.commissionApplied || 0,
        raw: data,
        skuUsed: sku,
        endpointUsed: t.label,
      };
    } catch (e) {
      lastErr = e;
    }
  }

  throw new Error(`Ding transfer error: ${lastErr ? lastErr.message : "unknown"}`);
}

module.exports = {
  getAccessToken,
  getBalance,
  sendTopupForHT,
  getLastTokenDiagnostics, // optional
};
