import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import {
  crc32,
  StreamingPngEncoder,
  SplitAwarePngWriter
} from '../src/png-stream.js';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Strict PNG parser + verifier for tests:
 * Validates signature, every chunk's CRC32, IHDR fields, zlib stream, and Sub unfiltering.
 */
function decodeAndVerifyRgbPng(buffer) {
  assert.ok(buffer.length >= 33, 'PNG too small');
  assert.deepEqual(buffer.subarray(0, 8), PNG_SIG, 'Invalid PNG signature');

  let offset = 8;
  let ihdr = null;
  const idatChunks = [];
  let sawIend = false;

  while (offset < buffer.length) {
    assert.ok(offset + 12 <= buffer.length, 'Truncated PNG chunk header');
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= buffer.length, `Truncated chunk payload for ${type}`);

    const expectedCrc = buffer.readUInt32BE(dataEnd);
    const actualCrc = crc32(buffer.subarray(offset + 4, dataEnd));
    assert.equal(actualCrc, expectedCrc, `CRC mismatch in chunk ${type}`);

    const data = buffer.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      assert.equal(length, 13, 'IHDR must be 13 bytes');
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12]
      };
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      assert.equal(length, 0, 'IEND must be 0 bytes');
      sawIend = true;
    }

    offset = dataEnd + 4;
  }

  assert.ok(ihdr, 'Missing IHDR');
  assert.ok(sawIend, 'Missing IEND');
  assert.equal(ihdr.bitDepth, 8);
  assert.equal(ihdr.colorType, 2);
  assert.equal(ihdr.compression, 0);
  assert.equal(ihdr.filter, 0);
  assert.equal(ihdr.interlace, 0);

  const compressed = Buffer.concat(idatChunks);
  const raw = inflateSync(compressed);
  const stride = 1 + ihdr.width * 3;
  assert.equal(raw.length, stride * ihdr.height, 'Decompressed scanline byte length mismatch');

  const rgb = new Uint8Array(ihdr.width * ihdr.height * 3);
  for (let y = 0; y < ihdr.height; y++) {
    const rowStart = y * stride;
    const filterType = raw[rowStart];
    assert.equal(filterType, 1, `Expected Sub filter (1) on row ${y}`);

    const outRowStart = y * ihdr.width * 3;
    let prevR = 0;
    let prevG = 0;
    let prevB = 0;
    for (let x = 0; x < ihdr.width; x++) {
      const s = rowStart + 1 + x * 3;
      const r = (raw[s] + prevR) & 0xff;
      const g = (raw[s + 1] + prevG) & 0xff;
      const b = (raw[s + 2] + prevB) & 0xff;
      const d = outRowStart + x * 3;
      rgb[d] = r;
      rgb[d + 1] = g;
      rgb[d + 2] = b;
      prevR = r;
      prevG = g;
      prevB = b;
    }
  }

  return { width: ihdr.width, height: ihdr.height, rgb };
}

test('StreamingPngEncoder round-trips arbitrary RGBA pixels losslessly', async () => {
  const width = 97;
  const height = 53;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = (x * 7 + y * 3) & 0xff;
      rgba[i + 1] = (x * 13 ^ y * 5) & 0xff;
      rgba[i + 2] = (255 - ((x + y * 2) & 0xff)) & 0xff;
      rgba[i + 3] = 255;
    }
  }

  const encoder = new StreamingPngEncoder(width);
  // Write in uneven bands and with startRow offsets
  await encoder.appendRgbaRows(rgba, 17, width, 0);
  await encoder.appendRgbaRows(rgba, 21, width, 17);
  await encoder.appendRgbaRows(rgba, 15, width, 38);

  const result = await encoder.finish();
  assert.equal(result.width, width);
  assert.equal(result.height, height);

  const buf = Buffer.from(await result.blob.arrayBuffer());
  assert.equal(buf.length, result.byteLength);

  const decoded = decodeAndVerifyRgbPng(buf);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = (y * width + x) * 3;
      assert.equal(decoded.rgb[di], rgba[si], `R mismatch at (${x},${y})`);
      assert.equal(decoded.rgb[di + 1], rgba[si + 1], `G mismatch at (${x},${y})`);
      assert.equal(decoded.rgb[di + 2], rgba[si + 2], `B mismatch at (${x},${y})`);
    }
  }
});

test('StreamingPngEncoder handles ultra-tall 40,000 px single PNG beyond 32,767 canvas limit', async () => {
  const width = 200;
  const totalHeight = 40_000;
  const bandHeight = 500;
  const encoder = new StreamingPngEncoder(width);

  const band = new Uint8Array(width * bandHeight * 4);
  for (let startY = 0; startY < totalHeight; startY += bandHeight) {
    for (let r = 0; r < bandHeight; r++) {
      const absY = startY + r;
      const red = absY & 0xff;
      const green = (absY >>> 8) & 0xff;
      const blue = ((absY * 3) ^ 0x5a) & 0xff;
      for (let x = 0; x < width; x++) {
        const i = (r * width + x) * 4;
        band[i] = red;
        band[i + 1] = green;
        band[i + 2] = (blue + (x & 0x0f)) & 0xff;
        band[i + 3] = 255;
      }
    }
    await encoder.appendRgbaRows(band, bandHeight);
  }

  const { blob, width: outW, height: outH } = await encoder.finish();
  assert.equal(outW, width);
  assert.equal(outH, totalHeight);

  const buf = Buffer.from(await blob.arrayBuffer());
  const decoded = decodeAndVerifyRgbPng(buf);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, totalHeight);

  // Spot-check top, middle, 32767/32768 canvas boundary, and very bottom rows
  for (const absY of [0, 1, 16384, 32767, 32768, 39998, 39999]) {
    const x = 13;
    const di = (absY * width + x) * 3;
    assert.equal(decoded.rgb[di], absY & 0xff, `R at row ${absY}`);
    assert.equal(decoded.rgb[di + 1], (absY >>> 8) & 0xff, `G at row ${absY}`);
    assert.equal(decoded.rgb[di + 2], (((absY * 3) ^ 0x5a) + (x & 0x0f)) & 0xff, `B at row ${absY}`);
  }
});

