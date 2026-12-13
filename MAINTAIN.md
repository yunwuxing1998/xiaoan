# MAINTAIN.md — 小安知识库维护手册

> 单一事实来源：本文件。维护所需的一切约定都在仓库里，换工具 / 换设备 / 换人都不丢。
> 最后更新：2026-12-09（v2.0.0）

## 1. 这是什么

- 零依赖静态 SPA：`index.html + app.js + styles.css + data.js + assets/`，GitHub Pages 直接托管，无构建步骤、无第三方依赖。
- 内容源是 Notion 知识库；由 GitHub Actions 每 30 分钟自动同步进 `data.js`。**人不需要手动碰 data.js。**

## 2. 文件地图

| 文件 | 作用 | 谁在维护 |
|---|---|---|
| `data.js` | 全部站点内容 `window.KB_DATA={meta,pages,tree,...}` | Actions 自动同步 |
| `assets/` | 图片/视频/附件（内容哈希命名） | Actions 自动同步 |
| `index.html` / `app.js` / `styles.css` | 站点框架、路由（`#/p/<id>`）、渲染 | 手动，改完需升 `sw.js` 的 KB_VERSION |
| `.nojekyll` | 禁用 Pages 的 Jekyll 处理，纯静态直出 | 保留，勿删 |
| `sw.js` | Service Worker 缓存；`KB_VERSION` 升号=强制清所有手机旧缓存 | 手动 |
| `manifest.json` | PWA 应用名/图标/主题色 | 手动 |
| `CHANGELOG.md` | **版本记录唯一事实来源** | 每次发版手动记一笔 |
| `.github/workflows/sync-notion.mjs` + `sync-notion.yml` | Notion→站点自动同步 + 质检闸门 | 手动（改同步逻辑就是改它） |
| `.github/workflows/health-check.mjs` + `site-health.yml` | 每日线上健康巡检 | 手动 |
| `.github/workflows/removed.txt` | 页面黑名单：列出的 Notion 页面子树从站点彻底删除 | 手动 |
| `qa-lib.mjs`（workflows 目录） | 同步闸门与线上巡检共用的质检规则 | 手动 |

## 3. 日常发版流程

1. 改 Notion → 等 Actions 自动同步（或 Actions → notion-sync → Run workflow 手动跑）。
2. 改了 `index.html` / `app.js` / `styles.css` 等静态文件 → 手动升 `sw.js` 的 `KB_VERSION`（如 `kb-v33`），提交推送即上线（1-2 分钟生效）。
3. 有意义的更新在 `CHANGELOG.md` 记一笔，并打对应 tag / Release。

## 4. 自动同步链路（含质检闸门）

- `sync-notion.yml`：`*/30` cron，直连 Notion 官方 API（Secret `NOTION_TOKEN`），每页全量重建，有变化才 commit+push。
- **质检闸门**（写盘前自检，任一异常不写 data.js、Actions 红字告警、下轮自动重试）：
  1. 同页 ≥40 字文本块重复 >1 次 → 拦（历史上多列内容曾滚到 560 份）
  2. 页面引用的 `assets/` 文件缺失 → 拦
  3. 页数偏离期望 > max(5, 20%) → 拦（防 Notion 误删整库；黑名单删除与新增页已折算进期望值）
  - 紧急旁路：手动触发时勾选 `qa_skip`（或 `QA_SKIP=1`），**勿常规使用**
- 手动触发参数：`full=1` 完整重建（下载新媒体+清孤儿文件）；`dry=1` 演练不写盘。
- 本地回归测试（仓库外）：工作区 `test_sync_heal/` 下 `run_test.mjs`（污染自愈）、`qa_unit_test.mjs`、`qa_gate_test.mjs`（闸门拦截）。

## 5. 线上健康巡检（第二视角）

- `site-health.yml`：每日 09:00（北京）抓线上 data.js，与仓库 HEAD 哈希对照（容忍 Pages 部署滞后，行尾归一）+ 跑质检规则 + meta/树自洽 + 内容新鲜度 + 抽查 10 个媒体 URL 200。
- **新鲜度判定规则**：内容 >72h 未更新时，先查最近一次 `sync-notion` 运行——若 48h 内成功跑过，判定为「Notion 源无变更」（正常，不告警）；否则才判「同步停摆」异常。源没改就不该有新提交，别被旧内容吓到。
- 异常自动在仓库开/追加 `site-health` 标签的 issue，**GitHub 默认邮件通知仓库所有者**——收到邮件就是线上出事了。
- 手动可跑：Actions → site-health → Run workflow。

## 6. 域名与部署

- 主站：`yunwuxing1998.github.io/xiaoan/`（main 分支根目录即站点根）。
- 换自定义域名：一条 CNAME → `yunwuxing1998.github.io.`；**仓库根必须保留 `CNAME` 文件**（防 push 冲掉回退），并把 `index.html` 的 `og:image` / `og:url` 改到新域名，重生成 `qr-code.svg`。
- **百度统计**：埋点在 `index.html` `<head>`（hm.js?9c3d57ec…）+ `app.js` 的 `route()`/`trackPv()`（SPA 虚拟页面 PV，首次进入靠 hm.js 自动上报、路由切换手动推，防首页重复计数）。换域名后要到 tongji.baidu.com 站点设置里更新域名，否则新域名访问统计不上。
- 回滚：出问题先看 `CHANGELOG.md` 定位版本，再从对应 tag 建分支或 checkout 回退（tag 不会阻断自动同步，注意回退后下一次同步会按 Notion 现状重新生成 data.js——**回滚内容要先回滚 Notion**）。

## 7. 历史坑（踩过的别再踩）

- **多列重复 bug（2026-11-02 修复，396a196）**：旧合并逻辑按位置对齐，纯文字多列块每轮被追加一份，滚到 560 份。已改每页全量重建 + 媒体内容哈希命名 + 质检闸门防复发。
- **Notion 文件签名 URL 只有 5 分钟有效**：拉到签名 URL 必须立即并行下载，不能攒。
- **GitHub 单文件 95MB 上限**：`downloadMedia` 已做拦截。
- **CloudStudio 备用站上传有体积上限**：全量 ~340MB 会 413，备用站用精简版（无视频）。
- **Windows 本地 `git pull` 后行尾可能变 CRLF**：线上巡检的哈希对照已做行尾归一，属正常现象。
- **Pages 构建「Page build failed」/ 长时间 building（2026-12-09 遇到）**：v2.0.0 部署时连续两次构建失败。处置：加 `.nojekyll` 禁用 Jekyll（纯静态站直出）+ 耐心等部署（手动触发构建后最终 built）。健康巡检的哈希对照重试窗口已加长到 4 次 × 120s 以容忍部署排队。
- **本地代理环境 `git push` 偶发 502**：重试即可；还不行可用仓库已存凭据走 GitHub API。
- **data.js 只由同步脚本写**：手动改会被下轮同步覆盖/冲突；站点框架类改动才手动改静态文件。

## 8. 版本体系

- `CHANGELOG.md` = 版本唯一事实来源；语义：主版本=内容/架构代际，次版本=功能，修订=修复。
- **稳定基线 = `v1.0.0`（2026-12-09 恒定）**：线上验证全部通过的状态（重复 bug 修复 + 质检闸门 + 健康巡检 + 维护手册 + 版本体系），后续更新迭代均以此为基线；出问题从该 tag/Release 建分支或 checkout 回退。
- `sw.js` 的 `KB_VERSION` 只是缓存清退序号，与语义版本无关，静态文件更新时递增即可。
