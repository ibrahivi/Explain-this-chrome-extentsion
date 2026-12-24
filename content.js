/**
 * Content script — injects one extension iframe and updates it in place.
 * State lives on window so re-injecting this file (every click) does not
 * reset the open card or forget where the user dragged it.
 *
 * WHERE TO DEBUG: F12 on the PAGE tab (not the service worker).
 */

(function () {
  console.log("[Explain This] content.js executing");

  const HOST_ID = "explain-this-extension-host";
  const PANEL_VERSION = "3";

  // Persist across re-injections for this page session
  const state = window.__explainThisState || (window.__explainThisState = {});
  if (typeof state.panelReady !== "boolean") state.panelReady = false;
  if (!("pendingMessage" in state)) state.pendingMessage = null;
  if (!("position" in state)) state.position = null; // { left, top } after a drag
  if (typeof state.latestRequestId !== "number") state.latestRequestId = 0;
  if (!("drag" in state)) state.drag = null;

  function clamp(left, top, width, height) {
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    return {
      left: Math.min(Math.max(8, left), maxLeft),
      top: Math.min(Math.max(8, top), maxTop)
    };
  }

  function forceIframeStyle(iframe, lang) {
    const isRtl = lang === "ar";
    const rules = {
      display: "block",
      position: "fixed",
      width: "320px",
      "max-width": "calc(100vw - 48px)",
      height: iframe.dataset.etHeight || "120px",
      "min-height": "80px",
      "z-index": "2147483647",
      margin: "0",
      padding: "0",
      border: "none",
      outline: "none",
      background: "transparent",
      opacity: "1",
      visibility: "visible",
      "pointer-events": "auto",
      transform: "none",
      filter: "none",
      overflow: "hidden",
      "box-sizing": "border-box",
      "color-scheme": "light",
      clip: "auto",
      "clip-path": "none",
      "max-height": "none"
    };

    if (state.position) {
      const width = iframe.getBoundingClientRect().width || 320;
      const height = parseFloat(iframe.dataset.etHeight) || iframe.getBoundingClientRect().height || 120;
      const clamped = clamp(state.position.left, state.position.top, width, height);
      state.position = clamped;
      rules.top = `${clamped.top}px`;
      rules.left = `${clamped.left}px`;
      rules.bottom = "auto";
      rules.right = "auto";
    } else {
      rules.bottom = "24px";
      rules.top = "auto";
      rules.right = isRtl ? "auto" : "24px";
      rules.left = isRtl ? "24px" : "auto";
    }

    Object.entries(rules).forEach(([prop, value]) => {
      iframe.style.setProperty(prop, value, "important");
    });
  }

  function postToPanel(message) {
    const iframe = document.getElementById(HOST_ID);
    if (!iframe || !iframe.contentWindow) return;

    if (!state.panelReady) {
      // Keep only the newest update; the panel applies it when it is ready
      state.pendingMessage = message;
      console.log("[Explain This] Panel not ready yet — queued", message.type);
      return;
    }

    iframe.contentWindow.postMessage(
      { source: "explain-this-host", ...message },
      "*"
    );
    console.log("[Explain This] Posted to panel:", message.type);
  }

  function ensureIframe(lang) {
    state.currentLang = lang || "en";
    let iframe = document.getElementById(HOST_ID);

    if (iframe && iframe.tagName !== "IFRAME") {
      iframe.remove();
      iframe = null;
      state.panelReady = false;
    }

    if (iframe && iframe.dataset.etPanel !== PANEL_VERSION) {
      // One-time reload so an already-open card picks up panel.js changes
      state.panelReady = false;
      iframe.dataset.etPanel = PANEL_VERSION;
      iframe.src = chrome.runtime.getURL("panel.html") + "?v=" + PANEL_VERSION;
    }

    if (!iframe) {
      iframe = document.createElement("iframe");
      iframe.id = HOST_ID;
      iframe.src = chrome.runtime.getURL("panel.html");
      iframe.title = "Explain This";
      iframe.dataset.etPanel = PANEL_VERSION;
      iframe.setAttribute("allowtransparency", "true");
      forceIframeStyle(iframe, state.currentLang);

      if (state.styleObserver) state.styleObserver.disconnect();
      state.styleObserver = new MutationObserver(() => {
        const host = document.getElementById(HOST_ID);
        if (host) forceIframeStyle(host, state.currentLang);
      });
      state.styleObserver.observe(iframe, {
        attributes: true,
        attributeFilter: ["style", "class", "hidden"]
      });

      (document.documentElement || document.body).appendChild(iframe);
      console.log("[Explain This] Iframe mounted");
    } else {
      // Reuse the same card — do not recreate it (keeps position, no flicker)
      forceIframeStyle(iframe, state.currentLang);
      iframe.hidden = false;
      iframe.removeAttribute("hidden");
      try {
        iframe.contentWindow.postMessage({ source: "explain-this-host", type: "PING" }, "*");
      } catch (err) {
        console.warn("[Explain This] Could not ping panel:", err);
      }
    }

    return iframe;
  }

  function pinFromRect(iframe) {
    const rect = iframe.getBoundingClientRect();
    state.position = { left: rect.left, top: rect.top };
    forceIframeStyle(iframe, state.currentLang || "en");
    return rect;
  }

  function onPanelMessage(event) {
    const data = event.data;
    if (!data || data.source !== "explain-this-panel") return;

    if (data.type === "READY") {
      state.panelReady = true;
      console.log("[Explain This] Panel READY");
      if (state.pendingMessage) {
        const msg = state.pendingMessage;
        state.pendingMessage = null;
        postToPanel(msg);
      }
      return;
    }

    if (data.type === "RESIZE" && typeof data.height === "number") {
      const iframe = document.getElementById(HOST_ID);
      if (!iframe || state.drag) return;
      const maxH = Math.max(120, Math.min(560, window.innerHeight - 48));
      const h = Math.min(Math.max(data.height + 4, 80), maxH);
      iframe.dataset.etHeight = `${h}px`;
      forceIframeStyle(iframe, state.currentLang || "en");
      return;
    }

    if (data.type === "CLOSE") {
      const iframe = document.getElementById(HOST_ID);
      if (iframe) iframe.remove();
      state.panelReady = false;
      state.pendingMessage = null;
      state.drag = null;
      if (state.styleObserver) {
        state.styleObserver.disconnect();
        state.styleObserver = null;
      }
      return;
    }

    if (data.type === "DRAG_START") {
      const iframe = document.getElementById(HOST_ID);
      if (!iframe) return;
      const rect = pinFromRect(iframe);
      state.drag = {
        startScreenX: data.screenX,
        startScreenY: data.screenY,
        originLeft: rect.left,
        originTop: rect.top
      };
      return;
    }

    if (data.type === "DRAG_MOVE" && state.drag) {
      moveDrag(data.screenX, data.screenY);
      return;
    }

    if (data.type === "DRAG_END") {
      state.drag = null;
    }
  }

  function moveDrag(screenX, screenY) {
    const iframe = document.getElementById(HOST_ID);
    if (!iframe || !state.drag) return;
    const width = iframe.getBoundingClientRect().width || 320;
    const height = iframe.getBoundingClientRect().height || 120;
    const next = clamp(
      state.drag.originLeft + (screenX - state.drag.startScreenX),
      state.drag.originTop + (screenY - state.drag.startScreenY),
      width,
      height
    );
    state.position = next;
    forceIframeStyle(iframe, state.currentLang || "en");
  }

  // Page-level listeners cover the case where the pointer leaves the iframe
  function onPageMouseMove(event) {
    if (!state.drag) return;
    moveDrag(event.screenX, event.screenY);
  }

  function onPageMouseUp() {
    if (!state.drag) return;
    state.drag = null;
  }

  /**
   * Drop results from an older Explain click if a newer one already started.
   */
  function acceptRequest(message) {
    if (typeof message.requestId !== "number") return true;
    if (message.type === "SHOW_LOADING") {
      state.latestRequestId = message.requestId;
      return true;
    }
    if (message.requestId < state.latestRequestId) {
      console.log("[Explain This] Ignoring stale", message.type, message.requestId);
      return false;
    }
    state.latestRequestId = message.requestId;
    return true;
  }

  async function handleMessage(message) {
    console.log("[Explain This] content handler received:", message?.type, message?.requestId);
    try {
      if (!message || !message.type) {
        return { error: "no message" };
      }
      if (!acceptRequest(message)) {
        return { ignored: true, requestId: message.requestId };
      }

      const stored = await chrome.storage.local.get("theme");
      const theme = stored.theme === "light" || stored.theme === "dark" || stored.theme === "normal"
        ? stored.theme
        : "normal";

      const lang = message.lang || "en";
      ensureIframe(lang);
      postToPanel({ ...message, theme });

      const iframe = document.getElementById(HOST_ID);
      const cs = iframe ? getComputedStyle(iframe) : null;
      return {
        hostExists: Boolean(iframe),
        reused: true,
        theme,
        requestId: message.requestId,
        hostDisplay: cs?.display || null,
        position: state.position,
        panelReady: state.panelReady
      };
    } catch (err) {
      console.error("[Explain This] handleMessage error:", err);
      return { error: String(err) };
    }
  }

  // Always point at the newest handler (script is re-injected on every click)
  window.__explainThisHandle = handleMessage;
  window.__explainThisOnPanelMessage = onPanelMessage;

  if (!window.__explainThisInitialized) {
    window.__explainThisInitialized = true;
    window.addEventListener("message", (event) => {
      if (typeof window.__explainThisOnPanelMessage === "function") {
        window.__explainThisOnPanelMessage(event);
      }
    });
    window.addEventListener("mousemove", onPageMouseMove);
    window.addEventListener("mouseup", onPageMouseUp);
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const handler = window.__explainThisHandle;
      if (typeof handler !== "function") {
        sendResponse({ ok: false });
        return;
      }
      handler(message).then((info) => sendResponse({ ok: true, info }));
      return true;
    });
    console.log("[Explain This] content.js initialized");
  } else {
    console.log("[Explain This] content.js re-injected (card state kept)");
  }
})();
