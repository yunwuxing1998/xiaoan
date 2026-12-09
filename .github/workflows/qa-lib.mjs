/**
 * qa-lib.mjs — 站点内容质检共享库（零依赖，Node 22）
 *
 * 被两处使用：
 *   1. sync-notion.mjs 写盘前的「质检闸门」：重复块 / 媒体引用缺失 / 页数突变 → 拦截不写盘
 *   2. health-check.mjs 每日线上巡检：对线上 data.js 跑同一套检查（第二视角）
 *
 * 检查规则：
 *   - 重复块：同一页面内，≥40 字的相同文本块出现超过 1 次 → 异常。
 *     （历史 bug：多列内容每轮追加一份，滚到 560 份；正常内容几乎不会出现
 *      两段 40 字以上的完全相同文本，阈值可在调用处覆盖）
 *   - 媒体引用：页面 HTML 引用的 assets/xxx 必须存在于本地 assets/（仅同步闸门有本地目录时检查）
 *   - 页数突变：实际页数偏离期望页数 > max(5, 20%) → 异常（防 Notion 误删/误清空整库）
 */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] !== undefined ? ENTITIES[e] : m;
  });
}

const BLOCK_SPLIT = /<\/(?:p|h2|h3|li|blockquote|td|th|summary|figcaption|div)>/gi;

/** 页面 HTML → 块级文本块数组（去标签、解码实体、压空白） */
export function htmlChunks(html) {
  return String(html || "")
    .split(BLOCK_SPLIT)
    .map((s) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * 质检主入口。
 * @param {Object} pages  data.pages（normId -> {title, html, ...}）
 * @param {Object} opts
 *   expectedCount  期望页数（同步闸门 = 旧页数 - 黑名单删除 + 新增；巡检 = 仓库当前页数）
 *   assetsDir      本地 assets 目录；传入则校验媒体引用存在性，null 跳过
 *   minChunkLen    重复判定最小块长度（字符），默认 40
 * @returns {{ok: boolean, problems: string[], stats: Object}}
 */
export function qaCheckPages(pages, opts = {}) {
  const { expectedCount = null, assetsDir = null, minChunkLen = 40 } = opts;
  const problems = [];
  let dupPages = 0, missingMedia = 0, chunkTotal = 0;

  for (const [pid, p] of Object.entries(pages || {})) {
    const title = (p && p.title) || pid;
    const chunks = htmlChunks(p && p.html);
    chunkTotal += chunks.length;

    // 1) 重复块：≥minChunkLen 的相同块出现 >1 次
    const seen = new Map();
    for (const c of chunks) {
      if (c.length < minChunkLen) continue;
      seen.set(c, (seen.get(c) || 0) + 1);
    }
    const dups = [...seen.entries()].filter(([, n]) => n > 1);
    if (dups.length) {
      dupPages += 1;
      for (const [chunk, n] of dups.slice(0, 3)) {
        problems.push(`页面「${title}」(${pid}): 文本块重复 ${n} 次 — "${chunk.slice(0, 40)}…"`);
      }
      if (dups.length > 3) problems.push(`页面「${title}」(${pid}): 另有 ${dups.length - 3} 种重复块未列出`);
    }

    // 2) 媒体引用存在性（仅本地有 assets 目录时）
    if (assetsDir) {
      const refs = String(p && p.html || "").match(/(?:src|href)="(assets\/[^"]+)"/g) || [];
      for (const ref of refs) {
        const file = ref.replace(/^.*="assets\//, "").replace(/"$/, "");
        if (!exists(assetsDir, file)) {
          missingMedia += 1;
          problems.push(`页面「${title}」(${pid}): 媒体引用缺失 assets/${file}`);
        }
      }
    }
  }

  // 3) 页数突变
  const count = Object.keys(pages || {}).length;
  if (expectedCount != null && Number.isFinite(expectedCount) && expectedCount > 0) {
    const tol = Math.max(5, Math.round(expectedCount * 0.2));
    if (Math.abs(count - expectedCount) > tol) {
      problems.push(`页数突变: 期望 ${expectedCount}，实际 ${count}（波动超过 ${tol}，疑似 Notion 误删/误清空）`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    stats: { pages: count, chunkTotal, dupPages, missingMedia },
  };
}

// existsSync 延迟引用：巡检侧（无 assetsDir）不触发 fs 依赖
import { existsSync } from "node:fs";
function exists(dir, file) {
  try { return existsSync(dir + "/" + file) || existsSync(dir + "/" + decodeURIComponent(file)); }
  catch { return false; }
}
