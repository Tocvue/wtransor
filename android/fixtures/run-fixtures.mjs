import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CONTENT_JS_PATH = path.join(ROOT, "app/src/main/assets/scripts/content.js");
const RESULTS_JSON_PATH = path.join(ROOT, "fixtures/fixture-results.json");
const RESULTS_MD_PATH = path.join(ROOT, "fixtures/fixture-results.md");

function parseSelectorList(selector) {
  return selector.split(",").map((part) => part.trim()).filter(Boolean);
}

function matchesSingleSelector(el, rawSel) {
  if (!el || el.nodeType !== 1) return false;
  let sel = rawSel.trim();
  if (!sel) return false;

  if (sel.includes(">")) {
    const parts = sel.split(">").map((s) => s.trim()).filter(Boolean);
    if (parts[0] === ":scope") {
      sel = parts.slice(1).join(" > ");
    } else {
      const last = parts.pop();
      if (!matchesSingleSelector(el, last)) return false;
      let cur = el.parentElement;
      while (parts.length > 0) {
        const expected = parts.pop();
        if (!cur || !matchesSingleSelector(cur, expected)) return false;
        cur = cur.parentElement;
      }
      return true;
    }
  }

  if (sel.startsWith(":scope ")) {
    sel = sel.slice(":scope ".length).trim();
  }

  if (sel.includes(" ")) {
    const tokens = sel.split(/\s+/).filter(Boolean);
    const last = tokens.pop();
    if (!matchesSingleSelector(el, last)) return false;
    let cur = el.parentElement;
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
      while (cur && !matchesSingleSelector(cur, tokens[i])) {
        cur = cur.parentElement;
      }
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  let rest = sel;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  while (rest.length > 0) {
    if (rest.startsWith("#")) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) return false;
      const expr = rest.slice(1, end).trim();
      rest = rest.slice(end + 1);
      const attrMatch = expr.match(/^([a-zA-Z0-9_:-]+)\s*(?:(\^=|\*=|=)\s*["']?([^"'\]]*)["']?(?:\s+i)?)?$/);
      if (!attrMatch) return false;
      const [, attrName, op, rawVal] = attrMatch;
      const actual = el.getAttribute(attrName);
      if (actual === null || actual === undefined) return false;
      if (op === "=") {
        if (actual !== rawVal) return false;
      } else if (op === "^=") {
        if (!actual.startsWith(rawVal)) return false;
      } else if (op === "*=") {
        const caseInsensitive = /\s+i$/i.test(expr);
        if (caseInsensitive) {
          if (!actual.toLowerCase().includes(rawVal.toLowerCase())) return false;
        } else if (!actual.includes(rawVal)) {
          return false;
        }
      }
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, selector, scopeEl = null) {
  for (const part of parseSelectorList(selector)) {
    if (part.startsWith(":scope >")) {
      const childSel = part.slice(":scope >".length).trim();
      if (scopeEl && el.parentElement === scopeEl && matchesSingleSelector(el, childSel)) return true;
    } else if (part.startsWith(":scope ")) {
      const descSel = part.slice(":scope ".length).trim();
      if (scopeEl && scopeEl !== el && scopeEl.contains(el) && matchesSingleSelector(el, descSel)) return true;
    } else if (matchesSingleSelector(el, part)) {
      return true;
    }
  }
  return false;
}

function createDomEnvironment({ viewportWidth = 390 } = {}) {
  const observers = new Set();
  const notifyMutations = (record) => {
    for (const obs of observers) obs._queue(record);
  };

  class MiniNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentElement = null;
      this.parentNode = null;
      this.childNodes = [];
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    remove() {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      const idx = parent.childNodes.indexOf(this);
      if (idx >= 0) parent.childNodes.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
      notifyMutations({ type: "childList", target: parent, addedNodes: [], removedNodes: [this] });
    }
  }

  class MiniText extends MiniNode {
    constructor(text) {
      super(3);
      this._data = String(text);
    }
    get textContent() { return this._data; }
    set textContent(v) {
      this._data = String(v);
      notifyMutations({ type: "characterData", target: this, addedNodes: [], removedNodes: [] });
    }
    get data() { return this._data; }
    get length() { return this._data.length; }
  }

  class MiniElement extends MiniNode {
    constructor(tagName) {
      super(1);
      this.tagName = tagName.toUpperCase();
      this.attributes = new Map();
      this.style = { setProperty(k, v) { this[k] = v; } };
      this.computedStyle = null;
      this._rect = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 };
      this._listeners = new Map();
      this.disabled = false;
      this.isContentEditable = false;
      this._classes = new Set();
      this.dataset = new Proxy({}, {
        get: (_, prop) => {
          const attr = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
          return this.attributes.get(attr);
        },
        set: (_, prop, value) => {
          const attr = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
          this.setAttribute(attr, String(value));
          return true;
        },
        deleteProperty: (_, prop) => {
          const attr = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
          this.removeAttribute(attr);
          return true;
        },
      });
      this.classList = {
        add: (...names) => {
          for (const n of names) if (n) this._classes.add(n);
          this.attributes.set("class", [...this._classes].join(" "));
        },
        remove: (...names) => {
          for (const n of names) this._classes.delete(n);
          this.attributes.set("class", [...this._classes].join(" "));
        },
        contains: (name) => this._classes.has(name),
      };
    }

    get id() { return this.getAttribute("id") || ""; }
    set id(v) { this.setAttribute("id", v); }
    get className() { return this.getAttribute("class") || ""; }
    set className(v) {
      this._classes = new Set(String(v).split(/\s+/).filter(Boolean));
      this.setAttribute("class", String(v));
    }
    get lang() { return this.getAttribute("lang") || ""; }
    set lang(v) { this.setAttribute("lang", v); }
    get dir() { return this.getAttribute("dir") || ""; }
    set dir(v) { this.setAttribute("dir", v); }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const siblings = this.parentElement.children;
      const idx = siblings.indexOf(this);
      return idx > 0 ? siblings[idx - 1] : null;
    }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const siblings = this.parentElement.children;
      const idx = siblings.indexOf(this);
      return idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : null;
    }
    get textContent() { return this.childNodes.map((n) => n.textContent || "").join(""); }
    set textContent(v) {
      const removed = [...this.childNodes];
      for (const c of removed) { c.parentNode = null; c.parentElement = null; }
      this.childNodes = [];
      const text = String(v);
      const added = [];
      if (text) {
        const tn = new MiniText(text);
        tn.parentNode = this;
        tn.parentElement = this;
        this.childNodes.push(tn);
        added.push(tn);
      }
      notifyMutations({ type: "childList", target: this, addedNodes: added, removedNodes: removed });
    }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() { return this.textContent; }
    set innerHTML(v) { this.textContent = v === "" ? "" : String(v); }
    setAttribute(name, value) {
      const key = String(name);
      const val = String(value);
      this.attributes.set(key, val);
      if (key === "class") this._classes = new Set(val.split(/\s+/).filter(Boolean));
      if (key === "contenteditable" && val === "true") this.isContentEditable = true;
      notifyMutations({ type: "attributes", target: this, attributeName: key, addedNodes: [], removedNodes: [] });
    }
    getAttribute(name) {
      const v = this.attributes.get(String(name));
      return v === undefined ? null : v;
    }
    hasAttribute(name) { return this.attributes.has(String(name)); }
    removeAttribute(name) {
      this.attributes.delete(String(name));
      notifyMutations({ type: "attributes", target: this, attributeName: String(name), addedNodes: [], removedNodes: [] });
    }
    append(...nodes) {
      const added = [];
      for (const n of nodes) {
        const node = typeof n === "string" ? new MiniText(n) : n;
        if (node.parentNode) node.remove();
        node.parentNode = this;
        node.parentElement = this;
        this.childNodes.push(node);
        added.push(node);
      }
      notifyMutations({ type: "childList", target: this, addedNodes: added, removedNodes: [] });
    }
    prepend(...nodes) {
      const added = [];
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const n = nodes[i];
        const node = typeof n === "string" ? new MiniText(n) : n;
        if (node.parentNode) node.remove();
        node.parentNode = this;
        node.parentElement = this;
        this.childNodes.unshift(node);
        added.unshift(node);
      }
      notifyMutations({ type: "childList", target: this, addedNodes: added, removedNodes: [] });
    }
    contains(node) {
      let cur = node;
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
    }
    matches(selector) { return matchesSelector(this, selector, null); }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, selector, null)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchesSelector(child, selector, this)) results.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return results;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return { ...this._rect }; }
    getClientRects() { return this._rect.width > 0 || this._rect.height > 0 ? [this._rect] : [{ width: 10, height: 10 }]; }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) fn(event);
      return !event.defaultPrevented;
    }
    click() { this.dispatchEvent({ type: "click", target: this, preventDefault() {} }); }
  }

  class MiniDocument {
    constructor() {
      this.documentElement = new MiniElement("html");
      this.head = new MiniElement("head");
      this.body = new MiniElement("body");
      this.documentElement.append(this.head, this.body);
      this.hidden = false;
      this.activeElement = this.body;
      this._listeners = new Map();
      this._execHandler = null;
    }
    createElement(tag) { return new MiniElement(tag); }
    getElementById(id) { return this.querySelector(`#${id}`); }
    querySelector(sel) { return this.documentElement.querySelector(sel); }
    querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    createTreeWalker(root, whatToShow) {
      const list = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (whatToShow === 4 && c.nodeType === 3) list.push(c);
          walk(c);
        }
      };
      walk(root);
      let idx = -1;
      return { nextNode() { idx += 1; return idx < list.length ? list[idx] : null; } };
    }
    createRange() {
      let startNode = null, startOffset = 0, endNode = null, endOffset = 0, selectedEl = null;
      return {
        setStart(n, o) { selectedEl = null; startNode = n; startOffset = o; },
        setEnd(n, o) { selectedEl = null; endNode = n; endOffset = o; },
        selectNodeContents(el) { selectedEl = el; startNode = el; endNode = el; startOffset = 0; endOffset = el.childNodes.length; },
        get startNode() { return startNode; },
        get endNode() { return endNode; },
        get startOffset() { return startOffset; },
        get endOffset() { return endOffset; },
        toString() {
          if (selectedEl) return selectedEl.textContent || "";
          if (!startNode || !endNode) return "";
          if (startNode === endNode) return (startNode.textContent || "").slice(startOffset, endOffset);
          const texts = [];
          let collecting = false;
          const walk = (n) => {
            for (const c of n.childNodes) {
              if (c.nodeType === 3) {
                if (c === startNode) { collecting = true; texts.push((c.textContent || "").slice(startOffset)); }
                else if (c === endNode) { texts.push((c.textContent || "").slice(0, endOffset)); collecting = false; }
                else if (collecting) texts.push(c.textContent || "");
              } else walk(c);
            }
          };
          walk(doc.documentElement);
          return texts.join("");
        },
      };
    }
    execCommand(cmd, showUI, val) { return this._execHandler ? this._execHandler(cmd, val) : false; }
  }

  const doc = new MiniDocument();
  let selectionRange = null;
  const selection = {
    removeAllRanges() { selectionRange = null; },
    addRange(r) { selectionRange = r; },
    get rangeCount() { return selectionRange ? 1 : 0; },
    getRangeAt() { return selectionRange; },
    toString() { return selectionRange ? selectionRange.toString() : ""; },
    get isCollapsed() { return !selectionRange; },
    get anchorNode() { return selectionRange?.startNode || null; },
    get focusNode() { return selectionRange?.endNode || null; },
    get anchorOffset() { return selectionRange?.startOffset || 0; },
    get focusOffset() { return selectionRange?.endOffset || 0; },
  };

  class MutationObserverStub {
    constructor(cb) {
      this._cb = cb;
      this._records = [];
      this._scheduled = false;
      observers.add(this);
    }
    observe() {}
    disconnect() { observers.delete(this); }
    _queue(record) {
      this._records.push(record);
      if (!this._scheduled) {
        this._scheduled = true;
        queueMicrotask(() => {
          this._scheduled = false;
          const batch = this._records.splice(0);
          if (batch.length) this._cb(batch);
        });
      }
    }
  }

  class DataTransferStub {
    constructor() { this.data = {}; }
    setData(k, v) { this.data[k] = v; }
    getData(k) { return this.data[k] || ""; }
  }

  class ClipboardEventStub {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.clipboardData = init.clipboardData;
    }
  }

  class InputEventStub {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.inputType = init.inputType || "";
      this.data = init.data || "";
    }
  }

  // Android WebViewCompat.addWebMessageListener bridge stub (no webkit.messageHandlers!)
  const win = {
    innerHeight: 844,
    innerWidth: viewportWidth,
    matchMedia(query) {
      const m = query.match(/max-width:\s*(\d+)px/);
      const max = m ? Number(m[1]) : 740;
      return { matches: win.innerWidth <= max, addEventListener() {} };
    },
    getComputedStyle(el) { return el?.computedStyle || el?.style || {}; },
    getSelection() { return selection; },
    visualViewport: { width: viewportWidth, height: 844, offsetLeft: 0, offsetTop: 0, addEventListener() {} },
    wtxAndroidBridge: {
      onmessage: null,
      postMessage() {},
    },
  };

  return {
    doc,
    win,
    Element: MiniElement,
    MutationObserver: MutationObserverStub,
    DataTransfer: DataTransferStub,
    ClipboardEvent: ClipboardEventStub,
    InputEvent: InputEventStub,
  };
}

