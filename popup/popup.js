import {
  computeAxisPositions,
  estimateOutputDimensions,
  formatBytes
} from '../src/geometry.js';

const STORAGE_KEY = 'fullcapture_prefs_v1';

const els = {
  estDimensions: document.getElementById('estDimensions'),
  estDetails: document.getElementById('estDetails'),
  controlsSection: document.getElementById('controlsSection'),
  splitHeightField: document.getElementById('splitHeightField'),
  maxPartHeight: document.getElementById('maxPartHeight'),
  nativeResLabel: document.getElementById('nativeResLabel'),
  selectBtn: document.getElementById('selectBtn'),
  captureBtn: document.getElementById('captureBtn'),
  progressSection: document.getElementById('progressSection'),
  progressTitle: document.getElementById('progressTitle'),
  progressPercent: document.getElementById('progressPercent'),
  progressBar: document.getElementById('progressBar'),
  progressTiles: document.getElementById('progressTiles'),
  progressEta: document.getElementById('progressEta'),
  cancelBtn: document.getElementById('cancelBtn'),
  statusBanner: document.getElementById('statusBanner'),
  outputModeBtns: Array.from(document.querySelectorAll('[data-output-mode]')),
  resolutionBtns: Array.from(document.querySelectorAll('[data-resolution]'))
};

let prefs = {
  outputMode: 'single',
  maxPartHeight: 16000,
  resolutionMode: '1x'
};

let pageInfo = null;
let pageBlocked = false;

async function loadPrefs() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    if (stored?.[STORAGE_KEY]) {
      prefs = { ...prefs, ...stored[STORAGE_KEY] };
    }
  } catch {
    // ignore storage errors
  }
  applyPrefsToUi();
}

async function savePrefs() {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: prefs });
  } catch {
    // ignore storage errors
  }
}

