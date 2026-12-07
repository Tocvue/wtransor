import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CONTENT_JS_PATH = path.join(ROOT, "WhatsAppTranslator/Scripts/content.js");
const RESULTS_JSON_PATH = path.join(ROOT, "fixtures/fixture-results.json");
const RESULTS_MD_PATH = path.join(ROOT, "fixtures/fixture-results.md");

function parseSelectorList(selector) {
  return selector
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function matchesSingleSelector(el, rawSel) {
  if (!el || el.nodeType !== 1) return false;
  let sel = rawSel.trim();
  if (!sel) return false;

  // Handle descendant / child combinators right-to-left
  if (sel.includes(">")) {
    const parts = sel.split(">").map((s) => s.trim()).filter(Boolean);
    if (parts[0] === ":scope") {
      // :scope > X handled by caller or direct parent check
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

  // Match simple compound selector: tag#id.class[attr...]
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

function createDomEnvironment({ viewportWidth = 1024 } = {}) {
  const observers = new Set();

  function notifyMutations(record) {
    for (const obs of observers) {
      obs._queue(record);
    }
  }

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
      this.style = {
        setProperty(k, v) { this[k] = v; },
      };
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
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children.at(-1) || null; }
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

    get textContent() {
      return this.childNodes.map((n) => n.textContent || "").join("");
    }
    set textContent(v) {
      const removed = [...this.childNodes];
      for (const c of removed) {
        c.parentNode = null;
        c.parentElement = null;
      }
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
    set innerHTML(v) {
      if (v === "") {
        this.textContent = "";
      } else {
        this.textContent = String(v);
      }
    }

    setAttribute(name, value) {
      const key = String(name);
      const val = String(value);
      this.attributes.set(key, val);
      if (key === "class") {
        this._classes = new Set(val.split(/\s+/).filter(Boolean));
      }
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

    insertBefore(newNode, refNode) {
      if (!refNode) { this.append(newNode); return newNode; }
      const idx = this.childNodes.indexOf(refNode);
      if (idx < 0) { this.append(newNode); return newNode; }
      if (newNode.parentNode) newNode.remove();
      newNode.parentNode = this;
      newNode.parentElement = this;
      this.childNodes.splice(idx, 0, newNode);
      notifyMutations({ type: "childList", target: this, addedNodes: [newNode], removedNodes: [] });
      return newNode;
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    matches(selector) {
      return matchesSelector(this, selector, null);
    }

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

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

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
    click() {
      this.dispatchEvent({ type: "click", target: this, preventDefault() {} });
    }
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
    createTextNode(text) { return new MiniText(text); }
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
      return {
        nextNode() {
          idx += 1;
          return idx < list.length ? list[idx] : null;
        },
      };
    }
    createRange() {
      let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
      return {
        setStart(n, o) { startNode = n; startOffset = o; },
        setEnd(n, o) { endNode = n; endOffset = o; },
        get startNode() { return startNode; },
        get endNode() { return endNode; },
        get startOffset() { return startOffset; },
        get endOffset() { return endOffset; },
        toString() {
          if (!startNode || !endNode) return "";
          if (startNode === endNode) return (startNode.textContent || "").slice(startOffset, endOffset);
          // Collect all text nodes between startNode and endNode in document order
          const texts = [];
          let collecting = false;
          const walk = (n) => {
            for (const c of n.childNodes) {
              if (c.nodeType === 3) {
                if (c === startNode) {
                  collecting = true;
                  texts.push((c.textContent || "").slice(startOffset));
                } else if (c === endNode) {
                  texts.push((c.textContent || "").slice(0, endOffset));
                  collecting = false;
                } else if (collecting) {
                  texts.push(c.textContent || "");
                }
              } else {
                walk(c);
              }
            }
          };
          walk(doc.documentElement);
          return texts.join("");
        },
      };
    }
    execCommand(cmd, showUI, val) {
      if (this._execHandler) return this._execHandler(cmd, val);
      return false;
    }
  }

  const doc = new MiniDocument();

  let selectionRange = null;
  const selection = {
    removeAllRanges() { selectionRange = null; },
    addRange(r) { selectionRange = r; },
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

  const win = {
    innerHeight: 844,
    innerWidth: viewportWidth,
    matchMedia(query) {
      const m = query.match(/max-width:\s*(\d+)px/);
      const max = m ? Number(m[1]) : 740;
      return {
        matches: win.innerWidth <= max,
        addEventListener() {},
      };
    },
    getComputedStyle(el) {
      return el?.computedStyle || el?.style || {};
    },
    getSelection() { return selection; },
    visualViewport: {
      width: viewportWidth,
      height: 844,
      offsetLeft: 0,
      offsetTop: 0,
      addEventListener() {},
    },
    webkit: {
      messageHandlers: {
        wtxPrototype: {
          postMessage: async () => ({ ok: true }),
        },
      },
    },
  };

  return { doc, win, Element: MiniElement, MutationObserver: MutationObserverStub, DataTransfer: DataTransferStub, ClipboardEvent: ClipboardEventStub };
}

function loadContentScript(env, bridgeHandler) {
  env.win.webkit.messageHandlers.wtxPrototype.postMessage = bridgeHandler;
  const context = {
    window: env.win,
    document: env.doc,
    Element: env.Element,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: env.MutationObserver,
    DataTransfer: env.DataTransfer,
    ClipboardEvent: env.ClipboardEvent,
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
  };
  context.globalThis = context;
  const code = fs.readFileSync(CONTENT_JS_PATH, "utf8");
  vm.runInNewContext(code, context, { filename: "content.js" });
  return context;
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

function setupMain(doc, title, width = 800) {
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

await runCase("F1", "New WA structure without .message-in/.message-out: vertical flex align-items flex-start/flex-end, including wide nearly-centered bubbles", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list } = setupMain(env.doc, "Test Customer A", 400);
  // Wide nearly-centered bubbles (gap diff < 7% of 400 = 28px; left=20, right=20 -> diff=0)
  const wideIn = makeFlexMessage(env.doc, {
    id: "false_111_in1",
    text: "Hola, necesito cotizacion para 500 etiquetas electronicas por favor",
    alignItems: "flex-start",
    rect: { left: 20, right: 380, top: 0, bottom: 40, width: 360, height: 40 },
  });
  const wideOut = makeFlexMessage(env.doc, {
    id: "true_111_out1",
    text: "Claro, con gusto le enviamos la cotizacion detallada hoy mismo",
    alignItems: "flex-end",
    rect: { left: 20, right: 380, top: 50, bottom: 90, width: 360, height: 40 },
  });
  list.append(wideIn.row, wideOut.row);

  const calls = [];
  loadContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "ES" };
    return { ok: true };
  });

  await wait(350);
  const inCard = wideIn.container.querySelector(":scope > .wtx-translation");
  const outCard = wideOut.container.querySelector(":scope > .wtx-translation");
  assert.equal(inCard?.dataset.wtxDirection, "incoming");
  assert.equal(outCard?.dataset.wtxDirection, "outgoing");
  assert.equal(inCard?.querySelector(".wtx-body")?.textContent, "ZH:Hola, necesito cotizacion para 500 etiquetas electronicas por favor");
  assert.equal(outCard?.querySelector(".wtx-body")?.textContent, "ZH:Claro, con gusto le enviamos la cotizacion detallada hoy mismo");
  return `incoming=${inCard.dataset.wtxDirection}, outgoing=${outCard.dataset.wtxDirection}, translateCalls=${calls.filter((c) => c.type === "translate").length}`;
});

await runCase("F2", "Old .message-in / .message-out still wins over flex parent", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list } = setupMain(env.doc, "Legacy Chat", 400);
  // Put opposite flex alignItems to prove .message-in/.message-out takes precedence (Priority A > Priority B)
  const oldIn = makeFlexMessage(env.doc, {
    id: "false_222_in1",
    text: "Good morning, please quote ESL 2.9 inch.",
    alignItems: "flex-end",
    extraClass: "message-in",
  });
  const oldOut = makeFlexMessage(env.doc, {
    id: "true_222_out1",
    text: "Thank you, sending specs shortly.",
    alignItems: "flex-start",
    extraClass: "message-out",
  });
  list.append(oldIn.row, oldOut.row);

  loadContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "EN" };
    return { ok: true };
  });

  await wait(350);
  assert.equal(oldIn.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "incoming");
  assert.equal(oldOut.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "outgoing");
  return "explicit .message-in/.message-out overrode conflicting flex align-items";
});

