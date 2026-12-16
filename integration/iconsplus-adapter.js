/**
 * icons+ 调用侧适配文件
 * ------------------------------------------------------------------
 * 作用：调用方前端只写网址或一级域名，由本文件拼出 icons+ 的完整调用链接。
 *      不适配的调用方仍可手动拼明文长 URL，两者完全兼容。
 *
 * 使用三步：
 *   1. 在调用方后台「icons+ 适配栏」配置：域名(base)、前缀路径(apiPath)、token
 *   2. 把配置注入到前端（三种方式任选，见 README.md）
 *   3. 业务代码：IconPlus.icon('https://www.bilibili.com/video/xx') → 完整 URL
 *
 * 1.1.0 新增：
 *   - icon() 自动从完整网址提取一级域名（eTLD+1），调用方只需一个输入框
 *   - resolveAsync() / warm()：拉取签名直链并缓存到 localStorage，
 *     之后 <img> 直连 CDN 一跳命中，消除「302 两跳 → 空白跳一下」
 *   - diagnose()：真实跑一次调用并返回诊断（token 归属用户名、来源域名/IP、白名单命中、该加哪条）
 *
 * 1.1.1 新增：
 *   - markProvided()：调用方「图标来源 = icons+」时，把图标地址字段留空隐藏并
 *     显示置灰提示「已由icons+提供图标」；返回 restore() 供切回自定义时还原
 *
 * 1.2.15 新增：
 *   - startConnect() / finishConnect()：外部项目用「icons+ 账号登录」自动获取只读 Token，
 *     Token 经回调地址 # 片段回传，免手填；state 自动校验。
 *
 * 1.2.0 变更：
 *   - 调用参数从「一级域名 eTLD+1」升级为「完整主机名（去 www）」，
 *     服务端支持二级域名匹配：mail.qq.com 优先匹配 mail.qq.com，其次 qq.com，
 *     都未命中再找与 mail 最近似的图标，最后落兜底图
 *   - 本地直链缓存键同步改为完整主机名（一级域名的键不变，旧缓存仍有效）
 *   - extractHost() 新增导出（完整主机名）；extractDomain() 保留兼容
 *
 * 依赖：无。ES5 语法，UMD 包装，浏览器 / CommonJS / ESM 均可。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.IconPlus = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var _cfg = {
    base: '',                 // icons+ 服务域名，如 https://icons.325hub.top（不带尾斜杠）
    apiPath: '/api/icon',     // 前缀路径，默认 /api/icon；改部署路径时只改这里
    token: '',                // 调用 Token（只读取自调用方后台配置）
    urlParam: 'url',          // 域名参数名，一般不用改
    tokenParam: 'token',      // token 参数名，一般不用改
    format: '',               // 可选：优先格式（如 svg），找不到该格式时自动回退其他格式
    formatParam: 'format',    // 优先格式参数名，一般不用改
    fallback: '',             // 可选：识别失败时的兜底图 URL（留空则用 icons+ 官方兜底）
    cacheEnabled: true,       // 是否缓存签名直链到 localStorage（消除闪烁的关键）
    cacheTtl: 6 * 3600 * 1000,// 缓存有效期；改了域名默认图标后可清缓存或等过期
    autoResolve: true,        // applyTo() 是否自动异步预热直链
    placeholder: ''           // 可选：加载中的占位图 data URI；留空用内置灰色圆
  };

  // 与服务端 iconResolver.parseTarget 保持一致的常见二级后缀
  var SECOND_LEVEL_SUFFIXES = {
    'co.uk': 1, 'org.uk': 1, 'ac.uk': 1, 'gov.uk': 1, 'me.uk': 1,
    'com.cn': 1, 'net.cn': 1, 'org.cn': 1, 'gov.cn': 1, 'edu.cn': 1, 'ac.cn': 1,
    'com.au': 1, 'net.au': 1, 'org.au': 1, 'edu.au': 1, 'co.nz': 1, 'co.jp': 1, 'ne.jp': 1, 'or.jp': 1,
    'co.kr': 1, 'com.br': 1, 'com.mx': 1, 'com.ar': 1, 'co.in': 1, 'com.sg': 1, 'com.hk': 1, 'com.tw': 1,
    'co.za': 1, 'com.tr': 1, 'com.ua': 1, 'com.pl': 1, 'co.il': 1, 'com.sa': 1, 'co.id': 1, 'com.vn': 1,
    'github.io': 1, 'gitlab.io': 1, 'pages.dev': 1, 'vercel.app': 1, 'netlify.app': 1,
    'blogspot.com': 1, 'wordpress.com': 1, 'weebly.com': 1, 'wixsite.com': 1
  };

  var _memCache = {}; // localStorage 不可用时的内存兜底

  // 「图标来源 = icons+」时展示的置灰提示词，调用方可改
  var PROVIDED_HINT = '已由icons+提供图标';

  function trimSlash(s) { return String(s || '').replace(/\/+$/, ''); }

  /** 注入配置。可传完整对象或只传要改的字段（增量合并）。 */
  function configure(opts) {
    if (!opts || typeof opts !== 'object') return api;
    for (var k in opts) {
      if (Object.prototype.hasOwnProperty.call(opts, k) && Object.prototype.hasOwnProperty.call(_cfg, k)) {
        _cfg[k] = opts[k];
      }
    }
    _cfg.base = trimSlash(_cfg.base);
    // 调用方只填一个 URL 即可：若 base 自带 /api/... 路径，且未显式指定 apiPath，自动拆出来
    if (!opts.apiPath) {
      var m = String(_cfg.base).match(/^(https?:\/\/[^/]+)(\/api\/[^?]*)\/?$/i);
      if (m) { _cfg.base = m[1]; _cfg.apiPath = m[2].replace(/\/+$/, ''); }
    }
    if (_cfg.apiPath && _cfg.apiPath.charAt(0) !== '/') _cfg.apiPath = '/' + _cfg.apiPath;
    return api;
  }

  /** 从 <meta name="iconsplus-config" content='{"base":"...","token":"..."}'> 读取配置 */
  function configureFromMeta() {
    if (typeof document === 'undefined') return api;
    var el = document.querySelector('meta[name="iconsplus-config"]');
    if (el && el.getAttribute('content')) {
      try { configure(JSON.parse(el.getAttribute('content'))); } catch (e) { /* 忽略坏配置 */ }
    }
    return api;
  }

  /** 从全局变量读取配置（SSR 注入场景） */
  function configureFromGlobal(globalName) {
    var g = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : {});
    var cfg = g[globalName || 'ICONSPLUS_CONFIG'];
    if (cfg && typeof cfg === 'object') configure(cfg);
    return api;
  }

  function ready() { return !!(_cfg.base && _cfg.token); }

  /** 从任意字符串（完整网址 / 裸域名 / 带路径 / host:port）提取一级域名 eTLD+1。
   *  与 icons+ 服务端 parseTarget 同规则；IP / 异常输入原样返回。
   *  1.2.0 起内部调用已改用 extractHost（完整主机名），本方法保留导出兼容。 */
  function extractDomain(input) {
    var s = String(input || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    var host = '';
    try {
      host = new URL(s).hostname.toLowerCase();
    } catch (e) {
      var m = s.match(/^[a-z]+:\/\/([^/?#]+)/i);
      host = m ? m[1].split(':')[0].toLowerCase() : s.toLowerCase();
    }
    host = host.replace(/^www\./, '').replace(/^\[|\]$/g, '');
    if (!host || host.indexOf('*') !== -1) return host;
    if (/^\d+(\.\d+){3}$/.test(host)) return host; // IP 原样
    var parts = host.split('.');
    if (parts.length < 2) return host;
    if (parts.length >= 3 && SECOND_LEVEL_SUFFIXES[parts.slice(-2).join('.')]) {
      return parts.slice(-3).join('.');
    }
    return parts.slice(-2).join('.');
  }

  /** 提取完整主机名（去 www，保留二级前缀）：https://mail.qq.com/ → mail.qq.com。
   *  服务端按完整主机名做二级域名匹配；一级域名输入返回值与 extractDomain 相同。 */
  function extractHost(input) {
    var s = String(input || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    var host = '';
    try {
      host = new URL(s).hostname.toLowerCase();
    } catch (e) {
      var m = s.match(/^[a-z]+:\/\/([^/?#]+)/i);
      host = m ? m[1].split(':')[0].toLowerCase() : s.toLowerCase();
    }
    return host.replace(/^www\./, '').replace(/^\[|\]$/g, '');
  }

  function buildApiUrl(domain, mode) {
    var q = [];
    q.push(encodeURIComponent(_cfg.urlParam) + '=' + encodeURIComponent(domain));
    q.push(encodeURIComponent(_cfg.tokenParam) + '=' + encodeURIComponent(_cfg.token));
    if (_cfg.format) q.push(encodeURIComponent(_cfg.formatParam) + '=' + encodeURIComponent(String(_cfg.format).replace(/^\./, '')));
    if (mode) q.push('mode=' + encodeURIComponent(mode));
    return _cfg.base + _cfg.apiPath + '?' + q.join('&');
  }

  function tokenHash() {
    var t = _cfg.token || '';
    var h = 0, i;
    for (i = 0; i < t.length; i++) { h = ((h << 5) - h + t.charCodeAt(i)) | 0; }
    return String(h);
  }

  function cacheKey(domain) {
    return 'iconsplus:direct:' + tokenHash() + ':' + (String(_cfg.format || '').toLowerCase()) + ':' + domain;
  }

  function cacheGet(domain) {
    if (!_cfg.cacheEnabled || !domain) return '';
    var key = cacheKey(domain), raw = null;
    try { raw = window.localStorage.getItem(key); } catch (e) { raw = _memCache[key] || null; }
    if (!raw) return '';
    try {
      var item = JSON.parse(raw);
      if (!item || !item.url || (Date.now() - item.at) > _cfg.cacheTtl) {
        cacheDel(domain); return '';
      }
      return item.url;
    } catch (e) { return ''; }
  }

  function cacheSet(domain, url) {
    if (!_cfg.cacheEnabled || !domain || !url) return;
    var key = cacheKey(domain);
    var raw = JSON.stringify({ url: url, at: Date.now() });
    try { window.localStorage.setItem(key, raw); } catch (e) { _memCache[key] = raw; }
  }

  function cacheDel(domain) {
    var key = cacheKey(domain);
    try { window.localStorage.removeItem(key); } catch (e) { delete _memCache[key]; }
  }

  function absUrl(u) {
    if (!u) return '';
    if (/^https?:\/\//i.test(u) || /^data:/i.test(u)) return u;
    return _cfg.base + (u.charAt(0) === '/' ? u : '/' + u);
  }

  /** 通用请求：fetch 优先，XMLHttpRequest 兜底；403 也能读到 JSON body */
  function requestJson(url, cb) {
    var done = false;
    function finish(obj) { if (!done) { done = true; cb && cb(obj || null); } }
    if (typeof fetch === 'function') {
      try {
        fetch(url, { credentials: 'omit', cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(finish)
          .catch(function () { finish(null); });
        return;
      } catch (e) { /* 落到 XHR */ }
    }
    if (typeof XMLHttpRequest === 'undefined') { finish(null); return; }
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState === 4) {
          try { finish(JSON.parse(xhr.responseText)); } catch (e) { finish(null); }
        }
      };
      xhr.onerror = function () { finish(null); };
      xhr.send();
    } catch (e) { finish(null); }
  }

  /** 核心：网址/域名 → 完整调用 URL（同步）。
   *  传完整主机名（保留二级前缀，如 mail.qq.com），服务端做二级域名匹配；
   *  命中本地签名直链缓存时直接返回直链（一跳、不闪）；未命中返回 /api/icon 链接。 */
  function icon(domainOrUrl) {
    var d = extractHost(domainOrUrl);
    if (!d || !ready()) return '';
    var cached = cacheGet(d);
    if (cached) return absUrl(cached);
    return buildApiUrl(d, '');
  }

  /** 异步解析签名直链，写入本地缓存，回调可直接放进 <img src> 的稳定 URL。
   *  force=true 强制回源刷新（在后台改了域名图标后用）。 */
  function resolveAsync(domainOrUrl, cb, force) {
    var d = extractHost(domainOrUrl);
    if (!d || !ready()) { cb && cb(''); return api; }
    if (!force) {
      var cached = cacheGet(d);
      if (cached) { cb && cb(absUrl(cached)); return api; }
    }
    requestJson(buildApiUrl(d, 'json'), function (data) {
      if (data && data.ok && data.url) {
        cacheSet(d, data.url);
        cb && cb(absUrl(data.url));
      } else {
        cb && cb('');
      }
    });
    return api;
  }

  /** 批量预热常用域名，避免首屏空白 */
  function warm(domains, cb) {
    var list = domains || [], left = list.length, done = 0;
    if (!left) { cb && cb(0); return api; }
    for (var i = 0; i < list.length; i++) {
      (function (d) {
        resolveAsync(d, function () { done++; if (done >= left) cb && cb(done); });
      })(list[i]);
    }
    return api;
  }

  /** 真实跑一次调用并返回诊断对象（token 用户名 / 来源域名或 IP / 白名单 / 建议） */
  function diagnose(domainOrUrl, cb) {
    var d = extractHost(domainOrUrl || 'bilibili.com');
    if (!ready()) { cb && cb(null); return api; }
    requestJson(buildApiUrl(d, 'diagnose'), function (data) { cb && cb(data); });
    return api;
  }

  /** 清缓存：不传域名则清空全部；改了域名默认图标后可调本方法 */
  function clearCache(domain) {
    if (!domain) {
      var prefix = 'iconsplus:direct:' + tokenHash() + ':';
      try {
        var keys = [];
        for (var i = 0; i < window.localStorage.length; i++) {
          var k = window.localStorage.key(i);
          if (k && k.indexOf(prefix) === 0) keys.push(k);
        }
        for (var j = 0; j < keys.length; j++) window.localStorage.removeItem(keys[j]);
      } catch (e) { _memCache = {}; }
    } else {
      cacheDel(extractHost(domain));
    }
    return api;
  }

  function defaultPlaceholder() {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">' +
      '<circle cx="24" cy="24" r="20" fill="#eef0f3"/>' +
      '<circle cx="24" cy="24" r="7" fill="#d5d9df"/></svg>';
    if (typeof encodeURIComponent === 'function') return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return '';
  }

  function setSrc(node, url) {
    if (!url) return;
    if (_cfg.fadeIn && node.style) {
      node.style.transition = 'opacity .18s ease';
      node.style.opacity = '0';
      node.onload = function () { node.style.opacity = '1'; };
      node.onerror = function () { node.style.opacity = '1'; };
    }
    node.setAttribute('src', url);
  }

  /** 生成 <img> 标签字符串（适合服务端渲染 / 模板拼接）。
   *  src 用占位图，真正的图标由随后的 applyTo() / applyToAsync() 填充。 */
  function img(domainOrUrl, attrs) {
    var d = extractHost(domainOrUrl);
    var a = attrs || {};
    var parts = [];
    var cached = cacheGet(d);
    parts.push('src="' + (cached ? absUrl(cached) : (_cfg.placeholder || defaultPlaceholder())) + '"');
    parts.push('data-icon-domain="' + String(d).replace(/"/g, '&quot;') + '"');
    for (var k in a) {
      if (Object.prototype.hasOwnProperty.call(a, k) && k !== 'src' && k !== 'data-icon-domain') {
        parts.push(k + '="' + String(a[k]).replace(/"/g, '&quot;') + '"');
      }
    }
    return '<img ' + parts.join(' ') + ' />';
  }

  /** 给已有 <img data-icon-domain="..."> 批量填充 src（无框架场景）。
   *  缓存命中直接填；未命中先占位再异步预热，消除空白跳动。 */
  function applyTo(selector) {
    if (typeof document === 'undefined') return 0;
    var nodes = document.querySelectorAll(selector || '[data-icon-domain]');
    var n = 0;
    for (var i = 0; i < nodes.length; i++) {
      (function (node) {
        var d = node.getAttribute('data-icon-domain');
        if (!d) return;
        var cached = cacheGet(d);
        if (cached) { setSrc(node, absUrl(cached)); n++; return; }
        if (!_cfg.autoResolve || !ready()) { setSrc(node, buildApiUrl(extractHost(d), '')); n++; return; }
        if (!node.getAttribute('src')) {
          node.setAttribute('src', _cfg.placeholder || defaultPlaceholder());
        }
        resolveAsync(d, function (url) {
          if (url && node.getAttribute('data-icon-domain') === d) setSrc(node, url);
        });
        n++;
      })(nodes[i]);
    }
    return n;
  }

  /** 调用方表单：图标来源切成 icons+ 时，把「图标地址」字段留空不显示，
   *  并在原位置显示一条置灰提示「已由icons+提供图标」。
   *  @param field  地址输入框节点，或 CSS 选择器（如 '#siteIconUrl'）
   *  @param opts   { hint: 自定义提示词, container: 提示插入的父节点（默认字段父节点）,
   *                  hintClass: 提示元素 class, inputClass: 置灰 class }
   *  @returns 还原函数 restore()：切回自定义来源时调用，恢复输入框与提示
   *
   *  约定：地址值不清空数据库，只做视觉隐藏（隐藏输入框 + 置灰提示），
   *  这样切回自定义时值还在。真正提交时由调用方按「来源」决定写不写地址字段。 */
  function markProvided(field, opts) {
    if (typeof document === 'undefined') return function () {};
    var el = field;
    if (typeof field === 'string') el = document.querySelector(field);
    if (!el) return function () {};
    var o = opts || {};
    var hintText = o.hint || PROVIDED_HINT;
    var parent = o.container || el.parentNode || document.body;
    var hintClass = o.hintClass || 'iconsplus-provided-hint';
    var inputClass = o.inputClass || 'iconsplus-provided-input';
    var hideKey = '_iconsplusPrevDisplay';

    // 幂等：已有提示则只更新文案
    var existing = parent.querySelector ? parent.querySelector('.' + hintClass) : null;
    if (existing) { existing.textContent = hintText; return function () {}; }

    var span = document.createElement('span');
    span.className = hintClass;
    span.setAttribute('aria-disabled', 'true');
    span.textContent = hintText;

    var prevDisplay = el.style.display;
    el.setAttribute(hideKey, prevDisplay == null || prevDisplay === '' ? '' : prevDisplay);
    el.style.display = 'none';
    el.classList.add(inputClass);
    if (parent.insertBefore) parent.insertBefore(span, el.nextSibling);
    else parent.appendChild(span);

    return function restoreProvided() {
      if (span && span.parentNode) span.parentNode.removeChild(span);
      el.classList.remove(inputClass);
      var prev = el.getAttribute(hideKey);
      el.style.display = prev == null ? '' : prev;
      el.removeAttribute(hideKey);
    };
  }

  /** 更新已存在的置灰提示词（不改输入框状态）。找不到提示返回 false。 */
  function setProvidedHint(text, container) {
    if (typeof document === 'undefined') return false;
    var scope = container || document;
    var el = scope.querySelector ? scope.querySelector('.iconsplus-provided-hint') : null;
    if (!el) return false;
    el.textContent = text || PROVIDED_HINT;
    return true;
  }

  // ---------- 用 icons+ 账号登录，自动获取只读 Token（免手填） ----------
  var CONNECT_STATE_KEY = 'iconsplus_connect_state';

  function makeConnectState() {
    return String(Date.now()) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function parseQueryPart(part) {
    var out = {};
    String(part || '').split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = i < 0 ? kv : kv.slice(0, i);
      var v = i < 0 ? '' : kv.slice(i + 1);
      try { out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (_) { out[k] = v; }
    });
    return out;
  }

  /**
   * 发起「用 icons+ 账号登录」授权。
   * opts.redirectUri 回调地址（默认当前页面，去掉 #）；必须与 icons+ 白名单域名一致。
   * opts.state       自定义随机串；不传自动生成并存 sessionStorage，finishConnect() 自动校验。
   * opts.popup       true = 弹窗授权；默认当前页跳转。
   * 返回拼好的授权 URL（便于日志/调试）。
   */
  function startConnect(opts) {
    var o = opts || {};
    var base = trimSlash(o.base || _cfg.base || '');
    if (!base || typeof location === 'undefined') return '';
    var redirect = o.redirectUri || o.redirect || String(location.href || '').split('#')[0];
    var state = String(o.state || makeConnectState());
    if (o.rememberState !== false && typeof sessionStorage !== 'undefined') {
      try { sessionStorage.setItem(CONNECT_STATE_KEY, state); } catch (_) {}
    }
    var url = base + '/connect?redirect_uri=' + encodeURIComponent(redirect) + '&state=' + encodeURIComponent(state);
    if (o.popup && typeof window !== 'undefined') {
      window.open(url, 'iconsplus-connect', 'width=520,height=720,noopener=1');
    } else {
      location.href = url;
    }
    return url;
  }

  /**
   * 在回调页调用：读取 # 片段里的 Token，自动 configure()，再交给业务保存。
   * opts.onToken(token, info) / opts.onError(code, info)；opts.expectedState 可覆盖自动校验。
   * 返回解析结果；没有 icons+ 授权片段时返回 null。
   */
  function finishConnect(opts) {
    if (typeof location === 'undefined') return null;
    var hash = String(location.hash || '').replace(/^#/, '');
    if (!hash || hash.indexOf('iconsplus_') < 0) return null;
    var info = parseQueryPart(hash);
    var o = opts || {};
    var expected = o.expectedState;
    if (expected == null && o.state != null) expected = o.state;
    if (expected == null && typeof sessionStorage !== 'undefined') {
      try { expected = sessionStorage.getItem(CONNECT_STATE_KEY); } catch (_) {}
    }
    if (typeof sessionStorage !== 'undefined') {
      try { sessionStorage.removeItem(CONNECT_STATE_KEY); } catch (_) {}
    }
    // 片段读完即从地址栏清掉，避免 Token 留在历史记录/截屏里
    try {
      if (history && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
    } catch (_) {}

    if (info.iconsplus_error) {
      if (o.onError) o.onError(info.iconsplus_error, info);
      return info;
    }
    if (expected && info.state && info.state !== expected) {
      info.iconsplus_error = 'state_mismatch';
      if (o.onError) o.onError('state_mismatch', info);
      return info;
    }
    var token = info.iconsplus_token || '';
    if (!token) {
      info.iconsplus_error = 'no_token';
      if (o.onError) o.onError('no_token', info);
      return info;
    }
    if (o.configure !== false) configure({ token: token });
    if (o.onToken) o.onToken(token, info);
    return info;
  }

  /** 返回当前配置快照（脱敏 token），便于后台自检 */
  function status() {
    return {
      base: _cfg.base,
      apiPath: _cfg.apiPath,
      token: _cfg.token ? _cfg.token.slice(0, 6) + '…' : '',
      ready: ready(),
      cacheEnabled: _cfg.cacheEnabled,
      placeholder: !!(_cfg.placeholder || defaultPlaceholder())
    };
  }

  var api = {
    configure: configure,
    configureFromMeta: configureFromMeta,
    configureFromGlobal: configureFromGlobal,
    icon: icon,
    img: img,
    applyTo: applyTo,
    extractDomain: extractDomain,
    extractHost: extractHost,
    resolveAsync: resolveAsync,
    warm: warm,
    diagnose: diagnose,
    clearCache: clearCache,
    markProvided: markProvided,
    restoreProvided: setProvidedHint,
    setProvidedHint: setProvidedHint,
    PROVIDED_HINT: PROVIDED_HINT,
    startConnect: startConnect,
    finishConnect: finishConnect,
    status: status,
    ready: ready,
    version: '1.2.15'
  };
  return api;
});