function applyPrefsToUi() {
  for (const btn of els.outputModeBtns) {
    const active = btn.dataset.outputMode === prefs.outputMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  for (const btn of els.resolutionBtns) {
    const active = btn.dataset.resolution === prefs.resolutionMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  els.maxPartHeight.value = String(prefs.maxPartHeight);
  els.splitHeightField.classList.toggle('hidden', prefs.outputMode !== 'split');
  renderEstimate();
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return 'Estimating…';
  }
  if (seconds <= 1) return '~1s';
  if (seconds < 60) return `~${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `~${m}m ${s}s` : `~${m}m`;
}

function renderEstimate() {
  if (!pageInfo) return;

  const dpr = pageInfo.devicePixelRatio || 1;
  const dprDisplay = Number.isInteger(dpr) ? `${dpr}x` : `${dpr.toFixed(2)}x`;
  els.nativeResLabel.textContent = dpr > 1 ? `Native (${dprDisplay})` : 'Native (1x)';

  const est = estimateOutputDimensions({
    scrollWidth: pageInfo.scrollWidth,
    scrollHeight: pageInfo.scrollHeight,
    devicePixelRatio: dpr,
    resolutionMode: prefs.resolutionMode
  });

  const cols = computeAxisPositions(pageInfo.scrollWidth, pageInfo.viewportWidth);
  const rows = computeAxisPositions(pageInfo.scrollHeight, pageInfo.viewportHeight);
  const totalTiles = cols.length * rows.length;
  const estSeconds = Math.max(1, Math.ceil(totalTiles * 0.56));

  els.estDimensions.textContent = `${est.width.toLocaleString()} × ${est.height.toLocaleString()} px`;

  const details = [`${totalTiles} tile${totalTiles === 1 ? '' : 's'}`, formatDuration(estSeconds)];
  if (prefs.outputMode === 'split') {
    const parts = Math.max(1, Math.ceil(est.height / prefs.maxPartHeight));
    details.push(`${parts} part${parts === 1 ? '' : 's'}`);
  } else if (est.height > 32767) {
    details.push('streamed >32k px');
  }
  if (pageInfo.usingInnerContainer) {
    details.push('scroll container');
  }
  els.estDetails.textContent = details.join(' · ');
}

function showBanner(kind, title, lines = [], filenames = []) {
  els.statusBanner.className = `banner ${kind}`;
  els.statusBanner.textContent = '';

  const titleEl = document.createElement('div');
  titleEl.className = 'banner-title';
  titleEl.textContent = title;
  els.statusBanner.appendChild(titleEl);

  for (const line of lines) {
    if (!line) continue;
    const p = document.createElement('div');
    p.textContent = line;
    els.statusBanner.appendChild(p);
  }

  if (filenames.length > 0) {
    const ul = document.createElement('ul');
    ul.className = 'file-list';
    const maxShown = 4;
    for (let i = 0; i < Math.min(filenames.length, maxShown); i++) {
      const li = document.createElement('li');
      li.textContent = filenames[i];
      ul.appendChild(li);
    }
    if (filenames.length > maxShown) {
      const li = document.createElement('li');
      li.textContent = `+ ${filenames.length - maxShown} more file(s)`;
      ul.appendChild(li);
    }
    els.statusBanner.appendChild(ul);
  }
}

function hideBanner() {
  els.statusBanner.className = 'banner hidden';
  els.statusBanner.textContent = '';
}

function renderCaptureState(state) {
  if (!state) return;

  const isRunning = state.status === 'capturing' || state.status === 'finalizing';
  els.controlsSection.classList.toggle('hidden', isRunning);
  els.progressSection.classList.toggle('hidden', !isRunning);

  if (isRunning) {
    hideBanner();
    els.progressTitle.textContent =
      state.status === 'finalizing' ? 'Finalizing PNG…' : 'Capturing full page…';
    els.progressPercent.textContent = `${state.percent}%`;
    els.progressBar.style.width = `${state.percent}%`;
    els.progressTiles.textContent = `Tile ${state.capturedTiles} / ${state.totalTiles}`;
    els.progressEta.textContent =
      state.status === 'finalizing'
        ? 'Writing file…'
        : `${formatDuration(state.etaSeconds)} left`;
    els.cancelBtn.disabled = state.status === 'finalizing';
    return;
  }

  els.captureBtn.disabled = pageBlocked;
  els.selectBtn.disabled = pageBlocked;

  if (pageBlocked) {
    return;
  }

  const sameTab = !pageInfo || !state.tabId || state.tabId === pageInfo.tabId;
  if (!sameTab) {
    hideBanner();
    return;
  }

  if (state.status === 'done') {
    const dims = `${state.width.toLocaleString()} × ${state.height.toLocaleString()} px`;
    const size = formatBytes(state.totalBytes);
    const summary =
      state.partsCount > 1
        ? `Saved ${state.partsCount} PNG parts (${dims} total, ${size})`
        : `Saved PNG (${dims}, ${size})`;
    showBanner('success', 'Capture complete', [summary, state.warning], state.filenames || []);
  } else if (state.status === 'error') {
    showBanner('error', 'Capture failed', [state.error || 'Unknown error occurred.']);
  } else if (state.status === 'cancelled') {
    showBanner('warning', 'Capture cancelled', [state.error || 'Page was restored to its original scroll position.']);
  } else if (!pageBlocked) {
    hideBanner();
  }
}

async function inspectTab() {
  try {
    const resp = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'popup:inspect'
    });
    if (resp?.ok) {
      pageInfo = resp;
      pageBlocked = false;
      els.captureBtn.disabled = false;
      els.selectBtn.disabled = false;
      renderEstimate();
    } else {
      pageInfo = null;
      pageBlocked = true;
      els.estDimensions.textContent = 'Unavailable';
      els.estDetails.textContent = resp?.restricted ? 'Restricted browser page' : 'Cannot inspect tab';
      els.captureBtn.disabled = true;
      els.selectBtn.disabled = true;
      showBanner('warning', 'Cannot capture this tab', [
        resp?.error || 'Open a standard http:// or https:// page and try again.'
      ]);
    }
  } catch (err) {
    pageBlocked = true;
    els.estDimensions.textContent = 'Unavailable';
    els.captureBtn.disabled = true;
    els.selectBtn.disabled = true;
    showBanner('error', 'Extension error', [err?.message || String(err)]);
  }
}

async function syncState() {
  try {
    const resp = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'popup:getState'
    });
    if (resp?.ok) {
      renderCaptureState(resp.state);
    }
  } catch {
    // ignore
  }
}

// Event bindings
for (const btn of els.outputModeBtns) {
  btn.addEventListener('click', () => {
    prefs.outputMode = btn.dataset.outputMode;
    applyPrefsToUi();
    savePrefs();
  });
}

for (const btn of els.resolutionBtns) {
  btn.addEventListener('click', () => {
    prefs.resolutionMode = btn.dataset.resolution;
    applyPrefsToUi();
    savePrefs();
  });
}

els.maxPartHeight.addEventListener('change', () => {
  prefs.maxPartHeight = Number(els.maxPartHeight.value) || 16000;
  renderEstimate();
  savePrefs();
});

els.selectBtn.addEventListener('click', async () => {
  if (pageBlocked) return;
  els.selectBtn.disabled = true;
  hideBanner();
  try {
    await savePrefs();
    const resp = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'popup:startSelection',
      outputMode: prefs.outputMode,
      maxPartHeight: prefs.maxPartHeight,
      resolutionMode: prefs.resolutionMode
    });
    if (resp?.ok) {
      window.close();
    } else {
      els.selectBtn.disabled = false;
      showBanner('error', 'Could not open selector', [resp?.error || 'Unknown error']);
    }
  } catch (err) {
    els.selectBtn.disabled = false;
    showBanner('error', 'Could not open selector', [err?.message || String(err)]);
  }
});

els.captureBtn.addEventListener('click', async () => {
  if (pageBlocked) return;
  els.captureBtn.disabled = true;
  hideBanner();
  try {
    const resp = await chrome.runtime.sendMessage({
      target: 'background',
      type: 'popup:startCapture',
      outputMode: prefs.outputMode,
      maxPartHeight: prefs.maxPartHeight,
      resolutionMode: prefs.resolutionMode
    });
    if (!resp?.ok) {
      els.captureBtn.disabled = false;
      showBanner('error', 'Could not start capture', [resp?.error || 'Unknown error']);
    }
  } catch (err) {
    els.captureBtn.disabled = false;
    showBanner('error', 'Could not start capture', [err?.message || String(err)]);
  }
});

els.cancelBtn.addEventListener('click', async () => {
  els.cancelBtn.disabled = true;
  await chrome.runtime.sendMessage({
    target: 'background',
    type: 'popup:cancelCapture'
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.target === 'popup' && message.type === 'popup:state') {
    renderCaptureState(message.state);
  }
});

// Initialize popup
(async () => {
  await loadPrefs();
  await inspectTab();
  await syncState();
})();
