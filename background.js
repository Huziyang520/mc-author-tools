/* 后台：只做 MC百科的跨子域请求代理。
   作者中心等页面（center.mcmod.cn）读 www.mcmod.cn 的公开数据时经这里转发；
   www.mcmod.cn 页面上的请求由内容脚本同源直接发，不经过后台。
   没有定时任务、没有本地快照：CurseForge 面板直接用作者后台自身的接口。 */
"use strict";

const ALLOWED_HOST = /^https:\/\/(www|center)\.mcmod\.cn\//;
const FETCH_TIMEOUT = 20000;

const hasChrome = typeof chrome !== "undefined" && chrome.runtime;

if (hasChrome) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "mcm:fetch") return false;

    (async () => {
      if (!ALLOWED_HOST.test(msg.url || "")) {
        return sendResponse({ ok: false, status: 0, error: "只允许请求 mcmod.cn" });
      }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
      try {
        const headers = { "X-Requested-With": "XMLHttpRequest" };
        if (msg.body) headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
        const res = await fetch(msg.url, {
          method: msg.method || "GET",
          credentials: "include",
          signal: ctl.signal,
          headers,
          body: msg.body || undefined
        });
        const text = await res.text();
        return sendResponse({ ok: res.ok, status: res.status, text });
      } catch (e) {
        return sendResponse({
          ok: false,
          status: 0,
          error: e && e.name === "AbortError" ? "请求超时" : (e && e.message) || "网络错误"
        });
      } finally {
        clearTimeout(timer);
      }
    })();

    return true;
  });
}
