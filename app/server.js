const express = require("express");
const cors = require("cors");
const fetch = require("node-fetch");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Parser = require("rss-parser");

const app = express();
const parser = new Parser();
const PORT = process.env.PORT || 3000;
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "llama2-uncensored:7b";
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434/api/generate";
const ALLOW_INSECURE_TLS = process.env.ALLOW_INSECURE_TLS === "true";
const CLOUD_SYNC_URL = process.env.CLOUD_SYNC_URL || "";
const CLOUD_SYNC_API_KEY = process.env.CLOUD_SYNC_API_KEY || "";
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const insecureAgent = new https.Agent({ rejectUnauthorized: false });

const dataDir = path.join(__dirname, "data");
const USERS_FILE = path.join(dataDir, "users.json");
const FAVORITES_FILE = path.join(dataDir, "favorites.json");
const ALERTS_FILE = path.join(dataDir, "alerts.json");
const TRADES_FILE = path.join(dataDir, "virtual-trades.json");
const EXECUTION_FILE = path.join(dataDir, "execution-settings.json");
const GOALS_FILE = path.join(dataDir, "goals-book.json");
const SUPPORTERS_FILE = path.join(dataDir, "supporters.json");
const clients = new Set();

fs.mkdirSync(dataDir, { recursive: true });
if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, JSON.stringify({ users: [] }, null, 2));
if (!fs.existsSync(FAVORITES_FILE)) {
  fs.writeFileSync(FAVORITES_FILE, JSON.stringify({ global: ["AAPL", "SPY", "BTCUSDT"], byUser: {} }, null, 2));
}
if (!fs.existsSync(ALERTS_FILE)) fs.writeFileSync(ALERTS_FILE, JSON.stringify({ byUser: {} }, null, 2));
if (!fs.existsSync(TRADES_FILE)) fs.writeFileSync(TRADES_FILE, JSON.stringify({ byUser: {} }, null, 2));
if (!fs.existsSync(EXECUTION_FILE)) {
  fs.writeFileSync(EXECUTION_FILE, JSON.stringify({ byUser: {} }, null, 2));
}
if (!fs.existsSync(GOALS_FILE)) fs.writeFileSync(GOALS_FILE, JSON.stringify({ byUser: {} }, null, 2));
if (!fs.existsSync(SUPPORTERS_FILE)) fs.writeFileSync(SUPPORTERS_FILE, JSON.stringify({ leads: [] }, null, 2));

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));
app.get("/launch", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "launch.html"));
});

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf-8"));
}

function writeJson(filePath, payload) {
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2));
}

function readFavoritesDb() {
  const db = readJson(FAVORITES_FILE);
  if (!db.byUser) db.byUser = {};
  if (!db.global) db.global = Array.isArray(db.symbols) ? db.symbols : ["AAPL", "SPY", "BTCUSDT"];
  return db;
}

function readAlertsDb() {
  const db = readJson(ALERTS_FILE);
  if (!db.byUser) db.byUser = {};
  return db;
}

function readTradesDb() {
  const db = readJson(TRADES_FILE);
  if (!db.byUser) db.byUser = {};
  return db;
}

function readExecutionDb() {
  const db = readJson(EXECUTION_FILE);
  if (!db.byUser) db.byUser = {};
  return db;
}

function readGoalsDb() {
  const db = readJson(GOALS_FILE);
  if (!db.byUser) db.byUser = {};
  return db;
}

function readSupportersDb() {
  const db = readJson(SUPPORTERS_FILE);
  if (!db.leads) db.leads = [];
  return db;
}

function encryptSecret(value) {
  if (!value) return "";
  const iv = crypto.randomBytes(16);
  const key = crypto.createHash("sha256").update(JWT_SECRET).digest();
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return `${iv.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSecret(payload) {
  if (!payload) return "";
  const [ivHex, dataHex] = String(payload).split(":");
  if (!ivHex || !dataHex) return "";
  const key = crypto.createHash("sha256").update(JWT_SECRET).digest();
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, Buffer.from(ivHex, "hex"));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]);
  return decrypted.toString("utf8");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const digest = crypto.pbkdf2Sync(password, salt, 100000, 64, "sha512").toString("hex");
  return `${salt}:${digest}`;
}

function verifyPassword(password, storedHash) {
  const [salt, digest] = String(storedHash || "").split(":");
  if (!salt || !digest) return false;
  const next = crypto.pbkdf2Sync(password, salt, 100000, 64, "sha512").toString("hex");
  return crypto.timingSafeEqual(Buffer.from(next, "hex"), Buffer.from(digest, "hex"));
}

function signToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function verifyToken(token) {
  const [header, body, signature] = String(token || "").split(".");
  if (!header || !body || !signature) return null;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  if (expected !== signature) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function authRequired(req, res, next) {
  const raw = req.headers.authorization || "";
  const token = raw.startsWith("Bearer ") ? raw.slice(7) : "";
  const user = verifyToken(token);
  if (!user?.username) return res.status(401).json({ error: "Nicht eingeloggt" });
  req.user = user;
  return next();
}

function fetchSafe(url, options = {}) {
  if (ALLOW_INSECURE_TLS && String(url).startsWith("https://")) {
    return fetch(url, { ...options, agent: insecureAgent });
  }
  return fetch(url, options);
}

async function pushCloudSync(payload) {
  if (!CLOUD_SYNC_URL) return;
  await fetchSafe(CLOUD_SYNC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(CLOUD_SYNC_API_KEY ? { Authorization: `Bearer ${CLOUD_SYNC_API_KEY}` } : {})
    },
    body: JSON.stringify(payload)
  });
}

function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(data);
}

async function getMarketRows(symbols) {
  const quoteUrl = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(","))}`;
  const quoteRes = await fetchSafe(quoteUrl);
  const quoteJson = await quoteRes.json();
  let rows = (quoteJson.quoteResponse?.result || []).map((q) => ({
    symbol: q.symbol,
    name: q.shortName || q.longName || q.symbol,
    price: q.regularMarketPrice,
    change: q.regularMarketChange,
    changePercent: q.regularMarketChangePercent,
    marketState: q.marketState,
    updatedAt: q.regularMarketTime ? new Date(q.regularMarketTime * 1000).toISOString() : null
  }));

  if (!rows.length) {
    const fallbackRows = [];
    for (const s of symbols) {
      const stooqSymbol = `${s.toLowerCase()}.us`;
      const csvRes = await fetchSafe(`https://stooq.com/q/l/?s=${encodeURIComponent(stooqSymbol)}&f=sd2t2ohlcv&h&e=csv`);
      const csv = await csvRes.text();
      const lines = csv.trim().split("\n");
      if (lines.length > 1) {
        const cols = lines[1].split(",");
        fallbackRows.push({
          symbol: s,
          name: s,
          price: Number(cols[6]),
          change: null,
          changePercent: null,
          marketState: "unknown",
          updatedAt: cols[2] && cols[3] ? `${cols[2]}T${cols[3]}Z` : null
        });
      }
    }
    rows = fallbackRows;
  }
  return rows;
}

