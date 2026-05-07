let activeCategory = "aktien";
let token = localStorage.getItem("nemesis_token") || "";
let currentUser = null;
let marketChart = null;
let signalChart = null;
let executiveMode = localStorage.getItem("nemesis_executive_mode") === "true";
let boardroomMode = localStorage.getItem("nemesis_boardroom_mode") === "true";
let ambienceOn = false;
let audioCtx = null;
let masterGain = null;
let jazzTimers = [];
let ambienceProfile = localStorage.getItem("nemesis_ambience_profile") || "jazz";
let marketSigma = 0.01;

async function getJson(url, options) {
  const headers = { ...(options?.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...(options || {}), headers });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json();
}

function setAuthState(text) {
  document.getElementById("authState").textContent = text;
}

function applyExecutiveModeUI() {
  document.body.classList.toggle("executive-mode", executiveMode);
  const btn = document.getElementById("executiveToggle");
  if (btn) btn.textContent = `Executive Mode: ${executiveMode ? "AN" : "AUS"}`;
}

function bindExecutiveMode() {
  applyExecutiveModeUI();
  document.getElementById("executiveToggle").addEventListener("click", () => {
    executiveMode = !executiveMode;
    localStorage.setItem("nemesis_executive_mode", String(executiveMode));
    applyExecutiveModeUI();
  });
}

function applyThemeModeUI() {
  document.body.classList.toggle("boardroom-mode", boardroomMode);
  const btn = document.getElementById("themeToggle");
  if (btn) btn.textContent = `Theme: ${boardroomMode ? "Boardroom" : "Miami"}`;
}

function bindThemeMode() {
  applyThemeModeUI();
  document.getElementById("themeToggle").addEventListener("click", () => {
    boardroomMode = !boardroomMode;
    localStorage.setItem("nemesis_boardroom_mode", String(boardroomMode));
    applyThemeModeUI();
  });
}

function playTone(freq, type, startAt, dur, gainLevel) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(gainLevel, startAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
  osc.connect(gain);
  gain.connect(masterGain);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.03);
}

function scheduleJazzLoop() {
  if (!audioCtx || !ambienceOn) return;
  const now = audioCtx.currentTime + 0.05;
  const chordRoots = [130.81, 146.83, 164.81, 174.61];
  const root = chordRoots[Math.floor(Math.random() * chordRoots.length)];
  const third = root * 1.2599;
  const fifth = root * 1.4983;
  const seventh = root * 1.7818;
  playTone(root / 2, "sine", now, 0.55, 0.05);
  playTone(root, "triangle", now, 1.2, 0.02);
  playTone(third, "triangle", now, 1.2, 0.018);
  playTone(fifth, "triangle", now, 1.2, 0.018);
  playTone(seventh, "triangle", now, 1.2, 0.014);

  // Light solo phrase
  const scale = [1, 1.122, 1.26, 1.335, 1.498, 1.682, 1.887];
  for (let i = 0; i < 4; i += 1) {
    const f = root * 2 * scale[Math.floor(Math.random() * scale.length)];
    playTone(f, "sawtooth", now + 0.2 + i * 0.22, 0.16, 0.009);
  }
}

function scheduleDeepFocusLoop() {
  if (!audioCtx || !ambienceOn) return;
  const now = audioCtx.currentTime + 0.05;
  const base = 110;
  playTone(base, "sine", now, 1.6, 0.028);
  playTone(base * 1.5, "sine", now + 0.45, 1.1, 0.02);
  playTone(base * 2.01, "triangle", now + 0.8, 0.7, 0.014);
}

function scheduleNoirLoop() {
  if (!audioCtx || !ambienceOn) return;
  const now = audioCtx.currentTime + 0.05;
  const base = 98;
  playTone(base, "triangle", now, 0.9, 0.03);
  playTone(base * 1.26, "sawtooth", now + 0.25, 0.5, 0.012);
  playTone(base * 1.5, "triangle", now + 0.65, 0.45, 0.012);
}

function getVolMultiplier() {
  // Mehr Volatilitaet = intensiveres Ambiente.
  return Math.max(0.75, Math.min(1.55, 1 + (marketSigma - 0.01) * 25));
}

