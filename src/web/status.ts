import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import { config } from "../config/env.js";
import { logger } from "../utils/logger.js";
import { performSearch } from "../ai/vertex.js";
import { getRecent, getSummary, cacheSize, cacheClear } from "../utils/stats.js";

export interface SessionInfo {
  id: string;
  lastSeen: number;
}

const VERSION = "1.2.0";

/**
 * Registers the status dashboard and its JSON API on the Express app (HTTP mode only).
 *   GET  /status            - HTML dashboard
 *   GET  /api/status        - summary, sessions, recent requests
 *   POST /api/test          - run a search from the dashboard  { query, site_filter?, time_range? }
 *   POST /api/cache/clear   - empty the response cache
 */
export function registerStatusRoutes(app: Express, getSessions: () => SessionInfo[]) {
  app.get("/api/status", (_req: Request, res: Response) => {
    res.json({
      version: VERSION,
      model: config.model,
      location: config.location,
      project: config.projectId,
      cache: { entries: cacheSize(), ttlMs: config.cacheTtlMs },
      pricing: {
        inputPerM: config.priceInputPerM,
        outputPerM: config.priceOutputPerM,
        searchPerRequest: config.priceSearchPerRequest,
      },
      summary: getSummary(),
      sessions: getSessions().map((s) => ({ id: s.id, lastSeen: new Date(s.lastSeen).toISOString() })),
      recent: getRecent(),
    });
  });

  app.post("/api/test", async (req: Request, res: Response) => {
    const { query, site_filter, time_range } = req.body ?? {};
    if (typeof query !== "string" || !query.trim()) {
      res.status(400).json({ error: "query is required" });
      return;
    }
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    try {
      const result = await performSearch(
        { query: query.trim(), site_filter: str(site_filter), time_range: str(time_range) },
        randomUUID()
      );
      res.json(result);
    } catch (error: any) {
      logger.warn(`Dashboard test search failed: ${error?.message}`);
      res.status(502).json({ error: error?.message ?? String(error) });
    }
  });

  app.post("/api/cache/clear", (_req: Request, res: Response) => {
    cacheClear();
    res.json({ ok: true });
  });

  app.get("/status", (_req: Request, res: Response) => {
    res.type("html").send(STATUS_HTML);
  });
}

