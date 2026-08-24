// Zero-dependency Chrome DevTools Protocol client (Node 22+: uses global fetch + WebSocket).
// Usage: const { connect } = require('./cdp'); const page = await connect({ urlIncludes: 'annotate' });
// await page.evaluate('1+1') -> 2. page.close() when done (closes the ws, not the tab).
//
// Requires a Chrome instance already running with --remote-debugging-port=9222 (see README.md
// "Live probe (phase 0)" for the launch command). Never launches or closes Chrome itself.
'use strict';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 9222;

async function listTargets(host, port) {
  const res = await fetch(`http://${host}:${port}/json/list`);
  if (!res.ok) throw new Error(`CDP /json/list failed: HTTP ${res.status}`);
  return res.json();
}

function pickTarget(targets, { urlIncludes, targetId } = {}) {
  const pages = targets.filter((t) => t.type === 'page');
  if (targetId) {
    const t = pages.find((t) => t.id === targetId);
    if (!t) throw new Error(`No page target with id ${targetId}`);
    return t;
  }
  if (urlIncludes) {
    const t = pages.find((t) => t.url && t.url.includes(urlIncludes));
    if (!t) {
      const urls = pages.map((t) => t.url).join('\n  ');
      throw new Error(`No page target URL includes "${urlIncludes}". Open pages:\n  ${urls}`);
    }
    return t;
  }
  if (!pages.length) throw new Error('No page targets found — is Chrome open on any tab?');
  return pages[0];
}

// Opens a CDP session against one page target. Returns { evaluate, close, targetInfo }.
async function connect(opts = {}) {
  const host = opts.host || DEFAULT_HOST;
  const port = opts.port || DEFAULT_PORT;
  const targets = await listTargets(host, port);
  const target = pickTarget(targets, opts);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (e) => reject(new Error('CDP websocket error: ' + e.message)), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  // Read-only by convention: callers should only ever pass expressions that inspect state
  // (see tools/probe_labels.js). Nothing here prevents a write — the caller carries that
  // responsibility, same as pasting into DevTools by hand.
  async function evaluate(expression, opts = {}) {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      includeCommandLineAPI: !!opts.includeCommandLineAPI,
    });
    if (result.exceptionDetails) {
      const d = result.exceptionDetails;
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text;
      throw new Error('Page threw: ' + msg);
    }
    return result.result.value;
  }

  function close() {
    ws.close();
  }

  // Read-only source access via the Debugger domain: enables it (no breakpoints ever set),
  // collects every already-parsed script's {scriptId, url} from the replayed scriptParsed
  // events, and exposes a way to fetch and grep their text. Never pauses execution.
  const scripts = [];
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.method === 'Debugger.scriptParsed') {
      scripts.push({ scriptId: msg.params.scriptId, url: msg.params.url });
    }
  });

  async function enableDebugger() {
    await send('Debugger.enable');
    // Give the replayed scriptParsed events a moment to arrive.
    await new Promise((r) => setTimeout(r, 500));
  }

  async function getScriptSource(scriptId) {
    const result = await send('Debugger.getScriptSource', { scriptId });
    return result.scriptSource;
  }

  // Greps every parsed script's source for `needle`, returning {url, matches:[{index, context}]}
  // for scripts that contain it. Read-only: fetches text only, never sets a breakpoint.
  async function findInScripts(needle, contextChars = 400) {
    const hits = [];
    for (const s of scripts) {
      if (!s.url || s.url.startsWith('chrome-extension://')) continue;
      let src;
      try { src = await getScriptSource(s.scriptId); } catch { continue; }
      let idx = src.indexOf(needle);
      if (idx === -1) continue;
      const matches = [];
      while (idx !== -1) {
        matches.push(src.slice(Math.max(0, idx - contextChars), idx + needle.length + contextChars));
        idx = src.indexOf(needle, idx + needle.length);
      }
      hits.push({ url: s.url, scriptId: s.scriptId, matchCount: matches.length, matches });
    }
    return hits;
  }

  return { evaluate, close, targetInfo: target, enableDebugger, getScriptSource, findInScripts };
}

module.exports = { connect, listTargets, pickTarget };