await runCase("F3", "Narrow and wide conversation widths both classify direction properly", async () => {
  for (const width of [360, 1100]) {
    const env = createDomEnvironment({ viewportWidth: width });
    const { list } = setupMain(env.doc, `Width-${width}`, width);
    // Test both flex-start/flex-end (new) and narrow geometry fallback (non-flex parent)
    const flexIn = makeFlexMessage(env.doc, {
      id: `false_${width}_1`,
      text: "Bonjour, quel est le prix unitaire?",
      alignItems: "start",
      flexDirection: "column-reverse",
      rect: { left: 20, right: width - 20, top: 0, bottom: 40, width: width - 40, height: 40 },
    });
    const geomOut = makeFlexMessage(env.doc, {
      id: `true_${width}_2`,
      text: "Bonjour, voici notre tarif.",
      display: "block",
      flexDirection: "row",
      alignItems: "normal",
      rect: { left: width - 210, right: width - 20, top: 50, bottom: 90, width: 190, height: 40 },
    });
    list.append(flexIn.row, geomOut.row);

    loadContentScript(env, async (msg) => {
      if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
      if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "FR" };
      return { ok: true };
    });

    await wait(350);
    assert.equal(flexIn.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "incoming");
    assert.equal(geomOut.container.querySelector(":scope > .wtx-translation")?.dataset.wtxDirection, "outgoing");
  }
  return "verified narrow (360px) and wide (1100px) widths";
});

