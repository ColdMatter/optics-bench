// Reads a Zemax archive (.zar): a sequence of entries, each a 0x288-byte header then its data.
// Header (little-endian): u64 packed size at 0x10, u64 unpacked size at 0x18, UTF-16 file name from 0x30.
// An entry whose name ends in ".LZW" is LZW-compressed: codes MSB-first, 9 bits growing to 16 as the
// dictionary fills (no clear code, dictionary frozen when full). Checked against every entry of
// Optotune's archives, each of which decodes to exactly its recorded size.

const HEADER_BYTES = 0x288;
const NAME_OFFSET = 0x30;
const MAX_BITS = 16;

export interface ZarEntry {
  name: string;
  data: Uint8Array;
}

export function unlzw(input: Uint8Array, expectedBytes: number): Uint8Array {
  const prefix = new Int32Array(1 << MAX_BITS).fill(-1);
  const suffix = new Uint8Array(1 << MAX_BITS);
  for (let i = 0; i < 256; i++) suffix[i] = i;
  const out = new Uint8Array(expectedBytes);
  const stack: number[] = [];
  let n = 0;
  let bits = 9;
  let free = 256;
  let pos = 0;
  let prev = -1;
  const totalBits = input.length * 8;
  const push = (byte: number) => {
    if (n >= out.length) throw new Error('LZW data longer than its recorded size');
    out[n++] = byte;
  };
  const emit = (code: number) => {
    for (let c = code; c >= 0; c = prefix[c]!) stack.push(suffix[c]!);
    while (stack.length) push(stack.pop()!);
  };
  const firstByte = (code: number) => {
    let c = code;
    while (prefix[c]! >= 0) c = prefix[c]!;
    return suffix[c]!;
  };
  while (pos + bits <= totalBits) {
    let code = 0;
    for (let i = 0; i < bits; i++) {
      const p = pos + i;
      code = (code << 1) | ((input[p >> 3]! >> (7 - (p & 7))) & 1);
    }
    pos += bits;
    if (prev < 0) {
      if (code > 255) throw new Error(`LZW stream starts with code ${code}`);
      emit(code);
      prev = code;
      continue;
    }
    let first: number;
    if (code < free) {
      first = firstByte(code);
      emit(code);
    } else if (code === free) {
      first = firstByte(prev);
      emit(prev);
      push(first);
    } else throw new Error(`bad LZW code ${code} (next free ${free})`);
    if (free < 1 << MAX_BITS) {
      prefix[free] = prev;
      suffix[free] = first;
      free++;
    }
    prev = code;
    if (free >= 1 << bits && bits < MAX_BITS) bits++;
  }
  if (n !== expectedBytes) throw new Error(`LZW data gave ${n} bytes, expected ${expectedBytes}`);
  return out;
}

/** The archive's files, decompressed, with the ".LZW" suffix removed from their names. */
export function readZar(bytes: Uint8Array): ZarEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: ZarEntry[] = [];
  let offset = 0;
  while (offset + HEADER_BYTES <= bytes.length) {
    const packed = Number(view.getBigUint64(offset + 0x10, true));
    const unpacked = Number(view.getBigUint64(offset + 0x18, true));
    let end = offset + NAME_OFFSET;
    while (end + 1 < offset + HEADER_BYTES && (bytes[end] || bytes[end + 1])) end += 2;
    const rawName = new TextDecoder('utf-16le').decode(bytes.subarray(offset + NAME_OFFSET, end));
    const start = offset + HEADER_BYTES;
    if (start + packed > bytes.length) throw new Error(`${rawName}: archive ends inside the entry`);
    const data = bytes.subarray(start, start + packed);
    const compressed = rawName.endsWith('.LZW');
    entries.push({ name: compressed ? rawName.slice(0, -4) : rawName, data: compressed ? unlzw(data, unpacked) : data });
    offset = start + packed;
  }
  if (offset !== bytes.length) throw new Error('trailing bytes after the last archive entry');
  return entries;
}
