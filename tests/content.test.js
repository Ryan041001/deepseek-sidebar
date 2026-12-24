import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../content.js", import.meta.url), "utf8");
const origin = "chrome-extension://test-extension-id";
const namespace = "deepseek-sidebar-v1";
const flush = () => new Promise((resolve) => setImmediate(resolve));

class FakeEvent {
  constructor(type, properties = {}) {
    this.type = type;
    this.bubbles = false;
    this.cancelable = false;
    this.defaultPrevented = false;
    this.cancelBubble = false;
    Object.assign(this, properties);
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this.cancelBubble = true; }
  stopImmediatePropagation() { this.cancelBubble = true; this.immediateStopped = true; }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentNode = undefined;
    this.parentElement = undefined;
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.classList = {
      values: new Set(),
      contains: (value) => this.classList.values.has(value),
    };
    this.hidden = false;
    this.usable = true;
    this.ownText = undefined;
  }
  set className(value) {
    this.classList.values = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get className() { return [...this.classList.values].join(" "); }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "hidden") this.hidden = true;
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      delete this.dataset[key];
    }
  }
  append(...nodes) {
    for (const node of nodes) this.insertBefore(node, null);
  }
  insertBefore(node, reference) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    node.parentElement = this;
    const index = reference ? this.children.indexOf(reference) : -1;
    if (index < 0) this.children.push(node);
    else this.children.splice(index, 0, node);
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index >= 0) this.children.splice(index, 1);
    node.parentNode = undefined;
    node.parentElement = undefined;
    return node;
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
  closest(selector) {
    let current = this;
    while (current) {
      if (selectorList(selector).some((part) => matches(current, part))) return current;
      current = current.parentNode;
    }
    return undefined;
  }
  querySelectorAll(selector) {
    const selectors = selectorList(selector);
    const found = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (selectors.some((part) => matches(child, part))) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }
  dispatchEvent(sent) {
    if (!sent.target) {
      sent.target = this;
      this.capture?.(sent);
      if (sent.immediateStopped) return !sent.defaultPrevented;
    }
    for (const handler of this.listeners.get(sent.type) ?? []) {
      handler(sent);
      if (sent.immediateStopped) break;
    }
    if (sent.bubbles && !sent.cancelBubble) this.parentNode?.dispatchEvent(sent);
    return !sent.defaultPrevented;
  }
  getClientRects() { return this.usable ? [{}] : []; }
  focus() { this.focused = true; }
  setSelectionRange(start, end) { this.caret = [start, end]; }
  attachShadow({ mode }) {
    assert.equal(mode, "closed");
    this.shadowRoot = new FakeElement("shadow-root");
    return this.shadowRoot;
  }
  get firstChild() { return this.children[0]; }
  get textContent() {
    if (this.ownText !== undefined) return this.ownText;
    return this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this.children = [];
    this.ownText = String(value);
  }
}

function selectorList(selector) {
  return selector.split(",").map((part) => part.trim());
}

function matches(element, selector) {
  if (selector === "[hidden]") return element.hasAttribute("hidden");
  if (selector === '[role="dialog"]') return element.getAttribute("role") === "dialog";
  if (selector === '[aria-modal="true"]') return element.getAttribute("aria-modal") === "true";
  if (selector === '[role="button"]') return element.getAttribute("role") === "button";
  if (selector === '[contenteditable="true"]') return element.getAttribute("contenteditable") === "true";
  if (selector === '[contenteditable="true"][role="textbox"]') {
    return element.getAttribute("contenteditable") === "true" && element.getAttribute("role") === "textbox";
  }
  if (selector.startsWith(".")) return element.classList.contains(selector.slice(1));
  if (selector === "svg path") return element.tagName === "PATH" && Boolean(element.closest("svg"));
  if (selector === "textarea#chat-input") return element.tagName === "TEXTAREA" && element.id === "chat-input";
  const placeholder = selector.match(/^textarea\[placeholder\*="([^"]+)"\]$/);
  if (placeholder) {
    return element.tagName === "TEXTAREA" && (element.getAttribute("placeholder") || "").includes(placeholder[1]);
  }
  const named = selector.match(/^textarea\[name="([^"]+)"\]$/);
  if (named) return element.tagName === "TEXTAREA" && element.getAttribute("name") === named[1];
  return element.tagName === selector.toUpperCase();
}

