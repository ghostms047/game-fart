import type { BackgroundToPopup, ExtensionState } from './messages.js';

let state: ExtensionState | null = null;
let busy = false;
let showResources = false;

const content = document.getElementById('content') as HTMLElement;
const footer = document.getElementById('footer') as HTMLElement;
document.getElementById('close')?.addEventListener('click', () => window.close());

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'size unknown';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function offlineBadge(status: string): { text: string; className: string } {
  switch (status) {
    case 'OFFLINE_READY':
      return { text: 'OFFLINE READY', className: 'ok' };
    case 'OFFLINE_LIKELY':
      return { text: 'OFFLINE LIKELY', className: 'ok' };
    case 'OFFLINE_WITH_LIMITATIONS':
      return { text: 'OFFLINE WITH LIMITATIONS', className: 'warn' };
    case 'ONLINE_REQUIRED':
      return { text: 'ONLINE REQUIRED', className: 'bad' };
    default:
      return { text: 'UNKNOWN', className: 'unknown' };
  }
}

async function send(message: Record<string, unknown>): Promise<{ ok: boolean; state?: ExtensionState; error?: string }> {
  return (await chrome.runtime.sendMessage(message)) as { ok: boolean; state?: ExtensionState; error?: string };
}

function bind(id: string, action: () => void | Promise<void>): void {
  document.getElementById(id)?.addEventListener('click', () => {
    void action();
  });
}

function renderResources(): string {
  if (!state?.analysis) return '';
  const analysis = state.analysis;
  const entries = analysis.plan?.entries ?? [];
  if (!showResources) {
    return `<button id="resources" class="ghost" type="button">View Resources (${analysis.summary.totalResources})</button>`;
  }
  const rows = entries
    .slice()
    .sort((a, b) => Number(b.downloadable) - Number(a.downloadable) || a.path.localeCompare(b.path))
    .slice(0, 400)
    .map((entry) => {
      const flag = entry.downloadable ? '✓' : '✗';
      const reason = entry.reason ? ` title="${escapeHtml(entry.reason)}"` : '';
      return `<li class="res ${entry.downloadable ? 'ok-row' : 'bad-row'}"${reason}>
        <span class="res-flag">${flag}</span>
        <span class="res-path">${escapeHtml(entry.path)}</span>
        <span class="res-meta">${escapeHtml(entry.kind)} · ${escapeHtml(entry.domain)}${
          entry.size ? ` · ${formatBytes(entry.size)}` : ''
        }</span>
      </li>`;
    })
    .join('');
  const services = analysis.externalServices ?? [];
  const serviceRows = services
    .map(
      (service) =>
        `<li class="res bad-row"><span class="res-flag">!</span><span class="res-path">${escapeHtml(service.host)}</span><span class="res-meta">${escapeHtml(
          service.class,
        )} · not packaged</span></li>`,
    )
    .join('');
  return `
    <button id="resources" class="ghost" type="button">Hide Resources</button>
    <div class="resource-box">
      <ul class="resource-list">${rows || '<li class="res"><span class="res-path">No resources.</span></li>'}</ul>
      ${services.length > 0 ? `<p class="small dim">External services (cannot be packaged)</p><ul class="resource-list">${serviceRows}</ul>` : ''}
      ${entries.length > 400 ? '<p class="small dim">Showing the first 400 resources.</p>' : ''}
    </div>
  `;
}

function renderFrames(): string {
  const frames = state?.analysis?.iframes;
  if (!frames || frames.length === 0) return '';
  const rows: string[] = [];
  const walk = (items: typeof frames, depth: number) => {
    for (const frame of items) {
      rows.push(
        `<li class="res ${frame.readable ? 'ok-row' : 'bad-row'}" style="padding-left:${10 + depth * 12}px" title="${escapeHtml(
          frame.reason,
        )}"><span class="res-flag">${frame.selected ? '▶' : frame.readable ? '✓' : '·'}</span><span class="res-path">${escapeHtml(
          hostOf(frame.url),
        )}</span><span class="res-meta">score ${frame.score}${frame.selected ? ' · game frame' : ''}</span></li>`,
      );
      walk(frame.children, depth + 1);
    }
  };
  walk(frames, 0);
  return `<p class="small dim">Frames</p><div class="resource-box"><ul class="resource-list">${rows.join('')}</ul></div>`;
}

function renderStorage(): string {
  const storage = state?.analysis?.storage;
  if (!storage) return '';
  const marks = [
    ['LocalStorage', storage.localStorage],
    ['IndexedDB', storage.indexedDb],
    ['Cache Storage', storage.cacheStorage],
    ['Cookies', storage.cookies],
  ] as const;
  return `<p class="small dim">Storage: ${marks
    .map(([label, used]) => `${used ? '✓' : '○'} ${label}`)
    .join(' · ')}${storage.serviceWorker ? ' · ✓ Service worker' : ''}</p>`;
}