function loadAndroidContentScript(env, bridgeHandler) {
  env.win.wtxAndroidBridge.postMessage = (rawJson) => {
    const req = JSON.parse(rawJson);
    Promise.resolve(bridgeHandler(req)).then((payload) => {
      env.win.wtxAndroidBridge.onmessage?.({ data: JSON.stringify({ id: req.id, payload }) });
    });
  };
  const context = {
    window: env.win,
    document: env.doc,
    Element: env.Element,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: env.MutationObserver,
    DataTransfer: env.DataTransfer,
    ClipboardEvent: env.ClipboardEvent,
    InputEvent: env.InputEvent,
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    globalThis: null,
    console,
    Map,
    Set,
    WeakMap,
    Promise,
    Error,
    Math,
    Object,
    Array,
    String,
    Boolean,
    Number,
    JSON,
  };
  context.globalThis = context;
  const code = fs.readFileSync(CONTENT_JS_PATH, "utf8");
  vm.runInNewContext(code, context, { filename: "content.js" });
  return { context, code };
}

function makeFlexMessage(doc, { id, text, alignItems, display = "flex", flexDirection = "column", rect = null, extraClass = "", quotedText = "" }) {
  const row = doc.createElement("div");
  if (id) row.setAttribute("data-id", id);
  const flexParent = doc.createElement("div");
  flexParent.computedStyle = { display, flexDirection, alignItems };
  const container = doc.createElement("div");
  container.setAttribute("data-testid", "msg-container");
  if (extraClass) container.classList.add(extraClass);
  if (rect) container._rect = rect;

  if (quotedText) {
    const quoted = doc.createElement("div");
    quoted.setAttribute("data-testid", "quoted-message");
    const qSpan = doc.createElement("span");
    qSpan.setAttribute("data-testid", "selectable-text");
    qSpan.textContent = quotedText;
    quoted.append(qSpan);
    container.append(quoted);
  }
  if (text !== null) {
    const textEl = doc.createElement("span");
    textEl.setAttribute("data-testid", "selectable-text");
    textEl.textContent = text;
    if (rect) textEl._rect = rect;
    container.append(textEl);
  }
  flexParent.append(container);
  row.append(flexParent);
  return { row, flexParent, container };
}

