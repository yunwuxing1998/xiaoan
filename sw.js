/* Service Worker — 小安知识库
 * 策略：
 *  - 核心文件（index/styles/app/manifest/icon）安装时预缓存
 *  - data.js 采用「缓存秒开、后台静默更新」(stale-while-revalidate)：重复访问不再等
 *    551KB+ 的网络下载；代价是内容更新晚一次访问生效，升版本号即强制刷新
 *  - app.js/styles.css 仍「网络优先」：脚本/样式更新即时生效
 *  - 图片/视频等媒体采用「缓存优先、网络回源」：加速重复访问，首次访问时顺手缓存
 * 版本号：内容/脚本更新时把 KB_VERSION 递增，即可让所有手机强制换用新缓存。
 */
const KB_VERSION = "kb-v38";
const CACHE = KB_VERSION;
const CORE = ["./", "./index.html", "./styles.css", "./app.js", "./data.js",
              "./manifest.json", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(CORE); })
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("message", function (e) {
  if (!e.data || e.data.type !== "precache-images") return;
  var urls = e.data.urls || [];
  var client = e.source;
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      // 先滤掉已缓存的，断点续跑
      return Promise.all(urls.map(function (u) {
        return c.match(u).then(function (hit) { return hit ? null : u; });
      })).then(function (todo) {
        todo = todo.filter(Boolean);
        var done = 0, total = todo.length;
        function report() {
          if (client) client.postMessage({ type: "precache-progress", done: done, total: total });
        }
        report();
        var i = 0;
        function worker() {
          if (i >= total) return;
          var url = todo[i++];
          fetch(url).then(function (res) {
            if (res && res.status === 200) c.put(url, res);
          }).catch(function () {}).then(function () {
            done++; report();
            worker();
          });
        }
        // 4 路并发队列，弱网也稳
        for (var k = 0; k < Math.min(4, total); k++) worker();
      });
    })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;

  var isData = /\/data\.js$/.test(url.pathname);
  var isCore = /(\/index\.html|\/|\.html|\.js|\.css|\.json|\.png|\.svg)$/i.test(url.pathname) ||
                url.pathname.endsWith("/");
  var isMedia = url.pathname.indexOf("assets/") !== -1 &&
                /\.(mp4|webm|jpg|jpeg|png|gif|svg|webp)$/i.test(url.pathname);

  // data.js：缓存秒开 + 后台静默更新（stale-while-revalidate）。
  // 全站最大的首屏文件，缓存命中即零等待；网络结果顺手回写缓存供下次用。
  if (isData) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        var fetched = fetch(req, { cache: "no-cache" }).then(function (res) {
          if (res && res.status === 200) {
            var clone = res.clone();
            caches.open(CACHE).then(function (c) { c.put(req, clone); });
          }
          return res;
        }).catch(function () { return hit; });
        return hit || fetched;
      })
    );
    return;
  }

  // 其余核心文件（HTML/JS/CSS/JSON/图标）一律「网络优先」，保证脚本/样式更新即时生效；
  // 离线时回退缓存。媒体（视频/图片）仍为「缓存优先」，加速重复访问。
  // 用 cache:'no-cache' 强制每次都向服务器校验，绝不使用浏览器本地的过期副本。
  if (isCore && !isMedia) {
    e.respondWith(
      fetch(req, { cache: "no-cache" }).then(function (res) {
        if (res && res.status === 200) {
          var clone = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, clone); });
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || caches.match("./index.html");
        });
      })
    );
    return;
  }

  // 媒体（视频/图片）：缓存优先，命中直接返回，否则网络拉取并缓存
  e.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var clone = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, clone); });
        }
        return res;
      }).catch(function () {
        if (req.mode === "navigate") return caches.match("./index.html");
        return new Response("", { status: 503 });
      });
    })
  );
});
