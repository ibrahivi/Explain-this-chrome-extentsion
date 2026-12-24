/**
 * Runs inside the extension iframe (chrome-extension://…).
 * Receives SHOW_* messages (with lang + theme) via postMessage from content.js.
 */

const STRINGS = {
  en: {
    title: "Explanation",
    close: "Close",
    thinking: "Thinking…",
    noKey: "No API key set. Open the extension popup and save your Groq key.",
    error: "Something went wrong. Please try again.",
    findingImages: "Finding pictures…",
    imagesLabel: "Pictures",
    imageSource: "Open on Wikipedia"
  },
  tr: {
    title: "Açıklama",
    close: "Kapat",
    thinking: "Düşünülüyor…",
    noKey: "API anahtarı ayarlanmamış. Eklenti penceresini açıp Groq anahtarınızı kaydedin.",
    error: "Bir şeyler ters gitti. Lütfen tekrar deneyin.",
    findingImages: "Görseller aranıyor…",
    imagesLabel: "Görseller",
    imageSource: "Wikipedia'da aç"
  },
  ar: {
    title: "الشرح",
    close: "إغلاق",
    thinking: "جارٍ التفكير…",
    noKey: "لم يتم تعيين مفتاح API. افتح نافذة الإضافة واحفظ مفتاح Groq.",
    error: "حدث خطأ ما. يرجى المحاولة مرة أخرى.",
    findingImages: "جارٍ البحث عن صور…",
    imagesLabel: "صور",
    imageSource: "فتح في ويكيبيديا"
  }
};

const card = document.getElementById("card");
const titleEl = document.getElementById("title");
const bodyEl = document.getElementById("body");
const closeBtn = document.getElementById("closeBtn");
const headerEl = document.querySelector(".et-header");
let dragging = false;

function t(lang) {
  return STRINGS[lang] || STRINGS.en;
}

function applyPanelTheme(theme) {
  if (window.ExplainThisThemes) {
    ExplainThisThemes.applyTheme(document.documentElement, theme || "normal");
  }
}

function setChrome(lang) {
  const s = t(lang);
  const isRtl = lang === "ar";
  card.setAttribute("dir", isRtl ? "rtl" : "ltr");
  document.documentElement.setAttribute("dir", isRtl ? "rtl" : "ltr");
  titleEl.textContent = s.title;
  closeBtn.title = s.close;
  closeBtn.setAttribute("aria-label", s.close);
  return s;
}

function showLoading(lang, theme) {
  applyPanelTheme(theme);
  const s = setChrome(lang);
  bodyEl.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "et-loading";
  const spinner = document.createElement("div");
  spinner.className = "et-spinner";
  const label = document.createElement("span");
  label.textContent = s.thinking;
  wrap.append(spinner, label);
  bodyEl.appendChild(wrap);
  notifyResize();
}

function showResult(lang, text, theme, imagesPending) {
  applyPanelTheme(theme);
  const s = setChrome(lang);
  const p = document.createElement("p");
  p.className = "et-text";
  p.textContent = text || "";
  bodyEl.replaceChildren(p);

  if (imagesPending) {
    const wrap = document.createElement("div");
    wrap.className = "et-images-loading";
    wrap.id = "imagesSlot";
    const spinner = document.createElement("div");
    spinner.className = "et-spinner et-spinner-sm";
    const label = document.createElement("span");
    label.textContent = s.findingImages;
    wrap.append(spinner, label);
    bodyEl.appendChild(wrap);
  }
  notifyResize();
}

/** Replace the "Finding pictures…" placeholder with a row of thumbnails. */
function showImages(lang, images, theme) {
  applyPanelTheme(theme);
  const s = t(lang);
  const slot = document.getElementById("imagesSlot");
  if (!slot) return; // card moved on to another explanation

  const list = Array.isArray(images) ? images.filter((img) => isSafeUrl(img?.thumb)) : [];
  if (list.length === 0) {
    slot.remove();
    notifyResize();
    return;
  }

  const section = document.createElement("div");
  section.className = "et-images";
  section.id = "imagesSlot";
  const label = document.createElement("span");
  label.className = "et-images-label";
  label.textContent = s.imagesLabel;
  const grid = document.createElement("div");
  grid.className = "et-images-grid";

  list.forEach((img) => {
    const link = document.createElement("a");
    link.className = "et-image";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (isSafeUrl(img.pageUrl)) link.href = img.pageUrl;
    link.title = img.title ? `${img.title} — ${s.imageSource}` : s.imageSource;

    const el = document.createElement("img");
    el.src = img.thumb;
    el.alt = img.title || "";
    el.loading = "eager";
    el.referrerPolicy = "no-referrer";
    el.addEventListener("load", notifyResize);
    el.addEventListener("error", () => {
      link.remove();
      if (!grid.children.length) section.remove();
      notifyResize();
    });

    link.appendChild(el);
    grid.appendChild(link);
  });

  section.append(label, grid);
  slot.replaceWith(section);
  notifyResize();
}

function isSafeUrl(url) {
  return typeof url === "string" && /^https:\/\//i.test(url);
}

function showError(lang, messageKey, customMessage, theme) {
  applyPanelTheme(theme);
  const s = setChrome(lang);
  let message = customMessage;
  if (!message) {
    message = messageKey === "noKey" ? s.noKey : s.error;
  }
  const p = document.createElement("p");
  p.className = "et-error";
  p.textContent = message;
  bodyEl.replaceChildren(p);
  notifyResize();
}

function notifyResize() {
  const height = Math.ceil(document.body.scrollHeight);
  parent.postMessage({ source: "explain-this-panel", type: "RESIZE", height }, "*");
}

closeBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  parent.postMessage({ source: "explain-this-panel", type: "CLOSE" }, "*");
});

// Header is the drag handle. Close button is excluded so it still just closes.
headerEl.addEventListener("mousedown", (event) => {
  if (event.button !== 0) return;
  if (event.target.closest("#closeBtn")) return;
  dragging = true;
  headerEl.classList.add("dragging");
  parent.postMessage({
    source: "explain-this-panel",
    type: "DRAG_START",
    screenX: event.screenX,
    screenY: event.screenY
  }, "*");
  event.preventDefault();
});

window.addEventListener("mousemove", (event) => {
  if (!dragging) return;
  parent.postMessage({
    source: "explain-this-panel",
    type: "DRAG_MOVE",
    screenX: event.screenX,
    screenY: event.screenY
  }, "*");
});

window.addEventListener("mouseup", () => {
  if (!dragging) return;
  dragging = false;
  headerEl.classList.remove("dragging");
  parent.postMessage({ source: "explain-this-panel", type: "DRAG_END" }, "*");
});

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.source !== "explain-this-host") return;

  const theme = data.theme || "normal";

  // Re-announce ready after the content script is re-injected
  if (data.type === "PING") {
    parent.postMessage({ source: "explain-this-panel", type: "READY" }, "*");
    return;
  }

  if (data.type === "SHOW_LOADING") showLoading(data.lang || "en", theme);
  else if (data.type === "SHOW_RESULT") {
    showResult(data.lang || "en", data.text, theme, data.imagesPending);
  } else if (data.type === "SHOW_IMAGES") showImages(data.lang || "en", data.images, theme);
  else if (data.type === "SHOW_ERROR") {
    showError(data.lang || "en", data.messageKey, data.customMessage, theme);
  }
});

// Default to Normal until the first message arrives with a theme
applyPanelTheme("normal");
parent.postMessage({ source: "explain-this-panel", type: "READY" }, "*");
