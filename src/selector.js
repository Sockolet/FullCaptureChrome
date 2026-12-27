(() => {
  if (window.__FULLCAPTURE_SELECTOR_INSTALLED__) {
    return;
  }
  window.__FULLCAPTURE_SELECTOR_INSTALLED__ = true;

  const HOST_ID = '__fcc_selector_host__';
  const MIN_SIZE = 16;

  let active = null;

  function getScrollMetrics() {
    const helper = window.__FULLCAPTURE_SCROLL_TARGET__;
    if (typeof helper === 'function') {
      return helper();
    }
    const docEl = document.scrollingElement || document.documentElement;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    return {
      isWindow: true,
      element: docEl,
      scrollX: window.scrollX || docEl.scrollLeft || 0,
      scrollY: window.scrollY || docEl.scrollTop || 0,
      viewportWidth: vw,
      viewportHeight: vh,
      scrollWidth: Math.max(vw, docEl.scrollWidth, document.body ? document.body.scrollWidth : 0),
      scrollHeight: Math.max(vh, docEl.scrollHeight, document.body ? document.body.scrollHeight : 0),
      containerRect: null
    };
  }

  function clientToDoc(clientX, clientY, metrics) {
    if (metrics.isWindow) {
      return {
        x: clientX + metrics.scrollX,
        y: clientY + metrics.scrollY
      };
    }
    return {
      x: clientX - metrics.containerRect.left + metrics.scrollX,
      y: clientY - metrics.containerRect.top + metrics.scrollY
    };
  }

  function docToClient(docX, docY, metrics) {
    if (metrics.isWindow) {
      return {
        x: docX - metrics.scrollX,
        y: docY - metrics.scrollY
      };
    }
    return {
      x: metrics.containerRect.left + docX - metrics.scrollX,
      y: metrics.containerRect.top + docY - metrics.scrollY
    };
  }

  function elementToDocRect(el, metrics) {
    const rect = el.getBoundingClientRect();
    const topLeft = clientToDoc(rect.left, rect.top, metrics);
    return clampRect(
      {
        left: topLeft.x,
        top: topLeft.y,
        width: rect.width,
        height: rect.height
      },
      metrics
    );
  }

  function clampRect(rect, metrics) {
    const maxW = Math.max(MIN_SIZE, metrics.scrollWidth);
    const maxH = Math.max(MIN_SIZE, metrics.scrollHeight);
    let left = Math.round(rect.left);
    let top = Math.round(rect.top);
    let right = Math.round(rect.left + rect.width);
    let bottom = Math.round(rect.top + rect.height);

    left = Math.max(0, Math.min(left, maxW - MIN_SIZE));
    top = Math.max(0, Math.min(top, maxH - MIN_SIZE));
    right = Math.max(left + MIN_SIZE, Math.min(right, maxW));
    bottom = Math.max(top + MIN_SIZE, Math.min(bottom, maxH));

    return {
      left,
      top,
      width: right - left,
      height: bottom - top
    };
  }

  function describeElement(el) {
    if (!el || !el.tagName) return '';
    let label = el.tagName.toLowerCase();
    if (el.id) {
      label += `#${el.id.slice(0, 20)}`;
    } else if (typeof el.className === 'string' && el.className.trim()) {
      const firstClass = el.className.trim().split(/\s+/)[0];
      if (firstClass) label += `.${firstClass.slice(0, 22)}`;
    }
    return label;
  }

  function nextAnimationFrames(count = 2) {
    return new Promise((resolve) => {
      let left = count;
      const tick = () => {
        left -= 1;
        if (left <= 0) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  function buildStyles() {
    return `
      :host {
        all: initial;
      }
      .root {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        user-select: none;
      }
      .veil {
        position: fixed;
        background: rgba(15, 23, 42, 0.45);
        pointer-events: none;
        display: none;
      }
      .box {
        position: fixed;
        border: 2px solid #2563eb;
        box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.75) inset;
        pointer-events: none;
        display: none;
        box-sizing: border-box;
      }
      .box.picking {
        background: rgba(37, 99, 235, 0.12);
        border-style: dashed;
      }
      .hover-badge {
        position: fixed;
        background: #0f172a;
        color: #f8fafc;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 5px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
        white-space: nowrap;
        pointer-events: none;
        display: none;
        font-variant-numeric: tabular-nums;
      }
      .handle {
        position: fixed;
        pointer-events: auto;
        display: none;
        z-index: 2;
      }
      .handle-edge-n, .handle-edge-s {
        height: 12px;
        cursor: ns-resize;
      }
      .handle-edge-e, .handle-edge-w {
        width: 12px;
        cursor: ew-resize;
      }
      .handle-edge-n::after, .handle-edge-s::after {
        content: "";
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        width: 42px;
        height: 6px;
        border-radius: 999px;
        background: #2563eb;
        border: 1.5px solid #ffffff;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
      }
      .handle-edge-e::after, .handle-edge-w::after {
        content: "";
        position: absolute;
        left: 50%;
        top: 50%;
        transform: translate(-50%, -50%);
        width: 6px;
        height: 42px;
        border-radius: 999px;
        background: #2563eb;
        border: 1.5px solid #ffffff;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
      }
      .handle-corner {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #2563eb;
        border: 2px solid #ffffff;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
        transform: translate(-50%, -50%);
      }
      .handle-nw, .handle-se { cursor: nwse-resize; }
      .handle-ne, .handle-sw { cursor: nesw-resize; }

      .cut-line {
        position: fixed;
        left: 0;
        right: 0;
        height: 0;
        border-top: 2px dashed #ef4444;
        pointer-events: none;
        display: none;
        z-index: 3;
      }
      .cut-label {
        position: fixed;
        left: 50%;
        transform: translateX(-50%);
        background: #ef4444;
        color: #ffffff;
        font-size: 11px;
        font-weight: 700;
        padding: 3px 10px;
        border-radius: 999px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
        pointer-events: none;
        display: none;
        z-index: 3;
        white-space: nowrap;
      }

      .hud {
        position: fixed;
        bottom: 18px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        justify-content: center;
        gap: 6px;
        max-width: calc(100vw - 24px);
        padding: 8px 12px;
        border-radius: 12px;
        background: rgba(15, 23, 42, 0.94);
        color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.28);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(8px);
        z-index: 4;
      }
      .hud-status {
        font-size: 12px;
        font-weight: 600;
        color: #e2e8f0;
        padding: 0 6px 0 2px;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .hud-sep {
        width: 1px;
        height: 18px;
        background: rgba(148, 163, 184, 0.25);
      }
      .hud-btn {
        appearance: none;
        border: 1px solid rgba(148, 163, 184, 0.3);
        background: rgba(30, 41, 59, 0.9);
        color: #f8fafc;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        padding: 5px 10px;
        border-radius: 7px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.12s, border-color 0.12s;
      }
      .hud-btn:hover:not(:disabled) {
        background: #334155;
        border-color: rgba(148, 163, 184, 0.55);
      }
      .hud-btn:disabled {
        opacity: 0.4;
        cursor: not-allowed;
      }
      .hud-btn.active {
        background: #ef4444;
        border-color: #f87171;
        color: #ffffff;
      }
      .hud-btn.primary {
        background: #2563eb;
        border-color: #3b82f6;
        color: #ffffff;
      }
      .hud-btn.primary:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .hud-btn.cancel {
        background: transparent;
        border-color: transparent;
        color: #cbd5e1;
      }
      .hud-btn.cancel:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
      }
      .hidden {
        display: none !important;
      }
    `;
  }

  function destroySelector() {
    if (!active) return;
    const state = active;
    active = null;

    if (state.autoScrollRaf) {
      cancelAnimationFrame(state.autoScrollRaf);
    }
    if (state.renderRaf) {
      cancelAnimationFrame(state.renderRaf);
    }

    for (const [target, type, fn, opts] of state.listeners) {
      target.removeEventListener(type, fn, opts);
    }

    document.documentElement.style.cursor = state.origCursor;
    state.host.remove();
  }

  function startSelector() {
    if (active) {
      destroySelector();
    }

    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildStyles();
    shadow.appendChild(styleEl);

    const root = document.createElement('div');
    root.className = 'root';
    root.innerHTML = `
      <div class="veil" data-veil="top"></div>
      <div class="veil" data-veil="bottom"></div>
      <div class="veil" data-veil="left"></div>
      <div class="veil" data-veil="right"></div>
      <div class="box"></div>
      <div class="hover-badge"></div>
      <div class="handle handle-edge-n" data-handle="n"></div>
      <div class="handle handle-edge-s" data-handle="s"></div>
      <div class="handle handle-edge-e" data-handle="e"></div>
      <div class="handle handle-edge-w" data-handle="w"></div>
      <div class="handle handle-corner handle-nw" data-handle="nw"></div>
      <div class="handle handle-corner handle-ne" data-handle="ne"></div>
      <div class="handle handle-corner handle-sw" data-handle="sw"></div>
      <div class="handle handle-corner handle-se" data-handle="se"></div>
      <div class="cut-line"></div>
      <div class="cut-label"></div>
      <div class="hud">
        <span class="hud-status" data-el="status">Click any article or section to select</span>
        <span class="hud-sep"></span>
        <button type="button" class="hud-btn" data-action="parent" title="Expand to parent element (Up arrow)">↑ Parent</button>
        <button type="button" class="hud-btn" data-action="child" title="Shrink to previous child element (Down arrow)">↓ Child</button>
        <button type="button" class="hud-btn" data-action="cut-top" title="Scroll and click to set exact top edge">Set Top</button>
        <button type="button" class="hud-btn" data-action="cut-bottom" title="Scroll and click to set exact bottom edge (cut comments/footer)">Set Bottom</button>
        <button type="button" class="hud-btn" data-action="draw" title="Click and drag to draw a custom box">Draw Box</button>
        <button type="button" class="hud-btn" data-action="pick" title="Hover and click an element on the page">Pick Element</button>
        <button type="button" class="hud-btn primary" data-action="capture" title="Capture selected area (Enter)">Capture</button>
        <button type="button" class="hud-btn cancel" data-action="cancel" title="Cancel (Esc)">Cancel</button>
      </div>
    `;
    shadow.appendChild(root);
    (document.documentElement || document.body).appendChild(host);

    const q = (sel) => shadow.querySelector(sel);
    const ui = {
      veils: {
        top: q('[data-veil="top"]'),
        bottom: q('[data-veil="bottom"]'),
        left: q('[data-veil="left"]'),
        right: q('[data-veil="right"]')
      },
      box: q('.box'),
      hoverBadge: q('.hover-badge'),
      handles: Array.from(shadow.querySelectorAll('.handle')),
      cutLine: q('.cut-line'),
      cutLabel: q('.cut-label'),
      hud: q('.hud'),
      status: q('[data-el="status"]'),
      btnParent: q('[data-action="parent"]'),
      btnChild: q('[data-action="child"]'),
      btnCutTop: q('[data-action="cut-top"]'),
      btnCutBottom: q('[data-action="cut-bottom"]'),
      btnDraw: q('[data-action="draw"]'),
      btnPick: q('[data-action="pick"]'),
      btnCapture: q('[data-action="capture"]'),
      btnCancel: q('[data-action="cancel"]')
    };

    const state = {
      host,
      shadow,
      ui,
      mode: 'pick', // 'pick' | 'draw' | 'adjust' | 'cut-top' | 'cut-bottom'
      region: null, // { left, top, width, height } in document/scroll-content CSS px
      hoverEl: null,
      hoverRect: null,
      pickedEl: null,
      childHistory: [],
      drag: null, // { kind: 'handle'|'draw', handle?, startDocX, startDocY, origRegion, lastClientX, lastClientY }
      cutClientY: null,
      origCursor: document.documentElement.style.cursor,
      listeners: [],
      renderRaf: 0,
      autoScrollRaf: 0
    };
    active = state;

    const addListener = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      state.listeners.push([target, type, fn, opts]);
    };

    function isInsideHost(event) {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      return path.includes(host) || event.target === host;
    }

    function updateHud() {
      const { mode, region, pickedEl, childHistory, hoverEl, hoverRect } = state;

      const isAdjust = mode === 'adjust';
      const isCut = mode === 'cut-top' || mode === 'cut-bottom';
      const isPick = mode === 'pick';
      const isDraw = mode === 'draw';

      ui.btnParent.classList.toggle('hidden', !isAdjust || !pickedEl);
      ui.btnChild.classList.toggle('hidden', !isAdjust || !pickedEl);
      if (pickedEl) {
        ui.btnParent.disabled = !findNextExpandableParent(pickedEl, getScrollMetrics());
        ui.btnChild.disabled = childHistory.length === 0;
      }

      ui.btnCutTop.classList.toggle('hidden', !(isAdjust || isCut));
      ui.btnCutBottom.classList.toggle('hidden', !(isAdjust || isCut));
      ui.btnCutTop.classList.toggle('active', mode === 'cut-top');
      ui.btnCutBottom.classList.toggle('active', mode === 'cut-bottom');

      ui.btnDraw.classList.toggle('hidden', isDraw || isCut);
      ui.btnPick.classList.toggle('hidden', isPick || isCut);
      ui.btnCapture.classList.toggle('hidden', !region || isCut);

      if (isPick) {
        if (hoverRect) {
          const tag = describeElement(hoverEl);
          ui.status.textContent = `${tag} · ${Math.round(hoverRect.width).toLocaleString()} × ${Math.round(hoverRect.height).toLocaleString()} px`;
        } else {
          ui.status.textContent = 'Hover & click an article or section to select';
        }
        document.documentElement.style.cursor = 'crosshair';
      } else if (isDraw) {
        ui.status.textContent = region
          ? `${region.width.toLocaleString()} × ${region.height.toLocaleString()} px`
          : 'Click & drag to draw capture area';
        document.documentElement.style.cursor = 'crosshair';
      } else if (mode === 'cut-top') {
        ui.status.textContent = 'Scroll & click where the TOP edge should start';
        document.documentElement.style.cursor = 'row-resize';
      } else if (mode === 'cut-bottom') {
        ui.status.textContent = 'Scroll & click where the BOTTOM edge should stop';
        document.documentElement.style.cursor = 'row-resize';
      } else if (isAdjust && region) {
        ui.status.textContent = `${region.width.toLocaleString()} × ${region.height.toLocaleString()} px`;
        document.documentElement.style.cursor = state.origCursor;
      }
    }

    function hideOverlayVisuals() {
      for (const v of Object.values(ui.veils)) v.style.display = 'none';
      ui.box.style.display = 'none';
      ui.hoverBadge.style.display = 'none';
      for (const h of ui.handles) h.style.display = 'none';
      ui.cutLine.style.display = 'none';
      ui.cutLabel.style.display = 'none';
    }

    function renderOverlay() {
      state.renderRaf = 0;
      const metrics = getScrollMetrics();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = state.mode === 'pick' ? state.hoverRect : state.region;

      if (!rect) {
        hideOverlayVisuals();
        updateHud();
        return;
      }

      const tl = docToClient(rect.left, rect.top, metrics);
      const br = docToClient(rect.left + rect.width, rect.top + rect.height, metrics);

      // Visible intersection with viewport for crisp mask/box drawing
      const visLeft = Math.max(0, Math.min(vw, tl.x));
      const visTop = Math.max(0, Math.min(vh, tl.y));
      const visRight = Math.max(0, Math.min(vw, br.x));
      const visBottom = Math.max(0, Math.min(vh, br.y));
      const visW = Math.max(0, visRight - visLeft);
      const visH = Math.max(0, visBottom - visTop);

      // 4 dimmed veils around the selected box
      const setRect = (el, l, t, w, h) => {
        if (w <= 0 || h <= 0) {
          el.style.display = 'none';
          return;
        }
        el.style.display = 'block';
        el.style.left = `${l}px`;
        el.style.top = `${t}px`;
        el.style.width = `${w}px`;
        el.style.height = `${h}px`;
      };

      setRect(ui.veils.top, 0, 0, vw, visTop);
      setRect(ui.veils.bottom, 0, visBottom, vw, vh - visBottom);
      setRect(ui.veils.left, 0, visTop, visLeft, visH);
      setRect(ui.veils.right, visRight, visTop, vw - visRight, visH);

      // Selection box (clamped slightly outside viewport so invisible borders don't appear wrongly)
      if (visW > 0 && visH > 0) {
        const boxL = Math.max(-4, tl.x);
        const boxT = Math.max(-4, tl.y);
        const boxR = Math.min(vw + 4, br.x);
        const boxB = Math.min(vh + 4, br.y);
        ui.box.style.display = 'block';
        ui.box.classList.toggle('picking', state.mode === 'pick');
        ui.box.style.left = `${boxL}px`;
        ui.box.style.top = `${boxT}px`;
        ui.box.style.width = `${Math.max(0, boxR - boxL)}px`;
        ui.box.style.height = `${Math.max(0, boxB - boxT)}px`;
      } else {
        ui.box.style.display = 'none';
      }

      // Hover label pill in pick mode
      if (state.mode === 'pick' && state.hoverEl && visW > 0 && visH > 0) {
        ui.hoverBadge.style.display = 'block';
        ui.hoverBadge.textContent = `${describeElement(state.hoverEl)} · ${rect.width.toLocaleString()} × ${rect.height.toLocaleString()} px`;
        const badgeTop = visTop >= 28 ? visTop - 26 : visTop + 6;
        const badgeLeft = Math.max(8, Math.min(vw - 220, visLeft));
        ui.hoverBadge.style.left = `${badgeLeft}px`;
        ui.hoverBadge.style.top = `${badgeTop}px`;
      } else {
        ui.hoverBadge.style.display = 'none';
      }

      // Resize handles in adjust mode (only show edges currently on screen!)
      const showHandles = state.mode === 'adjust';
      for (const h of ui.handles) {
        const type = h.dataset.handle;
        if (!showHandles) {
          h.style.display = 'none';
          continue;
        }
        const onTop = tl.y >= -6 && tl.y <= vh + 6 && visW > 0;
        const onBottom = br.y >= -6 && br.y <= vh + 6 && visW > 0;
        const onLeft = tl.x >= -6 && tl.x <= vw + 6 && visH > 0;
        const onRight = br.x >= -6 && br.x <= vw + 6 && visH > 0;

        if (type === 'n' && onTop) {
          h.style.display = 'block';
          h.style.left = `${visLeft}px`;
          h.style.top = `${tl.y - 6}px`;
          h.style.width = `${visW}px`;
        } else if (type === 's' && onBottom) {
          h.style.display = 'block';
          h.style.left = `${visLeft}px`;
          h.style.top = `${br.y - 6}px`;
          h.style.width = `${visW}px`;
        } else if (type === 'w' && onLeft) {
          h.style.display = 'block';
          h.style.left = `${tl.x - 6}px`;
          h.style.top = `${visTop}px`;
          h.style.height = `${visH}px`;
        } else if (type === 'e' && onRight) {
          h.style.display = 'block';
          h.style.left = `${br.x - 6}px`;
          h.style.top = `${visTop}px`;
          h.style.height = `${visH}px`;
        } else if (type === 'nw' && onTop && onLeft) {
          h.style.display = 'block';
          h.style.left = `${tl.x}px`;
          h.style.top = `${tl.y}px`;
        } else if (type === 'ne' && onTop && onRight) {
          h.style.display = 'block';
          h.style.left = `${br.x}px`;
          h.style.top = `${tl.y}px`;
        } else if (type === 'sw' && onBottom && onLeft) {
          h.style.display = 'block';
          h.style.left = `${tl.x}px`;
          h.style.top = `${br.y}px`;
        } else if (type === 'se' && onBottom && onRight) {
          h.style.display = 'block';
          h.style.left = `${br.x}px`;
          h.style.top = `${br.y}px`;
        } else {
          h.style.display = 'none';
        }
      }

      // Cut-top / Cut-bottom horizontal guide line
      if ((state.mode === 'cut-top' || state.mode === 'cut-bottom') && state.cutClientY !== null) {
        const cy = Math.max(0, Math.min(vh, state.cutClientY));
        ui.cutLine.style.display = 'block';
        ui.cutLine.style.top = `${cy}px`;
        ui.cutLabel.style.display = 'block';
        ui.cutLabel.textContent =
          state.mode === 'cut-top'
            ? 'Click to set TOP edge here'
            : 'Click to set BOTTOM edge here';
        ui.cutLabel.style.top = `${cy > 34 ? cy - 28 : cy + 8}px`;
      } else {
        ui.cutLine.style.display = 'none';
        ui.cutLabel.style.display = 'none';
      }

      updateHud();
    }

    function scheduleRender() {
      if (!state.renderRaf) {
        state.renderRaf = requestAnimationFrame(renderOverlay);
      }
    }

    function findNextExpandableParent(el, metrics) {
      if (!el) return null;
      const cur = elementToDocRect(el, metrics);
      let p = el.parentElement;
      while (p && p !== document.documentElement) {
        const pr = elementToDocRect(p, metrics);
        if (
          pr.width > cur.width + 2 ||
          pr.height > cur.height + 2 ||
          pr.left < cur.left - 2 ||
          pr.top < cur.top - 2
        ) {
          return p;
        }
        p = p.parentElement;
      }
      return null;
    }

    function expandToParent() {
      if (!state.pickedEl) return;
      const metrics = getScrollMetrics();
      const next = findNextExpandableParent(state.pickedEl, metrics);
      if (!next) return;
      state.childHistory.push(state.pickedEl);
      state.pickedEl = next;
      state.region = elementToDocRect(next, metrics);
      scheduleRender();
    }

    function shrinkToChild() {
      if (state.childHistory.length === 0) return;
      const prev = state.childHistory.pop();
      state.pickedEl = prev;
      state.region = elementToDocRect(prev, getScrollMetrics());
      scheduleRender();
    }

    function applyDragAt(clientX, clientY) {
      if (!state.drag) return;
      const metrics = getScrollMetrics();
      const pt = clientToDoc(clientX, clientY, metrics);

      if (state.drag.kind === 'draw') {
        const left = Math.min(state.drag.startDocX, pt.x);
        const top = Math.min(state.drag.startDocY, pt.y);
        const width = Math.max(MIN_SIZE, Math.abs(pt.x - state.drag.startDocX));
        const height = Math.max(MIN_SIZE, Math.abs(pt.y - state.drag.startDocY));
        state.region = clampRect({ left, top, width, height }, metrics);
        scheduleRender();
        return;
      }

      const o = state.drag.origRegion;
      let left = o.left;
      let top = o.top;
      let right = o.left + o.width;
      let bottom = o.top + o.height;
      const h = state.drag.handle;

      if (h.includes('n')) top = Math.min(pt.y, bottom - MIN_SIZE);
      if (h.includes('s')) bottom = Math.max(pt.y, top + MIN_SIZE);
      if (h.includes('w')) left = Math.min(pt.x, right - MIN_SIZE);
      if (h.includes('e')) right = Math.max(pt.x, left + MIN_SIZE);

      state.pickedEl = null;
      state.childHistory = [];
      state.region = clampRect(
        { left, top, width: right - left, height: bottom - top },
        metrics
      );
      scheduleRender();
    }

    function autoScrollLoop() {
      state.autoScrollRaf = 0;
      if (!state.drag) return;
      const edge = 48;
      const vh = window.innerHeight;
      const y = state.drag.lastClientY;
      let dy = 0;
      if (y < edge) dy = -Math.ceil(((edge - y) / edge) * 18);
      else if (y > vh - edge) dy = Math.ceil(((y - (vh - edge)) / edge) * 18);

      if (dy !== 0) {
        const metrics = getScrollMetrics();
        if (metrics.isWindow) {
          window.scrollBy(0, dy);
        } else {
          metrics.element.scrollTop += dy;
        }
        applyDragAt(state.drag.lastClientX, state.drag.lastClientY);
      }
      state.autoScrollRaf = requestAnimationFrame(autoScrollLoop);
    }

    async function confirmCapture() {
      if (!state.region) return;
      const finalRegion = { ...state.region };
      destroySelector();
      await nextAnimationFrames(2);
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'selector:capture',
        region: finalRegion
      });
    }

    function cancelSelector() {
      destroySelector();
      chrome.runtime.sendMessage({
        target: 'background',
        type: 'selector:cancel'
      });
    }

    // HUD button interactions
    ui.hud.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      e.preventDefault();
      e.stopPropagation();

      const action = btn.dataset.action;
      if (action === 'parent') {
        expandToParent();
      } else if (action === 'child') {
        shrinkToChild();
      } else if (action === 'cut-top') {
        state.mode = state.mode === 'cut-top' ? 'adjust' : 'cut-top';
        state.cutClientY = null;
        scheduleRender();
      } else if (action === 'cut-bottom') {
        state.mode = state.mode === 'cut-bottom' ? 'adjust' : 'cut-bottom';
        state.cutClientY = null;
        scheduleRender();
      } else if (action === 'draw') {
        state.mode = 'draw';
        state.hoverEl = null;
        state.hoverRect = null;
        state.pickedEl = null;
        state.childHistory = [];
        scheduleRender();
      } else if (action === 'pick') {
        state.mode = 'pick';
        state.region = null;
        state.pickedEl = null;
        state.childHistory = [];
        scheduleRender();
      } else if (action === 'capture') {
        confirmCapture();
      } else if (action === 'cancel') {
        cancelSelector();
      }
    });

    // Resize handle drag start
    for (const handleEl of ui.handles) {
      handleEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || !state.region) return;
        e.preventDefault();
        e.stopPropagation();
        state.drag = {
          kind: 'handle',
          handle: handleEl.dataset.handle,
          origRegion: { ...state.region },
          lastClientX: e.clientX,
          lastClientY: e.clientY
        };
        if (!state.autoScrollRaf) {
          state.autoScrollRaf = requestAnimationFrame(autoScrollLoop);
        }
      });
    }

    // Window pointer/mouse handlers (capture phase so page links/buttons don't fire)
    addListener(
      window,
      'mousemove',
      (e) => {
        if (state.drag) {
          state.drag.lastClientX = e.clientX;
          state.drag.lastClientY = e.clientY;
          applyDragAt(e.clientX, e.clientY);
          return;
        }

        if (isInsideHost(e)) {
          if (state.mode === 'cut-top' || state.mode === 'cut-bottom') {
            state.cutClientY = null;
            scheduleRender();
          }
          return;
        }

        if (state.mode === 'pick') {
          const el = document.elementFromPoint(e.clientX, e.clientY);
          if (el && el !== host && el !== document.documentElement) {
            state.hoverEl = el;
            state.hoverRect = elementToDocRect(el, getScrollMetrics());
            scheduleRender();
          }
        } else if (state.mode === 'cut-top' || state.mode === 'cut-bottom') {
          state.cutClientY = e.clientY;
          scheduleRender();
        }
      },
      { capture: true, passive: true }
    );

    addListener(
      window,
      'mousedown',
      (e) => {
        if (isInsideHost(e)) return;
        if (e.button !== 0) return;

        if (state.mode === 'draw') {
          e.preventDefault();
          e.stopPropagation();
          const metrics = getScrollMetrics();
          const pt = clientToDoc(e.clientX, e.clientY, metrics);
          state.drag = {
            kind: 'draw',
            startDocX: pt.x,
            startDocY: pt.y,
            lastClientX: e.clientX,
            lastClientY: e.clientY
          };
          state.region = clampRect({ left: pt.x, top: pt.y, width: MIN_SIZE, height: MIN_SIZE }, metrics);
          scheduleRender();
          if (!state.autoScrollRaf) {
            state.autoScrollRaf = requestAnimationFrame(autoScrollLoop);
          }
        } else if (state.mode === 'pick' || state.mode === 'cut-top' || state.mode === 'cut-bottom') {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      { capture: true }
    );

    addListener(
      window,
      'mouseup',
      (e) => {
        if (state.drag) {
          e.preventDefault();
          e.stopPropagation();
          applyDragAt(e.clientX, e.clientY);
          const wasDraw = state.drag.kind === 'draw';
          state.drag = null;
          if (state.autoScrollRaf) {
            cancelAnimationFrame(state.autoScrollRaf);
            state.autoScrollRaf = 0;
          }
          if (wasDraw) {
            state.mode = 'adjust';
          }
          scheduleRender();
        }
      },
      { capture: true }
    );

    addListener(
      window,
      'click',
      (e) => {
        if (isInsideHost(e)) return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        if (state.mode === 'adjust') return;

        if (state.mode === 'pick') {
          const el = document.elementFromPoint(e.clientX, e.clientY);
          if (!el || el === host || el === document.documentElement) return;
          state.pickedEl = el;
          state.childHistory = [];
          state.region = elementToDocRect(el, getScrollMetrics());
          state.hoverEl = null;
          state.hoverRect = null;
          state.mode = 'adjust';
          scheduleRender();
        } else if (state.mode === 'cut-top' && state.region) {
          const metrics = getScrollMetrics();
          const pt = clientToDoc(e.clientX, e.clientY, metrics);
          const curBottom = state.region.top + state.region.height;
          let newTop = Math.round(pt.y);
          let newBottom = curBottom;
          if (newTop >= curBottom - MIN_SIZE) {
            newBottom = Math.min(metrics.scrollHeight, newTop + 300);
          }
          state.pickedEl = null;
          state.childHistory = [];
          state.region = clampRect(
            {
              left: state.region.left,
              top: newTop,
              width: state.region.width,
              height: newBottom - newTop
            },
            metrics
          );
          state.mode = 'adjust';
          state.cutClientY = null;
          scheduleRender();
        } else if (state.mode === 'cut-bottom' && state.region) {
          const metrics = getScrollMetrics();
          const pt = clientToDoc(e.clientX, e.clientY, metrics);
          let newTop = state.region.top;
          let newBottom = Math.round(pt.y);
          if (newBottom <= newTop + MIN_SIZE) {
            newTop = Math.max(0, newBottom - 300);
          }
          state.pickedEl = null;
          state.childHistory = [];
          state.region = clampRect(
            {
              left: state.region.left,
              top: newTop,
              width: state.region.width,
              height: newBottom - newTop
            },
            metrics
          );
          state.mode = 'adjust';
          state.cutClientY = null;
          scheduleRender();
        }
      },
      { capture: true }
    );

    addListener(
      window,
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (state.mode === 'cut-top' || state.mode === 'cut-bottom') {
            state.mode = 'adjust';
            state.cutClientY = null;
            scheduleRender();
          } else {
            cancelSelector();
          }
        } else if (e.key === 'Enter' && state.mode === 'adjust' && state.region) {
          e.preventDefault();
          e.stopPropagation();
          confirmCapture();
        } else if (e.key === 'ArrowUp' && state.mode === 'adjust' && state.pickedEl) {
          e.preventDefault();
          expandToParent();
        } else if (e.key === 'ArrowDown' && state.mode === 'adjust' && state.pickedEl) {
          e.preventDefault();
          shrinkToChild();
        }
      },
      { capture: true }
    );

    addListener(window, 'scroll', scheduleRender, { capture: true, passive: true });
    addListener(window, 'resize', scheduleRender, { passive: true });

    updateHud();
    scheduleRender();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'selector') return false;

    if (message.type === 'selector:start') {
      startSelector();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'selector:cancel') {
      destroySelector();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
