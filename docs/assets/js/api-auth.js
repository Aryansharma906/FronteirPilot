/**
 * FrontierPilot 2.0 — Client-side API Auth Interceptor (Mobile & PWA Safe)
 * Uses a single in-page PIN modal instead of window.prompt() so iOS Safari / Slack
 * WebView never blocks or loops prompts.
 */
(function () {
  const STORAGE_KEY = "fp_api_token";
  const origFetch = window.fetch.bind(window);
  let unlockPromise = null;
  let lastError = "";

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

  function showPinModal(errorMsg) {
    if (unlockPromise) return unlockPromise;

    unlockPromise = new Promise((resolve) => {
      const mount = () => {
        const existing = document.getElementById("fp-pin-gate");
        if (existing) existing.remove();

        const overlay = document.createElement("div");
        overlay.id = "fp-pin-gate";
        overlay.style.cssText =
          "position:fixed;inset:0;z-index:99999;background:rgba(7,9,14,0.88);" +
          "backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);" +
          "display:flex;align-items:center;justify-content:center;padding:20px;";

        overlay.innerHTML = `
          <div style="width:100%;max-width:360px;background:#0f172a;border:1px solid rgba(99,102,241,0.35);border-radius:16px;padding:24px;color:#f8fafc;box-shadow:0 20px 50px rgba(0,0,0,0.6);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
            <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;color:#818cf8;text-transform:uppercase;margin-bottom:6px;">FrontierPilot Security</div>
            <h3 style="margin:0 0 8px 0;font-size:18px;font-weight:700;">Enter Access PIN</h3>
            <p style="margin:0 0 14px 0;font-size:13px;color:#94a3b8;line-height:1.4;">Required once on this device to unlock drafts &amp; career radar.</p>
            <div id="fp-pin-err" style="display:${errorMsg ? "block" : "none"};margin-bottom:10px;padding:8px 10px;border-radius:8px;background:rgba(244,63,94,0.15);border:1px solid rgba(244,63,94,0.4);color:#fda4af;font-size:12px;">${errorMsg || ""}</div>
            <form id="fp-pin-form">
              <input id="fp-pin-input" type="password" inputmode="numeric" autocomplete="current-password" placeholder="Access PIN" style="width:100%;box-sizing:border-box;padding:12px 14px;border-radius:10px;border:1px solid rgba(255,255,255,0.15);background:#07090e;color:#f8fafc;font-size:16px;outline:none;margin-bottom:12px;" />
              <button type="submit" style="width:100%;padding:12px;border:none;border-radius:10px;background:#6366f1;color:#fff;font-weight:600;font-size:15px;cursor:pointer;">Unlock Studio</button>
            </form>
          </div>`;

        document.body.appendChild(overlay);
        const input = document.getElementById("fp-pin-input");
        const form = document.getElementById("fp-pin-form");
        if (input) setTimeout(() => input.focus(), 50);

        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const val = (input?.value || "").trim();
          if (!val) return;
          setToken(val);
          overlay.remove();
          const done = resolve;
          unlockPromise = null;
          done(val);
        });
      };

      if (document.body) mount();
      else document.addEventListener("DOMContentLoaded", mount, { once: true });
    });

    return unlockPromise;
  }

  window.setFrontierPilotToken = function () {
    return showPinModal("");
  };

  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const isApi = url.startsWith("/api/") || url.includes("/api/");
    if (!isApi) {
      return origFetch(input, init);
    }

    const buildOpts = (tok) => {
      const opts = Object.assign({}, init || {});
      const headers = new Headers(
        opts.headers || (typeof input !== "string" && input?.headers) || {}
      );
      if (tok) headers.set("Authorization", `Bearer ${tok}`);
      opts.headers = headers;
      return opts;
    };

    const initialToken = getToken();
    let res = await origFetch(input, buildOpts(initialToken));
    if (res.status === 401) {
      const currentStored = getToken();
      if (currentStored && currentStored !== initialToken) {
        res = await origFetch(input, buildOpts(currentStored));
      } else {
        setToken("");
        lastError = initialToken ? "Incorrect PIN. Please try again." : "";
        const newToken = await showPinModal(lastError);
        lastError = "";
        if (newToken) {
          res = await origFetch(input, buildOpts(newToken));
        }
      }
    } else if (res.ok) {
      lastError = "";
    }
    return res;
  };
})();
