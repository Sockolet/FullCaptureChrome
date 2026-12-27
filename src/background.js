import {
  buildFilename,
  clampRegion,
  computeAxisPositions,
  computeRegionAxisPositions,
  MAX_SAFE_CSS_HEIGHT,
  MAX_SAFE_CSS_WIDTH
} from './geometry.js';

const STORAGE_PREFS_KEY = 'fullcapture_prefs_v1';

const OFFSCREEN_PATH = 'offscreen/offscreen.html';
const MIN_CAPTURE_INTERVAL_MS = Math.ceil(
  1000 / (chrome.tabs.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND || 2)
) + 60;

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'view-source:',
  'devtools://'
];

let captureState = {
  status: 'idle', // 'idle' | 'capturing' | 'finalizing' | 'done' | 'error' | 'cancelled'
  tabId: null,
  sessionId: null,
  capturedTiles: 0,
  totalTiles: 0,
  percent: 0,
  etaSeconds: null,
  width: 0,
  height: 0,
  totalBytes: 0,
  filenames: [],
  partsCount: 0,
  error: null,
  warning: null
};

let activeRun = null;
const pendingDownloads = new Map(); // downloadId -> { blobUrl, timeoutId }
const pendingSelectionPrefs = new Map(); // tabId -> { outputMode, maxPartHeight, resolutionMode }

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRestrictedUrl(url) {
  if (!url) return true;
  if (RESTRICTED_PREFIXES.some((prefix) => url.startsWith(prefix))) return true;
  if (
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  ) {
    return true;
  }
  return false;
}

function broadcastState() {
  chrome.runtime
    .sendMessage({
      target: 'popup',
      type: 'popup:state',
      state: captureState
    })
    .catch(() => {
      // Popup may be closed — that's expected during long captures.
    });
}

function updateState(patch) {
  captureState = { ...captureState, ...patch };
  broadcastState();
}

async function setBadge(text, color = '#2563eb') {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
  } catch {
    // ignore badge errors
  }
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existing.length > 0) return;
  }

  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['BLOBS'],
      justification: 'Stream-encode large full-page PNG screenshots and create downloadable Blob URLs.'
    });
  } catch (err) {
    if (!String(err?.message || err).includes('Only a single offscreen')) {
      throw err;
    }
  }
}

async function maybeCloseOffscreenDocument() {
  if (activeRun || pendingDownloads.size > 0) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Already closed or not open
  }
}

async function ensureContentScript(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['src/content.js']
  });
}

async function ensureSelectorScript(tabId) {
  await ensureContentScript(tabId);
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['src/selector.js']
  });
}

async function startSelectionOnTab({ tab, outputMode, maxPartHeight, resolutionMode }) {
  if (activeRun) {
    return { ok: false, error: 'A capture is already in progress.' };
  }
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      error: 'Chrome blocks extensions from capturing internal browser or Web Store pages.'
    };
  }

  pendingSelectionPrefs.set(tab.id, {
    outputMode: outputMode === 'split' ? 'split' : 'single',
    maxPartHeight: Number(maxPartHeight) || 16000,
    resolutionMode: resolutionMode === 'native' ? 'native' : '1x'
  });

  await ensureSelectorScript(tab.id);
  const resp = await chrome.tabs.sendMessage(tab.id, {
    target: 'selector',
    type: 'selector:start'
  });
  return resp?.ok ? { ok: true } : { ok: false, error: resp?.error || 'Could not start selector.' };
}

async function loadSavedPrefsFallback() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_PREFS_KEY);
    if (stored?.[STORAGE_PREFS_KEY]) {
      return stored[STORAGE_PREFS_KEY];
    }
  } catch {
    // ignore
  }
  return { outputMode: 'single', maxPartHeight: 16000, resolutionMode: '1x' };
}

async function sendToTab(tabId, message) {
  return chrome.tabs.sendMessage(tabId, { target: 'content', ...message });
}

async function sendToOffscreen(message) {
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message });
}

