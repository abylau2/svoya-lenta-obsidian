import { App, Notice, Plugin, PluginSettingTab, Setting, TFile, TFolder, normalizePath, requestUrl } from 'obsidian';

/* ---------- Типы ---------- */

type Status = 'later' | 'watching' | 'done' | 'dropped' | null;

interface RemoteNote {
  videoId: string;
  title: string;
  channelId: string;
  channelTitle: string;
  category: string;
  categoryLabel?: string;
  publishedAt: number;
  durationSec: number;
  status: Status;
  rating: number;
  body: string;
  hasBody: boolean;
  watchedAt: number;
  updatedAt: number;
}

interface Settings {
  siteUrl: string;
  token: string;
  folder: string;
  intervalMin: number;
  exportAll: boolean;
}

interface Meta {
  title: string;
  channel: string;
  status: Status;
  rating: number;
  watchedAt: number;
  updatedAt: number;
}

interface State {
  lastPull: number; // серверное время последней выгрузки
  paths: Record<string, string>; // videoId -> путь файла
  synced: Record<string, number>; // путь -> mtime файла на момент синхронизации
  seen: Record<string, number>; // videoId -> версия (updatedAt) с сайта, которую мы видели
  meta: Record<string, Meta>; // для файла «Журнал»
}

const DEFAULT_SETTINGS: Settings = { siteUrl: '', token: '', folder: 'YouTube', intervalMin: 10, exportAll: false };
const EMPTY_STATE: State = { lastPull: 0, paths: {}, synced: {}, seen: {}, meta: {} };
const LOG_NAME = 'Журнал.md';
const STATUS_TEXT: Record<string, string> = { later: 'Смотреть позже', watching: 'Смотрю', done: 'Досмотрел', dropped: 'Бросил' };

/* ---------- Markdown ---------- */

const q = (s: string) => JSON.stringify(s ?? '');
const day = (ms: number) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
const safe = (s: string, max = 80) =>
  (s || 'Без названия')
    .replace(/[\\/:*?"<>|#^[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim() || 'Без названия';
const tag = (s: string) => s.replace(/[,]/g, '').trim().replace(/\s+/g, '-');

export function render(n: RemoteNote): string {
  const fm = [
    '---',
    `video_id: ${n.videoId}`,
    `title: ${q(n.title)}`,
    `channel: ${q(n.channelTitle)}`,
    `url: https://youtu.be/${n.videoId}`,
    `published: ${day(n.publishedAt)}`,
    `status: ${n.status ?? ''}`,
    `rating: ${n.rating || 0}`,
    `watched: ${day(n.watchedAt)}`,
    'tags:',
    '  - youtube',
  ];
  if (n.categoryLabel) fm.push(`  - ${q(tag(n.categoryLabel))}`);
  fm.push('---', '', '');
  return fm.join('\n') + (n.body ?? '');
}

export function parse(text: string): { fm: Record<string, string>; body: string } {
  const fm: Record<string, string> = {};
  const t = text.replace(/^﻿/, '');
  if (!t.startsWith('---\n') && !t.startsWith('---\r\n')) return { fm, body: t };
  const end = t.indexOf('\n---', 3);
  if (end === -1) return { fm, body: t };
  for (const line of t.slice(4, end).split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        v = v.replace(/^"|"$/g, '');
      }
    } else if (v.startsWith("'")) v = v.replace(/^'|'$/g, '');
    fm[m[1]] = v;
  }
  let rest = t.slice(end + 4);
  rest = rest.replace(/^\r?\n/, ''); // перевод строки после закрывающих ---
  rest = rest.replace(/^\r?\n/, ''); // пустая строка, которую добавляет render
  return { fm, body: rest };
}

/* ---------- Плагин ---------- */

export default class SvoyaLentaPlugin extends Plugin {
  settings: Settings = { ...DEFAULT_SETTINGS };
  state: State = structuredClone(EMPTY_STATE);
  private running = false;
  private timer: number | null = null;
  private debounce: number | null = null;

  async onload() {
    const data = (await this.loadData()) ?? {};
    this.settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
    this.state = { ...structuredClone(EMPTY_STATE), ...(data.state ?? {}) };

    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon('refresh-cw', 'Своя лента: синхронизировать', () => this.sync(true));
    this.addCommand({ id: 'sync', name: 'Синхронизировать заметки', callback: () => this.sync(true) });

    // Правки в папке отправляем через несколько секунд после последнего изменения
    this.registerEvent(
      this.app.vault.on('modify', (f) => {
        if (f instanceof TFile && this.inFolder(f.path) && !this.running) this.schedule(8000);
      }),
    );
    this.registerEvent(
      this.app.vault.on('rename', (f, oldPath) => {
        if (!(f instanceof TFile)) return;
        for (const [id, p] of Object.entries(this.state.paths)) if (p === oldPath) this.state.paths[id] = f.path;
        if (this.state.synced[oldPath] !== undefined) {
          this.state.synced[f.path] = this.state.synced[oldPath];
          delete this.state.synced[oldPath];
        }
        this.persist();
      }),
    );

    this.app.workspace.onLayoutReady(() => this.schedule(3000));
    this.restartTimer();
  }