async function getCryptoRows(symbols) {
  const rows = [];
  for (const s of symbols) {
    const ticker = await fetchSafe(`https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(s)}`);
    const json = await ticker.json();
    rows.push({
      symbol: json.symbol,
      price: Number(json.lastPrice),
      changePercent: Number(json.priceChangePercent),
      high: Number(json.highPrice),
      low: Number(json.lowPrice),
      volume: Number(json.volume)
    });
  }
  return rows;
}

async function getNewsItems(limit = 12) {
  const rssRes = await fetchSafe("https://news.google.com/rss/search?q=Finanzmarkt+Aktien+ETF+Krypto+Gold&hl=de&gl=DE&ceid=DE:de");
  const rssXml = await rssRes.text();
  const feed = await parser.parseString(rssXml);
  return (feed.items || []).slice(0, limit).map((it) => ({
    title: it.title,
    link: it.link,
    source: it.source?.title || "Google News",
    publishedAt: it.pubDate
  }));
}

function getNewsSentiment(items) {
  const positives = ["steigt", "rekord", "gewinn", "rally", "optimistisch", "wachstum", "kaufen"];
  const negatives = ["faellt", "verlust", "crash", "risiko", "inflation", "rezession", "verkaufen"];
  let score = 0;
  for (const item of items) {
    const title = String(item.title || "").toLowerCase();
    for (const p of positives) if (title.includes(p)) score += 1;
    for (const n of negatives) if (title.includes(n)) score -= 1;
  }
  return score;
}