await runCase("F4", "Unknown alignment (center or non-vertical-flex) is NOT classified incoming and NOT used for customer language or context", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list, composer } = setupMain(env.doc, "Unknown Direction Chat", 400);
  const centeredUnknown = makeFlexMessage(env.doc, {
    id: "false_unk_1",
    text: "Bonjour, ceci est un message centre inconnu.",
    alignItems: "center",
    rect: { left: 100, right: 300, top: 0, bottom: 40, width: 200, height: 40 },
  });
  const rowFlexUnknown = makeFlexMessage(env.doc, {
    id: "false_unk_2",
    text: "Hallo, horizontales Flex ohne Geometrie.",
    display: "flex",
    flexDirection: "row",
    alignItems: "flex-start",
    rect: { left: 20, right: 380, top: 50, bottom: 90, width: 360, height: 40 },
  });
  const trueOut = makeFlexMessage(env.doc, {
    id: "true_unk_3",
    text: "Thank you for contacting us.",
    alignItems: "flex-end",
    rect: { left: 20, right: 380, top: 100, bottom: 140, width: 360, height: 40 },
  });
  list.append(centeredUnknown.row, rowFlexUnknown.row, trueOut.row);

  composer.textContent = "你好，请问需要多少数量？";
  const calls = [];
  const ctx = loadContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    if (msg.type === "translate") return { ok: true, text: `ZH:${msg.text}`, sourceLanguage: "EN" };
    return { ok: true };
  });

  await wait(350);
  // Unknown messages must NOT have been translated as incoming!
  assert.equal(centeredUnknown.container.querySelector(":scope > .wtx-translation"), null);
  assert.equal(rowFlexUnknown.container.querySelector(":scope > .wtx-translation"), null);
  // Only trueOut should be translated, and its context must NOT contain "Customer:" from unknown nodes
  const trCalls = calls.filter((c) => c.type === "translate");
  assert.equal(trCalls.length, 1);
  assert.equal(trCalls[0].text, "Thank you for contacting us.");
  assert.equal(trCalls[0].context, "");

  // Draft translation with only unknown + outgoing messages must NOT pick a customer language
  await ctx.wtxMobile.translateComposer();
  const detectCalls = calls.filter((c) => c.type === "detectLanguage");
  assert.equal(detectCalls.length, 0);
  assert.match(env.doc.querySelector("#wtx-notice")?.textContent || "", /尚未检测到客户语言/);
  return "unknown align-items=center & flex-direction=row skipped from scan, context, and draft language";
});