  onunload() {
    if (this.timer) window.clearInterval(this.timer);
    if (this.debounce) window.clearTimeout(this.debounce);
  }

  restartTimer() {
    if (this.timer) window.clearInterval(this.timer);
    const min = Math.max(1, this.settings.intervalMin || 10);
    this.timer = window.setInterval(() => this.sync(false), min * 60_000);
    this.registerInterval(this.timer);
  }

  schedule(ms: number) {
    if (this.debounce) window.clearTimeout(this.debounce);
    this.debounce = window.setTimeout(() => this.sync(false), ms);
  }

  async persist() {
    await this.saveData({ settings: this.settings, state: this.state });
  }

  get folder() {
    return normalizePath(this.settings.folder || 'YouTube');
  }
  get logPath() {
    return normalizePath(`${this.folder}/${LOG_NAME}`);
  }
  inFolder(path: string) {
    return path.startsWith(this.folder + '/') && path !== this.logPath;
  }

  private async api(method: 'GET' | 'PUT', path: string, body?: unknown) {
    const base = this.settings.siteUrl.trim().replace(/\/+$/, '');
    const res = await requestUrl({
      url: base + path,
      method,
      headers: { Authorization: `Bearer ${this.settings.token.trim()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      throw: false,
    });
    let json: any = null;
    try {
      json = res.json;
    } catch {
      /* не JSON */
    }
    if (res.status === 401) throw new Error('неверный ключ (NOTES_TOKEN)');
    if (res.status >= 500) throw new Error(json?.error ?? `ошибка сайта ${res.status}`);
    if (res.status === 404) throw new Error('сайт не найден: проверьте адрес');
    return { status: res.status, json };
  }

  async sync(manual: boolean) {
    if (this.running) return;
    if (!this.settings.siteUrl || !this.settings.token) {
      if (manual) new Notice('Своя лента: укажите адрес сайта и ключ в настройках плагина');
      return;
    }
    this.running = true;
    try {
      const up = await this.push();
      const down = await this.pull();
      await this.writeLog();
      await this.persist();
      if (manual || up || down) new Notice(`Своя лента: отправлено ${up}, получено ${down}`);
    } catch (e: any) {
      new Notice(`Своя лента: ${e?.message ?? e}`);
    } finally {
      this.running = false;
    }
  }

  /** Отправляет на сайт файлы, изменённые в Obsidian после последней синхронизации. */
  private async push(): Promise<number> {
    let sent = 0;
    const files = this.app.vault.getMarkdownFiles().filter((f) => this.inFolder(f.path));
    for (const f of files) {
      const known = this.state.synced[f.path] ?? 0;
      if (f.stat.mtime <= known + 500) continue;
      const { fm, body } = parse(await this.app.vault.read(f));
      const id = fm.video_id;
      if (!/^[\w-]{11}$/.test(id ?? '')) continue;
      const { status, json } = await this.api('PUT', `/api/notes/${id}`, {
        body,
        status: fm.status || null,
        rating: Number(fm.rating) || 0,
        base: this.state.seen[id] ?? 0,
        mtime: f.stat.mtime,
        title: fm.title,
        channel: fm.channel,
      });
      if ((status === 200 || status === 409) && json?.note) {
        this.state.paths[id] = f.path;
        this.remember(json.note);
        if (status === 409) {
          await this.writeNote(json.note); // на сайте правка новее
        } else {
          this.state.synced[f.path] = f.stat.mtime;
          sent++;
        }
      }
    }
    return sent;
  }

  /** Забирает с сайта записи, изменённые после прошлой синхронизации. */
  private async pull(): Promise<number> {
    let got = 0;
    let since = this.state.lastPull;
    for (let guard = 0; guard < 20; guard++) {
      const { json } = await this.api('GET', `/api/notes?since=${since}`);
      const notes: RemoteNote[] = json?.notes ?? [];
      for (const n of notes) {
        const sameVersion = this.state.seen[n.videoId] === n.updatedAt;
        this.remember(n);
        if (sameVersion) continue; // это наша же правка вернулась обратно
        const wanted = this.settings.exportAll || n.hasBody || n.status === 'later' || n.rating > 0 || this.state.paths[n.videoId];
        if (!wanted) continue;
        const path = this.state.paths[n.videoId];
        const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
        if (file instanceof TFile) {
          const localDirty = file.stat.mtime > (this.state.synced[file.path] ?? 0) + 500;
          if (localDirty && file.stat.mtime > n.updatedAt) continue; // локальная правка свежее — уйдёт при следующей отправке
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

  private remember(n: RemoteNote) {
    this.state.seen[n.videoId] = n.updatedAt;
    this.state.meta[n.videoId] = {
      title: n.title,
      channel: n.channelTitle,
      status: n.status,
      rating: n.rating,
      watchedAt: n.watchedAt,
      updatedAt: n.updatedAt,
    };
  }

  private async ensureFolder(path: string) {
    const parts = path.split('/').slice(0, -1);
    let cur = '';
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      const existing = this.app.vault.getAbstractFileByPath(cur);
      if (!existing) await this.app.vault.createFolder(cur);
      else if (!(existing instanceof TFolder)) throw new Error(`«${cur}» — это файл, а нужна папка`);
    }
  }

  private async writeNote(n: RemoteNote) {
    let path = this.state.paths[n.videoId];
    let file = path ? this.app.vault.getAbstractFileByPath(path) : null;
    if (!(file instanceof TFile)) {
      path = normalizePath(`${this.folder}/${safe(n.channelTitle, 60)}/${day(n.publishedAt) || day(Date.now())} ${safe(n.title)}.md`);
      file = this.app.vault.getAbstractFileByPath(path);
    }
    const content = render(n);
    if (file instanceof TFile) {
      if ((await this.app.vault.read(file)) !== content) await this.app.vault.modify(file, content);
    } else {
      await this.ensureFolder(path);
      file = await this.app.vault.create(path, content);
    }
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) this.state.synced[path] = f.stat.mtime;
    this.state.paths[n.videoId] = path;
  }

  /** Файл «Журнал.md»: всё просмотренное списком, обновляется сам. */
  private async writeLog() {
    const entries = Object.entries(this.state.meta);
    if (!entries.length) return;
    const link = (id: string, m: Meta) => {
      const p = this.state.paths[id];
      const title = (m.title || id).replace(/[[\]|]/g, ' ');
      return p && this.app.vault.getAbstractFileByPath(p) ? `[[${p.replace(/\.md$/, '')}|${title}]]` : `[${title}](https://youtu.be/${id})`;
    };
    const lines = ['# Журнал просмотров', '', '_Файл обновляется плагином «Своя лента». Правки здесь не сохраняются: пишите в заметках к видео._', ''];
    for (const status of ['later', 'watching', 'done', 'dropped'] as const) {
      const list = entries.filter(([, m]) => m.status === status).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)).slice(0, 300);
      if (!list.length) continue;
      lines.push(`## ${STATUS_TEXT[status]} · ${list.length}`, '');
      for (const [id, m] of list) {
        const stars = m.rating ? ` ${'★'.repeat(m.rating)}` : '';
        lines.push(`- ${day(m.watchedAt || m.updatedAt)} · ${link(id, m)} — ${m.channel}${stars}`);
      }
      lines.push('');
    }
    const content = lines.join('\n');
    const existing = this.app.vault.getAbstractFileByPath(this.logPath);
    if (existing instanceof TFile) {
      if ((await this.app.vault.read(existing)) !== content) await this.app.vault.modify(existing, content);
    } else {
      await this.ensureFolder(this.logPath);
      await this.app.vault.create(this.logPath, content);
    }
  }
}

/* ---------- Настройки ---------- */

class SettingsTab extends PluginSettingTab {
  constructor(app: App, private plugin: SvoyaLentaPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();
    containerEl.createEl('p', { text: 'Заметки к видео с вашего сайта «Своя лента» появляются здесь, а правки отсюда уходят обратно на сайт.' });

    new Setting(containerEl)
      .setName('Адрес сайта')
      .setDesc('Например, https://svoya-lenta.vercel.app')
      .addText((t) =>
        t.setPlaceholder('https://…').setValue(p.settings.siteUrl).onChange(async (v) => {
          p.settings.siteUrl = v.trim();
          await p.persist();
        }),
      );

    new Setting(containerEl)
      .setName('Ключ')
      .setDesc('Значение NOTES_TOKEN из настроек сайта на Vercel')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setValue(p.settings.token).onChange(async (v) => {
          p.settings.token = v.trim();
          await p.persist();
        });
      });

