#!/usr/bin/env node
/**
 * Codex Highlighter & Notes — Zero-Dependency Local CDP Companion Daemon
 * Persists highlights/notes (`data/notes.json` + `data/Codex笔记汇总.md`)
 * AND custom Hex color palette / style preferences (`data/settings.json`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(PLUGIN_ROOT, 'data');
const RUNTIME_DIR = path.join(PLUGIN_ROOT, '.runtime');
const NOTES_JSON_PATH = path.join(DATA_DIR, 'notes.json');
const SETTINGS_JSON_PATH = path.join(DATA_DIR, 'settings.json');
const NOTES_MD_PATH = path.join(DATA_DIR, 'Codex笔记汇总.md');
const PID_PATH = path.join(RUNTIME_DIR, 'daemon.pid');
const UI_SCRIPT_PATH = path.join(__dirname, 'codex-notes-ui.js');

const CDP_PORT = Number(process.env.CODEX_NOTES_CDP_PORT || 9333);
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;

const LEGACY_HEX = {
  c_slate1: '#C1CBD7',
  c_slate2: '#9CA8B8',
  c_lavender: '#CCCCFF',
  c_sky: '#A8D8FF',
  c_ice: '#D5EDFF',
  yellow: '#F6E26B',
  pink: '#FC7D9F',
  green: '#5AD865',
  blue: '#52AEF7',
  purple: '#BD93F9',
};

const STYLE_LABELS = {
  full: '全覆盖',
  half: '半覆盖',
  underline: '下划线',
  text: '仅文字',
};

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(RUNTIME_DIR, { recursive: true });

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

// Single-instance check
if (fs.existsSync(PID_PATH)) {
  try {
    const oldPid = Number(fs.readFileSync(PID_PATH, 'utf8').trim());
    if (oldPid && oldPid !== process.pid) {
      process.kill(oldPid, 0);
      log(`Daemon already running (PID ${oldPid}), exiting duplicate.`);
      process.exit(0);
    }
  } catch (_) {}
}

fs.writeFileSync(PID_PATH, String(process.pid), 'utf8');

function cleanupPid() {
  try {
    if (fs.existsSync(PID_PATH)) {
      const cur = Number(fs.readFileSync(PID_PATH, 'utf8').trim());
      if (cur === process.pid) fs.unlinkSync(PID_PATH);
    }
  } catch (_) {}
}

process.on('exit', cleanupPid);
process.on('SIGINT', () => {
  cleanupPid();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupPid();
  process.exit(0);
});

function loadItemsFromDisk() {
  try {
    if (!fs.existsSync(NOTES_JSON_PATH)) return [];
    const raw = fs.readFileSync(NOTES_JSON_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    log(`Warning: failed to read notes.json: ${err.message}`);
    return [];
  }
}

function loadPrefsFromDisk() {
  try {
    if (!fs.existsSync(SETTINGS_JSON_PATH)) return null;
    const raw = fs.readFileSync(SETTINGS_JSON_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

let items = loadItemsFromDisk();
let savedPrefs = loadPrefsFromDisk();

function savePrefsToDisk() {
  if (!savedPrefs) return;
  try {
    const tmp = `${SETTINGS_JSON_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(savedPrefs, null, 2), 'utf8');
    fs.renameSync(tmp, SETTINGS_JSON_PATH);
  } catch (err) {
    log(`Error saving settings.json: ${err.message}`);
  }
}

function resolveHexForItem(it) {
  if (savedPrefs && Array.isArray(savedPrefs.palette)) {
    const found = savedPrefs.palette.find((c) => c && c.id === it.color);
    if (found && found.hex) return found.hex;
  }
  if (it.colorHex) return it.colorHex;
  if (LEGACY_HEX[it.color]) return LEGACY_HEX[it.color];
  return it.color || '#CCCCFF';
}

function getCodexDialogSubGroup(it) {
  if (it.paneKind === 'side') {
    const title = String(it.sideTitle || '').replace(/\s+/g, ' ').trim();
    if (title) return { key: `side:${title}`, kind: 'side', heading: `🗨️ 侧边聊天：${title}` };
    return { key: 'side:default', kind: 'side', heading: '🗨️ 侧边聊天' };
  }
  return { key: 'main', kind: 'main', heading: '💬 主对话' };
}

function generateMarkdown(list) {
  const lines = [
    '# Codex 高亮与笔记汇总',
    '',
    `> 自动同步时间：${new Date().toLocaleString('zh-CN')} · 共 ${list.length} 条记录`,
    '',
  ];
  if (!list.length) {
    lines.push('_暂无高亮或笔记记录。在 Codex 中划选文字即可一键高亮或添加批注。_', '');
    return lines.join('\n');
  }

  const grouped = new Map();
  for (const it of list) {
    const title = (it.convTitle || '未命名对话').trim();
    if (!grouped.has(title)) grouped.set(title, []);
    grouped.get(title).push(it);
  }

  for (const [convTitle, arr] of grouped.entries()) {
    lines.push(`## ${convTitle}`, '');
    const subGroups = new Map();
    for (const it of arr) {
      const g = getCodexDialogSubGroup(it);
      if (!subGroups.has(g.key)) subGroups.set(g.key, { ...g, items: [] });
      subGroups.get(g.key).items.push(it);
    }
    const orderedSubs = Array.from(subGroups.values()).sort((a, b) => {
      if (a.kind === 'main' && b.kind !== 'main') return -1;
      if (b.kind === 'main' && a.kind !== 'main') return 1;
      const aMax = Math.max(...a.items.map((x) => x.createdAt || 0));
      const bMax = Math.max(...b.items.map((x) => x.createdAt || 0));
      return bMax - aMax;
    });

    for (const sub of orderedSubs) {
      lines.push(`### ${sub.heading} (${sub.items.length})`, '');
      for (const it of sub.items) {
        const hex = resolveHexForItem(it);
        const stLabel = STYLE_LABELS[it.style] || '高亮';
        const timeStr = it.createdAt ? new Date(it.createdAt).toLocaleString('zh-CN') : '';
        lines.push(`- **[${hex} · ${stLabel}]** ${timeStr}`);
        for (const qLine of String(it.quote || '').split('\n')) {
          lines.push(`  > ${qLine}`);
        }
        if (it.note && String(it.note).trim()) {
          lines.push(`  - 💡 **笔记**：${String(it.note).trim()}`);
        }
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

function saveItemsToDisk() {
  try {
    const tmpJson = `${NOTES_JSON_PATH}.tmp`;
    fs.writeFileSync(tmpJson, JSON.stringify(items, null, 2), 'utf8');
    fs.renameSync(tmpJson, NOTES_JSON_PATH);

    const tmpMd = `${NOTES_MD_PATH}.tmp`;
    fs.writeFileSync(tmpMd, generateMarkdown(items), 'utf8');
    fs.renameSync(tmpMd, NOTES_MD_PATH);
  } catch (err) {
    log(`Error saving notes: ${err.message}`);
  }
}

saveItemsToDisk();

const sessions = new Map();

function shouldAttachTarget(t) {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
  const url = String(t.url || '');
  const title = String(t.title || '');
  if (!url) return false;
  if (url.startsWith('devtools://') || url.startsWith('chrome://') || url.startsWith('chrome-extension://')) {
    return false;
  }
  if (url.startsWith('data:text/html')) return false;
  if (url.includes('graphics-prewarmer.html') || url.includes('alfred')) return false;
  if (title === 'Application networking') return false;
  return true;
}

class CdpPageSession {
  constructor(target) {
    this.target = target;
    this.id = target.id;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.closed = false;
  }

  async connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.target.webSocketDebuggerUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        reject(new Error('CDP WebSocket connect timeout'));
        try { ws.close(); } catch (_) {}
      }, 5000);

      ws.addEventListener('open', async () => {
        clearTimeout(timer);
        try {
          await this.initialize();
          resolve();
        } catch (err) {
          reject(err);
        }
      });

      ws.addEventListener('message', (ev) => {
        this.onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data));
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, p] of this.pending) {
          p.reject(new Error('CDP socket closed'));
        }
        this.pending.clear();
        sessions.delete(this.id);
        log(`Detached from page target ${this.id}`);
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        if (!this.closed) {
          reject(err?.error || new Error('CDP socket error'));
        }
      });
    });
  }

  send(method, params = {}) {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Socket not open'));
    }
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }

    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
      else p.resolve(msg.result);
      return;
    }

    if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__codexNotesSend') {
      this.handleClientPayload(msg.params.payload);
    } else if (msg.method === 'Page.loadEventFired') {
      this.injectAndSync(false).catch(() => {});
    }
  }

  async initialize() {
    const uiCode = fs.readFileSync(UI_SCRIPT_PATH, 'utf8');
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Runtime.addBinding', { name: '__codexNotesSend' });
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: uiCode });
    // Force hot-reload on initial daemon attach so code updates apply live without restarting Codex
    await this.injectAndSync(true);
    log(`Injected Codex Notes UI into target ${this.id} (${this.target.url})`);
  }

  async injectAndSync(forceReload = false) {
    const uiCode = fs.readFileSync(UI_SCRIPT_PATH, 'utf8');
    if (forceReload) {
      await this.send('Runtime.evaluate', {
        expression: uiCode,
        awaitPromise: false,
      });
    } else {
      const check = await this.send('Runtime.evaluate', {
        expression: 'Boolean(window.__CODEX_NOTES_ACTIVE__)',
        returnByValue: true,
      });
      if (!check?.result?.value) {
        await this.send('Runtime.evaluate', {
          expression: uiCode,
          awaitPromise: false,
        });
      }
    }
    await this.pushState();
  }

  async pushState() {
    const payloadJson = JSON.stringify({ type: 'init', items, prefs: savedPrefs });
    await this.send('Runtime.evaluate', {
      expression: `typeof window.__codexNotesReceive === 'function' && window.__codexNotesReceive(${JSON.stringify(payloadJson)})`,
      awaitPromise: false,
    });
  }

  handleClientPayload(rawPayload) {
    let data;
    try {
      data = JSON.parse(rawPayload);
    } catch (_) {
      return;
    }
    const { action, payload, allItems, prefs } = data || {};

    if (action === 'save_prefs' && payload && typeof payload === 'object') {
      savedPrefs = payload;
      savePrefsToDisk();
      saveItemsToDisk();
      broadcastToOthers(this.id);
      return;
    }

    if (prefs && typeof prefs === 'object' && !savedPrefs) {
      savedPrefs = prefs;
      savePrefsToDisk();
    }

    if (action === 'hello') {
      if (Array.isArray(allItems) && allItems.length > 0) {
        let changed = false;
        const map = new Map(items.map((x) => [x.id, x]));
        for (const it of allItems) {
          if (it && it.id && !map.has(it.id)) {
            map.set(it.id, it);
            changed = true;
          }
        }
        if (changed) {
          items = Array.from(map.values()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          saveItemsToDisk();
        }
      }
      this.pushState().catch(() => {});
      return;
    }

    if (action === 'sync_all' && Array.isArray(allItems)) {
      items = allItems;
      if (prefs && typeof prefs === 'object') {
        savedPrefs = prefs;
        savePrefsToDisk();
      }
      saveItemsToDisk();
      broadcastToOthers(this.id);
      return;
    }

    if (action === 'upsert' && payload && payload.id) {
      const idx = items.findIndex((x) => x.id === payload.id);
      if (idx >= 0) items[idx] = payload;
      else items.push(payload);
      if (prefs && typeof prefs === 'object') {
        savedPrefs = prefs;
        savePrefsToDisk();
      }
      saveItemsToDisk();
      broadcastToOthers(this.id);
      return;
    }

    if (action === 'delete' && payload && payload.id) {
      items = items.filter((x) => x.id !== payload.id);
      saveItemsToDisk();
      broadcastToOthers(this.id);
      return;
    }

    if (action === 'export_md') {
      saveItemsToDisk();
    }
  }
}

function broadcastToOthers(excludeId) {
  for (const [id, sess] of sessions.entries()) {
    if (id === excludeId) continue;
    sess.pushState().catch(() => {});
  }
}

let everSawCodex = false;
let consecutiveMisses = 0;

async function pollTargets() {
  try {
    const res = await fetch(`${CDP_BASE}/json/list`, { signal: AbortSignal.timeout(1800) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const targets = await res.json();
    everSawCodex = true;
    consecutiveMisses = 0;

    for (const t of targets) {
      if (!shouldAttachTarget(t)) continue;
      if (sessions.has(t.id)) continue;
      const sess = new CdpPageSession(t);
      sessions.set(t.id, sess);
      sess.connect().catch((err) => {
        sessions.delete(t.id);
        log(`Failed to attach ${t.id}: ${err.message}`);
      });
    }
  } catch (_) {
    consecutiveMisses++;
    if (everSawCodex && consecutiveMisses >= 10) {
      log('Codex CDP port closed; shutting down daemon automatically.');
      cleanupPid();
      process.exit(0);
    }
    if (!everSawCodex && consecutiveMisses >= 45) {
      log('Timed out waiting for Codex CDP port; exiting.');
      cleanupPid();
      process.exit(0);
    }
  }
}

log(`Codex Notes daemon started (PID ${process.pid}), watching ${CDP_BASE}`);
pollTargets();
setInterval(pollTargets, 2000);
