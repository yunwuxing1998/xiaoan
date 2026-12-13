#!/usr/bin/env node
/**
 * health-check.mjs — 线上健康巡检（独立第二视角，每日定时跑）
 *
 * 理念：「同步成功」≠「线上正确」。本脚本站在访客视角抓线上 data.js，
 * 与仓库版本对照 + 跑质检规则，异常时 exit 1，由 workflow 自动开 issue 通知。
 *
 * 检查项：
 *   1. 线上 data.js 可抓取、可解析
 *   2. 内容哈希与仓库 data.js 一致（Pages 部署滞后容错：不一致先等 90s 重试一次）
 *   3. 线上页面跑质检规则（重复块 / 页数与仓库对照）
 *   4. meta.count 与 pages 实际数一致、树非空、generatedAt 未过期（>72h 时先查最近 sync-notion 运行：
 *      48h 内成功=源无变更（正常），否则才判同步停摆）
 *   5. 抽查 10 个媒体引用 URL 可访问（HEAD 200）
 *
 * 环境变量：LIVE_URL 覆盖线上 data.js 地址（默认 GitHub Pages 正式地址）
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { qaCheckPages } from "./qa-lib.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_DATA = join(__dirname, "..", "..", "data.js");
const LIVE_URL = process.env.LIVE_URL || "https://yunwuxing1998.github.io/xiaoan/data.js";
const REPORT = join(__dirname, "..", "..", ".health-report.md");

const problems = [];
const lines = [`# 线上健康巡检报告 — ${new Date().toISOString()}`, ""];
const say = (s) => { lines.push(s); console.log(s); };
const problem = (s) => { problems.push(s); lines.push(`- ✗ ${s}`); console.error("✗ " + s); };

function parseDataJs(raw) {
  const eq = raw.indexOf("=");
  if (!raw.startsWith("window.KB_DATA") || eq < 0) throw new Error("data.js 格式异常");
  let json = raw.slice(eq + 1).trim();
  if (json.endsWith(";")) json = json.slice(0, -1);
  return JSON.parse(json);
}

async function fetchText(url, { tries = 3 } = {}) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: "follow" });
      if (res.ok) return await res.text();
      problem(`HTTP ${res.status} 抓取 ${url}${i < tries ? "，重试" : ""}`);
    } catch (e) {
      if (i === tries) problem(`抓取失败 ${url}: ${e.message}`);
    }
    if (i < tries) await new Promise((r) => setTimeout(r, 5000 * i));
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 查最近一次 sync-notion 运行（用于区分「源无变更」与「同步停摆」） */
async function lastSyncRun() {
  const repo = process.env.GITHUB_REPOSITORY || "yunwuxing1998/xiaoan";
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/sync-notion.yml/runs?per_page=1`,
      { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(30000) }
    );
    if (!res.ok) return null;
    const d = await res.json();
    return (d.workflow_runs || [])[0] || null;
  } catch {
    return null;
  }
}

/* ---- 1) 抓线上 + 哈希对照（部署窗口容错：不一致最多重试 3 次、间隔 120s） ---- */
say(`抓取线上: ${LIVE_URL}`);
const repoRaw = readFileSync(REPO_DATA, "utf8");
// 哈希对照做行尾归一：Windows checkout（autocrlf）会把 \n 变 \r\n，内容其实一致
const hash = (s) => createHash("sha256").update(String(s).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
const repoH = hash(repoRaw);
let liveRaw = null, liveH = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  const got = await fetchText(LIVE_URL, { tries: 1 });
  if (got != null) {
    liveRaw = got;
    liveH = hash(liveRaw);
    if (liveH === repoH) break;
  }
  if (attempt < 4) {
    say(`第 ${attempt} 次对照不一致（live=${liveH ?? "抓取失败"} repo=${repoH}），等待 120s 重试（可能是 Pages 部署中）…`);
    await sleep(120000);
  }
}
if (liveRaw == null) {
  problem("线上 data.js 不可获取，巡检中止。");
  finish();
}
if (liveH !== repoH) {
  problem(`线上 data.js 与仓库 HEAD 内容不一致（重试 4 次仍未一致：部署滞后过久/部署失败/被篡改）。`);
}

/* ---- 2) 解析 + 质检 ---- */
let live;
try {
  live = parseDataJs(liveRaw);
  say(`线上解析成功：${Object.keys(live.pages).length} 页 / 树 ${live.tree.length} 个顶层节点 / meta.count=${live.meta.count}`);
} catch (e) {
  problem(`线上 data.js 解析失败: ${e.message}`);
  finish();
}

const repo = parseDataJs(repoRaw);
const qa = qaCheckPages(live.pages, { expectedCount: Object.keys(repo.pages).length, assetsDir: null });
if (!qa.ok) qa.problems.forEach(problem);
else say(`线上质检通过：重复块 0 / ${qa.stats.chunkTotal} 个文本块 / 页数与仓库一致`);

/* ---- 3) 结构自洽 + 新鲜度 ---- */
if (live.meta.count !== Object.keys(live.pages).length) {
  problem(`meta.count=${live.meta.count} 与实际页数 ${Object.keys(live.pages).length} 不符`);
}
if (!live.tree || live.tree.length === 0) problem("站点树为空");
const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(live.meta.generatedAt || "");
if (m) {
  // data.js 时间为北京时间（UTC+8）
  const gen = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +m[6]) * 1;
  const ageH = (Date.now() - gen) / 3600000;
  say(`线上内容生成时间: ${live.meta.generatedAt}（${ageH.toFixed(1)} 小时前）`);
  if (ageH > 72) {
    // 内容旧 ≠ 同步停摆：Notion 源无变更时本来就不会产生提交。
    // 判据：最近一次 sync-notion 运行若在 48h 内成功，视为「源无变更」而非异常。
    const sync = await lastSyncRun();
    const syncAgeH = sync ? (Date.now() - Date.parse(sync.updated_at)) / 3600000 : Infinity;
    if (sync && sync.conclusion === "success" && syncAgeH < 48) {
      say(`同步管线正常：最近一次 sync-notion 运行成功（${syncAgeH.toFixed(1)} 小时前），Notion 源无变更，线上内容保持最新已同步版本`);
    } else {
      problem(`线上内容已 ${Math.round(ageH)} 小时未更新，且最近 sync-notion 运行${sync ? `状态为 ${sync.conclusion}（${Math.round(syncAgeH)} 小时前）` : "查询失败"}，自动同步疑似停摆`);
    }
  }
} else {
  problem(`generatedAt 格式异常: ${live.meta.generatedAt}`);
}

/* ---- 4) 媒体抽查（线上可访问性） ---- */
const urls = [];
for (const p of Object.values(live.pages)) {
  for (const mm of String(p.html || "").matchAll(/(?:src|href)="(assets\/[^"]+)"/g)) urls.push(mm[1]);
}
const base = LIVE_URL.replace(/data\.js\?.*$/, "").replace(/data\.js$/, "");
const sample = [...new Set(urls)].sort(() => Math.random() - 0.5).slice(0, 10);
let mediaBad = 0;
for (const u of sample) {
  try {
    const res = await fetch(base + u, { method: "HEAD", signal: AbortSignal.timeout(30000) });
    if (res.status !== 200) { mediaBad += 1; problem(`媒体抽查 ${res.status}: ${u}`); }
  } catch (e) { mediaBad += 1; problem(`媒体抽查失败: ${u} — ${e.message}`); }
}
if (!mediaBad && sample.length) say(`媒体抽查 ${sample.length}/${urls.length ? urls.length : 0} 个引用全部 200 ✓`);

function finish() {
  lines.push("");
  if (problems.length) {
    lines.push(`**结论：异常 ${problems.length} 项，需要处理。**`);
  } else {
    lines.push("**结论：全部通过 ✓**");
  }
  writeFileSync(REPORT, lines.join("\n"), "utf8");
  process.exit(problems.length ? 1 : 0);
}
finish();