function applyMasterVolume() {
  if (!masterGain) return;
  const base = Number(document.getElementById("ambienceVolume").value || 35) / 100 * 0.22;
  masterGain.gain.value = base * getVolMultiplier();
}

function stopAmbience() {
  ambienceOn = false;
  jazzTimers.forEach((t) => clearInterval(t));
  jazzTimers = [];
  if (audioCtx) {
    audioCtx.close();
    audioCtx = null;
    masterGain = null;
  }
  const btn = document.getElementById("ambienceToggle");
  if (btn) btn.textContent = "Ambiente: AUS";
}

function startAmbience() {
  if (ambienceOn) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  masterGain = audioCtx.createGain();
  applyMasterVolume();
  masterGain.connect(audioCtx.destination);
  ambienceOn = true;
  const scheduler = () => {
    if (ambienceProfile === "deep") scheduleDeepFocusLoop();
    else if (ambienceProfile === "noir") scheduleNoirLoop();
    else scheduleJazzLoop();
  };
  scheduler();
  jazzTimers.push(setInterval(scheduler, 1200));
  const btn = document.getElementById("ambienceToggle");
  if (btn) btn.textContent = "Ambiente: AN";
}

function withAutoDuck(fn) {
  const enabled = document.getElementById("autoDuck")?.checked;
  if (!enabled || !masterGain || !ambienceOn) return fn();
  const original = masterGain.gain.value;
  masterGain.gain.value = original * 0.25;
  try {
    fn();
  } finally {
    setTimeout(() => {
      if (masterGain) applyMasterVolume();
    }, 1200);
  }
}

function bindAmbience() {
  const toggle = document.getElementById("ambienceToggle");
  const volume = document.getElementById("ambienceVolume");
  const profile = document.getElementById("ambienceProfile");
  profile.value = ambienceProfile;
  toggle.addEventListener("click", async () => {
    if (!ambienceOn) startAmbience();
    else stopAmbience();
  });
  profile.addEventListener("change", () => {
    ambienceProfile = profile.value;
    localStorage.setItem("nemesis_ambience_profile", ambienceProfile);
    if (ambienceOn) {
      stopAmbience();
      startAmbience();
    }
  });
  volume.addEventListener("input", () => {
    applyMasterVolume();
  });
}

function bindCategoryChips() {
  const chips = document.querySelectorAll(".chip");
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      activeCategory = chip.dataset.category;
    });
  });
}

async function refreshHealth() {
  try {
    const data = await getJson("/api/health");
    document.getElementById("health").textContent = data.services.ollama ? "ONLINE" : "Ollama OFFLINE";
  } catch (_e) {
    document.getElementById("health").textContent = "FEHLER";
  }
}

async function refreshMotivationQuote() {
  const data = await getJson("/api/elite/quote");
  document.getElementById("motivationQuote").textContent = `Motto des Tages: ${data.quote}`;
}

async function refreshMarket() {
  const data = await getJson("/api/live/market");
  document.getElementById("marketData").textContent = JSON.stringify(data.rows, null, 2);
  const labels = data.rows.map((r) => r.symbol);
  const prices = data.rows.map((r) => Number(r.price || 0));
  if (!marketChart) {
    marketChart = new Chart(document.getElementById("marketChart"), {
      type: "line",
      data: {
        labels,
        datasets: [{ label: "Live Preis", data: prices, borderColor: "#2f81f7", backgroundColor: "#2f81f733" }]
      },
      options: { responsive: true, animation: false }
    });
  } else {
    marketChart.data.labels = labels;
    marketChart.data.datasets[0].data = prices;
    marketChart.update();
  }
}

async function refreshCrypto() {
  const data = await getJson("/api/live/crypto");
  document.getElementById("cryptoData").textContent = JSON.stringify(data.rows, null, 2);
}

async function refreshNews() {
  const data = await getJson("/api/news");
  const root = document.getElementById("newsData");
  root.innerHTML = "";
  for (const item of data.items) {
    const li = document.createElement("li");
    li.innerHTML = `<a href="${item.link}" target="_blank" rel="noreferrer">${item.title}</a>`;
    root.appendChild(li);
  }
}

