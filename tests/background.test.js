import test from "node:test";
import assert from "node:assert/strict";

let sequence = 0;
function event() {
  const listeners = [];
  return { addListener(fn) { listeners.push(fn); }, emit(...args) { for (const fn of listeners) fn(...args); } };
}
async function flush() {
  for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done));
}
async function fixture({ nativeClose = true } = {}) {
  const data = {};
  const opened = [];
  const menus = [];
  const calls = [];
  const id = "test-extension-id";
  const localData = {};
  let selection = "选择的文字";
  let denyScripts = false;
  const chrome = {
    runtime: { id, getURL: (path) => `chrome-extension://${id}/${path}`, onInstalled: event(), onConnect: event(), onMessage: event() },
    storage: {
      local: {
        async get(keys) {
          const requested = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(requested.filter((key) => key in localData)
            .map((key) => [key, structuredClone(localData[key])]));
        },
        async set(values) { Object.assign(localData, structuredClone(values)); },
      },
      session: {
        async get(key) { return structuredClone({ [key]: data[key] }); },
        async set(values) { Object.assign(data, structuredClone(values)); },
      },
    },
    declarativeNetRequest: { async updateDynamicRules(rules) { calls.push({ rules }); } },
    sidePanel: {
      async setPanelBehavior(options) { calls.push({ behavior: options }); },
      async setOptions(options) { calls.push({ panelOptions: options }); },
      close: nativeClose ? async ({ windowId }) => { calls.push({ close: windowId }); } : undefined,
      open({ windowId }) { opened.push(windowId); calls.push({ open: windowId }); return Promise.resolve(); },
    },
    action: { async setBadgeBackgroundColor() {}, async setBadgeText({ text }) { calls.push({ badge: text }); }, async setTitle({ title }) { calls.push({ title }); } },
    contextMenus: { async removeAll() { menus.length = 0; }, create(menu) { menus.push(menu); }, onClicked: event() },
    commands: { onCommand: event() },
    tabs: {
      async create(options) { calls.push({ newTab: options }); },
      async get(tabId) { return { id: tabId, windowId: 4, url: "https://reader.example/" }; },
      async sendMessage(tabId, message) { calls.push({ pageMessage: { tabId, message } }); },
    },
    scripting: { async executeScript(options) {
      calls.push({ script: options });
      if (denyScripts) throw new Error("No access");
      return [{ frameId: 0, result: selection }];
    } },
    windows: { async get(id) { return { id }; }, onRemoved: event() },
  };
  globalThis.chrome = chrome;
  await import(`../background.js?test=${sequence++}`);
  await flush();
  const state = () => data.deepseekSidebarState ?? { queues: {}, notices: {} };
  function click(text, windowId = 1) {
    chrome.contextMenus.onClicked.emit(
      { menuItemId: "add-selection-to-deepseek", selectionText: text, pageUrl: "https://private.example/" },
      { id: windowId * 10, windowId },
    );
  }
  async function addFromPage(text, sender) {
    let response;
    chrome.runtime.onMessage.emit(
      { type: "ADD_SELECTION_FROM_PAGE", text }, sender, (result) => { response = result; },
    );
    await flush();
    return response;
  }
  async function panel(windowId = 1, senderUrl = chrome.runtime.getURL("sidepanel.html")) {
    const messages = [];
    let disconnected = false;
    const port = {
      name: "deepseek-sidebar", sender: { id, url: senderUrl },
      onMessage: event(), onDisconnect: event(),
      postMessage(message) { messages.push(structuredClone(message)); },
      disconnect() { disconnected = true; this.onDisconnect.emit(); },
    };
    chrome.runtime.onConnect.emit(port);
    port.onMessage.emit({ type: "REGISTER", windowId });
    await flush();
    return { port, messages, isDisconnected: () => disconnected };
  }
  return { chrome, calls, opened, menus, click, panel, state, addFromPage, localData,
    selection(value) { selection = value; }, denyScripts() { denyScripts = true; } };
}

