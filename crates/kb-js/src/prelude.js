// Browser-side JavaScript API, installed before any page script runs.
// Native operations live on __kbn (see crates/kb-js/src/lib.rs).
(function () {
  const N = globalThis.__kbn;
  const cache = new Map();
  const listeners = new Map();

  function wrap(id) {
    if (id === null || id === undefined || id < 0) return null;
    let w = cache.get(id);
    if (!w) {
      // A node whose custom constructor is running gets a plain view, not cached: constructing it again would recurse.
      if (constructingIds.has(id)) return new Element(id);
      const definition = customDefinitions.get(String(N.tag(id) || '').toLowerCase());
      w = definition ? constructCustom(definition, id) : new Element(id);
      // Only text nodes have `data` (their text). Elements keep it free for application data, so a page can
      // assign video.data = record to a custom element and read it back.
      if (w.nodeType === 3 || w.nodeType === 8) {
        Object.defineProperty(w, 'data', {
          configurable: true,
          get() { return this.nodeValue ?? undefined; },
          set(value) { this.nodeValue = value; },
        });
      } else if (w.nodeType === 1 && String(w.tagName).toUpperCase() === 'TEMPLATE') {
        // A template's content is a fragment of its own: its children move there the first time the page asks.
        Object.defineProperty(w, 'content', {
          configurable: true,
          get() {
            // The contents are a node of their own (the parser keeps them apart from the element's children). The
            // fragment view marks that node, so inserting it moves its children, as a fragment's are moved.
            if (!this.__fragment) {
              const contents = N.templateContents(this.__id);
              const fragment = contents >= 0 ? wrap(contents) : document.createDocumentFragment();
              if (contents >= 0) fragment.setAttribute('data-kb-fragment', '');
              this.__fragment = fragment;
            }
            return this.__fragment;
          },
        });
      } else if (w.nodeType === 1 && String(w.tagName).toUpperCase() === 'LINK') {
        // A link's `as` reflects its attribute; other elements do not (a custom element's `as` is its own).
        Object.defineProperty(w, 'as', {
          configurable: true,
          get() { return this.getAttribute('as') ?? ''; },
          set(value) { this.setAttribute('as', String(value)); },
        });
      }
      cache.set(id, w);
    }
    return w;
  }

  // Resolve a URL attribute against the page address (enough for script and image sources).
  function resolveUrl(value) {
    if (value === null) return '';
    const v = String(value);
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
    const base = String(globalThis.__kbUrl || '');
    if (v.startsWith('//')) return base.split(':')[0] + ':' + v;
    const origin = base.split('/').slice(0, 3).join('/');
    if (v.startsWith('/')) return origin + v;
    return base.split('?')[0].split('#')[0].replace(/[^/]*$/, '') + v;
  }

  // Custom elements. A node's wrapper is created by `wrap`; a custom element's class runs its constructor with the
  // node id pending, so the base class binds the new object to the existing node.
  let pendingId = null;
  const constructingIds = new Set(); // nodes whose custom constructor is running
  const customDefinitions = new Map(); // tag name -> { ctor, observed }
  const connectedElements = new WeakSet();
  const shadowRoots = new Map(); // node id -> its shadow root (keyed by node, so an upgraded element keeps it)

  class Element {
    constructor(id) { this.__id = id !== undefined ? id : (pendingId !== null ? pendingId : N.create('div')); }
    get tagName() { return N.tag(this.__id) || ''; }
    get nodeName() { return this.nodeType === 8 ? '#comment' : this.tagName; }
    get id() { return N.getAttr(this.__id, 'id') ?? ''; }
    set id(v) { N.setAttr(this.__id, 'id', String(v)); }
    get className() { return N.getAttr(this.__id, 'class') ?? ''; }
    set className(v) { N.setAttr(this.__id, 'class', String(v)); }
    get textContent() { return N.getText(this.__id) ?? ''; }
    set textContent(v) { N.setText(this.__id, String(v)); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    // Reading innerHTML returns text only (serialisation is not implemented).
    get innerHTML() { return this.textContent; }
    set innerHTML(v) {
      // A template's markup goes into its contents, as the parser puts it there.
      const contents = String(this.tagName).toUpperCase() === 'TEMPLATE' ? N.templateContents(this.__id) : -1;
      N.setHtml(contents >= 0 ? contents : this.__id, String(v));
    }
    get parentNode() { return wrap(N.parent(this.__id)); }
    get nodeType() { return N.nodeType(this.__id); }
    get ownerDocument() { return globalThis.document; }
    // Named access to the attributes (attributes[name] is an Attr-like object, or undefined).
    get attributes() {
      const el = this;
      return new Proxy({}, {
        get(_t, k) {
          if (typeof k !== 'string') return undefined;
          const v = el.getAttribute(k);
          return v === null ? undefined : { name: k, nodeName: k, value: v, nodeValue: v };
        },
        has(_t, k) { return typeof k === 'string' && el.getAttribute(k) !== null; },
      });
    }
    get childNodes() { return N.childNodes(this.__id).map(wrap); }
    get firstChild() { return this.childNodes[0] ?? null; }
    get lastChild() { const c = this.childNodes; return c.length ? c[c.length - 1] : null; }
    get parentElement() { return this.parentNode; }
    get children() { return N.children(this.__id).map(wrap); }
    get firstElementChild() { return this.children[0] ?? null; }
    get lastElementChild() { const c = this.children; return c[c.length - 1] ?? null; }
    get style() {
      const id = this.__id;
      return new Proxy({}, {
        set(_t, k, v) {
          if (k === 'cssText') N.setAttr(id, 'style', String(v));
          else N.setStyle(id, String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), String(v));
          return true;
        },
        get(_t, k) {
          if (k === 'cssText') return N.getAttr(id, 'style') ?? '';
          if (k === 'setProperty') return (p, v) => N.setStyle(id, String(p), String(v));
          return undefined;
        },
      });
    }
    // A missing attribute is null, as in the DOM (the host reports it as undefined).
    getAttribute(n) { if (this.__id === undefined) return null; const v = N.getAttr(this.__id, String(n)); return v === undefined || v === null ? null : v; }
    // An object a polyfill made from an element's prototype has no node yet: its attribute calls do nothing.
    setAttribute(n, v) { if (this.__id !== undefined) N.setAttr(this.__id, String(n), String(v)); }
    // Script and image sources come back as absolute addresses, as they do in a browser.
    get src() { return resolveUrl(this.getAttribute('src')); }
    set src(v) { this.setAttribute('src', String(v)); }
    removeAttribute(n) {
      const name = String(n);
      const oldValue = N.getAttr(this.__id, name) ?? null;
      N.delAttr(this.__id, name);
      if (customDefinitions.size > 0 && oldValue !== null) notifyAttribute(this, name, oldValue, null);
    }
    // The native read gives undefined for an absent attribute, so the check covers both.
    hasAttribute(n) { return this.__id !== undefined && N.getAttr(this.__id, String(n)) != null; }
    // A document fragment is a detached holder; its children move into the parent when it is inserted.
    appendChild(c) {
      if (c.getAttribute('data-kb-fragment') !== null) {
        const moved = N.childNodes(c.__id); // every child node moves, comments included
        for (const k of moved) N.append(this.__id, k);
        this.__connectMoved(moved);
        return c;
      }
      N.append(this.__id, c.__id);
      this.__connectMoved([c.__id]);
      return c;
    }
    insertBefore(c, r) {
      if (c.getAttribute('data-kb-fragment') !== null) {
        const moved = N.childNodes(c.__id); // every child node moves, comments included
        for (const k of moved) N.insertBefore(this.__id, k, r ? r.__id : -1);
        this.__connectMoved(moved);
        return c;
      }
      N.insertBefore(this.__id, c.__id, r ? r.__id : -1);
      this.__connectMoved([c.__id]);
      return c;
    }
    // Custom elements in nodes that just joined the document get connectedCallback.
    __connectMoved(ids) {
      if (!this.isConnected) return;
      queueInsertedScripts(ids);
      if (customDefinitions.size === 0) return;
      for (const id of ids) eachCustomElement(id, (el) => connectElement(el));
    }
    // A copy of the element (its attributes and, when deep, its content), detached from the page.
    cloneNode(deep) { const id = N.clone(this.__id, !!deep); return id < 0 ? null : wrap(id); }
    removeChild(c) {
      const wasConnected = customDefinitions.size > 0 && c.isConnected;
      N.remove(c.__id);
      if (wasConnected) eachCustomElement(c.__id, (el) => disconnectElement(el));
      return c;
    }
    remove() { this.parentNode?.removeChild(this); }
    attachShadow(init) {
      if (shadowRoots.has(this.__id)) throw new DOMException('The element already has a shadow root', 'NotSupportedError');
      const root = wrap(N.create('div'));
      root.setAttribute('data-kb-shadow-root', '');
      root.__kbShadowRoot = true;
      root.mode = String((init && init.mode) || 'closed');
      root.host = wrap(this.__id);
      shadowRoots.set(this.__id, root);
      // The shadow tree is flattened into the host: it renders inside it, in place of the light children's slots.
      this.appendChild(root);
      return root;
    }
    get shadowRoot() { const root = shadowRoots.get(this.__id); return root && root.mode === 'open' ? root : null; }
    append(...nodes) {
      for (const n of nodes) this.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
    }
    querySelector(s) { return wrap(N.qs(String(s), this.__id)); }
    querySelectorAll(s) { return N.qsa(String(s), this.__id).map(wrap); }
    addEventListener(type, fn, opts) {
      if (!fn) return;
      let m = listeners.get(this.__id);
      if (!m) { m = {}; listeners.set(this.__id, m); }
      if (opts && opts.once) {
        // A `once` listener removes itself before it runs; removeEventListener(type, fn) still finds it.
        const el = this;
        const once = function (ev) { el.removeEventListener(type, once); return invokeListener(fn, this, ev); };
        once.original = fn;
        (m[type] ||= []).push(once);
        return;
      }
      (m[type] ||= []).push(fn);
    }
    removeEventListener(type, fn) {
      const m = listeners.get(this.__id);
      if (m && m[type]) m[type] = m[type].filter((f) => f !== fn && f.original !== fn);
    }
    dispatchEvent(ev) { dispatchTo(this.__id, ev); return !ev.defaultPrevented; }
    // Layout queries: this browser does not run a layout the page can read, so these report zero
    // size and no scrolling. Code that only checks for them, or that measures and continues, works.
    getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getClientRects() { return []; }
    get offsetWidth() { return 0; }
    get offsetHeight() { return 0; }
    get offsetTop() { return 0; }
    get offsetLeft() { return 0; }
    get clientWidth() { return 0; }
    get clientHeight() { return 0; }
    get scrollWidth() { return 0; }
    get scrollHeight() { return 0; }
    get scrollTop() { return 0; }
    set scrollTop(_v) {}
    get scrollLeft() { return 0; }
    set scrollLeft(_v) {}
    scrollIntoView() {}
    scrollTo() {}
    scrollBy() {}
    select() {}
    setSelectionRange() {}
    get selectionStart() { return 0; }
    get selectionEnd() { return 0; }
    // Two nodes are equal when they have the same type, name, attributes and children.
    isSameNode(other) { return !!other && other.__id === this.__id; }
    isEqualNode(other) {
      if (!other || other.nodeType !== this.nodeType) return false;
      if (this.nodeType === 3) return this.textContent === other.textContent;
      if (this.tagName !== other.tagName) return false;
      for (const a of ['id', 'class', 'name', 'type', 'src', 'href', 'rel', 'content', 'property', 'charset', 'nonce', 'value', 'style']) {
        if (this.getAttribute(a) !== other.getAttribute(a)) return false;
      }
      const ca = this.childNodes, cb = other.childNodes;
      if (ca.length !== cb.length) return false;
      return ca.every((c, i) => c.isEqualNode(cb[i]));
    }
    hasAttributes() { return this.id !== '' || this.getAttribute('class') !== null; }
    compareDocumentPosition(other) { return other === this ? 0 : 4; }
    getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return globalThis.document; }
    // Siblings and tree helpers (elements only: text nodes are not part of this tree).
    get nextSibling() { const p = this.parentNode; if (!p) return null; const k = p.childNodes; const i = k.findIndex((x) => x.__id === this.__id); return i >= 0 && i + 1 < k.length ? k[i + 1] : null; }
    get previousSibling() { const p = this.parentNode; if (!p) return null; const k = p.childNodes; const i = k.findIndex((x) => x.__id === this.__id); return i > 0 ? k[i - 1] : null; }
    get nodeValue() { return this.nodeType === 3 || this.nodeType === 8 ? this.textContent : null; }
    set nodeValue(v) { if (this.nodeType === 3 || this.nodeType === 8) this.textContent = String(v); }
    get isConnected() { return globalThis.document.documentElement.contains(this); }
    hasChildNodes() { return this.childNodes.length > 0; }
    prepend(...nodes) { const first = this.firstChild; for (const n of nodes) this.insertBefore(typeof n === 'string' ? globalThis.document.createTextNode(n) : n, first); }
    replaceChild(n, old) { this.insertBefore(n, old); this.removeChild(old); return old; }
    insertAdjacentElement(where, el) { if (where === 'beforebegin') this.parentNode.insertBefore(el, this); else if (where === 'afterbegin') this.insertBefore(el, this.firstChild); else if (where === 'beforeend') this.appendChild(el); else if (where === 'afterend') this.parentNode.insertBefore(el, this.nextSibling); return el; }
    setAttributeNS(_ns, n, v) { this.setAttribute(n, v); }
    removeAttributeNS(_ns, n) { this.removeAttribute(n); }
    getElementsByClassName(c) { return N.qsa('.' + String(c).trim().split(/\s+/).join('.'), this.__id).map(wrap); }
    getElementsByTagName(t) { return N.qsa(String(t), this.__id).map(wrap); }
    matches(sel) { return N.matches(this.__id, String(sel)); }
    closest(sel) { let el = this; while (el && el.__id !== undefined) { if (el.matches(sel)) return el; el = el.parentNode; } return null; }
    contains(other) { let n = other; while (n) { if (n.__id === this.__id) return true; n = n.parentNode; } return false; }
    get nextElementSibling() { return wrap(N.sibling(this.__id, 1)); }
    get previousElementSibling() { return wrap(N.sibling(this.__id, -1)); }
    get classList() {
      // The tokens come from the class attribute of the native DOM, so a page that overrides className
      // does not change what the list reports or writes.
      const element = this;
      const value = () => N.getAttr(element.__id, 'class') ?? null;
      const list = () => (value() ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
      const set = (tokens) => {
        const oldValue = value();
        const next = tokens.join(' ');
        if (next === (oldValue ?? '')) return;
        N.setAttr(element.__id, 'class', next);
        recordMutation({ type: 'attributes', target: element, attributeName: 'class', oldValue });
      };
      return {
        contains: (token) => list().includes(String(token)),
        add: (...tokens) => set([...new Set([...list(), ...tokens.map(String)])]),
        remove: (...tokens) => {
          const removed = tokens.map(String);
          set(list().filter((token) => !removed.includes(token)));
        },
        toggle: (token, force) => {
          token = String(token);
          const tokens = list();
          const has = tokens.includes(token);
          const want = force === undefined ? !has : Boolean(force);
          if (want !== has) set(want ? [...tokens, token] : tokens.filter((t) => t !== token));
          return want;
        },
        get length() { return list().length; },
        item: (i) => list()[i] ?? null,
        toString: () => value() ?? '',
      };
    }
    get dataset() {
      const el = this;
      return new Proxy({}, {
        get(_t, k) { return el.getAttribute('data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())) ?? undefined; },
        set(_t, k, v) { el.setAttribute('data-' + String(k).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), String(v)); return true; },
      });
    }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    insertAdjacentHTML(pos, html) {
      const tmp = document.createElement('div');
      tmp.innerHTML = String(html);
      const nodes = tmp.children;
      for (const n of nodes.slice()) {
        if (pos === 'beforeend') this.appendChild(n);
        else if (pos === 'afterbegin') this.insertBefore(n, this.firstElementChild);
        else if (pos === 'beforebegin' && this.parentNode) this.parentNode.insertBefore(n, this);
        else if (pos === 'afterend' && this.parentNode) this.parentNode.insertBefore(n, this.nextElementSibling);
      }
    }
    click() { dispatch(this.__id, 'click'); }
    focus() {}
    blur() {}
  }

  // `as` is reflected only on links (see wrap); on other elements it is an ordinary property.
  for (const property of ['rel', 'media', 'type', 'title', 'name', 'target', 'integrity', 'referrerPolicy', 'href', 'crossOrigin']) {
    const attribute = property.toLowerCase();
    Object.defineProperty(Element.prototype, property, {
      configurable: true,
      get() {
        const value = this.getAttribute(attribute);
        if (property === 'href') return resolveUrl(value);
        if (property === 'crossOrigin') return value;
        return value ?? '';
      },
      set(value) {
        if (property === 'crossOrigin' && value == null) this.removeAttribute(attribute);
        else this.setAttribute(attribute, String(value));
      },
    });
  }
  for (const attribute of ['async', 'defer']) {
    Object.defineProperty(Element.prototype, attribute, {
      configurable: true,
      get() { return this.hasAttribute(attribute); },
      set(value) {
        if (value) this.setAttribute(attribute, '');
        else this.removeAttribute(attribute);
      },
    });
  }
  globalThis.Element = Element;
  globalThis.HTMLElement = Element;

  // A list of the elements matching `selector` in the document, with the HTMLCollection `item` method.
  function collectionOf(selector) {
    const list = N.qsa(selector, -1).map(wrap);
    list.item = (index) => list[index] ?? null;
    return list;
  }
  const document = {
    // A Document: the node type and name that libraries check (jQuery and Sizzle need nodeType 9).
    nodeType: 9,
    nodeName: '#document',
    ownerDocument: null,
    compatMode: 'CSS1Compat',
    // The <script> being run; set by the host while a script executes.
    currentScript: null,
    // The page address and its parts, as pages read them.
    get URL() { return String(globalThis.__kbUrl || ''); },
    get documentURI() { return this.URL; },
    get domain() { return String(globalThis.location.hostname || ''); },
    referrer: '',
    get activeElement() { return this.body; },
    hasFocus() { return true; },
    get defaultView() { return globalThis; },
    get body() { return wrap(N.qs('body', -1)); },
    get head() { return wrap(N.qs('head', -1)); },
    get documentElement() { return wrap(N.qs('html', -1)); },
    get title() { const t = N.qs('title', -1); return t === null ? '' : (N.getText(t) ?? ''); },
    set title(v) { const t = N.qs('title', -1); if (t !== null) N.setText(t, String(v)); },
    get readyState() { return 'complete'; },
    getElementById(id) { return wrap(N.byId(String(id))); },
    querySelector(s) { return wrap(N.qs(String(s), -1)); },
    querySelectorAll(s) { return N.qsa(String(s), -1).map(wrap); },
    getElementsByTagName(t) { return N.qsa(String(t), -1).map(wrap); },
    getElementsByName(n) { return N.qsa(`[name="${String(n)}"]`, -1).map(wrap); },
    // The document's collections, as lists read at each access (a browser's are live, but a page reads them afresh).
    get scripts() { return collectionOf('script'); },
    get images() { return collectionOf('img'); },
    get links() { return collectionOf('a[href], area[href]'); },
    get forms() { return collectionOf('form'); },
    get embeds() { return collectionOf('embed'); },
    getElementsByClassName(c) { return N.qsa('.' + String(c).trim().split(/\s+/).join('.'), -1).map(wrap); },
    createElement(tag) { return wrap(N.create(String(tag))); },
    // The legacy event constructor: the page calls initEvent on it, then dispatches it.
    createEvent(kind) {
      // The legacy names a page passes (`Event`, `CustomEvent`, `MouseEvents`, ...). An unknown name is an error, as in a browser.
      const classes = {
        event: Event, events: Event, htmlevents: Event, customevent: CustomEvent, uievent: UIEvent, uievents: UIEvent,
        mouseevent: MouseEvent, mouseevents: MouseEvent, pointerevent: PointerEvent, wheelevent: WheelEvent,
        keyboardevent: KeyboardEvent, keyboardevents: KeyboardEvent, focusevent: FocusEvent, inputevent: InputEvent,
        animationevent: globalThis.AnimationEvent, transitionevent: globalThis.TransitionEvent,
        messageevent: globalThis.MessageEvent, errorevent: globalThis.ErrorEvent, progressevent: globalThis.ProgressEvent,
        closeevent: globalThis.CloseEvent, popstateevent: globalThis.PopStateEvent, hashchangeevent: globalThis.HashChangeEvent,
        storageevent: globalThis.StorageEvent, submitevent: globalThis.SubmitEvent, compositionevent: globalThis.CompositionEvent,
        touchevent: globalThis.TouchEvent, dragevent: globalThis.DragEvent, clipboardevent: globalThis.ClipboardEvent,
      };
      const Ctor = classes[String(kind).toLowerCase()];
      if (!Ctor) throw new DOMException('The event interface is not supported', 'NotSupportedError');
      return new Ctor('');
    },
    createTextNode(t) { return wrap(N.text(String(t))); },
    createElementNS(_ns, tag) { return wrap(N.create(String(tag))); },
    createComment(t) { return wrap(N.comment(String(t))); },
    importNode(node, deep) { return node.cloneNode(!!deep); },
    createDocumentFragment() { const f = wrap(N.create('template')); f.setAttribute('data-kb-fragment', ''); return f; },
    addEventListener(type, fn) { wrap(N.qs('html', -1)).addEventListener(type, fn); },
  };
  globalThis.document = document;
  // The Document interface: `document` is its one instance, so `instanceof Document` holds for it and for nothing else.
  class Document {}
  Object.defineProperty(Document, Symbol.hasInstance, { value: (o) => o === globalThis.document });
  globalThis.Document = Document;
  globalThis.HTMLDocument = Document;

  // Tree traversal: NodeFilter's constants, and TreeWalker and NodeIterator as the DOM specification walks a tree.
  globalThis.NodeFilter = {
    FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3,
    SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 0x1, SHOW_ATTRIBUTE: 0x2, SHOW_TEXT: 0x4, SHOW_CDATA_SECTION: 0x8,
    SHOW_ENTITY_REFERENCE: 0x10, SHOW_ENTITY: 0x20, SHOW_PROCESSING_INSTRUCTION: 0x40, SHOW_COMMENT: 0x80,
    SHOW_DOCUMENT: 0x100, SHOW_DOCUMENT_TYPE: 0x200, SHOW_DOCUMENT_FRAGMENT: 0x400, SHOW_NOTATION: 0x800,
  };
  class TreeWalker {
    constructor(root, whatToShow, filter) {
      this.root = root; this.whatToShow = (whatToShow === undefined ? 0xffffffff : whatToShow) >>> 0;
      this.filter = filter ?? null; this.currentNode = root;
    }
    _accept(node) {
      const bit = 2 ** ((node.nodeType || 1) - 1);
      if (!(this.whatToShow & bit)) return 3;
      if (!this.filter) return 1;
      const decide = typeof this.filter === 'function' ? this.filter : this.filter.acceptNode;
      return Number(decide.call(this.filter, node));
    }
    nextNode() {
      let node = this.currentNode;
      let result = 1;
      for (;;) {
        while (result !== 2 && node.firstChild) {
          node = node.firstChild;
          result = this._accept(node);
          if (result === 1) { this.currentNode = node; return node; }
        }
        let sibling = null, temporary = node;
        while (temporary) {
          if (temporary === this.root) return null;
          sibling = temporary.nextSibling;
          if (sibling) break;
          temporary = temporary.parentNode;
        }
        if (!sibling) return null;
        node = sibling;
        result = this._accept(node);
        if (result === 1) { this.currentNode = node; return node; }
      }
    }
    previousNode() {
      let node = this.currentNode;
      while (node !== this.root) {
        let sibling = node.previousSibling;
        while (sibling) {
          node = sibling;
          let result = this._accept(node);
          while (result !== 2 && node.lastChild) {
            node = node.lastChild;
            result = this._accept(node);
          }
          if (result === 1) { this.currentNode = node; return node; }
          sibling = node.previousSibling;
        }
        if (node === this.root || !node.parentNode) return null;
        node = node.parentNode;
        if (this._accept(node) === 1) { this.currentNode = node; return node; }
      }
      return null;
    }
    parentNode() {
      let node = this.currentNode;
      while (node && node !== this.root) {
        node = node.parentNode;
        if (node && this._accept(node) === 1) { this.currentNode = node; return node; }
      }
      return null;
    }
    _child(forward) {
      let node = this.currentNode;
      let child = forward ? node.firstChild : node.lastChild;
      while (child) {
        const result = this._accept(child);
        if (result === 1) { this.currentNode = child; return child; }
        child = forward ? child.nextSibling : child.previousSibling;
      }
      return null;
    }
    _sibling(forward) {
      let node = this.currentNode;
      if (node === this.root) return null;
      let sibling = forward ? node.nextSibling : node.previousSibling;
      while (sibling) {
        if (this._accept(sibling) === 1) { this.currentNode = sibling; return sibling; }
        sibling = forward ? sibling.nextSibling : sibling.previousSibling;
      }
      return null;
    }
    firstChild() { return this._child(true); }
    lastChild() { return this._child(false); }
    nextSibling() { return this._sibling(true); }
    previousSibling() { return this._sibling(false); }
  }
  class NodeIterator {
    constructor(root, whatToShow, filter) { this._walker = new TreeWalker(root, whatToShow, filter); this._started = false; }
    get root() { return this._walker.root; }
    get whatToShow() { return this._walker.whatToShow; }
    get filter() { return this._walker.filter; }
    nextNode() {
      if (!this._started) {
        this._started = true;
        if (this._walker._accept(this._walker.root) === 1) { this._walker.currentNode = this._walker.root; return this._walker.root; }
      }
      return this._walker.nextNode();
    }
    previousNode() { return this._walker.previousNode(); }
    detach() {}
  }
  Object.assign(globalThis, { TreeWalker, NodeIterator });
  document.createTreeWalker = (root, whatToShow, filter) => new TreeWalker(root, whatToShow, filter);
  // DOMImplementation: a page asks for a second, detached HTML document (libraries parse markup in one). The
  // detached document here is a body and a head, outside the page: it has its own tree and no title.
  // DOM Range: boundary points in the tree, with the operations pages use to take text and markup out of a document.
  // Rectangles are zero: this browser does not expose layout geometry to scripts.
  class Range {
    constructor() {
      this.startContainer = document; this.startOffset = 0; this.endContainer = document; this.endOffset = 0;
    }
    get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; }
    get commonAncestorContainer() {
      const ancestors = [];
      for (let n = this.startContainer; n; n = n.parentNode) ancestors.push(n);
      for (let n = this.endContainer; n; n = n.parentNode) if (ancestors.includes(n)) return n;
      return document;
    }
    setStart(node, offset) { this.startContainer = node; this.startOffset = Number(offset) >>> 0; this._order(); }
    setEnd(node, offset) { this.endContainer = node; this.endOffset = Number(offset) >>> 0; this._order(); }
    setStartBefore(node) { this.setStart(node.parentNode, this._indexOf(node)); }
    setStartAfter(node) { this.setStart(node.parentNode, this._indexOf(node) + 1); }
    setEndBefore(node) { this.setEnd(node.parentNode, this._indexOf(node)); }
    setEndAfter(node) { this.setEnd(node.parentNode, this._indexOf(node) + 1); }
    selectNode(node) { this.setStartBefore(node); this.setEndAfter(node); }
    selectNodeContents(node) { this.startContainer = node; this.startOffset = 0; this.endContainer = node; this.endOffset = node.childNodes.length; }
    collapse(toStart) {
      if (toStart) { this.endContainer = this.startContainer; this.endOffset = this.startOffset; }
      else { this.startContainer = this.endContainer; this.startOffset = this.endOffset; }
    }
    cloneRange() {
      const copy = new Range();
      copy.startContainer = this.startContainer; copy.startOffset = this.startOffset;
      copy.endContainer = this.endContainer; copy.endOffset = this.endOffset;
      return copy;
    }
    detach() {}
    // The children of the range's container between its boundaries (for a text container, the characters).
    _nodesInRange() {
      const container = this.startContainer;
      if (container === this.endContainer && container.nodeType === 3) return [];
      const children = container.childNodes ? [...container.childNodes] : [];
      return children.slice(this.startOffset, this.endContainer === container ? this.endOffset : children.length);
    }
    cloneContents() {
      const fragment = document.createDocumentFragment();
      for (const node of this._nodesInRange()) fragment.appendChild(node.cloneNode(true));
      return fragment;
    }
    deleteContents() {
      for (const node of this._nodesInRange()) node.parentNode?.removeChild(node);
      this.endContainer = this.startContainer; this.endOffset = this.startOffset;
    }
    extractContents() {
      const fragment = this.cloneContents();
      this.deleteContents();
      return fragment;
    }
    createContextualFragment(markup) {
      const holder = document.createElement('template');
      holder.innerHTML = String(markup);
      return holder.content;
    }
    getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    getClientRects() { return []; }
    intersectsNode() { return false; }
    isPointInRange() { return false; }
    comparePoint() { return 0; }
    toString() { return this._nodesInRange().map((n) => n.textContent).join(''); }
    _indexOf(node) { return node.parentNode ? [...node.parentNode.childNodes].indexOf(node) : 0; }
    _order() {
      if (this.startContainer === this.endContainer) return;
      const before = this.endContainer.compareDocumentPosition?.(this.startContainer) ?? 0;
      if (before === 4 || before === 2) { [this.startContainer, this.endContainer] = [this.endContainer, this.startContainer]; }
    }
  }
  globalThis.Range = Range;
  document.createRange = () => new Range();

  document.implementation = {
    createHTMLDocument(title) {
      const body = document.createElement('body');
      const head = document.createElement('head');
      const html = document.createElement('html');
      html.appendChild(head);
      html.appendChild(body);
      const detached = {
        title: title === undefined ? '' : String(title), head, body, documentElement: html, nodeType: 9,
        createElement: (tag) => document.createElement(tag), createTextNode: (text) => document.createTextNode(text),
        createComment: (text) => document.createComment(text), createDocumentFragment: () => document.createDocumentFragment(),
        createEvent: (kind) => document.createEvent(kind), createTreeWalker: (r, w, f) => new TreeWalker(r, w, f),
        querySelector: (selector) => html.querySelector(selector), querySelectorAll: (selector) => html.querySelectorAll(selector),
        getElementById: (id) => html.querySelector('#' + CSS.escape(String(id))),
      };
      return detached;
    },
    hasFeature() { return true; },
  };
  document.createNodeIterator = (root, whatToShow, filter) => new NodeIterator(root, whatToShow, filter);

  // ---- events -------------------------------------------------------------
  // Returns 0: no listener on the path, 1: listeners ran, 2: a listener called preventDefault.
  function dispatch(id, type) {
    return dispatchTo(id, {
      type,
      target: null,
      currentTarget: null,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
    });
  }
  // An event listener is a function, or an object with a handleEvent method (as the DOM allows).
  function invokeListener(fn, thisArg, ev) {
    if (typeof fn === 'function') return fn.call(thisArg, ev);
    if (fn && typeof fn.handleEvent === 'function') return fn.handleEvent(ev);
    return undefined;
  }
  // Deliver `ev` to the listeners of node `id` and its ancestors (bubbling order).
  function dispatchTo(id, ev) {
    const path = [];
    for (let cur = id; cur !== null && cur >= 0; cur = N.parent(cur)) path.push(cur);
    ev.target = wrap(id);
    let ran = false;
    for (const n of path) {
      const m = listeners.get(n);
      if (!m || !m[ev.type]) continue;
      ran = true;
      ev.currentTarget = wrap(n);
      for (const fn of m[ev.type]) {
        try { invokeListener(fn, ev.currentTarget, ev); } catch (e) { console.error(e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : String(e)); }
      }
    }
    if (!ran) return 0;
    return ev.defaultPrevented ? 2 : 1;
  }

  // ---- timers (run after page scripts, within a budget) --------------------
  const timers = [];
  // The virtual time, in ms, that a page's load runs timers for. Sites often start their app after a few seconds of
  // timers (a loader that waits 5 s, say), so the window covers those; the JS budget bounds the wall-clock cost.
  const LOAD_WINDOW_MS = 6000;
  // The page's clock: a timer is due at the clock's time plus its delay, and running it moves the clock to its due time.
  let virtualNow = 0;
  let seq = 0;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const t = { id: ++seq, fn, args, due: virtualNow + (Number(ms) || 0) };
    timers.push(t);
    return t.id;
  };
  // setInterval: pages are rendered on demand, not animated, so an interval does not keep a timer running.
  // It fires INTERVAL_RUNS times while the page settles (a page that polls for something sees several
  // ticks), and clearInterval stops it. The bound keeps a page from holding the device busy.
  const INTERVAL_RUNS = 3;
  const cancelled = new Set();
  globalThis.setInterval = (fn, ms, ...args) => {
    const t = { id: ++seq, fn, args, due: virtualNow + (Number(ms) || 0), every: Math.max(Number(ms) || 0, 1), runs: INTERVAL_RUNS };
    timers.push(t);
    return t.id;
  };
  globalThis.clearTimeout = (id) => {
    cancelled.add(id);
    const i = timers.findIndex((t) => t.id === id);
    if (i >= 0) timers.splice(i, 1);
  };
  globalThis.clearInterval = globalThis.clearTimeout;
  globalThis.requestAnimationFrame = (fn) => globalThis.setTimeout(fn, 16);

  // ---- network (synchronous under the hood, Promise-shaped) ------------------
  globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
    const o = opts || {};
    const method = String(o.method || 'GET');
    const flat = [];
    const hdrs = o.headers || {};
    for (const k of Object.keys(hdrs)) flat.push(String(k), String(hdrs[k]));
    let payload;
    if (o.body !== undefined && o.body !== null) {
      payload = typeof o.body === 'string' ? o.body : (typeof o.body === 'object' ? JSON.stringify(o.body) : String(o.body));
    }
    // Relative addresses resolve against the page, as they do in a browser.
    const r = N.httpRequest(method, resolveUrl(String(url)), flat, payload); // [status, finalUrl, body] or null
    if (r === null || r === undefined) return reject(new TypeError('fetch failed: ' + url));
    const status = Number(r[0]);
    const text = r[2];
    const contentType = r[3] || '';
    resolve({
      ok: status >= 200 && status < 300,
      status,
      statusText: '',
      url: r[1],
      headers: {
        get: (name) => (String(name).toLowerCase() === 'content-type' ? contentType : null),
        has: (name) => String(name).toLowerCase() === 'content-type' && contentType !== '',
      },
      text: () => Promise.resolve(text),
      json: () => Promise.resolve().then(() => JSON.parse(text)),
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer),
      // The body, as a stream of one chunk with the whole answer (the answer is read before fetch resolves).
      get body() {
        if (!this.__body) {
          const bytes = new TextEncoder().encode(text);
          this.__body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
        }
        return this.__body;
      },
      get bodyUsed() { return this.__body !== undefined && this.__body.locked; },
    });
  });

  // ---- storage, console, window -------------------------------------------
  // localStorage is kept per site in the device's data folder, so it survives a restart.
  const storageOrigin = (() => { const m = /^(https?:\/\/[^/?#]*)/.exec(globalThis.__kbUrl || ''); return m ? m[1] : 'internal'; })();
  let saved = {};
  try { saved = JSON.parse(N.storageLoad(storageOrigin) || '{}'); } catch (e) { saved = {}; }
  const store = new Map(Object.entries(saved));
  const saveStore = () => {
    if (!N.storageSave(storageOrigin, JSON.stringify(Object.fromEntries(store)))) {
      store.clear();
      throw new Error('QuotaExceededError: localStorage is full');
    }
  };
  globalThis.localStorage = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); saveStore(); },
    removeItem: (k) => { store.delete(String(k)); saveStore(); },
    clear: () => { store.clear(); saveStore(); },
    key: (i) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size; },
  };
  const log = (...a) => N.log(a.map(String).join(' '));
  // An Error prints with its first stack frames, so a logged failure shows where it happened.
  // An error is shown as its name and message, then the first frames (the engine's stack has no message line).
  const describe = (a) => {
    if (a && typeof a === 'object' && a.stack !== undefined) {
      const head = a.message !== undefined ? `${String(a.name || 'Error')}: ${String(a.message)}` : '';
      return [head, ...String(a.stack).split('\n').slice(0, 3)].filter(Boolean).join(' | ');
    }
    return String(a);
  };
  globalThis.console = { log, info: log, debug: log, warn: log, error: (...a) => N.log('error: ' + a.map(describe).join(' ')) };
  globalThis.window = globalThis;
  globalThis.self = globalThis;
  globalThis.scrollX = 0; globalThis.scrollY = 0; globalThis.pageXOffset = 0; globalThis.pageYOffset = 0;
  globalThis.scrollTo = () => {}; globalThis.scrollBy = () => {};
  globalThis.navigator = { userAgent: N.userAgent(), language: 'en', onLine: true };
  const href = globalThis.__kbUrl;
  let parsed = { hostname: '', protocol: '', pathname: '/' };
  const m = /^(https?:)\/\/([^/?#]*)([^?#]*)/.exec(href);
  if (m) parsed = { hostname: m[2].split(':')[0], protocol: m[1], pathname: m[3] || '/' };
  // Script navigation: setting location.href, calling location.replace() or assign(), or assigning
  // window.location asks the browser to load the address once the script returns. While the browser
  // itself updates the location (copyLocation), the href setter only records the new value.
  let currentHref = href;
  let silentLocation = false;
  const requestNavigation = (u) => N.navigate(resolveUrl(String(u)));
  const locationObject = Object.assign({ origin: href.split('/').slice(0, 3).join('/') }, parsed);
  Object.defineProperty(locationObject, 'href', {
    enumerable: true, configurable: true,
    get() { return currentHref; },
    set(v) { if (silentLocation) currentHref = String(v); else requestNavigation(v); },
  });
  locationObject.assign = requestNavigation;
  locationObject.replace = requestNavigation;
  locationObject.reload = () => requestNavigation(currentHref);
  Object.defineProperty(globalThis, 'location', {
    enumerable: true, configurable: true,
    get() { return locationObject; },
    set(v) { requestNavigation(v); },
  });
  // A page's own window is its top and parent window, so window.parent.location works.
  globalThis.parent = globalThis;
  globalThis.top = globalThis;
  // window.frames is the window itself (its frames are the page's own, which it has none of), and a page opened
  // by nothing has no opener.
  globalThis.frames = globalThis;
  globalThis.opener = null;

  // ---- standard browser APIs that pages expect -----------------------------
  // Each is implemented enough for common code paths; anything heavier is stubbed.
  class EventTargetLite {
    constructor() { this.__l = new Map(); }
    addEventListener(type, fn, opts) {
      if (!fn) return;
      const list = this.__l.get(type) || [];
      if (!list.some((x) => x.fn === fn)) list.push({ fn, once: !!(opts && opts.once) });
      this.__l.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.__l.get(type);
      if (list) this.__l.set(type, list.filter((x) => x.fn !== fn));
    }
    dispatchEvent(ev) {
      const list = this.__l.get(ev.type) || [];
      for (const x of list.slice()) {
        try { invokeListener(x.fn, this, ev); } catch (e) { console.error(e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : String(e)); }
        if (x.once) this.removeEventListener(ev.type, x.fn);
      }
      return !ev.defaultPrevented;
    }
  }
  globalThis.EventTarget = EventTargetLite;
  class Event {
    constructor(type, init) {
      this.type = String(type); this.bubbles = !!(init && init.bubbles); this.cancelable = !!(init && init.cancelable);
      this.defaultPrevented = false; this.target = null;
    }
    initEvent(type, bubbles, cancelable) {
      this.type = String(type); this.bubbles = !!bubbles; this.cancelable = !!cancelable; this.defaultPrevented = false;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    stopPropagation() {}
    stopImmediatePropagation() {}
  }
  class CustomEvent extends Event {
    constructor(type, init) { super(type, init); this.detail = init && init.detail !== undefined ? init.detail : null; }
    initCustomEvent(type, bubbles, cancelable, detail) {
      this.initEvent(type, bubbles, cancelable);
      this.detail = detail === undefined ? null : detail;
    }
  }
  // The UI event classes a page constructs or checks for. Their fields come from the init dictionary, with the
  // defaults the specification gives; nothing is generated by the browser itself.
  class UIEvent extends Event {
    constructor(type, init = {}) { super(type, init); this.view = init.view ?? null; this.detail = init.detail ?? 0; }
  }
  class MouseEvent extends UIEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.screenX = init.screenX ?? 0; this.screenY = init.screenY ?? 0;
      this.clientX = init.clientX ?? 0; this.clientY = init.clientY ?? 0;
      this.pageX = this.clientX; this.pageY = this.clientY; this.offsetX = this.clientX; this.offsetY = this.clientY;
      this.button = init.button ?? 0; this.buttons = init.buttons ?? 0;
      this.ctrlKey = !!init.ctrlKey; this.altKey = !!init.altKey; this.shiftKey = !!init.shiftKey; this.metaKey = !!init.metaKey;
      this.relatedTarget = init.relatedTarget ?? null;
    }
    getModifierState(key) { return { Control: this.ctrlKey, Alt: this.altKey, Shift: this.shiftKey, Meta: this.metaKey }[key] ?? false; }
  }
  class PointerEvent extends MouseEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? ''; this.isPrimary = !!init.isPrimary;
      this.width = init.width ?? 1; this.height = init.height ?? 1; this.pressure = init.pressure ?? 0;
    }
  }
  class WheelEvent extends MouseEvent {
    constructor(type, init = {}) { super(type, init); this.deltaX = init.deltaX ?? 0; this.deltaY = init.deltaY ?? 0; this.deltaZ = init.deltaZ ?? 0; this.deltaMode = init.deltaMode ?? 0; }
  }
  class KeyboardEvent extends UIEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key ?? ''; this.code = init.code ?? ''; this.keyCode = init.keyCode ?? 0; this.which = this.keyCode;
      this.location = init.location ?? 0; this.repeat = !!init.repeat; this.isComposing = !!init.isComposing;
      this.ctrlKey = !!init.ctrlKey; this.altKey = !!init.altKey; this.shiftKey = !!init.shiftKey; this.metaKey = !!init.metaKey;
    }
  }
  class FocusEvent extends UIEvent {
    constructor(type, init = {}) { super(type, init); this.relatedTarget = init.relatedTarget ?? null; }
  }
  class InputEvent extends UIEvent {
    constructor(type, init = {}) { super(type, init); this.data = init.data ?? null; this.inputType = init.inputType ?? ''; this.isComposing = !!init.isComposing; }
  }
  // Event classes for the other events a page may construct or check for: each takes its named fields from the init
  // dictionary, with the defaults the specification gives.
  const specialEvent = (name, base, defaults) => {
    const C = { [name]: class extends base {
      constructor(type, init = {}) {
        super(type, init);
        for (const [key, value] of Object.entries(defaults)) this[key] = init[key] ?? value;
      }
    } }[name];
    globalThis[name] = C;
    return C;
  };
  specialEvent('AnimationEvent', Event, { animationName: '', elapsedTime: 0, pseudoElement: '' });
  specialEvent('TransitionEvent', Event, { propertyName: '', elapsedTime: 0, pseudoElement: '' });
  specialEvent('MessageEvent', Event, { data: null, origin: '', lastEventId: '', source: null, ports: [] });
  specialEvent('ErrorEvent', Event, { message: '', filename: '', lineno: 0, colno: 0, error: null });
  specialEvent('ProgressEvent', Event, { lengthComputable: false, loaded: 0, total: 0 });
  specialEvent('CloseEvent', Event, { wasClean: false, code: 0, reason: '' });
  specialEvent('PopStateEvent', Event, { state: null });
  specialEvent('HashChangeEvent', Event, { oldURL: '', newURL: '' });
  specialEvent('StorageEvent', Event, { key: null, oldValue: null, newValue: null, url: '', storageArea: null });
  specialEvent('SubmitEvent', Event, { submitter: null });
  specialEvent('CompositionEvent', UIEvent, { data: '' });
  specialEvent('TouchEvent', UIEvent, { touches: [], targetTouches: [], changedTouches: [] });
  specialEvent('DragEvent', MouseEvent, { dataTransfer: null });
  specialEvent('ClipboardEvent', Event, { clipboardData: null });
  Object.assign(globalThis, { UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent, InputEvent });
  globalThis.Event = Event;
  globalThis.CustomEvent = CustomEvent;
  // window and document act as event targets, so load/DOMContentLoaded listeners work.
  const winEvents = new EventTargetLite();
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
    globalThis[k] = winEvents[k].bind(winEvents);
    document[k] = winEvents[k].bind(winEvents);
  }
  // The unpatched listener functions, under the names the shadow-DOM polyfill saves them by (it calls them on window).
  globalThis.__shady_native_addEventListener = globalThis.addEventListener;
  globalThis.__shady_native_removeEventListener = globalThis.removeEventListener;
  // Event-handler properties (onclick, onload, ...). Setting one adds a listener that calls it; replacing it
  // keeps its place in the listener list; setting null removes it. A handler that returns false cancels the
  // default action, as in browsers.
  const handlerEntries = new WeakMap();
  function defineEventHandlers(target, types) {
    for (const type of types) {
      Object.defineProperty(target, 'on' + type, {
        configurable: true,
        enumerable: true,
        get() { return handlerEntries.get(this)?.get(type)?.callback ?? null; },
        set(callback) {
          let handlers = handlerEntries.get(this);
          const entry = handlers?.get(type);
          if (typeof callback !== 'function') {
            if (entry) { this.removeEventListener(type, entry.listener); handlers.delete(type); }
            return;
          }
          if (entry) { entry.callback = callback; return; }
          if (!handlers) { handlers = new Map(); handlerEntries.set(this, handlers); }
          const created = { callback, listener(event) {
            if (created.callback.call(this, event) === false) event.preventDefault();
          } };
          handlers.set(type, created);
          this.addEventListener(type, created.listener);
        },
      });
    }
  }
  const elementEvents = ['click', 'dblclick', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout',
    'pointerdown', 'pointerup', 'pointermove', 'touchstart', 'touchend', 'touchmove', 'keydown', 'keyup',
    'keypress', 'input', 'change', 'submit', 'reset', 'focus', 'blur', 'scroll', 'load', 'error'];
  defineEventHandlers(Element.prototype, elementEvents);
  defineEventHandlers(globalThis, [...elementEvents, 'message', 'hashchange', 'popstate', 'resize']);
  // Going back or forward to an entry that pushState created on this page: the page hears popstate with the
  // state it pushed, and the document is not loaded again.
  globalThis.__kbPopState = (json) => {
    let state = null;
    try { state = JSON.parse(json); } catch (e) { state = null; }
    globalThis.history.state = state;
    const ev = new Event('popstate');
    ev.state = state;
    winEvents.dispatchEvent(ev);
  };
  // The page's load events fire once, however many slices of work the host runs.
  let loadEventsFired = false;
  globalThis.__fireLoadEvents = () => {
    if (loadEventsFired) return;
    loadEventsFired = true;
    const ev = (t) => { const e = new Event(t); e.target = document; winEvents.dispatchEvent(e); };
    ev('DOMContentLoaded');
    ev('load');
  };

  class AbortSignal extends EventTargetLite {
    constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; }
    throwIfAborted() { if (this.aborted) throw this.reason; }
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal(); }
    abort(reason) {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      this.signal.reason = reason !== undefined ? reason : new Error('AbortError');
      this.signal.dispatchEvent(new Event('abort'));
    }
  }
  globalThis.AbortController = AbortController;
  globalThis.AbortSignal = AbortSignal;
  defineEventHandlers(AbortSignal.prototype, ['abort']);

  if (typeof globalThis.DOMException === 'undefined') {
    globalThis.DOMException = class DOMException extends Error {
      constructor(message = '', name = 'Error') { super(message); this.name = String(name); }
    };
  }

  // Web Crypto uses native entropy and hashes. Obtain the byte span from the
  // intrinsic accessors, including when the caller supplies a subarray.
  const cryptoRandom = N.cryptoRandom;
  const cryptoDigest = N.cryptoDigest;
  delete N.cryptoRandom;
  delete N.cryptoDigest;
  const CryptoBytes = Uint8Array;
  const copyCryptoBytes = CryptoBytes.prototype.set;
  const typedArrayPrototype = Object.getPrototypeOf(CryptoBytes.prototype);
  const getter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name).get;
  const arrayBrand = getter(typedArrayPrototype, Symbol.toStringTag);
  const typedBuffer = getter(typedArrayPrototype, 'buffer');
  const typedOffset = getter(typedArrayPrototype, 'byteOffset');
  const typedLength = getter(typedArrayPrototype, 'byteLength');
  const viewBuffer = getter(DataView.prototype, 'buffer');
  const viewOffset = getter(DataView.prototype, 'byteOffset');
  const viewLength = getter(DataView.prototype, 'byteLength');
  const bufferLength = getter(ArrayBuffer.prototype, 'byteLength');
  const integerArrays = new Set(['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
    'Uint16Array', 'Int32Array', 'Uint32Array', 'BigInt64Array', 'BigUint64Array']);
  const random = size => {
    const bytes = cryptoRandom(size);
    if (!bytes) throw new DOMException('System randomness is unavailable', 'OperationError');
    return bytes;
  };
  const crypto = {
    getRandomValues(array) {
      if (!integerArrays.has(arrayBrand.call(array))) {
        throw new DOMException('Expected an integer typed array', 'TypeMismatchError');
      }
      const size = typedLength.call(array);
      if (size > 65536) throw new DOMException('The random value limit is 65536 bytes', 'QuotaExceededError');
      copyCryptoBytes.call(new CryptoBytes(typedBuffer.call(array), typedOffset.call(array), size), random(size));
      return array;
    },
  };
  if (N.secureContext) {
    crypto.randomUUID = () => {
      const b = random(16);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    };
    Object.defineProperty(crypto, 'subtle', { value: {
      async digest(algorithm, data) {
        const name = typeof algorithm === 'string' ? algorithm : algorithm?.name;
        if (name === undefined) throw new TypeError('A digest algorithm name is required');
        const hash = String(name).toUpperCase();
        if (!['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'].includes(hash)) {
          throw new DOMException('Unsupported digest algorithm', 'NotSupportedError');
        }
        const [buffer, offset, length] = arrayBrand.call(data)
          ? [typedBuffer.call(data), typedOffset.call(data), typedLength.call(data)]
          : ArrayBuffer.isView(data)
            ? [viewBuffer.call(data), viewOffset.call(data), viewLength.call(data)]
            : [data, 0, bufferLength.call(data)];
        // Shared buffers do not contribute an unchanging snapshot under Web IDL.
        bufferLength.call(buffer);
        const bytes = new CryptoBytes(length);
        copyCryptoBytes.call(bytes, new CryptoBytes(buffer, offset, length));
        await Promise.resolve();
        const result = cryptoDigest(hash, bytes);
        if (!result) throw new DOMException('The digest failed', 'OperationError');
        return result.buffer;
      },
    }});
  }
  Object.defineProperty(globalThis, 'isSecureContext', { value: N.secureContext, configurable: true });
  Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: true });

  // Typed arrays and text codecs (ASCII/UTF-8 subset).
  if (typeof globalThis.TextEncoder === 'undefined') {
    globalThis.TextEncoder = class { encode(str = '') { const out = []; for (const ch of String(str)) { let c = ch.codePointAt(0); if (c < 0x80) out.push(c); else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63)); else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); } return new Uint8Array(out); } };
  }
  // UTF-8 decoding, with streaming: `decode(bytes, { stream: true })` keeps an incomplete character until the next
  // call completes it (a page's streamed data splits characters across chunks). Invalid bytes give U+FFFD, or a
  // TypeError in fatal mode. A leading byte-order mark is dropped unless ignoreBOM is set.
  class TextDecoderLite {
    constructor(label = 'utf-8', options = {}) {
      const name = String(label).trim().toLowerCase();
      if (!['utf-8', 'utf8', 'unicode-1-1-utf-8'].includes(name)) throw new RangeError(`The "${label}" encoding is not supported`);
      this.encoding = 'utf-8';
      this.fatal = !!(options && options.fatal);
      this.ignoreBOM = !!(options && options.ignoreBOM);
      this.__pending = [];
      this.__started = false;
    }
    decode(input, options = {}) {
      let bytes;
      if (input === undefined) bytes = new Uint8Array(0);
      else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
      else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      else throw new TypeError('The input is not a buffer');
      const data = this.__pending.length ? this.__pending.concat(Array.from(bytes)) : Array.from(bytes);
      const stream = !!(options && options.stream);
      let end = data.length;
      if (stream) {
        // An incomplete character at the end waits for the next call.
        for (let back = 1; back <= 3 && back <= data.length; back++) {
          const byte = data[data.length - back];
          if ((byte & 0xc0) === 0x80) continue;
          const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
          if (need > back) end = data.length - back;
          break;
        }
      }
      this.__pending = data.slice(end);
      let out = '';
      let i = 0;
      while (i < end) {
        const c = data[i];
        let need = 0, cp = 0, min = 0;
        if (c < 0x80) { out += String.fromCharCode(c); i++; continue; }
        else if (c >= 0xc2 && c < 0xe0) { need = 1; cp = c & 0x1f; min = 0x80; }
        else if (c >= 0xe0 && c < 0xf0) { need = 2; cp = c & 0x0f; min = 0x800; }
        else if (c >= 0xf0 && c < 0xf5) { need = 3; cp = c & 0x07; min = 0x10000; }
        else need = -1;
        let ok = need > 0;
        if (ok) {
          for (let k = 1; k <= need; k++) {
            const next = data[i + k];
            if (i + k >= end || next === undefined || (next & 0xc0) !== 0x80) { ok = false; break; }
            cp = (cp << 6) | (next & 0x3f);
          }
          if (ok && (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))) ok = false;
        }
        if (!ok) {
          if (this.fatal) throw new TypeError('The encoded data was not valid for encoding utf-8');
          out += '\ufffd';
          i += 1;
          continue;
        }
        out += String.fromCodePoint(cp);
        i += need + 1;
      }
      if (!stream) {
        // A character still incomplete at the end of the input is one replacement character.
        if (this.__pending.length) {
          if (this.fatal) throw new TypeError('The encoded data was not valid for encoding utf-8');
          out += '\ufffd';
        }
        this.__pending = [];
      }
      if (!this.ignoreBOM && !this.__started && out.length) {
        if (out.charCodeAt(0) === 0xfeff) out = out.slice(1);
      }
      if (out.length || !stream) this.__started = true;
      return out;
    }
  }
  globalThis.TextDecoder = TextDecoderLite;

  // URL and URLSearchParams.
  class URLSearchParams {
    constructor(init) {
      this.__p = [];
      if (typeof init === 'string') {
        const s = init.startsWith('?') ? init.slice(1) : init;
        for (const part of s.split('&')) {
          if (!part) continue;
          const [k, v = ''] = part.split('=');
          this.__p.push([decodeURIComponent(k.replace(/\+/g, ' ')), decodeURIComponent(v.replace(/\+/g, ' '))]);
        }
      } else if (init) {
        for (const [k, v] of Object.entries(init)) this.__p.push([k, String(v)]);
      }
    }
    get(k) { const e = this.__p.find((x) => x[0] === k); return e ? e[1] : null; }
    getAll(k) { return this.__p.filter((x) => x[0] === k).map((x) => x[1]); }
    has(k) { return this.__p.some((x) => x[0] === k); }
    set(k, v) { const i = this.__p.findIndex((x) => x[0] === k); if (i >= 0) { this.__p[i][1] = String(v); this.__p = this.__p.filter((x, j) => x[0] !== k || j === i); } else this.append(k, v); }
    append(k, v) { this.__p.push([String(k), String(v)]); }
    delete(k) { this.__p = this.__p.filter((x) => x[0] !== k); }
    toString() { return this.__p.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'); }
    forEach(fn) { for (const [k, v] of this.__p) fn(v, k, this); }
    [Symbol.iterator]() { return this.__p[Symbol.iterator](); }
  }
  class URLLite {
    constructor(url, base) {
      let s = String(url);
      if (base !== undefined && !/^[a-z][a-z0-9+.-]*:/i.test(s)) {
        const b = new URLLite(base);
        if (s.startsWith('//')) s = b.protocol + s;
        else if (s.startsWith('/')) s = b.origin + s;
        else if (s.startsWith('?')) s = b.origin + b.pathname + s;
        else if (s.startsWith('#')) s = b.origin + b.pathname + b.search + s;
        else s = b.origin + b.pathname.replace(/[^/]*$/, '') + s;
      }
      const m = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(s);
      if (!m) throw new TypeError('Invalid URL: ' + url);
      this.protocol = m[1].toLowerCase();
      this.host = m[2];
      this.hostname = m[2].split(':')[0];
      this.port = m[2].includes(':') ? m[2].split(':')[1] : '';
      this.pathname = m[3] || '/';
      this.search = m[4] || '';
      this.hash = m[5] || '';
      this.origin = this.protocol + '//' + this.host;
      this.searchParams = new URLSearchParams(this.search);
    }
    get href() { return this.origin + this.pathname + (this.searchParams.toString() ? '?' + this.searchParams.toString() : '') + this.hash; }
    toString() { return this.href; }
    toJSON() { return this.href; }
  }
  globalThis.URL = URLLite;
  // Object.assign copies own properties only; href is a getter on URLLite, so set it explicitly.
  const copyLocation = (u) => {
    silentLocation = true;
    try { Object.assign(globalThis.location, u, { href: u.href }); } finally { silentLocation = false; }
  };
  try { copyLocation(new URLLite(href)); } catch (_) {}
  globalThis.URLSearchParams = URLSearchParams;

  // Timing and scheduling.
  const t0 = Date.now();
  // The document's navigation timing, as pages read it. This browser fetches the document before it runs any
  // page script, so every phase is over by the time the page asks: the times are small and in order.
  const navigationEntry = {
    name: '', entryType: 'navigation', type: 'navigate', startTime: 0, duration: 1,
    redirectStart: 0, redirectEnd: 0, workerStart: 0, fetchStart: 0, domainLookupStart: 0, domainLookupEnd: 0,
    connectStart: 0, connectEnd: 0, secureConnectionStart: 0, requestStart: 0, responseStart: 1, responseEnd: 1,
    domInteractive: 1, domContentLoadedEventStart: 1, domContentLoadedEventEnd: 1, domComplete: 1,
    loadEventStart: 1, loadEventEnd: 1, unloadEventStart: 0, unloadEventEnd: 0,
    transferSize: 0, encodedBodySize: 0, decodedBodySize: 0,
    toJSON() { return { ...this }; },
  };
  const timing = {
    navigationStart: t0, redirectStart: 0, redirectEnd: 0, fetchStart: t0, domainLookupStart: t0, domainLookupEnd: t0,
    connectStart: t0, connectEnd: t0, requestStart: t0, responseStart: t0 + 1, responseEnd: t0 + 1,
    domLoading: t0 + 1, domInteractive: t0 + 1, domContentLoadedEventStart: t0 + 1, domContentLoadedEventEnd: t0 + 1,
    domComplete: t0 + 1, loadEventStart: t0 + 1, loadEventEnd: t0 + 1,
  };
  globalThis.performance = {
    now: () => Date.now() - t0, timeOrigin: t0, timing, navigation: { type: 0, redirectCount: 0 },
    mark() {}, measure() {}, clearMarks() {}, clearMeasures() {}, clearResourceTimings() {},
    getEntries: () => [navigationEntry],
    getEntriesByName: (name) => [navigationEntry].filter((entry) => entry.name === String(name)),
    getEntriesByType: (type) => (String(type) === 'navigation' ? [navigationEntry] : []),
    toJSON() { return { timeOrigin: t0, timing }; },
  };

  // MessageChannel: a message is delivered as a task of its own (a timer), never inside the sender's call, as in a
  // browser. React's scheduler and many polyfills use it to run work later.
  class MessagePort {
    constructor() { this.onmessage = null; this._peer = null; this._listeners = []; this._closed = false; }
    postMessage(data) {
      const peer = this._peer;
      if (!peer || peer._closed || this._closed) return;
      setTimeout(() => peer._deliver(data), 0);
    }
    _deliver(data) {
      if (this._closed) return;
      const ev = { type: 'message', data, target: this, currentTarget: this, ports: [] };
      if (typeof this.onmessage === 'function') this.onmessage(ev);
      for (const fn of this._listeners.slice()) invokeListener(fn, this, ev);
    }
    addEventListener(type, fn) { if (String(type) === 'message' && fn && !this._listeners.includes(fn)) this._listeners.push(fn); }
    removeEventListener(type, fn) { this._listeners = this._listeners.filter((f) => f !== fn); }
    start() {}
    close() { this._closed = true; }
  }
  class MessageChannel {
    constructor() {
      this.port1 = new MessagePort();
      this.port2 = new MessagePort();
      this.port1._peer = this.port2;
      this.port2._peer = this.port1;
    }
  }
  globalThis.MessagePort = MessagePort;
  globalThis.MessageChannel = MessageChannel;

  // Promise.prototype.then honours Symbol.species, so a library that checks the native Promise (core-js does) keeps
  // it rather than replacing it with a slower one. A derived promise of another class is built from that class.
  if (typeof Symbol.species === 'symbol') {
    const nativeThen = Promise.prototype.then;
    Object.defineProperty(Promise.prototype, 'then', {
      configurable: true, writable: true,
      value: function then(onFulfilled, onRejected) {
        const C = this.constructor;
        const species = C === undefined ? undefined : C[Symbol.species];
        if (species === undefined || species === null || species === Promise) return nativeThen.call(this, onFulfilled, onRejected);
        let resolveOut, rejectOut;
        const derived = new species((resolve, reject) => { resolveOut = resolve; rejectOut = reject; });
        nativeThen.call(this,
          (value) => {
            if (typeof onFulfilled !== 'function') return resolveOut(value);
            try { resolveOut(onFulfilled(value)); } catch (error) { rejectOut(error); }
          },
          (reason) => {
            if (typeof onRejected !== 'function') return rejectOut(reason);
            try { resolveOut(onRejected(reason)); } catch (error) { rejectOut(error); }
          });
        return derived;
      },
    });
  }
  // The rejection event a page's Promise polyfill checks for.
  if (typeof globalThis.PromiseRejectionEvent === 'undefined') {
    globalThis.PromiseRejectionEvent = class PromiseRejectionEvent extends Event {
      constructor(type, init = {}) { super(type, init); this.promise = init.promise ?? null; this.reason = init.reason; }
    };
  }

  // Dynamic scripts: a script element a page inserts into the document runs once its text is known (a fetch for an
  // address), in a task of its own, as a browser does. It gets `load` or `error`. Scripts the page itself declares run
  // with the page, and are not queued again.
  const pendingScripts = [];
  let scriptRunScheduled = false;
  let runningScripts = false;
  // One task runs every queued script in order, including the ones a script queues while it runs. A run task is
  // scheduled when scripts wait and no run is pending or in progress.
  function scheduleScriptRun() {
    if (scriptRunScheduled || runningScripts) return;
    scriptRunScheduled = true;
    setTimeout(runPendingScripts, 0);
  }
  function queueScript(element) {
    if (element.__scriptQueued) return;
    element.__scriptQueued = true;
    pendingScripts.push(element);
    scheduleScriptRun();
  }
  function runPendingScripts() {
    scriptRunScheduled = false;
    if (runningScripts) return;
    runningScripts = true;
    try {
      while (pendingScripts.length) runScript(pendingScripts.shift());
    } finally {
      runningScripts = false;
    }
  }
  function runScript(element) {
    // Only classic JavaScript runs. JSON-LD, templates and ES modules (no module loader here) are skipped, as
    // a browser skips them, without an event.
    const kind = String(element.getAttribute('type') || '').trim().toLowerCase();
    if (!['', 'text/javascript', 'application/javascript', 'text/ecmascript'].includes(kind)) return;
    const source = element.getAttribute('src');
    let code = null;
    if (source !== null && source !== '') code = N.fetchScript(resolveUrl(source));
    else code = element.textContent;
    if (code === null || code === undefined) {
      element.dispatchEvent(new Event('error'));
      return;
    }
    const previous = document.currentScript;
    document.currentScript = element;
    try {
      (0, eval)(String(code) + '\n//# sourceURL=' + (source || 'inline'));
      element.dispatchEvent(new Event('load'));
    } catch (error) {
      // Named by its address, since the engine's frames for a dynamic script show no file name.
      console.error(`script ${source || 'inline'} failed: ${describe(error)}`);
      element.dispatchEvent(new Event('error'));
    } finally {
      document.currentScript = previous;
    }
  }
  function queueInsertedScripts(ids) {
    for (const id of ids) {
      const root = wrap(id);
      if (root && root.tagName && String(root.tagName).toUpperCase() === 'SCRIPT') queueScript(root);
      for (const scriptId of N.qsa('script', id)) queueScript(wrap(scriptId));
    }
  }

  // Engine-level classes that a page may use for caches and observers. Kept when the engine already has them.
  if (typeof globalThis.WeakRef === 'undefined') {
    globalThis.WeakRef = class WeakRef {
      #target;
      constructor(target) { this.#target = target; }
      deref() { return this.#target; }
    };
  }
  if (typeof globalThis.FinalizationRegistry === 'undefined') {
    globalThis.FinalizationRegistry = class FinalizationRegistry {
      register() {}
      unregister() { return false; }
    };
  }

  // The visual viewport is the layout viewport here: this browser does not zoom or pan the page's own viewport.
  if (typeof globalThis.visualViewport === 'undefined') {
    globalThis.visualViewport = {
      get width() { return globalThis.innerWidth; },
      get height() { return globalThis.innerHeight; },
      scale: 1, offsetLeft: 0, offsetTop: 0, pageLeft: 0, pageTop: 0,
      addEventListener() {}, removeEventListener() {},
    };
  }

  // The 2D canvas context. A page can draw on it and read its size, but the Kindle does not paint canvases: the
  // drawing calls are accepted and do nothing, so feature checks and polyfills that draw a probe work.
  const canvasContexts = new WeakMap();
  const noop = () => {};
  function makeCanvasContext(canvas) {
    const gradient = () => ({ addColorStop: noop });
    return {
      canvas, fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic',
      globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
      miterLimit: 10, shadowBlur: 0, shadowColor: 'rgba(0, 0, 0, 0)', shadowOffsetX: 0, shadowOffsetY: 0, imageSmoothingEnabled: true,
      save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, bezierCurveTo: noop,
      quadraticCurveTo: noop, arc: noop, arcTo: noop, ellipse: noop, rect: noop, fill: noop, stroke: noop, clip: noop,
      fillRect: noop, strokeRect: noop, clearRect: noop, fillText: noop, strokeText: noop,
      translate: noop, scale: noop, rotate: noop, transform: noop, setTransform: noop, resetTransform: noop,
      setLineDash: noop, drawImage: noop, putImageData: noop, isPointInPath: () => false, isPointInStroke: () => false,
      measureText: (text) => ({ width: String(text).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
      getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
      createLinearGradient: gradient, createRadialGradient: gradient, createConicGradient: gradient, createPattern: () => null,
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }), getLineDash: () => [],
    };
  }
  Element.prototype.getContext = function getContext(kind) {
    if (String(this.tagName).toUpperCase() !== 'CANVAS') return null;
    if (String(kind) !== '2d') return null;
    let context = canvasContexts.get(this);
    if (!context) { context = makeCanvasContext(this); canvasContexts.set(this, context); }
    return context;
  };
  Element.prototype.toDataURL = function toDataURL() { return 'data:,'; };
  // A canvas's size is its width and height attributes (300 by 150 when unset), as in a browser. Other elements keep
  // an ordinary property: a page's own `width` on a component stays that component's.
  for (const dimension of ['width', 'height']) {
    const fallback = dimension === 'width' ? 300 : 150;
    Object.defineProperty(Element.prototype, dimension, {
      configurable: true,
      get() {
        if (String(this.tagName).toUpperCase() !== 'CANVAS') return undefined;
        const value = Number(this.getAttribute(dimension));
        return this.getAttribute(dimension) !== null && value >= 0 ? Math.floor(value) : fallback;
      },
      set(value) {
        if (String(this.tagName).toUpperCase() === 'CANVAS') this.setAttribute(dimension, String(value));
        else Object.defineProperty(this, dimension, { value, writable: true, configurable: true, enumerable: true });
      },
    });
  }

  // A small Intl: the number, date and collation formats pages use for display, in the English conventions.
  if (typeof globalThis.Intl === 'undefined') {
    const pad = (n) => String(n).padStart(2, '0');
    class NumberFormat {
      constructor(locale, options) { this.options = options || {}; }
      format(value) {
        const x = Number(value);
        const digits = this.options.maximumFractionDigits ?? (Number.isInteger(x) ? 0 : 3);
        const [whole, fraction] = x.toFixed(digits).split('.');
        const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        const trimmed = fraction ? fraction.replace(/0+$/, '') : '';
        return trimmed ? `${grouped}.${trimmed}` : grouped;
      }
    }
    class DateTimeFormat {
      constructor(locale, options) { this.options = options || {}; }
      format(date) {
        const d = date === undefined ? new Date() : new Date(date);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }
      resolvedOptions() { return { locale: 'en-US', timeZone: 'UTC', ...this.options }; }
    }
    class Collator {
      constructor(locale, options) { this.options = options || {}; }
      compare(a, b) { return String(a).localeCompare(String(b)); }
    }
    globalThis.Intl = {
      NumberFormat, DateTimeFormat, Collator,
      getCanonicalLocales: (locales) => [].concat(locales ?? []),
    };
  }
  globalThis.queueMicrotask = (fn) => Promise.resolve().then(fn);
  globalThis.requestIdleCallback = (fn) => setTimeout(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1);
  globalThis.cancelIdleCallback = (id) => clearTimeout(id);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.structuredClone = (v) => JSON.parse(JSON.stringify(v));
  globalThis.btoa = (s) => { const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let out = ''; const str = String(s); for (let i = 0; i < str.length; i += 3) { const a = str.charCodeAt(i), b = str.charCodeAt(i + 1), c = str.charCodeAt(i + 2); const n = (a << 16) | ((b || 0) << 8) | (c || 0); out += T[(n >> 18) & 63] + T[(n >> 12) & 63] + (i + 1 < str.length ? T[(n >> 6) & 63] : '=') + (i + 2 < str.length ? T[n & 63] : '='); } return out; };
  globalThis.atob = (s) => { const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; const str = String(s).replace(/=+$/, ''); let out = ''; let buf = 0, bits = 0; for (const ch of str) { buf = (buf << 6) | T.indexOf(ch); bits += 6; if (bits >= 8) { bits -= 8; out += String.fromCharCode((buf >> bits) & 255); } } return out; };

  // Streams: enough of ReadableStream for code that only checks for it or reads whole bodies.
  // ReadableStream: chunks queue until a reader takes them; the source pushes them through its controller.
  class ReadableStream {
    #queue = [];
    #waiters = [];
    #closed = false;
    #errored = null;
    #controller;
    constructor(source) {
      this.locked = false;
      const stream = this;
      this.#controller = {
        enqueue(chunk) {
          if (stream.#closed || stream.#errored) return;
          if (stream.#waiters.length) stream.#waiters.shift().resolve({ done: false, value: chunk });
          else stream.#queue.push(chunk);
        },
        close() {
          if (stream.#closed) return;
          stream.#closed = true;
          while (stream.#waiters.length) stream.#waiters.shift().resolve({ done: true, value: undefined });
        },
        error(reason) {
          stream.#errored = reason === undefined ? new TypeError('stream errored') : reason;
          stream.#queue = [];
          while (stream.#waiters.length) stream.#waiters.shift().reject(stream.#errored);
        },
        get desiredSize() { return 1; },
      };
      try {
        if (source && typeof source.start === 'function') source.start(this.#controller);
      } catch (error) {
        this.#controller.error(error);
      }
    }
    getReader() {
      if (this.locked) throw new TypeError('The stream is already locked to a reader');
      this.locked = true;
      const stream = this;
      return {
        read() {
          if (stream.#queue.length) return Promise.resolve({ done: false, value: stream.#queue.shift() });
          if (stream.#errored) return Promise.reject(stream.#errored);
          if (stream.#closed) return Promise.resolve({ done: true, value: undefined });
          return new Promise((resolve, reject) => stream.#waiters.push({ resolve, reject }));
        },
        releaseLock() { stream.locked = false; },
        cancel(reason) { return stream.cancel(reason); },
        get closed() { return Promise.resolve(); },
      };
    }
    cancel() {
      this.#closed = true;
      this.#queue = [];
      while (this.#waiters.length) this.#waiters.shift().resolve({ done: true, value: undefined });
      return Promise.resolve();
    }
  }
  globalThis.ReadableStream = ReadableStream;
  globalThis.WritableStream = class { constructor() {} getWriter() { return { write() { return Promise.resolve(); }, close() { return Promise.resolve(); }, releaseLock() {} }; } };

  // IntersectionObserver: pages use it for lazy images, reveal-on-scroll and link prefetching. A target is reported
  // when it starts or stops overlapping the viewport (the root margin applies to all sides). As in a browser, the
  // first report always comes, even for a target outside the viewport. The host checks again after each layout and
  // each scroll. A target with no layout yet waits for a check that finds it laid out.
  const intersectionObservers = new Set();
  let intersectionCheckQueued = false;
  // A target's box relative to the viewport, with whether it overlaps the viewport. Null when it has no layout.
  function viewportBox(id, margin) {
    const box = N.elementRects([id])[0];
    if (!box || box.length === 0) return null;
    const [x, y, width, height] = box;
    const top = y - N.scrollY();
    // A box with no area (an element whose content is positioned elsewhere) is not visible.
    const visible = (width > 0 || height > 0) && top + height >= -margin && top <= globalThis.innerHeight + margin
      && x + width >= -margin && x <= globalThis.innerWidth + margin;
    return { top, left: x, width, height, visible };
  }
  class IntersectionObserverLite {
    constructor(cb, opts) {
      this.cb = cb;
      this.opts = opts || {};
      this.targets = new Set();
      this._state = new Map();
      this._margin = parseFloat(String(this.opts.rootMargin || '0').split(/\s+/)[0]) || 0;
    }
    observe(el) {
      if (!el || this.targets.has(el)) return;
      this.targets.add(el);
      intersectionObservers.add(this);
      queueIntersectionCheck();
    }
    unobserve(el) {
      this.targets.delete(el);
      this._state.delete(el);
      if (!this.targets.size) intersectionObservers.delete(this);
    }
    disconnect() { this.targets.clear(); this._state.clear(); intersectionObservers.delete(this); }
    takeRecords() { return []; }
  }
  function queueIntersectionCheck() {
    if (intersectionCheckQueued) return;
    intersectionCheckQueued = true;
    setTimeout(() => { intersectionCheckQueued = false; checkIntersections(); }, 0);
  }
  // Reports the targets whose visibility changed, one callback per observer. Returns true when a callback ran.
  function checkIntersections() {
    let ran = false;
    for (const observer of [...intersectionObservers]) {
      const entries = [];
      for (const target of observer.targets) {
        const box = target.__id === undefined ? null : viewportBox(target.__id, observer._margin);
        if (!box || observer._state.get(target) === box.visible) continue;
        observer._state.set(target, box.visible);
        const bounds = rect([box.left, box.top, box.width, box.height]);
        entries.push({
          target,
          isIntersecting: box.visible,
          intersectionRatio: box.visible ? 1 : 0,
          boundingClientRect: bounds,
          intersectionRect: box.visible ? bounds : rect([0, 0, 0, 0]),
          rootBounds: rect([0, 0, globalThis.innerWidth, globalThis.innerHeight]),
          time: 0,
        });
      }
      if (!entries.length) continue;
      ran = true;
      try { observer.cb(entries, observer); } catch (e) { console.error(e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : String(e)); }
    }
    return ran;
  }
  globalThis.IntersectionObserver = IntersectionObserverLite;

  // XMLHttpRequest as a thin wrapper over fetch: the request is sent by send(), and readystatechange, load,
  // error and loadend fire in the order browsers use.
  class XMLHttpRequestLite {
    constructor() {
      this.readyState = 0; this.status = 0; this.statusText = ''; this.responseText = ''; this.response = '';
      this.responseURL = ''; this.responseType = ''; this.onreadystatechange = null; this.onload = null;
      this.onerror = null; this.onloadend = null;
      this._headers = {}; this._listeners = {}; this._respHeaders = null; this._aborted = false;
    }
    open(method, url) { this._method = String(method || 'GET'); this._url = String(url); this._aborted = false; this._setState(1); }
    setRequestHeader(name, value) { this._headers[String(name)] = String(value); }
    getResponseHeader(name) { return this._respHeaders ? (this._respHeaders[String(name).toLowerCase()] ?? null) : null; }
    getAllResponseHeaders() { return ''; }
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn); }
    abort() { this._aborted = true; this.status = 0; this._setState(this.readyState === 0 ? 0 : 4); }
    _emit(type) {
      const ev = { type, target: this };
      const handler = this['on' + type];
      if (typeof handler === 'function') handler.call(this, ev);
      for (const fn of this._listeners[type] || []) fn.call(this, ev);
    }
    _setState(state) { this.readyState = state; this._emit('readystatechange'); }
    send(body) {
      if (this.readyState !== 1) throw new Error('InvalidStateError: open() must be called first');
      const init = { method: this._method, headers: this._headers };
      if (body !== undefined && body !== null) init.body = body;
      fetch(this._url, init).then((res) => res.text().then((text) => {
        if (this._aborted) return;
        this.status = res.status; this.statusText = res.statusText || ''; this.responseURL = res.url;
        this.responseText = text; this.response = text;
        this._respHeaders = { 'content-type': res.headers.get('content-type') || '' };
        this._setState(2); this._setState(3); this._setState(4);
        this._emit('load'); this._emit('loadend');
      }), () => {
        if (this._aborted) return;
        this.status = 0; this._setState(4); this._emit('error'); this._emit('loadend');
      });
    }
  }
  XMLHttpRequestLite.UNSENT = 0; XMLHttpRequestLite.OPENED = 1; XMLHttpRequestLite.HEADERS_RECEIVED = 2;
  XMLHttpRequestLite.LOADING = 3; XMLHttpRequestLite.DONE = 4;
  globalThis.XMLHttpRequest = XMLHttpRequestLite;

  // MutationObserver (basic): attribute and child-list changes made through Element.prototype methods are
  // recorded, and each observer's callback runs once with its records, in a microtask. Text and innerHTML
  // writes are not recorded.
  const observers = [];
  let deliveryQueued = false;
  // Observer registration follows the DOM's own tree, even when page code installs accessors (such as
  // parentNode) to expose a separate logical tree.
  const treeParent = (node) => (node.__id === undefined ? null : wrap(N.parent(node.__id)));
  const isWithin = (node, root) => {
    for (let ancestor = node; ancestor; ancestor = treeParent(ancestor)) {
      if (ancestor === root) return true;
    }
    return false;
  };
  const deliver = () => {
    deliveryQueued = false;
    for (const o of observers.slice()) {
      if (!o._records.length) continue;
      const records = o._records;
      o._records = [];
      try { o._cb.call(o, records, o); } catch (e) { N.log('error: MutationObserver callback: ' + e); }
    }
  };
  const recordMutation = (rec) => {
    for (const o of observers) {
      const hit = o._targets.find((t) => {
        if (rec.type === 'attributes' && !t.attributes) return false;
        if (rec.type === 'childList' && !t.childList) return false;
        if (rec.type === 'attributes' && t.attributeFilter && !t.attributeFilter.includes(rec.attributeName)) return false;
        return t.target === rec.target || (t.subtree && isWithin(rec.target, t.target));
      });
      if (!hit) continue;
      o._records.push(rec);
      if (!deliveryQueued) { deliveryQueued = true; Promise.resolve().then(deliver); }
    }
  };
  const elementProto = Element.prototype;
  const setAttributeNative = elementProto.setAttribute;
  elementProto.setAttribute = function (name, value) {
    if (this.__id === undefined) return;
    name = String(name);
    const oldValue = N.getAttr(this.__id, name) ?? null;
    setAttributeNative.call(this, name, value);
    recordMutation({ type: 'attributes', target: this, attributeName: name, oldValue });
    if (customDefinitions.size > 0) notifyAttribute(this, name, oldValue, String(value));
  };
  const appendChildNative = elementProto.appendChild;
  elementProto.appendChild = function (child) {
    const result = appendChildNative.call(this, child);
    recordMutation({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] });
    return result;
  };
  const removeChildNative = elementProto.removeChild;
  elementProto.removeChild = function (child) {
    const result = removeChildNative.call(this, child);
    recordMutation({ type: 'childList', target: this, addedNodes: [], removedNodes: [child] });
    return result;
  };
  class MutationObserverLite {
    constructor(callback) { this._cb = callback; this._targets = []; this._records = []; }
    observe(target, options) {
      const o = options || {};
      const attributes = !!o.attributes || o.attributeFilter !== undefined;
      this._targets = this._targets.filter((t) => t.target !== target);
      this._targets.push({ target, subtree: !!o.subtree, childList: !!o.childList, attributes, attributeFilter: o.attributeFilter });
      if (!observers.includes(this)) observers.push(this);
    }
    disconnect() { this._targets = []; this._records = []; const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1); }
    takeRecords() { const r = this._records; this._records = []; return r; }
  }
  globalThis.MutationObserver = MutationObserverLite;

  // A DOMRect-shaped object for the observer entries below.
  function rect([x, y, width, height] = [0, 0, 0, 0]) {
    return { x, y, top: y, left: x, right: x + width, bottom: y + height, width, height };
  }

  // ResizeObserver: the host measures the observed elements after each layout and calls back when a box has
  // changed. Sizes are reported in CSS pixels (unzoomed) and device pixels, so a page can respond to text size.
  const resizeObservers = new Set();
  const deliverResizeObservers = Symbol();
  class ResizeObserver {
    #callback;
    #targets = new Map();
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a resize observer callback');
      this.#callback = callback;
    }
    observe(target, options) {
      if (!(target instanceof Element) || target.nodeType !== 1) throw new TypeError('Expected an Element');
      const box = options?.box ?? 'content-box';
      if (box !== 'content-box' && box !== 'border-box' && box !== 'device-pixel-content-box') {
        throw new TypeError('Invalid resize observer box');
      }
      if (this.#targets.get(target)?.box === box) return;
      this.#targets.set(target, { box, width: 0, height: 0 });
      resizeObservers.add(this);
    }
    unobserve(target) {
      this.#targets.delete(target);
      if (!this.#targets.size) resizeObservers.delete(this);
    }
    disconnect() {
      this.#targets.clear();
      resizeObservers.delete(this);
    }
    static [deliverResizeObservers]() {
      if (!resizeObservers.size) return false;
      const targets = [...new Set([...resizeObservers].flatMap(observer => [...observer.#targets.keys()]))];
      const boxes = N.resizeBoxes(targets.map(target => target.__id));
      const size = (width, height, vertical) => ({ inlineSize: vertical ? height : width, blockSize: vertical ? width : height });
      const dimensions = new Map(targets.map((target, index) => [target, boxes[index]]));
      const scale = globalThis.devicePixelRatio;
      const deliveries = [];
      for (const observer of resizeObservers) {
        const entries = [];
        for (const [target, observed] of observer.#targets) {
          const [left, top, width, height, outerWidth, outerHeight, vertical, zoom] = dimensions.get(target);
          const pixelWidth = Math.round(width * zoom * scale), pixelHeight = Math.round(height * zoom * scale);
          let measuredWidth = width, measuredHeight = height;
          if (observed.box === 'border-box') {
            measuredWidth = outerWidth;
            measuredHeight = outerHeight;
          } else if (observed.box === 'device-pixel-content-box') {
            measuredWidth = pixelWidth;
            measuredHeight = pixelHeight;
          }
          if (observed.width === measuredWidth && observed.height === measuredHeight) continue;
          observed.width = measuredWidth;
          observed.height = measuredHeight;
          entries.push({
            target,
            contentRect: rect([left, top, width, height]),
            contentBoxSize: [size(width, height, vertical)],
            borderBoxSize: [size(outerWidth, outerHeight, vertical)],
            devicePixelContentBoxSize: [size(pixelWidth, pixelHeight, vertical)],
          });
        }
        if (entries.length) deliveries.push([observer, entries]);
      }
      for (const [observer, entries] of deliveries) {
        try { observer.#callback(entries, observer); } catch (error) { console.error(error); }
      }
      return deliveries.length !== 0;
    }
  }
  globalThis.ResizeObserver = ResizeObserver;
  // Performance observers never fire: pages fall back to their static content.
  globalThis.PerformanceObserver = class {
    constructor(callback) { this.cb = callback; }
    observe() {}
    disconnect() {}
    takeRecords() { return []; }
  };

  // Element classes for feature checks and `instanceof` (for example Next.js checks HTMLScriptElement).
  // An element is an instance when its tag matches, so `el instanceof HTMLScriptElement` works.
  const elementClass = (name, matches) => {
    const C = { [name]: class extends Element {} }[name];
    Object.defineProperty(C, Symbol.hasInstance, { value: (o) => o instanceof Element && matches(String(o.tagName).toUpperCase()) });
    return C;
  };
  if (!globalThis.Element) globalThis.Element = Element;
  if (!globalThis.Node) globalThis.Node = Element;
  if (!globalThis.HTMLElement) globalThis.HTMLElement = elementClass('HTMLElement', () => true);
  for (const [name, tag] of [
    ['HTMLScriptElement', 'SCRIPT'], ['HTMLImageElement', 'IMG'], ['HTMLAnchorElement', 'A'],
    ['HTMLDivElement', 'DIV'], ['HTMLSpanElement', 'SPAN'], ['HTMLInputElement', 'INPUT'],
    ['HTMLFormElement', 'FORM'], ['HTMLButtonElement', 'BUTTON'], ['HTMLLinkElement', 'LINK'],
    ['HTMLIFrameElement', 'IFRAME'], ['HTMLTextAreaElement', 'TEXTAREA'], ['HTMLSelectElement', 'SELECT'],
    ['HTMLStyleElement', 'STYLE'], ['HTMLTemplateElement', 'TEMPLATE'], ['HTMLCanvasElement', 'CANVAS'],
    ['HTMLVideoElement', 'VIDEO'], ['HTMLAudioElement', 'AUDIO'],
    ['SVGElement', 'SVG'],
  ]) {
    if (!globalThis[name]) globalThis[name] = elementClass(name, (t) => t === tag);
  }

  // Character data nodes: Text and its base class, matched by node type (3 is text).
  const nodeClass = (name, matches) => {
    const C = { [name]: class extends Element {} }[name];
    Object.defineProperty(C, Symbol.hasInstance, { value: (o) => o instanceof Element && matches(o.nodeType) });
    return C;
  };
  if (!globalThis.CharacterData) globalThis.CharacterData = nodeClass('CharacterData', (t) => t === 3 || t === 8);
  if (!globalThis.Text) globalThis.Text = nodeClass('Text', (t) => t === 3);
  if (!globalThis.Comment) globalThis.Comment = nodeClass('Comment', (t) => t === 8);
  if (!globalThis.DocumentType) globalThis.DocumentType = nodeClass('DocumentType', (t) => t === 10);
  // The global object's own class: `instanceof Window` holds for the page's global object only.
  if (!globalThis.Window) {
    globalThis.Window = class Window {};
    Object.defineProperty(globalThis.Window, Symbol.hasInstance, { value: (o) => o === globalThis });
  }
  // Node kinds the HTML parser does not produce: a page can still name them (polyfills loop over the list).
  if (!globalThis.CDATASection) globalThis.CDATASection = nodeClass('CDATASection', (t) => t === 4);
  if (!globalThis.ProcessingInstruction) globalThis.ProcessingInstruction = nodeClass('ProcessingInstruction', (t) => t === 7);

  // The interfaces for the other node kinds a page checks for. A DocumentFragment is the detached holder that
  // createDocumentFragment returns; a ShadowRoot is the element attachShadow returns.
  globalThis.DocumentFragment = class DocumentFragment extends Element {};
  Object.defineProperty(globalThis.DocumentFragment, Symbol.hasInstance, {
    value: (o) => o instanceof Element && o.getAttribute('data-kb-fragment') !== null,
  });
  globalThis.ShadowRoot = class ShadowRoot extends Element {};
  Object.defineProperty(globalThis.ShadowRoot, Symbol.hasInstance, { value: (o) => o instanceof Element && o.__kbShadowRoot === true });
  if (!globalThis.HTMLSlotElement) globalThis.HTMLSlotElement = elementClass('HTMLSlotElement', (t) => t === 'SLOT');
  if (!globalThis.HTMLUnknownElement) globalThis.HTMLUnknownElement = elementClass('HTMLUnknownElement', () => false);

  // Build the wrapper for a node of a defined custom element: run its constructor with the node id pending.
  function constructCustom(definition, id) {
    pendingId = id;
    constructingIds.add(id);
    try {
      return new definition.ctor();
    } finally {
      pendingId = null;
      constructingIds.delete(id);
    }
  }
  // Call `visit` for each custom element in the subtree at `rootId` (the root included).
  function eachCustomElement(rootId, visit) {
    const ids = [];
    const rootTag = String(N.tag(rootId) || '').toLowerCase();
    if (customDefinitions.has(rootTag)) ids.push(rootId);
    for (const name of customDefinitions.keys()) for (const id of N.qsa(name, rootId)) ids.push(id);
    for (const id of ids) {
      // An element whose constructor is still running is not connected yet: its callbacks come after it is built.
      if (constructingIds.has(id)) continue;
      const element = wrap(id);
      if (element) visit(element);
    }
  }
  function connectElement(element) {
    if (connectedElements.has(element)) return;
    connectedElements.add(element);
    if (typeof element.connectedCallback === 'function') element.connectedCallback();
  }
  function disconnectElement(element) {
    if (!connectedElements.delete(element)) return;
    if (typeof element.disconnectedCallback === 'function') element.disconnectedCallback();
  }
  function notifyAttribute(element, name, oldValue, newValue) {
    const definition = customDefinitions.get(String(N.tag(element.__id) || '').toLowerCase());
    if (!definition || !definition.observed.includes(name)) return;
    if (typeof element.attributeChangedCallback === 'function') element.attributeChangedCallback(name, oldValue, newValue);
  }
  // An element created before its definition is upgraded in place: the same object gains the class's prototype and
  // the fields its constructor sets, so references the page already holds keep working.
  function upgradeInPlace(element, definition) {
    pendingId = element.__id;
    let fresh;
    try {
      fresh = new definition.ctor();
    } finally {
      pendingId = null;
    }
    Object.setPrototypeOf(element, definition.ctor.prototype);
    for (const key of Object.keys(fresh)) if (key !== '__id') element[key] = fresh[key];
    return element;
  }
  // The callbacks a new custom element gets once it exists: its observed attributes (as they are now), then connection.
  function initializeCustom(element, definition) {
    for (const name of definition.observed) {
      const value = N.getAttr(element.__id, name);
      if (value !== null && value !== undefined && typeof element.attributeChangedCallback === 'function') {
        element.attributeChangedCallback(name, null, value);
      }
    }
    if (element.isConnected) connectElement(element);
  }
  const definitionWaiters = new Map();

  globalThis.customElements = {
    define(name, ctor) {
      const tag = String(name);
      if (!/^[a-z][^A-Z\s]*-[^A-Z\s]*$/.test(tag)) throw new DOMException(`"${tag}" is not a valid custom element name`, 'SyntaxError');
      if (typeof ctor !== 'function') throw new TypeError('The custom element constructor must be a function');
      if (customDefinitions.has(tag)) throw new DOMException(`"${tag}" has already been defined`, 'NotSupportedError');
      const observed = Array.from(ctor.observedAttributes || []).map(String);
      const definition = { ctor, observed };
      customDefinitions.set(tag, definition);
      // Elements of this tag already in the document are upgraded now (those not yet wrapped are built now).
      for (const id of N.qsa(tag, -1)) {
        const existing = cache.get(id);
        if (existing && existing instanceof ctor) continue;
        const element = existing ? upgradeInPlace(existing, definition) : wrap(id);
        if (element) initializeCustom(element, definition);
      }
      if (definitionWaiters.has(tag)) {
        for (const resolve of definitionWaiters.get(tag)) resolve(ctor);
        definitionWaiters.delete(tag);
      }
    },
    get(name) { return customDefinitions.get(String(name))?.ctor; },
    whenDefined(name) {
      const tag = String(name);
      const definition = customDefinitions.get(tag);
      if (definition) return Promise.resolve(definition.ctor);
      return new Promise((resolve) => {
        if (!definitionWaiters.has(tag)) definitionWaiters.set(tag, []);
        definitionWaiters.get(tag).push(resolve);
      });
    },
    upgrade(root) { if (root && root.__id !== undefined) eachCustomElement(root.__id, () => {}); },
  };

  // IndexedDB is not available on this device. The constructors exist so feature checks and
  // references do not throw; opening a database fails asynchronously, the way a closed one does.
  for (const name of ['IDBDatabase', 'IDBIndex', 'IDBObjectStore', 'IDBTransaction', 'IDBRequest', 'IDBCursor', 'IDBKeyRange']) {
    if (!globalThis[name]) globalThis[name] = class {};
  }
  if (!globalThis.indexedDB) {
    const refuse = () => {
      const req = { result: undefined, error: null, readyState: 'pending', onsuccess: null, onerror: null };
      setTimeout(() => {
        req.readyState = 'done';
        req.error = new Error('IndexedDB is not available on this device');
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }, 0);
      return req;
    };
    globalThis.indexedDB = { open: refuse, deleteDatabase: refuse, cmp: () => 0 };
  }

  // Layout queries used for feature checks.
  const cssWidth = globalThis.__kbCssWidth || 412;
  globalThis.innerWidth = cssWidth;
  globalThis.innerHeight = globalThis.__kbCssHeight || 800;
  globalThis.outerWidth = cssWidth;
  globalThis.devicePixelRatio = globalThis.__kbDevicePixelRatio || 1;
  // Media queries: comma-separated lists (any part may match), "and" between features, "not" and "only",
  // and the features a Kindle page can answer: size, orientation, colour scheme, and pointer/hover.
  const mediaPx = (v) => (/(em|rem)$/.test(v) ? parseFloat(v) * 16 : parseFloat(v));
  const mediaFeature = (f) => {
    const m = /^\s*([a-z-]+)\s*(?::\s*(.+?))?\s*$/.exec(f);
    if (!m) return false;
    const name = m[1];
    const value = m[2] === undefined ? undefined : m[2].toLowerCase();
    const h = globalThis.innerHeight;
    switch (name) {
      case 'min-width': return cssWidth >= mediaPx(value);
      case 'max-width': return cssWidth <= mediaPx(value);
      case 'width': return cssWidth === mediaPx(value);
      case 'min-height': return h >= mediaPx(value);
      case 'max-height': return h <= mediaPx(value);
      case 'height': return h === mediaPx(value);
      case 'orientation': return value === (cssWidth >= h ? 'landscape' : 'portrait');
      case 'prefers-color-scheme': return value === 'light';
      case 'prefers-reduced-motion': return value === 'reduce' ? false : true;
      case 'hover': case 'any-hover': return value === 'none';
      case 'pointer': case 'any-pointer': return value === 'none';
      case 'display-mode': return value === 'browser';
      default: return false;
    }
  };
  const mediaMatches = (q) => q.split(',').some((part) => {
    let s = part.trim().toLowerCase();
    let negate = false;
    if (s.startsWith('not ')) { negate = true; s = s.slice(4).trim(); }
    if (s.startsWith('only ')) s = s.slice(5).trim();
    let ok = true;
    for (const t of s.split(/\s+and\s+/)) {
      const token = t.trim();
      if (!token || token === 'all' || token === 'screen') continue;
      if (token.startsWith('(') && token.endsWith(')')) { if (!mediaFeature(token.slice(1, -1))) { ok = false; break; } continue; }
      ok = false;
      break;
    }
    return negate ? !ok : ok;
  });
  globalThis.matchMedia = (q) => ({ matches: mediaMatches(String(q)), media: String(q), onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  globalThis.getComputedStyle = (el) => new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? '' : undefined) });
  globalThis.Image = class { constructor(w, h) { this.width = w || 0; this.height = h || 0; this.src = ''; this.onload = null; } };

  // History (single document: navigation stays in the browser).
  // pushState and replaceState change the address shown (not the page): the browser takes the new address after the script.
  const applyHistoryUrl = (url, replace, state) => {
    if (url === undefined || url === null) return;
    const abs = resolveUrl(String(url));
    let json = 'null';
    try { json = JSON.stringify(state === undefined ? null : state) || 'null'; } catch (e) { json = 'null'; }
    N.setUrl(abs, replace, json);
    copyLocation(new URLLite(abs));
  };
  globalThis.history = {
    length: 1,
    state: null,
    pushState(st, title, url) { this.state = st; applyHistoryUrl(url, false, st); },
    replaceState(st, title, url) { this.state = st; applyHistoryUrl(url, true, st); },
    back() {}, forward() {}, go() {},
  };

  // Cookies: read/write through the browser's jar on the next request (approximate).
  let cookieStore = '';
  Object.defineProperty(document, 'cookie', {
    get() { return cookieStore; },
    set(v) { const kv = String(v).split(';')[0]; if (kv) cookieStore = (cookieStore ? cookieStore + '; ' : '') + kv; },
  });

  // sessionStorage mirrors localStorage in this single-document browser.
  globalThis.sessionStorage = globalThis.localStorage;

  // ---- entry points used by the host ---------------------------------------
  globalThis.__kb = {
    setLocation: (url) => copyLocation(new URLLite(url)),
    setCurrentScript: (id) => { document.currentScript = id < 0 ? null : wrap(id); },
    flushScripts: () => runPendingScripts(),
    click: (id) => dispatch(id, 'click'),
    event: (id, type) => dispatch(id, String(type)),
    popState: (json) => globalThis.__kbPopState(String(json)),
    deliverResizeObservers: ResizeObserver[deliverResizeObservers],
    checkIntersections,
    // Runs one due timer as its own task, so the host can drain promise jobs before the next one. The
    // callback gets the window as its receiver (not undefined), as in a browser. Returns false when none is due.
    runTimer: () => {
      if (!timers.length) return false;
      timers.sort((a, b) => a.due - b.due || a.id - b.id);
      // Pages are not animated: a timer due later than the load window stays queued, so a carousel or a polling loop
      // cannot use the page's whole budget at load. Zero-delay work (promise-like chains, the page's first render) runs.
      if (timers[0].due > LOAD_WINDOW_MS) return false;
      const t = timers.shift();
      if (t.due > virtualNow) virtualNow = t.due;
      try {
        Reflect.apply(t.fn, globalThis, t.args);
      } catch (e) {
        console.error(e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : String(e));
      }
      // An interval that has runs left and was not cleared is scheduled again, one period later.
      if (t.runs !== undefined && --t.runs > 0 && !cancelled.has(t.id)) {
        t.due += t.every;
        timers.push(t);
      }
      return true;
    },
  };
})();

