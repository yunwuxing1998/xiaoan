#!/usr/bin/env node
/**
 * sync-notion.mjs — 小安的手术配合知识库：Notion → 站点 data.js 自动同步
 *
 * 运行环境：GitHub Actions（ubuntu-latest + Node 22，零第三方依赖）
 * 认证：环境变量 NOTION_TOKEN（仓库 Secret），直连 api.notion.com
 *
 * 行为：
 *   - 递归遍历 Notion 根页面（ROOT_ID）下的全部页面
 *   - 站点树完全按 Notion 结构重建：网站结构 = Notion 结构（层级/顺序/移动/删除即时反映）
 *   - 每页全量重建 HTML：媒体文件按内容哈希命名且已存在即跳过下载
 *     （downloadMedia 的 existsSync 短路），因此常规运行零下载、只有新媒体才下载。
 *     （2026-11-02 重构：废除旧"媒体保留合并"——其按位置对齐的合并会把纯文字
 *     column-list 误判为媒体原样保留，新文字每轮被追加一份，导致线上大面积
 *     内容重复且每轮滚雪球；全量重建从根源上消除对齐问题）
 *   - Notion 新增页面 → 自动进树（图标取 Notion 页面 emoji；旧树已有图标按 id 继承）
 *   - removed.txt（脚本同目录，每行一个 Notion 页面 id，`#` 注释）：
 *     列出的页面整棵子树从站点彻底移除（树 + pages 内容），用于网站侧永久删除
 *   - QA 质检闸门（qa-lib.mjs）：写盘前自检——同页重复文本块、媒体引用缺失、
 *     页数突变；任一异常 → 不写 data.js、退出码 1（Actions 日志告警），修复后
 *     下一轮自动重试。紧急旁路：QA_SKIP=1（yml 手动触发可勾选）
 *   - 仅存在于网站的旧页面（Notion 已无）：内容保留在 pages 可直链访问，但不进树；
 *     确认不要时把 id 加进 removed.txt 即可彻底删除
 *   - FULL_SYNC=1：额外清理未被任何页面引用的孤儿媒体文件（缺失媒体每次运行都会自动补下）
 *   - 无变化不写文件、不产生提交
 *
 * 环境变量：
 *   NOTION_TOKEN   必填，Notion API 令牌
 *   FULL_SYNC=1    完整重建（含媒体下载与孤儿清理），默认 0
 *   DRY_RUN=1      只演练不写盘，默认 0
 *   QA_SKIP=1      跳过质检闸门（紧急用，勿常规开启）
 *   REPO_ROOT      站点仓库根目录（含 data.js 与 assets/），默认取脚本所在仓库根
 *   REMOVED_FILE   黑名单文件路径，默认脚本同目录 removed.txt
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync, mkdirSync, readFileSync, writeFileSync,
  readdirSync, unlinkSync, realpathSync, renameSync, statSync,
} from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { qaCheckPages } from "./qa-lib.mjs";

/* ---------------- 配置 ---------------- */
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.REPO_ROOT
  ? process.env.REPO_ROOT
  : join(__dirname, "..", "..");
const DATA_FILE = join(REPO_ROOT, "data.js");
const ASSETS_DIR = join(REPO_ROOT, "assets");

/** 小安知识库 Notion 根页面 ID */
const ROOT_ID = "28777417-bfd8-810a-9fac-cee132e6dc2a";
/** 站点树里的合成节点「一些资料」（非真实 Notion 页面） */
const MISC_NODE_ID = "misc0000000000000000000000000000";
/** Notion 中「一些资料」容器页标题：其子页面挂到合成节点下 */
const MISC_CONTAINER_TITLE = "一些资料";

const NOTION_VERSION = "2022-06-28";
const UA = "xiaoan-kb-sync/1.0 (+https://github.com/yunwuxing1998/xiaoan)";
const MIN_CALL_INTERVAL = 340; // ms，Notion 限流约 3 req/s

const TOKEN = process.env.NOTION_TOKEN || "";
const FULL = process.env.FULL_SYNC === "1";
const DRY = process.env.DRY_RUN === "1";

