// Animated GIF encoder: median-cut palette shared by all frames, LZW compression.

function buildPalette(frames) {
  // Histogram over 15-bit colour, sampled across frames.
  const hist = new Uint32Array(32768);
  for (const f of frames) {
    const d = f.data;
    const step = Math.max(4, Math.floor(d.length / 4 / 60000) * 4);
    for (let i = 0; i < d.length; i += step) hist[((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)]++;
  }
  const colors = [];
  for (let c = 0; c < 32768; c++) if (hist[c]) colors.push(c);
  const ch = (c, k) => (c >> (10 - 5 * k)) & 31;
  let boxes = [colors];
  while (boxes.length < 256) {
    // Split the box with the widest channel range.
    let best = -1, bestRange = 0, bestCh = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (b.length < 2) continue;
      for (let k = 0; k < 3; k++) {
        let lo = 31, hi = 0;
        for (const c of b) { const v = ch(c, k); if (v < lo) lo = v; if (v > hi) hi = v; }
        const range = (hi - lo) * Math.log2(b.length + 1);
        if (range > bestRange) { bestRange = range; best = i; bestCh = k; }
      }
    }
    if (best < 0) break;
    const b = boxes[best].sort((x, y) => ch(x, bestCh) - ch(y, bestCh));
    let total = 0;
    for (const c of b) total += hist[c];
    let acc = 0, cut = 1;
    for (let i = 0; i < b.length - 1; i++) {
      acc += hist[b[i]];
      if (acc >= total / 2) { cut = i + 1; break; }
      cut = i + 1;
    }
    boxes.splice(best, 1, b.slice(0, cut), b.slice(cut));
  }
  boxes = boxes.filter((b) => b.length);
  const palette = new Uint8Array(256 * 3);
  const map = new Uint8Array(32768);
  boxes.forEach((b, idx) => {
    let r = 0, g = 0, bl = 0, n = 0;
    for (const c of b) {
      const w = hist[c];
      r += ch(c, 0) * w; g += ch(c, 1) * w; bl += ch(c, 2) * w; n += w;
      map[c] = idx;
    }
    palette[idx * 3] = Math.round((r / n) * 8.226);
    palette[idx * 3 + 1] = Math.round((g / n) * 8.226);
    palette[idx * 3 + 2] = Math.round((bl / n) * 8.226);
  });
  // Colours never sampled map to the nearest palette entry, found lazily.
  const known = new Uint8Array(32768);
  for (const c of colors) known[c] = 1;
  const lookup = (c) => {
    if (known[c]) return map[c];
    const r = ch(c, 0) * 8.226, g = ch(c, 1) * 8.226, b = ch(c, 2) * 8.226;
    let bi = 0, bd = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const d = (palette[i * 3] - r) ** 2 + (palette[i * 3 + 1] - g) ** 2 + (palette[i * 3 + 2] - b) ** 2;
      if (d < bd) { bd = d; bi = i; }
    }
    known[c] = 1;
    map[c] = bi;
    return bi;
  };
  return { palette, lookup };
}

function lzw(indices, minCode) {
  const out = [];
  let cur = 0, bits = 0;
  const block = [];
  const emit = (code, size) => {
    cur |= code << bits;
    bits += size;
    while (bits >= 8) {
      block.push(cur & 0xff);
      cur >>>= 8;
      bits -= 8;
      if (block.length === 255) { out.push(255, ...block); block.length = 0; }
    }
  };
  const clear = 1 << minCode, eoi = clear + 1;
  let size = minCode + 1, next = eoi + 1;
  let dict = new Map();
  emit(clear, size);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix, size);
    if (next < 4096) {
      dict.set(key, next++);
      if (next > (1 << size) && size < 12) size++;
    } else {
      emit(clear, size);
      dict = new Map();
      size = minCode + 1;
      next = eoi + 1;
    }
    prefix = k;
  }
  emit(prefix, size);
  emit(eoi, size);
  if (bits > 0) block.push(cur & 0xff);
  if (block.length) out.push(block.length, ...block);
  out.push(0);
  return Buffer.from(out);
}

// frames: [{ width, height, data (RGBA), delay (ms) }], all the same size.
export function encodeGIF(frames) {
  if (!frames.length) throw new Error('No frames to encode');
  const { width, height } = frames[0];
  const { palette, lookup } = buildPalette(frames);
  const parts = [];
  const head = Buffer.alloc(13);
  head.write('GIF89a', 0, 'latin1');
  head.writeUInt16LE(width, 6);
  head.writeUInt16LE(height, 8);
  head[10] = 0xf7; // global table, 256 colours
  parts.push(head, Buffer.from(palette));
  parts.push(Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'latin1'), 0x03, 0x01, 0x00, 0x00, 0x00]));
  for (const f of frames) {
    if (f.width !== width || f.height !== height) throw new Error('All frames must be the same size');
    const gce = Buffer.from([0x21, 0xf9, 0x04, 0x00, 0, 0, 0x00, 0x00]);
    gce.writeUInt16LE(Math.max(2, Math.round((f.delay || 800) / 10)), 4);
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(width, 5);
    desc.writeUInt16LE(height, 7);
    const idx = new Uint8Array(width * height);
    const d = f.data;
    for (let i = 0, p = 0; p < idx.length; i += 4, p++) {
      idx[p] = lookup(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
    }
    parts.push(gce, desc, Buffer.from([8]), lzw(idx, 8));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}