async function captureVisibleTabRateLimited(windowId, run) {
  const now = Date.now();
  const wait = run.lastCaptureAt + MIN_CAPTURE_INTERVAL_MS - now;
  if (wait > 0) {
    await sleep(wait);
  }

  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (run.cancelled) throw new Error('Capture cancelled.');
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      run.lastCaptureAt = Date.now();
      return dataUrl;
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      if (msg.includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND') || msg.includes('quota')) {
        await sleep(600 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function isTabStillActive(tabId, windowId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    return Boolean(tab && tab.active && tab.windowId === windowId);
  } catch {
    return false;
  }
}

function scheduleBlobRevoke(downloadId, blobUrl) {
  const timeoutId = setTimeout(() => {
    cleanupDownloadEntry(downloadId);
  }, 5 * 60 * 1000); // Safety net: 5 minutes max retention
  pendingDownloads.set(downloadId, { blobUrl, timeoutId });
}

async function cleanupDownloadEntry(downloadId) {
  const entry = pendingDownloads.get(downloadId);
  if (!entry) return;
  pendingDownloads.delete(downloadId);
  clearTimeout(entry.timeoutId);

  try {
    await sendToOffscreen({ type: 'offscreen:revokeUrl', blobUrl: entry.blobUrl });
  } catch {
    // Offscreen may already be closed
  }
  await maybeCloseOffscreenDocument();
}

chrome.downloads.onChanged.addListener((delta) => {
  if (!delta?.state?.current) return;
  if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
    cleanupDownloadEntry(delta.id);
  }
});

async function handlePartReady(msg) {
  if (!activeRun || activeRun.sessionId !== msg.sessionId) {
    return { ok: false, error: 'No matching active capture session.' };
  }

  const filename = buildFilename({
    url: activeRun.url,
    timestamp: activeRun.startedAt,
    partIndex: msg.partIndex,
    isSplit: activeRun.outputMode === 'split'
  });

  const downloadId = await chrome.downloads.download({
    url: msg.blobUrl,
    filename,
    saveAs: false
  });

  scheduleBlobRevoke(downloadId, msg.blobUrl);
  activeRun.filenames.push(filename);

  return { ok: true, downloadId, filename };
}

async function inspectActiveTab(tab) {
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      restricted: true,
      error: 'Chrome blocks extensions from capturing internal browser or Web Store pages.'
    };
  }

  try {
    await ensureContentScript(tab.id);
    const info = await sendToTab(tab.id, { type: 'content:inspect' });
    if (!info?.ok) {
      return { ok: false, error: info?.error || 'Could not inspect page.' };
    }
    return {
      ok: true,
      tabId: tab.id,
      url: tab.url,
      ...info
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Unable to access this page. Try reloading the tab.'
    };
  }
}