    new Setting(containerEl)
      .setName('Папка')
      .setDesc('Куда складывать заметки в хранилище')
      .addText((t) =>
        t.setValue(p.settings.folder).onChange(async (v) => {
          p.settings.folder = v.trim() || 'YouTube';
          await p.persist();
        }),
      );

    new Setting(containerEl)
      .setName('Каждые, минут')
      .setDesc('Как часто синхронизировать, пока Obsidian открыт')
      .addText((t) =>
        t.setValue(String(p.settings.intervalMin)).onChange(async (v) => {
          p.settings.intervalMin = Math.max(1, Number(v) || 10);
          await p.persist();
          p.restartTimer();
        }),
      );

    new Setting(containerEl)
      .setName('Файл на каждое видео')
      .setDesc('Выключено: файлы только для видео с заметкой, оценкой или «смотреть позже». Всё просмотренное в любом случае попадает в «Журнал.md».')
      .addToggle((t) =>
        t.setValue(p.settings.exportAll).onChange(async (v) => {
          p.settings.exportAll = v;
          await p.persist();
        }),
      );

    new Setting(containerEl)
      .setName('Синхронизировать сейчас')
      .addButton((b) => b.setButtonText('Синхронизировать').setCta().onClick(() => p.sync(true)))
      .addButton((b) =>
        b.setButtonText('Загрузить всё заново').onClick(async () => {
          p.state.lastPull = 0;
          p.state.seen = {};
          await p.persist();
          await p.sync(true);
        }),
      );
  }
}
