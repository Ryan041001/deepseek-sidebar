import {
  MAX_QUEUE_LENGTH, QUOTE_LIMIT_KEY, quoteLimitOrDefault, STATE_KEY, MENU_ID, normalizeSelection,
  createEmbedRule, readActiveSelection, DEEPSEEK_URL,
} from "./shared.js";

const panelPorts = new Map();
const selectionTabsByWindow = new Map();
let mutation = Promise.resolve();

function serialized(task) {
  const result = mutation.then(task);
  mutation = result.catch(() => {});
  return result;
}

async function getState() {
  const stored = (await chrome.storage.session.get(STATE_KEY))[STATE_KEY];
  return stored ?? { queues: {}, notices: {} };
}

function post(port, message) {
  try { port.postMessage(message); } catch { /* Disconnected panel. */ }
}

function updatePageSelection(tabId, enabled) {
  if (!Number.isInteger(tabId)) return;
  void chrome.tabs.sendMessage(tabId, {
    type: enabled ? "SELECTION_ACTIVE" : "SELECTION_DISABLED",
  }).catch(() => {});
}

async function publish(windowId, state) {
  for (const port of panelPorts.get(windowId) ?? []) {
    post(port, {
      type: "STATE",
      entries: state.queues[windowId] ?? [],
      notice: state.notices[windowId] ?? "",
    });
  }
  const count = Object.values(state.queues).reduce((total, entries) => total + entries.length, 0);
  const error = Object.values(state.notices).find(Boolean);
  await chrome.action.setBadgeBackgroundColor({ color: error ? "#d88421" : "#4d6bfe" });
  await chrome.action.setBadgeText({ text: error ? "!" : count ? String(count) : "" });
  await chrome.action.setTitle({
    title: error ? "DeepSeek 小副屏：" + error :
      count ? "DeepSeek 小副屏：" + count + " 段引用待发送，请在侧栏输入框上方查看" :
      "打开 DeepSeek 小副屏",
  });
}

function changeState(windowId, update) {
  return serialized(async () => {
    const state = await getState();
    await update(state);
    await chrome.storage.session.set({ [STATE_KEY]: state });
    await publish(windowId, state);
  });
}

function clearQuotes(windowId) {
  return changeState(windowId, (state) => {
    delete state.queues[windowId];
    delete state.notices[windowId];
  });
}

async function reportError(windowId, error) {
  console.warn("[DeepSeek 小副屏]", error);
  if (!Number.isInteger(windowId)) return;
  await changeState(windowId, (state) => {
    state.notices[windowId] = error?.message || "操作失败，请重试。";
  });
}

function openPanel(windowId) {
  // Called directly from the user gesture, before any awaited work.
  return chrome.sidePanel.open({ windowId });
}

async function enqueue(windowId, selection) {
  const text = normalizeSelection(selection);
  await changeState(windowId, async (state) => {
    const settings = await chrome.storage.local.get(QUOTE_LIMIT_KEY);
    const quoteLimit = quoteLimitOrDefault(settings[QUOTE_LIMIT_KEY]);
    const entries = state.queues[windowId] ?? [];
    if (entries.length >= quoteLimit) {
      throw new Error(`当前窗口已有 ${entries.length} 条引用，上限为 ${quoteLimit} 条。请先移除或发送引用。`);
    }
    state.queues[windowId] = [
      ...entries,
      { id: crypto.randomUUID(), text, createdAt: Date.now() },
    ];
    delete state.notices[windowId];
  });
}

async function readTabSelection(tab) {
  if (!Number.isInteger(tab?.id) || !/^https?:/.test(tab.url ?? "")) return "";
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readActiveSelection,
    });
  } catch {
    throw new Error("无法读取当前网页的选中文字，请尝试用右键菜单添加。");
  }
  return results.map(({ result }) => result).find((text) => text?.trim()) ?? "";
}

async function closePanel(windowId) {
  if (typeof chrome.sidePanel.close === "function") {
    await chrome.sidePanel.close({ windowId });
    return;
  }
  // Chrome < 141: this is a global panel (opened with windowId), so tabId
  // options do not close it. The legacy workaround affects all windows.
  await chrome.sidePanel.setOptions({ enabled: false });
  await chrome.sidePanel.setOptions({ enabled: true });
}

async function configure() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: [createEmbedRule(chrome.runtime.id)],
  });
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