await runCase("F5", "Quoted message excluded and does not set customer language", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list, composer } = setupMain(env.doc, "Quoted Test", 400);
  // Outgoing message quoting an earlier Spanish text; no incoming messages exist!
  const outWithQuote = makeFlexMessage(env.doc, {
    id: "true_q_1",
    text: "收到，我们明天确认。",
    quotedText: "Hola, necesito presupuesto urgente.",
    alignItems: "flex-end",
  });
  list.append(outWithQuote.row);
  composer.textContent = "明天发给您报价单。";

  const calls = [];
  const ctx = loadContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: true, outgoingTarget: "auto" };
    return { ok: true };
  });

  await wait(350);
  await ctx.wtxMobile.translateComposer();
  assert.equal(calls.filter((c) => c.type === "translate" || c.type === "detectLanguage").length, 0);
  assert.match(env.doc.querySelector("#wtx-notice")?.textContent || "", /尚未检测到客户语言/);

  // Now add a real incoming French message with a quoted Spanish snippet: French body must win, not quoted Spanish
  const inWithQuote = makeFlexMessage(env.doc, {
    id: "false_q_2",
    text: "Merci pour votre reponse rapide.",
    quotedText: "Hola, necesito presupuesto urgente.",
    alignItems: "flex-start",
  });
  list.append(inWithQuote.row);
  await wait(350);
  const trCalls = calls.filter((c) => c.type === "translate");
  assert.equal(trCalls.length, 1);
  assert.equal(trCalls[0].text, "Merci pour votre reponse rapide.");
  return "quoted-message excluded from both scan and customer language resolution";
});

await runCase("F6", "9+ already-loaded history messages are scanned newest-first with no last-8 cutoff", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list } = setupMain(env.doc, "Long History Chat", 400);
  const total = 12;
  const msgs = [];
  for (let i = 1; i <= total; i += 1) {
    const m = makeFlexMessage(env.doc, {
      id: `false_hist_${i}`,
      text: `Customer message number ${i} in English.`,
      alignItems: "flex-start",
    });
    list.append(m.row);
    msgs.push(m);
  }

  const order = [];
  loadContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "translate") {
      order.push(msg.text);
      return { ok: true, text: `译:${msg.text}`, sourceLanguage: "EN" };
    }
    return { ok: true };
  });

  await wait(450);
  assert.equal(order.length, total);
  assert.equal(order[0], "Customer message number 12 in English.");
  assert.equal(order[total - 1], "Customer message number 1 in English.");
  for (const m of msgs) {
    assert.ok(m.container.querySelector(":scope > .wtx-translation"), "every loaded message must have translation card");
  }
  return `translated all ${order.length} messages newest-first (12 -> 1)`;
});

await runCase("F7", "Scroll-up appending older messages at the top triggers scan of newly loaded older nodes", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list } = setupMain(env.doc, "Scroll Up Chat", 400);
  const initialMsgs = [];
  for (let i = 5; i <= 10; i += 1) {
    const m = makeFlexMessage(env.doc, {
      id: `false_scroll_${i}`,
      text: `Message ${i} from buyer`,
      alignItems: "flex-start",
    });
    list.append(m.row);
    initialMsgs.push(m);
  }

  const translatedTexts = [];
  loadContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "translate") {
      translatedTexts.push(msg.text);
      return { ok: true, text: `译:${msg.text}`, sourceLanguage: "EN" };
    }
    return { ok: true };
  });

  await wait(350);
  assert.equal(translatedTexts.length, 6);

  // Simulate scroll-up: prepend older messages 1..4 at top of list
  const olderMsgs = [];
  for (let i = 4; i >= 1; i -= 1) {
    const m = makeFlexMessage(env.doc, {
      id: `false_scroll_${i}`,
      text: `Older message ${i} from buyer`,
      alignItems: "flex-start",
    });
    list.prepend(m.row);
    olderMsgs.push(m);
  }

  await wait(400);
  assert.equal(translatedTexts.length, 10);
  for (const m of olderMsgs) {
    assert.ok(m.container.querySelector(":scope > .wtx-translation"), "older prepended message must be translated");
  }
  return `initial=6, after prepend older=4, total translated=${translatedTexts.length}`;
});