test("installs only the intended selection menu and scoped embedding rule", async () => {
  const f = await fixture();
  f.chrome.runtime.onInstalled.emit();
  await flush();
  assert.equal(f.menus.length, 4);
  assert.deepEqual(f.menus.map(({ title }) => title), [
    "deepseek一下",
    "在新标签页打开 DeepSeek",
    "重新显示引用",
    "清空当前窗口引用",
  ]);
  assert.deepEqual(f.menus[0].contexts, ["selection"]);
  assert(f.menus.slice(1).every((menu) => menu.contexts[0] === "action"));
  assert.equal(f.calls[0].rules.addRules[0].condition.initiatorDomains[0], "test-extension-id");
  assert.deepEqual(f.calls.find((call) => call.behavior).behavior, { openPanelOnActionClick: true });
});

test("concurrent selections are retained in order without saving source URLs", async () => {
  const f = await fixture();
  f.click("  first\nline  ");
  f.click("second");
  await flush();
  assert.deepEqual(f.opened, [1, 1]);
  assert.deepEqual(f.state().queues[1].map(({ text }) => text), ["  first\nline  ", "second"]);
  assert.deepEqual(Object.keys(f.state().queues[1][0]).sort(), ["createdAt", "id", "text"]);
});

test("active webpage selection auto-adds only while its window sidebar is open", async () => {
  const f = await fixture();
  const panel = await f.panel(4);
  panel.port.onMessage.emit({ type: "ACTIVE_TAB", tabId: 44 });
  await flush();
  assert(f.calls.some(({ pageMessage }) => pageMessage?.tabId === 44 && pageMessage.message.type === "SELECTION_ACTIVE"));
  const sender = {
    id: "test-extension-id",
    url: "https://reader.example/",
    tab: { id: 44, windowId: 4, url: "https://reader.example/" },
  };
  assert.deepEqual(await f.addFromPage("自动加入选区", sender), { ok: true });
  assert.equal(f.state().queues[4][0].text, "自动加入选区");
  panel.port.disconnect();
  assert(f.calls.some(({ pageMessage }) => pageMessage?.tabId === 44 && pageMessage.message.type === "SELECTION_DISABLED"));
  assert.equal((await f.addFromPage("侧栏关闭", sender)).ok, false);
  assert.equal(f.state().queues[4].length, 1);
});

test("quote removal and consumption target only listed IDs in each window", async () => {
  const f = await fixture();
  f.click("one-a", 1);
  f.click("one-b", 1);
  f.click("one-c", 1);
  f.click("window two", 2);
  await flush();
  const first = await f.panel(1);
  const second = await f.panel(2);
  const firstEntries = f.state().queues[1];
  const secondEntries = f.state().queues[2];
  assert.deepEqual(first.messages.at(-1).entries.map(({ text }) => text), ["one-a", "one-b", "one-c"]);
  assert.equal(second.messages.at(-1).entries[0].text, "window two");
  first.port.onMessage.emit({ type: "REMOVE_QUOTE", id: firstEntries[1].id });
  await flush();
  assert.deepEqual(f.state().queues[1].map(({ text }) => text), ["one-a", "one-c"]);
  assert.deepEqual(f.state().queues[2].map(({ id }) => id), secondEntries.map(({ id }) => id));
  assert.deepEqual(first.messages.at(-1).entries.map(({ text }) => text), ["one-a", "one-c"]);

  first.port.onMessage.emit({ type: "CONSUME_QUOTES", ids: [firstEntries[0].id] });
  await flush();
  assert.deepEqual(f.state().queues[1].map(({ text }) => text), ["one-c"], "unlisted references keep their order");
  assert.deepEqual(f.state().queues[2].map(({ id }) => id), secondEntries.map(({ id }) => id));

  first.port.onMessage.emit({ type: "CONSUME_QUOTES", ids: [firstEntries[2].id] });
  await flush();
  assert.equal(f.state().queues[1].length, 0);
  assert.equal(f.state().queues[2].length, 1);
  assert.equal(first.messages.at(-1).entries.length, 0);
});

