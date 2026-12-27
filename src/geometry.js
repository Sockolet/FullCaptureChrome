/**
 * Pure geometry and filename helpers for scroll-and-stitch capture.
 * Designed for zero seam drift across arbitrary DPR / browser zoom levels.
 */

export const DEFAULT_OVERLAP_CSS = 2;
export const MAX_SAFE_CSS_HEIGHT = 500_000;
export const MAX_SAFE_CSS_WIDTH = 100_000;

/**
 * Compute sorted scroll positions along one axis so consecutive tiles overlap by
 * `overlapCss` pixels (preventing 1px rounding gaps at fractional DPR/zoom)
 * and the final position lands cleanly at `maxScroll`.
 *
 * @param {number} totalCss - Total scrollable size (e.g. scrollHeight)
 * @param {number} viewportCss - Visible viewport size (e.g. innerHeight)
 * @param {number} [overlapCss=2] - Safety overlap in CSS pixels
 * @returns {number[]} Ordered scroll offsets in CSS pixels
 */
export function computeAxisPositions(totalCss, viewportCss, overlapCss = DEFAULT_OVERLAP_CSS) {
  if (viewportCss <= 0 || totalCss <= 0) return [0];
  const maxScroll = Math.max(0, Math.ceil(totalCss - viewportCss));
  if (maxScroll === 0) return [0];

  const effectiveOverlap = viewportCss > overlapCss * 2 ? overlapCss : 0;
  const step = Math.max(1, Math.floor(viewportCss - effectiveOverlap));

  const positions = [0];
  let next = step;
  while (next < maxScroll) {
    positions.push(next);
    next += step;
  }
  if (positions[positions.length - 1] !== maxScroll) {
    positions.push(maxScroll);
  }
  return positions;
}

/**
 * Compute sorted scroll positions along one axis to cover a sub-region
 * `[regionStartCss, regionStartCss + regionSizeCss)` within a document of size `totalCss`.
 *
 * @param {object} params
 * @param {number} params.totalCss - Total scrollable document size along axis
 * @param {number} params.viewportCss - Usable visible viewport size along axis
 * @param {number} [params.regionStartCss=0] - Start coordinate of selected region
 * @param {number} [params.regionSizeCss=totalCss] - Size of selected region
 * @param {number} [params.overlapCss=2] - Safety overlap in CSS pixels
 * @returns {number[]} Ordered scroll offsets in CSS pixels
 */
export function computeRegionAxisPositions({
  totalCss,
  viewportCss,
  regionStartCss = 0,
  regionSizeCss = totalCss,
  overlapCss = DEFAULT_OVERLAP_CSS
}) {
  if (viewportCss <= 0 || totalCss <= 0 || regionSizeCss <= 0) return [0];

  const maxScroll = Math.max(0, Math.ceil(totalCss - viewportCss));
  const clampedStart = Math.max(0, Math.min(regionStartCss, totalCss));
  const clampedEnd = Math.max(clampedStart, Math.min(clampedStart + regionSizeCss, totalCss));
  const span = clampedEnd - clampedStart;

  // Entire region fits inside a single viewport width/height.
  if (span <= viewportCss) {
    // If region already fits within [0, viewportCss], avoid unnecessary scroll.
    if (clampedEnd <= viewportCss) {
      return [0];
    }
    return [Math.min(maxScroll, Math.floor(clampedStart))];
  }

  const effectiveOverlap = viewportCss > overlapCss * 2 ? overlapCss : 0;
  const step = Math.max(1, Math.floor(viewportCss - effectiveOverlap));

  const firstPos = Math.min(maxScroll, Math.floor(clampedStart));
  const lastPos = Math.min(maxScroll, Math.max(firstPos, Math.ceil(clampedEnd - viewportCss)));

  const positions = [firstPos];
  let next = firstPos + step;
  while (next < lastPos) {
    positions.push(next);
    next += step;
  }
  if (positions[positions.length - 1] !== lastPos) {
    positions.push(lastPos);
  }
  return positions;
}

/**
 * Clamp a user-selected document region safely within document bounds.
 */