function setupMain(doc, title, width = 390) {
  const main = doc.createElement("div");
  main.id = "main";
  main._rect = { left: 0, right: width, top: 0, bottom: 800, width, height: 800 };
  const header = doc.createElement("header");
  const titleEl = doc.createElement("span");
  titleEl.setAttribute("data-testid", "conversation-info-header-chat-title");
  titleEl.setAttribute("title", title);
  titleEl.textContent = title;
  header.append(titleEl);
  const list = doc.createElement("div");
  list.className = "message-list";
  const footer = doc.createElement("footer");
  const composer = doc.createElement("div");
  composer.setAttribute("contenteditable", "true");
  composer.setAttribute("role", "textbox");
  composer.isContentEditable = true;
  footer.append(composer);
  main.append(header, list, footer);
  doc.body.append(main);
  return { main, header, titleEl, list, composer };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

async function runCase(id, description, fn) {
  try {
    const detail = await fn();
    results.push({ id, description, status: "PASS", detail: detail || "" });
    console.log(`PASS  ${id}: ${description}`);
  } catch (err) {
    results.push({ id, description, status: "FAIL", detail: err?.stack || String(err) });
    console.error(`FAIL  ${id}: ${description}\n${err?.stack || err}`);
  }
}

await runCase("A1", "Android WebMessageListener bridge + duplicate injection guard + slab viewport meta", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list } = setupMain(env.doc, "Android Slab Chat", 390);
  const m = makeFlexMessage(env.doc, { id: "false_a1_1", text: "Hello from Android test", alignItems: "flex-start" });
  list.append(m.row);

  let settingsCalls = 0;
  const { context, code } = loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") {
      settingsCalls += 1;
      return { enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" };
    }
    if (msg.type === "translate") return { ok: true, text: "来自安卓测试的问候", sourceLanguage: "EN" };
    return { ok: true };
  });

  // Re-injecting content.js a second time must be a no-op
  vm.runInContext(code, vm.createContext(context));
  await wait(350);

  const meta = env.doc.querySelector('meta[name="viewport"]');
  assert.match(meta?.getAttribute("content") || "", /width=device-width/);
  assert.equal(settingsCalls, 1);
  assert.equal(m.container.querySelector(":scope > .wtx-translation")?.querySelector(".wtx-body")?.textContent, "来自安卓测试的问候");
  return `viewport="${meta.getAttribute("content")}", settingsCalls=${settingsCalls}`;
});