async function refreshFavorites() {
  if (!token) return;
  const data = await getJson("/api/favorites");
  document.getElementById("favData").textContent = JSON.stringify(data, null, 2);
  document.getElementById("favInput").value = data.symbols.join(",");
}

async function refreshGoals() {
  if (!token) return;
  const data = await getJson("/api/goals");
  document.getElementById("goalsData").textContent = JSON.stringify(data.goals, null, 2);
}

async function refreshLaunchKit() {
  if (!token) return;
  const data = await getJson("/api/launch/kit");
  document.getElementById("launchKitData").textContent = JSON.stringify(data, null, 2);
}

async function refreshSupporters() {
  if (!token) return;
  const data = await getJson("/api/supporters");
  document.getElementById("supportersData").textContent = JSON.stringify(data.leads, null, 2);
}

function bindLaunchMode() {
  document.getElementById("openLaunchPage").addEventListener("click", () => {
    window.open("/launch", "_blank", "noopener,noreferrer");
  });
  document.getElementById("buildLaunchKit").addEventListener("click", async () => {
    await refreshLaunchKit();
  });
  document.getElementById("loadSupporters").addEventListener("click", async () => {
    await refreshSupporters();
  });
  document.getElementById("submitSupporter").addEventListener("click", async () => {
    const name = document.getElementById("supporterName").value.trim();
    const email = document.getElementById("supporterEmail").value.trim();
    const budget = Number(document.getElementById("supporterBudget").value || 0);
    const message = document.getElementById("supporterMessage").value.trim();
    await getJson("/api/supporters", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, budget, message, source: "app-dashboard" })
    });
    document.getElementById("supportersData").textContent = "Danke! Supporter gespeichert.";
  });
}