/* ---------------- 基础工具 ---------------- */
function log(...a) { console.log(...a); }
function warn(...a) { console.warn(...a); }
function die(msg) { console.error("FATAL: " + msg); process.exit(1); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function norm(id) { return String(id).replace(/-/g, ""); }

/**
 * removed.txt — 网站侧永久删除黑名单（与脚本同目录，随仓库版本走）。
 * 每行一个 Notion 页面 id（带横线不带都行），`#` 开头为注释、空行忽略。
 * 列出的页面：整棵子树不进站点树，pages 中的旧内容一并删除。
 */
const REMOVED_FILE = process.env.REMOVED_FILE || join(__dirname, "removed.txt");
const REMOVED = (() => {
  const set = new Set();
  if (!existsSync(REMOVED_FILE)) return set;
  for (const line of readFileSync(REMOVED_FILE, "utf8").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    set.add(norm(s));
  }
  return set;
})();
if (REMOVED.size) log(`removed.txt 黑名单生效：${REMOVED.size} 个页面子树将从站点移除`);

function nowStr() {
  // 与线上 data.js 历史格式一致：YYYY-MM-DD HH:mm:ss（北京时间）
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const cn = new Date(d.getTime() + (d.getTimezoneOffset() + 480) * 60000);
  return `${cn.getFullYear()}-${p(cn.getMonth() + 1)}-${p(cn.getDate())} ${p(cn.getHours())}:${p(cn.getMinutes())}:${p(cn.getSeconds())}`;
}

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escAttr(s) { return esc(s).replace(/"/g, "&quot;"); }
function plain(rt) { return (rt || []).map((t) => t.plain_text ?? "").join(""); }

/** Notion 富文本 → 站点 HTML（颜色标注按线上惯例丢弃） */
function inline(rt) {
  return (rt || []).map((t) => {
    let s = esc(t.plain_text ?? "");
    const a = t.annotations || {};
    if (a.code) s = `<code>${s}</code>`;
    if (a.bold) s = `<strong>${s}</strong>`;
    if (a.italic) s = `<em>${s}</em>`;
    if (a.strikethrough) s = `<s>${s}</s>`;
    if (a.underline) s = `<u>${s}</u>`;
    if (t.href) s = `<a href="${escAttr(t.href)}">${s}</a>`;
    return s;
  }).join("");
}

/* ---------------- Notion API 层（可注入 mock 供单测） ---------------- */
let apiMock = null; // 仅测试用
export function __setApiMock(fn) { apiMock = fn; }

let lastCallAt = 0;

async function notionApi(path, attempt = 1) {
  if (apiMock) return apiMock(path);
  const gap = MIN_CALL_INTERVAL - (Date.now() - lastCallAt);
  if (gap > 0) await sleep(gap);
  lastCallAt = Date.now();
  let res;
  try {
    res = await fetch(`https://api.notion.com/v1/${path}`, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Notion-Version": NOTION_VERSION,
        "User-Agent": UA,
      },
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    if (attempt >= 6) throw new Error(`网络错误 ${path}: ${e.message}`);
    await sleep(1500 * attempt);
    return notionApi(path, attempt + 1);
  }
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 6) throw new Error(`Notion API ${path} -> HTTP ${res.status}，重试 6 次仍失败`);
    const backoff = Math.min(30000, 1500 * 2 ** (attempt - 1));
    warn(`  [限流/故障] HTTP ${res.status}，${backoff}ms 后第 ${attempt} 次重试: ${path}`);
    await sleep(backoff);
    return notionApi(path, attempt + 1);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 401) {
      die(`Notion API 认证失败（401）。请检查仓库 Secret NOTION_TOKEN 是否正确、以及该集成是否有知识库根页面访问权限。\n  ${body.slice(0, 300)}`);
    }
    throw new Error(`Notion API ${path} -> HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}

/** 分页拉取某块的全部子块 */
async function getBlocks(id) {
  const out = [];
  let cursor = null;
  do {
    let p = `blocks/${id}/children?page_size=100`;
    if (cursor) p += `&start_cursor=${encodeURIComponent(cursor)}`;
    const d = await notionApi(p);
    out.push(...(d.results || []));
    cursor = d.has_more ? d.next_cursor : null;
  } while (cursor);
  return out;
}

/** 拉页面属性（标题 / 标签），仅新页面用 */
async function getPageMeta(id) {
  const p = await notionApi(`pages/${id}`);
  let title = "";
  const tags = [];
  for (const v of Object.values(p.properties || {})) {
    if (!v || typeof v !== "object") continue;
    if (v.type === "title") title = plain(v.title);
    if (v.type === "multi_select") tags.push(...v.multi_select.map((x) => x.name).filter(Boolean));
    if (v.type === "select" && v.select) tags.push(v.select.name);
  }
  // 页面图标（emoji 型；外部/文件型图标不采集，树上沿用旧图标或默认）
  let icon = "";
  if (p.icon && p.icon.type === "emoji") icon = p.icon.emoji || "";
  return { title, tags, icon };
}

/* ---------------- 媒体（FULL 模式） ---------------- */
const mediaCache = new Map(); // fname -> 已处理
let imgCount = 0;

/**
 * 稳定哈希：Notion 文件链接的签名参数每次拉取都不同，取路径部分做 SHA1 前 10 位，
 * 保证同一文件重复 FULL 同步得到同一文件名（可跳过重复下载）。
 */
function stableHash(url) {
  const pathPart = String(url).split("?")[0];
  return createHash("sha1").update(pathPart).digest("hex").slice(0, 10);
}

function extFrom(url, contentType) {
  const ct = contentType || "";
  if (/jpeg/.test(ct)) return "jpg";
  if (/png/.test(ct)) return "png";
  if (/gif/.test(ct)) return "gif";
  if (/webp/.test(ct)) return "webp";
  if (/svg/.test(ct)) return "svg";
  if (/mp4/.test(ct)) return "mp4";
  if (/pdf/.test(ct)) return "pdf";
  const m = /\.([a-zA-Z0-9]{2,5})(?:[?#]|$)/.exec(String(url).split("?")[0]);
  if (m) {
    const e = m[1].toLowerCase();
    if (["png", "jpg", "jpeg", "gif", "webp", "svg", "mp4", "pdf"].includes(e)) return e === "jpeg" ? "jpg" : e;
  }
  return "bin";
}

/** 生成 800px 宽变体（线上 picture/srcset 约定）；已存在则跳过；无 ImageMagick 时跳过 */
function makeW800(fname) {
  const w800 = fname.replace(/(\.\w+)$/, "-w800$1");
  if (existsSync(join(ASSETS_DIR, w800))) return w800;
  try {
    execFileSync("convert", [join(ASSETS_DIR, fname), "-resize", "800x800>", "-quality", "82", join(ASSETS_DIR, w800)], {
      timeout: 60000, stdio: "ignore",
    });
    return w800;
  } catch {
    return null;
  }
}

/** 视频压缩重编码（CRF26/限720p/faststart 点播秒开）；文件名不变，无 ffmpeg 或失败/收益不足时保留原件 */
function compressVideo(fname) {
  const f = join(ASSETS_DIR, fname);
  const tmp = f + ".c.mp4";
  try {
    execFileSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", f,
      "-c:v", "libx264", "-preset", "medium", "-crf", "26",
      "-vf", "scale=-2:min(720\\,ih)",
      "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", tmp],
      { timeout: 600000, stdio: "ignore" });
    if (existsSync(tmp) && statSync(tmp).size < statSync(f).size * 0.9) {
      renameSync(tmp, f);
      log(`  [视频压缩] ${fname}: ${(statSync(f).size / 1048576).toFixed(1)}MB`);
    } else if (existsSync(tmp)) {
      unlinkSync(tmp);
    }
  } catch {
    if (existsSync(tmp)) unlinkSync(tmp); // 无 ffmpeg（本地）或编码失败：保留原件
  }
}

/** 下载 Notion 媒体到 assets/，返回 (文件名 或 null) */
async function downloadMedia(url, kind, nameHint) {
  const hash = stableHash(url);
  const prefix = kind === "image" ? "img" : kind === "video" ? "vid" : "doc";
  const ext = extFrom(url, "");
  const fname = `${prefix}_${hash}.${ext}`;
  if (mediaCache.has(fname)) return mediaCache.get(fname);
  if (existsSync(join(ASSETS_DIR, fname))) {
    mediaCache.set(fname, fname);
    return fname;
  }
  let res;
  try {
    res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(180000), redirect: "follow" });
  } catch (e) {
    warn(`  [媒体失败] ${fname}: ${e.message}`);
    mediaCache.set(fname, null);
    return null;
  }
  if (!res.ok) {
    warn(`  [媒体失败] ${fname}: HTTP ${res.status}`);
    mediaCache.set(fname, null);
    return null;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 95 * 1024 * 1024) {
    warn(`  [媒体跳过] ${fname}: ${(buf.length / 1048576).toFixed(1)}MB 超过 95MB 上限（GitHub 单文件限制风险）`);
    mediaCache.set(fname, null);
    return null;
  }
  if (!existsSync(ASSETS_DIR)) mkdirSync(ASSETS_DIR, { recursive: true }); // 增量模式的新媒体自动升级也可能触发下载
  writeFileSync(join(ASSETS_DIR, fname), buf);
  mediaCache.set(fname, fname);
  if (kind === "image") makeW800(fname);
  if (kind === "video") compressVideo(fname);
  imgCount += 1;
  return fname;
}

function figCaption(captionRt) {
  const c = inline(captionRt);
  return c ? `<figcaption>${c}</figcaption>` : "";
}

/* ---------------- 块 → HTML 渲染器 ----------------
 * 输出与线上 data.js 现有方言保持一致：
 *   p / h2(一级标题) / h3(二三级) / ul.bulleted-list / ol.numbered-list /
 *   table.simple-table / blockquote.kb-callout / details[open] /
 *   div.column-list > div.column / p.kb-pagelink / figure.kb-figure / video.kb-video
 * ctx.mode: 恒为 "full"（下载缺失媒体；已存在的媒体文件由 existsSync 短路跳过）
 */
export async function renderBlocks(blocks, ctx) {
  const out = [];
  let list = null; // { kind: "ul" | "ol", items: [] }
  const flush = async () => {
    if (list) { out.push(await renderList(list, ctx)); list = null; }
  };
  for (const b of blocks) {
    const t = b.type;
    if (t === "bulleted_list_item" || t === "numbered_list_item" || t === "to_do") {
      const kind = t === "numbered_list_item" ? "ol" : "ul";
      if (!list || list.kind !== kind) { await flush(); list = { kind, items: [] }; }
      list.items.push(b);
      continue;
    }
    await flush();
    const h = await renderBlock(b, ctx);
    if (h) out.push(h);
  }
  await flush();
  return out.join("\n");
}

async function renderList(list, ctx) {
  const cls = list.kind === "ol" ? "numbered-list" : "bulleted-list";
  const lis = [];
  for (const it of list.items) {
    const field = it.type === "to_do" ? "to_do" : it.type;
    const prefix = it.type === "to_do" ? (it.to_do?.checked ? "[x] " : "[ ] ") : "";
    const txt = prefix + inline(it[field]?.rich_text);
    const sub = it.has_children ? "\n" + await renderBlocks(await getBlocks(it.id), ctx) : "";
    lis.push(`<li>${txt}${sub}</li>`);
  }
  return `<${list.kind} class="${cls}">${lis.join("")}</${list.kind}>`;
}

async function renderTable(b, ctx) {
  if (!b.has_children) return "";
  const rows = (await getBlocks(b.id)).filter((r) => r.type === "table_row");
  const rowHtml = (r, tag) =>
    `<tr>${(r.table_row?.cells || []).map((c) => `<${tag}>${inline(c)}</${tag}>`).join("")}</tr>`;
  const head = b.table?.has_column_header && rows.length
    ? `<thead class="simple-table-header">${rowHtml(rows.shift(), "th")}</thead>` : "";
  const body = rows.length ? `<tbody>${rows.map((r) => rowHtml(r, "td")).join("")}</tbody>` : "";
  return `<table class="simple-table" dir="ltr">${head}${body}</table>`;
}

async function renderBlock(b, ctx) {
  const t = b.type;
  switch (t) {
    case "paragraph": {
      const h = inline(b.paragraph?.rich_text);
      return h ? `<p>${h}</p>` : "";
    }
    case "heading_1": return `<h2>${inline(b.heading_1?.rich_text)}</h2>`;
    case "heading_2":
    case "heading_3": return `<h3>${inline(b[t]?.rich_text)}</h3>`;
    case "quote": return `<blockquote>${inline(b.quote?.rich_text)}</blockquote>`;
    case "callout": {
      const inner = b.has_children ? await renderBlocks(await getBlocks(b.id), ctx) : "";
      return `<blockquote class="kb-callout">${inner}</blockquote>`;
    }
    case "code":
      return `<pre><code>${esc(plain(b.code?.rich_text))}</code></pre>`;
    case "divider":
      return "";
    case "bulleted_list_item":
    case "numbered_list_item":
    case "to_do":
      return await renderList({ kind: t === "numbered_list_item" ? "ol" : "ul", items: [b] }, ctx);
    case "table":
      return await renderTable(b, ctx);
    case "toggle": {
      const summary = inline(b.toggle?.rich_text);
      const inner = b.has_children ? await renderBlocks(await getBlocks(b.id), ctx) : "";
      return `<details open><summary>${summary}</summary>${inner}</details>`;
    }
    case "column_list": {
      const inner = b.has_children ? await renderBlocks(await getBlocks(b.id), ctx) : "";
      return inner ? `<div class="column-list">${inner}</div>` : "";
    }
    case "column": {
      const inner = b.has_children ? await renderBlocks(await getBlocks(b.id), ctx) : "";
      return `<div class="column" style="width:50%">${inner}</div>`;
    }
    case "synced_block": {
      if (!b.has_children) return "";
      return await renderBlocks(await getBlocks(b.id), ctx);
    }
    case "child_page": {
      const title = b.child_page?.title || "未命名";
      return `<p class="kb-pagelink"><a href="#/p/${norm(b.id)}">${esc(title)}</a></p>`;
    }
    case "bookmark":
    case "link_preview":
    case "embed": {
      const url = b[t]?.url || "";
      return url ? `<p><a href="${escAttr(url)}">${esc(url)}</a></p>` : "";
    }
    case "image": {
      const im = b.image || {};
      const url = (im.type === "file" ? im.file?.url : im.external?.url) || "";
      if (!url) return "";
      const fname = await downloadMedia(url, "image");
      if (!fname) return "";
      const w800 = existsSync(join(ASSETS_DIR, fname.replace(/(\.\w+)$/, "-w800$1")))
        ? fname.replace(/(\.\w+)$/, "-w800$1") : null;
      const cap = figCaption(im.caption);
      const alt = esc(plain(im.caption) || "image");
      const pic = w800
        ? `<picture><source media="(max-width: 860px)" srcset="assets/${w800}"><img src="assets/${fname}" alt="${alt}" loading="lazy" decoding="async"></picture>`
        : `<img src="assets/${fname}" alt="${alt}" loading="lazy" decoding="async">`;
      return `<figure class="kb-figure">${pic}${cap}</figure>`;
    }
    case "video": {
      const vd = b.video || {};
      const url = (vd.type === "file" ? vd.file?.url : vd.external?.url) || "";
      if (!url) return "";
      const fname = await downloadMedia(url, "video");
      if (!fname) return "";
      const type = fname.endsWith(".webm") ? "video/webm" : "video/mp4";
      return `<figure class="kb-figure"><video controls preload="metadata" class="kb-video" playsinline><source src="assets/${fname}" type="${type}"/>${figCaption(vd.caption)}</video></figure>`;
    }
    case "file":
    case "pdf": {
      const fb = b[t] || {};
      const url = (fb.type === "file" ? fb.file?.url : fb.external?.url) || "";
      if (!url) return "";
      const fname = await downloadMedia(url, "file");
      if (!fname) return "";
      const name = fb.name || fb.file?.name || plain(fb.caption) || basename(String(url).split("?")[0]);
      return `<p class="kb-file"><a href="assets/${fname}" target="_blank" rel="noopener">\u{1F4CE} ${esc(name)}</a></p>`;
    }
    case "table_row":
      return ""; // 由 table 统一处理
    case "child_database":
    case "link_to_page":
    case "template":
    case "breadcrumb":
    case "table_of_contents":
    case "unsupported":
      ctx.skipped.push(t);
      return "";
    default: {
      const body = b[t] || {};
      if (Array.isArray(body.rich_text)) return `<p>${inline(body.rich_text)}</p>`;
      ctx.skipped.push(t);
      return "";
    }
  }
}

/* ---------------- 纯文本提取（page.text 用） ---------------- */
const ENTITY_MAP = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
};
function unescapeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITY_MAP[e] !== undefined ? ENTITY_MAP[e] : m;
  });
}

export function textOf(html) {
  let t = String(html || "").replace(/<(script|style)[^>]*>.*?<\/\1>/gs, "");
  t = t.replace(/<[^>]+>/g, " ");
  t = unescapeEntities(t);
  t = t.replace(/[ \t]+/g, " ");
  t = t.replace(/\n{2,}/g, "\n");
  return t.trim();
}

/* ---------------- data.js 读写 ---------------- */
function loadData() {
  const raw = readFileSync(DATA_FILE, "utf8");
  const eq = raw.indexOf("=");
  if (eq < 0 || !raw.startsWith("window.KB_DATA")) die(`data.js 格式异常: ${DATA_FILE}`);
  let json = raw.slice(eq + 1).trim();
  if (json.endsWith(";")) json = json.slice(0, -1);
  const data = JSON.parse(json);
  const prefix = raw.slice(0, eq + 1); // "window.KB_DATA ="
  const suffix = raw.endsWith("\n") ? "\n" : "";
  return { data, prefix, suffix, raw };
}

/* ---------------- Notion 遍历 ---------------- */
/** 递归拉取页面结构（含每页顶层 blocks，一次拉取两用） */
async function fetchNode(id) {
  const blocks = await getBlocks(id);
  const node = { id, blocks, children: [] };
  for (const b of blocks) {
    if (b.type === "child_page") {
      node.children.push(await fetchNode(b.id));
    }
  }
  return node;
}

/** 递归收集子树下所有页面 normId（removed.txt 删除 pages 旧内容用） */
function collectSubtreeIds(node, acc) {
  for (const cp of node.children) {
    acc.add(norm(cp.id));
    collectSubtreeIds(cp, acc);
  }
}

/** misc 节点的子页面全被 removed.txt 清掉时，把空 misc 节点从树里摘除 */
export function dropEmptyMisc(tree, miscNode) {
  if (!miscNode || miscNode.children.length) return;
  const i = tree.indexOf(miscNode);
  if (i >= 0) tree.splice(i, 1);
}

/**
 * 单次遍历 Notion 结构，同时产出两样东西（网站结构 = Notion 结构）：
 *   1) ctx.out: normId -> { id, title, parent, blocks } —— 待同步页面（removed.txt 子树除外）
 *   2) outChildren 数组 —— 按 Notion 层级与顺序重建的站点树
 * 规则：
 *   - 「一些资料」容器页（标题命中、旧树中不是真实节点、自身无 pages 条目）不建页面条目，
 *     其子页面挂到合成 misc 节点下（懒创建，位置跟随容器所在层级）
 *   - removed.txt 中的 id：整棵子树跳过（不进树、不进 out；调用方负责删 pages 旧内容）
 *   - 旧树 icon 按 id 继承（ctx.oldIcons）；新页面 icon 由同步循环经 getPageMeta 回填
 */
export function walkNotion(node, parentNorm, outChildren, ctx) {
  for (const cp of node.children) {
    const nid = norm(cp.id);
    const title = cpTitle(cp);
    if (ctx.removed.has(nid)) {
      ctx.removedIds.add(nid);
      collectSubtreeIds(cp, ctx.removedIds);
      ctx.removedTitles.push(`${title} [${nid}]`);
      continue; // 整棵子树移除
    }
    const isContainer = title === MISC_CONTAINER_TITLE
      && !ctx.oldNodeIds.has(nid) && !ctx.pages[nid];
    if (isContainer) {
      if (!cp.children.length) continue; // 空容器不占位
      if (!ctx.misc) {
        const m = { id: MISC_NODE_ID, title: MISC_CONTAINER_TITLE };
        const miscIcon = ctx.oldIcons.get(MISC_NODE_ID);
        if (miscIcon) m.icon = miscIcon;
        m.children = [];
        ctx.misc = m;
        outChildren.push(m);
      }
      walkNotion(cp, MISC_NODE_ID, ctx.misc.children, ctx);
      continue;
    }
    ctx.out.set(nid, { id: cp.id, title, parent: parentNorm, blocks: cp.blocks });
    const child = { id: nid, title };
    const icon = ctx.oldIcons.get(nid);
    if (icon) child.icon = icon;
    ctx.newNodeById.set(nid, child);
    outChildren.push(child);
    if (cp.children.length) {
      child.children = [];
      walkNotion(cp, nid, child.children, ctx);
    }
  }
}

function cpTitle(cp) {
  // child_page 块本身不带标题；标题存在父级 blocks 的 child_page.title 中不可靠，
  // 统一由调用方在展开时用块内 title（Notion child_page 块带 title 字段）。
  return cp.blockTitle || "未命名";
}

/* ---------------- 主流程 ---------------- */
export async function main() {
  if (!TOKEN) {
    die("缺少环境变量 NOTION_TOKEN。\n" +
      "本地仓库 Settings → Secrets and variables → Actions → New repository secret，name 填 NOTION_TOKEN。");
  }
  if (!existsSync(DATA_FILE)) die(`找不到 data.js: ${DATA_FILE}`);
  if (FULL && !existsSync(ASSETS_DIR)) mkdirSync(ASSETS_DIR, { recursive: true });

  log(`模式: 每页全量重建${FULL ? " + 孤儿媒体清理" : ""}${DRY ? " + DRY_RUN（不写盘）" : ""}`);
  log(`读取 ${DATA_FILE}`);
  const { data, prefix, suffix, raw } = loadData();
  const pages = data.pages;
  const prevCount = Object.keys(pages).length; // 质检闸门：同步前页数基线
  const before = JSON.stringify({ pages, tree: data.tree });

  log(`遍历 Notion 根页面 ${ROOT_ID} ...`);
  const rootNode = await fetchNode(ROOT_ID);

  // child_page 块带 title，回填到 node 上
  (function fill(node) {
    for (const b of node.blocks) {
      if (b.type !== "child_page") continue;
      const kid = node.children.find((c) => c.id === b.id);
      if (kid) kid.blockTitle = b.child_page?.title || "未命名";
    }
    node.children.forEach(fill);
  })(rootNode);

  // 旧树索引：icon 按 id 继承（防整站图标丢失）；oldNodeIds 用于容器判定
  const oldIcons = new Map();
  const oldNodeIds = new Set();
  (function indexOld(nodes) {
    for (const n of nodes) {
      if (n.id) {
        const nid = norm(n.id);
        oldNodeIds.add(nid);
        if (n.icon) oldIcons.set(nid, n.icon);
      }
      if (n.children) indexOld(n.children);
    }
  })(data.tree);

  // 单次遍历 Notion：重建站点树 + 收集待同步页面
  const walkCtx = {
    out: new Map(),           // normId -> { id, title, parent, blocks }
    pages,                    // 容器判定：有页面条目的「一些资料」视为真实页面
    removed: REMOVED,
    removedIds: new Set(),    // removed.txt 命中的全部子树 id（删 pages 旧内容用）
    removedTitles: [],        // 日志用：标题 [id]
    oldIcons,
    oldNodeIds,
    newNodeById: new Map(),   // 新树 normId -> node（新页面 icon/标题回写用）
    misc: null,               // 合成 misc 节点（懒创建）
  };
  const newTree = [];
  walkNotion(rootNode, norm(ROOT_ID), newTree, walkCtx);
  // 容器子页面全被 removed.txt 清掉时，不留下空 misc 节点
  dropEmptyMisc(newTree, walkCtx.misc);
  // 黑名单里但 Notion 已没有的 id（先在 Notion 删了、后又想起删网站内容的）：
  // 遍历不到，但 pages 旧内容同样要删；标题从旧 pages 取，保证日志可读
  for (const nid of REMOVED) {
    walkCtx.removedIds.add(nid);
    if (pages[nid] && !walkCtx.removedTitles.some((t) => t.endsWith(`[${nid}]`))) {
      walkCtx.removedTitles.push(`${pages[nid].title || nid} [${nid}]`);
    }
  }
  const notionPages = walkCtx.out;
  log(`Notion 共 ${notionPages.size} 个页面，站点树按 Notion 结构重建（顶层 ${newTree.length} 个节点）`);
  if (!notionPages.size) {
    die("Notion 遍历结果为空：根页面无权访问或结构异常，已中止（保留原 data.js，不清空树）。");
  }

  const stats = {
    rebuilt: [], added: [], unchanged: [],
    removed: walkCtx.removedTitles, // removed.txt 黑名单移除（整棵子树）
    failed: [], legacy: [], skippedTypes: {},
  };

  // 逐页同步：每页全量重建（媒体按内容哈希命名、已存在即跳过下载，
  // 因此常规运行零下载；全量重建同时天然清除历史上的合并污染/重复内容）
  for (const [nid, np] of notionPages) {
    const ctx = { mode: "full", newMedia: [], skipped: [] };
    let html;
    try {
      html = await renderBlocks(np.blocks, ctx);
    } catch (e) {
      warn(`[渲染失败] ${np.title} (${nid}): ${e.message} — 保留旧内容`);
      stats.failed.push(np.title);
      continue;
    }
    for (const s of ctx.skipped) stats.skippedTypes[s] = (stats.skippedTypes[s] || 0) + 1;

    const existing = pages[nid];
    if (existing) {
      const newHtml = html;
      const newText = textOf(newHtml).slice(0, 6000);
      const titleChanged = np.title && np.title !== existing.title;
      if (existing.html === newHtml && existing.text === newText && !titleChanged) {
        stats.unchanged.push(np.title);
        continue;
      }
      existing.html = newHtml;
      existing.text = newText;
      if (np.title) existing.title = np.title;
      stats.rebuilt.push(np.title);
    } else {
      // 新页面
      let tags = [];
      try { // 新页面取属性（增量/完整两种模式都取，保持一致）
        const meta = await getPageMeta(np.id);
        if (meta.title) np.title = meta.title;
        tags = meta.tags;
        const tn = walkCtx.newNodeById.get(nid);
        if (tn) {
          if (np.title) tn.title = np.title; // 树上标题以页面属性为准
          if (meta.icon && !tn.icon) tn.icon = meta.icon;
        }
      } catch (e) {
        warn(`[新页面属性失败] ${np.title}: ${e.message}`);
      }
      pages[nid] = { title: np.title || "未命名", html, tags, text: textOf(html).slice(0, 6000) };
      stats.added.push(np.title || nid);
    }
  }

  // 站点树整体重建：网站结构 = Notion 结构
  data.tree = newTree;

  // removed.txt 黑名单：删掉这些页面在 pages 里的旧内容（新树已不含）
  let deletedByBlacklist = 0; // 质检闸门：页数期望值要扣除黑名单删除，避免误拦主动下线
  for (const nid of walkCtx.removedIds) {
    if (pages[nid]) { delete pages[nid]; deletedByBlacklist += 1; }
  }

  // 仅存在于网站的旧页面（Notion 已无）：内容保留在 pages 可直链访问，但不进树；
  // 确认不要时把 id 加进 removed.txt，下次同步彻底删除
  const miscNorm = norm(MISC_NODE_ID);
  for (const pid of Object.keys(pages)) {
    if (pid === miscNorm) continue;            // 合成节点「一些资料」着陆页
    if (walkCtx.removedIds.has(pid)) continue; // 黑名单已删
    if (!notionPages.has(pid)) stats.legacy.push(`${pages[pid].title || pid} [${pid}]`);
  }

  // 汇总 meta
  const after = JSON.stringify({ pages, tree: data.tree });
  const contentChanged = before !== after;
  let pruned = 0;
  if (FULL) {
    const referenced = new Set();
    for (const p of Object.values(pages)) {
      for (const m of String(p.html || "").matchAll(/(?:src|href)="(assets\/[^"]+)"/g)) referenced.add(m[1]);
    }
    for (const f of readdirSync(ASSETS_DIR)) {
      if (!referenced.has(`assets/${f}`)) {
        try { unlinkSync(join(ASSETS_DIR, f)); pruned += 1; } catch { /* 忽略 */ }
      }
    }
  }

  if (contentChanged || pruned > 0) {
    const allHtml = Object.values(pages).map((p) => p.html || "").join("");
    data.meta.count = Object.keys(pages).length;
    data.meta.media = (allHtml.match(/<img\b/gi) || []).length + (allHtml.match(/<video\b/gi) || []).length;
    data.meta.source = "Notion 知识库";
    data.meta.generatedAt = nowStr();
  }

  // 汇总日志
  log("\n========== 同步结果 ==========");
  log(`整页重建 ${stats.rebuilt.length} | 新增 ${stats.added.length} | 移除 ${stats.removed.length} | 未变化 ${stats.unchanged.length} | 失败 ${stats.failed.length}`);
  if (stats.rebuilt.length) log("重建: " + stats.rebuilt.join("、"));
  if (stats.added.length) log("新增: " + stats.added.join("、"));
  if (stats.removed.length) log("移除（removed.txt 黑名单，整棵子树）: " + stats.removed.join("、"));
  if (stats.failed.length) log("失败: " + stats.failed.join("、"));
  if (stats.legacy.length) {
    log(`仅存在于网站的旧页面（Notion 已无；内容保留、可直链访问，未进树）: ${stats.legacy.length} 个`);
    for (const l of stats.legacy) log("  - " + l);
    log("  确认不要时：把对应 id 加进 .github/workflows/removed.txt，下次同步彻底删除");
  }
  if (Object.keys(stats.skippedTypes).length) {
    log("跳过的块类型: " + Object.entries(stats.skippedTypes).map(([k, v]) => `${k}×${v}`).join(", "));
  }
  if (FULL) log(`FULL: 下载媒体 ${imgCount} 个，清理孤儿文件 ${pruned} 个`);
  log(`meta: count=${data.meta.count} media=${data.meta.media} generatedAt=${data.meta.generatedAt}`);

  if (!contentChanged && pruned === 0) {
    log("\n内容无变化，不写文件、不产生提交。");
    return;
  }

  // 质检闸门：写盘前自检（重复块 / 媒体引用 / 页数突变），异常即拦截
  if (process.env.QA_SKIP === "1") {
    warn("QA_SKIP=1：质检闸门已跳过（紧急旁路，请勿常规使用）");
  } else {
    const expectedCount = prevCount - deletedByBlacklist + stats.added.length;
    const qa = qaCheckPages(pages, { expectedCount, assetsDir: ASSETS_DIR });
    if (!qa.ok) {
      console.error("\n========== 质检闸门拦截，本次内容不写盘、不提交 ==========");
      for (const p of qa.problems.slice(0, 40)) console.error("  ✗ " + p);
      if (qa.problems.length > 40) console.error(`  …另有 ${qa.problems.length - 40} 条问题未列出`);
      console.error(`统计: 页数 ${qa.stats.pages}（期望 ${expectedCount}）/ 重复块页 ${qa.stats.dupPages} / 缺失媒体引用 ${qa.stats.missingMedia}`);
      console.error("内容仍在 Notion 中，修复后下一轮自动同步会重试。数据不受影响。");
      process.exit(1);
    }
    log(`质检通过: 页数 ${prevCount}→${qa.stats.pages}、重复块 0、媒体引用完整（${qa.stats.chunkTotal} 个文本块）`);
  }

  if (DRY) {
    log("\nDRY_RUN=1：内容有变化，但按设置不写盘。");
    return;
  }
  const out = prefix + JSON.stringify(data) + ";" + suffix;
  writeFileSync(DATA_FILE, out, "utf8");
  log(`\n已写入 ${DATA_FILE}（${(out.length / 1024).toFixed(0)} KB）`);
}

/* ---------------- 入口 ---------------- */
const isMain = (() => {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch { return false; }
})();
if (isMain) {
  main().catch((e) => {
    console.error("FATAL: " + (e?.stack || e?.message || e));
    process.exit(1);
  });
}