function render(): void {
  if (!state) {
    content.innerHTML = '<div class="loading">Reading the page…</div>';
    footer.innerHTML = '';
    return;
  }
  if (state.stage === 'analyzing') {
    content.innerHTML = `
      <div class="spinner" aria-hidden="true"></div>
      <h1>${escapeHtml(state.gameName || 'Analyzing…')}</h1>
      <p class="dim">${escapeHtml(state.message ?? 'Finding game resources…')}</p>
      <p class="dim small">${escapeHtml(state.pageUrl)}</p>
    `;
    footer.innerHTML = '<button id="cancel" class="ghost" type="button">Cancel</button>';
    bind('cancel', async () => {
      await send({ type: 'CANCEL_ANALYZE' });
    });
    return;
  }

  if (state.stage === 'failed' && state.analysis && state.progress) {
    const progress = state.progress;
    const missing = progress.missing ?? [];
    const rows = missing
      .slice(0, 25)
      .map(
        (item) =>
          `<li class="res bad-row"><span class="res-flag">✗</span><span class="res-path">${escapeHtml(item.path)}</span><span class="res-meta">${escapeHtml(
            item.reason,
          )}</span></li>`,
      )
      .join('');
    content.innerHTML = `
      <h1>Packaging incomplete</h1>
      <p class="dim">${progress.completedAssets} / ${progress.totalAssets} resources downloaded</p>
      <p class="error small">${escapeHtml(state.error ?? state.message ?? 'Some files could not be downloaded.')}</p>
      ${missing.length > 0 ? `<p class="small dim">Missing:</p><ul class="resource-list">${rows}</ul>` : ''}
      ${missing.length > 25 ? `<p class="small dim">and ${missing.length - 25} more.</p>` : ''}
      <p class="small dim">The game may not work fully offline.</p>
    `;
    footer.innerHTML = `
      <button id="retry" class="primary" type="button">Retry missing</button>
      <button id="anyway" class="ghost" type="button">Package anyway</button>
      <button id="cancel-failed" class="ghost" type="button">Cancel</button>
    `;
    bind('retry', async () => {
      const response = await send({ type: 'START_DOWNLOAD', allowPartial: false });
      if (response.state) {
        state = response.state;
        render();
      }
    });
    bind('anyway', async () => {
      const response = await send({ type: 'PACKAGE_ANYWAY' });
      if (response.state) {
        state = response.state;
        render();
      }
    });
    bind('cancel-failed', async () => {
      const response = await send({ type: 'RESET' });
      if (response.state) {
        state = response.state;
        render();
      }
    });
    return;
  }

  if ((state.stage === 'downloading' || state.stage === 'completed' || state.stage === 'cancelled') && (state.progress || state.gameId)) {
    const progress = state.progress;
    const percent = progress?.percent ?? (state.stage === 'completed' ? 100 : 0);
    content.innerHTML = `
      <h1>${escapeHtml(state.gameName || 'Game')}</h1>
      <p class="dim">${escapeHtml(progress?.message ?? state.message ?? 'Downloading…')}</p>
      <div class="bar"><div style="width:${percent}%"></div></div>
      <div class="row"><span class="dim small">${percent}%</span><span class="dim small">${
        progress ? `${progress.completedAssets}/${progress.totalAssets} assets` : ''
      }</span></div>
      ${progress && progress.bytesReceived > 0 ? `<p class="dim small">${formatBytes(progress.bytesReceived)}</p>` : ''}
      ${progress?.missing && progress.missing.length > 0 ? `<p class="dim small">${progress.missing.length} resources are missing.</p>` : ''}
      ${state.stage === 'completed' ? '<p class="success">Installed in Game Fart Desktop.</p>' : ''}
    `;
    footer.innerHTML =
      state.stage === 'completed'
        ? `<button id="open" class="primary" type="button">Open in Game Fart</button><button id="again" class="ghost" type="button">Analyze again</button>`
        : `<button id="cancel" class="ghost" type="button">Cancel download</button>`;
    bind('open', async () => {
      busy = true;
      await send({ type: 'OPEN_GAME' });
      busy = false;
    });
    bind('again', async () => {
      await send({ type: 'RESET' });
      await send({ type: 'ANALYZE', pageUrl: state?.pageUrl });
    });
    bind('cancel', async () => {
      await send({ type: 'CANCEL_DOWNLOAD' });
    });
    return;
  }

  if (state.stage === 'ready' && state.analysis) {
    const analysis = state.analysis;
    const plan = analysis.plan;
    const offline = analysis.offline;
    const badge = offlineBadge(offline?.status ?? 'UNKNOWN');
    const engine = analysis.engineDetection;
    const unavailable = plan?.unavailable ?? analysis.summary.unavailable + analysis.summary.restricted + analysis.summary.unknown;
    const reasons = (offline?.reasons ?? analysis.summary.offlineReasons).slice(0, 5);
    content.innerHTML = `
      <h1>${escapeHtml(analysis.name)}</h1>
      <p class="dim">${escapeHtml(hostOf(analysis.pageUrl))} · ${analysis.analysisMode === 'deep' ? 'deep analysis' : 'static analysis'}</p>
      <div class="fact">
        <span class="fact-label">Engine</span>
        <span>${escapeHtml(engine?.label ?? 'Unknown')}${engine ? ` · ${engine.confidence}` : ''}</span>
      </div>
      <div class="fact">
        <span class="fact-label">Resources</span>
        <span>${plan?.discovered ?? analysis.summary.totalResources} discovered · ${
          plan?.downloadable ?? analysis.summary.downloadable
        } downloadable${unavailable > 0 ? ` · ${unavailable} unavailable` : ''}</span>
      </div>
      <div class="fact">
        <span class="fact-label">Size</span>
        <span>${formatBytes(plan?.estimatedBytes ?? analysis.summary.estimatedBytes)}</span>
      </div>
      <div class="fact">
        <span class="fact-label">Offline</span>
        <span class="badge ${badge.className}">${badge.text}</span>
      </div>
      ${renderStorage()}
      ${
        reasons.length > 0
          ? `<ul class="reasons">${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>`
          : ''
      }
      ${renderFrames()}
      ${analysis.observedRequests && analysis.observedRequests.length > 0 ? `<p class="small dim">Network requests observed: ${analysis.observedRequests.length}</p>` : ''}
      ${renderResources()}
    `;
    footer.innerHTML = `
      <button id="download" class="primary" type="button" ${state.hostConnected ? '' : 'disabled'}>Package game</button>
      <div class="button-row">
        <button id="deep" class="ghost" type="button">Analyze Deeper</button>
        <button id="reanalyze" class="ghost" type="button">Analyze again</button>
      </div>
      ${state.hostConnected ? '' : '<p class="hint">Install the Game Fart native host to download and package the game.</p>'}
      <p class="hint">Analyze Deeper reloads this tab to observe the requests the game makes.</p>
    `;
    bind('resources', () => {
      showResources = !showResources;
      render();
    });
    bind('download', async () => {
      if (busy) return;
      busy = true;
      const response = await send({ type: 'START_DOWNLOAD' });
      if (response.state) {
        state = response.state;
        render();
      }
      busy = false;
    });
    bind('deep', async () => {
      if (busy) return;
      busy = true;
      showResources = false;
      const response = await send({ type: 'ANALYZE_DEEP' });
      if (response.state) {
        state = response.state;
        render();
      }
      busy = false;
    });
    bind('reanalyze', async () => {
      await send({ type: 'ANALYZE' });
    });
    return;
  }

  if (state.stage === 'failed') {
    content.innerHTML = `
      <h1>Game Fart could not finish</h1>
      <p class="error">${escapeHtml(state.error ?? 'Unknown error.')}</p>
      <p class="dim small">${escapeHtml(state.pageUrl)}</p>
    `;
    footer.innerHTML = `
      <button id="retry" class="primary" type="button">Analyze again</button>
      <button id="close-failed" class="ghost" type="button">Close</button>
    `;
    bind('retry', async () => {
      await send({ type: 'ANALYZE' });
    });
    bind('close-failed', async () => {
      await send({ type: 'RESET' });
      window.close();
    });
    return;
  }

  content.innerHTML = `
    <h1>Analyze this game</h1>
    <p class="dim">Game Fart reads the HTML5 resource graph, checks what can legally be downloaded, and sends the package to the desktop app.</p>
    <p class="dim small">${escapeHtml(state.pageUrl)}</p>
  `;
  footer.innerHTML = '<button id="analyze" class="primary" type="button">Analyze game</button>';
  bind('analyze', async () => {
    await send({ type: 'ANALYZE' });
  });
}

chrome.runtime.onMessage.addListener((message: BackgroundToPopup) => {
  if (message?.type === 'STATE' || message?.type === 'PROGRESS') {
    state = message.state;
    render();
  }
  return false;
});

void (async () => {
  const response = await send({ type: 'GET_STATE' });
  state = response.state ?? null;
  render();
})();