function bindGoals() {
  document.getElementById("addGoal").addEventListener("click", async () => {
    if (!token) return;
    const title = document.getElementById("goalTitle").value.trim();
    const targetDate = document.getElementById("goalTargetDate").value || null;
    const targetValue = Number(document.getElementById("goalTargetValue").value || 100);
    const notes = document.getElementById("goalNotes").value.trim();
    await getJson("/api/goals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, targetDate, targetValue, notes, metric: "goal_progress" })
    });
    await refreshGoals();
  });

  document.getElementById("checkinGoal").addEventListener("click", async () => {
    if (!token) return;
    const goalId = document.getElementById("checkinGoalId").value.trim();
    const progressDelta = Number(document.getElementById("checkinDelta").value || 0);
    const note = document.getElementById("checkinNote").value.trim();
    if (!goalId) return;
    await getJson(`/api/goals/${encodeURIComponent(goalId)}/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ progressDelta, note })
    });
    await refreshGoals();
  });
}

function bindFavoriteSave() {
  document.getElementById("saveFavs").addEventListener("click", async () => {
    if (!token) return;
    const value = document.getElementById("favInput").value.trim();
    const symbols = value.split(",").map((s) => s.trim()).filter(Boolean);
    await getJson("/api/favorites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbols })
    });
    await refreshFavorites();
  });
}

async function refreshAlerts() {
  if (!token) return;
  const data = await getJson("/api/alerts");
  document.getElementById("alertData").textContent = JSON.stringify(data.alerts, null, 2);
}

async function refreshTradeHistory() {
  if (!token) return;
  const data = await getJson("/api/trades/history");
  document.getElementById("tradeHistory").textContent = JSON.stringify(data.trades.slice(0, 8), null, 2);
}

async function refreshTradeAnalytics() {
  if (!token) return;
  const [overview, review] = await Promise.all([
    getJson("/api/trades/overview"),
    getJson("/api/trades/review")
  ]);
  document.getElementById("tradeOverview").textContent = JSON.stringify(overview, null, 2);
  document.getElementById("tradeReview").textContent = JSON.stringify(review, null, 2);
}

async function refreshExecutionSettings() {
  if (!token) return;
  const settings = await getJson("/api/execution/settings");
  document.getElementById("execMode").value = settings.mode || "paper";
  document.getElementById("accountBalance").value = settings.accountBalance || 10000;
  document.getElementById("riskPct").value = settings.riskPct || 1;
  document.getElementById("leverage").value = settings.leverage || 1;
  document.getElementById("targetVolPct").value = settings.targetVolPct || 12;
  document.getElementById("maxDailyLossPct").value = settings.guardrails?.maxDailyLossPct ?? 3;
  document.getElementById("maxOpenTrades").value = settings.guardrails?.maxOpenTrades ?? 5;
  document.getElementById("cooldownMinutes").value = settings.guardrails?.cooldownMinutes ?? 10;
  document.getElementById("minConfidence").value = settings.guardrails?.minConfidence ?? 62;
  document.getElementById("killSwitch").value = String(Boolean(settings.guardrails?.killSwitch));
}

async function refreshQuantReport() {
  if (!token) return;
  const data = await getJson("/api/trades/quant-report");
  document.getElementById("quantRisk").textContent = JSON.stringify(data.risk, null, 2);
  document.getElementById("quantCorrelation").textContent = JSON.stringify(data.correlation, null, 2);
  document.getElementById("quantMonteCarlo").textContent = JSON.stringify(data.monteCarlo, null, 2);
  marketSigma = Number(data.risk?.sigma || marketSigma);
  applyMasterVolume();
}

function bindExecutionSettings() {
  document.getElementById("saveExecSettings").addEventListener("click", async () => {
    if (!token) return;
    await getJson("/api/execution/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: document.getElementById("execMode").value,
        accountBalance: Number(document.getElementById("accountBalance").value || 10000),
        riskPct: Number(document.getElementById("riskPct").value || 1),
        leverage: Number(document.getElementById("leverage").value || 1),
        targetVolPct: Number(document.getElementById("targetVolPct").value || 12),
        krakenApiKey: document.getElementById("krakenKey").value.trim(),
        krakenApiSecret: document.getElementById("krakenSecret").value.trim(),
        krakenBaseUrl: document.getElementById("krakenBaseUrl").value.trim(),
        webhookUrl: document.getElementById("webhookUrl").value.trim(),
        webhookToken: document.getElementById("webhookToken").value.trim(),
        guardrails: {
          maxDailyLossPct: Number(document.getElementById("maxDailyLossPct").value || 3),
          maxOpenTrades: Number(document.getElementById("maxOpenTrades").value || 5),
          cooldownMinutes: Number(document.getElementById("cooldownMinutes").value || 10),
          minConfidence: Number(document.getElementById("minConfidence").value || 62),
          killSwitch: document.getElementById("killSwitch").value === "true"
        }
      })
    });
    document.getElementById("assistantSignal").textContent = "Execution Settings gespeichert.";
    await refreshExecutionSettings();
  });
}

function renderSignalChart(signal) {
  const el = document.getElementById("signalChart");
  const datasets = [
    { label: "Preis", data: signal.chart.prices, borderColor: "#58a6ff", pointRadius: 0, tension: 0.2 },
    { label: "Entry", data: signal.chart.entryLine, borderColor: "#2ea043", borderDash: [8, 6], pointRadius: 0 },
    { label: "Take Profit", data: signal.chart.tpLine, borderColor: "#f2cc60", borderDash: [8, 6], pointRadius: 0 },
    { label: "Stop Loss", data: signal.chart.slLine, borderColor: "#f85149", borderDash: [8, 6], pointRadius: 0 }
  ];
  if (!signalChart) {
    signalChart = new Chart(el, {
      type: "line",
      data: { labels: signal.chart.labels, datasets },
      options: { responsive: true, animation: false }
    });
    return;
  }
  signalChart.data.labels = signal.chart.labels;
  signalChart.data.datasets = datasets;
  signalChart.update();
}

async function requestSignal() {
  if (!token) return;
  const symbol = document.getElementById("signalSymbol").value.trim().toUpperCase() || "AAPL";
  const category = document.getElementById("signalCategory").value;
  const signal = await getJson(`/api/trades/signal?symbol=${encodeURIComponent(symbol)}&category=${encodeURIComponent(category)}`);
  document.getElementById("signalData").textContent = JSON.stringify(signal, null, 2);
  document.getElementById("assistantSignal").textContent =
    `Hey ${currentUser || "Trader"}, ich wuerde ${signal.side === "buy" ? "jetzt kaufen" : "jetzt verkaufen"}: ${signal.symbol}. Entry ${signal.entry}, TP ${signal.takeProfit}, SL ${signal.stopLoss}. Regime: ${signal.quant?.regime || "n/a"}, Sigma: ${signal.quant?.volatility ?? "n/a"}.`;
  renderSignalChart(signal);
}

function bindSignalActions() {
  document.getElementById("buildSignal").addEventListener("click", () => {
    requestSignal().catch((err) => {
      document.getElementById("signalData").textContent = `Signalfehler: ${err.message}`;
    });
  });
  document.getElementById("buildBlueprint").addEventListener("click", async () => {
    if (!token) return;
    const symbol = document.getElementById("signalSymbol").value.trim().toUpperCase() || "AAPL";
    const category = document.getElementById("signalCategory").value;
    const blueprint = await getJson(`/api/trades/blueprint?symbol=${encodeURIComponent(symbol)}&category=${encodeURIComponent(category)}`);
    document.getElementById("signalData").textContent = JSON.stringify(blueprint, null, 2);
    document.getElementById("assistantSignal").textContent = `Blueprint bereit: ${blueprint.symbol}, RR ${blueprint.blueprint.rewardRisk}, Qty ${blueprint.blueprint.quantity}.`;
    renderSignalChart(blueprint);
  });
  document.getElementById("executeTrade").addEventListener("click", async () => {
    if (!token) return;
    const symbol = document.getElementById("signalSymbol").value.trim().toUpperCase() || "AAPL";
    const category = document.getElementById("signalCategory").value;
    const result = await getJson("/api/trades/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol, category })
    });
    document.getElementById("signalData").textContent = JSON.stringify(result.trade, null, 2);
    document.getElementById("assistantSignal").textContent = `Trade ausgefuehrt (${result.trade.execution.mode}) fuer ${result.trade.symbol}.`;
    renderSignalChart(result.trade);
    await Promise.all([refreshTradeHistory(), refreshTradeAnalytics(), refreshQuantReport()]);
  });
  document.getElementById("runCycleNow").addEventListener("click", async () => {
    if (!token) return;
    await getJson("/api/trades/run-cycle", { method: "POST" });
    await Promise.all([refreshTradeHistory(), refreshTradeAnalytics(), refreshQuantReport()]);
  });
  document.getElementById("refreshQuant").addEventListener("click", async () => {
    await refreshQuantReport();
  });
}

function bindAlertCreate() {
  document.getElementById("createAlert").addEventListener("click", async () => {
    if (!token) return;
    const symbol = document.getElementById("alertSymbol").value.trim().toUpperCase();
    const target = Number(document.getElementById("alertTarget").value);
    const direction = document.getElementById("alertDirection").value;
    if (!symbol || !target) return;
    await getJson("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol, target, direction })
    });
    await refreshAlerts();
  });
}

function bindChat() {
  document.getElementById("ask").addEventListener("click", async () => {
    const message = document.getElementById("question").value.trim();
    if (!message) return;
    document.getElementById("chatOut").textContent = "denke...";
    try {
      if (!token) {
        document.getElementById("chatOut").textContent = "Bitte zuerst einloggen.";
        return;
      }
      const favs = await getJson("/api/favorites");
      const data = await getJson("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, category: activeCategory, context: { user: currentUser, favorites: favs.symbols } })
      });
      document.getElementById("chatOut").textContent = data.response;
    } catch (err) {
      document.getElementById("chatOut").textContent = `Fehler: ${err.message}`;
    }
  });
}

function bindAuth() {
  async function auth(path) {
    const username = document.getElementById("username").value.trim();
    const password = document.getElementById("password").value;
    if (!username || !password) return;
    const data = await getJson(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    token = data.token;
    currentUser = data.username;
    localStorage.setItem("nemesis_token", token);
    setAuthState(`Eingeloggt als ${currentUser}`);
    await Promise.all([refreshFavorites(), refreshAlerts(), refreshTradeHistory(), refreshTradeAnalytics(), refreshExecutionSettings(), refreshQuantReport(), refreshGoals(), refreshLaunchKit(), refreshSupporters()]);
  }
  document.getElementById("registerBtn").addEventListener("click", () => auth("/api/auth/register"));
  document.getElementById("loginBtn").addEventListener("click", () => auth("/api/auth/login"));
}

function bindStream() {
  const source = new EventSource("/api/stream/updates");
  source.addEventListener("news", (event) => {
    const payload = JSON.parse(event.data);
    if (!payload.items?.length) return;
    document.getElementById("newsFlash").textContent = `News-Update: ${payload.items[0].title}`;
  });
  source.addEventListener("alert", (event) => {
    const payload = JSON.parse(event.data);
    if (!currentUser || payload.username !== currentUser) return;
    withAutoDuck(() => alert(`ALERT ${payload.symbol}: Ziel ${payload.direction} ${payload.target} erreicht. Aktuell ${payload.currentPrice}`));
    refreshAlerts();
  });
  source.addEventListener("signal", (event) => {
    const payload = JSON.parse(event.data);
    if (!currentUser || payload.username !== currentUser) return;
    const signal = payload.signal;
    document.getElementById("assistantSignal").textContent =
      `Hey ${currentUser}, ich wuerde ${signal.side === "buy" ? "jetzt kaufen" : "jetzt verkaufen"}: ${signal.symbol}. Entry ${signal.entry}, TP ${signal.takeProfit}, SL ${signal.stopLoss}.`;
    document.getElementById("signalData").textContent = JSON.stringify(signal, null, 2);
    renderSignalChart(signal);
    refreshTradeHistory();
    refreshTradeAnalytics();
  });
  source.addEventListener("assistant-message", (event) => {
    const payload = JSON.parse(event.data);
    if (!currentUser || payload.username !== currentUser) return;
    document.getElementById("assistantSignal").textContent = payload.text;
  });
  source.addEventListener("trade-closed", (event) => {
    const payload = JSON.parse(event.data);
    if (!currentUser || payload.username !== currentUser) return;
    const trade = payload.trade;
    document.getElementById("assistantSignal").textContent =
      `Trade geschlossen (${trade.closeReason.toUpperCase()}): ${trade.symbol}, Exit ${trade.exit}, PnL ${trade.pnlAbs}.`;
    withAutoDuck(() => {});
    refreshTradeHistory();
    refreshTradeAnalytics();
  });
}

async function init() {
  bindExecutiveMode();
  bindThemeMode();
  bindAmbience();
  bindGoals();
  bindLaunchMode();
  bindAuth();
  bindCategoryChips();
  bindFavoriteSave();
  bindAlertCreate();
  bindChat();
  bindSignalActions();
  bindExecutionSettings();
  bindStream();
  await Promise.all([refreshHealth(), refreshMotivationQuote()]);
  try {
    const me = await getJson("/api/auth/me");
    currentUser = me.username;
    setAuthState(`Eingeloggt als ${currentUser}`);
  } catch {
    setAuthState("Nicht eingeloggt");
  }
  await Promise.all([refreshMarket(), refreshCrypto(), refreshNews(), refreshFavorites(), refreshAlerts(), refreshTradeHistory(), refreshTradeAnalytics(), refreshExecutionSettings(), refreshQuantReport(), refreshGoals(), refreshLaunchKit(), refreshSupporters()]);
  setInterval(() => {
    refreshHealth();
    refreshMotivationQuote();
    refreshMarket();
    refreshCrypto();
    refreshTradeAnalytics();
    refreshQuantReport();
    refreshGoals();
    refreshLaunchKit();
  }, 15000);
}

init().catch((err) => {
  document.body.insertAdjacentHTML("beforeend", `<pre>Initialisierungsfehler: ${err.message}</pre>`);
});