function avg(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stddev(values) {
  if (!values.length) return 0;
  const mean = avg(values);
  const variance = avg(values.map((v) => (v - mean) ** 2));
  return Math.sqrt(variance);
}

function normalizeSymbol(symbol) {
  const sym = String(symbol || "").toUpperCase();
  if (sym === "GOLD") return "GC=F";
  return sym;
}

function denormalizeSymbol(symbol) {
  if (symbol === "GC=F") return "GOLD";
  return symbol;
}

async function getStockSeries(symbol, limit = 40) {
  try {
    const stooqSymbol = `${symbol.toLowerCase()}.us`;
    const csvRes = await fetchSafe(`https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSymbol)}&i=d`);
    const csv = await csvRes.text();
    const rows = csv.trim().split("\n").slice(1).filter(Boolean);
    const parsed = rows.map((line) => {
      const [date, open, high, low, close, volume] = line.split(",");
      return { date, open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume) };
    }).filter((r) => Number.isFinite(r.close) && r.close > 0);
    if (parsed.length) return parsed.slice(-limit);
  } catch {
    // fallback to yahoo
  }

  try {
    const chartRes = await fetchSafe(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=6mo&interval=1d`);
    const chartJson = await chartRes.json();
    const result = chartJson.chart?.result?.[0];
    const ts = result?.timestamp || [];
    const quote = result?.indicators?.quote?.[0] || {};
    const parsed = ts.map((t, i) => ({
      date: new Date(t * 1000).toISOString(),
      open: Number(quote.open?.[i]),
      high: Number(quote.high?.[i]),
      low: Number(quote.low?.[i]),
      close: Number(quote.close?.[i]),
      volume: Number(quote.volume?.[i] || 0)
    })).filter((r) => Number.isFinite(r.close) && r.close > 0);
    if (parsed.length) return parsed.slice(-limit);
  } catch {
    // fallback to synthetic
  }

  const current = (await getMarketRows([symbol]))[0]?.price;
  if (!current) return [];
  const synthetic = [];
  let price = Number(current);
  for (let i = limit; i > 0; i -= 1) {
    const drift = Math.sin(i / 3) * 0.4;
    price = Math.max(0.01, price * (1 + drift / 100));
    synthetic.push({
      date: new Date(Date.now() - i * 3600000).toISOString(),
      open: price * 0.998,
      high: price * 1.005,
      low: price * 0.995,
      close: price,
      volume: 0
    });
  }
  return synthetic;
}

async function getCryptoSeries(symbol, limit = 40) {
  const res = await fetchSafe(`https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&limit=${limit}`);
  const arr = await res.json();
  return arr.map((k) => ({
    date: new Date(k[0]).toISOString(),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5])
  }));
}

async function generateTradeSignal(symbol, preferredCategory) {
  const sym = normalizeSymbol(symbol);
  const isCrypto = sym.endsWith("USDT") || preferredCategory === "krypto";
  const series = isCrypto ? await getCryptoSeries(sym) : await getStockSeries(sym);
  if (!series.length) throw new Error("Keine Chartdaten verfuegbar");
  const closes = series.map((c) => c.close);
  const last = closes[closes.length - 1];
  const fast = avg(closes.slice(-7));
  const slow = avg(closes.slice(-21));
  const returns = closes.slice(1).map((v, i) => Math.log(v / closes[i])).filter((r) => Number.isFinite(r));
  const drift = avg(returns);
  const volatility = stddev(returns);
  const velocity = closes.length > 1 ? closes[closes.length - 1] - closes[closes.length - 2] : 0;
  const prevVelocity = closes.length > 2 ? closes[closes.length - 2] - closes[closes.length - 3] : 0;
  const acceleration = velocity - prevVelocity;
  const kineticEnergy = 0.5 * velocity * velocity;
  const diffusionRatio = volatility > 0 ? Math.abs(drift) / volatility : 0;
  const momentum = ((last - closes[Math.max(0, closes.length - 6)]) / last) * 100;
  const newsItems = await getNewsItems(10);
  const sentiment = getNewsSentiment(newsItems);
  const trendScore = (fast > slow ? 1 : -1) + (momentum > 0 ? 1 : -1) + (sentiment >= 0 ? 1 : -1) + (acceleration > 0 ? 1 : -1);
  const side = trendScore >= 1 ? "buy" : "sell";
  const atrProxy = avg(series.slice(-10).map((c) => c.high - c.low)) || last * 0.01;
  const entry = Number(last.toFixed(4));
  const stopLoss = Number((side === "buy" ? entry - atrProxy * 1.1 : entry + atrProxy * 1.1).toFixed(4));
  const takeProfit = Number((side === "buy" ? entry + atrProxy * 2.1 : entry - atrProxy * 2.1).toFixed(4));
  const expectedMovePct = Number((((takeProfit - entry) / entry) * 100).toFixed(2));
  const confidence = Math.min(95, Math.max(50, 58 + Math.abs(trendScore) * 7 + Math.min(12, Math.abs(sentiment)) + Math.min(8, diffusionRatio * 20)));
  const regime = volatility > 0.03 ? "chaotisch-hochvolatil" : volatility > 0.015 ? "trendend-volatil" : "stabil-trendig";
  const rationale = [
    `Trend: MA7 ${fast.toFixed(2)} vs MA21 ${slow.toFixed(2)}`,
    `Momentum 5 Kerzen: ${momentum.toFixed(2)}%`,
    `News-Sentiment Score: ${sentiment}`,
    `Physik: v=${velocity.toFixed(4)} a=${acceleration.toFixed(4)} E=${kineticEnergy.toFixed(4)}`,
    `Mathe: drift=${drift.toFixed(5)} sigma=${volatility.toFixed(5)} regime=${regime}`
  ];
  return {
    symbol: denormalizeSymbol(sym),
    category: isCrypto ? "krypto" : "aktien",
    side,
    entry,
    stopLoss,
    takeProfit,
    expectedMovePct,
    confidence,
    forecast: side === "buy" ? "Kurzfristig bullischer Bias" : "Kurzfristig bearisher Bias",
    rationale,
    generatedAt: new Date().toISOString(),
    chart: {
      labels: series.map((c) => c.date),
      prices: closes,
      entryLine: closes.map(() => entry),
      tpLine: closes.map(() => takeProfit),
      slLine: closes.map(() => stopLoss)
    },
    quant: {
      drift: Number(drift.toFixed(6)),
      volatility: Number(volatility.toFixed(6)),
      velocity: Number(velocity.toFixed(6)),
      acceleration: Number(acceleration.toFixed(6)),
      kineticEnergy: Number(kineticEnergy.toFixed(6)),
      diffusionRatio: Number(diffusionRatio.toFixed(6)),
      regime
    }
  };
}

function buildTradeBlueprint(signal, options = {}) {
  const accountBalance = Number(options.accountBalance || 10000);
  const riskPct = Number(options.riskPct || 1);
  const leverage = Math.max(1, Number(options.leverage || 1));
  const riskAmount = accountBalance * (riskPct / 100);
  const riskPerUnit = Math.abs(signal.entry - signal.stopLoss) || signal.entry * 0.01;
  const volTargetMultiplier = Number(options.volTargetMultiplier || 1);
  const clampedVolMultiplier = Math.max(0.3, Math.min(1.8, volTargetMultiplier));
  const quantity = Number(((riskAmount / riskPerUnit) * leverage * clampedVolMultiplier).toFixed(4));
  const feePct = Number(options.feePct || 0.04) / 100;
  const estFees = Number(((signal.entry * quantity) * feePct).toFixed(2));
  const rr = Number((Math.abs((signal.takeProfit - signal.entry) / (signal.entry - signal.stopLoss || 1))).toFixed(2));
  const planA = `${signal.side === "buy" ? "Long" : "Short"} am Entry ${signal.entry} mit initialem SL ${signal.stopLoss}.`;
  const planB = `Bei News-Schock oder Spread-Ausweitung Trade aussetzen; nur bei stabilen Spreads neu evaluieren.`;
  const invalidation = signal.side === "buy"
    ? `Setup invalid, wenn Preis unter ${signal.stopLoss} schließt.`
    : `Setup invalid, wenn Preis über ${signal.stopLoss} schließt.`;
  return {
    ...signal,
    blueprint: {
      accountBalance,
      riskPct,
      leverage,
      riskAmount: Number(riskAmount.toFixed(2)),
      volTargetMultiplier: Number(clampedVolMultiplier.toFixed(3)),
      quantity,
      estimatedFees: estFees,
      rewardRisk: rr,
      invalidation,
      scenarios: {
        baseCase: planA,
        riskCase: planB,
        bestCase: `Zielzone ${signal.takeProfit} erreicht, Teilgewinn möglich.`
      }
    }
  };
}

function getDefaultGuardrails() {
  return {
    killSwitch: false,
    maxDailyLossPct: 3,
    maxOpenTrades: 5,
    cooldownMinutes: 10,
    minConfidence: 62
  };
}

function getDayKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function checkGuardrails(settings, trades, signal) {
  const guard = { ...getDefaultGuardrails(), ...(settings.guardrails || {}) };
  if (guard.killSwitch) return { ok: false, reason: "Kill-Switch ist aktiv." };
  if (signal.confidence < Number(guard.minConfidence || 0)) {
    return { ok: false, reason: `Confidence ${signal.confidence} unter Minimum ${guard.minConfidence}.` };
  }
  const openTrades = trades.filter((t) => t.status === "open");
  if (openTrades.length >= Number(guard.maxOpenTrades || 99)) {
    return { ok: false, reason: `Max Open Trades erreicht (${guard.maxOpenTrades}).` };
  }
  const cooldownMs = Number(guard.cooldownMinutes || 0) * 60 * 1000;
  const lastOpened = trades.find((t) => t.openedAt);
  if (lastOpened && cooldownMs > 0) {
    const elapsed = Date.now() - new Date(lastOpened.openedAt).getTime();
    if (elapsed < cooldownMs) return { ok: false, reason: `Cooldown aktiv (${Math.ceil((cooldownMs - elapsed) / 60000)} min).` };
  }
  const dayKey = getDayKey();
  const dayClosed = trades.filter((t) => t.status === "closed" && String(t.closedAt || "").startsWith(dayKey));
  const dailyPnl = dayClosed.reduce((s, t) => s + Number(t.pnlAbs || 0), 0);
  const balance = Number(settings.accountBalance || 10000);
  const maxDailyLossAbs = balance * (Number(guard.maxDailyLossPct || 0) / 100);
  if (dailyPnl <= -Math.abs(maxDailyLossAbs)) {
    return { ok: false, reason: `Daily Loss Limit gerissen (${dailyPnl.toFixed(2)} <= -${Math.abs(maxDailyLossAbs).toFixed(2)}).` };
  }
  return { ok: true, reason: "Guardrails ok" };
}

async function placeKrakenPerpsOrder(settings, order) {
  const apiKey = decryptSecret(settings.apiKeyEnc);
  const apiSecret = decryptSecret(settings.apiSecretEnc);
  if (!apiKey || !apiSecret) throw new Error("Kraken API Daten fehlen");
  const endpoint = settings.baseUrl || "https://futures.kraken.com";
  // Minimaler Adapter: Request wird signiert vorbereitet, kann je nach Kraken-Setup angepasst werden.
  const body = {
    symbol: normalizeSymbol(order.symbol),
    side: order.side,
    size: order.quantity,
    orderType: "mkt"
  };
  const nonce = Date.now().toString();
  const payload = JSON.stringify(body);
  const signature = crypto.createHmac("sha256", apiSecret).update(`${nonce}${payload}`).digest("base64");
  const response = await fetchSafe(`${endpoint}/derivatives/api/v3/sendorder`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "APIKey": apiKey,
      "Nonce": nonce,
      "Authent": signature
    },
    body: payload
  });
  const json = await response.json();
  return { ok: response.ok, provider: "kraken_perps", raw: json };
}

async function placeWebhookOrder(settings, order) {
  if (!settings.webhookUrl) throw new Error("Webhook URL fehlt");
  const response = await fetchSafe(settings.webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(settings.webhookTokenEnc ? { Authorization: `Bearer ${decryptSecret(settings.webhookTokenEnc)}` } : {})
    },
    body: JSON.stringify(order)
  });
  const text = await response.text();
  return { ok: response.ok, provider: "custom_webhook", raw: text };
}

async function getLatestPriceForSymbol(symbol, categoryHint) {
  const sym = normalizeSymbol(symbol);
  const isCrypto = sym.endsWith("USDT") || categoryHint === "krypto";
  if (isCrypto) {
    const rows = await getCryptoRows([sym]);
    return Number(rows[0]?.price || 0);
  }
  const rows = await getMarketRows([sym]);
  return Number(rows[0]?.price || 0);
}

async function getSeriesForSymbol(symbol, categoryHint, limit = 80) {
  const sym = normalizeSymbol(symbol);
  const isCrypto = sym.endsWith("USDT") || categoryHint === "krypto";
  return isCrypto ? getCryptoSeries(sym, limit) : getStockSeries(sym, limit);
}

async function computeVolTargetMultiplier(symbol, category, targetVolPct = 12) {
  const series = await getSeriesForSymbol(symbol, category, 120);
  const closes = series.map((x) => Number(x.close)).filter((v) => Number.isFinite(v) && v > 0);
  const returns = closes.slice(1).map((v, i) => Math.log(v / closes[i])).filter((r) => Number.isFinite(r));
  const sigma = stddev(returns);
  const realizedVol = sigma * Math.sqrt(252);
  const target = Number(targetVolPct) / 100;
  if (!realizedVol || !Number.isFinite(realizedVol)) return 1;
  return target / realizedVol;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * sorted.length)));
  return sorted[idx];
}

function correlation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  const aa = a.slice(-n);
  const bb = b.slice(-n);
  const ma = avg(aa);
  const mb = avg(bb);
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i += 1) {
    const da = aa[i] - ma;
    const db = bb[i] - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  const denom = Math.sqrt(va * vb);
  return denom > 0 ? cov / denom : 0;
}

function buildMonteCarloPaths(lastPrice, drift, sigma, horizon = 30, paths = 150) {
  const results = [];
  for (let p = 0; p < paths; p += 1) {
    const line = [lastPrice];
    let current = lastPrice;
    for (let t = 0; t < horizon; t += 1) {
      const z = (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
      const step = Math.exp((drift - 0.5 * sigma * sigma) + sigma * z);
      current *= step;
      line.push(current);
    }
    results.push(line);
  }
  return results;
}

function calculateTradeMetrics(trades) {
  const closed = trades.filter((t) => t.status === "closed");
  const open = trades.filter((t) => t.status === "open");
  const totalPnl = closed.reduce((sum, t) => sum + Number(t.pnlAbs || 0), 0);
  const unrealizedPnl = open.reduce((sum, t) => sum + Number(t.unrealizedPnl || 0), 0);
  const wins = closed.filter((t) => Number(t.pnlAbs || 0) > 0).length;
  const losses = closed.filter((t) => Number(t.pnlAbs || 0) <= 0).length;
  const winRate = closed.length ? Number(((wins / closed.length) * 100).toFixed(2)) : 0;
  const avgR = closed.length ? Number((closed.reduce((s, t) => s + Number(t.rMultiple || 0), 0) / closed.length).toFixed(2)) : 0;
  const netPnl = totalPnl + unrealizedPnl;
  return {
    total: trades.length,
    open: open.length,
    closed: closed.length,
    wins,
    losses,
    winRate,
    totalPnl: Number(totalPnl.toFixed(2)),
    unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
    netPnl: Number(netPnl.toFixed(2)),
    avgR
  };
}

function buildImprovementSummary(trades) {
  const closed = trades.filter((t) => t.status === "closed");
  if (!closed.length) {
    const metrics = calculateTradeMetrics(trades);
    return {
      headline: metrics.netPnl >= 0 ? "Bot waere aktuell (inkl. offene Trades) im Gewinn." : "Bot waere aktuell (inkl. offene Trades) im Minus.",
      good: ["Risikostruktur ist vorbereitet (Entry/TP/SL aktiv)."],
      improve: ["Mehr abgeschlossene Trades sammeln, damit Winrate und R-Multiple stabil sind."]
    };
  }
  const best = [...closed].sort((a, b) => Number(b.pnlAbs || 0) - Number(a.pnlAbs || 0))[0];
  const worst = [...closed].sort((a, b) => Number(a.pnlAbs || 0) - Number(b.pnlAbs || 0))[0];
  const metrics = calculateTradeMetrics(trades);
  const good = [
    `Winrate aktuell: ${metrics.winRate}% bei ${metrics.closed} abgeschlossenen Trades.`,
    `Bester Trade: ${best.symbol} mit ${Number(best.pnlAbs || 0).toFixed(2)} virtuellen Einheiten.`,
    `Durchschnittliches R-Multiple: ${metrics.avgR}.`
  ];
  const improve = [];
  if (metrics.winRate < 45) improve.push("Filter fuer Einstiege verschaerfen (Trend + News muessen beide passen).");
  if (metrics.avgR < 0.5) improve.push("Chance/Risiko verbessern: TP weiter oder SL enger setzen.");
  if (metrics.totalPnl < 0) improve.push("Positionsgroesse temporär reduzieren, bis die Trefferquote steigt.");
  improve.push(`Schwaechster Trade war ${worst.symbol} (${Number(worst.pnlAbs || 0).toFixed(2)}). Aehnliche Setups meiden.`);
  return {
    headline: metrics.netPnl >= 0 ? "Virtueller Bot waere aktuell im Gewinn." : "Virtueller Bot waere aktuell im Minus.",
    good,
    improve
  };
}

async function runVirtualTrader() {
  const favoritesDb = readFavoritesDb();
  const execDb = readExecutionDb();
  const users = Object.keys(favoritesDb.byUser);
  if (!users.length) return;
  const tradesDb = readTradesDb();
  for (const username of users) {
    const symbols = favoritesDb.byUser[username] || favoritesDb.global || [];
    if (!symbols.length) continue;
    const userTrades = tradesDb.byUser[username] || [];
    const openTrades = userTrades.filter((t) => t.status === "open");
    for (const t of openTrades) {
      try {
        const openedAtMs = new Date(t.openedAt || t.generatedAt || Date.now()).getTime();
        const maxHoldMs = 2 * 60 * 60 * 1000;
        const current = await getLatestPriceForSymbol(t.symbol, t.category);
        if (!current) continue;
        t.lastPrice = current;
        t.unrealizedPnl = Number((((t.side === "buy" ? current - t.entry : t.entry - current) * t.quantity)).toFixed(2));
        const hitTp = t.side === "buy" ? current >= t.takeProfit : current <= t.takeProfit;
        const hitSl = t.side === "buy" ? current <= t.stopLoss : current >= t.stopLoss;
        const timedExit = Date.now() - openedAtMs >= maxHoldMs;
        if (hitTp || hitSl || timedExit) {
          t.status = "closed";
          t.closedAt = new Date().toISOString();
          t.exit = current;
          t.closeReason = hitTp ? "tp" : hitSl ? "sl" : "time";
          t.pnlAbs = Number((((t.side === "buy" ? current - t.entry : t.entry - current) * t.quantity)).toFixed(2));
          t.pnlPct = Number((((t.pnlAbs / (t.entry * t.quantity)) * 100)).toFixed(2));
          const riskPerUnit = Math.abs(t.entry - t.stopLoss) || 1;
          t.rMultiple = Number(((current - t.entry) / riskPerUnit * (t.side === "buy" ? 1 : -1)).toFixed(2));
          broadcast("trade-closed", { username, trade: t });
        }
      } catch {
        // ignore price check error
      }
    }

    const focus = symbols.find((s) => s === "XAUUSD" || s === "GOLD") || symbols[0];
    const hasOpenForFocus = openTrades.some((t) => normalizeSymbol(t.symbol) === normalizeSymbol(focus));
    if (hasOpenForFocus) {
      tradesDb.byUser[username] = userTrades.slice(0, 80);
      continue;
    }
    try {
      const signal = await generateTradeSignal(focus);
      const settings = execDb.byUser[username] || { accountBalance: 10000, riskPct: 1, leverage: 1 };
      const guard = checkGuardrails(settings, userTrades, signal);
      if (!guard.ok) {
        broadcast("assistant-message", { username, text: `Auto-Trade pausiert: ${guard.reason}` });
        tradesDb.byUser[username] = userTrades.slice(0, 80);
        continue;
      }
      const volTargetMultiplier = await computeVolTargetMultiplier(signal.symbol, signal.category, settings.targetVolPct || 12);
      const planned = buildTradeBlueprint(signal, { ...settings, volTargetMultiplier });
      const signalWithPlan = { ...signal, blueprint: planned.blueprint };
      signalWithPlan.id = crypto.randomUUID();
      signalWithPlan.status = "open";
      signalWithPlan.openedAt = new Date().toISOString();
      signalWithPlan.virtualCapital = signalWithPlan.blueprint.accountBalance;
      signalWithPlan.riskPct = signalWithPlan.blueprint.riskPct;
      signalWithPlan.quantity = signalWithPlan.blueprint.quantity;
      signalWithPlan.notional = Number((signalWithPlan.quantity * signalWithPlan.entry).toFixed(2));
      signalWithPlan.lastPrice = signalWithPlan.entry;
      signalWithPlan.unrealizedPnl = 0;
      signalWithPlan.rMultiple = 0;
      tradesDb.byUser[username] = tradesDb.byUser[username] || [];
      tradesDb.byUser[username].unshift(signalWithPlan);
      tradesDb.byUser[username] = tradesDb.byUser[username].slice(0, 80);
      broadcast("signal", { username, signal: signalWithPlan });
      broadcast("assistant-message", {
        username,
        text: `Hey ${username}, ich wuerde jetzt ${signalWithPlan.side === "buy" ? "kaufen" : "verkaufen"}: ${signalWithPlan.symbol}. Entry ${signalWithPlan.entry}, TP ${signalWithPlan.takeProfit}, SL ${signalWithPlan.stopLoss}, Qty ${signalWithPlan.quantity}.`
      });
    } catch {
      // Ignore single symbol failure.
    }
  }
  writeJson(TRADES_FILE, tradesDb);
}

async function evaluateAlerts() {
  const alertsDb = readAlertsDb();
  const symbols = [...new Set(Object.values(alertsDb.byUser).flat().map((a) => a.symbol))];
  if (!symbols.length) return;
  const marketRows = await getMarketRows(symbols);
  const priceMap = new Map(marketRows.map((r) => [r.symbol, Number(r.price)]));
  let changed = false;

  for (const [username, alerts] of Object.entries(alertsDb.byUser)) {
    for (const alert of alerts) {
      const current = priceMap.get(alert.symbol);
      if (!current || alert.triggered) continue;
      const hitAbove = alert.direction === "above" && current >= alert.target;
      const hitBelow = alert.direction === "below" && current <= alert.target;
      if (hitAbove || hitBelow) {
        alert.triggered = true;
        alert.triggeredAt = new Date().toISOString();
        changed = true;
        broadcast("alert", { username, ...alert, currentPrice: current });
      }
    }
  }
  if (changed) writeJson(ALERTS_FILE, alertsDb);
}

function categoryGuide(category) {
  const map = {
    aktien: "Fokus auf Einzelaktien: Chancen, Risiken, Kennzahlen und kurzfristige Trigger.",
    krypto: "Fokus auf Krypto: Volatilitaet, Liquiditaet, Marktstruktur und Risiko klar markieren.",
    etfs: "Fokus auf ETFs: Kosten, Tracking, Diversifikation und Rebalancing erklaeren.",
    news: "Fokus auf News: Wirkung auf Marktsegmente, moegliche Szenarien und Zeitfenster.",
    favoriten: "Fokus auf Watchlist/Favoriten: Priorisieren, vergleichen und naechste Schritte nennen."
  };
  return map[category] || "Allgemeine Finanzanalyse mit klaren, kompakten Antworten.";
}

function getMotivationQuote() {
  const quotes = [
    "Disziplin ist teurer als Talent - aber sie zahlt lebenslang Dividenden.",
    "Kapital folgt Klarheit: Wer seinen Plan kennt, gewinnt Zeit und Rendite.",
    "Jeder Tag ohne Fokus kostet Zinseszins auf dein Potenzial.",
    "Ein Milliardaer denkt in Systemen, nicht in Ausreden.",
    "Was du heute misst, wird morgen besser. Was du ignorierst, wird teurer.",
    "Luxus beginnt mit Kontrolle: Risiko managen, Chancen skalieren."
  ];
  return quotes[Math.floor(Math.random() * quotes.length)];
}

app.get("/api/health", async (_req, res) => {
  try {
    const ollamaRes = await fetchSafe("http://127.0.0.1:11434/api/tags");
    return res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      services: { ollama: ollamaRes.ok }
    });
  } catch {
    return res.json({
      ok: true,
      timestamp: new Date().toISOString(),
      services: { ollama: false }
    });
  }
});

app.get("/api/elite/quote", (_req, res) => {
  res.json({
    quote: getMotivationQuote(),
    at: new Date().toISOString()
  });
});

app.post("/api/auth/register", (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password || password.length < 6) {
    return res.status(400).json({ error: "Benutzername und Passwort (>=6) erforderlich" });
  }
  const db = readJson(USERS_FILE);
  if (db.users.some((u) => u.username === username)) {
    return res.status(400).json({ error: "Benutzername existiert bereits" });
  }
  db.users.push({ username, passwordHash: hashPassword(password), createdAt: new Date().toISOString() });
  writeJson(USERS_FILE, db);
  const token = signToken({ username, iat: Date.now() });
  return res.json({ token, username });
});

app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body || {};
  const db = readJson(USERS_FILE);
  const user = db.users.find((u) => u.username === username);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: "Login fehlgeschlagen" });
  }
  const token = signToken({ username, iat: Date.now() });
  return res.json({ token, username });
});

app.get("/api/auth/me", authRequired, (req, res) => {
  res.json({ username: req.user.username });
});

app.get("/api/live/market", async (req, res) => {
  try {
    const symbols = (req.query.symbols || "AAPL,MSFT,SPY,QQQ").split(",");
    const rows = await getMarketRows(symbols);
    res.json({ category: "stocks_etfs", rows });
  } catch (err) {
    res.status(500).json({ error: "Marktdaten konnten nicht geladen werden", detail: err.message });
  }
});

app.get("/api/live/crypto", async (req, res) => {
  try {
    const symbols = (req.query.symbols || "BTCUSDT,ETHUSDT,SOLUSDT").split(",");
    const rows = await getCryptoRows(symbols);
    res.json({ category: "crypto", rows });
  } catch (err) {
    res.status(500).json({ error: "Krypto Live-Daten konnten nicht geladen werden", detail: err.message });
  }
});

app.get("/api/news", async (_req, res) => {
  try {
    const items = await getNewsItems(12);
    res.json({ category: "news", items });
  } catch (err) {
    res.status(500).json({ error: "News konnten nicht geladen werden", detail: err.message });
  }
});

app.get("/api/favorites", authRequired, (req, res) => {
  const db = readFavoritesDb();
  res.json({ symbols: db.byUser[req.user.username] || db.global || [] });
});

app.get("/api/goals", authRequired, (req, res) => {
  const db = readGoalsDb();
  res.json({ goals: db.byUser[req.user.username] || [] });
});

app.post("/api/goals", authRequired, (req, res) => {
  const { title, targetDate, metric, targetValue, notes } = req.body || {};
  if (!title) return res.status(400).json({ error: "title ist Pflicht" });
  const db = readGoalsDb();
  db.byUser[req.user.username] = db.byUser[req.user.username] || [];
  const goal = {
    id: crypto.randomUUID(),
    title: String(title),
    targetDate: targetDate || null,
    metric: metric || "fortschritt",
    targetValue: Number(targetValue || 100),
    progress: 0,
    notes: notes || "",
    status: "active",
    createdAt: new Date().toISOString(),
    checkins: []
  };
  db.byUser[req.user.username].unshift(goal);
  writeJson(GOALS_FILE, db);
  res.json(goal);
});

app.post("/api/goals/:goalId/checkin", authRequired, (req, res) => {
  const { goalId } = req.params;
  const { progressDelta, note, absoluteProgress } = req.body || {};
  const db = readGoalsDb();
  const goals = db.byUser[req.user.username] || [];
  const goal = goals.find((g) => g.id === goalId);
  if (!goal) return res.status(404).json({ error: "Goal nicht gefunden" });
  if (typeof absoluteProgress === "number") goal.progress = Math.max(0, absoluteProgress);
  else goal.progress = Math.max(0, goal.progress + Number(progressDelta || 0));
  if (goal.progress >= goal.targetValue) goal.status = "completed";
  goal.checkins.unshift({
    at: new Date().toISOString(),
    progress: goal.progress,
    note: note || ""
  });
  goal.checkins = goal.checkins.slice(0, 40);
  writeJson(GOALS_FILE, db);
  res.json(goal);
});

app.post("/api/supporters", (req, res) => {
  const { name, email, message, budget, referredBy, source } = req.body || {};
  if (!name || !email) return res.status(400).json({ error: "name und email sind Pflicht" });
  const db = readSupportersDb();
  const referralCode = String(name).trim().toUpperCase().slice(0, 4) + Math.floor(Math.random() * 900 + 100);
  db.leads.unshift({
    id: crypto.randomUUID(),
    name: String(name),
    email: String(email),
    message: message || "",
    budget: Number(budget || 0),
    referredBy: referredBy || null,
    source: source || "app",
    referralCode,
    createdAt: new Date().toISOString()
  });
  db.leads = db.leads.slice(0, 1000);
  writeJson(SUPPORTERS_FILE, db);
  res.json({ ok: true, referralCode });
});

app.get("/api/supporters", authRequired, (req, res) => {
  const db = readSupportersDb();
  res.json({ leads: db.leads.slice(0, 200) });
});

app.get("/api/supporters/stats", (_req, res) => {
  const db = readSupportersDb();
  const founderSlotsTotal = 200;
  const founderSlotsLeft = Math.max(0, founderSlotsTotal - db.leads.length);
  const topSources = {};
  for (const lead of db.leads) {
    const s = lead.source || "unknown";
    topSources[s] = (topSources[s] || 0) + 1;
  }
  res.json({
    leads: db.leads.length,
    founderSlotsTotal,
    founderSlotsLeft,
    topSources
  });
});

app.get("/api/launch/email-sequence/:email", (_req, res) => {
  const { email } = _req.params;
  const sequence = [
    { day: 0, subject: "Willkommen bei Nemesis Founder Circle", body: `Hi ${email}, danke fuer dein Interesse. Hier ist dein VIP-Zugang zur Prelaunch-Watchlist.` },
    { day: 2, subject: "Inside the Quant Engine", body: "Heute zeigen wir dir, wie Nemesis mit Risk-Guardrails und Quant-Signalen arbeitet." },
    { day: 5, subject: "Founder Slots werden knapp", body: "Die ersten Founder-Tiers sind fast ausverkauft. Sichere dir jetzt deinen Vorteil." },
    { day: 9, subject: "Launch in 48h", body: "Finale Erinnerung: Launch startet in 48 Stunden. Bonus fuer fruehe Unterstuetzer aktiv." },
    { day: 12, subject: "Letzter Tag fuer Founder Bonus", body: "Heute ist die letzte Chance auf Founder-Konditionen." }
  ];
  res.json({ email, sequence });
});

app.get("/api/launch/kit", authRequired, (req, res) => {
  const supporters = readSupportersDb().leads;
  const stats = calculateTradeMetrics(readTradesDb().byUser[req.user.username] || []);
  const kit = {
    brand: "Nemesis AI Trader",
    positioning: "Luxury Quant Trading OS fuer ambitionierte Investoren.",
    elevatorPitch:
      "Nemesis verbindet institutionelle Quant-Logik, luxuriöses Design und Live-Execution in einer Plattform, " +
      "damit Trader wie ein professionelles Desk arbeiten koennen.",
    targetAudience: [
      "Trader und Investoren mit Performance-Fokus",
      "Finanz-Entrepreneurs und Wealth-Builder",
      "Tech-affine Nutzer, die Automatisierung und Risk-Control wollen"
    ],
    rewardTiers: [
      { tier: "49 EUR", name: "Early Supporter", benefit: "Founder Badge + 3 Monate Pro" },
      { tier: "149 EUR", name: "Pro Access", benefit: "12 Monate Pro + exklusives Setup-Call Recording" },
      { tier: "499 EUR", name: "Elite Desk", benefit: "Lifetime Core + Priority Features Voting" }
    ],
    launchPlan30d: [
      "Woche 1: Waitlist + Demo-Videos + Landing mit Lead-Form",
      "Woche 2: Kickstarter Prelaunch Seite + Testimonials sammeln",
      "Woche 3: Launch-Woche mit Daily Updates und Live Q&A",
      "Woche 4: Conversion Push + Community Upsell + Referral"
    ],
    tractionNow: {
      supporterLeads: supporters.length,
      tradingMetrics: stats
    },
    callToAction:
      "Unterstuetze Nemesis jetzt und sichere dir den Founder-Vorteil bevor der Preis fuer die breite Masse steigt."
  };
  res.json(kit);
});

app.post("/api/favorites", authRequired, async (req, res) => {
  const body = req.body || {};
  const symbols = Array.isArray(body.symbols) ? body.symbols.map((s) => String(s).toUpperCase()) : null;
  if (!symbols) return res.status(400).json({ error: "symbols muss ein Array sein" });
  const db = readFavoritesDb();
  db.byUser[req.user.username] = symbols;
  writeJson(FAVORITES_FILE, db);
  try {
    await pushCloudSync({ type: "favorites.update", username: req.user.username, symbols });
  } catch {
    // Cloud sync remains optional.
  }
  return res.json({ symbols });
});

app.get("/api/alerts", authRequired, (req, res) => {
  const db = readAlertsDb();
  res.json({ alerts: db.byUser[req.user.username] || [] });
});

app.post("/api/alerts", authRequired, (req, res) => {
  const { symbol, target, direction } = req.body || {};
  if (!symbol || !target || !["above", "below"].includes(direction)) {
    return res.status(400).json({ error: "symbol, target und direction (above/below) sind Pflicht" });
  }
  const db = readAlertsDb();
  const nextAlert = {
    id: crypto.randomUUID(),
    symbol: String(symbol).toUpperCase(),
    target: Number(target),
    direction,
    triggered: false,
    createdAt: new Date().toISOString()
  };
  db.byUser[req.user.username] = db.byUser[req.user.username] || [];
  db.byUser[req.user.username].push(nextAlert);
  writeJson(ALERTS_FILE, db);
  res.json(nextAlert);
});

app.get("/api/stream/updates", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  clients.add(res);
  res.write(`event: connected\ndata: {"ok":true}\n\n`);
  req.on("close", () => clients.delete(res));
});

app.get("/api/trades/signal", authRequired, async (req, res) => {
  try {
    const symbol = String(req.query.symbol || "AAPL").toUpperCase();
    const category = String(req.query.category || "aktien");
    const signal = await generateTradeSignal(symbol, category);
    res.json(signal);
  } catch (err) {
    res.status(500).json({ error: "Signal konnte nicht berechnet werden", detail: err.message });
  }
});

app.get("/api/trades/history", authRequired, (req, res) => {
  const tradesDb = readTradesDb();
  res.json({ trades: tradesDb.byUser[req.user.username] || [] });
});

app.get("/api/trades/overview", authRequired, (req, res) => {
  const tradesDb = readTradesDb();
  const trades = tradesDb.byUser[req.user.username] || [];
  const metrics = calculateTradeMetrics(trades);
  const buyCount = trades.filter((t) => t.side === "buy").length;
  const sellCount = trades.filter((t) => t.side === "sell").length;
  res.json({ ...metrics, buyCount, sellCount, last: trades[0] || null });
});

app.get("/api/trades/review", authRequired, (req, res) => {
  const tradesDb = readTradesDb();
  const trades = tradesDb.byUser[req.user.username] || [];
  const metrics = calculateTradeMetrics(trades);
  const summary = buildImprovementSummary(trades);
  res.json({ metrics, summary });
});

app.get("/api/trades/quant-report", authRequired, async (req, res) => {
  try {
    const favorites = (readFavoritesDb().byUser[req.user.username] || []).slice(0, 6);
    const symbols = favorites.length ? favorites : ["AAPL", "BTCUSDT", "GOLD"];
    const returnsBySymbol = {};
    const latestBySymbol = {};
    for (const s of symbols) {
      const category = s.endsWith("USDT") ? "krypto" : "aktien";
      const series = await getSeriesForSymbol(s, category, 90);
      const closes = series.map((x) => Number(x.close)).filter((v) => Number.isFinite(v) && v > 0);
      latestBySymbol[s] = closes[closes.length - 1] || 0;
      returnsBySymbol[s] = closes.slice(1).map((v, i) => Math.log(v / closes[i])).filter((r) => Number.isFinite(r));
    }

    const matrix = symbols.map((a) => symbols.map((b) => Number(correlation(returnsBySymbol[a] || [], returnsBySymbol[b] || []).toFixed(3))));

    const openTrades = (readTradesDb().byUser[req.user.username] || []).filter((t) => t.status === "open");
    const portReturns = [];
    for (let i = 0; i < 70; i += 1) {
      let r = 0;
      for (const t of openTrades) {
        const arr = returnsBySymbol[t.symbol] || [];
        if (arr.length > i) {
          const sign = t.side === "buy" ? 1 : -1;
          r += arr[arr.length - 1 - i] * sign;
        }
      }
      if (openTrades.length) r /= openTrades.length;
      if (Number.isFinite(r)) portReturns.push(r);
    }
    const sorted = [...portReturns].sort((a, b) => a - b);
    const var95 = percentile(sorted, 0.05);
    const tail = sorted.filter((x) => x <= var95);
    const cvar95 = tail.length ? avg(tail) : var95;
    const sigma = stddev(portReturns);
    const mu = avg(portReturns);

    const targetVol = Number((readExecutionDb().byUser[req.user.username]?.targetVolPct ?? 12)) / 100;
    const realizedVol = sigma * Math.sqrt(252);
    const volTargetMultiplier = realizedVol > 0 ? Number((targetVol / realizedVol).toFixed(3)) : 1;

    const firstSymbol = symbols[0];
    const mc = buildMonteCarloPaths(latestBySymbol[firstSymbol] || 1, mu, Math.max(0.0001, sigma), 30, 120);
    const endings = mc.map((line) => line[line.length - 1]).sort((a, b) => a - b);
    const mcSummary = {
      p10: Number(percentile(endings, 0.1).toFixed(4)),
      p50: Number(percentile(endings, 0.5).toFixed(4)),
      p90: Number(percentile(endings, 0.9).toFixed(4))
    };

    res.json({
      symbols,
      correlation: { labels: symbols, matrix },
      risk: {
        var95: Number(var95.toFixed(6)),
        cvar95: Number(cvar95.toFixed(6)),
        mu: Number(mu.toFixed(6)),
        sigma: Number(sigma.toFixed(6)),
        realizedVolAnnual: Number(realizedVol.toFixed(4)),
        targetVolAnnual: targetVol,
        volTargetMultiplier
      },
      monteCarlo: {
        symbol: firstSymbol,
        summary: mcSummary,
        samplePath: mc[0] || []
      }
    });
  } catch (err) {
    res.status(500).json({ error: "Quant-Report konnte nicht berechnet werden", detail: err.message });
  }
});

app.post("/api/trades/run-cycle", authRequired, async (_req, res) => {
  await runVirtualTrader();
  const tradesDb = readTradesDb();
  const trades = tradesDb.byUser[_req.user.username] || [];
  res.json({ ok: true, metrics: calculateTradeMetrics(trades) });
});

app.get("/api/execution/settings", authRequired, (req, res) => {
  const db = readExecutionDb();
  const current = db.byUser[req.user.username] || { mode: "paper", accountBalance: 10000, riskPct: 1, leverage: 1 };
  res.json({
    mode: current.mode || "paper",
    accountBalance: Number(current.accountBalance || 10000),
    riskPct: Number(current.riskPct || 1),
    leverage: Number(current.leverage || 1),
    targetVolPct: Number(current.targetVolPct || 12),
    guardrails: { ...getDefaultGuardrails(), ...(current.guardrails || {}) },
    krakenConfigured: Boolean(current.apiKeyEnc && current.apiSecretEnc),
    webhookConfigured: Boolean(current.webhookUrl)
  });
});

app.post("/api/execution/settings", authRequired, (req, res) => {
  const {
    mode, accountBalance, riskPct, leverage,
    krakenApiKey, krakenApiSecret, krakenBaseUrl, webhookUrl, webhookToken,
    guardrails, targetVolPct
  } = req.body || {};
  const db = readExecutionDb();
  const prev = db.byUser[req.user.username] || {};
  db.byUser[req.user.username] = {
    ...prev,
    mode: mode || prev.mode || "paper",
    accountBalance: Number(accountBalance || prev.accountBalance || 10000),
    riskPct: Number(riskPct || prev.riskPct || 1),
    leverage: Number(leverage || prev.leverage || 1),
    targetVolPct: Number(targetVolPct || prev.targetVolPct || 12),
    baseUrl: krakenBaseUrl || prev.baseUrl || "https://futures.kraken.com",
    webhookUrl: webhookUrl || prev.webhookUrl || "",
    guardrails: { ...getDefaultGuardrails(), ...(prev.guardrails || {}), ...(guardrails || {}) },
    apiKeyEnc: krakenApiKey ? encryptSecret(krakenApiKey) : prev.apiKeyEnc || "",
    apiSecretEnc: krakenApiSecret ? encryptSecret(krakenApiSecret) : prev.apiSecretEnc || "",
    webhookTokenEnc: webhookToken ? encryptSecret(webhookToken) : prev.webhookTokenEnc || ""
  };
  writeJson(EXECUTION_FILE, db);
  res.json({ ok: true });
});

app.get("/api/trades/blueprint", authRequired, async (req, res) => {
  try {
    const symbol = String(req.query.symbol || "AAPL").toUpperCase();
    const category = String(req.query.category || "aktien");
    const exec = readExecutionDb().byUser[req.user.username] || {};
    const signal = await generateTradeSignal(symbol, category);
    const volTargetMultiplier = await computeVolTargetMultiplier(signal.symbol, signal.category, exec.targetVolPct || 12);
    const blueprint = buildTradeBlueprint(signal, { ...exec, volTargetMultiplier });
    res.json(blueprint);
  } catch (err) {
    res.status(500).json({ error: "Blueprint konnte nicht berechnet werden", detail: err.message });
  }
});

app.post("/api/trades/execute", authRequired, async (req, res) => {
  try {
    const { symbol, category } = req.body || {};
    const execDb = readExecutionDb();
    const settings = execDb.byUser[req.user.username] || { mode: "paper", accountBalance: 10000, riskPct: 1, leverage: 1 };
    const signal = await generateTradeSignal(symbol || "AAPL", category || "aktien");
    const volTargetMultiplier = await computeVolTargetMultiplier(signal.symbol, signal.category, settings.targetVolPct || 12);
    const planned = buildTradeBlueprint(signal, { ...settings, volTargetMultiplier });
    const tradesDb = readTradesDb();
    const userTrades = tradesDb.byUser[req.user.username] || [];
    const guard = checkGuardrails(settings, userTrades, signal);
    if (!guard.ok) return res.status(400).json({ error: "Trade geblockt", reason: guard.reason, signal });
    const order = {
      username: req.user.username,
      symbol: planned.symbol,
      side: planned.side,
      quantity: planned.blueprint.quantity,
      entry: planned.entry,
      stopLoss: planned.stopLoss,
      takeProfit: planned.takeProfit,
      leverage: planned.blueprint.leverage
    };

    let executionResult = { ok: true, provider: "paper", raw: "paper-trade simulated" };
    if (settings.mode === "kraken_perps") executionResult = await placeKrakenPerpsOrder(settings, order);
    if (settings.mode === "custom_webhook") executionResult = await placeWebhookOrder(settings, order);

    const trade = {
      ...planned,
      id: crypto.randomUUID(),
      status: "open",
      openedAt: new Date().toISOString(),
      quantity: planned.blueprint.quantity,
      notional: Number((planned.entry * planned.blueprint.quantity).toFixed(2)),
      lastPrice: planned.entry,
      unrealizedPnl: 0,
      execution: {
        mode: settings.mode || "paper",
        providerOk: executionResult.ok,
        response: executionResult.raw
      }
    };
    tradesDb.byUser[req.user.username] = tradesDb.byUser[req.user.username] || [];
    tradesDb.byUser[req.user.username].unshift(trade);
    tradesDb.byUser[req.user.username] = tradesDb.byUser[req.user.username].slice(0, 120);
    writeJson(TRADES_FILE, tradesDb);
    broadcast("signal", { username: req.user.username, signal: trade });
    res.json({ ok: true, trade, executionResult });
  } catch (err) {
    res.status(500).json({ error: "Trade konnte nicht ausgeführt werden", detail: err.message });
  }
});

app.post("/api/chat", authRequired, async (req, res) => {
  const { message, category, context } = req.body || {};
  if (!message) return res.status(400).json({ error: "message fehlt" });
  const guide = categoryGuide(category);
  const systemHint = [
    "Du bist ein Finanz-Agent fuer eine Trading- und Investment-App.",
    "Antworte auf Deutsch, praezise und ohne Anlageempfehlungsgarantie.",
    `Kategorie: ${category || "allgemein"}.`,
    `Routing-Guide: ${guide}`,
    "Wenn Nutzerdaten vorliegen, nutze sie fuer konkret umsetzbare Prioritaeten."
  ].join(" ");

  try {
    const ollamaRes = await fetchSafe(OLLAMA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        prompt: `${systemHint}\n\nKontext: ${JSON.stringify(context || {})}\n\nNutzerfrage: ${message}`,
        stream: false
      })
    });
    const data = await ollamaRes.json();
    res.json({ model: OLLAMA_MODEL, response: data.response || "Keine Antwort erhalten." });
  } catch (err) {
    res.status(500).json({ error: "Ollama nicht erreichbar", detail: err.message });
  }
});

setInterval(() => {
  evaluateAlerts().catch(() => {});
}, 12000);

setInterval(() => {
  runVirtualTrader().catch(() => {});
}, 45000);

setInterval(async () => {
  try {
    const latest = (await getNewsItems(3)).map((it) => ({ title: it.title, link: it.link }));
    broadcast("news", { items: latest, ts: new Date().toISOString() });
  } catch {
    // noop
  }
}, 90000);

app.listen(PORT, () => {
  console.log(`Nemesis Finanzen App läuft auf http://localhost:${PORT}`);
});

