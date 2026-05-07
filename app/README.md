# Nemesis Finanzen App

Eigene Finanz-App mit:
- Live Status (Health + Ollama Online Check)
- Kategorien: Aktien, Kryptos, ETFs, News, Favoriten
- Live Marktdaten (Yahoo Finance + Binance)
- News Feed (Google News RSS)
- Ollama Chat-Integration
- Login/Registrierung mit JWT
- Nutzerbezogene Favoriten + optionaler Cloud Sync
- Preis-Alerts mit Live-Event-Stream (SSE)
- Dashboard-Chart fuer Marktpreise
- Virtual Trader mit Auto-Signalen (Entry/TP/SL)
- Kursprognose aus Chart + News-Sentiment
- Signal-Diagramm mit Entry/TP/SL Linien
- Virtuelle Positionsgroesse und PnL-Tracking (offen + geschlossen)
- Auto-Exit bei TP/SL/Time und Trade-Historie
- Performance-Metriken + Bot-Review mit Verbesserungsansatz
- Blueprint Engine (Sizing, RR, Invalidation, Szenarien)
- Execution-Layer: Paper, Kraken Perps, Custom Webhook
- Manuelle und automatische Trade-Ausfuehrung mit Tracking
- Guardrails: Kill-Switch, Daily-Loss-Limit, Max Open Trades, Cooldown, Min Confidence
- Quant-/Physik-Modul: Drift, Volatilitaet, Velocity, Acceleration, Regime-Score
- Quant Risk Dashboard: Korrelationen, VaR/CVaR, Monte-Carlo, Vol-Targeting
- Miami-Luxury UI mit Hero-Cover Slot (`public/cover.jpg`)
- Elite-Mode: Motivationsspruch beim Start + Zielebuch mit Check-ins
- Go-Live-Verkauf: Launch-Kit Generator + Supporter Lead Capture

## Start

1. Abhängigkeiten installieren:
   - `npm install`
2. Ollama starten:
   - `ollama serve`
3. App starten:
   - PowerShell: `$env:ALLOW_INSECURE_TLS='true'; npm run dev`
4. Browser:
   - `http://localhost:3000`

## Modelle

Standard in der App:
- `llama2-uncensored:7b`

Empfohlen zusätzlich:
- `qwen2.5:7b`
- `llama3.1:8b`

Download-Beispiele:
- `ollama pull llama2-uncensored:7b`
- `ollama pull qwen2.5:7b`
- `ollama pull llama3.1:8b`

## Optionale Cloud-Sync Integration

Wenn du einen eigenen Cloud-Webhook hast:
- `CLOUD_SYNC_URL` setzen
- optional `CLOUD_SYNC_API_KEY` setzen

Dann pusht die App bei Favoriten-Updates ein JSON-Event an diesen Endpoint.

## Live-Execution Setup (optional)

In der App im Bereich `Virtual Trader`:
- `Execution Mode` auf `paper`, `kraken_perps` oder `custom_webhook`
- Account, Risiko und Leverage setzen
- Optional API-/Webhook-Daten hinterlegen und speichern

Wichtiger Hinweis:
- Live-Broker-Execution ist ein Advanced-Feature und kann je nach Broker-API leicht abweichen.
- Starte immer zuerst in `paper`.

## Kickstarter / Verkauf

Im Bereich `Go Live & Kickstarter`:
- `Launch-Kit generieren` fuer Pitch, Tiers und 30-Tage-Plan
- Supporter-Form fuer Interessenten
- Leads intern abrufbar
- Oeffentliche Launch-Seite: `/launch` (Waitlist + Referral)

API:
- `GET /api/launch/kit` (auth)
- `POST /api/supporters` (public)
- `GET /api/supporters` (auth)
- `GET /api/supporters/stats` (public)
- `GET /api/launch/email-sequence/:email` (public)

## Veröffentlichen (Render)

1. Repo auf GitHub hochladen
2. Auf [Render](https://render.com/) neues `Blueprint` Deploy starten
3. `render.yaml` aus diesem Projekt verwenden
4. Nach Deploy:
   - App URL öffnen
   - Launch Funnel testen: `/launch`

