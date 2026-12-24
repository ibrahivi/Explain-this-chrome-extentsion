/**
 * Service worker — owns the context menu and Groq API call.
 *
 * WHERE TO DEBUG THIS FILE:
 * chrome://extensions → Explain This → "service worker" / "Inspect views"
 * → that DevTools console (NOT the page's console).
 */

console.log("[Explain This] Service worker loaded");

const LANGUAGE_NAMES = {
  en: "English",
  tr: "Turkish",
  ar: "Arabic"
};

// Newest in-flight explain per tab. Older fetches are ignored when they finish.
const latestRequestByTab = new Map();
let requestCounter = 0;

// Recreate the menu cleanly on install/update (avoids duplicate-id errors)
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "explain-this",
      title: "Explain This",
      contexts: ["selection"]
    });
    console.log("[Explain This] Context menu created");
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // Keep SW alive by returning a promise from an async IIFE
  handleExplainClick(info, tab).catch((err) => {
    console.error("[Explain This] Unhandled error in click handler:", err);
  });
});

async function handleExplainClick(info, tab) {
  console.log("[Explain This] Context menu clicked", {
    menuItemId: info.menuItemId,
    hasSelection: Boolean(info.selectionText),
    tabId: tab?.id,
    tabUrl: tab?.url
  });

  if (info.menuItemId !== "explain-this") return;

  const selectedText = info.selectionText;
  if (!selectedText) {
    console.error("[Explain This] No selected text on click info");
    return;
  }
  if (!tab?.id) {
    console.error("[Explain This] No tab id — cannot inject into page", tab);
    return;
  }

  const { apiKey, language, showImages } = await chrome.storage.local.get([
    "apiKey",
    "language",
    "showImages"
  ]);
  const lang = language || "en";
  const wantImages = showImages !== false; // on by default

  // This click supersedes any explain already running on the same tab.
  const requestId = ++requestCounter;
  latestRequestByTab.set(tab.id, requestId);
  console.log("[Explain This] Preferences", { lang, hasApiKey: Boolean(apiKey), requestId });

  // Inject content.js, then drive the UI via executeScript (more reliable than
  // sendMessage right after a fresh inject).
  try {
    await injectContentScript(tab.id);
  } catch (err) {
    console.error("[Explain This] Failed to inject content.js into tab", tab.id, err);
    return;
  }

  if (!isLatestRequest(tab.id, requestId)) return;

  await tellContentScript(tab.id, { type: "SHOW_LOADING", lang, requestId });

  if (!apiKey) {
    console.warn("[Explain This] No API key saved");
    if (!isLatestRequest(tab.id, requestId)) return;
    await tellContentScript(tab.id, { type: "SHOW_ERROR", lang, messageKey: "noKey", requestId });
    return;
  }

  let result;
  try {
    result = await getExplanation(selectedText, apiKey, lang);
    if (!isLatestRequest(tab.id, requestId)) {
      console.log("[Explain This] Discarding stale result", requestId);
      return;
    }
    console.log("[Explain This] Got explanation, length:", result.explanation.length, "imageQuery:", result.imageQuery);
    await tellContentScript(tab.id, {
      type: "SHOW_RESULT",
      lang,
      text: result.explanation,
      imagesPending: wantImages,
      requestId
    });
  } catch (err) {
    if (!isLatestRequest(tab.id, requestId)) return;
    console.error("[Explain This] API / explain failed:", err);
    await tellContentScript(tab.id, {
      type: "SHOW_ERROR",
      lang,
      messageKey: "error",
      customMessage: err?.message || undefined,
      requestId
    });
    return;
  }

  if (!wantImages) return;

  // Pictures arrive after the text so the explanation is never held up.
  let images = [];
  try {
    images = await findImages(result.imageQuery || selectedText.slice(0, 80));
  } catch (err) {
    console.warn("[Explain This] Image lookup failed:", err);
  }
  if (!isLatestRequest(tab.id, requestId)) return;
  console.log("[Explain This] Found images:", images.length);
  await tellContentScript(tab.id, { type: "SHOW_IMAGES", lang, images, requestId });
}

function isLatestRequest(tabId, requestId) {
  return latestRequestByTab.get(tabId) === requestId;
}

/** Inject CSS that page stylesheets cannot easily override, then content.js. */
async function injectContentScript(tabId) {
  console.log("[Explain This] Injecting CSS + content.js into tab", tabId);

  // Extension-injected !important CSS — fights Google hiding our host
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      css: `
        #explain-this-extension-host {
          display: block !important;
          position: fixed !important;
          width: 320px !important;
          max-width: calc(100vw - 48px) !important;
          min-height: 80px !important;
          z-index: 2147483647 !important;
          margin: 0 !important;
          padding: 0 !important;
          border: 0 !important;
          background: transparent !important;
          opacity: 1 !important;
          visibility: visible !important;
          pointer-events: auto !important;
          transform: none !important;
          filter: none !important;
          clip: auto !important;
          clip-path: none !important;
          overflow: hidden !important;
        }
        #explain-this-extension-host[hidden] {
          display: block !important;
        }
      `
    });
  } catch (err) {
    console.warn("[Explain This] insertCSS failed (continuing):", err);
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"]
  });
  console.log("[Explain This] content.js inject finished");
}

/**
 * Deliver a message to the content script.
 * Prefer calling window.__explainThisHandle via executeScript so we don't
 * depend on chrome.tabs.sendMessage timing after a fresh inject.
 */