await runCase("A2", "New WA flex parent direction (wide nearly-centered bubbles) via Android bridge", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list } = setupMain(env.doc, "Slab Wide Bubble", 390);
  const wideIn = makeFlexMessage(env.doc, {
    id: "false_a2_in",
    text: "Hola, necesito cotizacion para 500 unidades.",
    alignItems: "flex-start",
    rect: { left: 16, right: 374, top: 0, bottom: 40, width: 358, height: 40 },
  });
  const wideOut = makeFlexMessage(env.doc, {
    id: "true_a2_out",
    text: "Claro, le enviamos la oferta hoy.",
    alignItems: "flex-end",
    rect: { left: 16, right: 374, top: 50, bottom: 90, width: 358, height: 40 },
  });
  list.append(wideIn.row, wideOut.row);

  loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "ES" };
    return { ok: true };
  });

  await wait(350);
  assert.equal(wideIn.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "incoming");
  assert.equal(wideOut.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "outgoing");
  return "flex-start -> incoming, flex-end -> outgoing";
});

await runCase("A3", "Old .message-in/.message-out wins over flex parent", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list } = setupMain(env.doc, "Legacy Markers", 390);
  const oldIn = makeFlexMessage(env.doc, { id: "false_a3_1", text: "Good afternoon.", alignItems: "flex-end", extraClass: "message-in" });
  const oldOut = makeFlexMessage(env.doc, { id: "true_a3_2", text: "Sending invoice.", alignItems: "flex-start", extraClass: "message-out" });
  list.append(oldIn.row, oldOut.row);

  loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "EN" };
    return { ok: true };
  });

  await wait(350);
  assert.equal(oldIn.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "incoming");
  assert.equal(oldOut.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "outgoing");
  return "explicit markers override flex parent";
});

