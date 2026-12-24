import { DEEPSEEK_URL, MAX_QUEUE_LENGTH, QUOTE_LIMIT_KEY, quoteLimitOrDefault } from "./shared.js";

const NAMESPACE = "deepseek-sidebar-v1";
const deepseekOrigin = new URL(DEEPSEEK_URL).origin;
const noticeSettingKey = "selectionNoticeEnabled";
const captureSettingKey = "selectionAutoAddEnabled";
const frame = document.querySelector("#deepseek-frame");
const pageTitle = document.querySelector("#page-title");
const pageUrl = document.querySelector("#page-url");
const settingsMenu = document.querySelector("#settings-menu");
const captureToggle = document.querySelector("#capture-toggle");
const noticeToggle = document.querySelector("#notice-toggle");
const quoteLimitInput = document.querySelector("#quote-limit");
const clearQuotesButton = document.querySelector("#clear-quotes");
const quoteCount = document.querySelector("#quote-count");
quoteLimitInput.max = String(MAX_QUEUE_LENGTH);
document.querySelector("#quote-cap").textContent = `每窗 1–${MAX_QUEUE_LENGTH} 条`;
const { id: windowId } = await chrome.windows.getCurrent();
const token = crypto.randomUUID();

let port;
let entries = [];
let bridgeReady = false;
let portRegistered = false;
let selectionTabId;
let frameStarted = false;
let pageRefreshRevision = 0;
const settings = { [noticeSettingKey]: true, [captureSettingKey]: true, [QUOTE_LIMIT_KEY]: MAX_QUEUE_LENGTH };

function startFrame() {
  if (frameStarted) return;
  frameStarted = true;
  frame.src = DEEPSEEK_URL;
}

function showPage(title, url) {
  pageTitle.textContent = title || "网页信息不可用";
  pageTitle.title = title || "网页信息不可用";
  pageUrl.textContent = url || "";
  pageUrl.title = url || "";
}

function setSelectionTab(tabId) {
  if (portRegistered && port) {
    port.postMessage({ type: "ACTIVE_TAB", tabId: Number.isInteger(tabId) ? tabId : null });
  }
}

function renderSettings() {
  for (const [button, key] of [[captureToggle, captureSettingKey], [noticeToggle, noticeSettingKey]]) {
    const enabled = settings[key] !== false;
    button.setAttribute("aria-checked", String(enabled));
    button.title = (enabled ? "关闭" : "开启") + button.getAttribute("aria-label");
    button.disabled = false;
  }
  quoteLimitInput.value = String(quoteLimitOrDefault(settings[QUOTE_LIMIT_KEY]));
  quoteLimitInput.disabled = false;
}

function renderClearQuotes() {
  quoteCount.textContent = `${entries.length} 条`;
  clearQuotesButton.disabled = !portRegistered || !entries.length;
  clearQuotesButton.title = entries.length
    ? "删除当前窗口的全部引用" : "当前没有待删除的引用";
}

clearQuotesButton.addEventListener("click", () => {
  if (clearQuotesButton.disabled || !port) return;
  clearQuotesButton.disabled = true;
  try {
    port.postMessage({ type: "CLEAR_QUOTES" });
  } catch {
    renderClearQuotes();
  }
});

function syncSettings(tabId = selectionTabId) {
  if (!Number.isInteger(tabId)) return;
  void chrome.tabs.sendMessage(tabId, {
    type: "SELECTION_SETTINGS",
    noticeEnabled: settings[noticeSettingKey] !== false,
    autoAddEnabled: settings[captureSettingKey] !== false,
  }).catch(() => {});
}

function saveSetting(key, value) {
  void chrome.storage.local.set({ [key]: value }).catch(() => renderSettings());
}

captureToggle.addEventListener("click", () => saveSetting(captureSettingKey, settings[captureSettingKey] === false));
noticeToggle.addEventListener("click", () => saveSetting(noticeSettingKey, settings[noticeSettingKey] === false));
quoteLimitInput.addEventListener("change", () => {
  const limit = quoteLimitInput.valueAsNumber;
  if (limit !== quoteLimitOrDefault(limit)) return renderSettings();
  saveSetting(QUOTE_LIMIT_KEY, limit);
});
quoteLimitInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") quoteLimitInput.blur();
});
settingsMenu.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  settingsMenu.querySelector("summary").focus();
  settingsMenu.open = false;
});
document.addEventListener("pointerdown", (event) => {
  if (!settingsMenu.contains(event.target)) settingsMenu.open = false;
});
window.addEventListener("blur", () => {
  if (document.activeElement === frame) settingsMenu.open = false;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  for (const key of Object.keys(settings)) {
    if (changes[key]) settings[key] = changes[key].newValue;
  }
  renderSettings();
  syncSettings();
});