test('SplitAwarePngWriter splits 40,000 px into seamless 16k + 16k + 8k parts with zero seam loss', async () => {
  const width = 64;
  const totalHeight = 40_000;
  const maxPartHeight = 16_000;
  const bandHeight = 777; // Deliberately does NOT divide 16,000 evenly!

  const parts = [];
  const writer = new SplitAwarePngWriter({
    width,
    maxPartHeight,
    onPartComplete: async (part) => {
      parts.push({
        partIndex: part.partIndex,
        width: part.width,
        height: part.height,
        buf: Buffer.from(await part.blob.arrayBuffer())
      });
    }
  });

  for (let startY = 0; startY < totalHeight; startY += bandHeight) {
    const rows = Math.min(bandHeight, totalHeight - startY);
    const band = new Uint8Array(width * rows * 4);
    for (let r = 0; r < rows; r++) {
      const absY = startY + r;
      for (let x = 0; x < width; x++) {
        const i = (r * width + x) * 4;
        band[i] = absY & 0xff;
        band[i + 1] = (absY >>> 8) & 0xff;
        band[i + 2] = x & 0xff;
        band[i + 3] = 255;
      }
    }
    await writer.appendRgbaRows(band, rows);
  }

  const summary = await writer.finish();
  assert.equal(summary.partsCount, 3);
  assert.equal(summary.totalHeight, totalHeight);
  assert.deepEqual(
    parts.map((p) => [p.partIndex, p.height]),
    [
      [1, 16000],
      [2, 16000],
      [3, 8000]
    ]
  );

  // Verify exact continuity across every split boundary
  const decodedParts = parts.map((p) => decodeAndVerifyRgbPng(p.buf));

  const checkPixel = (partIdx, localY, expectedAbsY) => {
    const x = 42;
    const di = (localY * width + x) * 3;
    const rgb = decodedParts[partIdx].rgb;
    assert.equal(rgb[di], expectedAbsY & 0xff);
    assert.equal(rgb[di + 1], (expectedAbsY >>> 8) & 0xff);
    assert.equal(rgb[di + 2], x);
  };

  checkPixel(0, 0, 0);
  checkPixel(0, 15999, 15999);
  checkPixel(1, 0, 16000);
  checkPixel(1, 15999, 31999);
  checkPixel(2, 0, 32000);
  checkPixel(2, 7999, 39999);
});

test('SplitAwarePngWriter produces exact part count when height is an exact multiple of maxPartHeight', async () => {
  const width = 32;
  const parts = [];
  const writer = new SplitAwarePngWriter({
    width,
    maxPartHeight: 100,
    onPartComplete: async (part) => parts.push(part)
  });

  const rows = new Uint8Array(width * 200 * 4).fill(128);
  await writer.appendRgbaRows(rows, 200);
  const summary = await writer.finish();

  assert.equal(summary.partsCount, 2);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].height, 100);
  assert.equal(parts[1].height, 100);
});

test('StreamingPngEncoder supports horizontal sub-rectangle cropping via startCol', async () => {
  // Simulate a 120x60 viewport with sidebars on [0..24) and [95..120), article on [25..95) (width 70)
  const srcWidth = 120;
  const srcHeight = 60;
  const startCol = 25;
  const cropWidth = 70;
  const startRow = 10;
  const cropHeight = 35;

  const rgba = new Uint8Array(srcWidth * srcHeight * 4);
  for (let y = 0; y < srcHeight; y++) {
    for (let x = 0; x < srcWidth; x++) {
      const i = (y * srcWidth + x) * 4;
      rgba[i] = x & 0xff;
      rgba[i + 1] = y & 0xff;
      rgba[i + 2] = (x ^ y) & 0xff;
      rgba[i + 3] = 255;
    }
  }

  const encoder = new StreamingPngEncoder(cropWidth);
  await encoder.appendRgbaRows(rgba, cropHeight, srcWidth, startRow, startCol);
  const { blob, width, height } = await encoder.finish();

  assert.equal(width, cropWidth);
  assert.equal(height, cropHeight);

  const decoded = decodeAndVerifyRgbPng(Buffer.from(await blob.arrayBuffer()));
  assert.equal(decoded.width, cropWidth);
  assert.equal(decoded.height, cropHeight);

  for (let y = 0; y < cropHeight; y++) {
    for (let x = 0; x < cropWidth; x++) {
      const di = (y * cropWidth + x) * 3;
      const sx = startCol + x;
      const sy = startRow + y;
      assert.equal(decoded.rgb[di], sx & 0xff);
      assert.equal(decoded.rgb[di + 1], sy & 0xff);
      assert.equal(decoded.rgb[di + 2], (sx ^ sy) & 0xff);
    }
  }
});