await runCase("F8", "Conversation-switch async isolation: stale in-flight scan does not write to old or new chat", async () => {
  const env = createDomEnvironment({ viewportWidth: 900 });
  const { titleEl, list } = setupMain(env.doc, "Chat Alice", 600);
  const alice1 = makeFlexMessage(env.doc, { id: "false_a_1", text: "Hello from Alice 1", alignItems: "flex-start" });
  const alice2 = makeFlexMessage(env.doc, { id: "false_a_2", text: "Hello from Alice 2", alignItems: "flex-start" });
  list.append(alice1.row, alice2.row);

  let releaseAlice = null;
  const calls = [];
  loadContentScript(env, (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return Promise.resolve({ enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" });
    if (msg.type === "translate" && msg.text.includes("Alice")) {
      return new Promise((resolve) => {
        releaseAlice = () => resolve({ ok: true, text: `ZH:${msg.text}`, sourceLanguage: "EN" });
      });
    }
    if (msg.type === "translate") {
      return Promise.resolve({ ok: true, text: `ZH:${msg.text}`, sourceLanguage: "ES" });
    }
    return Promise.resolve({ ok: true });
  });

  await wait(320);
  assert.ok(releaseAlice, "Alice translation should be in-flight");

  // Switch conversation header to Chat Bob while Alice's request is still pending (even reusing #main!)
  titleEl.setAttribute("title", "Chat Bob");
  titleEl.textContent = "Chat Bob";
  alice1.row.remove();
  alice2.row.remove();
  const bob1 = makeFlexMessage(env.doc, { id: "false_b_1", text: "Hola de Bob", alignItems: "flex-start" });
  list.append(bob1.row);

  // Now resolve the stale Alice request AFTER switching to Bob
  releaseAlice();
  await wait(450);

  assert.equal(alice2.container.querySelector(":scope > .wtx-translation"), null);
  assert.equal(bob1.container.querySelector(":scope > .wtx-translation")?.querySelector(".wtx-body")?.textContent, "ZH:Hola de Bob");
  return "stale Alice request discarded; Bob message translated cleanly";
});

await runCase("F9", "Draft language resolution uses only true incoming messages (ignores outgoing foreign text)", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list, composer } = setupMain(env.doc, "Draft Lang Chat", 400);
  const inEs = makeFlexMessage(env.doc, { id: "false_dl_1", text: "Hola, cual es el precio?", alignItems: "flex-start" });
  // Outgoing message in French after incoming Spanish message must NOT override customer language!
  const outFr = makeFlexMessage(env.doc, { id: "true_dl_2", text: "Bonjour, voici notre catalogue.", alignItems: "flex-end" });
  list.append(inEs.row, outFr.row);

  composer.textContent = "价格是每片2美元。";
  const calls = [];
  const ctx = loadContentScript(env, async (msg) => {
    calls.push(msg);
    if (msg.type === "settings") return { enabled: true, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "detectLanguage") return { ok: true, sourceLanguage: "ES" };
    if (msg.type === "translate") return { ok: true, text: "El precio es 2 USD por pieza.", sourceLanguage: "ZH" };
    return { ok: true };
  });

  await wait(300);
  await ctx.wtxMobile.translateComposer();
  const detect = calls.find((c) => c.type === "detectLanguage");
  const tr = calls.find((c) => c.type === "translate");
  assert.equal(detect?.text, "Hola, cual es el precio?");
  assert.equal(tr?.targetLanguage, "ES");
  return `detectLanguage called on incoming "${detect.text}", draft translated to ${tr.targetLanguage}`;
});

await runCase("F10", "Confirm replace leaves ONLY the translation in composer (no leftover Chinese draft, manual send only)", async () => {
  const env = createDomEnvironment({ viewportWidth: 420 });
  const { list, composer } = setupMain(env.doc, "Confirm Replace Chat", 400);
  const inEn = makeFlexMessage(env.doc, { id: "false_cr_1", text: "Please confirm lead time.", alignItems: "flex-start" });
  list.append(inEn.row);

  // Set up Lexical-like text node inside composer
  const p = env.doc.createElement("p");
  const lexSpan = env.doc.createElement("span");
  lexSpan.setAttribute("data-lexical-text", "true");
  lexSpan.textContent = "交期大约两周。";
  p.append(lexSpan);
  composer.append(p);

  // Stub execCommand("insertText") to update Lexical span like WebKit/Lexical does
  env.doc._execHandler = (cmd, val) => {
    if (cmd === "insertText") {
      lexSpan.textContent = String(val);
      return true;
    }
    if (cmd === "delete") {
      lexSpan.textContent = "";
      return true;
    }
    return false;
  };

  let sentCount = 0;
  const ctx = loadContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: true, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    if (msg.type === "detectLanguage") return { ok: true, sourceLanguage: "EN" };
    if (msg.type === "translate") return { ok: true, text: "The lead time is about two weeks.", sourceLanguage: "ZH" };
    if (msg.type === "send") { sentCount += 1; return { ok: true }; }
    return { ok: true };
  });

  await wait(300);
  await ctx.wtxMobile.translateComposer();

  // Before confirm: composer must still hold original Chinese draft
  assert.equal(composer.textContent.trim(), "交期大约两周。");
  const preview = env.doc.querySelector("#wtx-preview");
  assert.ok(preview, "preview dialog must appear");

  const buttons = preview.querySelectorAll("button");
  const replaceBtn = buttons.find((b) => b.textContent === "替换输入内容");
  assert.ok(replaceBtn, "replace confirm button must exist");
  replaceBtn.click();

  await wait(80);
  assert.equal(composer.textContent.trim(), "The lead time is about two weeks.");
  assert.equal(env.doc.querySelector("#wtx-preview"), null);
  assert.equal(sentCount, 0);
  return `composer="${composer.textContent.trim()}", sentCount=${sentCount}`;
});

