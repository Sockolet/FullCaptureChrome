/**
 * Streaming PNG encoder that bypasses Chromium's <canvas> dimension/area limits.
 *
 * Encodes 8-bit RGB (color type 2) PNGs using PNG Sub filtering (filter type 1)
 * and the browser/Node built-in Web Streams CompressionStream('deflate') API.
 * Rows can be appended incrementally in bands; IHDR height is patched on finish().
 */

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const TYPE_IHDR = new Uint8Array([73, 72, 68, 82]); // "IHDR"
const TYPE_IDAT = new Uint8Array([73, 68, 65, 84]); // "IDAT"
const TYPE_IEND = new Uint8Array([73, 69, 78, 68]); // "IEND"

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, initial = 0) {
  let c = (initial ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeUint32BE(buf, offset, value) {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

export function buildChunk(typeBytes, data) {
  const len = data.byteLength;
  const chunk = new Uint8Array(12 + len);
  writeUint32BE(chunk, 0, len);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + len));
  writeUint32BE(chunk, 8 + len, crc);
  return chunk;
}

function buildHeaderChunk(width, height) {
  const ihdrData = new Uint8Array(13);
  writeUint32BE(ihdrData, 0, width);
  writeUint32BE(ihdrData, 4, height);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type: Truecolor RGB (no alpha)
  ihdrData[10] = 0; // compression method: deflate
  ihdrData[11] = 0; // filter method: adaptive
  ihdrData[12] = 0; // interlace: none

  const ihdrChunk = buildChunk(TYPE_IHDR, ihdrData);
  const header = new Uint8Array(PNG_SIGNATURE.length + ihdrChunk.length);
  header.set(PNG_SIGNATURE, 0);
  header.set(ihdrChunk, PNG_SIGNATURE.length);
  return header;
}

/**
 * Convert a slice of RGBA pixels (row-major) into PNG Sub-filtered RGB scanlines.
 *
 * @param {Uint8Array|Uint8ClampedArray} rgba - Source RGBA pixel buffer
 * @param {number} srcWidth - Full pixel width of source buffer
 * @param {number} width - Number of pixels per output row (must be <= srcWidth - startCol)
 * @param {number} startRow - First row index in `rgba` to encode
 * @param {number} rowCount - Number of rows to encode
 * @param {number} [startCol=0] - First column index in `rgba` to encode
 * @returns {Uint8Array} Encoded scanlines (each row = 1 filter byte + width * 3 bytes)
 */
export function encodeRgbaRowsToRgbSubScanlines(
  rgba,
  srcWidth,
  width,
  startRow,
  rowCount,
  startCol = 0
) {
  const scanlineBytes = 1 + width * 3;
  const out = new Uint8Array(rowCount * scanlineBytes);
  const srcRowStride = srcWidth * 4;
  const colByteOffset = startCol * 4;

  for (let r = 0; r < rowCount; r++) {
    let srcIdx = (startRow + r) * srcRowStride + colByteOffset;
    let dstIdx = r * scanlineBytes;
    out[dstIdx++] = 1; // PNG Filter Type 1: Sub (bpp = 3)

    let prevR = 0;
    let prevG = 0;
    let prevB = 0;

    for (let x = 0; x < width; x++) {
      const cr = rgba[srcIdx];
      const cg = rgba[srcIdx + 1];
      const cb = rgba[srcIdx + 2];
      srcIdx += 4;

      out[dstIdx] = (cr - prevR) & 0xff;
      out[dstIdx + 1] = (cg - prevG) & 0xff;
      out[dstIdx + 2] = (cb - prevB) & 0xff;
      dstIdx += 3;

      prevR = cr;
      prevG = cg;
      prevB = cb;
    }
  }
  return out;
}

const IEND_CHUNK = buildChunk(TYPE_IEND, new Uint8Array(0));
const TARGET_IDAT_BYTES = 256 * 1024; // 256 KB per IDAT chunk for low framing overhead

export class StreamingPngEncoder {
  /**
   * @param {number} width - Image width in pixels (> 0)
   * @param {number} [initialHeight=0] - Estimated height (patched on finish)
   */
  constructor(width, initialHeight = 0) {
    if (!Number.isInteger(width) || width <= 0) {
      throw new Error(`Invalid PNG width: ${width}`);
    }
    this.width = width;
    this.rowsWritten = 0;
    this.finished = false;
    this.aborted = false;

    // Index 0 holds PNG signature + IHDR chunk (replaced with exact height at finish)
    this.pngParts = [buildHeaderChunk(width, initialHeight)];

    // CompressionStream('deflate') emits RFC 1950 zlib stream required by PNG IDAT.
    this._compressor = new CompressionStream('deflate');
    this._writer = this._compressor.writable.getWriter();
    this._reader = this._compressor.readable.getReader();

    this._pendingIdat = [];
    this._pendingIdatBytes = 0;
    this._readerError = null;
    this._readerDone = this._consumeCompressedStream();
  }

  async _consumeCompressedStream() {
    try {
      while (true) {
        const { value, done } = await this._reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          this._pendingIdat.push(value);
          this._pendingIdatBytes += value.byteLength;
          if (this._pendingIdatBytes >= TARGET_IDAT_BYTES) {
            this._flushIdat();
          }
        }
      }
      this._flushIdat();
    } catch (err) {
      this._readerError = err;
    }
  }

  _flushIdat() {
    if (this._pendingIdatBytes === 0) return;
    let payload;
    if (this._pendingIdat.length === 1) {
      payload = this._pendingIdat[0];
    } else {
      payload = new Uint8Array(this._pendingIdatBytes);
      let offset = 0;
      for (const piece of this._pendingIdat) {
        payload.set(piece, offset);
        offset += piece.byteLength;
      }
    }
    this.pngParts.push(buildChunk(TYPE_IDAT, payload));
    this._pendingIdat = [];
    this._pendingIdatBytes = 0;
  }

  /**
   * Append RGBA rows to the PNG stream.
   *
   * @param {Uint8Array|Uint8ClampedArray} rgba - Row-major RGBA buffer
   * @param {number} rowCount - Number of rows to write
   * @param {number} [srcWidth=this.width] - Source row width in pixels
   * @param {number} [startRow=0] - Starting row offset in `rgba`
   * @param {number} [startCol=0] - Starting column offset in `rgba`
   */
  async appendRgbaRows(rgba, rowCount, srcWidth = this.width, startRow = 0, startCol = 0) {
    if (this.finished || this.aborted) {
      throw new Error('Cannot append rows to a closed StreamingPngEncoder');
    }
    if (rowCount <= 0) return;
    if (this._readerError) throw this._readerError;

    // Encode in sub-bands of <= 256 rows so peak temporary scanline buffer stays tiny.
    const SUB_BAND_ROWS = 256;
    let remaining = rowCount;
    let curRow = startRow;
    while (remaining > 0) {
      const batch = Math.min(remaining, SUB_BAND_ROWS);
      const scanlines = encodeRgbaRowsToRgbSubScanlines(
        rgba,
        srcWidth,
        this.width,
        curRow,
        batch,
        startCol
      );
      await this._writer.write(scanlines);
      this.rowsWritten += batch;
      curRow += batch;
      remaining -= batch;
    }
  }

  /**
   * Finalize the PNG and return the complete Blob + metadata.
   *
   * @returns {Promise<{ blob: Blob, width: number, height: number, byteLength: number }>}
   */
  async finish() {
    if (this.finished) {
      throw new Error('StreamingPngEncoder already finished');
    }
    if (this.aborted) {
      throw new Error('StreamingPngEncoder was aborted');
    }
    if (this.rowsWritten <= 0) {
      throw new Error('Cannot finish PNG with 0 rows');
    }

    this.finished = true;
    await this._writer.close();
    await this._readerDone;
    if (this._readerError) {
      throw this._readerError;
    }

    // Patch IHDR with exact row count written.
    this.pngParts[0] = buildHeaderChunk(this.width, this.rowsWritten);
    this.pngParts.push(IEND_CHUNK);

    let byteLength = 0;
    for (const part of this.pngParts) {
      byteLength += part.byteLength;
    }
    const blob = new Blob(this.pngParts, { type: 'image/png' });
    // Drop references to raw chunks so GC can reclaim once Blob is released.
    this.pngParts = [];

    return {
      blob,
      width: this.width,
      height: this.rowsWritten,
      byteLength
    };
  }

  async abort() {
    if (this.finished || this.aborted) return;
    this.aborted = true;
    try {
      await this._writer.abort();
    } catch {
      // ignore abort errors
    }
    try {
      await this._reader.cancel();
    } catch {
      // ignore cancel errors
    }
    this.pngParts = [];
    this._pendingIdat = [];
    this._pendingIdatBytes = 0;
  }
}