test("invalid CONSUME_QUOTES payloads leave every window queue unchanged", async () => {
  const f = await fixture();
  f.click("one-a", 1);
  f.click("one-b", 1);
  f.click("two-a", 2);
  await flush();
  const first = await f.panel(1);
  await f.panel(2);
  const before = structuredClone(f.state().queues);
  for (const ids of ["not-an-array", [1], Array.from({ length: 21 }, (_, index) => `id-${index}`)]) {
    first.port.onMessage.emit({ type: "CONSUME_QUOTES", ids });
    await flush();
    assert.deepEqual(f.state().queues, before);
  }
});

test("sidebar clears every quote in its own window only", async () => {
  const f = await fixture();
  f.click("one-a", 1);
  f.click("one-b", 1);
  f.click("two-a", 2);
  await flush();
  const first = await f.panel(1);
  const second = await f.panel(2);
  const secondIds = f.state().queues[2].map(({ id }) => id);

  first.port.onMessage.emit({ type: "CLEAR_QUOTES" });
  await flush();

  assert.equal(f.state().queues[1], undefined);
  assert.deepEqual(f.state().queues[2].map(({ id }) => id), secondIds);
  assert.deepEqual(first.messages.at(-1).entries, []);
  assert.deepEqual(second.messages.at(-1).entries.map(({ id }) => id), secondIds);
});

test("website content scripts cannot connect to or acknowledge the selection queue", async () => {
  const f = await fixture();
  f.click("private draft");
  await flush();
  const unauthorized = await f.panel(1, "https://chat.deepseek.com/");
  assert.equal(unauthorized.isDisconnected(), true);
  assert.equal(unauthorized.messages.length, 0);
  assert.equal(f.state().queues[1].length, 1);
});

test("shortcut reads selection and opens synchronously, without reopening an existing panel", async () => {
  const f = await fixture();
  f.selection("快捷键原文");
  f.chrome.commands.onCommand.emit("add-selection", { id: 123, windowId: 3, url: "https://example.com/" });
  assert.deepEqual(f.opened, [3], "open must not wait for the script promise");
  await flush();
  const userCalls = f.calls.filter((call) => call.open || call.script);
  assert.equal(userCalls[0].script.target.tabId, 123);
  assert.equal(userCalls[1].open, 3);
  assert.equal(f.state().queues[3][0].text, "快捷键原文");

  await f.panel(3);
  f.selection("侧栏已打开时添加");
  f.chrome.commands.onCommand.emit("add-selection", { id: 123, windowId: 3, url: "https://example.com/" });
  await flush();
  assert.deepEqual(f.state().queues[3].map(({ text }) => text), ["快捷键原文", "侧栏已打开时添加"]);
  assert.deepEqual(f.opened, [3]);
  assert.equal(f.calls.some((call) => call.panelOptions || call.close), false);
});

test("shortcut toggles the panel without adding anything when there is no selection", async () => {
  const f = await fixture();
  f.selection("");
  const tab = { id: 123, windowId: 3, url: "https://example.com/" };

  f.chrome.commands.onCommand.emit("add-selection", tab);
  await flush();
  assert.deepEqual(f.opened, [3]);
  assert.equal(f.state().queues[3], undefined);
  assert.equal(f.state().notices[3], undefined);
  assert.equal(f.calls.some((call) => call.panelOptions), false);

  const panel = await f.panel(3);
  f.chrome.commands.onCommand.emit("add-selection", tab);
  await flush();
  assert.equal(f.state().queues[3], undefined);
  assert.deepEqual(f.opened, [3]);
  assert.deepEqual(f.calls.filter((call) => call.close), [{ close: 3 }]);
  assert.equal(f.calls.some((call) => call.panelOptions), false);

  panel.port.disconnect();
  f.chrome.commands.onCommand.emit("add-selection", tab);
  await flush();
  assert.deepEqual(f.opened, [3, 3]);
  assert.equal(f.state().queues[3], undefined);
});

