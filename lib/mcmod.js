/* MC百科数据解析与排序：纯函数，不碰 DOM / 网络。
   输入是站点返回的 HTML / JSON 文本，输出结构化对象，便于在 Node 里直接断言。
   扩展里挂到 globalThis.MCMod。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MCMod = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var BASE = "https://www.mcmod.cn";
  var VERIFY_URL = BASE + "/verify.html?order=createtime&selfonly=1";
  var COMMENT_ROW_URL = BASE + "/frame/comment/CommentRow/";
  var URGE_URL = "/action/edit/doUrge/";

  /* ---------- 文本 ---------- */

  function decodeEntities(s) {
    return String(s == null ? "" : s)
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  }

  /* 去掉标签与脚本，只留可读文本（评论正文是 HTML） */
  function textOf(html) {
    var s = String(html == null ? "" : html);
    s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
    s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
    s = s.replace(/<br\s*\/?>/gi, " ");
    s = s.replace(/<\/(p|div|li|blockquote)>/gi, " ");
    s = s.replace(/<[^>]+>/g, "");
    s = decodeEntities(s);
    return s.replace(/\s+/g, " ").trim();
  }

  function absolute(url) {
    var u = String(url || "").trim();
    if (!u) return "";
    if (/^https?:\/\//i.test(u)) return u;
    if (u.indexOf("//") === 0) return "https:" + u;
    if (u.indexOf("/") === 0) return BASE + u;
    return u;
  }

  function parseNum(s) {
    var t = String(s == null ? "" : s).replace(/[,\s]/g, "");
    var m = /^([\d.]+)(万|亿)?/.exec(t);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    if (m[2] === "万") n *= 1e4;
    if (m[2] === "亿") n *= 1e8;
    return Math.round(n);
  }

  function fmtNum(n) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    n = Math.round(n);
    if (Math.abs(n) >= 1e8) {
      var y = n / 1e8;
      return y.toFixed(y >= 10 ? 1 : 2) + "亿";
    }
    if (Math.abs(n) >= 1e4) {
      var w = n / 1e4;
      return w.toFixed(w >= 1000 ? 0 : w >= 10 ? 1 : 2) + "万";
    }
    return n.toLocaleString("en-US");
  }

  /* "2026-11-14 11:15:28"（站点按本地时区展示）→ 毫秒时间戳 */
  function parseTime(s) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})/.exec(String(s || "").trim());
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
  }

  function ago(ts, now) {
    if (!ts) return "";
    var diff = Math.max(0, (now || Date.now()) - ts);
    var min = Math.round(diff / 60000);
    if (min < 60) return Math.max(1, min) + " 分钟前";
    var h = Math.round(min / 60);
    if (h < 24) return h + " 小时前";
    var d = Math.round(h / 24);
    if (d < 30) return d + " 天前";
    return Math.round(d / 30) + " 个月前";
  }

  /* ---------- 作者主页 ---------- */

  function parseAuthorPage(html) {
    var h = String(html || "");
    var nameM = /<div class="author-name">[\s\S]*?<h5>([^<]*)<\/h5>/.exec(h);
    var avatarM = /<div class="author-user-avatar">[\s\S]*?<img[^>]+src="([^"]+)"/.exec(h);
    var subM = /<span class="subname"><i[^>]*>([^<]*)<\/i>/.exec(h);

    var mods = [];
    var listM = /<div class="author-mods">[\s\S]*?<div class="list"><ul>([\s\S]*?)<\/ul>/.exec(h);
    if (listM) {
      var chunks = listM[1].split('<div class="block">').slice(1);
      chunks.forEach(function (chunk) {
        var linkM = /<a href="\/class\/(\d+)\.html"[^>]*title="([^"]*)"/.exec(chunk);
        if (!linkM) return;
        var id = linkM[1];
        var coverM = /<img[^>]+src="([^"]+)"/.exec(chunk);
        var badgeM = /<span class="badge[^"]*">([^<]*)<\/span>/.exec(chunk);
        var shortM = /<a href="\/class\/\d+\.html"[^>]*>([^<]*)<\/a>/.exec(chunk);
        var roleM = /<div title="([^"]*)" class="position">([^<]*)<\/div>/.exec(chunk);
        mods.push({
          id: id,
          name: shortM ? decodeEntities(shortM[1]) : decodeEntities(linkM[2]),
          fullName: decodeEntities(linkM[2]),
          type: badgeM ? decodeEntities(badgeM[1]) : "模组",
          role: roleM ? decodeEntities(roleM[2]) : "",
          cover: absolute(coverM ? coverM[1] : ""),
          url: BASE + "/class/" + id + ".html"
        });
      });
    }

    if (!nameM && !mods.length) return null;
    return {
      name: nameM ? decodeEntities(nameM[1]) : "",
      subtitle: subM ? decodeEntities(subM[1]) : "",
      avatar: absolute(avatarM ? avatarM[1] : ""),
      mods: mods
    };
  }

  /* ---------- 模组页（热度 / 基本信息） ---------- */

  function grab(re, h, group) {
    var m = re.exec(h);
    return m ? decodeEntities(m[group || 1]) : "";
  }

  function parseClassPage(html) {
    var h = String(html || "");
    var viewsM = /<div title="(\d+)" class="span"[^>]*><p class="n">([^<]*)<\/p><p class="t">总浏览/.exec(h);
    var hotM = /昨日指数:\s*([\d,]+)/.exec(h);
    var avgM = /昨日平均指数:\s*([\d.,]+)/.exec(h);
    var statusM = /<div[^>]*class="class-status[^"]*"[^>]*>([^<]*)<\/div>/.exec(h);
    var sourceM = /<div[^>]*class="class-source[^"]*"[^>]*>([^<]*)<\/div>/.exec(h);
    var ratingM = /<p class="up">([^<]*)<\/p><p class="down">([^<]*)<\/p>/.exec(h);
    var fireM = /<div class="fire">([\s\S]*?)<\/div>/.exec(h);
    var lastEditM = /data-original-title="([\d\-]{8,10} [\d:]{5,8})">最后编辑/.exec(h);
    var firstM = /data-original-title="([\d\-]{8,10} [\d:]{5,8})">收录时间/.exec(h);
    var editM = /编辑次数:\s*(\d+)次/.exec(h);
    var envM = /运行环境:\s*([^<]*)</.exec(h);
    var fillM = /<p class="n">([\d.]+%)<\/p><p class="t">资料填充率/.exec(h);
    var titleM = /<div class="class-title">[\s\S]*?<h3>([^<]*)<\/h3>/.exec(h);
    var shortM = /<span class="short-name">([^<]*)<\/span>/.exec(h);

    if (!titleM && !hotM) return null;
    return {
      name: titleM ? decodeEntities(titleM[1]) : "",
      shortName: shortM ? decodeEntities(shortM[1]) : "",
      status: statusM ? decodeEntities(statusM[1]) : "",
      source: sourceM ? decodeEntities(sourceM[1]) : "",
      hotIndex: hotM ? parseNum(hotM[1]) : null,
      avgIndex: avgM ? parseFloat(avgM[1]) || null : null,
      views: viewsM ? (parseInt(viewsM[1], 10) || null) : null,
      fillRate: fillM ? fillM[1] : "",
      rating: ratingM ? decodeEntities(ratingM[1]).trim() : "",
      ratingTitle: ratingM ? decodeEntities(ratingM[2]).trim() : "",
      fire: fireM ? (fireM[1].match(/fa-fire-alt\son/g) || []).length : 0,
      env: envM ? decodeEntities(envM[1]).trim() : "",
      editCount: editM ? parseInt(editM[1], 10) : null,
      firstEdit: firstM ? firstM[1] : "",
      lastEdit: lastEditM ? lastEditM[1] : ""
    };
  }

  /* ---------- 评论 ---------- */

  function commentRow(item) {
    var t = item && item.time ? item.time.source : "";
    return {
      id: String((item && item.id) || ""),
      user: {
        id: String((item && item.user && item.user.id) || ""),
        name: decodeEntities((item && item.user && item.user.name) || "匿名"),
        avatar: absolute((item && item.user && item.user.avatar && item.user.avatar.img) || ""),
        lv: item && item.user ? item.user.lv : null
      },
      time: t,
      ts: parseTime(t),
      text: textOf((item && item.content) || ""),
      replies: parseInt((item && item.reply_count) || 0, 10) || 0,
      top: /置顶/.test(String((item && item.floor) || "")),
      up: item && item.attitude ? parseInt(item.attitude.up || 0, 10) || 0 : 0
    };
  }

  function parseComments(json) {
    var data = (json && json.data) || {};
    var page = data.page || {};
    var rows = (data.row || []).map(commentRow);
    return {
      state: json && typeof json.state !== "undefined" ? Number(json.state) : null,
      rows: rows,
      total: parseInt(page.total_row, 10) || 0,
      totalPages: parseInt(page.total_page, 10) || 1,
      page: parseInt(page.now_page, 10) || 1
    };
  }

  /* mode: timeDesc（新→旧）| timeAsc（旧→新）| modOrder（按作者页模组顺序，组内新→旧） */
  function sortComments(rows, mode, mods) {
    var order = {};
    (mods || []).forEach(function (m, i) { order[String(m.id)] = i; });
    var list = rows.slice();
    if (mode === "timeAsc") {
      list.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    } else if (mode === "modOrder") {
      list.sort(function (a, b) {
        var oa = order[a.modId] === undefined ? 9999 : order[a.modId];
        var ob = order[b.modId] === undefined ? 9999 : order[b.modId];
        return oa - ob || (b.ts || 0) - (a.ts || 0);
      });
    } else {
      list.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    }
    return list;
  }

  /* ---------- 审核列表 ---------- */

  function statusKind(text) {
    if (/退回/.test(text)) return "rejected";
    if (/通过/.test(text)) return "passed";
    if (/撤回/.test(text)) return "withdrawn";
    if (/审核中|待审核/.test(text)) return "waiting";
    return "unknown";
  }

  function parseVerifyHtml(html) {
    var h = String(html || "");
    var out = {
      ok: true,
      selfOnly: /只显示我提交的/.test(h),
      needLogin: /登录/.test(h) && !/verify-list-list-table/.test(h),
      empty: /选定的条件内没有审核项/.test(h),
      items: []
    };
    var tableM = /<table[^>]*verify-list-list-table[^>]*>([\s\S]*?)<\/table>/.exec(h);
    if (!tableM) return out;

    var body = tableM[1].replace(/<thead[\s\S]*?<\/thead>/i, "");
    var chunks = body.split(/<tr[^>]*>/).slice(1);
    chunks.forEach(function (chunk) {
      if (chunk.indexOf("<td") < 0) return;
      var cells = chunk.split(/<td[^>]*>/).slice(1).map(function (c) {
        return c.split(/<\/td>/)[0];
      });
      if (cells.length < 3) return;

      var nickM = /<a[^>]*href="[^"]*center\.mcmod\.cn[^"]*"[^>]*>([^<]*)<\/a>/.exec(cells[0]);
      var actionText = textOf(cells[1]);
      var timeText = textOf(cells[2]);
      var stateText = cells[3] ? textOf(cells[3]) : "";
      var statusM = /<p class="text-(danger|success|muted|info|warning)[^"]*">([^<]*)</.exec(cells[3] || "");
      var status = statusM ? decodeEntities(statusM[2]) : (stateText.split(" ")[0] || "—");
      // 审核中的条目没有催审按钮时，站点只给「撤回」按钮，data-id 在它身上
      var idM = /data-id="(\d+)"/.exec(chunk) ||
        /(?:nVerifyID|verifyid)\D{0,4}(\d+)/i.exec(chunk);
      var createdM = /创建时间:\s*([\d\-: ]+)/.exec(chunk);
      var urgeM = /class="[^"]*verify-urge-btn[^"]*"/.test(chunk);

      out.items.push({
        id: idM ? idM[1] : "",
        nick: nickM ? decodeEntities(nickM[1]) : "",
        action: actionText,
        status: status,
        kind: statusKind(status),
        time: timeText,
        created: createdM ? createdM[1].trim() : "",
        urgent: urgeM,
        snippet: stateText
      });
    });
    return out;
  }

  /* 汇总模组热度：只统计已取到热度的模组，counted 用于提示覆盖度 */
  function sumHot(mods) {
    var hot = 0, views = 0, counted = 0;
    (mods || []).forEach(function (m) {
      var h = m && m.hot;
      if (!h) return;
      counted++;
      hot += h.hotIndex || 0;
      views += h.views || 0;
    });
    return { hot: hot, views: views, counted: counted };
  }

  return {
    BASE: BASE,
    VERIFY_URL: VERIFY_URL,
    COMMENT_ROW_URL: COMMENT_ROW_URL,
    URGE_URL: URGE_URL,
    decodeEntities: decodeEntities,
    textOf: textOf,
    absolute: absolute,
    parseNum: parseNum,
    fmtNum: fmtNum,
    parseTime: parseTime,
    ago: ago,
    parseAuthorPage: parseAuthorPage,
    parseClassPage: parseClassPage,
    parseComments: parseComments,
    sortComments: sortComments,
    parseVerifyHtml: parseVerifyHtml,
    statusKind: statusKind,
    sumHot: sumHot
  };
});