await runCase("A4", "Unknown alignment skipped from scan, context, and customer language", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list, composer } = setupMain(env.doc, "Unknown Dir", 390);
  const unk = makeFlexMessage(env.doc, {
    id: "false_a4_1",
    text: "Bonjour, inconnu.",
    alignItems: "center",
    rect: { left: 95, right: 295, top: 0, bottom: 40, width: 200, height: 40 },
  });
  const out = makeFlexMessage(env.doc, { id: "true_a4_2", text: "Thanks for reaching out.", alignItems: "flex-end" });
  list.append(unk.row, out.row);
  composer.textContent = "请问需要哪种规格？";

  const calls = [];
  const { context } = loadAndroidContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "EN" };
    return { ok: true };
  });

  await wait(350);
  assert.equal(unk.container.querySelector(":scope > .wtx-translation"), null);
  const trCalls = calls.filter((c) => c.type === "translate");
  assert.equal(trCalls.length, 1);
  assert.equal(trCalls[0].context, "");
  await context.wtxMobile.translateComposer();
  assert.equal(calls.filter((c) => c.type === "detectLanguage").length, 0);
  assert.match(env.doc.querySelector("#wtx-notice")?.textContent || "", /尚未检测到客户语言/);
  return "unknown direction never treated as Customer";
});