async function tellContentScript(tabId, message) {
  console.log("[Explain This] Telling content script:", message.type, "tab", tabId);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: async (msg) => {
        if (typeof window.__explainThisHandle !== "function") {
          return { ok: false, reason: "handler missing" };
        }
        // handleMessage is async (reads theme from storage)
        const info = await window.__explainThisHandle(msg);
        const host = document.getElementById("explain-this-extension-host");
        const cs = host ? getComputedStyle(host) : null;
        const rect = host ? host.getBoundingClientRect() : null;
        return {
          ok: true,
          info,
          hostExists: Boolean(host),
          tag: host?.tagName || null,
          hostDisplay: cs?.display || null,
          hostPosition: cs?.position || null,
          rect: rect
            ? { w: rect.width, h: rect.height, top: rect.top, left: rect.left }
            : null
        };
      },
      args: [message]
    });
    console.log("[Explain This] Content script call result:", results?.[0]?.result);
  } catch (err) {
    console.error("[Explain This] tellContentScript failed:", err);
  }
}

async function getExplanation(text, apiKey, lang) {
  const languageName = LANGUAGE_NAMES[lang] || "English";
  console.log("[Explain This] Calling Groq API…");

  const prompt =
    `Explain the following text simply, in 2-3 short sentences, in ${languageName}.\n` +
    `Also give a short ENGLISH search term (1-4 words) naming the main concrete subject, ` +
    `suitable for finding a photo or diagram of it on Wikipedia.\n` +
    `Reply with ONLY a JSON object of the form ` +
    `{"explanation": "...", "imageQuery": "..."} and nothing else.\n\n` +
    `Text:\n"${text}"`;

  let response;
  try {
    response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: "openai/gpt-oss-20b",
        messages: [{ role: "user", content: prompt }]
      })
    });
  } catch (err) {
    console.error("[Explain This] fetch() threw:", err);
    throw new Error("Network error talking to Groq.");
  }

  console.log("[Explain This] Groq HTTP status:", response.status);

  let data;
  try {
    data = await response.json();
  } catch (err) {
    console.error("[Explain This] Failed to parse JSON:", err);
    throw new Error("Invalid response from Groq.");
  }

  console.log("[Explain This] Groq response keys:", Object.keys(data || {}));

  if (!response.ok || data.error) {
    const msg = data?.error?.message || `Request failed (${response.status})`;
    throw new Error(msg);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Empty response from the model.");
  }

  return parseModelReply(content);
}

/**
 * The model is asked for JSON, but fall back gracefully if it answers
 * with plain text (or wraps the JSON in a code fence).
 */
function parseModelReply(content) {
  const match = content.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const obj = JSON.parse(match[0]);
      if (typeof obj.explanation === "string" && obj.explanation.trim()) {
        return {
          explanation: obj.explanation.trim(),
          imageQuery: typeof obj.imageQuery === "string" ? obj.imageQuery.trim() : ""
        };
      }
    } catch (_err) {
      // not valid JSON — use the raw text below
    }
  }
  return { explanation: content.trim(), imageQuery: "" };
}

/**
 * Find up to `limit` pictures for a topic. Uses Wikipedia's lead images
 * (most relevant), topped up from Wikimedia Commons. No API key needed.
 * Returns [{ thumb, title, pageUrl }].
 */
async function findImages(query, limit = 3) {
  query = (query || "").trim();
  if (!query) return [];

  const images = [];
  const seen = new Set();
  const add = (thumb, title, pageUrl) => {
    if (!thumb || seen.has(thumb) || images.length >= limit) return;
    seen.add(thumb);
    images.push({ thumb, title, pageUrl });
  };

  try {
    const data = await wikiApi("https://en.wikipedia.org/w/api.php", {
      generator: "search",
      gsrsearch: query,
      gsrlimit: "8",
      prop: "pageimages|info",
      inprop: "url",
      piprop: "thumbnail",
      pithumbsize: "320"
    });
    const pages = (data?.query?.pages || []).slice().sort((a, b) => a.index - b.index);
    pages.forEach((p) => add(p.thumbnail?.source, p.title, p.fullurl));
  } catch (err) {
    console.warn("[Explain This] Wikipedia image search failed:", err);
  }

  if (images.length < limit) {
    try {
      const data = await wikiApi("https://commons.wikimedia.org/w/api.php", {
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: `${query} filetype:bitmap`,
        gsrlimit: String(limit * 2),
        prop: "imageinfo",
        iiprop: "url",
        iiurlwidth: "320"
      });
      const pages = (data?.query?.pages || []).slice().sort((a, b) => a.index - b.index);
      pages.forEach((p) => {
        const info = p.imageinfo?.[0];
        const title = (p.title || "").replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, "");
        add(info?.thumburl, title, info?.descriptionurl);
      });
    } catch (err) {
      console.warn("[Explain This] Commons image search failed:", err);
    }
  }

  return images;
}

async function wikiApi(endpoint, params) {
  const url = new URL(endpoint);
  const all = { action: "query", format: "json", formatversion: "2", origin: "*", ...params };
  Object.entries(all).forEach(([k, v]) => url.searchParams.set(k, v));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.error) throw new Error(data.error.info || data.error.code);
    return data;
  } finally {
    clearTimeout(timer);
  }
}
