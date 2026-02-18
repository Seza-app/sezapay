const http = require('http');
const fs = require('fs/promises');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_BASE_URL =
  process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const DATA_FILE =
  process.env.RECEIPTS_FILE ||
  path.join(__dirname, 'data', 'electronic_receipts.json');
const MAX_BODY_BYTES = 1024 * 256;

async function ensureDataStore() {
  const dir = path.dirname(DATA_FILE);
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.access(DATA_FILE);
  } catch (_) {
    await fs.writeFile(DATA_FILE, '{}', 'utf8');
  }
}

async function loadStore() {
  await ensureDataStore();
  const raw = await fs.readFile(DATA_FILE, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

async function saveStore(store) {
  const tmp = `${DATA_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(store, null, 2), 'utf8');
  await fs.rename(tmp, DATA_FILE);
}

function json(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

function html(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error('Payload too large');
    }
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8').trim();
  if (!body) return {};
  return JSON.parse(body);
}

function normalizeReceipt(input) {
  const txnId = String(input.txnId || '').trim();
  if (!txnId) return { error: 'txnId is required' };

  const sentAmountHTG = Number(
    input.amountSentHTG ?? input.sentAmountHTG ?? input.amountHTG ?? 0,
  );
  const receivedAmountHTG = Number(
    input.amountReceivedHTG ??
      input.receivedAmountHTG ??
      input.clientAmountHTG ??
      sentAmountHTG,
  );

  return {
    txnId,
    businessName: String(input.businessName || '').trim(),
    accountLabel: String(input.accountLabel || '').trim(),
    createdAt: input.createdAt
      ? new Date(input.createdAt).toISOString()
      : new Date().toISOString(),
    agentName: String(input.agentName || '').trim(),
    resellerId: String(input.resellerId || '').trim(),
    accessCode: String(input.accessCode || '').trim(),
    msisdn: String(input.msisdn || '').replace(/\D/g, ''),
    operatorName: String(input.operatorName || '').trim(),
    clientAmountHTG: receivedAmountHTG,
    amountSentHTG: sentAmountHTG,
    amountReceivedHTG: receivedAmountHTG,
    status: String(input.status || '').trim(),
    receiptUrl:
      String(input.receiptUrl || '').trim() ||
      `${PUBLIC_BASE_URL}/electronic-receipt?txnId=${encodeURIComponent(txnId)}`,
    updatedAt: new Date().toISOString(),
  };
}

function renderReceiptPage(receipt) {
  const esc = (v) =>
    String(v || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');

  const sent = Number(
    receipt.amountSentHTG ?? receipt.sentAmountHTG ?? receipt.amountHTG ?? 0,
  );
  const received = Number(
    receipt.amountReceivedHTG ??
      receipt.receivedAmountHTG ??
      receipt.clientAmountHTG ??
      sent,
  );
  const fmt = (v) =>
    Number.isFinite(v) ? `${v.toFixed(v % 1 === 0 ? 0 : 2)} HTG` : '—';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Electronic Receipt ${esc(receipt.txnId)}</title>
  <style>
    :root {
      --ink:#0f172a;
      --muted:#64748b;
      --line:#dbe3ee;
      --brand:#0ea5e9;
      --brand2:#2563eb;
      --success:#16a34a;
      --bg:#f8fbff;
    }
    * { box-sizing:border-box; }
    body {
      margin:0;
      font-family: Inter, "Segoe UI", Arial, sans-serif;
      color:var(--ink);
      background:
        radial-gradient(900px 500px at -5% -10%, #dbeafe 0%, transparent 60%),
        radial-gradient(900px 500px at 105% 0%, #e0f2fe 0%, transparent 55%),
        var(--bg);
      min-height:100vh;
      padding:24px;
    }
    .wrap { max-width:760px; margin:0 auto; }
    .card {
      background:rgba(255,255,255,.88);
      backdrop-filter: blur(8px);
      border:1px solid rgba(148,163,184,.26);
      border-radius:24px;
      padding:24px;
      box-shadow:0 26px 50px rgba(2, 132, 199, .14);
    }
    .top {
      display:flex;
      justify-content:space-between;
      align-items:flex-start;
      gap:12px;
      margin-bottom:14px;
    }
    .brand { font-size:30px; font-weight:900; letter-spacing:.2px; color:var(--brand2); margin:0; line-height:1; }
    .title { margin:6px 0 6px; font-size:22px; font-weight:900; }
    .muted { color:var(--muted); font-size:13px; margin-bottom:2px; }
    .status {
      display:inline-block;
      padding:7px 12px;
      border-radius:999px;
      font-size:12px;
      font-weight:900;
      background:#ecfdf3;
      color:#166534;
      border:1px solid #bbf7d0;
    }
    .grid {
      display:grid;
      grid-template-columns: 1fr 1fr;
      gap:14px;
      margin-bottom:14px;
    }
    .tile {
      border:1px solid var(--line);
      border-radius:16px;
      padding:14px;
      background:#fff;
    }
    .tile.kpi {
      background:linear-gradient(145deg,#ffffff,#f1f8ff);
      border-color:#bfdbfe;
    }
    .tile .label {
      font-size:12px;
      font-weight:700;
      color:#475569;
      margin-bottom:6px;
      letter-spacing:.2px;
    }
    .tile .value {
      font-size:22px;
      font-weight:900;
      color:#0b1324;
      line-height:1.1;
    }
    .details {
      border-top:1px solid var(--line);
      margin-top:10px;
      padding-top:8px;
    }
    .row { display:flex; justify-content:space-between; border-top:1px solid var(--line); padding:10px 0; gap:14px; }
    .k { color:#334155; }
    .v { font-weight:800; text-align:right; }
    .cta {
      display:flex; justify-content:center; margin-top:18px;
    }
    .btn {
      background:linear-gradient(135deg, #0ea5e9, #2563eb);
      color:#fff; text-decoration:none; font-weight:800; font-size:15px;
      padding:12px 18px; border-radius:13px; border:1px solid #1d4ed8;
      box-shadow:0 12px 24px rgba(37,99,235,.24);
    }
    .footer-note {
      margin-top:14px;
      text-align:center;
      color:#64748b;
      font-size:12px;
      font-weight:600;
    }
    @media (max-width: 700px) {
      body { padding:14px; }
      .card { padding:16px; border-radius:18px; }
      .grid { grid-template-columns:1fr; }
      .brand { font-size:24px; }
      .title { font-size:19px; }
      .top { flex-direction:column; align-items:flex-start; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="top">
        <div>
          <h1 class="brand">SezaPay</h1>
          <h2 class="title">${esc(receipt.accountLabel || 'Electronic Receipt')}</h2>
          <div class="muted">${esc(receipt.businessName || 'SezaPay')}</div>
        </div>
        <div class="status">${esc(receipt.status || 'SUCCESS')}</div>
      </div>

      <div class="grid">
        <div class="tile kpi">
          <div class="label">Montant envoye</div>
          <div class="value">${esc(fmt(received))}</div>
        </div>
        <div class="tile kpi">
          <div class="label">Montant recu</div>
          <div class="value">${esc(fmt(sent))}</div>
        </div>
      </div>

      <div class="details">
        <div class="row"><div class="k">Txn ID</div><div class="v">${esc(receipt.txnId)}</div></div>
        <div class="row"><div class="k">Date</div><div class="v">${esc(receipt.createdAt)}</div></div>
        <div class="row"><div class="k">Agent</div><div class="v">${esc(receipt.agentName)}</div></div>
        <div class="row"><div class="k">Reseller</div><div class="v">${esc(receipt.resellerId)}</div></div>
        <div class="row"><div class="k">Phone</div><div class="v">${esc(receipt.msisdn)}</div></div>
        <div class="row"><div class="k">Operator</div><div class="v">${esc(receipt.operatorName)}</div></div>
      </div>

      <div class="cta">
        <a class="btn" href="https://seza.app/download" target="_blank" rel="noopener">Download Seza App</a>
      </div>
      <div class="footer-note">Electronic receipt generated by SezaPay</div>
    </div>
  </div>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    if (!req.url || !req.method) {
      return json(res, 400, { ok: false, error: 'Bad request' });
    }

    const url = new URL(req.url, PUBLIC_BASE_URL);
    const { pathname } = url;
    const method = req.method.toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      return res.end();
    }

    if (method === 'GET' && pathname === '/health') {
      return json(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/electronic-receipts') {
      const body = await readJsonBody(req);
      const normalized = normalizeReceipt(body);
      if (normalized.error) {
        return json(res, 400, { ok: false, error: normalized.error });
      }

      const store = await loadStore();
      store[normalized.txnId] = normalized;
      await saveStore(store);

      return json(res, 200, {
        ok: true,
        receipt: normalized,
        url: `${PUBLIC_BASE_URL}/electronic-receipt?txnId=${encodeURIComponent(
          normalized.txnId,
        )}`,
      });
    }

    if (method === 'GET' && pathname.startsWith('/api/electronic-receipts/')) {
      const txnId = decodeURIComponent(
        pathname.replace('/api/electronic-receipts/', '').trim(),
      );
      if (!txnId) {
        return json(res, 400, { ok: false, error: 'txnId is required' });
      }

      const store = await loadStore();
      const receipt = store[txnId];
      if (!receipt) {
        return json(res, 404, { ok: false, error: 'Receipt not found' });
      }
      return json(res, 200, { ok: true, receipt });
    }

    if (method === 'GET' && pathname === '/electronic-receipt') {
      const txnId = String(url.searchParams.get('txnId') || '').trim();
      if (!txnId) {
        return html(res, 400, '<h1>Missing txnId</h1>');
      }
      const store = await loadStore();
      const receipt = store[txnId];
      if (!receipt) {
        return html(res, 404, `<h1>Receipt not found: ${txnId}</h1>`);
      }
      return html(res, 200, renderReceiptPage(receipt));
    }

    return json(res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    return json(res, 500, { ok: false, error: error.message || 'Server error' });
  }
});

server.listen(PORT, HOST, () => {
  // eslint-disable-next-line no-console
  console.log(`Electronic receipts API listening on ${HOST}:${PORT}`);
});