await runCase("A5", "Quoted message excluded and cannot set customer language", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list, composer } = setupMain(env.doc, "Quote Chat", 390);
  const outQuote = makeFlexMessage(env.doc, {
    id: "true_a5_1",
    text: "好的，收到。",
    quotedText: "Hola, precio por favor.",
    alignItems: "flex-end",
  });
  list.append(outQuote.row);
  composer.textContent = "明天给您发报价。";

  const calls = [];
  const { context } = loadAndroidContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    return { ok: true };
  });

  await wait(350);
  await context.wtxMobile.translateComposer();
  assert.equal(calls.filter((c) => c.type === "detectLanguage" || c.type === "translate").length, 0);
  return "quoted text excluded";
});

await runCase("A6", "12 loaded history messages + scroll-up prepend older messages (no 8-cap)", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list } = setupMain(env.doc, "History Chat", 390);
  for (let i = 4; i <= 15; i += 1) {
    list.append(makeFlexMessage(env.doc, { id: `false_a6_${i}`, text: `Loaded message ${i}`, alignItems: "flex-start" }).row);
  }
  const order = [];
  loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "translate") {
      order.push(msg.text);
      return { ok: true, text: `译:${msg.text}`, sourceLanguage: "EN" };
    }
    return { ok: true };
  });

  await wait(450);
  assert.equal(order.length, 12);
  assert.equal(order[0], "Loaded message 15");
  assert.equal(order[11], "Loaded message 4");

  for (let i = 3; i >= 1; i -= 1) {
    list.prepend(makeFlexMessage(env.doc, { id: `false_a6_${i}`, text: `Older message ${i}`, alignItems: "flex-start" }).row);
  }
  await wait(400);
  assert.equal(order.length, 15);
  return `initial=12 newest-first, after prepend=15 total`;
});

