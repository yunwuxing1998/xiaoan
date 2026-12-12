/* 小安的手术配合知识库 — 三层路由：首页科别 → 科别详情 → 文章 */
(function () {
  "use strict";

  var DATA = window.KB_DATA || { meta: {}, pages: {}, tree: [] };
  var pages = DATA.pages, tree = DATA.tree, meta = DATA.meta;
  var $ = function (s, r) { return (r || document).querySelector(s); };

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  var body = document.body;
  var homeEl = $("#home"), deptDetailEl = $("#deptDetail"), pageViewEl = $("#pageView");
  var deptGridEl = $("#deptGrid"), deptHeaderEl = $("#deptHeader"),
      deptListEl = $("#deptList"), deptEmptyEl = $("#deptEmpty"),
      deptSearchEl = $("#deptSearch"), deptTypeEl = $("#deptTypeFilter");
  var navEl = $("#nav"), mobileNavEl = $("#mobileNav"),
      articleEl = $("#article"), overlay = $("#overlay");
  var PRECACHE_KEY = "xa_precache_done"; // 离线图片包完成标记（renderNav 启动即用，须提前定义）

  /* ====== 树关系 ====== */
  var parentOf = {}, childOf = {}, iconOf = {}, isSpecialty = {};
  (function walk(nodes, parent) {
    nodes.forEach(function (n) {
      if (n.id) {
        if (parent) parentOf[n.id] = parent.id;
        if (n.icon) iconOf[n.id] = n.icon;
      }
      if (n.children) {
        if (n.id) childOf[n.id] = n.children.map(function (c) { return c.id; });
        walk(n.children, n);
      }
    });
  })(tree);
  // 标记"科别"节点（有 icon 且 title 是外科/产科/妇科）
  tree.forEach(function (n) {
    if (n.icon && /外科|产科|妇科/.test(n.title)) isSpecialty[n.id] = true;
  });

  var SPECIALTY_ORDER = ["产科", "妇科", "关节外科", "神经外科", "泌尿外科",
                         "胃肠外科", "胸外科", "脊柱外科", "一些资料",
                         "达芬奇机器人操作教学视频"];
  var specialties = tree.filter(function (n) { return n.icon && pages[n.id]; });
  // 按指定顺序排
  specialties.sort(function (a, b) {
    return SPECIALTY_ORDER.indexOf(a.title) - SPECIALTY_ORDER.indexOf(b.title);
  });

  function ancestorsOf(id) {
    var arr = [], cur = parentOf[id];
    while (cur) { arr.unshift(cur); cur = parentOf[cur]; }
    return arr;
  }
  function rootSpecialty(id) {
    var anc = ancestorsOf(id);
    for (var i = anc.length - 1; i >= 0; i--) {
      if (isSpecialty[anc[i]]) return anc[i];
    }
    // fallback: 找有 icon 的祖先
    for (var j = anc.length - 1; j >= 0; j--) {
      if (iconOf[anc[j]]) return anc[j];
    }
    return anc[0] || id;
  }
  function pageRoot(id) { return rootSpecialty(id); }

  function countPages(nodeId) {
    var c = 0, stack = [nodeId], seen = {};
    while (stack.length) {
      var nid = stack.pop();
      if (seen[nid]) continue; seen[nid] = true;
      if (pages[nid] && !(childOf[nid] && childOf[nid].length)) c++;
      (childOf[nid] || []).forEach(function (k) { stack.push(k); });
    }
    return c;
  }

  /* ====== 页面元数据 ====== */
  var NOISE = /请按实际术式填写|勾选项使用|^untitled$/i;
  function makeDesc(text, title) {
    var lines = String(text || "").split("\n"), out = [];
    for (var i = 0; i < lines.length && out.join("").length < 90; i++) {
      var ln = lines[i].replace(/\s+/g, " ").trim();
      if (ln.length < 8) continue; if (NOISE.test(ln)) continue;
      if (title && (ln === title || ln.indexOf(title) === 0 && ln.length < title.length + 4)) continue;
      out.push(ln);
    }
    var s = out.join(" ").trim();
    if (s.length > 78) s = s.slice(0, 78) + "…";
    return s;
  }

  function classify(p) {
    var t = p.title || "", tags = p.tags || [];
    if (tags.indexOf("器械图谱") >= 0 || /器械|图谱/.test(t)) return "器械图谱";
    if (tags.indexOf("手术视频") >= 0) return "手术视频";
    if (tags.indexOf("体位垫") >= 0 || /体位/.test(t)) return "体位摆放";
    if (tags.indexOf("手术笔记") >= 0 || /术$|切除|置换|修补|内固定|镜|成形|重建|取出|造口|剖宫产|肌瘤|囊肿/.test(t)) return "手术笔记";
    if (/图片库/.test(t)) return "图片库";
    if (/电子书|收费标准/.test(t)) return "参考资料";
    return "参考资料";
  }
  var typeOrder = ["手术笔记", "器械图谱", "手术视频", "体位摆放", "图片库", "参考资料"];
  var typeIcon = { "手术笔记": "📝", "器械图谱": "🔧", "手术视频": "🎬", "体位摆放": "🛏️", "图片库": "🖼️", "参考资料": "📄" };

  var pageMeta = {};
  Object.keys(pages).forEach(function (id) {
    var p = pages[id], html = p.html || "";
    var imgs = (html.match(/<img\b/gi) || []).length;
    var vids = (html.match(/<video\b/gi) || []).length;
    var deptId = pageRoot(id);
    var dept = pages[deptId] ? pages[deptId].title : "通用资料";
    var type = classify(p);
    var tags = (p.tags || []).filter(function (t) { return t !== "科别"; });
    pageMeta[id] = {
      id: id, title: p.title || "未命名", dept: dept, deptId: deptId,
      type: type, imgs: imgs, vids: vids, chars: (p.text || "").length,
      desc: makeDesc(p.text, p.title) || dept + " · " + type,
      tags: tags, icon: iconOf[id] || iconOf[deptId] || typeIcon[type] || "📄"
    };
  });

  // 汇总
  var totalImgs = 0, totalVids = 0;
  Object.values(pageMeta).forEach(function (m) { totalImgs += m.imgs; totalVids += m.vids; });
  var totalPages = Object.keys(pages).length;
  $("#heroLede").innerHTML =
    "当前收录 <strong>" + totalPages + "</strong> 篇手术配合资料，覆盖 <strong>" +
    specialties.length + "</strong> 个专科，含 <strong>" + totalImgs + "</strong> 张图片与 <strong>" +
    totalVids + "</strong> 段手术视频。点击科别卡片进入浏览。";
  $("#footerNote").textContent =
    "共 " + totalPages + " 篇资料 · " + totalImgs + " 图 · " + totalVids +
    " 视频 · 整理自 " + (meta.source || "Notion 知识库");

  /* ====== 收藏 + 最近浏览（localStorage 本地保存，不采集上传） ====== */
  function lsArr(key) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function saveArr(key, arr) {
    try { localStorage.setItem(key, JSON.stringify(arr)); } catch (e) { /* 存满忽略 */ }
  }
  var FAV_KEY = "kb_favorites", RECENT_KEY = "kb_recent";
  var favs = lsArr(FAV_KEY);
  function isFav(id) { return favs.indexOf(id) >= 0; }
  function toggleFav(id) {
    var i = favs.indexOf(id);
    if (i >= 0) favs.splice(i, 1); else favs.unshift(id);
    saveArr(FAV_KEY, favs);
    return i < 0;
  }
  function recordRecent(id) {
    var arr = lsArr(RECENT_KEY).filter(function (x) { return x !== id; });
    arr.unshift(id);
    saveArr(RECENT_KEY, arr.slice(0, 10));
  }
  var quickEl = $("#quickAccess");

  /* ====== 首页：科别卡片 ====== */
  function renderHome() {
    homeEl.hidden = false; deptDetailEl.hidden = true; pageViewEl.hidden = true;
    body.className = ""; closeNav();

    // 收藏 / 最近浏览速览（无记录时整块隐藏）
    if (quickEl) {
      var favHtml = favs.filter(function (fid) { return pages[fid]; }).map(function (fid) {
        var m = pageMeta[fid];
        return '<a class="qa-chip" href="#/p/' + fid + '"><span class="qa-ic">' + m.icon + "</span>" + esc(m.title) + "</a>";
      }).join("");
      var recHtml = lsArr(RECENT_KEY).filter(function (rid) {
        return pages[rid] && !isFav(rid);
      }).slice(0, 6).map(function (rid) {
        var m = pageMeta[rid];
        return '<a class="qa-chip" href="#/p/' + rid + '"><span class="qa-ic">' + m.icon + "</span>" + esc(m.title) + "</a>";
      }).join("");
      var qaHtml = "";
      if (favHtml) qaHtml += '<div class="qa-row"><div class="qa-label">⭐ 我的收藏</div><div class="qa-chips">' + favHtml + "</div></div>";
      if (recHtml) qaHtml += '<div class="qa-row"><div class="qa-label">🕘 最近浏览</div><div class="qa-chips">' + recHtml + "</div></div>";
      quickEl.innerHTML = qaHtml;
      quickEl.hidden = !qaHtml;
    }

    deptGridEl.innerHTML = specialties.map(function (n) {
      var cnt = countPages(n.id);
      return '<a class="dept-card anim-in" href="#/d/' + n.id + '">' +
        '<div class="dept-illustration">' + (n.icon || "📁") + "</div>" +
        "<h3>" + esc(n.title) + "</h3>" +
        "<p>共 <b>" + cnt + "</b> 篇资料</p>" +
        '<span class="dept-more">浏览资料 →</span>' +
        "</a>";
    }).join("");
    // 入场动画：逐张上浮（延迟按索引递增）
    Array.prototype.forEach.call(deptGridEl.querySelectorAll(".anim-in"), function (el, i) {
      el.style.animationDelay = (i * 70) + "ms";
    });
  }

  /* ====== 科别详情页 ====== */
  var currentDept = null;
  function renderDept(id) {
    var deptPage = pages[id];
    if (!deptPage) { showHome(); return; }
    currentDept = id;
    homeEl.hidden = true; deptDetailEl.hidden = false; pageViewEl.hidden = true;
    body.className = ""; closeNav();

    deptHeaderEl.innerHTML =
      '<p class="eyebrow">' + esc(deptPage.title) + "</p>" +
      "<h1>" + esc(deptPage.title) + " · 手术配合资料</h1>" +
      "<p>以下为该科别下的所有手术配合笔记、器械图谱、教学视频与参考资料。</p>";

    // 收集该科别下所有叶子页面
    var items = [];
    function collect(nodeId) {
      var kids = childOf[nodeId] || [];
      if (kids.length) kids.forEach(collect);
      else if (pages[nodeId] && pageMeta[nodeId]) items.push(pageMeta[nodeId]);
    }
    if (childOf[id]) childOf[id].forEach(collect);
    else {
      // 科别节点本身没有子节点？直接收
      items.push(pageMeta[id]);
    }
    items.sort(function (a, b) { return a.title.localeCompare(b.title, "zh"); });

    // 类型下拉
    var types = [];
    items.forEach(function (it) { if (types.indexOf(it.type) < 0) types.push(it.type); });
    types.sort(function (a, b) { return typeOrder.indexOf(a) - typeOrder.indexOf(b); });
    deptTypeEl.innerHTML = '<option value="">全部类型</option>' +
      types.map(function (t) { return '<option value="' + esc(t) + '">' + t + "</option>"; }).join("");

    window.__deptItems = items;
    applyDeptFilter();
  }

  function applyDeptFilter() {
    var q = deptSearchEl.value.trim().toLowerCase();
    var t = deptTypeEl.value;
    var list = window.__deptItems || [];
    if (q) list = list.filter(function (it) {
      return it.title.toLowerCase().indexOf(q) >= 0 ||
             it.desc.toLowerCase().indexOf(q) >= 0;
    });
    if (t) list = list.filter(function (it) { return it.type === t; });

    deptListEl.innerHTML = list.map(function (it, i) {
      return '<a class="subpage-card anim-in" style="animation-delay:' + (i * 50) + 'ms" href="#/p/' + it.id + '">' +
        '<div class="sp-icon">' + it.icon + "</div>" +
        '<div class="sp-body"><h4>' + esc(it.title) + "</h4>" +
        "<p>" + esc(it.desc) + "</p></div>" +
        '<div class="sp-meta">' +
          '<span class="sp-badge">' + esc(it.type) + "</span>" +
          (it.imgs ? '<span class="sp-badge">' + it.imgs + " 图</span>" : "") +
          (it.vids ? '<span class="sp-badge">' + it.vids + " 视频</span>" : "") +
        "</div>" +
        '<span class="sp-arrow">→</span>' +
        "</a>";
    }).join("");
    deptEmptyEl.hidden = list.length > 0;
    deptListEl.hidden = list.length === 0;
  }
  deptSearchEl.addEventListener("input", applyDeptFilter);
  deptTypeEl.addEventListener("change", applyDeptFilter);

  /* ====== 侧边目录（桌面文章页 + 移动端全局抽屉） ====== */
  function renderNav() {
    navEl.innerHTML = "";
    mobileNavEl.innerHTML = "";
    var frag = document.createDocumentFragment();
    tree.forEach(function (n) { frag.appendChild(renderNode(n, 0)); });
    // 侧栏底部：离线图片包入口（手动重跑/更新图片；进度文本由 startPrecache 更新）
    var pcItem = document.createElement("button");
    pcItem.type = "button";
    pcItem.id = "pcMenuItem";
    pcItem.className = "nav-leaf pc-menu-item";
    pcItem.textContent = localStorage.getItem(PRECACHE_KEY) ? "✓ 图片已离线缓存（点击更新）" : "📥 缓存全部图片（离线秒开）";
    pcItem.addEventListener("click", function () {
      localStorage.removeItem(PRECACHE_KEY);
      startPrecache(false);
    });
    frag.appendChild(pcItem);
    navEl.appendChild(frag.cloneNode(true));
    mobileNavEl.appendChild(frag);
  }
  function renderNode(node, depth) {
    if (node.children && node.children.length) {
      var wrap = document.createElement("div");
      wrap.className = "nav-group";
      var head = document.createElement("div");
      head.className = "nav-head";
      var tog = document.createElement("button");
      tog.className = "nav-toggle"; tog.type = "button";
      tog.textContent = "▶"; tog.setAttribute("aria-label", "展开或收起");
      var label;
      if (node.id && pages[node.id]) {
        label = document.createElement("a");
        label.className = "nav-head-link"; label.href = "#/p/" + node.id;
        label.dataset.pid = node.id;
      } else {
        label = document.createElement("span");
        label.className = "nav-head-title";
      }
      label.innerHTML = (node.icon ? '<span class="nav-icon">' + node.icon + "</span>" : "") + esc(node.title);
      head.appendChild(tog); head.appendChild(label);
      var kids = document.createElement("div");
      kids.className = "nav-children";
      node.children.forEach(function (c) { kids.appendChild(renderNode(c, depth + 1)); });
      tog.addEventListener("click", function (e) { e.stopPropagation(); wrap.classList.toggle("open"); });
      wrap.appendChild(head); wrap.appendChild(kids);
      return wrap;
    }
    var a = document.createElement("a");
    a.className = "nav-leaf"; a.href = "#/p/" + node.id;
    a.textContent = node.title; a.dataset.pid = node.id;
    return a;
  }

  /* ====== 文章页 ====== */
  function lazyVideos(root) {
    var vids = root.querySelectorAll("video.kb-video");
    if (!vids.length) return;
    if (!("IntersectionObserver" in window)) return; // 不支持则保持默认 preload
    vids.forEach(function (v) { v.setAttribute("preload", "none"); });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        var v = e.target;
        if (e.isIntersecting) { v.setAttribute("preload", "metadata"); io.unobserve(v); }
        else if (!v.paused) { v.pause(); }
      });
    }, { rootMargin: "600px 0px", threshold: 0.01 });
    vids.forEach(function (v) { io.observe(v); });
  }

  function showPage(id) {
    var p = pages[id];
    if (!p) { showHome(); return; }
    homeEl.hidden = true; deptDetailEl.hidden = true; pageViewEl.hidden = false;
    body.className = ""; closeNav();

    var deptId = pageRoot(id);
    var deptTitle = pages[deptId] ? pages[deptId].title : "";
    var chain = ancestorsOf(id);
    var crumb = '<a href="#/">资料目录</a>' +
      (deptId ? '<span class="sep">/</span><a href="#/d/' + deptId + '">' + esc(deptTitle) + "</a>" : "") +
      chain.filter(function (aid) { return aid !== deptId; }).map(function (aid) {
        return pages[aid] ? '<span class="sep">/</span><a href="#/p/' + aid + '">' + esc(pages[aid].title) + "</a>" : "";
      }).join("");

    var m = pageMeta[id];
    var chips = m ? [m.type].concat(m.tags).map(function (t) { return "<span>" + esc(t) + "</span>"; }).join("") +
      (m.imgs ? "<span>" + m.imgs + " 张图片</span>" : "") +
      (m.vids ? "<span>" + m.vids + " 段视频</span>" : "") : "";

    articleEl.innerHTML =
      '<div class="crumbs">' + crumb + "</div>" +
      '<header class="article-head">' +
        (m ? '<p class="eyebrow">' + esc(deptTitle) + "</p>" : "") +
        "<h1>" + esc(p.title) + "</h1>" +
        (chips ? '<div class="tag-row">' + chips + "</div>" : "") +
        '<div class="article-actions">' +
          '<button type="button" class="art-btn' + (isFav(id) ? " on" : "") + '" id="favBtn">' +
            (isFav(id) ? "⭐ 已收藏" : "☆ 收藏本篇") + "</button>" +
          '<button type="button" class="art-btn" id="copyLinkBtn">🔗 复制链接</button>' +
        "</div>" +
      "</header>" +
      '<div class="pv-body">' + p.html + "</div>" +
      (deptId ? '<a class="article-back-link" href="#/d/' + deptId + '">← 返回「' + esc(deptTitle) + "」</a>" : "");

    lazyVideos(articleEl);
    recordRecent(id);

    var favBtn = $("#favBtn", articleEl), copyBtn = $("#copyLinkBtn", articleEl);
    if (favBtn) favBtn.addEventListener("click", function () {
      var added = toggleFav(id);
      favBtn.textContent = added ? "⭐ 已收藏" : "☆ 收藏本篇";
      favBtn.classList.toggle("on", added);
      toast(added ? "已加入收藏，首页可直接打开" : "已取消收藏");
    });
    if (copyBtn) copyBtn.addEventListener("click", function () {
      copyText(location.origin + location.pathname + "#/p/" + id, function () {
        toast("链接已复制，微信发给同事吧");
      });
    });

    [navEl, mobileNavEl].forEach(function (nav) {
      Array.prototype.forEach.call(nav.querySelectorAll(".active"), function (n) { n.classList.remove("active"); });
      var cur = nav.querySelector('[data-pid="' + id + '"]');
      if (cur) cur.classList.add("active");
      chain.forEach(function (aid) {
        var el = nav.querySelector('.nav-head-link[data-pid="' + aid + '"]');
        var grp = el && el.closest(".nav-group");
        if (grp) grp.classList.add("open");
      });
      if (cur) {
        var g = cur.closest(".nav-group");
        while (g) { g.classList.add("open"); g = g.parentElement && g.parentElement.closest(".nav-group"); }
      }
    });
    window.scrollTo(0, 0);
  }

  /* ====== 导航交互 ====== */
  function openNav() { body.classList.add("nav-open"); }
  function closeNav() { body.classList.remove("nav-open"); }
  $("#menuBtn").addEventListener("click", function () {
    if (body.classList.contains("nav-open")) closeNav(); else openNav();
  });
  overlay.addEventListener("click", closeNav);
  // 移动端抽屉里点链接后自动收起
  mobileNavEl.addEventListener("click", function (e) {
    if (e.target.closest("a")) closeNav();
  });

  /* ====== 路由 ====== */
  /* 百度统计：单页应用路由 PV + 停留时长。
     实测教训（2026-12-10）：PV 路径里的中文，裸的会被百度后端按 GBK
     解码成乱码，encodeURIComponent 过的又原样显示 %XX 不解码——
     百度"访问路径"列天生显示不了中文，任何编码都救不了。
     定案（2026-12-12）：PV 路径一律纯 ASCII：/note/<页面id>、/dir/<目录id>、/。
     页面中文名不在受访页面看，走 _trackEvent：事件类别/动作的中文显示可靠，
     停留秒数在路由切换和离开页面时自己结算，作为事件 value 传给百度，
     事件分析里按"动作"分组、看"平均值"即可排序。
     本地/非 https 环境一律不上报，避免测试污染正式数据。 */
  var TRACK_OK = location.protocol === "https:";
  var dwellTitle = "", dwellStart = 0;
  function sendDwell() {
    if (!dwellTitle || !dwellStart || !window._hmt || !TRACK_OK) return;
    var sec = Math.round((Date.now() - dwellStart) / 1000);
    var t = dwellTitle;
    dwellTitle = "";
    if (sec >= 5) window._hmt.push(["_trackEvent", "阅读时长", t, "", sec]);
  }
  function trackPv(prefix, title, push) {
    sendDwell();
    if (title) document.title = title + " - " + (meta.title || "小安知识库");
    dwellTitle = title || "";
    dwellStart = Date.now();
    if (push && window._hmt && TRACK_OK) {
      window._hmt.push(["_trackPageview", prefix]);
    }
  }
  // 离开页面（关标签/切后台杀进程）时结算最后一页的停留
  window.addEventListener("pagehide", sendDwell);
  var seenRoute = false;
  function route() {
    var h = location.hash || "";
    var push = seenRoute;
    seenRoute = true;
    var pm = h.match(/^#\/p\/([^/]+)$/);
    if (pm && pages[pm[1]]) {
      showPage(pm[1]);
      trackPv("/note/" + pm[1], pages[pm[1]].title, push);
      return;
    }
    var dm = h.match(/^#\/d\/([^/]+)$/);
    if (dm && pages[dm[1]]) {
      renderDept(dm[1]);
      trackPv("/dir/" + dm[1], pages[dm[1]].title, push);
      return;
    }
    renderHome();
    trackPv("/", "资料目录", push);
  }
  window.addEventListener("hashchange", route);

  /* ====== 启动 ====== */
  if (meta.title) { document.title = meta.title; $("#brandTitle").textContent = meta.title; }
  renderNav();
  route();

  /* ====== 全局搜索（纯前端，title+text 包含匹配，即输即搜） ====== */
  var searchOverlay = $("#searchOverlay"), searchInput = $("#globalSearch"),
      searchResults = $("#searchResults"), searchTimer = null;

  function openSearch() {
    searchOverlay.hidden = false;
    body.style.overflow = "hidden";
    setTimeout(function () { searchInput.focus(); }, 30);
    doSearch(searchInput.value);
  }
  function closeSearch() {
    searchOverlay.hidden = true;
    body.style.overflow = "";
  }
  function doSearch(raw) {
    var q = String(raw || "").trim().toLowerCase();
    if (!q) {
      searchResults.innerHTML = '<div class="search-empty">输入关键词，全库搜索 ' +
        Object.keys(pages).length + ' 篇笔记（标题、器械、要点、注意事项…）</div>';
      return;
    }
    var hits = [];
    Object.keys(pages).forEach(function (id) {
      var p = pages[id];
      var t = String(p.title || "").toLowerCase();
      var text = String(p.text || "").toLowerCase();
      var score = 0;
      if (t.indexOf(q) >= 0) score += 5;
      var cnt = 0, i = text.indexOf(q);
      while (i >= 0 && cnt < 3) { cnt++; i = text.indexOf(q, i + q.length); }
      score += cnt;
      if (score) hits.push({ id: id, p: p, score: score });
    });
    hits.sort(function (a, b) {
      return b.score - a.score || String(a.p.title).length - String(b.p.title).length;
    });
    if (!hits.length) {
      searchResults.innerHTML = '<div class="search-empty">没有找到相关内容，换个关键词试试。</div>';
      return;
    }
    var html = hits.slice(0, 20).map(function (h) {
      var p = h.p, t = String(p.title || ""), text = String(p.text || "");
      var deptId = pageRoot(h.id);
      var deptTitle = pages[deptId] ? pages[deptId].title : "";
      var tLower = t.toLowerCase(), tIdx = tLower.indexOf(q);
      var titleHtml = tIdx >= 0
        ? esc(t.slice(0, tIdx)) + "<mark>" + esc(t.slice(tIdx, tIdx + q.length)) + "</mark>" + esc(t.slice(tIdx + q.length))
        : esc(t);
      var snip = "";
      var idx = text.indexOf(q);
      if (idx >= 0) {
        var start = Math.max(0, idx - 24);
        snip = "…" + esc(text.slice(start, idx)) + "<mark>" + esc(text.slice(idx, idx + q.length)) + "</mark>" +
               esc(text.slice(idx + q.length, idx + q.length + 56)) + "…";
      }
      return '<div class="search-hit" data-pid="' + h.id + '" tabindex="0">' +
        '<div class="hit-crumb">' + esc(deptTitle) + '</div>' +
        '<div class="hit-title">' + titleHtml + '</div>' +
        (snip ? '<div class="hit-snip">' + snip + '</div>' : '') +
        '</div>';
    }).join("");
    if (hits.length > 20) {
      html += '<div class="search-empty">共 ' + hits.length + ' 条命中，仅显示前 20 条，请细化关键词。</div>';
    }
    searchResults.innerHTML = html;
  }

  $("#searchBtn").addEventListener("click", openSearch);
  $("#searchClose").addEventListener("click", closeSearch);
  searchOverlay.addEventListener("click", function (e) {
    if (e.target === searchOverlay) closeSearch();
  });
  searchInput.addEventListener("input", function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { doSearch(searchInput.value); }, 160);
  });
  searchResults.addEventListener("click", function (e) {
    var hit = e.target.closest(".search-hit");
    if (!hit) return;
    closeSearch();
    location.hash = "#/p/" + hit.getAttribute("data-pid");
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !searchOverlay.hidden) closeSearch();
    if (e.key === "Escape" && !lightbox.hidden) closeLightbox();
  });

  /* ====== 轻提示 + 复制（分享给同事用） ====== */
  function toast(msg) {
    var t = document.createElement("div");
    t.className = "kb-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.classList.add("show"); }, 10);
    setTimeout(function () {
      t.classList.remove("show");
      setTimeout(function () { t.remove(); }, 300);
    }, 1700);
  }
  function copyText(text, done) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) { /* iOS 必需 */ }
      try { document.execCommand("copy"); done(); }
      catch (e) { toast("复制失败，请长按地址栏手动复制"); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else fallback();
  }

  /* ====== 图片点击放大（器械图谱看细节）
     交互：双指捏合缩放 / 双击在指位置放大或还原 / 放大后单指拖动平移 /
     桌面滚轮以光标为锚缩放；点背景或 ✕ 关闭，1x 点图延迟一点关闭以让位双击。
     加载策略：先用列表页已缓存的 w800 秒开，后台预载原图，到了再无缝换图——
     弱网下放大不再等十几秒。 */
  var lightbox = document.createElement("div");
  lightbox.className = "lightbox";
  lightbox.hidden = true;
  lightbox.innerHTML = '<img alt="图片放大预览" draggable="false" /><button type="button" class="lb-close" aria-label="关闭">✕</button><div class="lb-note" hidden>原图加载中…</div>';
  document.body.appendChild(lightbox);
  var lbImg = lightbox.querySelector("img");
  var lbNote = lightbox.querySelector(".lb-note");
  var lbScale = 1, lbX = 0, lbY = 0, lbCloseTimer = 0, lbToken = 0;
  function lbApply() {
    lbImg.style.transform = "translate(" + lbX + "px," + lbY + "px) scale(" + lbScale + ")";
    lightbox.classList.toggle("lb-zoomed", lbScale > 1);
  }
  function lbReset() { lbScale = 1; lbX = 0; lbY = 0; lbApply(); }
  function lbClamp() {
    var mx = Math.max(0, (lbImg.offsetWidth * (lbScale - 1)) / 2);
    var my = Math.max(0, (lbImg.offsetHeight * (lbScale - 1)) / 2);
    lbX = Math.max(-mx, Math.min(mx, lbX));
    lbY = Math.max(-my, Math.min(my, lbY));
  }
  // 以 (ax,ay) 为锚缩放：让图片上被指的那个点保持不动
  function lbZoomAt(ax, ay, factor) {
    var s0 = lbScale;
    var s1 = Math.max(1, Math.min(4, s0 * factor));
    if (s1 === s0) return;
    var r = lbImg.getBoundingClientRect();
    var cx0 = r.left + r.width / 2 - lbX;
    var cy0 = r.top + r.height / 2 - lbY;
    var px = (ax - cx0 - lbX) / s0, py = (ay - cy0 - lbY) / s0;
    lbScale = s1;
    lbX = ax - cx0 - px * s1;
    lbY = ay - cy0 - py * s1;
    if (s1 === 1) { lbX = 0; lbY = 0; }
    lbClamp(); lbApply();
  }
  articleEl.addEventListener("click", function (e) {
    var img = e.target.closest(".pv-body img");
    if (!img) return;
    // 两段式加载：先显示列表页已缓存的 currentSrc（w800，秒开），
    // 再后台预载 src 原图，加载完无缝替换——弱网点放大不再卡住。
    // 原图与 w800 同比例，且都顶满 max 约束，布局尺寸一致，替换不跳位。
    var disp = img.currentSrc || img.src || "";
    var full = img.getAttribute("src") || disp;
    var tk = ++lbToken;
    lbImg.src = disp;
    lbReset();
    lightbox.hidden = false;
    body.style.overflow = "hidden";
    if (full && full !== disp) {
      lbNote.hidden = false;
      var pre = new Image();
      pre.onload = function () {
        if (tk !== lbToken || lightbox.hidden) return;
        lbNote.hidden = true;
        lbImg.src = full;
      };
      pre.onerror = function () { if (tk === lbToken) lbNote.hidden = true; };
      pre.src = full;
    } else {
      lbNote.hidden = true;
    }
  });
  function closeLightbox() {
    if (lightbox.hidden) return;
    if (lbCloseTimer) { clearTimeout(lbCloseTimer); lbCloseTimer = 0; }
    lbToken++; // 作废在途的原图预载
    lbNote.hidden = true;
    lightbox.hidden = true;
    lbImg.src = "";
    lbReset();
    body.style.overflow = "";
  }
  lightbox.addEventListener("dragstart", function (e) { e.preventDefault(); });

  // 指针事件：捏合缩放 + 拖动平移 + 双击
  var lbPts = new Map(), lbPinch = null, lbMoved = false, lbDown = null, lbLastTap = 0, lbSuppressClick = false;
  lightbox.addEventListener("pointerdown", function (e) {
    if (lightbox.hidden) return;
    lbPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { lightbox.setPointerCapture(e.pointerId); } catch (_) {}
    lbMoved = false;
    lbDown = { x: e.clientX, y: e.clientY };
    if (lbPts.size === 2) {
      var a = Array.from(lbPts.values());
      lbPinch = { d0: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1 };
    }
  });
  lightbox.addEventListener("pointermove", function (e) {
    if (!lbPts.has(e.pointerId)) return;
    var prev = lbPts.get(e.pointerId);
    lbPts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (lbDown && Math.hypot(e.clientX - lbDown.x, e.clientY - lbDown.y) > 8) lbMoved = true;
    if (lbPts.size === 2 && lbPinch) {
      var a = Array.from(lbPts.values());
      var d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
      var s1 = Math.max(1, Math.min(4, lbScale * d / lbPinch.d0));
      var mid = { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 };
      lbZoomAt(mid.x, mid.y, s1 / lbScale);
    } else if (lbPts.size === 1 && lbScale > 1) {
      lbX += e.clientX - prev.x;
      lbY += e.clientY - prev.y;
      lbClamp(); lbApply();
    }
  });
  function lbUp(e) {
    if (!lbPts.has(e.pointerId)) return;
    lbPts.delete(e.pointerId);
    if (lbPts.size < 2) lbPinch = null;
    if (!lbMoved && e.target === lbImg) {
      var now = Date.now();
      if (now - lbLastTap < 300) {
        // 双击：指位置放大 / 还原
        lbZoomAt(e.clientX, e.clientY, lbScale > 1 ? 1 / 2 : 2);
        lbLastTap = 0;
        lbSuppressClick = true;
        if (lbCloseTimer) { clearTimeout(lbCloseTimer); lbCloseTimer = 0; }
      } else {
        lbLastTap = now;
      }
    }
  }
  lightbox.addEventListener("pointerup", lbUp);
  lightbox.addEventListener("pointercancel", lbUp);
  lightbox.addEventListener("wheel", function (e) {
    if (lightbox.hidden) return;
    e.preventDefault();
    lbZoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { passive: false });
  lightbox.addEventListener("click", function (e) {
    if (lbSuppressClick) { lbSuppressClick = false; return; }
    if (lbMoved) return;
    if (e.target === lbImg && lbScale > 1) return; // 放大态点图不关闭
    if (e.target === lbImg && lbScale === 1) {
      // 1x 点图：延迟关闭，给双击缩放留窗口
      if (lbCloseTimer) return;
      lbCloseTimer = setTimeout(closeLightbox, 280);
      return;
    }
    closeLightbox();
  });

  /* ====== 返回顶部（长笔记滚动后出现） ====== */
  var backTop = document.createElement("button");
  backTop.type = "button";
  backTop.className = "back-top";
  backTop.setAttribute("aria-label", "返回顶部");
  backTop.textContent = "↑";
  document.body.appendChild(backTop);
  backTop.addEventListener("click", function () {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  window.addEventListener("scroll", function () {
    backTop.classList.toggle("show", window.scrollY > 600);
  }, { passive: true });

  /* ====== PWA：离线缓存 + 添加主屏提示 ====== */
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(function () { /* 忽略 */ });
  }

  var deferredPrompt = null;
  var A2HS_KEY = "kb_a2hs_dismissed";
  var A2HS_SHOWN_KEY = "kb_a2hs_shown";
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var inStandalone = window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;

  function buildBanner(html) {
    var banner = document.createElement("div");
    banner.className = "a2hs-banner";
    banner.innerHTML =
      '<div class="a2hs-text">' + html + "</div>" +
      '<button type="button" class="a2hs-btn" id="a2hsInstall">知道了</button>' +
      '<button type="button" class="a2hs-close" id="a2hsClose" aria-label="关闭">×</button>';
    document.body.appendChild(banner);
    var installBtn = banner.querySelector("#a2hsInstall");
    var closeBtn = banner.querySelector("#a2hsClose");
    installBtn.addEventListener("click", function () {
      localStorage.setItem(A2HS_KEY, "1");
      banner.remove();
    });
    closeBtn.addEventListener("click", function () {
      localStorage.setItem(A2HS_KEY, "1");
      banner.remove();
    });
    return { banner: banner, installBtn: installBtn };
  }

  function showIOSGuide() {
    if (inStandalone) return;
    if (localStorage.getItem(A2HS_KEY)) return;
    var html =
      "<strong>装到手机，随时查</strong>" +
      "<span>① 点下方「分享」按钮 → ② 选「添加到主屏幕」<br />之后像 App 一样全屏打开，无需网络也能看</span>";
    var r = buildBanner(html);
    r.banner.querySelector(".a2hs-btn").textContent = "好";
  }

  function maybeShowA2HS() {
    if (inStandalone) return;
    if (localStorage.getItem(A2HS_KEY)) return;
    if (!deferredPrompt) return;
    if (localStorage.getItem(A2HS_SHOWN_KEY)) return;
    localStorage.setItem(A2HS_SHOWN_KEY, "1");
    var r = buildBanner(
      "<strong>装到手机，随时查</strong>" +
      "<span>添加到主屏幕后，像 App 一样全屏打开</span>"
    );
    r.installBtn.textContent = "添加";
    r.installBtn.addEventListener("click", function () {
      deferredPrompt.prompt();
    });
  }
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredPrompt = e;
    maybeShowA2HS();
  });
  // iOS Safari 不支持 beforeinstallprompt，用首次访问提示手动添加
  if (isIOS && !inStandalone && !localStorage.getItem(A2HS_KEY)) {
    window.addEventListener("load", function () {
      setTimeout(showIOSGuide, 1200);
    });
  }

  /* ====== 离线图片包：首次进站后台预热全站手机版图片（约 6.6MB），此后每个模块秒开 ======
     - 提前缓存的是列表页实际显示的 w800 缩略版（picture srcset），原图不进包（点放大按需加载）
     - SW 端 4 路并发下载并缓存；已缓存的自动跳过，中断重进可续跑
     - 完成后记 localStorage，不再自动跑；侧栏菜单可手动重跑（更新图片用） */
  var pcToast = document.createElement("div");
  pcToast.className = "pc-toast";
  pcToast.hidden = true;
  document.body.appendChild(pcToast);
  function pcSay(t) { pcToast.hidden = !t; pcToast.textContent = t || ""; }

  function collectPhoneImages() {
    var seen = {}, out = [];
    Object.keys(pages).forEach(function (id) {
      var html = (pages[id] && pages[id].html) || "";
      var re = /srcset=["']([^"']+\-w800\.jpg)["']/g, m;
      while ((m = re.exec(html))) {
        if (!seen[m[1]]) { seen[m[1]] = 1; out.push(m[1]); }
      }
    });
    return out;
  }

  var pcRunning = false;
  function startPrecache(auto) {
    if (pcRunning) return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      var urls = collectPhoneImages();
      if (!urls.length) return;
      // 相对路径转绝对（SW fetch 需要）
      urls = urls.map(function (u) { return new URL(u, location.href).href; });
      pcRunning = true;
      var navItem = document.getElementById("pcMenuItem");
      function setNav(t) { if (navItem) navItem.textContent = t; }
      navigator.serviceWorker.addEventListener("message", function onMsg(ev) {
        var d = ev.data || {};
        if (d.type !== "precache-progress") return;
        if (d.total === 0) {
          pcRunning = false;
          localStorage.setItem(PRECACHE_KEY, String(Date.now()));
          pcSay("图片已全部缓存，下次秒开 ✓");
          setNav("✓ 图片已离线缓存");
          setTimeout(pcSay, 2500);
          navigator.serviceWorker.removeEventListener("message", onMsg);
          return;
        }
        pcSay("正在缓存图片（离线秒开用）" + d.done + "/" + d.total + "…");
        setNav("缓存中 " + d.done + "/" + d.total + "…");
        if (d.done >= d.total) {
          pcRunning = false;
          localStorage.setItem(PRECACHE_KEY, String(Date.now()));
          pcSay("全站图片缓存完成，以后进哪个模块都秒开 ✓");
          setNav("✓ 图片已离线缓存");
          setTimeout(pcSay, 3000);
          navigator.serviceWorker.removeEventListener("message", onMsg);
        }
      });
      reg.active.postMessage({ type: "precache-images", urls: urls });
    }).catch(function () {});
  }

  // 首次访问：加载完 2.5s 自动开始（弱网也不挡浏览，全程后台）
  window.addEventListener("load", function () {
    setTimeout(function () {
      if (!localStorage.getItem(PRECACHE_KEY)) startPrecache(true);
    }, 2500);
  });
})();
