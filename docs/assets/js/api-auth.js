/**
 * FrontierPilot 2.0 — Client-side API Auth Interceptor
 * Prompts once for Access PIN / API Key and attaches Bearer auth to /api/* calls.
 */
(function () {
  const STORAGE_KEY = "fp_api_token";
  const origFetch = window.fetch.bind(window);
  let promptInFlight = null;

  function getToken() {
    try {
      return localStorage.getItem(STORAGE_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function setToken(token) {
    try {
      if (token) localStorage.setItem(STORAGE_KEY, token.trim());
      else localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
  }

  window.setFrontierPilotToken = function () {
    const entered = window.prompt("Enter FrontierPilot Access PIN / API Key:");
    if (entered && entered.trim()) {
      setToken(entered.trim());
      return entered.trim();
    }
    return "";
  };

  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const isApi = url.startsWith("/api/") || url.includes("/api/");
    if (!isApi) {
      return origFetch(input, init);
    }

    const opts = Object.assign({}, init || {});
    const headers = new Headers(opts.headers || (typeof input !== "string" && input?.headers) || {});
    const token = getToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    opts.headers = headers;

    let res = await origFetch(input, opts);
    if (res.status === 401) {
      if (!promptInFlight) {
        promptInFlight = Promise.resolve().then(() => window.setFrontierPilotToken());
      }
      const newToken = await promptInFlight;
      promptInFlight = null;
      if (newToken) {
        headers.set("Authorization", `Bearer ${newToken}`);
        opts.headers = headers;
        res = await origFetch(input, opts);
      }
    }
    return res;
  };
})();
