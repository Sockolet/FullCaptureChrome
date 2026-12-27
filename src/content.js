(() => {
  if (window.__FULLCAPTURE_CONTENT_INSTALLED__) {
    return;
  }
  window.__FULLCAPTURE_CONTENT_INSTALLED__ = true;

  const STYLE_ID = '__fcc_capture_style__';
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'META', 'LINK', 'NOSCRIPT', 'TITLE', 'HEAD',
    'BR', 'WBR', 'OPTION', 'OPTGROUP', 'PARAM', 'SOURCE', 'TRACK',
    'PATH', 'G', 'RECT', 'CIRCLE', 'ELLIPSE', 'LINE', 'POLYLINE',
    'POLYGON', 'DEFS', 'CLIPPATH', 'MASK', 'LINEARGRADIENT',
    'RADIALGRADIENT', 'STOP', 'SYMBOL', 'USE', 'TEXT', 'TSPAN'
  ]);

  let sessionState = null;

  function findScrollTarget() {
    const docEl = document.scrollingElement || document.documentElement;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollW = Math.max(docEl.scrollWidth, document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    const docScrollH = Math.max(docEl.scrollHeight, document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);

    // Primary case: normal document scrolling.
    if (docScrollH > vh + 2 || docScrollW > vw + 2) {
      return {
        isWindow: true,
        element: docEl,
        viewportWidth: vw,
        viewportHeight: vh,
        scrollWidth: Math.max(vw, docScrollW),
        scrollHeight: Math.max(vh, docScrollH),
        containerRect: null
      };
    }

    // Fallback: SPA / app layout with overflow:hidden on body and a dominant scrollable container.
    let best = null;
    let bestScore = 0;
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (SKIP_TAGS.has(el.tagName)) continue;
      if (el.scrollHeight <= el.clientHeight + 20 && el.scrollWidth <= el.clientWidth + 20) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < vw * 0.65 || rect.height < vh * 0.65) continue;

      const cs = getComputedStyle(el);
      const canScrollY = (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 20;
      const canScrollX = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 20;
      if (!canScrollY && !canScrollX) continue;

      const score = el.scrollHeight * el.scrollWidth;
      if (score > bestScore) {
        bestScore = score;
        best = {
          isWindow: false,
          element: el,
          viewportWidth: Math.round(el.clientWidth),
          viewportHeight: Math.round(el.clientHeight),
          scrollWidth: Math.max(Math.round(el.clientWidth), el.scrollWidth),
          scrollHeight: Math.max(Math.round(el.clientHeight), el.scrollHeight),
          containerRect: {
            left: Math.max(0, Math.round(rect.left)),
            top: Math.max(0, Math.round(rect.top)),
            width: Math.round(el.clientWidth),
            height: Math.round(el.clientHeight),
            windowWidth: vw,
            windowHeight: vh
          }
        };
      }
    }

    if (best) return best;

    return {
      isWindow: true,
      element: docEl,
      viewportWidth: vw,
      viewportHeight: vh,
      scrollWidth: Math.max(vw, docScrollW),
      scrollHeight: Math.max(vh, docScrollH),
      containerRect: null
    };
  }

  function readScrollState(target, excludeScrollbars = false) {
    if (target.isWindow) {
      const docEl = document.scrollingElement || document.documentElement;
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      const vw = excludeScrollbars ? (document.documentElement.clientWidth || winW) : winW;
      const vh = excludeScrollbars ? (document.documentElement.clientHeight || winH) : winH;
      const scrollW = Math.max(
        vw,
        docEl.scrollWidth,
        document.documentElement.scrollWidth,
        document.body ? document.body.scrollWidth : 0
      );
      const scrollH = Math.max(
        vh,
        docEl.scrollHeight,
        document.documentElement.scrollHeight,
        document.body ? document.body.scrollHeight : 0
      );
      return {
        scrollX: window.scrollX || docEl.scrollLeft || 0,
        scrollY: window.scrollY || docEl.scrollTop || 0,
        viewportWidth: vw,
        viewportHeight: vh,
        windowWidth: winW,
        windowHeight: winH,
        scrollWidth: scrollW,
        scrollHeight: scrollH
      };
    }

    const el = target.element;
    return {
      scrollX: el.scrollLeft,
      scrollY: el.scrollTop,
      viewportWidth: Math.round(el.clientWidth),
      viewportHeight: Math.round(el.clientHeight),
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
      scrollWidth: Math.max(Math.round(el.clientWidth), el.scrollWidth),
      scrollHeight: Math.max(Math.round(el.clientHeight), el.scrollHeight)
    };
  }

  // Expose scroll target helper so src/selector.js uses identical coordinates.
  window.__FULLCAPTURE_SCROLL_TARGET__ = () => {
    const target = findScrollTarget();
    const dims = readScrollState(target, true);
    return {
      isWindow: target.isWindow,
      element: target.element,
      containerRect: target.containerRect,
      ...dims
    };
  };

  function applyScroll(target, x, y) {
    if (target.isWindow) {
      window.scrollTo({ left: x, top: y, behavior: 'instant' });
    } else {
      target.element.scrollTo({ left: x, top: y, behavior: 'instant' });
    }
  }

  function injectCaptureStyle(hideScrollbars = true) {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(style);
    }
    const rules = [
      'html, body, * { scroll-behavior: auto !important; scroll-snap-type: none !important; }'
    ];
    if (hideScrollbars) {
      rules.push(
        'html, body, * { scrollbar-width: none !important; }',
        '*::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }'
      );
    }
    style.textContent = rules.join('\n');
  }

  function removeCaptureStyle() {
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function collectPositionedElements(viewportWidth, viewportHeight) {
    const stickyEls = [];
    const fixedTopEls = [];
    const fixedBottomEls = [];
    const savedStyles = new Map();

    const saveStyle = (el) => {
      if (!savedStyles.has(el)) {
        savedStyles.set(el, {
          position: el.style.getPropertyValue('position'),
          positionPriority: el.style.getPropertyPriority('position'),
          visibility: el.style.getPropertyValue('visibility'),
          visibilityPriority: el.style.getPropertyPriority('visibility')
        });
      }
    };

    const nodes = document.body ? document.body.querySelectorAll('*') : [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (SKIP_TAGS.has(el.tagName)) continue;

      const cs = getComputedStyle(el);
      const pos = cs.position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;

      if (pos === 'sticky') {
        saveStyle(el);
        stickyEls.push(el);
        continue;
      }

      // Skip full-viewport background layers behind page content.
      const isFullscreenBg =
        rect.width >= viewportWidth * 0.95 &&
        rect.height >= viewportHeight * 0.95 &&
        Number.isFinite(Number(cs.zIndex)) &&
        Number(cs.zIndex) < 0;
      if (isFullscreenBg) continue;

      saveStyle(el);
      const isBottomAnchored =
        rect.top > viewportHeight * 0.5 &&
        rect.bottom >= viewportHeight - 60 &&
        rect.height < viewportHeight * 0.5;

      if (isBottomAnchored) {
        fixedBottomEls.push(el);
      } else {
        fixedTopEls.push(el);
      }
    }

    return { stickyEls, fixedTopEls, fixedBottomEls, savedStyles };
  }

  function setFixedVisibility(state, { rowIndex, colIndex, isLastRow }) {
    const showTop = state.allowFixedTop && rowIndex === 0 && colIndex === 0;
    const showBottom = state.allowFixedBottom && isLastRow && colIndex === 0;

    for (const el of state.fixedTopEls) {
      if (showTop) {
        const orig = state.savedStyles.get(el);
        if (orig) {
          el.style.setProperty('visibility', orig.visibility, orig.visibilityPriority);
        } else {
          el.style.removeProperty('visibility');
        }
      } else {
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }

    for (const el of state.fixedBottomEls) {
      if (showBottom) {
        const orig = state.savedStyles.get(el);
        if (orig) {
          el.style.setProperty('visibility', orig.visibility, orig.visibilityPriority);
        } else {
          el.style.removeProperty('visibility');
        }
      } else {
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  }

  function nextAnimationFrames(count = 2) {
    return new Promise((resolve) => {
      let left = count;
      const step = () => {
        left -= 1;
        if (left <= 0) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function waitForVisibleImages(timeoutMs = 350) {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const imgs = document.querySelectorAll('img');
    const pending = [];

    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (img.complete && img.naturalWidth > 0) continue;
      if (!img.currentSrc && !img.src) continue;
      const rect = img.getBoundingClientRect();
      if (rect.bottom < -50 || rect.top > vh + 50 || rect.right < -50 || rect.left > vw + 50) {
        continue;
      }
      if (typeof img.decode === 'function') {
        pending.push(img.decode().catch(() => {}));
      } else {
        pending.push(
          new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          })
        );
      }
    }

    if (pending.length === 0) return;
    await Promise.race([Promise.all(pending), sleep(timeoutMs)]);
  }

  function cleanupSession() {
    if (!sessionState) {
      removeCaptureStyle();
      return { ok: true };
    }

    const state = sessionState;
    sessionState = null;

    for (const [el, orig] of state.savedStyles.entries()) {
      try {
        if (orig.position) {
          el.style.setProperty('position', orig.position, orig.positionPriority);
        } else {
          el.style.removeProperty('position');
        }
        if (orig.visibility) {
          el.style.setProperty('visibility', orig.visibility, orig.visibilityPriority);
        } else {
          el.style.removeProperty('visibility');
        }
      } catch {
        // Element may have been detached from DOM
      }
    }

    removeCaptureStyle();
    try {
      applyScroll(state.target, state.origScrollX, state.origScrollY);
    } catch {
      // Ignore if target was removed
    }

    return { ok: true };
  }

  async function handlePrepare(msg = {}) {
    if (sessionState) {
      cleanupSession();
    }

    const region = msg.region || null;
    const hasRegion = Boolean(region);

    const initialTarget = findScrollTarget();
    const origPos = readScrollState(initialTarget, hasRegion);

    // For region captures, keep scrollbars intact so centered columns never shift horizontally.
    injectCaptureStyle(!hasRegion);
    await nextAnimationFrames(2);

    // Re-measure after style injection so dimensions match what will be captured.
    const target = findScrollTarget();
    if (!hasRegion) {
      applyScroll(target, 0, 0);
      await nextAnimationFrames(2);
    }

    const dims = readScrollState(target, hasRegion);
    const positioned = collectPositionedElements(dims.viewportWidth, dims.viewportHeight);

    // Keep sticky elements in natural document flow so they never repeat across tiles.
    for (const el of positioned.stickyEls) {
      el.style.setProperty('position', 'relative', 'important');
    }

    const allowFixedTop = !hasRegion || (region.top <= 5 && region.left <= 5);
    const allowFixedBottom = !hasRegion || (region.top + region.height >= dims.scrollHeight - 5);

    sessionState = {
      target,
      hasRegion,
      allowFixedTop,
      allowFixedBottom,
      origScrollX: origPos.scrollX,
      origScrollY: origPos.scrollY,
      ...positioned
    };

    const isSingleRow = hasRegion
      ? region.height <= dims.viewportHeight + 2
      : dims.scrollHeight <= dims.viewportHeight + 2;
    setFixedVisibility(sessionState, { rowIndex: 0, colIndex: 0, isLastRow: isSingleRow });
    await nextAnimationFrames(2);
    await waitForVisibleImages(350);

    const finalDims = readScrollState(target, hasRegion);
    return {
      ok: true,
      ...finalDims,
      devicePixelRatio: window.devicePixelRatio || 1,
      usingInnerContainer: !target.isWindow,
      containerRect: target.containerRect
    };
  }

  async function handleScrollTo(msg) {
    if (!sessionState) {
      return { ok: false, error: 'Capture session not prepared in page.' };
    }

    setFixedVisibility(sessionState, {
      rowIndex: msg.rowIndex,
      colIndex: msg.colIndex,
      isLastRow: Boolean(msg.isLastRow)
    });

    applyScroll(sessionState.target, msg.x, msg.y);
    await nextAnimationFrames(2);
    await sleep(60);
    await waitForVisibleImages(350);
    await nextAnimationFrames(1);

    const dims = readScrollState(sessionState.target, sessionState.hasRegion);
    return {
      ok: true,
      ...dims
    };
  }

  function handleInspect() {
    const target = findScrollTarget();
    const dims = readScrollState(target, false);
    return {
      ok: true,
      ...dims,
      devicePixelRatio: window.devicePixelRatio || 1,
      usingInnerContainer: !target.isWindow,
      title: document.title || ''
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'content') return false;

    if (message.type === 'content:inspect') {
      sendResponse(handleInspect());
      return false;
    }

    if (message.type === 'content:prepare') {
      handlePrepare(message)
        .then(sendResponse)
        .catch((err) => {
          cleanupSession();
          sendResponse({ ok: false, error: err?.message || String(err) });
        });
      return true;
    }

    if (message.type === 'content:scrollTo') {
      handleScrollTo(message)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    if (message.type === 'content:cleanup') {
      sendResponse(cleanupSession());
      return false;
    }

    return false;
  });
})();