function fixture({
  embedded = true,
  nested = false,
  existing = "原有草稿",
  usable = true,
  revertOnInput = false,
  acceptsSend = true,
} = {}) {
  const replies = [];
  let entries = [];
  const inputEvents = [];
  const submissions = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  let now = 0;
  const timers = new Set();

  const documentElement = new FakeElement("html");
  const body = new FakeElement("body");
  const main = new FakeElement("main");
  const scope = new FakeElement("div");
  const editor = new FakeTextarea(existing);
  editor.usable = usable;
  editor.capture = capture;
  editor.setAttribute("placeholder", "给 DeepSeek 发送消息");
  const sendButton = new FakeElement("button");
  sendButton.capture = capture;
  sendButton.setAttribute("aria-label", "发送");
  scope.append(editor, sendButton);
  main.append(scope);
  body.append(main);
  documentElement.append(body);

  editor.addEventListener("input", (sent) => {
    inputEvents.push(sent.inputType);
    if (revertOnInput) editor.value = existing;
  });
  const nativeSend = () => {
    if (!acceptsSend) return;
    submissions.push(editor.value);
    editor.value = "";
  };
  sendButton.addEventListener("click", nativeSend);
  editor.addEventListener("keydown", (sent) => {
    if (sent.key === "Enter" && !sent.shiftKey && !sent.ctrlKey &&
        !sent.altKey && !sent.metaKey && !sent.isComposing && sent.keyCode !== 229) nativeSend();
  });
  sendButton.addEventListener("keydown", (sent) => {
    if (sent.key === "Enter") nativeSend();
  });
  sendButton.click = () => sendButton.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));

  const document = {
    documentElement,
    body,
    createElement(tagName) { return new FakeElement(tagName); },
    querySelectorAll(selector) { return documentElement.querySelectorAll(selector); },
    addEventListener(type, handler) {
      const handlers = documentListeners.get(type) ?? [];
      handlers.push(handler);
      documentListeners.set(type, handlers);
    },
  };

  const parent = {
    postMessage(message, targetOrigin) { replies.push({ message, targetOrigin }); },
  };
  const window = {
    location: { ancestorOrigins: [origin] },
    parent: embedded ? parent : null,
    top: nested ? {} : parent,
    addEventListener(type, handler) {
      const handlers = windowListeners.get(type) ?? [];
      handlers.push(handler);
      windowListeners.set(type, handlers);
    },
  };
  if (!embedded) {
    window.parent = window;
    window.top = window;
  }

  const context = {
    window,
    document,
    chrome: { runtime: {
      getURL: () => origin + "/",
      async sendMessage(message) {
        replies.push({ message });
        if (message.type === "GET_QUOTES") return { entries };
      },
    } },
    InputEvent: class extends FakeEvent {},
    KeyboardEvent: class extends FakeEvent {},
    MutationObserver: class { observe() {} },
    requestAnimationFrame: queueMicrotask,
    setTimeout(callback, delay = 0) {
      const timer = { callback, at: now + delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
    Date: { now: () => now },
    console,
  };
  vm.runInNewContext(source, context);

  function capture(sent) {
    for (const handler of documentListeners.get(sent.type) ?? []) {
      handler(sent);
      if (sent.immediateStopped) break;
    }
  }

  function emit(type, properties = {}) {
    const sent = new FakeEvent(type, { bubbles: true, cancelable: true, isTrusted: true, ...properties });
    capture(sent);
    return sent;
  }

  async function sync(next, overrides = {}) {
    entries = next;
    for (const handler of windowListeners.get("message") ?? []) {
      await handler({ isTrusted: true, data: { namespace, token: "test-token", type: "SYNC" },
        origin, source: parent, ...overrides });
    }
    await flush();
  }

  async function settle(expected) {
    await flush();
    while (timers.size && (!expected || !replies.some(({ message }) => message.type === expected))) {
      const [timer] = [...timers].sort((first, second) => first.at - second.at);
      timers.delete(timer);
      now = timer.at;
      assert(now <= 30_000, "Unexpected timer loop");
      timer.callback();
      await flush();
    }
    if (expected) assert(replies.some(({ message }) => message.type === expected), `Missing ${expected}`);
  }

  function host() {
    return main.children.find((child) => child.hasAttribute("data-deepseek-sidebar-quotes"));
  }

  function cards() {
    const container = host();
    return container && !container.hidden ? container.shadowRoot.querySelectorAll(".quote") : [];
  }

  function removeButton(index) { return cards()[index].querySelector("button"); }

  return { cards, documentListeners, editor, emit, host, inputEvents, main, removeButton, replies,
    sendButton, sync, settle, submissions, windowListeners };
}

class FakeTextarea extends FakeElement {
  constructor(value) {
    super("textarea");
    this._value = value;
  }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
}

test("top-level DeepSeek tabs and nested iframes do not install the bridge", () => {
  for (const options of [{ embedded: false }, { nested: true }]) {
    const bridge = fixture(options);
    assert.equal(bridge.documentListeners.size, 0);
    assert.equal(bridge.windowListeners.size, 0);
  }
});

test("untrusted origin and source cannot change the composer or cards", async () => {
  const f = fixture();
  await f.sync([]);
  const bad = [{ id: "bad", text: "不可信" }];
  await f.sync(bad, { origin: "https://evil.example" });
  await f.sync(bad, { source: {} });
  await f.sync(bad, { isTrusted: false });
  await f.sync(bad, { data: { namespace, type: "SYNC", token: "incorrect" } });
  assert.equal(f.replies.filter(({ message }) => message.type === "GET_QUOTES").length, 1);
  assert.equal(f.editor.value, "原有草稿");
  assert.equal(f.cards().length, 0);
  assert.equal(f.inputEvents.length, 0);
});

test("quotes render above the composer without changing the draft", async () => {
  const f = fixture();
  await f.sync([
    { id: "one", text: "第一段\n多行文字" },
    { id: "two", text: "第二段" },
  ]);
  assert.equal(f.editor.value, "原有草稿");
  assert.equal(f.inputEvents.length, 0);
  assert.equal(f.submissions.length, 0);
  assert.deepEqual(f.cards().map((card) => card.querySelector(".text").textContent), ["第一段\n多行文字", "第二段"]);
  assert.deepEqual(f.cards().map((card) => card.querySelector(".label").textContent), ["引用 1", "引用 2"]);
  assert.equal(f.host().parentNode, f.main);
  assert.equal(f.main.children[0], f.host());
  assert.equal(f.replies[0].message.type, "READY");
  assert.equal(f.replies[0].targetOrigin, origin);
  assert.equal(f.replies[1].message.type, "GET_QUOTES");
  assert.equal(f.replies[1].message.token, "test-token");
});

test("invalid, oversized and duplicate quotes are ignored", async () => {
  const f = fixture();
  await f.sync([
    null,
    { id: "blank", text: "  \n" },
    { id: "long", text: "x".repeat(60001) },
    { id: "valid", text: "保留" },
    { id: "valid", text: "重复" },
  ]);
  assert.deepEqual(f.cards().map((card) => card.querySelector(".text").textContent), ["保留"]);
});

test("removing one quote leaves the others and reports its id", async () => {
  const f = fixture();
  const entries = [
    { id: "one", text: "一" },
    { id: "two", text: "二" },
    { id: "three", text: "三" },
  ];
  await f.sync(entries);
  f.removeButton(1).dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true, isTrusted: true }));
  assert.deepEqual(f.cards().map((card) => card.dataset.quoteId), ["one", "three"]);
  assert.deepEqual(f.cards().map((card) => card.querySelector(".label").textContent), ["引用 1", "引用 2"]);
  assert.equal(f.editor.value, "原有草稿");
  assert(f.replies.some(({ message }) => message.type === "QUOTE_REMOVE" && message.id === "two"));
  await f.sync(entries);
  assert.deepEqual(f.cards().map((card) => card.dataset.quoteId), ["one", "three"]);
  assert.equal(f.inputEvents.length, 0);
  f.emit("click", { target: f.sendButton });
  await f.settle("QUOTES_CONSUMED");
  assert.deepEqual(f.submissions, ["【引用 1】\n一\n\n【引用 2】\n三\n\n原有草稿"]);
});

