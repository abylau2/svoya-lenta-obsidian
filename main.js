"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// main.ts
var main_exports = {};
__export(main_exports, {
  default: () => SvoyaLentaPlugin,
  parse: () => parse,
  render: () => render
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");
var DEFAULT_SETTINGS = { siteUrl: "", token: "", folder: "YouTube", intervalMin: 10, exportAll: false };
var EMPTY_STATE = { lastPull: 0, paths: {}, synced: {}, seen: {}, meta: {} };
var LOG_NAME = "\u0416\u0443\u0440\u043D\u0430\u043B.md";
var STATUS_TEXT = { later: "\u0421\u043C\u043E\u0442\u0440\u0435\u0442\u044C \u043F\u043E\u0437\u0436\u0435", watching: "\u0421\u043C\u043E\u0442\u0440\u044E", done: "\u0414\u043E\u0441\u043C\u043E\u0442\u0440\u0435\u043B", dropped: "\u0411\u0440\u043E\u0441\u0438\u043B" };
var q = (s) => JSON.stringify(s ?? "");
var day = (ms) => ms ? new Date(ms).toISOString().slice(0, 10) : "";
var safe = (s, max = 80) => (s || "\u0411\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F").replace(/[\\/:*?"<>|#^[\]{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim() || "\u0411\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F";
var tag = (s) => s.replace(/[,]/g, "").trim().replace(/\s+/g, "-");
function render(n) {
  const fm = [
    "---",
    `video_id: ${n.videoId}`,
    `title: ${q(n.title)}`,
    `channel: ${q(n.channelTitle)}`,
    `url: https://youtu.be/${n.videoId}`,
    `published: ${day(n.publishedAt)}`,
    `status: ${n.status ?? ""}`,
    `rating: ${n.rating || 0}`,
    `watched: ${day(n.watchedAt)}`,
    "tags:",
    "  - youtube"
  ];
  if (n.categoryLabel) fm.push(`  - ${q(tag(n.categoryLabel))}`);
  fm.push("---", "", "");
  return fm.join("\n") + (n.body ?? "");
}
function parse(text) {
  const fm = {};
  const t = text.replace(/^﻿/, "");
  if (!t.startsWith("---\n") && !t.startsWith("---\r\n")) return { fm, body: t };
  const end = t.indexOf("\n---", 3);
  if (end === -1) return { fm, body: t };
  for (const line of t.slice(4, end).split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        v = v.replace(/^"|"$/g, "");
      }
    } else if (v.startsWith("'")) v = v.replace(/^'|'$/g, "");
    fm[m[1]] = v;
  }
  let rest = t.slice(end + 4);
  rest = rest.replace(/^\r?\n/, "");
  rest = rest.replace(/^\r?\n/, "");
  return { fm, body: rest };
}
var SvoyaLentaPlugin = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.settings = { ...DEFAULT_SETTINGS };
    this.state = structuredClone(EMPTY_STATE);
    this.running = false;
    this.timer = null;
    this.debounce = null;
  }
  async onload() {
    const data = await this.loadData() ?? {};
    this.settings = { ...DEFAULT_SETTINGS, ...data.settings ?? {} };
    this.state = { ...structuredClone(EMPTY_STATE), ...data.state ?? {} };
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon("refresh-cw", "\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430: \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C", () => this.sync(true));
    this.addCommand({ id: "sync", name: "\u0421\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0437\u0430\u043C\u0435\u0442\u043A\u0438", callback: () => this.sync(true) });
    this.registerEvent(
      this.app.vault.on("modify", (f) => {
        if (f instanceof import_obsidian.TFile && this.inFolder(f.path) && !this.running) this.schedule(8e3);
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (f, oldPath) => {
        if (!(f instanceof import_obsidian.TFile)) return;
        for (const [id, p] of Object.entries(this.state.paths)) if (p === oldPath) this.state.paths[id] = f.path;
        if (this.state.synced[oldPath] !== void 0) {
          this.state.synced[f.path] = this.state.synced[oldPath];
          delete this.state.synced[oldPath];
        }
        this.persist();
      })
    );
    this.app.workspace.onLayoutReady(() => this.schedule(3e3));
    this.restartTimer();
  }
  onunload() {
    if (this.timer) window.clearInterval(this.timer);
    if (this.debounce) window.clearTimeout(this.debounce);
  }
  restartTimer() {
    if (this.timer) window.clearInterval(this.timer);
    const min = Math.max(1, this.settings.intervalMin || 10);
    this.timer = window.setInterval(() => this.sync(false), min * 6e4);
    this.registerInterval(this.timer);
  }
  schedule(ms) {
    if (this.debounce) window.clearTimeout(this.debounce);
    this.debounce = window.setTimeout(() => this.sync(false), ms);
  }
  async persist() {
    await this.saveData({ settings: this.settings, state: this.state });
  }
  get folder() {
    return (0, import_obsidian.normalizePath)(this.settings.folder || "YouTube");
  }
  get logPath() {
    return (0, import_obsidian.normalizePath)(`${this.folder}/${LOG_NAME}`);
  }
  inFolder(path) {
    return path.startsWith(this.folder + "/") && path !== this.logPath;
  }
  async api(method, path, body) {
    const base = this.settings.siteUrl.trim().replace(/\/+$/, "");
    const res = await (0, import_obsidian.requestUrl)({
      url: base + path,
      method,
      headers: { Authorization: `Bearer ${this.settings.token.trim()}`, "Content-Type": "application/json" },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      throw: false
    });
    let json = null;
    try {
      json = res.json;
    } catch {
    }
    if (res.status === 401) throw new Error("\u043D\u0435\u0432\u0435\u0440\u043D\u044B\u0439 \u043A\u043B\u044E\u0447 (NOTES_TOKEN)");
    if (res.status >= 500) throw new Error(json?.error ?? `\u043E\u0448\u0438\u0431\u043A\u0430 \u0441\u0430\u0439\u0442\u0430 ${res.status}`);
    if (res.status === 404) throw new Error("\u0441\u0430\u0439\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D: \u043F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0430\u0434\u0440\u0435\u0441");
    return { status: res.status, json };
  }
  async sync(manual) {
    if (this.running) return;
    if (!this.settings.siteUrl || !this.settings.token) {
      if (manual) new import_obsidian.Notice("\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430: \u0443\u043A\u0430\u0436\u0438\u0442\u0435 \u0430\u0434\u0440\u0435\u0441 \u0441\u0430\u0439\u0442\u0430 \u0438 \u043A\u043B\u044E\u0447 \u0432 \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430\u0445 \u043F\u043B\u0430\u0433\u0438\u043D\u0430");
      return;
    }
    this.running = true;
    try {
      const up = await this.push();
      const down = await this.pull();
      await this.writeLog();
      await this.persist();
      if (manual || up || down) new import_obsidian.Notice(`\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430: \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E ${up}, \u043F\u043E\u043B\u0443\u0447\u0435\u043D\u043E ${down}`);
    } catch (e) {
      new import_obsidian.Notice(`\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430: ${e?.message ?? e}`);
    } finally {
      this.running = false;
    }
  }
  /** Отправляет на сайт файлы, изменённые в Obsidian после последней синхронизации. */
  async push() {
    let sent = 0;
    const files = this.app.vault.getMarkdownFiles().filter((f) => this.inFolder(f.path));
    for (const f of files) {
      const known = this.state.synced[f.path] ?? 0;
      if (f.stat.mtime <= known + 500) continue;
      const { fm, body } = parse(await this.app.vault.read(f));
      const id = fm.video_id;
      if (!/^[\w-]{11}$/.test(id ?? "")) continue;
      const { status, json } = await this.api("PUT", `/api/notes/${id}`, {
        body,
        status: fm.status || null,
        rating: Number(fm.rating) || 0,
        base: this.state.seen[id] ?? 0,
        mtime: f.stat.mtime,
        title: fm.title,
        channel: fm.channel
      });
      if ((status === 200 || status === 409) && json?.note) {
        this.state.paths[id] = f.path;
        this.remember(json.note);
        if (status === 409) {
          await this.writeNote(json.note);
        } else {
          this.state.synced[f.path] = f.stat.mtime;
          sent++;
        }
      }
    }
    return sent;
  }
  /** Забирает с сайта записи, изменённые после прошлой синхронизации. */
  async pull() {
    let got = 0;
    let since = this.state.lastPull;
    for (let guard = 0; guard < 20; guard++) {
      const { json } = await this.api("GET", `/api/notes?since=${since}`);
      const notes = json?.notes ?? [];
      for (const n of notes) {
        const sameVersion = this.state.seen[n.videoId] === n.updatedAt;
        this.remember(n);
        if (sameVersion) continue;
        const wanted = this.settings.exportAll || n.hasBody || n.status === "later" || n.rating > 0 || this.state.paths[n.videoId];
        if (!wanted) continue;
        const path = this.state.paths[n.videoId];
        const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
        if (file instanceof import_obsidian.TFile) {
          const localDirty = file.stat.mtime > (this.state.synced[file.path] ?? 0) + 500;
          if (localDirty && file.stat.mtime > n.updatedAt) continue;
        }
        await this.writeNote(n);
        got++;
      }
      since = json?.more && notes.length ? notes[notes.length - 1].updatedAt : json?.now ?? since;
      if (!json?.more) break;
    }
    this.state.lastPull = since;
    return got;
  }
  remember(n) {
    this.state.seen[n.videoId] = n.updatedAt;
    this.state.meta[n.videoId] = {
      title: n.title,
      channel: n.channelTitle,
      status: n.status,
      rating: n.rating,
      watchedAt: n.watchedAt,
      updatedAt: n.updatedAt
    };
  }
  async ensureFolder(path) {
    const parts = path.split("/").slice(0, -1);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      const existing = this.app.vault.getAbstractFileByPath(cur);
      if (!existing) await this.app.vault.createFolder(cur);
      else if (!(existing instanceof import_obsidian.TFolder)) throw new Error(`\xAB${cur}\xBB \u2014 \u044D\u0442\u043E \u0444\u0430\u0439\u043B, \u0430 \u043D\u0443\u0436\u043D\u0430 \u043F\u0430\u043F\u043A\u0430`);
    }
  }
  async writeNote(n) {
    let path = this.state.paths[n.videoId];
    let file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    if (!(file instanceof import_obsidian.TFile)) {
      path = (0, import_obsidian.normalizePath)(`${this.folder}/${safe(n.channelTitle, 60)}/${day(n.publishedAt) || day(Date.now())} ${safe(n.title)}.md`);
      file = this.app.vault.getAbstractFileByPath(path);
    }
    const content = render(n);
    if (file instanceof import_obsidian.TFile) {
      if (await this.app.vault.read(file) !== content) await this.app.vault.modify(file, content);
    } else {
      await this.ensureFolder(path);
      file = await this.app.vault.create(path, content);
    }
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof import_obsidian.TFile) this.state.synced[path] = f.stat.mtime;
    this.state.paths[n.videoId] = path;
  }
  /** Файл «Журнал.md»: всё просмотренное списком, обновляется сам. */
  async writeLog() {
    const entries = Object.entries(this.state.meta);
    if (!entries.length) return;
    const link = (id, m) => {
      const p = this.state.paths[id];
      const title = (m.title || id).replace(/[[\]|]/g, " ");
      return p && this.app.vault.getAbstractFileByPath(p) ? `[[${p.replace(/\.md$/, "")}|${title}]]` : `[${title}](https://youtu.be/${id})`;
    };
    const lines = ["# \u0416\u0443\u0440\u043D\u0430\u043B \u043F\u0440\u043E\u0441\u043C\u043E\u0442\u0440\u043E\u0432", "", "_\u0424\u0430\u0439\u043B \u043E\u0431\u043D\u043E\u0432\u043B\u044F\u0435\u0442\u0441\u044F \u043F\u043B\u0430\u0433\u0438\u043D\u043E\u043C \xAB\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430\xBB. \u041F\u0440\u0430\u0432\u043A\u0438 \u0437\u0434\u0435\u0441\u044C \u043D\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u044F\u044E\u0442\u0441\u044F: \u043F\u0438\u0448\u0438\u0442\u0435 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0430\u0445 \u043A \u0432\u0438\u0434\u0435\u043E._", ""];
    for (const status of ["later", "watching", "done", "dropped"]) {
      const list = entries.filter(([, m]) => m.status === status).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)).slice(0, 300);
      if (!list.length) continue;
      lines.push(`## ${STATUS_TEXT[status]} \xB7 ${list.length}`, "");
      for (const [id, m] of list) {
        const stars = m.rating ? ` ${"\u2605".repeat(m.rating)}` : "";
        lines.push(`- ${day(m.watchedAt || m.updatedAt)} \xB7 ${link(id, m)} \u2014 ${m.channel}${stars}`);
      }
      lines.push("");
    }
    const content = lines.join("\n");
    const existing = this.app.vault.getAbstractFileByPath(this.logPath);
    if (existing instanceof import_obsidian.TFile) {
      if (await this.app.vault.read(existing) !== content) await this.app.vault.modify(existing, content);
    } else {
      await this.ensureFolder(this.logPath);
      await this.app.vault.create(this.logPath, content);
    }
  }
};
var SettingsTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();
    containerEl.createEl("p", { text: "\u0417\u0430\u043C\u0435\u0442\u043A\u0438 \u043A \u0432\u0438\u0434\u0435\u043E \u0441 \u0432\u0430\u0448\u0435\u0433\u043E \u0441\u0430\u0439\u0442\u0430 \xAB\u0421\u0432\u043E\u044F \u043B\u0435\u043D\u0442\u0430\xBB \u043F\u043E\u044F\u0432\u043B\u044F\u044E\u0442\u0441\u044F \u0437\u0434\u0435\u0441\u044C, \u0430 \u043F\u0440\u0430\u0432\u043A\u0438 \u043E\u0442\u0441\u044E\u0434\u0430 \u0443\u0445\u043E\u0434\u044F\u0442 \u043E\u0431\u0440\u0430\u0442\u043D\u043E \u043D\u0430 \u0441\u0430\u0439\u0442." });
    new import_obsidian.Setting(containerEl).setName("\u0410\u0434\u0440\u0435\u0441 \u0441\u0430\u0439\u0442\u0430").setDesc("\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440, https://svoya-lenta.vercel.app").addText(
      (t) => t.setPlaceholder("https://\u2026").setValue(p.settings.siteUrl).onChange(async (v) => {
        p.settings.siteUrl = v.trim();
        await p.persist();
      })
    );
    new import_obsidian.Setting(containerEl).setName("\u041A\u043B\u044E\u0447").setDesc("\u0417\u043D\u0430\u0447\u0435\u043D\u0438\u0435 NOTES_TOKEN \u0438\u0437 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043A \u0441\u0430\u0439\u0442\u0430 \u043D\u0430 Vercel").addText((t) => {
      t.inputEl.type = "password";
      t.setValue(p.settings.token).onChange(async (v) => {
        p.settings.token = v.trim();
        await p.persist();
      });
    });
    new import_obsidian.Setting(containerEl).setName("\u041F\u0430\u043F\u043A\u0430").setDesc("\u041A\u0443\u0434\u0430 \u0441\u043A\u043B\u0430\u0434\u044B\u0432\u0430\u0442\u044C \u0437\u0430\u043C\u0435\u0442\u043A\u0438 \u0432 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435").addText(
      (t) => t.setValue(p.settings.folder).onChange(async (v) => {
        p.settings.folder = v.trim() || "YouTube";
        await p.persist();
      })
    );
    new import_obsidian.Setting(containerEl).setName("\u041A\u0430\u0436\u0434\u044B\u0435, \u043C\u0438\u043D\u0443\u0442").setDesc("\u041A\u0430\u043A \u0447\u0430\u0441\u0442\u043E \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C, \u043F\u043E\u043A\u0430 Obsidian \u043E\u0442\u043A\u0440\u044B\u0442").addText(
      (t) => t.setValue(String(p.settings.intervalMin)).onChange(async (v) => {
        p.settings.intervalMin = Math.max(1, Number(v) || 10);
        await p.persist();
        p.restartTimer();
      })
    );
    new import_obsidian.Setting(containerEl).setName("\u0424\u0430\u0439\u043B \u043D\u0430 \u043A\u0430\u0436\u0434\u043E\u0435 \u0432\u0438\u0434\u0435\u043E").setDesc("\u0412\u044B\u043A\u043B\u044E\u0447\u0435\u043D\u043E: \u0444\u0430\u0439\u043B\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u0434\u043B\u044F \u0432\u0438\u0434\u0435\u043E \u0441 \u0437\u0430\u043C\u0435\u0442\u043A\u043E\u0439, \u043E\u0446\u0435\u043D\u043A\u043E\u0439 \u0438\u043B\u0438 \xAB\u0441\u043C\u043E\u0442\u0440\u0435\u0442\u044C \u043F\u043E\u0437\u0436\u0435\xBB. \u0412\u0441\u0451 \u043F\u0440\u043E\u0441\u043C\u043E\u0442\u0440\u0435\u043D\u043D\u043E\u0435 \u0432 \u043B\u044E\u0431\u043E\u043C \u0441\u043B\u0443\u0447\u0430\u0435 \u043F\u043E\u043F\u0430\u0434\u0430\u0435\u0442 \u0432 \xAB\u0416\u0443\u0440\u043D\u0430\u043B.md\xBB.").addToggle(
      (t) => t.setValue(p.settings.exportAll).onChange(async (v) => {
        p.settings.exportAll = v;
        await p.persist();
      })
    );
    new import_obsidian.Setting(containerEl).setName("\u0421\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0441\u0435\u0439\u0447\u0430\u0441").addButton((b) => b.setButtonText("\u0421\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0438\u0440\u043E\u0432\u0430\u0442\u044C").setCta().onClick(() => p.sync(true))).addButton(
      (b) => b.setButtonText("\u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044C \u0432\u0441\u0451 \u0437\u0430\u043D\u043E\u0432\u043E").onClick(async () => {
        p.state.lastPull = 0;
        p.state.seen = {};
        await p.persist();
        await p.sync(true);
      })
    );
  }
};