/**
 * Wraps StreamingPngEncoder to support either a single full-height PNG
 * or seamless splitting into multiple numbered PNG parts capped at `maxPartHeight`.
 */
export class SplitAwarePngWriter {
  /**
   * @param {object} options
   * @param {number} options.width - Output PNG width in pixels
   * @param {number|null} [options.maxPartHeight=null] - Max rows per PNG part, or null for single PNG
   * @param {(part: { partIndex: number, blob: Blob, width: number, height: number, byteLength: number }) => Promise<void>} options.onPartComplete
   */
  constructor({ width, maxPartHeight = null, onPartComplete }) {
    if (!Number.isInteger(width) || width <= 0) {
      throw new Error(`Invalid width: ${width}`);
    }
    if (maxPartHeight !== null && (!Number.isInteger(maxPartHeight) || maxPartHeight <= 0)) {
      throw new Error(`Invalid maxPartHeight: ${maxPartHeight}`);
    }
    this.width = width;
    this.maxPartHeight = maxPartHeight;
    this.onPartComplete = onPartComplete;
    this.partIndex = 0;
    this.totalRowsWritten = 0;
    this._encoder = new StreamingPngEncoder(width);
    this._aborted = false;
  }

  async appendRgbaRows(rgba, rowCount, srcWidth = this.width, startRow = 0, startCol = 0) {
    if (this._aborted) throw new Error('Writer aborted');
    if (rowCount <= 0) return;

    if (this.maxPartHeight === null) {
      await this._encoder.appendRgbaRows(rgba, rowCount, srcWidth, startRow, startCol);
      this.totalRowsWritten += rowCount;
      return;
    }

    let remaining = rowCount;
    let curRow = startRow;

    while (remaining > 0) {
      const spaceLeft = this.maxPartHeight - this._encoder.rowsWritten;
      const take = Math.min(remaining, spaceLeft);

      await this._encoder.appendRgbaRows(rgba, take, srcWidth, curRow, startCol);
      this.totalRowsWritten += take;
      curRow += take;
      remaining -= take;

      if (this._encoder.rowsWritten >= this.maxPartHeight) {
        const result = await this._encoder.finish();
        this.partIndex += 1;
        await this.onPartComplete({ partIndex: this.partIndex, ...result });
        this._encoder = new StreamingPngEncoder(this.width);
      }
    }
  }

  async finish() {
    if (this._aborted) throw new Error('Writer aborted');
    if (this._encoder && this._encoder.rowsWritten > 0) {
      const result = await this._encoder.finish();
      this.partIndex += 1;
      await this.onPartComplete({ partIndex: this.partIndex, ...result });
      this._encoder = null;
    } else if (this._encoder) {
      await this._encoder.abort();
      this._encoder = null;
    }
    return {
      partsCount: this.partIndex,
      width: this.width,
      totalHeight: this.totalRowsWritten
    };
  }

  async abort() {
    this._aborted = true;
    if (this._encoder) {
      await this._encoder.abort();
      this._encoder = null;
    }
  }
}
