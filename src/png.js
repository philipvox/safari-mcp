// Minimal PNG decode/encode and resampling, so screenshots need no native dependencies.
import * as zlib from 'node:zlib';

const { inflateSync, deflateSync } = zlib;
const zcrc = zlib.crc32; // Node 20.15+; older versions use the table below

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

let table;
function crc32(buf) {
  if (typeof zcrc === 'function') return zcrc(buf) >>> 0;
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// Returns { width, height, data } with data as RGBA bytes.
export function decodePNG(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('Not a PNG file');
  let pos = 8;
  let width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      ctype = body[9];
      interlace = body[12];
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
  }
  if (interlace) throw new Error('Interlaced PNG is not supported');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels || (depth !== 8 && depth !== 16) || (ctype === 3 && depth !== 8)) {
    throw new Error(`Unsupported PNG format (colour type ${ctype}, depth ${depth})`);
  }
  const bps = depth / 8;
  const bpp = channels * bps;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.allocUnsafe(width * height * 4);
  let prev = Buffer.alloc(stride);
  let cur = Buffer.allocUnsafe(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    for (let i = 0; i < stride; i++) {
      const x = raw[p + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      let v;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else {
        const c = i >= bpp ? prev[i - bpp] : 0;
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      cur[i] = v & 0xff;
    }
    p += stride;
    let o = y * width * 4;
    for (let x = 0; x < width; x++) {
      const s = x * bpp;
      if (ctype === 6) {
        out[o] = cur[s]; out[o + 1] = cur[s + bps]; out[o + 2] = cur[s + 2 * bps]; out[o + 3] = cur[s + 3 * bps];
      } else if (ctype === 2) {
        out[o] = cur[s]; out[o + 1] = cur[s + bps]; out[o + 2] = cur[s + 2 * bps]; out[o + 3] = 255;
      } else if (ctype === 0) {
        out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = 255;
      } else if (ctype === 4) {
        out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = cur[s + bps];
      } else {
        const i3 = cur[s] * 3;
        out[o] = palette[i3]; out[o + 1] = palette[i3 + 1]; out[o + 2] = palette[i3 + 2];
        out[o + 3] = trns && cur[s] < trns.length ? trns[cur[s]] : 255;
      }
      o += 4;
    }
    const t = prev; prev = cur; cur = t;
  }
  return { width, height, data: out };
}

function chunk(type, body) {
  const head = Buffer.allocUnsafe(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.allocUnsafe(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, tail]);
}

// Encodes RGBA as an opaque RGB PNG, using the Sub filter (good for screenshots).
export function encodePNG({ width, height, data }) {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  let p = 0, s = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 1;
    let pr = 0, pg = 0, pb = 0;
    for (let x = 0; x < width; x++) {
      const r = data[s], g = data[s + 1], b = data[s + 2];
      raw[p++] = (r - pr) & 0xff; raw[p++] = (g - pg) & 0xff; raw[p++] = (b - pb) & 0xff;
      pr = r; pg = g; pb = b;
      s += 4;
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

// Crops (sx, sy, sw, sh) out of img and scales it to dw x dh. Averages when shrinking.
export function resample(img, sx, sy, sw, sh, dw, dh) {
  dw = Math.max(1, Math.round(dw));
  dh = Math.max(1, Math.round(dh));
  const { width: W, height: H, data } = img;
  const out = Buffer.allocUnsafe(dw * dh * 4);
  const fx = sw / dw, fy = sh / dh;
  let o = 0;
  for (let y = 0; y < dh; y++) {
    let y0 = Math.floor(sy + y * fy), y1 = Math.ceil(sy + (y + 1) * fy);
    if (y1 <= y0) y1 = y0 + 1;
    y0 = Math.min(Math.max(y0, 0), H - 1);
    y1 = Math.min(Math.max(y1, y0 + 1), H);
    for (let x = 0; x < dw; x++) {
      let x0 = Math.floor(sx + x * fx), x1 = Math.ceil(sx + (x + 1) * fx);
      if (x1 <= x0) x1 = x0 + 1;
      x0 = Math.min(Math.max(x0, 0), W - 1);
      x1 = Math.min(Math.max(x1, x0 + 1), W);
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        let i = (yy * W + x0) * 4;
        for (let xx = x0; xx < x1; xx++) {
          r += data[i]; g += data[i + 1]; b += data[i + 2];
          i += 4; n++;
        }
      }
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      o += 4;
    }
  }
  return { width: dw, height: dh, data: out };
}

export function fillRect(img, x, y, w, h, [r, g, b]) {
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(img.width, Math.round(x + w)), y1 = Math.min(img.height, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const i = (yy * img.width + xx) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b;
    }
  }
}

// Draws a ring (used to mark clicks in recordings).
export function drawRing(img, cx, cy, radius, thickness, [r, g, b]) {
  const inner = (radius - thickness) ** 2, outer = radius ** 2;
  for (let yy = Math.max(0, Math.floor(cy - radius)); yy < Math.min(img.height, Math.ceil(cy + radius)); yy++) {
    for (let xx = Math.max(0, Math.floor(cx - radius)); xx < Math.min(img.width, Math.ceil(cx + radius)); xx++) {
      const d = (xx - cx) ** 2 + (yy - cy) ** 2;
      if (d <= outer && d >= inner) {
        const i = (yy * img.width + xx) * 4;
        img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b;
      }
    }
  }
}

export function drawLine(img, x0, y0, x1, y1, thickness, color) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    fillRect(img, x0 + (x1 - x0) * t - thickness / 2, y0 + (y1 - y0) * t - thickness / 2, thickness, thickness, color);
  }
}