async function refreshPageContext() {
  const revision = ++pageRefreshRevision;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (revision !== pageRefreshRevision) return;
    if (!Number.isInteger(tab?.id)) {
      selectionTabId = undefined;
      showPage("网页信息不可用", "");
      setSelectionTab(null);
      return;
    }
    showPage(tab.title || "受保护页面", tab.url || "");
    if (!/^https?:\/\//i.test(tab.url || "")) {
      selectionTabId = undefined;
      setSelectionTab(null);
      return;
    }
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["selection.js"] });
      if (revision !== pageRefreshRevision) return;
      selectionTabId = tab.id;
      syncSettings(tab.id);
      setSelectionTab(tab.id);
    } catch {
      if (revision !== pageRefreshRevision) return;
      selectionTabId = undefined;
      setSelectionTab(null);
    }
  } catch {
    if (revision !== pageRefreshRevision) return;
    selectionTabId = undefined;
    showPage("网页信息不可用", "");
    setSelectionTab(null);
  }
}

chrome.tabs.onActivated.addListener(({ windowId: activatedWindowId }) => {
  if (activatedWindowId === windowId) void refreshPageContext();
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab?.windowId === windowId && tab.active &&
      (changeInfo.status === "complete" || changeInfo.url || changeInfo.title)) {
    void refreshPageContext();
  }
});
window.addEventListener("pagehide", () => setSelectionTab(null));

function syncQuotes() {
  if (!bridgeReady) return;
  frame.contentWindow?.postMessage({ namespace: NAMESPACE, token, type: "SYNC" }, deepseekOrigin);
}

function connect() {
  port = chrome.runtime.connect({ name: "deepseek-sidebar" });
  port.onMessage.addListener((message) => {
    if (message.type === "RETRY") {
      syncQuotes();
      return;
    }
    if (message.type !== "STATE") return;
    if (!portRegistered) {
      portRegistered = true;
      startFrame();
      setSelectionTab(selectionTabId);
    }
    entries = Array.isArray(message.entries) ? message.entries : [];
    renderClearQuotes();
    syncQuotes();
  });
  port.onDisconnect.addListener(() => {
    portRegistered = false;
    port = undefined;
    renderClearQuotes();
    setTimeout(connect, 500);
  });
  port.postMessage({ type: "REGISTER", windowId });
}

window.addEventListener("message", (event) => {
  if (event.origin !== deepseekOrigin || event.source !== frame.contentWindow ||
      event.data?.namespace !== NAMESPACE || event.data.type !== "READY") return;
  bridgeReady = true;
  syncQuotes();
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.origin !== deepseekOrigin ||
      message?.namespace !== NAMESPACE || message.token !== token) return;
  if (message.type === "GET_QUOTES") {
    respond({ entries: entries.map(({ id, text }) => ({ id, text })) });
    return;
  }
  if (message.type === "ERROR" && typeof message.error === "string") {
    port?.postMessage({ type: "ERROR", error: message.error });
    return;
  }
  const ids = message.type === "QUOTE_REMOVE" ? [message.id] :
    message.type === "QUOTES_CONSUMED" ? message.ids : null;
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_QUEUE_LENGTH ||
      !ids.every((id) => typeof id === "string" && id.length <= 128)) return;
  const removed = new Set(ids);
  entries = entries.filter(({ id }) => !removed.has(id));
  renderClearQuotes();
  port?.postMessage(message.type === "QUOTE_REMOVE" ?
    { type: "REMOVE_QUOTE", id: message.id } : { type: "CONSUME_QUOTES", ids });
});

connect();
renderClearQuotes();
Object.assign(settings, await chrome.storage.local.get(settings).catch(() => ({ [captureSettingKey]: false })));
renderSettings();
void refreshPageContext();
