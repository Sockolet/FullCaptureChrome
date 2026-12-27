import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFilename,
  clampRegion,
  computeAxisPositions,
  computeAxisSlice,
  computeRegionAxisPositions,
  estimateOutputDimensions,
  formatBytes,
  resolveOutputScale
} from '../src/geometry.js';

test('computeAxisPositions handles single viewport and multi-screen pages', () => {
  assert.deepEqual(computeAxisPositions(800, 800), [0]);
  assert.deepEqual(computeAxisPositions(500, 800), [0]);

  const positions = computeAxisPositions(2500, 800, 2);
  // step = 798, maxScroll = 1700 => [0, 798, 1596, 1700]
  assert.deepEqual(positions, [0, 798, 1596, 1700]);
});

test('multi-tile scroll-and-stitch simulation has zero drift and zero gaps across DPRs', () => {
  const cases = [
    { scrollHeight: 45123, viewportHeight: 777, dpr: 1, mode: '1x' },
    { scrollHeight: 45123, viewportHeight: 777, dpr: 1.25, mode: 'native' },
    { scrollHeight: 45123, viewportHeight: 777, dpr: 1.5, mode: 'native' },
    { scrollHeight: 45123, viewportHeight: 777, dpr: 2, mode: 'native' },
    { scrollHeight: 45123, viewportHeight: 777, dpr: 2, mode: '1x' },
    { scrollHeight: 120000, viewportHeight: 900, dpr: 1.3333, mode: 'native' }
  ];

  for (const tc of cases) {
    const outScale = resolveOutputScale(tc.dpr, tc.mode);
    const tileOutSize = Math.round(tc.viewportHeight * outScale);
    const totalOutSize = Math.round(tc.scrollHeight * outScale);
    const maxScroll = Math.max(0, tc.scrollHeight - tc.viewportHeight);
    const positions = computeAxisPositions(tc.scrollHeight, tc.viewportHeight);

    let writtenOut = 0;
    for (const targetY of positions) {
      const actualScrollY = Math.min(targetY, maxScroll);
      const tileStartOut = Math.round(actualScrollY * outScale);
      // Every tile must start at or before writtenOut so no row is skipped!
      assert.ok(
        tileStartOut <= writtenOut,
        `Gap detected at dpr=${tc.dpr} mode=${tc.mode}: tileStart=${tileStartOut} > written=${writtenOut}`
      );

      const slice = computeAxisSlice({
        actualScrollCss: actualScrollY,
        tileOutSize,
        outScale,
        writtenOut,
        totalOutSize: Math.max(totalOutSize, tileStartOut + tileOutSize)
      });

      assert.ok(slice.srcOffset >= 0);
      assert.ok(slice.srcOffset + slice.copySize <= tileOutSize);
      writtenOut = slice.nextWrittenOut;
    }

    // Final height must match target totalOutSize within ±1px (subpixel rounding at fractional DPR)
    assert.ok(
      Math.abs(writtenOut - totalOutSize) <= 1,
      `Height drift for dpr=${tc.dpr} mode=${tc.mode}: written=${writtenOut}, expected=${totalOutSize}`
    );
  }
});

test('estimateOutputDimensions respects 1x vs native resolution', () => {
  assert.deepEqual(
    estimateOutputDimensions({
      scrollWidth: 1440,
      scrollHeight: 40000,
      devicePixelRatio: 2,
      resolutionMode: '1x'
    }),
    { width: 1440, height: 40000, scale: 1 }
  );

  assert.deepEqual(
    estimateOutputDimensions({
      scrollWidth: 1440,
      scrollHeight: 40000,
      devicePixelRatio: 2,
      resolutionMode: 'native'
    }),
    { width: 2880, height: 80000, scale: 2 }
  );
});

test('buildFilename produces sanitized filenames for single and split modes', () => {
  const ts = new Date(2026, 11, 27, 10, 5, 9);
  assert.equal(
    buildFilename({ url: 'https://www.example.com/docs/long-guide/?ref=1', timestamp: ts }),
    'example.com-docs-long-guide-20261227-100509.png'
  );
  assert.equal(
    buildFilename({
      url: 'https://example.com/',
      timestamp: ts,
      partIndex: 2,
      isSplit: true
    }),
    'example.com-20261227-100509-part02.png'
  );
});

test('formatBytes formats sizes cleanly', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15.00 MB');
});