test("removing the last quote hides the host", async () => {
  const f = fixture();
  await f.sync([{ id: "one", text: "一" }]);
  assert.equal(f.host().hasAttribute("hidden"), false);
  f.removeButton(0).dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true, isTrusted: true }));
  assert.equal(f.host().hasAttribute("hidden"), true);
});

test("plain Enter submits quote blocks followed by the existing draft", async () => {
  const f = fixture({ existing: "请解释" });
  await f.sync([{ id: "one", text: "引用内容" }]);
  const sent = f.emit("keydown", { key: "Enter", target: f.editor });
  assert.equal(sent.defaultPrevented, true);
  await f.settle("QUOTES_CONSUMED");
  assert.deepEqual(f.submissions, ["【引用 1】\n引用内容\n\n请解释"]);
  assert.equal(f.editor.value, "");
  assert.equal(f.host().hasAttribute("hidden"), true);
  assert(f.replies.some(({ message }) => message.type === "QUOTES_CONSUMED" && message.ids[0] === "one"));
});

test("clicking the send button submits the same composed prompt", async () => {
  const f = fixture({ existing: "" });
  await f.sync([{ id: "one", text: "只有引用" }]);
  f.emit("click", { target: f.sendButton });
  await f.settle("QUOTES_CONSUMED");
  assert.deepEqual(f.submissions, ["【引用 1】\n只有引用"]);
  assert.equal(f.host().hasAttribute("hidden"), true);
});