await runCase("A7", "Conversation-switch async isolation (stale in-flight scan discarded)", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { titleEl, list } = setupMain(env.doc, "Alice", 390);
  const a1 = makeFlexMessage(env.doc, { id: "false_a7_a", text: "Hello Alice", alignItems: "flex-start" });
  list.append(a1.row);

  let releaseAlice = null;
  loadAndroidContentScript(env, (msg) => {
    if (msg.type === "settings") return Promise.resolve({ enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" });
    if (msg.type === "translate" && msg.text === "Hello Alice") {
      return new Promise((resolve) => {
        releaseAlice = () => resolve({ ok: true, text: "STALE", sourceLanguage: "EN" });
      });
    }
    return Promise.resolve({ ok: true, text: `ZH:${msg.text}`, sourceLanguage: "ES" });
  });

  await wait(320);
  assert.ok(releaseAlice);
  titleEl.setAttribute("title", "Bob");
  titleEl.textContent = "Bob";
  a1.row.remove();
  const b1 = makeFlexMessage(env.doc, { id: "false_a7_b", text: "Hola Bob", alignItems: "flex-start" });
  list.append(b1.row);

  releaseAlice();
  await wait(450);
  assert.equal(a1.container.querySelector(":scope > .wtx-translation"), null);
  assert.equal(b1.container.querySelector(":scope > .wtx-translation")?.querySelector(".wtx-body")?.textContent, "ZH:Hola Bob");
  return "stale Alice response blocked; Bob translated";
});

await runCase("A8", "Draft language uses incoming only + confirm replace leaves translation only (including beforeinput fallback)", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list, composer } = setupMain(env.doc, "Draft Android", 390);
  list.append(makeFlexMessage(env.doc, { id: "false_a8_in", text: "Hola, cual es la garantia?", alignItems: "flex-start" }).row);
  list.append(makeFlexMessage(env.doc, { id: "true_a8_out", text: "Hello, sending English reply.", alignItems: "flex-end" }).row);

  const p = env.doc.createElement("p");
  const lexSpan = env.doc.createElement("span");
  lexSpan.setAttribute("data-lexical-text", "true");
  lexSpan.textContent = "质保一年。";
  p.append(lexSpan);
  composer.append(p);

  // Test Chromium beforeinput fallback path: execCommand("insertText") fails, delete succeeds, beforeinput commits!
  env.doc._execHandler = (cmd) => {
    if (cmd === "delete") {
      lexSpan.textContent = "";
      return true;
    }
    return false;
  };
  composer.addEventListener("beforeinput", (ev) => {
    if (ev.inputType === "insertText") lexSpan.textContent = ev.data;
  });

  let sent = 0;
  const calls = [];
  const { context } = loadAndroidContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "detectLanguage") return { ok: true, sourceLanguage: "ES" };
    if (msg.type === "translate") return { ok: true, text: "La garantía es de un año.", sourceLanguage: "ZH" };
    if (msg.type === "send") { sent += 1; return { ok: true }; }
    return { ok: true };
  });

  await wait(300);
  await context.wtxMobile.translateComposer();
  assert.equal(calls.find((c) => c.type === "detectLanguage")?.text, "Hola, cual es la garantia?");
  assert.equal(calls.find((c) => c.type === "translate")?.targetLanguage, "ES");
  assert.equal(composer.textContent.trim(), "质保一年。");

  const replaceBtn = env.doc.querySelector("#wtx-preview").querySelectorAll("button").find((b) => b.textContent === "替换输入内容");
  replaceBtn.click();
  await wait(120);
  assert.equal(composer.textContent.trim(), "La garantía es de un año.");
  assert.equal(sent, 0);
  return `incoming-only ES detected, Chromium beforeinput replace committed "${composer.textContent.trim()}", sent=${sent}`;
});

await runCase("A9", "Opening chat scrolls to latest message and keyboard shrink clamps #main above keyboard", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const app = env.doc.createElement("div");
  app.id = "app";
  const wrapper = env.doc.createElement("div");
  wrapper.className = "app-wrapper-web";
  app.append(wrapper);
  env.doc.body.append(app);

  const { main, list, composer } = setupMain(env.doc, "Keyboard Test", 390);
  wrapper.append(main);
  list.setAttribute("data-testid", "conversation-panel-messages");
  list.scrollHeight = 2400;
  list.clientHeight = 500;
  list.scrollTop = 0;

  const footer = main.querySelector("footer");
  footer._rect = { left: 0, right: 390, top: 470, bottom: 530, width: 390, height: 60 };

  let scrollCalls = 0;
  env.win.scrollY = 120;
  env.win.scrollTo = () => { scrollCalls += 1; };
  env.win.visualViewport.height = 410;
  env.win.innerHeight = 844;
  composer.focus();

  loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: false, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    return { ok: true };
  });

  await wait(180);
  assert.equal(env.doc.documentElement.classList.contains("wtx-viewport-fit"), true);
  assert.equal(env.doc.documentElement.style["--wtx-visual-height"], "410px");
  assert.equal(wrapper.dataset.wtxViewportChain, "true");
  assert.equal(main.style["max-height"], "410px");
  assert.equal(list.scrollTop, 2400);
  assert.equal(scrollCalls, 0);
  return `scrollTop=${list.scrollTop}, maxMainHeight=${main.style["max-height"]}, noWindowScrollFight=${scrollCalls === 0}`;
});

