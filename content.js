(() => {
  // Ordinary DeepSeek tabs are untouched: the bridge runs only inside our panel.
  if (window.parent === window || window.parent !== window.top) return;
  const NAMESPACE = "deepseek-sidebar-v1";
  const extensionOrigin = chrome.runtime.getURL("").replace(/\/$/, "");
  if (window.location.ancestorOrigins[0] !== extensionOrigin) return;
  const MAX_QUOTES = 20;
  const MAX_QUOTE_LENGTH = 60_000;
  const QUOTE_HOST_ATTRIBUTE = "data-deepseek-sidebar-quotes";
  const SUBMIT_TIMEOUT = 6000;

  let token;
  let quotes = [];
  let host;
  let list;
  let status;
  let statusMessage = "";
  let statusTimer;
  let syncRevision = 0;
  let observerTimer;
  let composing = false;
  let pending = false;
  const dismissed = new Set();

  function dismiss(ids) {
    for (const id of ids) dismissed.add(id);
    while (dismissed.size > 200) dismissed.delete(dismissed.values().next().value);
  }

  function isElement(value) {
    return value?.nodeType === 1;
  }

  function isEditor(element) {
    return isElement(element) && element.getAttribute("name") !== "user query" &&
      !element.closest('[role="dialog"], [aria-modal="true"]') &&
      element.getClientRects().length > 0;
  }

  function isUsable(element) {
    return isEditor(element) && !element.disabled && !element.readOnly &&
      element.getAttribute("aria-disabled") !== "true";
  }

  function isVisible(element) {
    return isElement(element) && element.getClientRects().length > 0 &&
      !element.closest("[hidden]");
  }

  function findEditor() {
    const preferred = [
      "textarea#chat-input",
      'textarea[placeholder*="DeepSeek"]',
      'textarea[name="search"]',
      'textarea[placeholder*="发送"]',
      'textarea[placeholder*="Message"]',
      'textarea[placeholder*="message"]',
      '[contenteditable="true"][role="textbox"]',
    ];
    for (const selector of preferred) {
      const match = [...document.querySelectorAll(selector)].find(isEditor);
      if (match) return match;
    }
    // Avoid accidentally writing into an unrelated editor when several exist.
    const candidates = [...document.querySelectorAll('textarea, [contenteditable="true"]')]
      .filter(isEditor);
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function reply(message) {
    void chrome.runtime.sendMessage({ namespace: NAMESPACE, token, ...message })
      .catch(() => showStatus("引用同步失败，请重新打开侧栏。"));
  }

  function isTextarea(editor) {
    return editor?.tagName === "TEXTAREA";
  }

  function readEditor(editor) {
    return isTextarea(editor) ? editor.value : (editor.innerText ?? editor.textContent ?? "");
  }

  async function writeEditor(editor, value) {
    editor.focus();
    if (isTextarea(editor)) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value")?.set;
      if (setter) setter.call(editor, value);
      else editor.value = value;
    } else {
      editor.innerText = value;
    }
    editor.dispatchEvent(new InputEvent("input", {
      bubbles: true, inputType: "insertReplacementText", data: value,
    }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (readEditor(editor) !== value) {
      throw new Error("输入框未保留引用内容，请检查后重试。");
    }
  }

  function isDisabled(button) {
    return button.disabled === true ||
      button.getAttribute("aria-disabled") === "true" ||
      button.classList?.contains("ds-button--disabled");
  }

  function composerControls(editor) {
    let scope = editor.parentElement;
    for (let depth = 0; scope && scope !== document.body && depth < 4; depth += 1) {
      const buttons = [...scope.querySelectorAll('button, [role="button"]')].filter(isVisible);
      for (const button of buttons) {
        const label = (button.getAttribute("aria-label") || button.getAttribute("title") || button.textContent).trim();
        const path = button.querySelector("svg path")?.getAttribute("d") || "";
        if (/停止|\bstop\b/i.test(label) || path.startsWith("M2 4.88") || button.querySelector(".ds-button__loading")) {
          return { scope, busy: true };
        }
        if (/^(发送(消息)?|send( message)?|提交|submit)$/i.test(label) || path.startsWith("M8.3125 ") ||
            button.id === "send" || button.getAttribute("type") === "submit" ||
            (button.classList.contains("ds-button--circle") && button.classList.contains("ds-button--primary"))) {
          return { scope, send: button };
        }
      }
      if (buttons.length || scope.tagName === "FORM") return { scope };
      scope = scope.parentElement;
    }
    return { scope: editor.parentElement };
  }

  function isPlainEnter(event) {
    return event.key === "Enter" && !event.shiftKey && !event.ctrlKey &&
      !event.altKey && !event.metaKey && !event.isComposing &&
      event.keyCode !== 229 && !composing;
  }

  function containsTarget(element, target) {
    return Boolean(element) && (target === element || element.contains?.(target));
  }

  function composeMessage(entries, draft) {
    const blocks = entries.map((entry, index) => `【引用 ${index + 1}】\n${entry.text}`);
    return [...blocks, draft.trim() ? draft : ""].filter(Boolean).join("\n\n").replace(/\r\n?/g, "\n");
  }

  function createHost() {
    host = document.createElement("div");
    host.setAttribute(QUOTE_HOST_ATTRIBUTE, "");
    host.setAttribute("hidden", "");
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        display: block;
        flex: none;
        max-height: 168px;
        overflow: auto;
        padding: 10px 12px 0;
        box-sizing: border-box;
        color: var(--dsw-alias-label-primary, #1f2329);
        font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      :host([hidden]) { display: none; }
      .quotes { display: grid; gap: 8px; }
      .quote {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
        padding: 8px 10px;
        border: 1px solid var(--dsw-alias-border-l2-darkmode-thin, #d9dde7);
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-2, #f4f6fa);
      }
      .icon {
        flex: none;
        color: var(--dsw-alias-brand-primary, #4d6bfe);
        font-size: 18px;
        line-height: 20px;
      }
      .body { min-width: 0; flex: 1; }
      .label {
        display: block;
        margin-bottom: 2px;
        color: var(--dsw-alias-label-secondary, #7a8190);
        font-size: 11px;
      }
      .text {
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .remove {
        flex: none;
        width: 24px;
        height: 24px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: var(--dsw-alias-label-secondary, #7a8190);
        cursor: pointer;
        font: 18px/24px system-ui, sans-serif;
      }
      .remove:hover { background: var(--dsw-alias-bg-mask-1, #00000012); }
      .remove:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); }
      .status {
        padding: 6px 2px 10px;
        color: #c2410c;
        font-size: 12px;
      }
      .status[hidden] { display: none; }
    `;
    list = document.createElement("div");
    list.className = "quotes";
    status = document.createElement("div");
    status.className = "status";
    status.setAttribute("role", "status");
    status.setAttribute("hidden", "");
    shadow.append(style, list, status);
  }

  function detachHost() {
    if (host?.parentNode) host.parentNode.removeChild(host);
  }

  function ensureHost(editor) {
    if (!host) createHost();
    const { scope } = composerControls(editor);
    let mount = scope?.parentElement || editor?.parentElement;
    if (!mount || mount === document.body || mount === document.documentElement) {
      mount = scope || editor?.parentElement;
    }
    if (!mount || mount === document.body || mount === document.documentElement) return false;
    if (host.parentNode !== mount) mount.insertBefore(host, mount.firstChild || null);
    return true;
  }

  function createCard(id) {
    const card = document.createElement("div");
    card.className = "quote";
    card.dataset.quoteId = id;
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "❝";
    const body = document.createElement("div");
    body.className = "body";
    const label = document.createElement("span");
    label.className = "label";
    const text = document.createElement("div");
    text.className = "text";
    body.append(label, text);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.setAttribute("aria-label", "移除此引用");
    remove.title = "移除此引用";
    remove.textContent = "×";
    remove.addEventListener("mousedown", (event) => event.preventDefault());
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeQuote(id);
    });
    card.append(icon, body, remove);
    return card;
  }

  function render() {
    const editor = findEditor();
    if (!editor) {
      detachHost();
      return;
    }
    if (!quotes.length && !statusMessage) {
      if (host && !host.hasAttribute("hidden")) host.setAttribute("hidden", "");
      return;
    }
    if (!ensureHost(editor)) {
      host?.setAttribute("hidden", "");
      return;
    }
    host.removeAttribute("hidden");
    const existing = new Map([...list.children].map((card) => [card.dataset.quoteId, card]));
    const wanted = new Set();
    quotes.forEach((entry, index) => {
      let card = existing.get(entry.id);
      if (!card) card = createCard(entry.id);
      const label = card.querySelector(".label");
      const text = card.querySelector(".text");
      if (label.textContent !== `引用 ${index + 1}`) label.textContent = `引用 ${index + 1}`;
      if (text.textContent !== entry.text) text.textContent = entry.text;
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
      wanted.add(entry.id);
    });
    for (const [id, card] of existing) {
      if (!wanted.has(id)) card.remove();
    }
    if (status.textContent !== statusMessage) status.textContent = statusMessage;
    const hidden = status.hasAttribute("hidden");
    if (statusMessage && hidden) status.removeAttribute("hidden");
    else if (!statusMessage && !hidden) status.setAttribute("hidden", "");
  }

  function showStatus(message) {
    statusMessage = String(message || "操作失败，请重试。").slice(0, 240);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      statusMessage = "";
      render();
    }, 6000);
    render();
  }

  function setQuotes(entries) {
    if (!Array.isArray(entries)) return;
    const next = [];
    const seen = new Set();
    for (const entry of entries.slice(0, MAX_QUOTES)) {
      if (!entry || typeof entry.id !== "string" || typeof entry.text !== "string" ||
          !entry.text.trim() || entry.text.length > MAX_QUOTE_LENGTH ||
          seen.has(entry.id) || dismissed.has(entry.id)) continue;
      seen.add(entry.id);
      next.push({ id: entry.id, text: entry.text });
    }
    quotes = next;
    render();
  }

  function removeQuote(id) {
    if (pending || !quotes.some((entry) => entry.id === id)) return;
    quotes = quotes.filter((entry) => entry.id !== id);
    dismiss([id]);
    statusMessage = "";
    clearTimeout(statusTimer);
    render();
    reply({ type: "QUOTE_REMOVE", id });
  }

  function dispatchEnter(editor) {
    editor.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    }));
  }

  async function waitForSubmission(editor, composed) {
    const deadline = Date.now() + SUBMIT_TIMEOUT;
    while (Date.now() < deadline) {
      const current = findEditor();
      if (current && !readEditor(current).trim()) return true;
      if (current === editor && readEditor(current) !== composed) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  async function submitWithQuotes(editor, useButton) {
    pending = true;
    const original = readEditor(editor);
    const ids = new Set(quotes.map(({ id }) => id));
    const composed = composeMessage(quotes, original);
    try {
      await writeEditor(editor, composed);
      if (findEditor() !== editor || !isUsable(editor) ||
          [...ids].some((id) => !quotes.some((quote) => quote.id === id))) {
        throw new Error("输入框或引用已变化，请检查后重新发送。");
      }
      const { send, busy } = composerControls(editor);
      if (busy || (useButton && !send) || (send && isDisabled(send))) {
        throw new Error("DeepSeek 暂时无法发送，请稍后重试。");
      }
      if (useButton) send.click();
      else dispatchEnter(editor);
      if (!await waitForSubmission(editor, composed)) {
        throw new Error("未确认发送，引用已保留。请先检查对话。");
      }
      quotes = quotes.filter((entry) => !ids.has(entry.id));
      dismiss(ids);
      statusMessage = "";
      clearTimeout(statusTimer);
      render();
      reply({ type: "QUOTES_CONSUMED", ids: [...ids] });
    } catch (error) {
      let reason = error.message;
      if (findEditor() === editor && readEditor(editor) === composed) {
        try {
          await writeEditor(editor, original);
        } catch {
          reason = "未能恢复原草稿，请检查输入框后再发送。";
        }
      }
      showStatus(reason);
      reply({ type: "ERROR", error: statusMessage });
    } finally {
      pending = false;
    }
  }

  function onSend(event) {
    if (!event.isTrusted || event.defaultPrevented || !quotes.length) return;
    const keyboard = event.type === "keydown";
    if (keyboard && !isPlainEnter(event)) return;
    const editor = findEditor();
    if (!isUsable(editor)) return;
    const { send, busy } = composerControls(editor);
    const useButton = containsTarget(send, event.target);
    if (busy || (!useButton && !(keyboard && containsTarget(editor, event.target)))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pending || event.repeat) return;
    void submitWithQuotes(editor, useButton);
  }

  window.addEventListener("message", async (event) => {
    const message = event.data;
    if (!event.isTrusted || event.source !== window.parent || event.origin !== extensionOrigin ||
        message?.namespace !== NAMESPACE || message.type !== "SYNC" ||
        !message.token || typeof message.token !== "string" || (token && message.token !== token)) return;
    token = message.token;
    const revision = ++syncRevision;
    try {
      const response = await chrome.runtime.sendMessage({ namespace: NAMESPACE, token, type: "GET_QUOTES" });
      if (revision === syncRevision) setQuotes(response?.entries);
    } catch {
      showStatus("引用同步失败，请重新打开侧栏。");
    }
  });
  window.parent.postMessage({ namespace: NAMESPACE, type: "READY" }, extensionOrigin);

  document.addEventListener("compositionstart", () => { composing = true; }, true);
  document.addEventListener("compositionend", () => {
    setTimeout(() => { composing = false; }, 20);
  }, true);
  document.addEventListener("keydown", onSend, true);
  document.addEventListener("click", onSend, true);

  const observer = new MutationObserver(() => {
    if (observerTimer || (!quotes.length && !statusMessage)) return;
    observerTimer = setTimeout(() => {
      observerTimer = undefined;
      render();
    }, 80);
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["disabled", "readonly", "aria-disabled", "style", "class", "hidden"],
  });
})();
