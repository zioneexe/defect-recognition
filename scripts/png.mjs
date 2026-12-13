// Minimal PNG reader for the scripts: 8-bit, non-interlaced images.
import { inflateSync } from 'node:zlib';

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function unfilter(data, width, height, bpp) {
  const stride = width * bpp;
  const pixels = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const type = data[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const row = y * stride;

    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? pixels[row + x - bpp] : 0;
      const up = y ? pixels[row - stride + x] : 0;
      const upLeft = y && x >= bpp ? pixels[row - stride + x - bpp] : 0;
      let predicted = 0;

      if (type === 1) predicted = left;
      else if (type === 2) predicted = up;
      else if (type === 3) predicted = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }

      pixels[row + x] = (data[line + x] + predicted) & 255;
    }
  }
  return pixels;
}

// Returns { width, height, data } with RGBA bytes.
export function decodePng(file) {
  if (file.readUInt32BE(0) !== 0x89504e47) throw Error('Not a PNG file.');

  let header = null;
  let palette = null;
  let transparency = null;
  const chunks = [];

  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    const type = file.toString('ascii', offset + 4, offset + 8);
    const body = file.subarray(offset + 8, offset + 8 + length);
    offset += length + 12;

    if (type === 'IHDR') {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        color: body[9],
        interlace: body[12],
      };
    } else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') transparency = body;
    else if (type === 'IDAT') chunks.push(body);
    else if (type === 'IEND') break;
  }

  const { width, height, depth, color, interlace } = header;
  const channels = CHANNELS[color];
  if (depth !== 8 || interlace || !channels) throw Error('Unsupported PNG format.');

  const pixels = unfilter(inflateSync(Buffer.concat(chunks)), width, height, channels);
  const data = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    const p = pixels.subarray(i * channels, (i + 1) * channels);
    let rgba;
    if (color === 6) rgba = p;
    else if (color === 2) rgba = [p[0], p[1], p[2], 255];
    else if (color === 4) rgba = [p[0], p[0], p[0], p[1]];
    else if (color === 0) rgba = [p[0], p[0], p[0], 255];
    else {
      const k = p[0] * 3;
      const alpha = transparency && p[0] < transparency.length ? transparency[p[0]] : 255;
      rgba = [palette[k], palette[k + 1], palette[k + 2], alpha];
    }
    data.set(rgba, i * 4);
  }

  return { width, height, data };
}

// Source pixels covered by each target pixel, with the covered fraction as weight.
function coverage(from, to) {
  const step = from / to;
  return Array.from({ length: to }, (_, t) => {
    const start = t * step;
    const end = start + step;
    const parts = [];
    for (let s = Math.floor(start); s < Math.min(from, Math.ceil(end)); s++) {
      parts.push([s, (Math.min(end, s + 1) - Math.max(start, s)) / step]);
    }
    return parts;
  });
}

// Area-averaged resize over a white background, like drawing onto a white canvas.
export function resizeOverWhite({ width, height, data }, size) {
  const rgb = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const alpha = data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) {
      rgb[i * 3 + c] = data[i * 4 + c] * alpha + 255 * (1 - alpha);
    }
  }

  const columns = coverage(width, size);
  const rows = coverage(height, size);
  const narrow = new Float32Array(height * size * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < size; x++) {
      for (const [s, weight] of columns[x]) {
        for (let c = 0; c < 3; c++) {
          narrow[(y * size + x) * 3 + c] += rgb[(y * width + s) * 3 + c] * weight;
        }
      }
    }
  }

  const result = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const p = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) {
        let value = 0;
        for (const [s, weight] of rows[y]) value += narrow[(s * size + x) * 3 + c] * weight;
        result[p + c] = Math.round(value);
      }
      result[p + 3] = 255;
    }
  }
  return result;
}
