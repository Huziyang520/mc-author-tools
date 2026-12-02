/* 内容脚本：CurseForge 作者后台注入浮动胶囊 + 分析面板（Shadow DOM）。
   数据全部来自作者后台自身的 _api 接口（站点登录态），不做本地快照。 */
(function () {
  "use strict";

  if (window.top !== window) return;
  if (window.__cfdashInjected) return;
  window.__cfdashInjected = true;

  var S = window.CFDStats;
  var HOST_ID = "cfdash-host";
  var POS_KEY = "cfdash:pills";
  var THEME_KEY = "cfdash:theme";

  var API = {
    projects: "/_api/projects?filter=" + encodeURIComponent('{"amOwner":true,"status":4}') +
      "&range=" + encodeURIComponent("[0,999]") +
      "&sort=" + encodeURIComponent('["totalDownloads","DESC"]'),
    query: function (id) { return "/_api/statistics-new/queries/" + id; },
    versions: function (id) { return "/_api/project-files/" + id + "/get-game-versions"; }
  };

  var state = {
    mode: "loading", // loading | main | error
    error: "",
    rows: [],
    agg: null,
    versionMap: {},
    verState: "idle", // idle | loading | done
    verDone: 0,
    verTotal: 0,
    tab: "overview",
    sortKey: "total",
    sortDir: -1,
    busy: false,
    collapsed: true,
    theme: "dark",
    at: 0
  };

  var host = document.createElement("div");
  host.id = HOST_ID;
  var shadow = host.attachShadow({ mode: "open" });
  document.documentElement.appendChild(host);

  /* ---------- 样式 ---------- */
  var CSS = `
  :host{all:initial}
  *{box-sizing:border-box;margin:0;padding:0}
  .wrap{position:fixed;right:18px;bottom:18px;z-index:2147483000;
    font:13px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
    color:var(--txt);-webkit-font-smoothing:antialiased;
    --panel-top:rgba(26,29,38,.975);--panel-bot:rgba(16,18,25,.975);
    --line:rgba(255,255,255,.10);--line-soft:rgba(255,255,255,.065);
    --txt:#e9ecf3;--txt2:#cdd3e0;--txt3:#9aa3b6;--txt4:#7f8697;
    --card:rgba(255,255,255,.04);--card-b:rgba(255,255,255,.055);
    --hover:rgba(255,255,255,.045);
    --pill1:#2b3040;--pill2:#191d27;
    --thumb1:#2f3546;--thumb2:#232833;
    --pos:#46d39a;--neg:#ff7b7b;
    --shadow:0 28px 70px rgba(0,0,0,.6);
    --pill-shadow:0 12px 34px rgba(0,0,0,.45);
    --track:rgba(255,255,255,.07);
    --alert-bg:rgba(255,107,107,.12);--alert-b:rgba(255,107,107,.28);--alert-fg:#ffb3b3;
  }
  .wrap[data-theme="light"]{
    --panel-top:rgba(255,255,255,.985);--panel-bot:rgba(246,248,252,.985);
    --line:rgba(20,28,45,.14);--line-soft:rgba(20,28,45,.09);
    --txt:#141a26;--txt2:#2c3444;--txt3:#586174;--txt4:#6c7588;
    --card:rgba(20,28,45,.035);--card-b:rgba(20,28,45,.08);
    --hover:rgba(20,28,45,.05);
    --pill1:#ffffff;--pill2:#eef1f7;
    --thumb1:#e6eaf2;--thumb2:#d9dfea;
    --pos:#0f9d63;--neg:#d64545;
    --shadow:0 22px 60px rgba(20,28,45,.22);
    --pill-shadow:0 10px 26px rgba(20,28,45,.18);
    --track:rgba(20,28,45,.08);
    --alert-bg:rgba(214,69,69,.08);--alert-b:rgba(214,69,69,.3);--alert-fg:#b42318;
  }

  .pill{display:flex;align-items:center;gap:10px;padding:9px 15px 9px 9px;border-radius:999px;
    background:linear-gradient(135deg,var(--pill1),var(--pill2));border:1px solid var(--line);
    box-shadow:var(--pill-shadow);cursor:pointer;user-select:none;
    transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease}
  .pill:hover{transform:translateY(-1px);border-color:rgba(241,100,54,.45)}
  .logo{width:26px;height:26px;border-radius:9px;display:grid;place-items:center;
    background:linear-gradient(135deg,#f16436,#ff9a4d);font-size:13px;font-weight:700;color:#fff;
    box-shadow:0 4px 12px rgba(241,100,54,.35)}
  .pill-text{display:flex;flex-direction:column;line-height:1.15}
  .pill-k{font-size:13px;font-weight:650;letter-spacing:.2px}
  .pill-d{font-size:11px;color:var(--txt4)}
  .pill-d.up{color:var(--pos)}
  .pill-d.down{color:var(--neg)}

  .panel{position:absolute;right:0;bottom:calc(100% + 8px);width:450px;max-height:min(82vh,700px);
    display:flex;flex-direction:column;border-radius:16px;overflow:hidden;
    background:linear-gradient(180deg,var(--panel-top),var(--panel-bot));
    border:1px solid var(--line);box-shadow:var(--shadow);
    backdrop-filter:blur(20px) saturate(1.15);animation:pop .16s ease}
  @keyframes pop{from{opacity:0;transform:translateY(6px) scale(.99)}to{opacity:1;transform:none}}
  .panel.hide{display:none}
  .panel.below{top:calc(100% + 8px);bottom:auto;animation:popDown .16s ease}
  @keyframes popDown{from{opacity:0;transform:translateY(-6px) scale(.99)}to{opacity:1;transform:none}}

  .head{display:flex;align-items:flex-start;gap:10px;padding:14px 14px 10px}
  .head h1{margin:0;font-size:14px;font-weight:700;letter-spacing:.2px;color:var(--txt)}
  .head .sub{margin-top:2px;font-size:11px;color:var(--txt4);max-width:260px;overflow:hidden;
    text-overflow:ellipsis;white-space:nowrap}
  .spacer{flex:1}
  .icon-btn{width:26px;height:26px;border-radius:8px;border:1px solid var(--line);
    background:var(--card);color:var(--txt3);cursor:pointer;display:grid;place-items:center;
    font-size:13px;transition:.15s}
  .icon-btn:hover{background:var(--hover);color:var(--txt)}
  .icon-btn:disabled{opacity:.4;cursor:default}
  .icon-btn svg{width:14px;height:14px;display:block}

  .progress{height:2px;background:var(--track);overflow:hidden}
  .progress i{display:block;height:100%;width:0;background:linear-gradient(90deg,#f16436,#ff9a4d);
    transition:width .3s ease}
  .progress.idle{visibility:hidden}

  .tabs{display:flex;gap:4px;padding:0 10px;border-bottom:1px solid var(--line-soft)}
  .tab{flex:1;padding:9px 0;background:none;border:0;border-bottom:2px solid transparent;
    color:var(--txt4);font-size:12px;font-weight:600;cursor:pointer;transition:.15s;font-family:inherit}
  .tab:hover{color:var(--txt2)}
  .tab.on{color:var(--txt);border-bottom-color:#f16436}

  .body{padding:13px 14px 15px;overflow:auto;flex:1;scrollbar-width:thin;
    scrollbar-color:var(--card-b) transparent}
  .body::-webkit-scrollbar{width:6px}
  .body::-webkit-scrollbar-thumb{background:var(--card-b);border-radius:8px}

  .kpis{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .kpi{padding:12px 13px;border-radius:12px;background:var(--card);
    border:1px solid var(--card-b)}
  .kpi .k{font-size:11px;color:var(--txt3);margin-bottom:4px;display:flex;justify-content:space-between}
  .kpi .v{font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:.2px;color:var(--txt)}
  .kpi .h{font-size:10.5px;color:var(--txt3);margin-top:4px}
  .up{color:var(--pos)}.down{color:var(--neg)}.flat{color:var(--txt4)}

  .meta{display:flex;gap:14px;flex-wrap:wrap;margin:13px 2px 4px;font-size:11px;color:var(--txt3)}
  .meta b{color:var(--txt2);font-weight:600}

  .row{display:flex;align-items:center;gap:10px;padding:9px 8px;border-radius:10px;cursor:default}
  .row:hover{background:var(--hover)}
  .thumb{width:28px;height:28px;border-radius:8px;flex:0 0 auto;overflow:hidden;
    background:linear-gradient(135deg,var(--thumb1),var(--thumb2));display:grid;place-items:center;
    font-size:11px;font-weight:700;color:var(--txt3)}
  .thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .row-main{min-width:0;flex:1}
  .row-name{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--txt)}
  .row-name a{color:inherit;text-decoration:none}
  .row-name a:hover{text-decoration:underline}
  .row-sub{font-size:10.5px;color:var(--txt3);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .row-num{text-align:right;flex:0 0 auto;min-width:66px}
  .row-total{font-size:12.5px;font-weight:650;font-variant-numeric:tabular-nums;color:var(--txt)}
  .row-deltas{display:flex;gap:10px;margin-top:3px;font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
  .dl{display:inline-flex;align-items:baseline;gap:3px}
  .dl i{font-style:normal;font-size:9.5px;color:var(--txt4)}
  .dl.up{color:var(--pos)}.dl.down{color:var(--neg)}.dl.flat{color:var(--txt4)}

  .sorts{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
  .chip{padding:4px 9px;border-radius:999px;border:1px solid var(--line);
    background:var(--card);color:var(--txt3);font-size:11px;cursor:pointer;font-family:inherit}
  .chip.on{background:rgba(241,100,54,.16);border-color:rgba(241,100,54,.45);color:#c2410c}
  .wrap[data-theme="dark"] .chip.on{color:#ffb08b}

  .sec-title{font-size:11px;letter-spacing:.6px;text-transform:uppercase;color:var(--txt4);
    margin:14px 2px 8px;display:flex;justify-content:space-between;align-items:center;gap:8px}
  .sec-title:first-child{margin-top:2px}

  .pri{padding:9px 10px;border-radius:11px;background:var(--card);
    border:1px solid var(--card-b);margin-bottom:7px}
  .pri-top{display:flex;align-items:center;gap:8px}
  .rank{width:18px;height:18px;border-radius:6px;display:grid;place-items:center;font-size:10px;
    font-weight:700;background:rgba(241,100,54,.18);color:#c2410c;flex:0 0 auto}
  .wrap[data-theme="dark"] .rank{color:#ffb08b}
  .pri-name{font-size:12.5px;font-weight:600;flex:1;min-width:0;white-space:nowrap;overflow:hidden;
    text-overflow:ellipsis;color:var(--txt)}
  .pri-score{font-size:11px;color:#c2410c;font-variant-numeric:tabular-nums}
  .wrap[data-theme="dark"] .pri-score{color:#ffb08b}
  .bar{height:4px;border-radius:4px;background:var(--track);margin:7px 0 6px;overflow:hidden}
  .bar i{display:block;height:100%;border-radius:4px;background:linear-gradient(90deg,#f16436,#ff9a4d)}
  .pri-reason{font-size:10.5px;color:var(--txt3);line-height:1.4}

  .ver{display:grid;grid-template-columns:58px 1fr 92px;gap:8px;align-items:center;padding:6px 2px}
  .ver-name{font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--txt2)}
  .ver-bar{height:7px;border-radius:6px;background:var(--track);overflow:hidden}
  .ver-bar i{display:block;height:100%;border-radius:6px;background:linear-gradient(90deg,#4b7bff,#8b5cf6)}
  .ver-meta{text-align:right;font-size:10.5px;color:var(--txt3)}
  .tag{display:inline-block;padding:1px 6px;border-radius:6px;font-size:10px;margin-left:5px;vertical-align:1px}
  .tag.t0{background:rgba(70,211,154,.15);color:#46d39a}
  .tag.t1{background:rgba(255,193,86,.15);color:#ffc156}
  .tag.t2{background:var(--track);color:var(--txt3)}
  .wrap[data-theme="light"] .tag.t0{background:rgba(15,157,99,.12);color:#0f7a4d}
  .wrap[data-theme="light"] .tag.t1{background:rgba(193,120,0,.14);color:#a16207}

  .note{font-size:10.5px;color:var(--txt4);line-height:1.55;margin-top:10px}
  .alert{margin-bottom:10px;padding:8px 10px;border-radius:9px;background:var(--alert-bg);
    border:1px solid var(--alert-b);color:var(--alert-fg);font-size:11px;line-height:1.5}
  .empty{padding:26px 10px;text-align:center;color:var(--txt3);font-size:12px;line-height:1.7}
  .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 16px;
    border-radius:10px;border:0;cursor:pointer;font-size:12.5px;font-weight:600;color:#fff;font-family:inherit;
    background:linear-gradient(135deg,#f16436,#ff9147);box-shadow:0 6px 18px rgba(241,100,54,.28)}
  .btn:hover{filter:brightness(1.06)}
  .btn:disabled{opacity:.55;cursor:default;box-shadow:none}
  .btn.ghost{background:var(--card);border:1px solid var(--line);box-shadow:none;color:var(--txt2)}
  .foot{padding:9px 14px 11px;border-top:1px solid var(--line-soft);
    font-size:10px;color:var(--txt3);display:flex;justify-content:space-between;gap:8px}
  `;

  var styleEl = document.createElement("style");
  styleEl.textContent = CSS;

  var wrap = document.createElement("div");
  wrap.className = "wrap";

  try { state.theme = localStorage.getItem(THEME_KEY) || "dark"; } catch (e) {}
  wrap.dataset.theme = state.theme;

  var ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>';
  var ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  var pill = document.createElement("div");
  pill.className = "pill";
  pill.title = "打开作者工具面板";

  var panel = document.createElement("div");
  panel.className = "panel hide";

  shadow.appendChild(styleEl);
  shadow.appendChild(wrap);
  wrap.appendChild(panel);
  wrap.appendChild(pill);

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function cls(n) { return n > 0 ? "up" : n < 0 ? "down" : "flat"; }

  function ago(ts) { return S.ago(ts, Date.now()); }

  async function api(url, body) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 20000);
    try {
      var res = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        credentials: "include",
        signal: ctl.signal,
        headers: body === undefined
          ? { Accept: "application/json" }
          : { Accept: "application/json", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      var text = await res.text();
      if (res.status === 401 || res.status === 403) throw new Error("未登录或登录已过期，请先登录 CurseForge 作者后台");
      if (!res.ok) {
        if (/^\s*</.test(text)) throw new Error("需要登录 CurseForge 作者后台（接口返回了页面）");
        throw new Error("接口 HTTP " + res.status);
      }
      if (/^\s*</.test(text)) throw new Error("接口返回了页面而不是数据，通常是未登录或站点改版");
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error("接口返回非 JSON（站点可能改版）");
      }
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error("请求超时");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  function qData(json) {
    return (json && json.queryResult && json.queryResult.data) || [];
  }

  /* ---------- 拖拽 / 展开 ---------- */
  function togglePanel() {
    state.collapsed = !state.collapsed;
    render();
  }

  function positionPanel() {
    var r = wrap.getBoundingClientRect();
    var need = Math.min(window.innerHeight * 0.82, 700);
    var roomAbove = r.top - 12;
    var roomBelow = window.innerHeight - r.bottom - 12;
    panel.classList.toggle("below", roomAbove < need && roomBelow > roomAbove);
  }

  (function enableDrag() {
    var dragging = false, moved = false, sx = 0, sy = 0, ox = 0, oy = 0;

    try {
      var saved = JSON.parse(localStorage.getItem(POS_KEY) || "null");
      if (saved && typeof saved.x === "number") {
        var sx0 = Math.min(Math.max(8, saved.x), Math.max(8, window.innerWidth - 140));
        var sy0 = Math.min(Math.max(8, saved.y), Math.max(8, window.innerHeight - 44));
        wrap.style.right = "auto"; wrap.style.left = sx0 + "px";
        wrap.style.top = sy0 + "px"; wrap.style.bottom = "auto";
      }
    } catch (e) {}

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
        var r = wrap.getBoundingClientRect();
        try { localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) })); } catch (err) {}
        return;
      }
      togglePanel();
    });

    pill.addEventListener("pointercancel", function () { dragging = false; });
  })();

  /* ---------- 数据 ---------- */
  async function load() {
    if (state.busy) return;
    state.busy = true;
    state.mode = "loading";
    state.error = "";
    render();

    try {
      var projects = await api(API.projects);
      if (!Array.isArray(projects)) throw new Error("项目列表返回格式异常");
      // 只统计 Minecraft（gameId 432），与后台统计页的 Minecraft 页签口径一致
      projects = projects.filter(function (p) { return p.gameId === undefined || p.gameId === 432; });
      var ids = projects.map(function (p) { return p.id; }).join(",");
      if (!ids) throw new Error("账号下没有已发布的 Minecraft 项目");

      var results = await Promise.all([
        api(API.query(9), { project_ids: ids }),
        api(API.query(8), { project_ids: ids, days_back: "7", days_back_double: "14" }),
        api(API.query(8), { project_ids: ids, days_back: "30", days_back_double: "60" }),
        api(API.query(4), { project_ids: ids, days_back: "1" }),
        api(API.query(4), { project_ids: ids, days_back: "7" }),
        api(API.query(4), { project_ids: ids, days_back: "30" })
      ]);

      var per = {
        1: S.perProjectMap(qData(results[3])),
        7: S.perProjectMap(qData(results[4])),
        30: S.perProjectMap(qData(results[5]))
      };

      state.rows = S.buildRows(projects, per, Date.now());
      state.rows.forEach(function (r) { r.versions = state.versionMap[r.id] || []; });
      state.agg = {
        total: state.rows.reduce(function (s, r) { return s + r.total; }, 0),
        d1: S.periodPair(qData(results[0])),
        d7: S.periodPair(qData(results[1])),
        d30: S.periodPair(qData(results[2])),
        at: Date.now()
      };
      state.mode = "main";
      state.busy = false;
      render();
      loadVersions();
    } catch (e) {
      state.busy = false;
      state.mode = "error";
      state.error = (e && e.message) || "读取作者后台数据失败";
      render();
    }
  }

  async function loadVersions() {
    if (state.verState === "loading") return;
    var todo = state.rows.filter(function (r) { return !r.empty && !state.versionMap[r.id]; });
    if (!todo.length) {
      state.verState = "done";
      render();
      return;
    }
    state.verState = "loading";
    state.verDone = 0;
    state.verTotal = todo.length;
    render();

    var i = 0;
    async function worker() {
      while (i < todo.length) {
        var r = todo[i++];
        try {
          var json = await api(API.versions(r.id));
          state.versionMap[r.id] = S.parseVersionTree(json);
        } catch (e) {
          state.versionMap[r.id] = [];
        }
        r.versions = state.versionMap[r.id];
        state.verDone++;
        render();
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    state.verState = "done";
    render();
  }

  /* ---------- 渲染 ---------- */
  function renderPill() {
    var main = "作者工具", sub = "点开查看数据", tone = "";
    if (state.mode === "error") { main = "读取失败"; sub = "点开查看原因"; }
    else if (state.mode === "loading") { main = "同步中"; sub = "读取作者后台"; }
    else if (state.agg) {
      main = S.formatNumber(state.agg.total);
      var d1 = state.agg.d1 && state.agg.d1.cur;
      if (d1 === null || d1 === undefined) sub = "昨日暂无数据";
      else { sub = S.formatSigned(d1) + " 昨日"; tone = cls(d1); }
    }
    pill.innerHTML =
      '<div class="logo">M</div>' +
      '<div class="pill-text"><span class="pill-k">' + esc(main) + "</span>" +
      '<span class="pill-d ' + tone + '">' + esc(sub) + "</span></div>";
  }

  function renderHead() {
    var pct = state.verTotal ? Math.round((state.verDone / state.verTotal) * 100) : 0;
    return (
      '<div class="head">' +
      '<div><h1>MC作者工具</h1><div class="sub">' +
      (state.mode === "main"
        ? "CurseForge · " + (state.agg.at ? ago(state.agg.at) + "更新" : "等待同步")
        : "CurseForge 作者后台") +
      "</div></div><div class=\"spacer\"></div>" +
      '<button class="icon-btn" id="cfd-refresh" title="立即刷新"' + (state.busy ? " disabled" : "") + ">⟳</button>" +
      '<button class="icon-btn" id="cfd-theme" title="日间 / 夜间">' + (state.theme === "light" ? ICON_MOON : ICON_SUN) + "</button>" +
      '<button class="icon-btn" id="cfd-close" title="收起">✕</button>' +
      "</div>" +
      '<div class="progress' + (state.verState === "loading" ? "" : " idle") + '"><i style="width:' +
      (state.verState === "loading" ? Math.max(4, pct) : 0) + '%"></i></div>'
    );
  }

  function kpi(label, value, hint, tone) {
    return (
      '<div class="kpi"><div class="k"><span>' + esc(label) + "</span></div>" +
      '<div class="v ' + (tone || "") + '">' + esc(value) + "</div>" +
      '<div class="h">' + esc(hint || "") + "</div></div>"
    );
  }

  function renderOverview(c) {
    var a = state.agg;
    var d1 = a.d1, d7 = a.d7, d30 = a.d30;
    var newest = 0;
    state.rows.forEach(function (r) {
      var t = r.lastRelease ? Date.parse(r.lastRelease) : 0;
      if (t > newest) newest = t;
    });

    return '<div class="kpis">' +
      kpi("总下载", S.formatNumber(a.total), c.projectCount + " 个项目 · " + c.withFiles + " 个有文件") +
      kpi("昨日", S.formatSigned(d1.cur), d1.pct === null ? "站点暂无对比数据" : S.formatPct(d1.pct) + " 较上周同日", d1.cur === null ? "flat" : cls(d1.cur)) +
      kpi("近 7 日", S.formatSigned(d7.cur), d7.pct === null ? "站点暂无对比数据" : S.formatPct(d7.pct) + " 较前 7 日", d7.cur === null ? "flat" : cls(d7.cur)) +
      kpi("近 30 日", S.formatSigned(d30.cur), d30.pct === null ? "站点暂无对比数据" : S.formatPct(d30.pct) + " 较前 30 日", d30.cur === null ? "flat" : cls(d30.cur)) +
      "</div>" +
      '<div class="meta"><span>昨日有增长 <b>' + c.growing + "</b></span>" +
      "<span>最近发布 <b>" + (newest ? ago(newest) : "—") + "</b></span>" +
      "<span>数据来源 <b>作者后台</b></span></div>" +
      '<div class="sec-title"><span>昨日增长最快</span><span>昨日</span></div>' +
      renderTopGrowth(c);
  }

  function renderTopGrowth(c) {
    var rows = c.rows.filter(function (r) { return (r.d1 || 0) > 0; })
      .sort(function (a, b) { return (b.d1 || 0) - (a.d1 || 0); }).slice(0, 5);
    if (!rows.length) return '<div class="empty">昨日没有项目增长。</div>';
    return rows.map(function (r) { return rowHtml(r, "delta1"); }).join("");
  }

  function rowHtml(r, mode) {
    var initial = (r.name || "?").slice(0, 1).toUpperCase();
    var thumb = r.thumb
      ? '<div class="thumb"><img src="' + esc(r.thumb) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></div>'
      : '<div class="thumb">' + esc(initial) + "</div>";
    var sub;
    if (r.empty) sub = "尚未发布文件";
    else if (r.lastRelease) sub = "最近发布 " + r.lastRelease.slice(0, 10) + " · " + (r.staleDays === 0 ? "今天" : r.staleDays + " 天前");
    else sub = "最近更新 " + (r.lastUpdated ? r.lastUpdated.slice(0, 10) : "—");

    function delta(tag, v, pct) {
      var c = v === null ? "flat" : cls(v);
      var txt = v === null ? "—" : S.formatSigned(v);
      var tip = v === null ? tag + "数据缺失" : tag + "下载 " + S.formatSigned(v) + (pct !== null && pct !== undefined ? "（" + S.formatPct(pct) + "）" : "");
      return '<span class="dl ' + c + '" title="' + esc(tip) + '"><i>' + tag + "</i>" + esc(txt) + "</span>";
    }

    var deltas = '<div class="row-deltas">' +
      delta("昨日", r.d1, r.pct1) +
      delta("7日", r.d7, r.pct7) +
      delta("30日", r.d30, r.pct30) +
      "</div>";

    var name = r.url
      ? '<a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.name) + "</a>"
      : esc(r.name);
    return '<div class="row">' + thumb +
      '<div class="row-main"><div class="row-name">' + name + '</div><div class="row-sub">' + esc(sub) + "</div>" + deltas + "</div>" +
      '<div class="row-num"><div class="row-total">' + S.formatNumber(r.total) + "</div></div></div>";
  }

  function renderProjects(c) {
    var keys = [["total", "总下载"], ["d1", "昨日"], ["d7", "7 日"], ["d30", "30 日"], ["stale", "最久未更"]];
    var chips = keys.map(function (k) {
      return '<button class="chip' + (state.sortKey === k[0] ? " on" : "") + '" data-sort="' + k[0] + '">' + k[1] + "</button>";
    }).join("");

    var rows = c.rows.slice().sort(function (a, b) {
      var k = state.sortKey, va, vb;
      if (k === "stale") { va = a.staleDays === null ? -1 : a.staleDays; vb = b.staleDays === null ? -1 : b.staleDays; }
      else if (k === "d1") { va = a.d1 === null ? -1e9 : a.d1; vb = b.d1 === null ? -1e9 : b.d1; }
      else if (k === "d7") { va = a.d7 === null ? -1e9 : a.d7; vb = b.d7 === null ? -1e9 : b.d7; }
      else if (k === "d30") { va = a.d30 === null ? -1e9 : a.d30; vb = b.d30 === null ? -1e9 : b.d30; }
      else { va = a.total; vb = b.total; }
      return (va - vb) * state.sortDir;
    });

    return '<div class="sorts">' + chips + "</div>" +
      (rows.length ? rows.map(function (r) { return rowHtml(r, "list"); }).join("")
        : '<div class="empty">作者后台没有返回项目。<br>确认当前账号已发布过项目。</div>') +
      '<div class="note">昨日 / 7 日 / 30 日下载量取自作者后台的下载统计，与后台「Statistics → Downloads」一致。</div>';
  }

  function renderAnalysis(c) {
    var html = '<div class="sec-title"><span>更新优先级</span><span>以下载量为主</span></div>';
    if (!c.priority.length) html += '<div class="empty">需要项目数据才能排序。</div>';
    else {
      html += c.priority.slice(0, 6).map(function (p, i) {
        return '<div class="pri"><div class="pri-top"><span class="rank">' + (i + 1) + "</span>" +
          '<span class="pri-name">' + esc(p.name) + '</span><span class="pri-score">' + p.score.toFixed(2) + "</span></div>" +
          '<div class="bar"><i style="width:' + Math.max(3, Math.round(p.score * 100)) + '%"></i></div>' +
          '<div class="pri-reason">' + esc(p.reason) + "</div></div>";
      }).join("");
    }

    html += '<div class="sec-title"><span>MC 版本覆盖</span><span>' +
      (state.verState === "loading" ? state.verDone + "/" + state.verTotal : "按覆盖项目下载") + "</span></div>";
    if (state.verState === "loading" && !c.versions.length) {
      html += '<div class="empty">正在读取各项目的版本覆盖…</div>';
    } else if (!c.versions.length) {
      html += '<div class="empty">还没有版本覆盖数据。</div>';
    } else {
      var maxDl = c.versions.reduce(function (m, x) { return Math.max(m, x.downloads); }, 0) || 1;
      html += c.versions.slice(0, 8).map(function (v) {
        var tagCls = v.coverPct >= 0.5 ? "t0" : v.coverPct >= 0.25 ? "t1" : "t2";
        return '<div class="ver"><div class="ver-name">' + esc(v.ver) + "</div>" +
          '<div class="ver-bar"><i style="width:' + Math.max(2, Math.round((v.downloads / maxDl) * 100)) + '%"></i></div>' +
          '<div class="ver-meta">' + v.projects + " 项目<span class=\"tag " + tagCls + '">' + Math.round(v.coverPct * 100) + "%</span></div></div>";
      }).join("");
    }

    if (c.gaps.length) {
      html += '<div class="sec-title"><span>建议优先补的版本</span></div>';
      html += c.gaps.map(function (g) {
        return '<div class="pri-reason" style="margin:2px 2px 8px;font-size:11px">' +
          "<b>" + esc(g.ver) + "</b> 缺：" +
          esc(g.projects.map(function (p) { return p.name; }).join("、")) + "</div>";
      }).join("");
    }

    html += '<div class="note">优先级 = 55% 下载体量（按最大项目开方归一）+ 25% 近 7 日下载占存量比例 + 15% 距上次发布天数 + 5% 版本缺口。' +
      "版本覆盖取自各项目的文件版本树；合计下载是「覆盖该版本的项目的总下载」，多版本项目会重复计入。</div>";
    return html;
  }

  function renderBody() {
    if (state.mode === "loading") return '<div class="empty">正在读取作者后台数据…</div>';
    if (state.mode === "error") {
      return '<div class="empty">' + esc(state.error || "出错了") + '<br><br>' +
        '<button class="btn ghost" id="cfd-retry">重试</button><br><br>' +
        '<span style="font-size:11px;color:var(--txt4)">面板需要在已登录的 authors.curseforge.com 页面使用</span></div>';
    }

    var c = S.compute({ rows: state.rows, versionMap: state.versionMap }, Date.now());
    if (state.tab === "projects") return renderProjects(c);
    if (state.tab === "analysis") return renderAnalysis(c);
    return renderOverview(c);
  }

  function render() {
    renderPill();
    if (state.collapsed) { panel.classList.add("hide"); return; }
    panel.classList.remove("hide");
    positionPanel();

    var tabs =
      state.mode === "main"
        ? '<div class="tabs">' +
          [["overview", "总览"], ["projects", "项目"], ["analysis", "分析"]].map(function (t) {
            return '<button class="tab' + (state.tab === t[0] ? " on" : "") + '" data-tab="' + t[0] + '">' + t[1] + "</button>";
          }).join("") + "</div>"
        : "";

    panel.innerHTML = renderHead() + tabs + '<div class="body">' + renderBody() + "</div>" +
      '<div class="foot"><span>数据：CurseForge 作者后台</span><span>' +
      (state.agg && state.agg.at ? "同步于 " + new Date(state.agg.at).toLocaleString("zh-CN", { hour12: false }).slice(5, -3) : "尚未同步") +
      "</span></div>";

    bindEvents();
  }

  function bindEvents() {
    var close = shadow.getElementById("cfd-close");
    if (close) close.onclick = function () { state.collapsed = true; render(); };

    var themeBtn = shadow.getElementById("cfd-theme");
    if (themeBtn) themeBtn.onclick = function () {
      state.theme = state.theme === "light" ? "dark" : "light";
      wrap.dataset.theme = state.theme;
      try { localStorage.setItem(THEME_KEY, state.theme); } catch (e) {}
      render();
    };

    var refresh = shadow.getElementById("cfd-refresh");
    if (refresh) refresh.onclick = function () { state.versionMap = {}; state.verState = "idle"; load(); };

    var retry = shadow.getElementById("cfd-retry");
    if (retry) retry.onclick = function () { load(); };

    shadow.querySelectorAll("[data-tab]").forEach(function (b) {
      b.onclick = function () {
        state.tab = b.getAttribute("data-tab");
        render();
        if (state.tab === "analysis" && state.verState === "idle") loadVersions();
      };
    });

    shadow.querySelectorAll("[data-sort]").forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute("data-sort");
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = -1; }
        render();
      };
    });
  }

  /* ---------- 启动 ---------- */
  render();
  load();
})();