test("legacy Chrome closes the global panel, not a tab-specific panel", async () => {
  const f = await fixture({ nativeClose: false });
  f.selection(" \n\t");
  await f.panel(3);
  f.chrome.commands.onCommand.emit("add-selection", { id: 123, windowId: 3, url: "https://example.com/" });
  await flush();
  assert.deepEqual(f.calls.filter((call) => call.panelOptions).map(({ panelOptions }) => panelOptions), [
    { enabled: false },
    { enabled: true },
  ]);
  assert.deepEqual(f.opened, []);
  assert.equal(f.state().queues[3], undefined);
});

test("native close targets only the command's window and preserves queued text", async () => {
  const f = await fixture();
  f.click("pending one", 1);
  f.click("pending two", 2);
  await flush();
  await f.panel(1);
  await f.panel(2);
  f.selection("");
  f.chrome.commands.onCommand.emit("add-selection", { id: 10, windowId: 1, url: "https://example.com/" });
  await flush();
  assert.deepEqual(f.calls.filter((call) => call.close), [{ close: 1 }]);
  assert.deepEqual(f.state().queues[1].map(({ text }) => text), ["pending one"]);
  assert.deepEqual(f.state().queues[2].map(({ text }) => text), ["pending two"]);
});

test("shortcut toggles unsupported pages without a selection error", async () => {
  const f = await fixture();
  const tab = { id: 123, windowId: 3, url: "chrome://newtab/" };
  f.chrome.commands.onCommand.emit("add-selection", tab);
  await flush();
  await f.panel(3);
  f.chrome.commands.onCommand.emit("add-selection", tab);
  await flush();
  assert.deepEqual(f.opened, [3]);
  assert.deepEqual(f.calls.filter((call) => call.close), [{ close: 3 }]);
  assert.equal(f.calls.some((call) => call.script), false);
  assert.equal(f.state().queues[3], undefined);
  assert.equal(f.state().notices[3], undefined);
});

test("denied selection access becomes an actionable notice, not a dropped queue", async () => {
  const f = await fixture();
  f.click("existing");
  await flush();
  f.denyScripts();
  f.chrome.commands.onCommand.emit("add-selection", { id: 10, windowId: 1, url: "https://example.com/" });
  await flush();
  assert.match(f.state().notices[1], /右键菜单/);
  assert.equal(f.state().queues[1][0].text, "existing");
});

test("overflow never silently discards existing queued selections", async () => {
  const f = await fixture();
  for (let i = 0; i < 21; i++) f.click(`entry-${i}`);
  await flush();
  assert.equal(f.state().queues[1].length, 20);
  assert.equal(f.state().queues[1][0].text, "entry-0");
  assert.equal(f.state().queues[1].at(-1).text, "entry-19");
  assert.match(f.state().notices[1], /20.*引用/);
});

test("adjustable selection limit defaults to 20 and caps a window at the configured value", async () => {
  const f = await fixture();
  assert.equal(f.localData.selectionQuoteLimit, undefined);
  for (let index = 0; index < 20; index++) f.click(`entry-${index}`);
  await flush();
  assert.equal(f.state().queues[1].length, 20, "the default maximum of 20 quotes is accepted");
  f.click("entry-20");
  await flush();
  assert.equal(f.state().queues[1].length, 20, "the 21st quote is rejected, not silently dropped");

  const configured = await fixture();
  configured.localData.selectionQuoteLimit = 3;
  configured.click("one");
  configured.click("two");
  configured.click("three");
  configured.click("four");
  await flush();
  assert.deepEqual(configured.state().queues[1].map(({ text }) => text), ["one", "two", "three"]);
  assert.match(configured.state().notices[1], /3 条引用/);
});

test("clearing a queue and closing a window delete only that window's data", async () => {
  const f = await fixture();
  f.click("one", 1);
  f.click("two", 2);
  await flush();
  f.chrome.contextMenus.onClicked.emit({ menuItemId: "clear-deepseek-queue" }, { windowId: 1 });
  await flush();
  assert.equal(f.state().queues[1], undefined);
  assert.equal(f.state().queues[2].length, 1);
  f.chrome.windows.onRemoved.emit(2);
  await flush();
  assert.equal(f.state().queues[2], undefined);
  delete globalThis.chrome;
});
