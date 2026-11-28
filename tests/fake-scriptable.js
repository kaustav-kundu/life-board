import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../widget/Life Board.js');

// A fake Scriptable API, to run the built widget script in Node.

export class Node {
  constructor(kind) {
    this.kind = kind;
    this.children = [];
  }
  add(kind, props = {}) {
    const n = Object.assign(new Node(kind), props);
    this.children.push(n);
    return n;
  }
  addText(s) { return this.add('text', { text: s }); }
  addStack() { return this.add('stack'); }
  addSpacer(len) { return this.add('spacer', { len }); }
  addImage(image) { return this.add('image', { image }); }
  layoutHorizontally() { this.dir = 'h'; }
  layoutVertically() { this.dir = 'v'; }
  centerAlignContent() { this.align = 'center'; }
  topAlignContent() { this.align = 'top'; }
  setPadding(...p) { this.padding = p; }
}

export function texts(node) {
  return [node.text, ...node.children.flatMap(texts)].filter((x) => x !== undefined);
}

export async function runScript({ family = 'medium', keychain = {}, routes = () => null, files = {}, inApp = false, answers = [], param = null }) {
  const out = { widget: null, alerts: [] };
  class Request {
    constructor(url) {
      this.url = url;
      this.headers = {};
    }
    async loadString() {
      const r = await routes(this.url, this.headers);
      if (!r) throw new Error('The Internet connection appears to be offline.');
      this.response = { statusCode: r.status };
      return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    }
  }
  class Alert {
    constructor() {
      this.fields = [];
      out.alerts.push(this);
    }
    addTextField(hint, value) { this.fields.push(value); }
    addSecureTextField(hint, value) { this.fields.push(value); }
    addAction() {}
    addDestructiveAction() {}
    addCancelAction() {}
    textFieldValue(i) { return this.fields[i]; }
    // An answer is the index of the button, or { i, typed } to fill the fields first.
    async present() {
      const a = answers.shift();
      if (typeof a === 'number') return a;
      this.fields = a.typed;
      return a.i;
    }
    async presentSheet() { return this.present(); }
  }
  class Color {
    constructor(hex) { this.hex = hex; }
    static dynamic(a, b) { return Object.assign(new Color(a.hex), { dark: b.hex }); }
    static white() { return new Color('#fff'); }
  }
  class Font {
    constructor(name, size) { Object.assign(this, { name, size }); }
    static systemFont(size) { return new Font('system', size); }
    static semiboldSystemFont(size) { return new Font('system-semibold', size); }
    static boldRoundedSystemFont(size) { return new Font('rounded-bold', size); }
  }
  const store = new Map(Object.entries(keychain));
  const ctx = {
    console,
    ListWidget: class extends Node {
      constructor() { super('widget'); }
      async presentSmall() { out.widget = this; }
      async presentMedium() { out.widget = this; }
      async presentLarge() { out.widget = this; }
    },
    Color,
    Font,
    Size: class { constructor(w, h) { Object.assign(this, { w, h }); } },
    SFSymbol: { named: (name) => ({ image: { name } }) },
    Request,
    Alert,
    Keychain: {
      contains: (k) => store.has(k),
      get: (k) => store.get(k),
      set: (k, v) => store.set(k, v),
      remove: (k) => store.delete(k),
    },
    FileManager: {
      local: () => ({
        documentsDirectory: () => '/docs',
        joinPath: (a, b) => `${a}/${b}`,
        fileExists: (p) => p in files,
        readString: (p) => files[p],
        writeString: (p, s) => { files[p] = s; },
      }),
    },
    Script: { setWidget: (w) => { out.widget = w; }, complete: () => {}, name: () => 'Life Board' },
    config: { runsInWidget: !inApp, runsInAccessoryWidget: false, runsInApp: inApp, widgetFamily: inApp ? null : family },
    args: { widgetParameter: param },
  };
  await vm.runInNewContext(`(async () => {\n${fs.readFileSync(SCRIPT, 'utf8')}\n})()`, ctx);
  return { ...out, store, files };
}