export function clampRegion(region, totalCssWidth, totalCssHeight) {
  const maxW = Math.max(1, Math.min(totalCssWidth, MAX_SAFE_CSS_WIDTH));
  const maxH = Math.max(1, Math.min(totalCssHeight, MAX_SAFE_CSS_HEIGHT));
  const left = Math.max(0, Math.min(Math.round(region.left || 0), maxW - 1));
  const top = Math.max(0, Math.min(Math.round(region.top || 0), maxH - 1));
  const width = Math.max(1, Math.min(Math.round(region.width || maxW), maxW - left));
  const height = Math.max(1, Math.min(Math.round(region.height || maxH), maxH - top));
  return { left, top, width, height };
}

/**
 * Compute the exact non-overlapping crop slice for a tile along one axis.
 *
 * Uses global output coordinate mapping relative to `regionStartCss`
 * so rounding errors never accumulate across dozens or hundreds of tiles,
 * and sub-regions (e.g. centered newspaper articles) crop cleanly on all edges.
 *
 * @param {object} params
 * @param {number} params.actualScrollCss - Actual scroll offset reported by browser after scrolling
 * @param {number} params.tileOutSize - Output pixel size of this tile along the axis
 * @param {number} params.outScale - Output pixels per CSS pixel
 * @param {number} params.writtenOut - Output pixels already written along this axis
 * @param {number} params.totalOutSize - Target total output pixel size along this axis
 * @param {number} [params.regionStartCss=0] - Start coordinate of selected region in CSS px
 * @returns {{ srcOffset: number, copySize: number, nextWrittenOut: number }}
 */
export function computeAxisSlice({
  actualScrollCss,
  tileOutSize,
  outScale,
  writtenOut,
  totalOutSize,
  regionStartCss = 0
}) {
  const tileStartOut = Math.round((actualScrollCss - regionStartCss) * outScale);
  const rawEndOut = tileStartOut + tileOutSize;
  const clampedEndOut = Math.min(rawEndOut, totalOutSize);

  const srcOffset = Math.max(0, writtenOut - tileStartOut);
  if (srcOffset >= tileOutSize) {
    return { srcOffset: tileOutSize, copySize: 0, nextWrittenOut: writtenOut };
  }

  const destStartOut = tileStartOut + srcOffset;
  const copySize = Math.max(0, clampedEndOut - destStartOut);

  return {
    srcOffset,
    copySize,
    nextWrittenOut: writtenOut + copySize
  };
}

/**
 * Compute output scale factor given empirical capture scale and user resolution mode.
 *
 * @param {number} captureScale - Captured bitmap pixels per CSS pixel
 * @param {'1x'|'native'} resolutionMode
 * @returns {number} Output pixels per CSS pixel
 */
export function resolveOutputScale(captureScale, resolutionMode) {
  if (resolutionMode === '1x') {
    return 1;
  }
  return captureScale > 0 ? captureScale : 1;
}

/**
 * Estimate output PNG pixel dimensions for display in the popup before capture starts.
 */
export function estimateOutputDimensions({
  scrollWidth,
  scrollHeight,
  devicePixelRatio,
  resolutionMode
}) {
  const scale = resolveOutputScale(devicePixelRatio || 1, resolutionMode);
  const width = Math.max(1, Math.round(scrollWidth * scale));
  const height = Math.max(1, Math.round(scrollHeight * scale));
  return { width, height, scale };
}

/**
 * Build a safe download filename from a page URL, timestamp, and optional part index.
 */
export function buildFilename({ url, timestamp = new Date(), partIndex = null, isSplit = false }) {
  let base = 'fullpage';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const pathPart = parsed.pathname
      .replace(/^\/+|\/+$/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .slice(0, 40);
    base = pathPart ? `${host}-${pathPart}` : host;
  } catch {
    base = 'fullpage';
  }

  base = base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'fullpage';
  base = base.slice(0, 64);

  const pad2 = (n) => String(n).padStart(2, '0');
  const stamp = [
    timestamp.getFullYear(),
    pad2(timestamp.getMonth() + 1),
    pad2(timestamp.getDate()),
    '-',
    pad2(timestamp.getHours()),
    pad2(timestamp.getMinutes()),
    pad2(timestamp.getSeconds())
  ].join('');

  if (isSplit && partIndex !== null) {
    const partStr = String(partIndex).padStart(2, '0');
    return `${base}-${stamp}-part${partStr}.png`;
  }
  return `${base}-${stamp}.png`;
}

/**
 * Format byte count into human-readable MB / KB string.
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