async function runCapture({ tab, outputMode, maxPartHeight, resolutionMode, region = null }) {
  if (activeRun) {
    return { ok: false, error: 'A capture is already in progress.' };
  }
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  if (isRestrictedUrl(tab.url)) {
    const errMsg = 'Chrome blocks extensions from capturing internal browser or Web Store pages.';
    updateState({ status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const run = {
    sessionId,
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    startedAt: new Date(),
    outputMode: outputMode === 'split' ? 'split' : 'single',
    maxPartHeight: Number(maxPartHeight) || 16000,
    resolutionMode: resolutionMode === 'native' ? 'native' : '1x',
    region: region || null,
    cancelled: false,
    cancelReason: null,
    lastCaptureAt: 0,
    filenames: []
  };
  activeRun = run;

  updateState({
    status: 'capturing',
    tabId: tab.id,
    sessionId,
    capturedTiles: 0,
    totalTiles: 1,
    percent: 0,
    etaSeconds: null,
    width: 0,
    height: 0,
    totalBytes: 0,
    filenames: [],
    partsCount: 0,
    error: null,
    warning: null
  });
  await setBadge('0%', '#2563eb');

  let prepared = false;
  let offscreenInitialized = false;

  try {
    await ensureContentScript(tab.id);
    await ensureOffscreenDocument();

    const prep = await sendToTab(tab.id, { type: 'content:prepare', region: run.region });
    if (!prep?.ok) {
      throw new Error(prep?.error || 'Failed to prepare page for capture.');
    }
    prepared = true;

    let totalCssWidth = Math.min(prep.scrollWidth, MAX_SAFE_CSS_WIDTH);
    let totalCssHeight = Math.min(prep.scrollHeight, MAX_SAFE_CSS_HEIGHT);
    let warning = null;

    const clampedRegion = run.region
      ? clampRegion(run.region, prep.scrollWidth, prep.scrollHeight)
      : null;

    if (!clampedRegion && prep.scrollHeight > MAX_SAFE_CSS_HEIGHT) {
      warning = `Page height exceeded ${MAX_SAFE_CSS_HEIGHT.toLocaleString()} CSS px safety cap; capture was capped.`;
    }

    const cols = clampedRegion
      ? computeRegionAxisPositions({
          totalCss: totalCssWidth,
          viewportCss: prep.viewportWidth,
          regionStartCss: clampedRegion.left,
          regionSizeCss: clampedRegion.width
        })
      : computeAxisPositions(totalCssWidth, prep.viewportWidth);

    let rows = clampedRegion
      ? computeRegionAxisPositions({
          totalCss: totalCssHeight,
          viewportCss: prep.viewportHeight,
          regionStartCss: clampedRegion.top,
          regionSizeCss: clampedRegion.height
        })
      : computeAxisPositions(totalCssHeight, prep.viewportHeight);

    let totalTiles = rows.length * cols.length;

    const initResp = await sendToOffscreen({
      type: 'offscreen:init',
      sessionId,
      outputMode: run.outputMode,
      maxPartHeight: run.maxPartHeight,
      resolutionMode: run.resolutionMode,
      viewportWidth: prep.viewportWidth,
      viewportHeight: prep.viewportHeight,
      windowWidth: prep.windowWidth || prep.viewportWidth,
      windowHeight: prep.windowHeight || prep.viewportHeight,
      totalCssWidth,
      totalCssHeight,
      cols,
      region: clampedRegion,
      containerRect: prep.containerRect
    });
    if (!initResp?.ok) {
      throw new Error(initResp?.error || 'Failed to initialize PNG encoder.');
    }
    offscreenInitialized = true;

    updateState({
      totalTiles,
      etaSeconds: Math.ceil((totalTiles * MIN_CAPTURE_INTERVAL_MS) / 1000),
      warning
    });

    let capturedTiles = 0;
    let pendingEncode = Promise.resolve();
    const loopStartMs = Date.now();

    for (let r = 0; r < rows.length; r++) {
      const targetY = rows[r];
      const isLastRow = r === rows.length - 1;
      let latestScrollHeight = totalCssHeight;

      for (let c = 0; c < cols.length; c++) {
        if (run.cancelled) {
          throw new Error(run.cancelReason || 'Capture cancelled.');
        }

        if (!(await isTabStillActive(tab.id, tab.windowId))) {
          run.cancelled = true;
          run.cancelReason = 'Capture stopped because you switched away from the tab.';
          throw new Error(run.cancelReason);
        }

        const targetX = cols[c];
        let actualScrollX = 0;
        let actualScrollY = 0;

        if (!clampedRegion && r === 0 && c === 0) {
          // Prepare already scrolled to (0, 0) and settled paint + images.
          actualScrollX = prep.scrollX;
          actualScrollY = prep.scrollY;
        } else {
          const scrolled = await sendToTab(tab.id, {
            type: 'content:scrollTo',
            x: targetX,
            y: targetY,
            rowIndex: r,
            colIndex: c,
            isLastRow
          });
          if (!scrolled?.ok) {
            throw new Error(scrolled?.error || 'Failed while scrolling page.');
          }
          actualScrollX = scrolled.scrollX;
          actualScrollY = scrolled.scrollY;
          latestScrollHeight = Math.max(latestScrollHeight, scrolled.scrollHeight);
        }

        // Wait for the previous tile's encoding to finish before sending the next tile.
        const dataUrl = await captureVisibleTabRateLimited(tab.windowId, run);
        const prevEncodeResult = await pendingEncode;
        if (prevEncodeResult?.__encodeError) {
          throw prevEncodeResult.__encodeError;
        }

        if (run.cancelled) {
          throw new Error(run.cancelReason || 'Capture cancelled.');
        }

        const tilePayload = {
          type: 'offscreen:tile',
          sessionId,
          dataUrl,
          rowIndex: r,
          colIndex: c,
          isLastColInRow: c === cols.length - 1,
          actualScrollX,
          actualScrollY,
          totalCssHeight: Math.min(latestScrollHeight, MAX_SAFE_CSS_HEIGHT)
        };

        // Kick off offscreen PNG encoding while we move to the next scroll position.
        pendingEncode = sendToOffscreen(tilePayload)
          .then((resp) => {
            if (!resp?.ok) {
              return { __encodeError: new Error(resp?.error || 'Failed to encode screenshot tile.') };
            }
            return resp;
          })
          .catch((err) => ({ __encodeError: err }));

        capturedTiles += 1;
        const percent = Math.min(99, Math.round((capturedTiles / totalTiles) * 100));
        const elapsedMs = Date.now() - loopStartMs;
        const avgMsPerTile = capturedTiles > 0 ? elapsedMs / capturedTiles : MIN_CAPTURE_INTERVAL_MS;
        const remainingTiles = Math.max(0, totalTiles - capturedTiles);
        const etaSeconds = Math.ceil((remainingTiles * Math.max(avgMsPerTile, MIN_CAPTURE_INTERVAL_MS)) / 1000);

        updateState({
          capturedTiles,
          totalTiles,
          percent,
          etaSeconds
        });
        await setBadge(`${percent}%`, '#2563eb');
      }

      // For full-page captures, extend rows if lazy content expanded page height.
      const cappedHeight = Math.min(latestScrollHeight, MAX_SAFE_CSS_HEIGHT);
      if (!clampedRegion && cappedHeight > totalCssHeight + 4) {
        totalCssHeight = cappedHeight;
        const updatedRows = computeAxisPositions(totalCssHeight, prep.viewportHeight);
        const currentY = rows[r];
        const extraRows = updatedRows.filter((y) => y > currentY);
        rows = rows.slice(0, r + 1).concat(extraRows);
        totalTiles = rows.length * cols.length;
        if (latestScrollHeight > MAX_SAFE_CSS_HEIGHT) {
          warning = `Page height exceeded ${MAX_SAFE_CSS_HEIGHT.toLocaleString()} CSS px safety cap; capture was capped.`;
        }
        updateState({ totalTiles, warning });
      }
    }

    const finalEncodeResult = await pendingEncode;
    if (finalEncodeResult?.__encodeError) {
      throw finalEncodeResult.__encodeError;
    }

    if (run.cancelled) {
      throw new Error(run.cancelReason || 'Capture cancelled.');
    }

    updateState({ status: 'finalizing', percent: 99, etaSeconds: 0 });
    await setBadge('...', '#2563eb');

    const summary = await sendToOffscreen({
      type: 'offscreen:finish',
      sessionId
    });
    if (!summary?.ok) {
      throw new Error(summary?.error || 'Failed to finalize PNG file.');
    }

    updateState({
      status: 'done',
      percent: 100,
      etaSeconds: 0,
      width: summary.width,
      height: summary.height,
      totalBytes: summary.totalBytes,
      partsCount: summary.partsCount,
      filenames: [...run.filenames],
      error: null
    });
    await setBadge('✓', '#16a34a');
    setTimeout(() => {
      if (!activeRun && captureState.status === 'done') {
        setBadge('');
      }
    }, 6000);

    return { ok: true, state: captureState };
  } catch (err) {
    if (offscreenInitialized) {
      await sendToOffscreen({ type: 'offscreen:abort' }).catch(() => {});
    }

    if (run.cancelled) {
      updateState({
        status: 'cancelled',
        error: run.cancelReason || 'Capture cancelled.',
        etaSeconds: null
      });
      await setBadge('');
    } else {
      updateState({
        status: 'error',
        error: err?.message || String(err),
        etaSeconds: null
      });
      await setBadge('!', '#dc2626');
    }
    return { ok: false, error: captureState.error };
  } finally {
    if (prepared) {
      await sendToTab(tab.id, { type: 'content:cleanup' }).catch(() => {});
    }
    activeRun = null;
    await maybeCloseOffscreenDocument();
  }
}

function cancelActiveCapture(reason = 'Capture cancelled by user.') {
  if (!activeRun) return { ok: true };
  activeRun.cancelled = true;
  activeRun.cancelReason = reason;
  return { ok: true };
}

chrome.tabs.onRemoved.addListener((tabId) => {
  pendingSelectionPrefs.delete(tabId);
  if (activeRun && activeRun.tabId === tabId) {
    cancelActiveCapture('Capture stopped because the tab was closed.');
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== 'background') return false;

  if (message.type === 'offscreen:partReady') {
    handlePartReady(message)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'selector:capture') {
    const tab = sender?.tab;
    if (!tab || !tab.id) {
      sendResponse({ ok: false, error: 'Missing source tab for region capture.' });
      return false;
    }
    const cachedPrefs = pendingSelectionPrefs.get(tab.id);
    pendingSelectionPrefs.delete(tab.id);
    Promise.resolve(cachedPrefs || loadSavedPrefsFallback())
      .then((prefs) => {
        runCapture({
          tab,
          outputMode: prefs.outputMode,
          maxPartHeight: prefs.maxPartHeight,
          resolutionMode: prefs.resolutionMode,
          region: message.region
        });
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'selector:cancel') {
    if (sender?.tab?.id) {
      pendingSelectionPrefs.delete(sender.tab.id);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'popup:startSelection') {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([tab]) =>
        startSelectionOnTab({
          tab,
          outputMode: message.outputMode,
          maxPartHeight: message.maxPartHeight,
          resolutionMode: message.resolutionMode
        })
      )
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'popup:getState') {
    sendResponse({ ok: true, state: captureState });
    return false;
  }

  if (message.type === 'popup:inspect') {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([tab]) => inspectActiveTab(tab))
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'popup:startCapture') {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(([tab]) => {
        // Start async capture and respond immediately so popup isn't blocked.
        runCapture({
          tab,
          outputMode: message.outputMode,
          maxPartHeight: message.maxPartHeight,
          resolutionMode: message.resolutionMode
        });
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message.type === 'popup:cancelCapture') {
    sendResponse(cancelActiveCapture());
    return false;
  }

  if (message.type === 'popup:resetState') {
    if (!activeRun) {
      updateState({
        status: 'idle',
        error: null,
        warning: null,
        filenames: [],
        partsCount: 0,
        capturedTiles: 0,
        totalTiles: 0,
        percent: 0
      });
      setBadge('');
    }
    sendResponse({ ok: true, state: captureState });
    return false;
  }

  return false;
});
