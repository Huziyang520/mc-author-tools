/* 指标计算：纯函数，不碰 DOM / 网络。
   数据全部来自 CurseForge 作者后台自身的 _api 接口（不再本地快照）。
   Node 下 require 得到 API，扩展里挂到 globalThis.CFDStats。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CFDStats = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DAY_MS = 86400000;

  function pad(n) { return n < 10 ? "0" + n : String(n); }

  function dateKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function dayStart(ts) {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function parseVer(s) {
    if (typeof s !== "string" || !/^\d+(\.\d+)*$/.test(s)) return null;
    return s.split(".").map(Number);
  }

  function cmpVer(a, b) {
    var A = parseVer(a) || [], B = parseVer(b) || [];
    var n = Math.max(A.length, B.length);
    for (var i = 0; i < n; i++) {
      var x = A[i] || 0, y = B[i] || 0;
      if (x !== y) return x - y;
    }
    return 0;
  }

  function sortVersions(list) {
    return list.slice().sort(cmpVer);
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function formatNumber(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    n = Math.round(n);
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M";
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "K";
    return n.toLocaleString("en-US");
  }

  function formatSigned(n) { return n === null || n === undefined || isNaN(n) ? "—" : (n > 0 ? "+" : "") + formatNumber(n); }

  function formatPct(v) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    var p = v * 100;
    return (p > 0 ? "+" : "") + (Math.abs(p) >= 10 ? p.toFixed(0) : p.toFixed(1)) + "%";
  }

  function daysBetween(aTs, bTs) { return Math.round((dayStart(bTs) - dayStart(aTs)) / DAY_MS); }

  function ago(ts, now) {
    if (!ts) return "";
    var diff = Math.max(0, (now || Date.now()) - ts);
    var min = Math.round(diff / 60000);
    if (min < 60) return Math.max(1, min) + " 分钟前";
    var h = Math.round(min / 60);
    if (h < 24) return h + " 小时前";
    var d = Math.round(h / 24);
    if (d < 31) return d + " 天前";
    return Math.round(d / 30) + " 个月前";
  }

  /* ---------- 站点接口数据 → 行 ---------- */

  /* statistics-new/queries/8、9 返回 [{currentPeriodTotalDownloads, previousPeriodTotalDownloads}] */
  function periodPair(data) {
    var cur = null, prev = null;
    (data || []).forEach(function (d) {
      if (!d) return;
      if (typeof d.currentPeriodTotalDownloads === "number") cur = d.currentPeriodTotalDownloads;
      if (typeof d.previousPeriodTotalDownloads === "number") prev = d.previousPeriodTotalDownloads;
    });
    return { cur: cur, prev: prev, pct: cur !== null && prev ? (cur - prev) / prev : null };
  }

  /* statistics-new/queries/4 返回 [{projectId, total, unique}] → { id: total } */
  function perProjectMap(data) {
    var out = {};
    (data || []).forEach(function (d) {
      if (!d || d.projectId === undefined) return;
      out[String(d.projectId)] = typeof d.total === "number" ? d.total : 0;
    });
    return out;
  }

  function projectUrl(p) {
    if (!p || !p.slug) return "";
    var game = p.gameSlug || "minecraft";
    var cls = p.classSlug || "mc-mods";
    return "https://www.curseforge.com/" + game + "/" + cls + "/" + p.slug;
  }

  function buildRows(rawProjects, per, now) {
    now = now || Date.now();
    per = per || {};
    var d1 = per[1] || {}, d7 = per[7] || {}, d30 = per[30] || {};

    return (rawProjects || []).map(function (p) {
      var id = String(p.id);
      var total = typeof p.totalDownloads === "number" ? p.totalDownloads : 0;
      var lastReleaseTs = p.dateLastReleasedFile ? Date.parse(p.dateLastReleasedFile) : null;
      var v1 = d1[id] === undefined ? null : d1[id];
      var v7 = d7[id] === undefined ? null : d7[id];
      var v30 = d30[id] === undefined ? null : d30[id];
      var base1 = total - (v1 || 0);
      var base7 = total - (v7 || 0);
      var base30 = total - (v30 || 0);

      return {
        id: id,
        name: p.name || id,
        slug: p.slug || "",
        url: projectUrl(p),
        thumb: p.avatarUrl || "",
        total: total,
        d1: v1,
        d7: v7,
        d30: v30,
        pct1: v1 !== null && base1 > 0 ? v1 / base1 : null,
        pct7: v7 !== null && base7 > 0 ? v7 / base7 : null,
        pct30: v30 !== null && base30 > 0 ? v30 / base30 : null,
        lastRelease: p.dateLastReleasedFile || null,
        lastUpdated: p.lastUpdated || null,
        staleDays: lastReleaseTs ? Math.max(0, daysBetween(lastReleaseTs, now)) : null,
        empty: !p.dateLastReleasedFile
      };
    });
  }

  /* 版本覆盖：get-game-versions 返回缩进的树，Minecraft 节点的子节点才是具体版本 */
  function parseVersionTree(json) {
    var out = {};
    var list = Array.isArray(json) ? json : [];
    var i = 0;
    while (i < list.length) {
      var node = list[i] || {};
      var name = String(node.name || "").trim();
      var indent = typeof node.indent === "number" ? node.indent : 0;

      if (indent === 0 && /^Minecraft\s+\S+/i.test(name)) {
        var parent = name.replace(/^Minecraft\s+/i, "").trim();
        var children = [];
        var j = i + 1;
        while (j < list.length && (typeof list[j].indent === "number" ? list[j].indent : 0) > 0) {
          var cn = String((list[j] && list[j].name) || "").trim();
          if (/^\d+(\.\d+)+$/.test(cn)) children.push(cn);
          j++;
        }
        if (children.length) children.forEach(function (c) { out[c] = 1; });
        else if (/^\d+(\.\d+)+$/.test(parent)) out[parent] = 1;
        i = j;
        continue;
      }

      if (indent === 0 && /^\d+(\.\d+)+$/.test(name)) out[name] = 1;
      i++;
    }
    return sortVersions(Object.keys(out));
  }

  function attachVersions(rows, versionMap) {
    rows.forEach(function (r) {
      r.versions = (versionMap && versionMap[r.id]) || [];
    });
    return rows;
  }

  function allVersions(versionMap) {
    var set = {};
    Object.keys(versionMap || {}).forEach(function (id) {
      (versionMap[id] || []).forEach(function (v) { set[v] = 1; });
    });
    return sortVersions(Object.keys(set));
  }

  var WEIGHTS = { downloads: 0.55, trend: 0.25, stale: 0.15, gap: 0.05 };

  function priority(rows, versionMap) {
    var versions = allVersions(versionMap);
    var latest = versions.length ? versions[versions.length - 1] : null;
    var prev = versions.length > 1 ? versions[versions.length - 2] : null;
    var sumTotal = rows.reduce(function (s, r) { return s + (r.total || 0); }, 0);
    var maxTotal = rows.reduce(function (m, r) { return Math.max(m, r.total || 0); }, 0);

    var scored = rows.filter(function (r) { return !r.empty && r.total > 0; }).map(function (r) {
      var dlScore = maxTotal > 0 ? clamp(Math.sqrt((r.total || 0) / maxTotal), 0, 1) : 0;
      var share = sumTotal > 0 ? (r.total || 0) / sumTotal : 0;
      // 7 日下载占存量的比例：10% 记满分（存量大的项目涨 10% 已经是很大体量）
      var trendScore = r.pct7 !== null ? clamp(r.pct7 / 0.10, 0, 1) : 0;
      var staleScore = clamp((r.staleDays === null ? 120 : r.staleDays) / 90, 0, 1);
      var gap = 0;
      if (latest && r.versions && r.versions.length) {
        if (r.versions.indexOf(latest) < 0) gap = 1;
        else if (prev && r.versions.indexOf(prev) < 0) gap = 0.6;
      }

      var score = WEIGHTS.downloads * dlScore + WEIGHTS.trend * trendScore +
        WEIGHTS.stale * staleScore + WEIGHTS.gap * gap;

      var reasons = ["下载 " + formatNumber(r.total) + "（占 " + Math.round(share * 100) + "%）"];
      if (r.d7 !== null && r.d7 > 0) reasons.push("近 7 日 +" + formatNumber(r.d7) + (r.pct7 !== null ? "（" + formatPct(r.pct7) + "）" : ""));
      if (gap) reasons.push((latest || "最新版本") + " 未覆盖");
      if (r.staleDays !== null && r.staleDays >= 30) reasons.push(r.staleDays + " 天未发布");

      return {
        id: r.id, name: r.name, url: r.url, score: Math.round(score * 100) / 100,
        dlScore: dlScore, trendScore: trendScore, staleScore: staleScore, gap: gap,
        share: share, reason: reasons.join(" · "), total: r.total, d7: r.d7
      };
    });

    return scored.sort(function (a, b) { return b.score - a.score; });
  }

  /* 版本覆盖：每个版本被多少项目覆盖、这些项目的合计下载（多版本项目会重复计入） */
  function versionBreakdown(rows, versionMap) {
    var agg = {};
    rows.forEach(function (r) {
      (r.versions || []).forEach(function (v) {
        if (!agg[v]) agg[v] = { ver: v, projects: 0, downloads: 0, lastRelease: null };
        agg[v].projects++;
        agg[v].downloads += r.total || 0;
        if (r.lastRelease && (!agg[v].lastRelease || r.lastRelease > agg[v].lastRelease)) agg[v].lastRelease = r.lastRelease;
      });
    });
    var list = Object.keys(agg).map(function (k) { return agg[k]; }).sort(function (a, b) {
      return b.downloads - a.downloads;
    });
    var totalProjects = rows.filter(function (r) { return r.versions && r.versions.length; }).length || 1;
    list.forEach(function (x) { x.coverPct = x.projects / totalProjects; });
    return list;
  }

  /* 缺版本的「高下载」项目：给出该补谁 */
  function versionGaps(rows, versions) {
    var out = [];
    versions.slice(0, 6).forEach(function (v) {
      var missing = rows.filter(function (r) {
        return r.versions && r.versions.length && r.versions.indexOf(v.ver) < 0 && r.total > 0;
      }).sort(function (a, b) { return b.total - a.total; });
      if (!missing.length) return;
      out.push({ ver: v.ver, share: v.downloads, projects: missing.slice(0, 4) });
    });
    return out.slice(0, 3);
  }

  function compute(state, now) {
    now = now || Date.now();
    var rows = state.rows || [];
    var agg = state.agg || {};
    var versions = versionBreakdown(rows, state.versionMap || {});
    var latest = allVersions(state.versionMap || {}).slice(-1)[0] || null;

    return {
      rows: rows,
      agg: agg,
      priority: priority(rows, state.versionMap || {}),
      versions: versions,
      gaps: versionGaps(rows, versions),
      latestVersion: latest,
      projectCount: rows.length,
      withFiles: rows.filter(function (r) { return !r.empty; }).length,
      growing: rows.filter(function (r) { return (r.d1 || 0) > 0; }).length
    };
  }

  return {
    DAY_MS: DAY_MS,
    dateKey: dateKey,
    dayStart: dayStart,
    parseVer: parseVer,
    cmpVer: cmpVer,
    sortVersions: sortVersions,
    formatNumber: formatNumber,
    formatSigned: formatSigned,
    formatPct: formatPct,
    daysBetween: daysBetween,
    ago: ago,
    periodPair: periodPair,
    perProjectMap: perProjectMap,
    projectUrl: projectUrl,
    buildRows: buildRows,
    parseVersionTree: parseVersionTree,
    attachVersions: attachVersions,
    allVersions: allVersions,
    WEIGHTS: WEIGHTS,
    priority: priority,
    versionBreakdown: versionBreakdown,
    versionGaps: versionGaps,
    compute: compute
  };
});