const configured = configure().catch((error) => {
  console.error("[DeepSeek 小副屏] 初始化失败", error);
});

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await configured;
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_ID, title: "deepseek一下", contexts: ["selection"],
    });
    for (const [id, title] of [
      ["open-deepseek-tab", "在新标签页打开 DeepSeek"],
      ["retry-deepseek-queue", "重新显示引用"],
      ["clear-deepseek-queue", "清空当前窗口引用"],
    ]) chrome.contextMenus.create({ id, title, contexts: ["action"] });
  })().catch(console.error);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!Number.isInteger(tab?.windowId)) return;
  const windowId = tab.windowId;
  if (info.menuItemId === MENU_ID) {
    const opening = openPanel(windowId);
    void Promise.all([opening, enqueue(windowId, info.selectionText)])
      .catch((error) => reportError(windowId, error)).catch(console.error);
  } else if (info.menuItemId === "open-deepseek-tab") {
    void chrome.tabs.create({ url: DEEPSEEK_URL }).catch(console.error);
  } else if (info.menuItemId === "clear-deepseek-queue") {
    void clearQuotes(windowId).catch(console.error);
  } else if (info.menuItemId === "retry-deepseek-queue") {
    const opening = openPanel(windowId);
    void Promise.all([opening, changeState(windowId, (state) => {
      delete state.notices[windowId];
    })]).then(() => {
      for (const port of panelPorts.get(windowId) ?? []) post(port, { type: "RETRY" });
    }).catch((error) => reportError(windowId, error)).catch(console.error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "ADD_SELECTION_FROM_PAGE") return;
  const tab = sender.tab;
  const sourceUrl = sender.url ?? tab?.url ?? "";
  if (sender.id !== chrome.runtime.id || !Number.isInteger(tab?.id) ||
      !Number.isInteger(tab?.windowId) || !/^https?:\/\//i.test(sourceUrl)) {
    sendResponse({ ok: false, error: "只能从普通网页添加选中文字。" });
    return;
  }
  const windowId = tab.windowId;
  if (!panelPorts.get(windowId)?.size || selectionTabsByWindow.get(windowId) !== tab.id) {
    sendResponse({ ok: false, error: "请先在此网页打开 DeepSeek 侧栏。" });
    return;
  }
  void enqueue(windowId, message.text).then(() => {
    sendResponse({ ok: true });
  }).catch(async (error) => {
    await reportError(windowId, error);
    sendResponse({ ok: false, error: error.message || "添加失败。" });
  }).catch(console.error);
  return true;
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== "add-selection" || !Number.isInteger(tab?.windowId)) return;
  const windowId = tab.windowId;
  const wasOpen = Boolean(panelPorts.get(windowId)?.size);
  // Start reading before opening can move focus away from a text input.
  // Still open synchronously in the command's user gesture, without awaiting.
  const reading = readTabSelection(tab);
  const opening = wasOpen ? Promise.resolve() : openPanel(windowId);
  void Promise.all([reading, opening]).then(async ([selection]) => {
    if (selection.trim()) {
      await enqueue(windowId, selection);
    } else if (wasOpen) {
      await closePanel(windowId);
    }
  }).catch((error) => reportError(windowId, error)).catch(console.error);
});

chrome.runtime.onConnect.addListener((port) => {
  // Only our sidepanel may read or change the quote queue.
  if (port.name !== "deepseek-sidebar" ||
      port.sender?.id !== chrome.runtime.id ||
      port.sender?.url !== chrome.runtime.getURL("sidepanel.html")) {
    port.disconnect();
    return;
  }
  let windowId;
  port.onDisconnect.addListener(() => {
    if (windowId !== undefined) {
      const ports = panelPorts.get(windowId);
      ports?.delete(port);
      if (!ports?.size) {
        panelPorts.delete(windowId);
        updatePageSelection(selectionTabsByWindow.get(windowId), false);
        selectionTabsByWindow.delete(windowId);
      }
    }
  });
  port.onMessage.addListener((message) => {
    void (async () => {
      if (message.type === "REGISTER") {
        if (windowId !== undefined || !Number.isInteger(message.windowId)) return;
        await configured;
        await chrome.windows.get(message.windowId);
        windowId = message.windowId;
        const ports = panelPorts.get(windowId) ?? new Set();
        ports.add(port);
        panelPorts.set(windowId, ports);
        await serialized(async () => publish(windowId, await getState()));
        return;
      }
      if (windowId === undefined) return;
      if (message.type === "CLEAR_QUOTES") {
        await clearQuotes(windowId);
      } else if (message.type === "REMOVE_QUOTE") {
        if (typeof message.id !== "string") return;
        await changeState(windowId, (state) => {
          const entries = state.queues[windowId] ?? [];
          state.queues[windowId] = entries.filter(({ id }) => id !== message.id);
          delete state.notices[windowId];
        });
      } else if (message.type === "CONSUME_QUOTES") {
        if (!Array.isArray(message.ids) || message.ids.length > MAX_QUEUE_LENGTH ||
            !message.ids.every((id) => typeof id === "string")) return;
        const consumed = new Set(message.ids);
        await changeState(windowId, (state) => {
          const entries = state.queues[windowId] ?? [];
          state.queues[windowId] = entries.filter(({ id }) => !consumed.has(id));
          delete state.notices[windowId];
        });
      } else if (message.type === "ERROR") {
        await reportError(windowId, new Error(String(message.error || "添加失败。").slice(0, 512)));
      } else if (message.type === "ACTIVE_TAB") {
        const nextTabId = Number.isInteger(message.tabId) ? message.tabId : undefined;
        const previousTabId = selectionTabsByWindow.get(windowId);
        if (previousTabId !== nextTabId) updatePageSelection(previousTabId, false);
        if (nextTabId === undefined) {
          selectionTabsByWindow.delete(windowId);
          return;
        }
        const tab = await chrome.tabs.get(nextTabId);
        if (tab.windowId !== windowId || !/^https?:\/\//i.test(tab.url ?? "")) return;
        selectionTabsByWindow.set(windowId, nextTabId);
        updatePageSelection(nextTabId, true);
      }
    })().catch((error) => reportError(windowId, error)).catch(console.error);
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePageSelection(selectionTabsByWindow.get(windowId), false);
  selectionTabsByWindow.delete(windowId);
  panelPorts.delete(windowId);
  void clearQuotes(windowId).catch(console.error);
});