test('computeRegionAxisPositions plans minimal scroll offsets for newspaper articles and edge cases', () => {
  // Centered 780px article inside 1440px viewport needs zero horizontal scroll
  assert.deepEqual(
    computeRegionAxisPositions({
      totalCss: 1440,
      viewportCss: 1440,
      regionStartCss: 320,
      regionSizeCss: 780
    }),
    [0]
  );

  // Article from y=450 to y=12450 inside a 45,000px newspaper page skips everything after y=12450
  const rows = computeRegionAxisPositions({
    totalCss: 45000,
    viewportCss: 900,
    regionStartCss: 450,
    regionSizeCss: 12000
  });
  assert.equal(rows[0], 450);
  assert.equal(rows[rows.length - 1], 11550); // 450 + 12000 - 900
  assert.ok(rows.length <= 15, `Expected ~14 tiles, got ${rows.length}`);

  // Short region near the bottom of the page clamps to maxScroll
  assert.deepEqual(
    computeRegionAxisPositions({
      totalCss: 20000,
      viewportCss: 900,
      regionStartCss: 19400,
      regionSizeCss: 500
    }),
    [19100]
  );
});

test('region capture simulation crops sidebars, top header, and bottom comments with zero drift', () => {
  const cases = [
    // Tall centered newspaper article excluding top banner (450px), sidebars (320px), and comments (32,000px below)
    {
      docW: 1440,
      docH: 45000,
      vw: 1425,
      vh: 860,
      region: { left: 320, top: 450, width: 780, height: 12345 },
      dpr: 1,
      mode: '1x'
    },
    {
      docW: 1440,
      docH: 45000,
      vw: 1425,
      vh: 860,
      region: { left: 320, top: 450, width: 780, height: 12345 },
      dpr: 1.5,
      mode: 'native'
    },
    {
      docW: 1440,
      docH: 45000,
      vw: 1425,
      vh: 860,
      region: { left: 320, top: 450, width: 780, height: 12345 },
      dpr: 2,
      mode: 'native'
    },
    // Short block at the very bottom of the page (tests scroll clamping when actualScrollY < region.top)
    {
      docW: 1440,
      docH: 20000,
      vw: 1425,
      vh: 900,
      region: { left: 250, top: 19400, width: 800, height: 500 },
      dpr: 1.25,
      mode: 'native'
    },
    // Wide multi-column selected region
    {
      docW: 3200,
      docH: 5000,
      vw: 1200,
      vh: 800,
      region: { left: 200, top: 300, width: 2500, height: 3400 },
      dpr: 2,
      mode: 'native'
    }
  ];

  for (const tc of cases) {
    const outScale = resolveOutputScale(tc.dpr, tc.mode);
    const tileOutW = Math.round(tc.vw * outScale);
    const tileOutH = Math.round(tc.vh * outScale);
    const totalOutW = Math.round(tc.region.width * outScale);
    const totalOutH = Math.round(tc.region.height * outScale);
    const maxScrollX = Math.max(0, tc.docW - tc.vw);
    const maxScrollY = Math.max(0, tc.docH - tc.vh);

    const cols = computeRegionAxisPositions({
      totalCss: tc.docW,
      viewportCss: tc.vw,
      regionStartCss: tc.region.left,
      regionSizeCss: tc.region.width
    });
    const rows = computeRegionAxisPositions({
      totalCss: tc.docH,
      viewportCss: tc.vh,
      regionStartCss: tc.region.top,
      regionSizeCss: tc.region.height
    });

    let writtenOutY = 0;
    for (const targetY of rows) {
      const actualY = Math.min(targetY, maxScrollY);
      const tileStartY = Math.round((actualY - tc.region.top) * outScale);
      assert.ok(tileStartY <= writtenOutY, `Vertical gap at dpr=${tc.dpr}`);

      const vSlice = computeAxisSlice({
        actualScrollCss: actualY,
        tileOutSize: tileOutH,
        outScale,
        writtenOut: writtenOutY,
        totalOutSize: totalOutH,
        regionStartCss: tc.region.top
      });
      assert.ok(vSlice.srcOffset >= 0 && vSlice.srcOffset + vSlice.copySize <= tileOutH);

      let writtenOutX = 0;
      for (const targetX of cols) {
        const actualX = Math.min(targetX, maxScrollX);
        const hSlice = computeAxisSlice({
          actualScrollCss: actualX,
          tileOutSize: tileOutW,
          outScale,
          writtenOut: writtenOutX,
          totalOutSize: totalOutW,
          regionStartCss: tc.region.left
        });
        assert.ok(hSlice.srcOffset >= 0 && hSlice.srcOffset + hSlice.copySize <= tileOutW);
        writtenOutX = hSlice.nextWrittenOut;
      }
      assert.ok(Math.abs(writtenOutX - totalOutW) <= 1, `Width mismatch: ${writtenOutX} vs ${totalOutW}`);

      writtenOutY = vSlice.nextWrittenOut;
    }

    assert.ok(
      Math.abs(writtenOutY - totalOutH) <= 1,
      `Height mismatch for dpr=${tc.dpr}: ${writtenOutY} vs ${totalOutH}`
    );
  }
});

test('clampRegion keeps regions strictly inside document bounds', () => {
  assert.deepEqual(
    clampRegion({ left: -20, top: 500, width: 2000, height: 1000 }, 1200, 1200),
    { left: 0, top: 500, width: 1200, height: 700 }
  );
});
