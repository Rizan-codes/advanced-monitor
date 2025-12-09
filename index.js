const fs = require("fs");
const yaml = require("js-yaml");
const express = require("express");
const axios = require("axios");
const path = require("path");
const Database = require("better-sqlite3");

// ---------- CONFIG ----------
const config = yaml.load(fs.readFileSync("config.yaml", "utf8"));

const PORT = config.port || 3000;
const INTERVAL_MS = (config.monitor.interval_seconds || 60) * 1000;
const TIMEOUT_MS = config.monitor.timeout_ms || 5000;
const webhookCfg = config.alerts?.webhook;

// ---------- DB ----------
const db = new Database(path.join(__dirname, "monitor.db"));

db.exec(`
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT,
  url TEXT,
  ts INTEGER,
  latency_ms INTEGER,
  status_code INTEGER,
  ok INTEGER,
  error TEXT
)
`);

const insertStmt = db.prepare(`
INSERT INTO checks
(site_id, url, ts, latency_ms, status_code, ok, error)
VALUES (?, ?, ?, ?, ?, ?, ?)
`);

// ---------- STATE ----------
const failureStreak = {};
const lastAlertState = {};

// ---------- WEBHOOK ----------
async function sendWebhook(payload) {
  if (!webhookCfg?.enabled) return;
  try {
    await axios.post(webhookCfg.url, payload, { timeout: 5000 });
    console.log("[ALERT] Webhook sent");
  } catch (err) {
    console.error("[ALERT] Webhook failed:", err.message);
  }
}

// ---------- MONITOR ----------
async function checkSite(site) {
  const start = Date.now();
  try {
    const res = await axios.get(site.url, {
      timeout: TIMEOUT_MS,
      validateStatus: () => true
    });

    const latency = Date.now() - start;
    const ok = res.status >= 200 && res.status < 400 ? 1 : 0;

    insertStmt.run(site.id, site.url, Date.now(), latency, res.status, ok, null);

    failureStreak[site.id] = 0;
    lastAlertState[site.id] = "ok";

    return { ok: true, latency };
  } catch (err) {
    const latency = Date.now() - start;

    insertStmt.run(site.id, site.url, Date.now(), latency, null, 0, err.message);

    failureStreak[site.id] = (failureStreak[site.id] || 0) + 1;

    if (
      webhookCfg?.enabled &&
      failureStreak[site.id] >= webhookCfg.failure_threshold &&
      lastAlertState[site.id] !== "critical"
    ) {
      sendWebhook({ site_id: site.id, failureStreak: failureStreak[site.id] });
      lastAlertState[site.id] = "critical";
    }

    return { ok: false, latency };
  }
}

function runChecks() {
  for (const site of config.sites) {
    checkSite(site);
  }
}

// ---------- SERVER ----------
const app = express();

// STATUS
app.get("/api/status", (_req, res) => {
  const result = config.sites.map(site => {
    const rows = db.prepare(`
      SELECT * FROM checks
      WHERE site_id = ?
      ORDER BY ts DESC
      LIMIT 50
    `).all(site.id);

    if (!rows.length) return { id: site.id, status: "unknown" };

    return {
      id: site.id,
      status: rows[0].ok ? "up" : "down"
    };
  });

  res.json({ sites: result });
});

// METRICS ✅
app.get("/api/metrics", (_req, res) => {
  const metrics = {};

  for (const site of config.sites) {
    const rows = db.prepare(`
      SELECT * FROM checks
      WHERE site_id = ?
      ORDER BY ts DESC
      LIMIT 100
    `).all(site.id);

    const ups = rows.filter(r => r.ok);
    const latencies = ups.map(r => r.latency_ms).sort((a,b)=>a-b);

    const p95 = latencies.length
      ? latencies[Math.floor(latencies.length * 0.95)]
      : null;

    metrics[site.id] = {
      uptime_percent: rows.length ? (ups.length / rows.length) * 100 : null,
      avg_latency_ms: latencies.length
        ? latencies.reduce((a,b)=>a+b,0) / latencies.length
        : null,
      p95_latency_ms: p95,
      failure_streak: failureStreak[site.id] || 0
    };
  }

  res.json(metrics);
});

// HISTORY
app.get("/api/history", (req, res) => {
  const siteId = req.query.site_id;
  if (!siteId) return res.status(400).json({ error: "site_id required" });

  const rows = db.prepare(`
    SELECT * FROM checks
    WHERE site_id = ?
    ORDER BY ts DESC
    LIMIT 100
  `).all(siteId);

  res.json(rows);
});

runChecks();
setInterval(runChecks, INTERVAL_MS);

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`server running at http://localhost:${PORT}`);
  });
}
module.exports = { checkSite };