await runCase("F11", "Rapid A -> B -> A conversation switch discards stale A in-flight scan", async () => {
  const env = createDomEnvironment({ viewportWidth: 900 });
  const { titleEl, list } = setupMain(env.doc, "Chat A", 600);
  const a1 = makeFlexMessage(env.doc, { id: "false_aba_1", text: "First visit to A", alignItems: "flex-start" });
  list.append(a1.row);

  let resolveFirstVisit = null;
  let callCount = 0;
  loadContentScript(env, (msg) => {
    if (msg.type === "settings") return Promise.resolve({ enabled: true, autoIncoming: true, autoOutgoing: false, outgoingTarget: "auto" });
    if (msg.type === "translate") {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => {
          resolveFirstVisit = () => resolve({ ok: true, text: "STALE_TRANSLATION_A", sourceLanguage: "EN" });
        });
      }
      return Promise.resolve({ ok: true, text: "FRESH_TRANSLATION_A", sourceLanguage: "EN" });
    }
    return Promise.resolve({ ok: true });
  });

  await wait(320);
  assert.ok(resolveFirstVisit, "first visit translation should be pending");

  // Switch A -> B -> A while first request is still pending
  titleEl.setAttribute("title", "Chat B");
  titleEl.textContent = "Chat B";
  await wait(10);
  titleEl.setAttribute("title", "Chat A");
  titleEl.textContent = "Chat A";

  // Now resolve the stale first-visit request: it must NOT apply STALE_TRANSLATION_A
  resolveFirstVisit();
  await wait(450);

  const cardText = a1.container.querySelector(":scope > .wtx-translation")?.querySelector(".wtx-body")?.textContent;
  assert.equal(cardText, "FRESH_TRANSLATION_A");
  return `discarded stale A response; applied=${cardText}`;
});

await runCase("F12", "Opening chat scrolls to latest message and keyboard shrink clamps #main above keyboard", async () => {
  const env = createDomEnvironment({ viewportWidth: 390 });
  const app = env.doc.createElement("div");
  app.id = "app";
  const wrapper = env.doc.createElement("div");
  wrapper.className = "app-wrapper-web";
  app.append(wrapper);
  env.doc.body.append(app);

  const { main, list, composer } = setupMain(env.doc, "iOS Keyboard Test", 390);
  wrapper.append(main);
  list.setAttribute("data-testid", "conversation-panel-messages");
  list.scrollHeight = 2000;
  list.clientHeight = 460;
  list.scrollTop = 0;

  const footer = main.querySelector("footer");
  footer._rect = { left: 0, right: 390, top: 460, bottom: 520, width: 390, height: 60 };

  let scrollCalls = 0;
  env.win.scrollY = 90;
  env.win.scrollTo = () => { scrollCalls += 1; };
  env.win.visualViewport.height = 420;
  env.win.innerHeight = 844;
  composer.focus();

  loadContentScript(env, async (msg) => {
    if (msg.type === "settings") return { enabled: false, autoIncoming: false, autoOutgoing: false, outgoingTarget: "auto" };
    return { ok: true };
  });

  await wait(180);
  assert.equal(env.doc.documentElement.classList.contains("wtx-viewport-fit"), true);
  assert.equal(env.doc.documentElement.style["--wtx-visual-height"], "420px");
  assert.equal(wrapper.dataset.wtxViewportChain, "true");
  assert.equal(main.style["max-height"], "420px");
  assert.equal(list.scrollTop, 2000);
  assert.equal(scrollCalls, 0);
  return `scrollTop=${list.scrollTop}, maxMainHeight=${main.style["max-height"]}, noWindowScrollFight=${scrollCalls === 0}`;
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
  "# WTransor iPhone content.js Fixture Results",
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
