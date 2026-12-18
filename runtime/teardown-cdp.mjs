#!/usr/bin/env node
/**
 * Live Hot-Teardown Utility for One-Click Uninstaller
 * Immediately strips all injected UI, CSS, CSS.highlights, and localStorage keys
 * from any running Codex window without needing a reboot or leaving a single byte behind.
 */
const CDP_PORT = Number(process.env.CODEX_NOTES_CDP_PORT || 9333);
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;

async function teardownTarget(t) {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
  return new Promise((resolve) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch (_) {}
      resolve(false);
    }, 2500);

    ws.addEventListener('open', () => {
      const expr = `(() => {
        let res = 'NO_ACTIVE_INSTANCE';
        if (typeof window.__codexNotesTeardown === 'function') {
          res = window.__codexNotesTeardown(true);
        } else {
          document.getElementById('codex-notes-plugin-root')?.remove();
          document.getElementById('codex-notes-geometry-layer')?.remove();
          document.getElementById('codex-notes-geometry-side')?.remove();
          document.getElementById('codex-notes-plugin-style')?.remove();
          document.getElementById('codex-notes-plugin-dyn-style')?.remove();
        }
        try {
          localStorage.removeItem('__codex_notes_cache_v1__');
          localStorage.removeItem('__codex_notes_ui_prefs_v1__');
        } catch (_) {}
        return res;
      })()`;
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression: expr, returnByValue: true },
        })
      );
    });

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        if (msg.id === 1) {
          clearTimeout(timer);
          try { ws.close(); } catch (_) {}
          resolve(true);
        }
      } catch (_) {}
    });

    ws.addEventListener('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

async function main() {
  try {
    const res = await fetch(`${CDP_BASE}/json/list`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) process.exit(0);
    const targets = await res.json();
    let cleaned = 0;
    for (const t of targets) {
      const ok = await teardownTarget(t);
      if (ok) cleaned++;
    }
    console.log(`Live-cleaned ${cleaned} running Codex window(s).`);
  } catch (_) {
    // Codex not running with CDP port; nothing to live-detach
  }
}

main();