test("modified Enter and IME Enter do not send", async () => {
  const f = fixture();
  await f.sync([{ id: "one", text: "引用" }]);
  for (const properties of [
    { key: "Enter", isTrusted: false },
    { key: "Enter", shiftKey: true },
    { key: "Enter", ctrlKey: true },
    { key: "Enter", altKey: true },
    { key: "Enter", metaKey: true },
    { key: "Enter", isComposing: true },
    { key: "Enter", keyCode: 229 },
  ]) {
    const sent = f.emit("keydown", { target: f.editor, ...properties });
    assert.equal(sent.defaultPrevented, false);
  }
  f.emit("compositionstart");
  const composing = f.emit("keydown", { key: "Enter", target: f.editor });
  assert.equal(composing.defaultPrevented, false);
  f.emit("compositionend");
  await f.settle();
  assert.equal(f.submissions.length, 0);
  assert.equal(f.editor.value, "原有草稿");
  assert.equal(f.cards().length, 1);
});

test("the native composer is untouched when no quotes exist", async () => {
  const f = fixture();
  await f.sync([]);
  const key = f.emit("keydown", { key: "Enter", target: f.editor });
  const click = f.emit("click", { target: f.sendButton });
  await f.settle();
  assert.equal(key.defaultPrevented, false);
  assert.equal(click.defaultPrevented, false);
  assert.equal(f.editor.value, "原有草稿");
  assert.equal(f.inputEvents.length, 0);
  assert.equal(f.submissions.length, 0);
});

test("a rejected send restores the draft and keeps quotes", async () => {
  const f = fixture({ acceptsSend: false });
  await f.sync([{ id: "one", text: "引用" }]);
  f.emit("click", { target: f.sendButton });
  await f.settle("ERROR");
  assert.equal(f.editor.value, "原有草稿");
  assert.deepEqual(f.cards().map((card) => card.dataset.quoteId), ["one"]);
  assert.equal(f.submissions.length, 0);
  assert(f.replies.some(({ message }) => message.type === "ERROR"));
  assert(!f.replies.some(({ message }) => message.type === "QUOTES_CONSUMED"));
});

test("a controlled editor that reverts writes preserves quotes and draft", async () => {
  const f = fixture({ revertOnInput: true });
  await f.sync([{ id: "one", text: "引用" }]);
  f.emit("click", { target: f.sendButton });
  await f.settle("ERROR");
  assert.equal(f.editor.value, "原有草稿");
  assert.deepEqual(f.cards().map((card) => card.dataset.quoteId), ["one"]);
  assert.equal(f.submissions.length, 0);
  assert(f.replies.some(({ message }) => message.type === "ERROR"));
});

test("missing editor means no card host or composer mutation", async () => {
  const f = fixture({ usable: false });
  await f.sync([{ id: "one", text: "引用" }]);
  assert.equal(f.host(), undefined);
  assert.equal(f.cards().length, 0);
  assert.equal(f.inputEvents.length, 0);
  assert.equal(f.editor.value, "原有草稿");
});