const STATUS_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vertex Search MCP · Status</title>
<style>
  :root {
    --bg: #f6f7f9; --panel: #fff; --text: #1b1f24; --muted: #667080; --border: #e3e6ea;
    --accent: #2f6fde; --ok: #1f8a4c; --warn: #b7791f; --err: #c53030; --cache: #6b46c1;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #111418; --panel: #1a1e24; --text: #e6e9ee; --muted: #8b95a5; --border: #2a3039;
      --accent: #6ea0ff; --ok: #4cc38a; --warn: #e0a84a; --err: #ff6b6b; --cache: #a78bfa; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; background: var(--bg); color: var(--text); }
  header { display: flex; align-items: baseline; gap: 16px; flex-wrap: wrap; padding: 20px 24px 8px; }
  header h1 { margin: 0; font-size: 18px; font-weight: 600; }
  header .meta { color: var(--muted); font-size: 13px; }
  header .live { margin-left: auto; color: var(--muted); font-size: 12px; }
  main { padding: 8px 24px 40px; max-width: 1400px; margin: 0 auto; display: grid; gap: 16px; }
  .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
  .panel h2 { margin: 0 0 12px; font-size: 13px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .tile { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
  .tile .label { color: var(--muted); font-size: 12px; }
  .tile .value { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .tile .sub { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; }
  td.num, th.num { text-align: right; }
  tr.row { cursor: pointer; }
  tr.row:hover td { background: color-mix(in srgb, var(--accent) 6%, transparent); }
  td.q { max-width: 520px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { display: inline-block; font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; border: 1px solid currentColor; }
  .s-success { color: var(--ok); } .s-empty { color: var(--warn); } .s-blocked { color: var(--warn); }
  .s-error { color: var(--err); } .s-cached { color: var(--cache); }
  .detail td { background: color-mix(in srgb, var(--text) 3%, transparent); }
  .detail pre { white-space: pre-wrap; word-break: break-word; font: 12px/1.5 var(--mono); margin: 6px 0; max-height: 360px; overflow: auto; }
  .detail h4 { margin: 10px 0 4px; font-size: 12px; color: var(--muted); }
  .detail ol { margin: 4px 0; padding-left: 20px; }
  .grid2 { display: grid; grid-template-columns: 2fr 1fr; gap: 16px; }
  @media (max-width: 900px) { .grid2 { grid-template-columns: 1fr; } }
  form { display: grid; gap: 8px; }
  input, textarea, button { font: inherit; color: inherit; }
  input, textarea { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
  .row2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  button { padding: 8px 14px; border-radius: 8px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; font-weight: 600; }
  button.ghost { background: transparent; color: var(--accent); }
  button:disabled { opacity: .6; cursor: wait; }
  #testOut { margin-top: 12px; }
  #testOut pre { white-space: pre-wrap; word-break: break-word; font: 12px/1.5 var(--mono); max-height: 400px; overflow: auto; }
  .muted { color: var(--muted); }
  .kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 13px; }
  .kv span:nth-child(odd) { color: var(--muted); }
  code { font-family: var(--mono); font-size: 12px; }
  a { color: var(--accent); }
</style>
</head>
<body>
<header>
  <h1>Vertex Search MCP</h1>
  <span class="meta" id="meta">loading…</span>
  <span class="live" id="live"></span>
</header>
<main>
  <section class="tiles" id="tiles"></section>

  <section class="grid2">
    <div class="panel">
      <h2>Test search</h2>
      <form id="testForm">
        <textarea id="tQuery" rows="2" placeholder="Ask something…" required></textarea>
        <div class="row2">
          <input id="tSite" placeholder="site filter (optional), e.g. github.com">
          <input id="tRange" placeholder="time range (optional), e.g. past week">
        </div>
        <div><button id="tBtn" type="submit">Run search</button></div>
      </form>
      <div id="testOut"></div>
    </div>
    <div class="panel">
      <h2>Server</h2>
      <div class="kv" id="server"></div>
      <h2 style="margin-top:16px">Sessions</h2>
      <div id="sessions" class="muted">–</div>
      <div style="margin-top:16px"><button class="ghost" id="clearCache" type="button">Clear cache</button></div>
    </div>
  </section>

  <section class="panel">
    <h2>Recent requests <span class="muted" style="text-transform:none;font-weight:400">· click a row for details · in memory, resets on restart</span></h2>
    <table>
      <thead><tr>
        <th>Time</th><th>Status</th><th>Query</th><th class="num">Duration</th>
        <th class="num">Retries</th><th class="num">Tokens</th><th class="num">Sources</th><th class="num">Est. cost</th>
      </tr></thead>
      <tbody id="rows"><tr><td colspan="8" class="muted">No requests yet.</td></tr></tbody>
    </table>
  </section>
</main>
<script>
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => /^https?:\\/\\//i.test(u || "") ? u : "#";
const fmtMs = (ms) => ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms";
const fmtUsd = (n) => n ? "$" + (n < 0.01 ? n.toFixed(4) : n.toFixed(2)) : "–";
const fmtNum = (n) => n ? n.toLocaleString() : "–";
const fmtTime = (iso) => new Date(iso).toLocaleTimeString();
const fmtUptime = (s) => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + "d " : "") + (h ? h + "h " : "") + m + "m"; };
const open = new Set();

function tile(label, value, sub) {
  return '<div class="tile"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div><div class="sub">' + esc(sub || "") + '</div></div>';
}

function sourcesList(sources) {
  if (!sources || !sources.length) return '<span class="muted">none</span>';
  return "<ol>" + sources.map((s) => '<li><a href="' + esc(safeUrl(s.uri)) + '" target="_blank" rel="noopener noreferrer">' + esc(s.title) + "</a>" + (s.domain && s.domain !== s.title ? ' <span class="muted">' + esc(s.domain) + "</span>" : "") + "</li>").join("") + "</ol>";
}

function detail(r) {
  let h = "";
  if (r.siteFilter || r.timeRange) h += '<h4>Filters</h4><div>' + (r.siteFilter ? "site: <code>" + esc(r.siteFilter) + "</code> " : "") + (r.timeRange ? "time: <code>" + esc(r.timeRange) + "</code>" : "") + "</div>";
  h += "<h4>Query</h4><pre>" + esc(r.query) + "</pre>";
  if (r.error) h += "<h4>Error</h4><pre class=\\"s-error\\">" + esc(r.error) + "</pre>";
  if (r.tokens) h += "<h4>Tokens</h4><div>prompt " + fmtNum(r.tokens.prompt) + " · output " + fmtNum(r.tokens.output) + " · thinking " + fmtNum(r.tokens.thoughts) + " · search/tool " + fmtNum(r.tokens.toolUse) + " · total " + fmtNum(r.tokens.total) + "</div>";
  if (r.searchQueries && r.searchQueries.length) h += "<h4>Google searches run by Gemini</h4><div>" + r.searchQueries.map((q) => "<code>" + esc(q) + "</code>").join(" · ") + "</div>";
  h += "<h4>Sources</h4>" + sourcesList(r.sources);
  if (r.answerPreview) h += "<h4>Answer (preview)</h4><pre>" + esc(r.answerPreview) + "</pre>";
  h += '<div class="muted" style="font-size:11px;margin-top:6px">id ' + esc(r.id) + "</div>";
  return h;
}

function render(d) {
  const t = d.summary.today, a = d.summary.all;
  $("meta").textContent = "v" + d.version + " · " + d.model + " · " + d.location;
  $("tiles").innerHTML =
    tile("Requests today", fmtNum(t.requests) || "0", t.cacheHits + " from cache") +
    tile("Errors today", String(t.errors), t.requests ? Math.round(t.errors / t.requests * 100) + "% error rate" : "") +
    tile("Avg / p95 latency", t.avgMs ? fmtMs(t.avgMs) : "–", t.p95Ms ? "p95 " + fmtMs(t.p95Ms) : "") +
    tile("Tokens today", fmtNum(t.tokens) || "0", t.retries + " retries") +
    tile("Est. cost today", fmtUsd(t.costUsd) === "–" ? "$0" : fmtUsd(t.costUsd), "all history " + (fmtUsd(a.costUsd) === "–" ? "$0" : fmtUsd(a.costUsd))) +
    tile("Uptime", fmtUptime(d.summary.uptimeSec), d.sessions.length + " open session" + (d.sessions.length === 1 ? "" : "s"));
  $("server").innerHTML =
    "<span>Project</span><span><code>" + esc(d.project) + "</code></span>" +
    "<span>Model</span><span><code>" + esc(d.model) + "</code></span>" +
    "<span>Region</span><span>" + esc(d.location) + "</span>" +
    "<span>Cache</span><span>" + d.cache.entries + " entries · TTL " + (d.cache.ttlMs ? fmtMs(d.cache.ttlMs) : "off") + "</span>" +
    "<span>Pricing</span><span>$" + d.pricing.inputPerM + " in / $" + d.pricing.outputPerM + " out per 1M · $" + d.pricing.searchPerRequest + " per search</span>" +
    "<span>History</span><span>last " + d.summary.historySize + " requests</span>";
  $("sessions").innerHTML = d.sessions.length
    ? d.sessions.map((s) => "<div><code>" + esc(s.id.slice(0, 8)) + "</code> <span class=\\"muted\\">active " + fmtTime(s.lastSeen) + "</span></div>").join("")
    : '<span class="muted">No open MCP sessions</span>';

  if (!d.recent.length) { $("rows").innerHTML = '<tr><td colspan="8" class="muted">No requests yet.</td></tr>'; return; }
  $("rows").innerHTML = d.recent.map((r) => {
    let row = '<tr class="row" data-id="' + esc(r.id) + '">' +
      "<td>" + fmtTime(r.time) + "</td>" +
      '<td><span class="badge s-' + esc(r.status) + '">' + esc(r.status) + "</span></td>" +
      '<td class="q" title="' + esc(r.query) + '">' + esc(r.query) + (r.siteFilter ? ' <span class="muted">site:' + esc(r.siteFilter) + "</span>" : "") + "</td>" +
      '<td class="num">' + fmtMs(r.durationMs) + "</td>" +
      '<td class="num">' + (r.retries || "–") + "</td>" +
      '<td class="num">' + fmtNum(r.tokens && r.tokens.total) + "</td>" +
      '<td class="num">' + (r.sources ? r.sources.length : "–") + "</td>" +
      '<td class="num">' + fmtUsd(r.costUsd) + "</td></tr>";
    if (open.has(r.id)) row += '<tr class="detail"><td colspan="8">' + detail(r) + "</td></tr>";
    return row;
  }).join("");
}

let last = null;
async function refresh() {
  try {
    const res = await fetch("/api/status");
    last = await res.json();
    render(last);
    $("live").textContent = "updated " + new Date().toLocaleTimeString() + " · auto-refresh 5s";
  } catch (e) {
    $("live").textContent = "⚠ cannot reach server";
  }
}

$("rows").addEventListener("click", (e) => {
  const tr = e.target.closest("tr.row");
  if (!tr || e.target.closest("a")) return;
  const id = tr.dataset.id;
  open.has(id) ? open.delete(id) : open.add(id);
  if (last) render(last);
});

$("clearCache").addEventListener("click", async () => {
  await fetch("/api/cache/clear", { method: "POST" });
  refresh();
});

$("testForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("tBtn"); btn.disabled = true; btn.textContent = "Searching…";
  $("testOut").innerHTML = '<span class="muted">Waiting for Gemini…</span>';
  const t0 = performance.now();
  try {
    const res = await fetch("/api/test", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: $("tQuery").value, site_filter: $("tSite").value, time_range: $("tRange").value }),
    });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || res.statusText);
    $("testOut").innerHTML =
      '<div class="muted">' + fmtMs(performance.now() - t0) + (d.cached ? " · from cache" : "") +
      (d.tokens ? " · " + fmtNum(d.tokens.total) + " tokens" : "") + " · " + fmtUsd(d.costUsd) + "</div>" +
      "<pre>" + esc(d.answer) + "</pre><h4 class=\\"muted\\">Sources</h4>" + sourcesList(d.sources);
  } catch (err) {
    $("testOut").innerHTML = '<pre class="s-error">' + esc(err.message) + "</pre>";
  } finally {
    btn.disabled = false; btn.textContent = "Run search"; refresh();
  }
});

refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`;