await runCase("A10", "Chromium paste replacement succeeds even when Selection normalizes anchorNode to parent element", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const { list, composer } = setupMain(env.doc, "Paste Norm Test", 390);
  list.append(makeFlexMessage(env.doc, { id: "false_a10_in", text: "Que increible la verdad", alignItems: "flex-start" }).row);

  const p = env.doc.createElement("p");
  const lexSpan = env.doc.createElement("span");
  lexSpan.setAttribute("data-lexical-text", "true");
  lexSpan.textContent = "兄弟 到底什么时候付款啊";
  p.append(lexSpan);
  composer.append(p);

  // Simulate Chromium normalizing anchorNode/focusNode away from raw Text node to <p>
  const origSel = env.win.getSelection();
  env.win.getSelection = () => ({
    ...origSel,
    removeAllRanges: () => origSel.removeAllRanges(),
    addRange: (r) => origSel.addRange(r),
    get isCollapsed() { return origSel.isCollapsed; },
    get rangeCount() { return origSel.rangeCount; },
    getRangeAt: (i) => origSel.getRangeAt(i),
    toString: () => origSel.toString(),
    get anchorNode() { return p; },
    get focusNode() { return p; },
    get anchorOffset() { return 0; },
    get focusOffset() { return 1; },
  });

  // Simulate Lexical handling ClipboardEvent("paste") directly
  composer.addEventListener("paste", (ev) => {
    const pasted = ev.clipboardData?.getData("text/plain") || "";
    lexSpan.textContent = pasted;
  });

  const { context } = loadAndroidContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "detectLanguage") return { ok: true, sourceLanguage: "ES" };
    if (msg.type === "translate") return { ok: true, text: "Hermano, ¿cuándo se va a realizar el pago exactamente?", sourceLanguage: "ZH" };
    return { ok: true };
  });

  await wait(300);
  await context.wtxMobile.translateComposer();
  const replaceBtn = env.doc.querySelector("#wtx-preview").querySelectorAll("button").find((b) => b.textContent === "替换输入内容");
  replaceBtn.click();
  await wait(120);
  assert.equal(composer.textContent.trim(), "Hermano, ¿cuándo se va a realizar el pago exactamente?");
  assert.equal(env.doc.querySelector("#wtx-preview"), null);
  return `paste committed cleanly with normalized selection: "${composer.textContent.trim()}"`;
});

const summary = {
  ranAt: new Date().toISOString(),
  nodeVersion: process.version,
  targetScript: CONTENT_JS_PATH,
  total: results.length,
  passed: results.filter((r) => r.status === "PASS").length,
  failed: results.filter((r) => r.status === "FAIL").length,
  results,
};

fs.writeFileSync(RESULTS_JSON_PATH, JSON.stringify(summary, null, 2) + "\n", "utf8");
const mdLines = [
  "# WTransor Android content.js Fixture Results",
  "",
  `- Ran at: ${summary.ranAt}`,
  `- Node: ${summary.nodeVersion}`,
  `- Passed: ${summary.passed}/${summary.total}`,
  "",
  "| Case | Description | Status | Detail |",
  "|---|---|---|---|",
  ...results.map((r) => `| ${r.id} | ${r.description} | ${r.status} | ${r.detail.replaceAll("|", "\\|").replaceAll("\n", " ")} |`),
  "",
];
fs.writeFileSync(RESULTS_MD_PATH, mdLines.join("\n"), "utf8");
console.log(`\nSummary: ${summary.passed}/${summary.total} passed -> ${RESULTS_MD_PATH}`);
if (summary.failed > 0) process.exit(1);
