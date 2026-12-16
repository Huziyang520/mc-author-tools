/* MC百科（作者向）内容脚本：关注作者的项目热度、评论与审核列表，全部在 Shadow DOM 浮动面板里。
   只读站点页面与公开接口；唯一的写操作是「催审」（站点自身按钮的同款接口）。 */
(function () {
  "use strict";

  if (window.top !== window) return;
  if (window.__mcamInjected) return;
  window.__mcamInjected = true;

  var M = window.MCMod;
  var IS_WWW = location.hostname === "www.mcmod.cn";
  var HOST_ID = "mcam-host";
  var AUTHOR_KEY = "mcam:author";
  var HOT_TTL = 6 * 3600 * 1000;
  var COMMENT_TTL = 10 * 60 * 1000;
  var URGE_COOLDOWN = 60 * 60 * 1000;
  var URGE_COOLDOWN_LONG = 24 * 60 * 60 * 1000;
  var COMMENT_PAGE_MAX = 3;

  var CODE_TEXT = {
    0: "催审成功",
    100: "网络异常，请稍后再试",
    204: "这条审核项不属于你",
    205: "只能撤回状态为审核中的审核项",
    235: "只能催审状态为审核中的审核项",
    236: "提交未满 24 小时，尚不能催审",
    237: "已催审过，请勿频繁催审"
  };

  var state = {
    author: null,
    boundAuthor: null, // 手动绑定并保存在本机的作者
    pageAuthorId: "", // 当前页面如果是作者主页，记录页面作者 ID
    tempActive: false, // 正在临时查看本页作者（不保存、不改绑定）
    mods: [],
    mode: "loading", // loading | setup | main | error
    tab: "mods",
    error: "",
    fetching: false,
    dataAt: 0,

    hotState: "idle", // idle | loading | done
    hotDone: 0,
    hotTotal: 0,

    sortMods: "hot",
    comments: {}, // modId -> { rows, total, page, totalPages, at }
    commentBusy: false,
    commentDone: 0,
    commentTotal: 0,
    commentFilter: "all",
    commentSort: "timeDesc",
    commentVisible: 30,

    review: { items: [], at: 0, source: "", error: "" },
    reviewSeq: 0,
    reviewBusy: false,
    urging: false,
    urgeStop: false,
    urgeOk: 0,
    urgeFail: 0,
    urgeSkip: 0,
    urgeDone: 0,
    urgeTotal: 0,
    urgeLogs: [],
    skipCooling: true,
    cooldowns: {},

    theme: "light",
    collapsed: true,
    setupValue: "",
    dragEndedAt: 0,
    authorSeq: 0
  };

  var hotCache = {};
  var renderTimer = null;
  var lastScroll = 0;
  var resetScroll = false;

  /* ---------- 基础 ---------- */
  function send(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (res) {
          if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
          resolve(res || { ok: false, error: "无响应" });
        });
      } catch (e) {
        resolve({ ok: false, error: "扩展已重载，刷新页面后重试" });
      }
    });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* 站点写的是「客户端需装, 服务端需装」「客户端可选, 服务端可选」，列表里压缩成两三个字 */
  function envShort(v) {
    var s = String(v || "");
    if (!s) return "";
    var hasClient = /客户端/.test(s), hasServer = /服务端/.test(s);
    var need = /需装/.test(s), optional = /可选/.test(s);
    if (hasClient && hasServer) return optional && !need ? "双端可选" : "双端";
    if (hasClient) return optional && !need ? "客户端可选" : "客户端";
    if (hasServer) return optional && !need ? "服务端可选" : "服务端";
    return s;
  }

  /* 站点内容在 www 上同源；作者中心等其它子域走后台代理 */
  async function mcFetch(path, opts) {
    opts = opts || {};
    if (IS_WWW) {
      var ctl = new AbortController();
      var timer = setTimeout(function () { ctl.abort(); }, 20000);
      try {
        var res = await fetch(path, {
          method: opts.method || "GET",
          credentials: "include",
          signal: ctl.signal,
          headers: Object.assign({ "X-Requested-With": "XMLHttpRequest" }, opts.body ? { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } : {}),
          body: opts.body
        });
        var text = await res.text();
        return { ok: res.ok, status: res.status, text: text };
      } catch (e) {
        return { ok: false, status: 0, text: "", error: e.name === "AbortError" ? "请求超时" : (e.message || "网络错误") };
      } finally {
        clearTimeout(timer);
      }
    }
    var res2 = await send({
      type: "mcm:fetch",
      url: M.BASE + path,
      method: opts.method || "GET",
      body: opts.body || null
    });
    return res2;
  }

  async function mcText(path) {
    var r = await mcFetch(path);
    if (!r.ok) throw new Error(r.error || ("HTTP " + r.status));
    return r.text;
  }

  async function storeGet(keys) {
    try {
      var got = await chrome.storage.local.get(keys);
      return got || {};
    } catch (e) {
      return {};
    }
  }

  function storeSet(obj) {
    try { chrome.storage.local.set(obj).catch(function () {}); } catch (e) {}
  }

  /* ---------- 样式 ---------- */
  var CSS = `
  :host{all:initial}
  *{box-sizing:border-box;margin:0;padding:0}
  .wrap{position:fixed;right:18px;bottom:18px;z-index:2147483000;
    font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
    color:var(--txt);-webkit-font-smoothing:antialiased;
    --panel:rgba(255,255,255,.985);--line:rgba(20,28,45,.14);--line-soft:rgba(20,28,45,.08);
    --txt:#141a26;--txt2:#2c3444;--txt3:#586174;--txt4:#6c7588;
    --card:rgba(20,28,45,.035);--card-b:rgba(20,28,45,.08);--hover:rgba(20,28,45,.05);
    --pill1:#ffffff;--pill2:#eef2f8;--thumb1:#e6eaf2;--thumb2:#d9dfea;
    --pos:#0f9d63;--neg:#d64545;--warn:#a16207;
    --accent:#1a72d8;--accent2:#3ba7ff;--accent-bg:rgba(26,114,216,.1);
    --shadow:0 24px 60px rgba(20,28,45,.22);--pill-shadow:0 10px 26px rgba(20,28,45,.18);
    --track:rgba(20,28,45,.08);--alert-bg:rgba(214,69,69,.08);--alert-b:rgba(214,69,69,.3);--alert-fg:#b42318;
  }
  .wrap[data-theme="dark"]{
    --panel:rgba(22,25,33,.985);--line:rgba(255,255,255,.11);--line-soft:rgba(255,255,255,.07);
    --txt:#e9ecf3;--txt2:#cdd3e0;--txt3:#9aa3b6;--txt4:#7f8697;
    --card:rgba(255,255,255,.045);--card-b:rgba(255,255,255,.07);--hover:rgba(255,255,255,.05);
    --pill1:#2b3040;--pill2:#191d27;--thumb1:#2f3546;--thumb2:#232833;
    --pos:#46d39a;--neg:#ff7b7b;--warn:#ffc156;
    --accent:#69b3ff;--accent2:#3ba7ff;--accent-bg:rgba(59,167,255,.16);
    --shadow:0 28px 70px rgba(0,0,0,.62);--pill-shadow:0 12px 34px rgba(0,0,0,.45);
    --track:rgba(255,255,255,.08);--alert-bg:rgba(255,107,107,.12);--alert-b:rgba(255,107,107,.28);--alert-fg:#ffb3b3;
  }

  .pill{display:flex;align-items:center;gap:10px;padding:9px 15px 9px 9px;border-radius:999px;
    background:linear-gradient(135deg,var(--pill1),var(--pill2));border:1px solid var(--line);
    box-shadow:var(--pill-shadow);cursor:pointer;user-select:none;
    transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
  .pill:hover{transform:translateY(-1px);border-color:rgba(59,167,255,.5)}
  .logo{width:26px;height:26px;border-radius:9px;display:grid;place-items:center;
    background:linear-gradient(135deg,var(--accent2),var(--accent));font-size:12px;font-weight:700;color:#fff;
    box-shadow:0 4px 12px rgba(59,167,255,.35)}
  .pill-text{display:flex;flex-direction:column;line-height:1.15;max-width:170px}
  .pill-k{font-size:12.5px;font-weight:650;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .pill-d{font-size:11px;color:var(--txt4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

  .panel{position:absolute;right:0;bottom:calc(100% + 8px);width:470px;max-height:min(82vh,720px);
    display:flex;flex-direction:column;border-radius:16px;overflow:hidden;background:var(--panel);
    border:1px solid var(--line);box-shadow:var(--shadow);backdrop-filter:blur(20px) saturate(1.1);
    animation:pop .16s ease}
  @keyframes pop{from{opacity:0;transform:translateY(6px) scale(.99)}to{opacity:1;transform:none}}
  .panel.hide{display:none}
  .panel.below{top:calc(100% + 8px);bottom:auto;animation:popDown .16s ease}
  @keyframes popDown{from{opacity:0;transform:translateY(-6px) scale(.99)}to{opacity:1;transform:none}}

  .head{display:flex;align-items:flex-start;gap:8px;padding:13px 13px 9px}
  .head h1{margin:0;font-size:14px;font-weight:700;letter-spacing:.2px}
  .head .sub{margin-top:2px;font-size:11px;color:var(--txt4);max-width:280px;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .spacer{flex:1}
  .icon-btn{width:26px;height:26px;border-radius:8px;border:1px solid var(--line);
    background:var(--card);color:var(--txt3);cursor:pointer;display:grid;place-items:center;
    font-size:13px;transition:.15s;flex:none}
  .icon-btn:hover{background:var(--hover);color:var(--txt)}
  .icon-btn:disabled{opacity:.4;cursor:default}
  .icon-btn svg{width:14px;height:14px;display:block}

  .progress{height:2px;background:var(--track);overflow:hidden}
  .progress i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--accent2),var(--accent));
    transition:width .3s ease}
  .progress.idle{visibility:hidden}

  .tabs{display:flex;gap:4px;padding:0 10px;border-bottom:1px solid var(--line-soft)}
  .tab{flex:1;padding:9px 0;background:none;border:0;border-bottom:2px solid transparent;
    color:var(--txt4);font-size:12px;font-weight:600;cursor:pointer;transition:.15s;font-family:inherit}
  .tab:hover{color:var(--txt2)}
  .tab.on{color:var(--txt);border-bottom-color:var(--accent2)}

  .body{padding:12px 13px 14px;overflow:auto;flex:1;scrollbar-width:thin;scrollbar-color:var(--card-b) transparent}
  .body::-webkit-scrollbar{width:6px}
  .body::-webkit-scrollbar-thumb{background:var(--card-b);border-radius:8px}

  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
  .kpi{padding:9px 10px;border-radius:11px;background:var(--card);border:1px solid var(--card-b);min-width:0}
  .kpi .k{font-size:10.5px;color:var(--txt3);margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .kpi .v{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .kpi .h{font-size:10px;color:var(--txt4);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

  .sec-title{font-size:11px;letter-spacing:.5px;text-transform:uppercase;color:var(--txt4);
    margin:14px 2px 8px;display:flex;justify-content:space-between;align-items:center;gap:8px}
  .sec-title:first-child{margin-top:2px}

  .sorts{display:flex;gap:6px;margin:10px 0 8px;flex-wrap:wrap}
  .chip{padding:4px 9px;border-radius:999px;border:1px solid var(--line);background:var(--card);
    color:var(--txt3);font-size:11px;cursor:pointer;font-family:inherit}
  .chip:hover{color:var(--txt2)}
  .chip.on{background:var(--accent-bg);border-color:rgba(59,167,255,.5);color:var(--accent)}
  .wrap[data-theme="light"] .chip.on{color:#1259b8}

  .row{display:flex;align-items:center;gap:9px;padding:8px;border-radius:10px}
  .row:hover{background:var(--hover)}
  .thumb{width:32px;height:32px;border-radius:8px;flex:0 0 auto;overflow:hidden;
    background:linear-gradient(135deg,var(--thumb1),var(--thumb2));display:grid;place-items:center;
    font-size:11px;font-weight:700;color:var(--txt3)}
  .thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .row-main{min-width:0;flex:1}
  .row-name{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .row-name a{color:inherit;text-decoration:none}
  .row-name a:hover{text-decoration:underline}
  .row-sub{font-size:10.5px;color:var(--txt3);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .row-right{text-align:right;flex:0 0 auto;min-width:84px}
  .row-num{font-size:12.5px;font-weight:650;font-variant-numeric:tabular-nums}
  .row-cap{font-size:10px;color:var(--txt4);margin-top:2px}
  .row-cap2{font-size:10px;color:var(--txt4);margin-top:1px;font-variant-numeric:tabular-nums}
  .tag{display:inline-block;padding:0 5px;border-radius:5px;font-size:10px;margin-right:4px;
    background:var(--track);color:var(--txt3);line-height:16px;vertical-align:1px}
  .tag.ok{background:rgba(70,211,154,.16);color:var(--pos)}
  .tag.warn{background:rgba(255,193,86,.18);color:var(--warn)}
  .tag.bad{background:rgba(255,107,107,.14);color:var(--neg)}

  .cmt{display:block;padding:9px 8px;border-radius:10px;border-bottom:1px solid var(--line-soft);
    color:inherit;text-decoration:none;cursor:pointer}
  .cmt:hover{background:var(--hover)}
  .cmt:hover .cmt-text{color:var(--txt)}
  .cmt-top{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--txt4);flex-wrap:nowrap;overflow:hidden}
  .cmt-mod{flex:none;padding:0 5px;border-radius:5px;background:var(--accent-bg);color:var(--accent);
    max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .cmt-user{color:var(--txt2);font-weight:600;flex:none;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .cmt-time{flex:none}
  .cmt-reply{margin-left:auto;flex:none}
  .cmt-text{margin-top:4px;font-size:12px;line-height:1.55;color:var(--txt2);word-break:break-word;
    display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}

  .rv{display:flex;align-items:center;gap:9px;padding:9px 8px;border-radius:10px;border-bottom:1px solid var(--line-soft)}
  .rv:hover{background:var(--hover)}
  .rv-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--txt4)}
  .rv-dot.waiting{background:#d6a600}
  .rv-dot.passed{background:var(--pos)}
  .rv-dot.rejected{background:var(--neg)}
  .rv-main{min-width:0;flex:1}
  .rv-desc{font-size:12px;color:var(--txt2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .rv-sub{font-size:10.5px;color:var(--txt4);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .mini{padding:5px 9px;border-radius:8px;border:1px solid var(--line);background:var(--card);
    color:var(--txt2);font-size:11px;cursor:pointer;font-family:inherit;flex:none}
  .mini:hover{background:var(--hover)}
  .mini:disabled{opacity:.45;cursor:default}
  .mini.on{background:var(--accent-bg);border-color:rgba(59,167,255,.5);color:var(--accent)}
  .mini.muted{opacity:.6;cursor:default;font-size:10.5px}
  .mini.on{background:var(--accent-bg);border-color:rgba(59,167,255,.5);color:var(--accent)}

  .actions{display:flex;gap:8px;margin-top:10px}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 14px;
    border-radius:10px;border:0;cursor:pointer;font-size:12.5px;font-weight:600;color:#fff;font-family:inherit;
    background:linear-gradient(135deg,var(--accent2),var(--accent));box-shadow:0 6px 16px rgba(26,114,216,.24)}
  .btn:hover{filter:brightness(1.06)}
  .btn:disabled{opacity:.5;cursor:default;box-shadow:none}
  .btn.ghost{background:var(--card);border:1px solid var(--line);box-shadow:none;color:var(--txt2)}
  .btn.sm{padding:6px 10px;font-size:11px}

  .opts{display:flex;align-items:center;gap:7px;margin-top:9px;font-size:11.5px;color:var(--txt3);
    cursor:pointer;user-select:none}
  .opts input{width:13px;height:13px;accent-color:var(--accent);cursor:pointer}

  .stats{display:flex;gap:12px;margin-top:10px;padding-top:9px;border-top:1px dashed var(--line);
    font-size:11.5px;color:var(--txt3)}
  .stats b{font-weight:700}
  .stats .ok b{color:var(--pos)}
  .stats .fail b{color:var(--neg)}
  .stats .skip b{color:var(--warn)}

  .logs{margin-top:9px;max-height:150px;overflow:auto;display:flex;flex-direction:column;gap:4px}
  .logs:empty{display:none}
  .log{display:flex;align-items:center;gap:7px;font-size:11.5px;line-height:1.35;padding:5px 8px;
    border-radius:8px;background:var(--card)}
  .log .dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--txt4)}
  .log.ok .dot{background:var(--pos)}
  .log.fail .dot{background:var(--neg)}
  .log.skip .dot{background:#d6a600}
  .log .nick{font-weight:600;color:var(--txt2);max-width:96px;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap;flex:none}
  .log .msg{color:var(--txt3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

  .note{font-size:10.5px;color:var(--txt4);line-height:1.55;margin-top:10px}
  .alert{margin-bottom:9px;padding:8px 10px;border-radius:9px;background:var(--alert-bg);
    border:1px solid var(--alert-b);color:var(--alert-fg);font-size:11px;line-height:1.5}
  .empty{padding:24px 10px;text-align:center;color:var(--txt3);font-size:12px;line-height:1.7}
  .empty a{color:var(--accent)}
  .hint{font-size:10.5px;color:var(--txt4);line-height:1.6;margin-top:9px}
  .tempbar{display:flex;align-items:center;gap:8px;margin:0 13px 9px;padding:8px 10px;border-radius:9px;
    background:var(--accent-bg);border:1px solid rgba(59,167,255,.35);color:var(--txt2);font-size:11px;line-height:1.5}
  .tempbar .t{flex:1;min-width:0}

  input.txt,select.sel{width:100%;padding:9px 11px;border-radius:10px;border:1px solid var(--line);
    background:var(--card);color:var(--txt);font-size:12.5px;outline:none;font-family:inherit}
  select.sel{appearance:none;cursor:pointer;padding-right:26px}
  input.txt::placeholder{color:var(--txt4)}
  input.txt:focus,select.sel:focus{border-color:rgba(59,167,255,.6);box-shadow:0 0 0 3px rgba(59,167,255,.14)}
  .setup p{font-size:12px;color:var(--txt3);line-height:1.65;margin:0 0 10px}
  .err{color:var(--neg);font-size:11px;margin-top:7px}
  .foot{padding:8px 13px 10px;border-top:1px solid var(--line-soft);font-size:10px;color:var(--txt4);
    display:flex;justify-content:space-between;gap:8px}
  .foot a{color:var(--txt4);text-decoration:none}
  .foot a:hover{color:var(--txt2)}
  `;

  var ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>';
  var ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  var host = document.createElement("div");
  host.id = HOST_ID;
  var shadow = host.attachShadow({ mode: "open" });
  document.documentElement.appendChild(host);

  var styleEl = document.createElement("style");
  styleEl.textContent = CSS;

  var wrap = document.createElement("div");
  wrap.className = "wrap";
  wrap.dataset.theme = state.theme;

  var pill = document.createElement("div");
  pill.className = "pill";
  var panel = document.createElement("div");
  panel.className = "panel hide";

  shadow.appendChild(styleEl);
  shadow.appendChild(wrap);
  wrap.appendChild(panel);
  wrap.appendChild(pill);

  /* ---------- 拖拽 / 展开 ---------- */
  function togglePanel(force) {
    state.collapsed = typeof force === "boolean" ? !force : !state.collapsed;
    render();
  }

  function positionPanel() {
    var r = wrap.getBoundingClientRect();
    var need = Math.min(window.innerHeight * 0.82, 720);
    var above = r.top - 12;
    var below = window.innerHeight - r.bottom - 12;
    panel.classList.toggle("below", above < need && below > above);
  }

  (function enableDrag() {
    var dragging = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;

    window.addEventListener("resize", function () {
      if (wrap.style.left) {
        var x = Math.min(Math.max(8, parseFloat(wrap.style.left) || 8), Math.max(8, window.innerWidth - wrap.offsetWidth - 8));
        var y = Math.min(Math.max(8, parseFloat(wrap.style.top) || 8), Math.max(8, window.innerHeight - 44));
        wrap.style.left = x + "px"; wrap.style.top = y + "px";
      }
      if (!state.collapsed) positionPanel();
    });

    pill.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      dragging = true; moved = false;
      var r = wrap.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      try { pill.setPointerCapture(e.pointerId); } catch (err) {}
    });

    pill.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      var x = Math.min(Math.max(8, ox + dx), window.innerWidth - wrap.offsetWidth - 8);
      var y = Math.min(Math.max(8, oy + dy), window.innerHeight - 44);
      wrap.style.right = "auto"; wrap.style.bottom = "auto";
      wrap.style.left = x + "px"; wrap.style.top = y + "px";
    });

    pill.addEventListener("pointerup", function (e) {
      if (!dragging) return;
      dragging = false;
      try { pill.releasePointerCapture(e.pointerId); } catch (err) {}
      if (moved) {
        state.dragEndedAt = Date.now();
        return;
      }
      togglePanel();
    });

    pill.addEventListener("pointercancel", function () { dragging = false; });
  })();

  /* ---------- 数据：作者与热度 ---------- */
  function detectPageAuthorId() {
    var m = /^\/author\/(\d+)\.html/.exec(location.pathname);
    return m ? m[1] : "";
  }

  async function loadAuthor(id, opts) {
    opts = opts || {};
    var seq = ++state.authorSeq;
    var temp = !!opts.temp;
    state.tempActive = temp;
    var same = !opts.fresh && state.mode === "main" && state.author && String(state.author.id) === String(id);
    if (!same) {
      var known = state.author && String(state.author.id) === String(id) ? state.author
        : (state.boundAuthor && String(state.boundAuthor.id) === String(id) ? state.boundAuthor : null);
      state.author = known || { id: String(id), name: String(id) };
      state.mods = [];
      state.dataAt = 0;
      state.comments = {};
      state.commentFilter = "all";
      state.commentVisible = 30;
    }
    state.mode = "main";
    state.fetching = true;
    state.error = "";
    state.hotState = "idle";
    state.commentBusy = false;
    state.reviewBusy = false;
    if (!temp) {
      state.boundAuthor = state.author;
      storeSet({ [AUTHOR_KEY]: state.author });
    }
    render();
    try {
      var html = await mcText("/author/" + encodeURIComponent(id) + ".html");
      if (seq !== state.authorSeq) return;
      var page = M.parseAuthorPage(html);
      if (!page || (!page.mods.length && !page.name)) throw new Error("没有解析到该作者的项目，检查 ID 是否正确");
      state.author = { id: String(id), name: page.name || String(id) };
      state.mods = page.mods.map(function (m) {
        var c = hotCache[m.id];
        return Object.assign({}, m, { hot: c && Date.now() - c.at < HOT_TTL ? c.hot : null });
      });
      state.comments = {};
      state.commentFilter = "all";
      state.commentVisible = 30;
      state.mode = "main";
      state.dataAt = Date.now();
      state.fetching = false;
      if (!temp) {
        state.boundAuthor = state.author;
        storeSet({ [AUTHOR_KEY]: state.author });
      }
      render();
      await loadHot(!!opts.analyze);
      if (state.tab === "comments") loadComments();
    } catch (e) {
      if (seq !== state.authorSeq) return;
      state.fetching = false;
      state.error = (e && e.message) || "读取作者主页失败";
      render();
    }
  }

  async function loadHot(force) {
    if (state.hotState === "loading") return;
    var seq = state.authorSeq;
    var todo = state.mods.filter(function (m) { return force || !m.hot; });
    if (!todo.length) {
      state.hotState = "done";
      render();
      return;
    }
    state.hotState = "loading";
    state.hotDone = 0;
    state.hotTotal = todo.length;
    render();

    var i = 0;
    async function worker() {
      while (i < todo.length) {
        if (seq !== state.authorSeq) return;
        var m = todo[i++];
        try {
          var html = await mcText("/class/" + m.id + ".html");
          if (seq !== state.authorSeq) return;
          var hot = M.parseClassPage(html);
          if (hot) {
            m.hot = hot;
            hotCache[m.id] = { at: Date.now(), hot: hot };
          }
        } catch (e) { /* 单个模组失败不影响其它 */ }
        state.hotDone++;
        scheduleRender();
      }
    }
    await Promise.all([worker(), worker()]);
    if (seq !== state.authorSeq) return;
    state.hotState = "done";
    render();
  }

  function sortMods(list) {
    var key = state.sortMods;
    return list.slice().sort(function (a, b) {
      if (key === "views") return ((b.hot && b.hot.views) || 0) - ((a.hot && a.hot.views) || 0);
      if (key === "edit") {
        var ta = a.hot ? M.parseTime(a.hot.lastEdit) || 0 : 0;
        var tb = b.hot ? M.parseTime(b.hot.lastEdit) || 0 : 0;
        return tb - ta;
      }
      return ((b.hot && b.hot.hotIndex) || 0) - ((a.hot && a.hot.hotIndex) || 0);
    });
  }

  /* ---------- 数据：评论 ---------- */
  function modById(id) {
    for (var i = 0; i < state.mods.length; i++) if (String(state.mods[i].id) === String(id)) return state.mods[i];
    return null;
  }

  async function fetchCommentPage(mod, page) {
    var body = "data=" + encodeURIComponent(JSON.stringify({
      type: "class",
      channel: "1",
      doid: String(mod.id),
      page: page,
      selfonly: 0
    }));
    var r = await mcFetch("/frame/comment/CommentRow/", { method: "POST", body: body });
    if (!r.ok) throw new Error(r.error || ("HTTP " + r.status));
    var json;
    try { json = JSON.parse(r.text); } catch (e) { throw new Error("评论接口返回非 JSON"); }
    var parsed = M.parseComments(json);
    if (parsed.state !== 0) throw new Error("评论接口返回异常");
    return parsed;
  }

  async function loadComments(force) {
    if (state.commentBusy) return;
    var seq = state.authorSeq;
    var mods = state.mods.filter(function (m) {
      var c = state.comments[m.id];
      return force || !c || Date.now() - c.at > COMMENT_TTL;
    });
    if (!mods.length) {
      render();
      return;
    }
    state.commentBusy = true;
    state.commentDone = 0;
    state.commentTotal = mods.length;
    render();

    var i = 0;
    async function worker() {
      while (i < mods.length) {
        if (seq !== state.authorSeq) return;
        var mod = mods[i++];
        try {
          var res = await fetchCommentPage(mod, 1);
          if (seq !== state.authorSeq) return;
          state.comments[mod.id] = {
            rows: res.rows,
            total: res.total,
            page: 1,
            totalPages: res.totalPages,
            at: Date.now()
          };
        } catch (e) {
          state.comments[mod.id] = { rows: [], total: 0, page: 0, totalPages: 0, at: Date.now(), error: e.message };
        }
        state.commentDone++;
        scheduleRender();
      }
    }
    await Promise.all([worker(), worker()]);
    if (seq !== state.authorSeq) return;
    state.commentBusy = false;
    render();
  }

  async function loadMoreComments() {
    if (state.commentBusy) return;
    var mods = state.mods.filter(function (m) {
      var c = state.comments[m.id];
      return state.commentFilter === "all" || String(m.id) === state.commentFilter;
    }).filter(function (m) {
      var c = state.comments[m.id];
      return c && c.page < Math.min(c.totalPages, COMMENT_PAGE_MAX);
    });
    if (!mods.length) return;
    state.commentBusy = true;
    state.commentDone = 0;
    state.commentTotal = mods.length;
    render();
    var i = 0;
    async function worker() {
      while (i < mods.length) {
        var mod = mods[i++];
        var c = state.comments[mod.id];
        try {
          var res = await fetchCommentPage(mod, c.page + 1);
          c.rows = c.rows.concat(res.rows);
          c.page = res.page;
          c.total = res.total || c.total;
          c.totalPages = res.totalPages || c.totalPages;
          c.at = Date.now();
        } catch (e) { /* 忽略单页失败 */ }
        state.commentDone++;
        scheduleRender();
      }
    }
    await Promise.all([worker(), worker()]);
    state.commentBusy = false;
    state.commentVisible += 30;
    render();
  }

  function collectComments() {
    var out = [];
    state.mods.forEach(function (m) {
      var c = state.comments[m.id];
      if (!c || !c.rows.length) return;
      if (state.commentFilter !== "all" && String(m.id) !== state.commentFilter) return;
      c.rows.forEach(function (r) {
        out.push(Object.assign({}, r, { modId: String(m.id), modName: m.name }));
      });
    });
    return M.sortComments(out, state.commentSort, state.mods);
  }

  /* ---------- 数据：审核列表 ---------- */
  function isSelfOnlyPage() {
    if (!/^\/verify\.html/.test(location.pathname)) return false;
    try {
      if (new URLSearchParams(location.search).get("selfonly") === "1") return true;
    } catch (e) {}
    var chips = document.querySelector(".verify-list-search-area");
    return !!(chips && /只显示我提交的/.test(chips.textContent));
  }

  function scanLiveVerify() {
    if (!isSelfOnlyPage()) return [];
    var items = [];
    document.querySelectorAll("table.verify-list-list-table tbody tr").forEach(function (tr) {
      var tds = tr.querySelectorAll("td");
      if (tds.length < 3) return;
      var urgeBtn = tr.querySelector(".verify-urge-btn");
      var anyId = tr.querySelector("[data-id]");
      var id = urgeBtn ? urgeBtn.getAttribute("data-id") : anyId ? anyId.getAttribute("data-id") : "";
      var nickA = tds[0].querySelector("a");
      var statusEl = tds[3] ? tds[3].querySelector("p") : null;
      var status = statusEl ? statusEl.textContent.trim() : (tds[3] ? tds[3].textContent.trim().split(/\s+/)[0] : "—");
      var createdEl = tds[2] ? tds[2].querySelector("[data-original-title]") : null;
      var createdM = createdEl ? /创建时间:\s*([\d\-: ]+)/.exec(createdEl.getAttribute("data-original-title") || "") : null;
      items.push({
        id: id || "",
        nick: nickA ? nickA.textContent.trim() : "",
        action: (tds[1].textContent || "").replace(/\s+/g, " ").trim(),
        status: status,
        kind: M.statusKind(status),
        time: tds[2] ? tds[2].textContent.trim() : "",
        created: createdM ? createdM[1].trim() : "",
        urgent: !!urgeBtn,
        snippet: tds[3] ? tds[3].textContent.replace(/\s+/g, " ").trim() : ""
      });
    });
    return items;
  }

  async function loadReview() {
    if (state.reviewBusy) return;
    var seq = ++state.reviewSeq;
    state.reviewBusy = true;
    render();
    var live = scanLiveVerify();
    if (live.length) {
      state.review = { items: live, at: Date.now(), source: "page", error: "" };
      state.reviewBusy = false;
      render();
      return;
    }
    try {
      var html = await mcText("/verify.html?order=createtime&selfonly=1");
      if (seq !== state.reviewSeq) return;
      var parsed = M.parseVerifyHtml(html);
      var error = "";
      if (!parsed.items.length) {
        if (parsed.needLogin) error = "读取不到审核列表：需要登录 MC百科";
        else if (parsed.empty) error = "当前条件下没有审核项（可能没有待审核提交）";
        else if (!parsed.selfOnly) error = "读取不到「我提交的」列表，请在审核列表页打开面板";
        else error = "审核列表为空";
      }
      if (parsed.items.length || parsed.empty) {
        state.review = { items: parsed.items, at: Date.now(), source: "fetch", error: error };
      } else {
        /* 未登录 / 读到的不是「我提交的」列表：保留已有记录，只提示这次刷新失败 */
        state.review = Object.assign({}, state.review, { error: error || "读取不到审核列表" });
      }
    } catch (e) {
      state.review = Object.assign({}, state.review, { error: (e && e.message) || "审核列表读取失败" });
    }
    state.reviewBusy = false;
    render();
  }

  /* ---------- 催审 ---------- */
  function coolingReason(id) {
    var rec = state.cooldowns[id];
    if (!rec) return "";
    var age = Date.now() - rec.at;
    if (rec.state === 236 && age < URGE_COOLDOWN_LONG) return "提交未满 24 小时";
    if (rec.ok && age < URGE_COOLDOWN) return "1 小时内已催过";
    if (!rec.ok && rec.state === 237 && age < URGE_COOLDOWN) return "1 小时内已催过";
    return "";
  }

  function saveCooldowns() {
    var now = Date.now();
    Object.keys(state.cooldowns).forEach(function (id) {
      if (now - state.cooldowns[id].at > 7 * 86400000) delete state.cooldowns[id];
    });
  }

  async function urgeOne(id) {
    if (!IS_WWW) return { ok: false, code: "host", text: "请在 mcmod.cn 页面催审（作者中心不支持）" };
    var r = await mcFetch(M.URGE_URL, {
      method: "POST",
      body: "nVerifyID=" + encodeURIComponent(id)
    });
    if (!r.ok) return { ok: false, code: "http", text: r.error || ("HTTP " + r.status) };
    var json;
    try { json = JSON.parse(r.text); } catch (e) { return { ok: false, code: "parse", text: "响应格式异常（接口可能已变动）" }; }
    if (json == null || typeof json.state === "undefined") return { ok: false, code: "parse", text: "响应缺少 state" };
    var code = Number(json.state);
    if (code === 0) return { ok: true, code: 0, text: CODE_TEXT[0] };
    return { ok: false, code: code, text: CODE_TEXT[code] || ("催审失败（错误码 " + json.state + "）") };
  }

  async function urgeMany(ids) {
    if (state.urging || !ids.length) return;
    state.urging = true;
    state.urgeStop = false;
    state.urgeOk = 0;
    state.urgeFail = 0;
    state.urgeSkip = 0;
    state.urgeDone = 0;
    state.urgeTotal = ids.length;
    state.urgeLogs = [];
    render();

    var rateStreak = 0, netStreak = 0;
    for (var i = 0; i < ids.length; i++) {
      if (state.urgeStop) break;
      var id = ids[i];
      var item = findReviewItem(id);
      var cool = state.skipCooling ? coolingReason(id) : "";
      if (cool) {
        state.urgeSkip++;
        state.urgeLogs.push({ nick: item ? item.nick : id, text: "跳过：" + cool, kind: "skip" });
        state.urgeDone++;
        render();
        continue;
      }

      var res = await urgeOne(id);
      state.urgeDone++;
      if (res.ok) {
        state.urgeOk++;
        rateStreak = 0;
        netStreak = 0;
        state.cooldowns[id] = { at: Date.now(), ok: true, state: 0 };
      } else {
        state.urgeFail++;
        if (res.code === 236 || res.code === 237) rateStreak++;
        else rateStreak = 0;
        if (res.code === "http" || res.code === "net") netStreak++;
        else netStreak = 0;
        state.cooldowns[id] = { at: Date.now(), ok: false, state: res.code };
      }
      saveCooldowns();
      state.urgeLogs.push({ nick: item ? item.nick : id, text: res.text, kind: res.ok ? "ok" : "fail" });
      render();

      if (res.code === 204) break;
      if (rateStreak >= 5 || netStreak >= 3) break;
      if (i < ids.length - 1) await sleep(800 + Math.random() * 400);
    }

    state.urging = false;
    render();
    if (state.urgeOk) toast("催审完成：成功 " + state.urgeOk + " 条");
  }

  function findReviewItem(id) {
    for (var i = 0; i < state.review.items.length; i++) {
      if (String(state.review.items[i].id) === String(id)) return state.review.items[i];
    }
    return null;
  }

  function urgeTargets() {
    return state.review.items.filter(function (it) { return it.id && it.urgent; })
      .map(function (it) { return it.id; });
  }

  /* ---------- 渲染 ---------- */
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = null;
      render();
    }, 120);
  }

  function renderPill() {
    var main, sub = "";
    var tempTag = state.tempActive ? "临时查看 · " : "";
    if (state.mode === "error" || (state.error && !state.dataAt)) { main = "百科读取失败"; sub = "点开查看原因"; }
    else if (!state.author) { main = "百科作者工具"; sub = "点开填写作者 ID"; }
    else if (state.fetching) { main = state.author.name; sub = state.tempActive ? "正在临时抓取本页作者…" : "正在抓取作者主页…"; }
    else if (state.hotState === "loading") {
      main = state.author.name;
      sub = tempTag + "读取热度 " + state.hotDone + "/" + state.hotTotal;
    } else if (state.error) {
      main = state.author.name;
      sub = "抓取失败，显示上次数据";
    } else {
      main = state.author.name;
      if (!state.dataAt) {
        sub = "点开查看";
      } else {
        var sum = M.sumHot(state.mods);
        sub = tempTag + state.mods.length + " 个项目" + (sum.counted ? " · 指数 " + M.fmtNum(sum.hot) : "");
      }
    }
    pill.innerHTML =
      '<div class="logo">B</div><div class="pill-text"><span class="pill-k">' + esc(main) + "</span>" +
      '<span class="pill-d">' + esc(sub) + "</span></div>";
    pill.title = state.author ? "打开 MC百科作者面板" : "未设置 MC百科作者，点开填写";
  }

  function renderHead() {
    var sub = state.author
      ? "MC百科 · " + (state.tempActive ? "临时查看 · " : "") + state.author.name + (state.mods.length ? " · " + state.mods.length + " 个项目" : "")
      : "MC百科作者面板";
    var busy = state.fetching || state.hotState === "loading";
    var pct = state.hotState === "loading" && state.hotTotal ? Math.round((state.hotDone / state.hotTotal) * 100) : 0;
    return '<div class="head"><div style="min-width:0"><h1>MC作者工具</h1>' +
      '<div class="sub">' + esc(sub) + "</div></div><div class=\"spacer\"></div>" +
      (state.mode === "main"
        ? '<button class="icon-btn" data-act="refresh" title="重新抓取并分析"' + (busy ? " disabled" : "") + ">⟳</button>" +
          '<button class="icon-btn" data-act="settings" title="更换作者">⚙</button>'
        : "") +
      '<button class="icon-btn" data-act="theme" title="日间 / 夜间">' + (state.theme === "light" ? ICON_MOON : ICON_SUN) + "</button>" +
      '<button class="icon-btn" data-act="close" title="收起">✕</button></div>' +
      '<div class="progress' + (busy ? "" : " idle") + '"><i style="width:' +
      (busy ? Math.max(4, pct) : 0) + '%"></i></div>';
  }

  function kpi(label, value, hint) {
    return '<div class="kpi"><div class="k">' + esc(label) + "</div>" +
      '<div class="v">' + esc(value) + "</div>" +
      '<div class="h">' + esc(hint || "") + "</div></div>";
  }

  function renderMods() {
    if (!state.dataAt) {
      if (state.fetching) return '<div class="empty">正在抓取作者主页…</div>';
      return '<div class="empty">还没有抓取到 <b>' + esc(state.author ? state.author.name : "") + "</b> 的项目数据。<br>" +
        '<button class="btn ghost sm" data-act="refresh" style="margin-top:10px">重新抓取</button></div>';
    }

    var sum = M.sumHot(state.mods);
    var types = {};
    state.mods.forEach(function (m) { types[m.type] = (types[m.type] || 0) + 1; });
    var typeText = Object.keys(types).map(function (k) { return k + " " + types[k]; }).join(" · ") || "—";
    var newest = 0;
    state.mods.forEach(function (m) {
      var t = m.hot ? M.parseTime(m.hot.lastEdit) : 0;
      if (t > newest) newest = t;
    });

    var html = '<div class="kpis">' +
      kpi("项目", String(state.mods.length), typeText) +
      kpi("昨日指数", sum.counted ? M.fmtNum(sum.hot) : "—", sum.counted ? "已取 " + sum.counted + "/" + state.mods.length : (state.hotState === "loading" ? "读取中…" : "未取到热度")) +
      kpi("总浏览", sum.counted ? M.fmtNum(sum.views) : "—", "全部项目合计") +
      kpi("最近编辑", newest ? M.ago(newest) : "—", "最新的项目动态") +
      "</div>";

    var busy = state.fetching || state.hotState === "loading";
    html += '<div class="sorts">' +
      chip("hot", "按昨日指数") + chip("views", "按总浏览") + chip("edit", "按最近编辑") +
      '<button class="mini" data-act="refresh" style="margin-left:auto"' + (busy ? " disabled" : "") + ">" +
      (busy ? "抓取中…" : "重新抓取分析") + "</button>" +
      "</div>";

    if (!state.mods.length) {
      html += '<div class="empty">这个作者页没有列出项目。<br>换一个作者 ID 试试。</div>';
      return html;
    }

    html += sortMods(state.mods).map(function (m) {
      var h = m.hot || {};
      var tagType = '<span class="tag">' + esc(m.type) + "</span>";
      var tagState = h.status
        ? '<span class="tag ' + (h.status.indexOf("活跃") >= 0 ? "ok" : h.status.indexOf("弃") >= 0 ? "bad" : "warn") + '">' + esc(h.status) + "</span>"
        : "";
      var editTs = h.lastEdit ? M.parseTime(h.lastEdit) : 0;
      var sub = [m.role, envShort(h.env), editTs ? "最后编辑 " + M.ago(editTs) : ""]
        .filter(Boolean).join(" · ");
      var tip = [
        h.hotIndex !== null && h.hotIndex !== undefined ? "昨日指数 " + M.fmtNum(h.hotIndex) : "",
        h.views ? "总浏览 " + M.fmtNum(h.views) : "",
        h.rating ? "评分 " + h.rating + (h.ratingTitle ? " " + h.ratingTitle : "") : "",
        h.source ? "源码 " + h.source : "",
        h.lastEdit ? "最后编辑 " + h.lastEdit : ""
      ].filter(Boolean).join(" · ");
      var thumb = m.cover
        ? '<div class="thumb"><img src="' + esc(m.cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></div>'
        : '<div class="thumb">' + esc((m.name || "?").slice(0, 1)) + "</div>";
      var right = (h.hotIndex !== undefined && h.hotIndex !== null
        ? '<div class="row-num">' + M.fmtNum(h.hotIndex) + '</div><div class="row-cap">昨日指数</div>'
        : '<div class="row-num" style="color:var(--txt4)">—</div><div class="row-cap">昨日指数</div>') +
        '<div class="row-cap2">浏览 ' + (h.views ? M.fmtNum(h.views) : "—") + "</div>";
      return '<div class="row" title="' + esc(tip) + '">' + thumb +
        '<div class="row-main"><div class="row-name"><a href="' + esc(m.url) + '" target="_blank" rel="noopener">' +
        esc(m.name) + "</a></div>" +
        '<div class="row-sub">' + tagType + tagState + esc(sub) + "</div></div>" +
        '<div class="row-right">' + right + "</div></div>";
    }).join("");

    html += '<div class="note">指数取模组页的「昨日指数」，按天更新；总浏览为站点统计。点击模组名可打开百科页面。<br>' +
      "上次抓取：" + esc(state.dataAt ? M.ago(state.dataAt) : "—") + (state.tempActive
        ? "。临时查看本页作者，离开本页后恢复绑定的作者，绑定不会被改动。"
        : "。点「重新抓取分析」可手动更新。") + "</div>";
    return html;
  }

  function chip(key, label) {
    return '<button class="chip' + (state.sortMods === key ? " on" : "") + '" data-act="sort" data-key="' + key + '">' + label + "</button>";
  }

  function renderComments() {
    var html = "";
    if (state.commentBusy) {
      html += '<div class="note" style="margin:0 0 8px">正在读取评论 ' + state.commentDone + "/" + state.commentTotal + " 个模组…</div>";
    }

    var options = ['<option value="all">全部模组</option>'].concat(state.mods.map(function (m) {
      return '<option value="' + esc(m.id) + '"' + (state.commentFilter === String(m.id) ? " selected" : "") + ">" + esc(m.name) + "</option>";
    })).join("");

    html += '<select class="sel" data-act="filter">' + options + "</select>" +
      '<div class="sorts">' +
      '<button class="chip' + (state.commentSort === "timeDesc" ? " on" : "") + '" data-act="csort" data-key="timeDesc">最新在前</button>' +
      '<button class="chip' + (state.commentSort === "timeAsc" ? " on" : "") + '" data-act="csort" data-key="timeAsc">最早在前</button>' +
      '<button class="chip' + (state.commentSort === "modOrder" ? " on" : "") + '" data-act="csort" data-key="modOrder">按模组顺序</button>' +
      "</div>";

    var list = collectComments();
    if (!list.length) {
      if (!state.commentBusy) {
        if (state.fetching || state.hotState === "loading") {
          html += '<div class="empty">正在读取项目列表与热度，稍后自动加载评论…</div>';
        } else if (!state.mods.length) {
          html += '<div class="empty">' + (state.dataAt ? "这个作者没有项目，暂无评论。" : "还没有项目列表，请先抓取作者数据。") + "</div>";
        } else {
          html += '<div class="empty">还没有评论数据。<br>' +
            '<button class="btn ghost sm" data-act="reload-comments" style="margin-top:8px">读取评论</button></div>';
        }
      }
      return html;
    }

    var shown = list.slice(0, state.commentVisible);
    html += shown.map(function (r) {
      var replies = r.replies ? '<span class="cmt-reply">' + r.replies + " 回复</span>" : "";
      var timeText = r.ts ? M.ago(r.ts) : (r.time || "");
      var href = M.BASE + "/class/" + r.modId + ".html#mcam-comment" + (r.id ? "-" + r.id : "");
      return '<a class="cmt" href="' + esc(href) + '" target="_blank" rel="noopener" title="打开该模组页并定位这条评论">' +
        '<div class="cmt-top">' +
        '<span class="cmt-mod">' + esc(r.modName) + "</span>" +
        '<span class="cmt-user">' + esc(r.user.name) + "</span>" +
        '<span class="cmt-time" title="' + esc(r.time || "") + '">' + esc(timeText) + "</span>" + replies +
        '</div><div class="cmt-text">' + esc(r.text) + "</div></a>";
    }).join("");

    var loaded = list.length;
    var total = 0;
    Object.keys(state.comments).forEach(function (id) {
      if (state.commentFilter !== "all" && String(id) !== state.commentFilter) return;
      total += state.comments[id].total || 0;
    });

    html += '<div class="note">已加载 ' + loaded + " 条" + (total > loaded ? "（各模组最新一页，共 " + total + " 条）" : "") +
      "。每个模组最多读取 " + COMMENT_PAGE_MAX + " 页。</div>";

    if (loaded < total || state.commentVisible < loaded) {
      html += '<div class="actions"><button class="btn ghost sm" data-act="more-comments"' +
        (state.commentBusy ? " disabled" : "") + ">加载更多</button></div>";
    }
    return html;
  }

  function renderReview() {
    var r = state.review;
    if (!r.at) {
      if (state.reviewBusy) return '<div class="empty">正在读取审核列表…</div>';
      var errHtml = r.error ? '<div class="alert" style="margin-bottom:9px">' + esc(r.error) + "</div>" : "";
      return errHtml + '<div class="empty">还没有读取审核列表。<br>' +
        '<button class="btn ghost sm" data-act="reload-review" style="margin-top:10px">读取审核列表</button></div>';
    }
    var counts = { waiting: 0, passed: 0, rejected: 0, other: 0 };
    r.items.forEach(function (it) {
      if (it.kind === "waiting") counts.waiting++;
      else if (it.kind === "passed") counts.passed++;
      else if (it.kind === "rejected") counts.rejected++;
      else counts.other++;
    });

    var html = '<div class="kpis">' +
      kpi("待审核", String(counts.waiting), "审核中的提交") +
      kpi("已通过", String(counts.passed), "最近 100 条内") +
      kpi("已退回", String(counts.rejected), "需要修改") +
      kpi("其他", String(counts.other), "撤回 / 未知状态") +
      "</div>";

    html += '<div class="actions">' +
      '<button class="btn" data-act="urge-all"' + (state.urging || !urgeTargets().length ? " disabled" : "") + ">" +
      (state.urging ? "催审中…" : "一键催审") + "</button>" +
      '<button class="btn ghost" data-act="urge-stop"' + (state.urging ? "" : " disabled") + ">停止</button>" +
      '<button class="btn ghost" data-act="reload-review"' + (state.reviewBusy ? " disabled" : "") + ">刷新列表</button>" +
      "</div>" +
      '<label class="opts"><input type="checkbox" data-act="skip-cool"' + (state.skipCooling ? " checked" : "") + ">跳过 1 小时内已催过的项</label>";

    if (state.urging || state.urgeLogs.length) {
      html += '<div class="stats"><span class="ok">成功 <b>' + state.urgeOk + "</b></span>" +
        '<span class="fail">失败 <b>' + state.urgeFail + "</b></span>" +
        '<span class="skip">跳过 <b>' + state.urgeSkip + "</b></span>" +
        '<span style="margin-left:auto">' + state.urgeDone + " / " + state.urgeTotal + "</span></div>";
      html += '<div class="logs">' + state.urgeLogs.slice(-40).map(function (l) {
        return '<div class="log ' + esc(l.kind) + '"><span class="dot"></span><span class="nick">' +
          esc(l.nick) + '</span><span class="msg">' + esc(l.text) + "</span></div>";
      }).join("") + "</div>";
    }

    if (state.reviewBusy) {
      html += '<div class="empty">正在读取审核列表…</div>';
      return html;
    }

    if (r.error) {
      html += '<div class="alert" style="margin-top:10px">' + esc(r.error) + "</div>";
      html += '<div class="actions"><a class="btn ghost sm" href="' + esc(M.VERIFY_URL) + '" target="_blank" rel="noopener">打开审核列表页</a></div>';
      if (!r.items.length) return html;
    }

    if (!r.items.length) {
      html += '<div class="empty">没有读到审核项。<br>' +
        '<button class="btn ghost sm" data-act="reload-review" style="margin-top:8px">重新读取</button></div>';
      return html;
    }

    html += r.items.map(function (it) {
      var cool = it.id ? coolingReason(it.id) : "";
      var actionable = !!it.id && it.urgent;
      var can = actionable && !state.urging && !cool;
      var label = cool ? "冷却中" : "催审";
      var statusLine = it.status + (it.time ? " · " + it.time : "") + (it.nick ? " · " + it.nick : "");
      var action = "";
      if (actionable) {
        action = '<button class="mini" data-act="urge" data-id="' + esc(it.id) + '"' + (can ? "" : " disabled") + ">" + label + "</button>";
      } else if (it.kind === "waiting") {
        action = '<span class="mini muted" title="站点没有给出催审按钮：可能未满 24 小时、已催过，或当日催审额度已用完">站内不可催</span>';
      }
      return '<div class="rv"><span class="rv-dot ' + esc(it.kind) + '"></span>' +
        '<div class="rv-main"><div class="rv-desc">' + esc(it.action || it.snippet || "（无描述）") + "</div>" +
        '<div class="rv-sub">' + esc(statusLine) + "</div></div>" + action + "</div>";
    }).join("");

    if (!urgeTargets().length && counts.waiting) {
      html += '<div class="note">站点的催审按钮当前全部不可用（未满 24 小时、已催过或当日额度用尽），面板不会绕过站点限制。</div>';
    }

    html += '<div class="note">审核状态与条目来自站点审核列表（最近 100 条，只显示我提交的），上次读取：' + esc(r.at ? M.ago(r.at) : "—") +
      "。打开「审核」页签时自动读取，点「刷新列表」可手动更新；数据不存本机。催审只在站点给出催审按钮时可用：提交满 24 小时后可催，之后每小时一次。</div>";
    return html;
  }

  function renderSetup() {
    var d = state.author;
    return '<div class="setup">' +
      (d
        ? '<p>当前作者：<b>' + esc(d.name) + "</b>（ID " + esc(d.id) + "）</p>"
        : "<p>填写 MC百科作者的主页 ID 或链接。面板只使用这里保存的作者，不会因为打开别的作者主页而切换。</p>") +
      '<input class="txt" id="mcam-input" placeholder="作者 ID 或主页链接，例如 <author-id>" value="' +
      esc(state.setupValue || (d ? d.id : "")) + '" spellcheck="false">' +
      '<div class="err" id="mcam-err"></div>' +
      '<div style="display:flex;gap:8px;margin-top:10px">' +
      '<button class="btn" data-act="save">保存并抓取分析</button>' +
      (d ? '<button class="btn ghost" data-act="back">返回面板</button>' : "") +
      "</div>" +
      '<div class="hint">· 作者主页地址形如 <b>www.mcmod.cn/author/&lt;author-id&gt;.html</b>，把其中数字填进来即可。<br>' +
      "· 保存后会记住这个作者，之后打开任何页面都默认用它并自动读取；在其他作者主页可点「临时抓取分析」临时查看，不会改绑定。<br>" +
      "· 只读取公开页面与站点公开接口；催审使用你已登录的账号。</div>" +
      "</div>";
  }

  function renderBody() {
    if (state.mode === "loading") return '<div class="empty">正在读取作者主页…</div>';
    if (state.mode === "setup") return renderSetup();
    if (state.mode === "error") {
      return '<div class="empty">' + esc(state.error || "出错了") + '<br><br>' +
        '<button class="btn ghost" data-act="settings">换一个作者</button></div>';
    }
    var alert = state.error ? '<div class="alert">' + esc(state.error) + "</div>" : "";
    if (state.tab === "comments") return alert + renderComments();
    if (state.tab === "review") return alert + renderReview();
    return alert + renderMods();
  }

  /* 只有当前页面是「其他作者」的主页时才出现：临时抓取本页作者，不保存、不改绑定 */
  function renderTempBar() {
    if (state.mode !== "main" || !state.boundAuthor) return "";
    if (state.tempActive) {
      return '<div class="tempbar"><span class="t">临时查看本页作者 <b>' + esc(state.author.name) + "</b>（ID " + esc(state.author.id) +
        "），未更改绑定；离开本页后恢复绑定的作者。</span>" +
        '<button class="mini" data-act="back-bound">返回绑定作者</button></div>';
    }
    if (state.pageAuthorId && String(state.pageAuthorId) !== String(state.boundAuthor.id)) {
      return '<div class="tempbar"><span class="t">本页是其他作者（ID ' + esc(state.pageAuthorId) + "）。可临时抓取分析本页作者，不改绑定。</span>" +
        '<button class="mini" data-act="temp-fetch">临时抓取分析</button></div>';
    }
    return "";
  }

  function render() {
    renderPill();
    var body = shadow.querySelector(".body");
    if (body) lastScroll = body.scrollTop;

    if (state.collapsed) {
      panel.classList.add("hide");
      return;
    }
    panel.classList.remove("hide");
    positionPanel();

    var tabs = state.mode === "main"
      ? '<div class="tabs">' +
        [["mods", "模组"], ["comments", "评论"], ["review", "审核"]].map(function (t) {
          return '<button class="tab' + (state.tab === t[0] ? " on" : "") + '" data-act="tab" data-tab="' + t[0] + '">' + t[1] + "</button>";
        }).join("") + "</div>"
      : "";

    panel.innerHTML = renderHead() + renderTempBar() + tabs + '<div class="body">' + renderBody() + "</div>" +
      '<div class="foot"><span>数据：MC百科页面 · 本机只保存默认作者</span><span>' +
      (state.review.at ? "审核读取 " + M.ago(state.review.at) : "MC百科作者工具") + "</span></div>";

    var nb = shadow.querySelector(".body");
    if (nb) nb.scrollTop = resetScroll ? 0 : lastScroll;
    resetScroll = false;

    var input = shadow.getElementById("mcam-input");
    if (input) input.addEventListener("keydown", function (e) { if (e.key === "Enter") submitSetup(); });
  }

  /* ---------- 交互 ---------- */
  async function submitSetup() {
    var input = shadow.getElementById("mcam-input");
    var raw = input ? input.value.trim() : state.setupValue;
    var id = cleanAuthorId(raw);
    var errEl = shadow.getElementById("mcam-err");
    if (!id) {
      if (errEl) errEl.textContent = "请填写作者 ID，或作者主页链接";
      return;
    }
    state.setupValue = raw;
    state.tab = "mods";
    await loadAuthor(id, { analyze: true, fresh: true });
  }

  function cleanAuthorId(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    var m = /author\/(\d+)/.exec(s);
    if (m) return m[1];
    if (/^\d+$/.test(s)) return s;
    return "";
  }

  function reloadAll() {
    if (!state.author || state.fetching || state.hotState === "loading") return;
    loadAuthor(state.author.id, { analyze: true, temp: state.tempActive });
  }

  panel.addEventListener("click", function (e) {
    var el = e.target.closest("[data-act]");
    if (!el) return;
    var act = el.getAttribute("data-act");

    if (act === "close") { state.collapsed = true; render(); return; }
    if (act === "theme") {
      state.theme = state.theme === "light" ? "dark" : "light";
      wrap.dataset.theme = state.theme;
      render();
      return;
    }
    if (act === "refresh") { reloadAll(); return; }
    if (act === "temp-fetch") {
      if (!state.pageAuthorId) return;
      state.tab = "mods";
      loadAuthor(state.pageAuthorId, { analyze: true, fresh: true, temp: true });
      return;
    }
    if (act === "back-bound") {
      if (!state.boundAuthor) return;
      state.tab = "mods";
      loadAuthor(state.boundAuthor.id, { analyze: true, fresh: true });
      return;
    }
    if (act === "settings") { state.setupValue = ""; state.mode = "setup"; render(); return; }
    if (act === "back") { state.mode = "main"; render(); return; }
    if (act === "save") { submitSetup(); return; }
    if (act === "tab") {
      state.tab = el.getAttribute("data-tab");
      resetScroll = true;
      render();
      if (state.tab === "comments") {
        if (!state.mods.length && !state.dataAt && !state.fetching) reloadAll();
        else if (!Object.keys(state.comments).length) loadComments();
      }
      if (state.tab === "review" && !state.review.at) loadReview();
      return;
    }
    if (act === "sort") { state.sortMods = el.getAttribute("data-key"); render(); return; }
    if (act === "csort") { state.commentSort = el.getAttribute("data-key"); state.commentVisible = 30; render(); return; }
    if (act === "reload-comments") { loadComments(true); return; }
    if (act === "more-comments") { loadMoreComments(); return; }
    if (act === "reload-review") { loadReview(); return; }
    if (act === "urge-all") { urgeMany(urgeTargets()); return; }
    if (act === "urge-stop") { state.urgeStop = true; render(); return; }
    if (act === "urge") {
      var id = el.getAttribute("data-id");
      if (id) urgeMany([id]);
      return;
    }
  });

  panel.addEventListener("change", function (e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var act = el.getAttribute("data-act");
    if (act === "filter") {
      state.commentFilter = el.value;
      state.commentVisible = 30;
      if (el.value !== "all" && !state.comments[el.value]) loadComments();
      render();
      return;
    }
    if (act === "skip-cool") {
      state.skipCooling = !!el.checked;
      render();
    }
  });

  function toast(text, ms) {
    var box = document.createElement("div");
    box.style.cssText = "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483001;" +
      "padding:9px 15px;border-radius:10px;background:rgba(17,24,39,.92);color:#fff;font:12.5px/1.5 system-ui,sans-serif;" +
      "box-shadow:0 10px 26px rgba(15,23,42,.28);opacity:0;transition:opacity .2s ease;max-width:70vw";
    box.textContent = text;
    document.documentElement.appendChild(box);
    requestAnimationFrame(function () { box.style.opacity = "1"; });
    setTimeout(function () {
      box.style.opacity = "0";
      setTimeout(function () { box.remove(); }, 240);
    }, ms || 2600);
  }

  /* ---------- 启动 ---------- */
  /* 评论行点击后会打开 /class/<id>.html#mcam-comment-<评论 id>，这里负责滚动并高亮那条评论 */
  function followCommentHash() {
    var m = /^#mcam-comment(?:-(\d+))?$/.exec(location.hash || "");
    if (!m) return;
    var cid = m[1] || "";
    var tries = 0;
    var timer = setInterval(function () {
      var block = document.querySelector(".common-comment-block");
      if (block && /短评加载中/.test(block.textContent)) {
        block.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      var row = null;
      if (cid) {
        var idInput = document.querySelector('.comment-row .comment-id[value="' + cid + '"]');
        if (idInput) row = idInput.closest(".comment-row");
      }
      if (row) {
        clearInterval(timer);
        row.scrollIntoView({ block: "center", behavior: "smooth" });
        row.style.boxShadow = "0 0 0 2px #3ba7ff";
        row.style.borderRadius = "8px";
        setTimeout(function () { row.style.boxShadow = ""; row.style.borderRadius = ""; }, 2600);
      } else if (!cid && block) {
        clearInterval(timer);
        block.scrollIntoView({ block: "start", behavior: "smooth" });
      } else if (cid && ++tries > 40) {
        clearInterval(timer);
      }
    }, 250);
  }

  async function init() {
    /* 旧版本留下的快照 / 缓存 / 界面状态一律清掉：本机只保留默认作者 */
    try {
      if (chrome.storage.local.remove) {
        chrome.storage.local.remove(["mcam:snapshot", "mcam:hot", "mcam:review", "mcam:urge"]).catch(function () {});
      }
    } catch (e) {}
    try {
      localStorage.removeItem("mcam:pos");
      localStorage.removeItem("mcam:theme");
    } catch (e) {}

    var got = await storeGet([AUTHOR_KEY]);
    var savedAuthor = got[AUTHOR_KEY];
    state.pageAuthorId = detectPageAuthorId();

    if (savedAuthor && savedAuthor.id) {
      state.boundAuthor = { id: String(savedAuthor.id), name: savedAuthor.name || String(savedAuthor.id) };
      state.author = state.boundAuthor;
      state.mode = "main";
    } else {
      state.mode = "setup";
      state.collapsed = false;
    }

    /* 正好在「只显示我提交的」审核列表页时，顺手读取页面上的列表（只在内存里，不额外发请求） */
    if (isSelfOnlyPage()) {
      var capture = function () {
        var live = scanLiveVerify();
        if (!live.length) return false;
        state.review = { items: live, at: Date.now(), source: "page", error: "" };
        render();
        return true;
      };
      if (!capture()) setTimeout(capture, 2000);
    }

    render();
    /* 绑定作者自动读取；只有本页是其他作者时，才需要手动点「临时抓取分析」 */
    if (state.boundAuthor) await loadAuthor(state.boundAuthor.id, { analyze: true });
  }

  render();
  init();
  followCommentHash();
  window.addEventListener("hashchange", followCommentHash);
})();
