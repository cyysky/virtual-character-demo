import { DataUtils } from "three";

/** Reader for the .rig files written by tools/build_rig.py. */
export interface RigBuffer {
  name: string; offset: number; bytes: number; type: string; shape: number[];
  /** Byte planes per column: 'p8', 'p16', or 'p16d' with each value stored as the change from the one before. */
  codec?: "p8" | "p16" | "p16d";
  /** Quantised columns decode to min + step * n. */
  min?: number[]; step?: number[];
  /** Stored as 16-bit floats. */
  half?: boolean;
}
export interface RigEye { side: "L" | "R"; center: [number, number, number]; halfWidth: number; gapMm: number; irisMm: number }
export interface RigHeader {
  id: string; splats: number; bones: string[]; parents: number[]; joints: [number, number, number][];
  expressions: string[]; exprScale: number[]; gnmVertices: number; mm: number;
  eyes: RigEye[]; mouth: [number, number, number]; patch: { base: number; count: number; columns: number }; buffers: RigBuffer[];
}
export interface RigFile {
  header: RigHeader;
  f32(name: string): Float32Array;
  i16(name: string): Int16Array;
  u16(name: string): Uint16Array;
  u8(name: string): Uint8Array;
}

function planes(buf: ArrayBuffer, at: number, b: RigBuffer): Uint8Array | Uint16Array {
  const cols = b.shape[b.shape.length - 1], n = b.shape.reduce((x, y) => x * y, 1) / cols;
  const src = new Uint8Array(buf, at, b.bytes);
  if (b.codec === "p8") {
    const out = new Uint8Array(n * cols);
    for (let c = 0, p = 0; c < cols; c++) for (let i = c; i < out.length; i += cols) out[i] = src[p++];
    return out;
  }
  const out = new Uint16Array(n * cols), delta = b.codec === "p16d";
  for (let c = 0; c < cols; c++) {
    const lo = c * 2 * n, hi = lo + n;
    for (let i = 0, last = 0; i < n; i++) {
      const v = src[lo + i] | (src[hi + i] << 8);
      last = delta ? (last + v) & 0xffff : v;
      out[i * cols + c] = last;
    }
  }
  return out;
}

export function parseRig(buf: ArrayBuffer): RigFile {
  const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
  if (magic !== "VCR2") throw new Error("Not a character rig file");
  const hl = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))) as RigHeader;
  const base = 8 + hl;
  const find = (n: string) => {
    const b = header.buffers.find((x) => x.name === n);
    if (!b) throw new Error(`Rig buffer missing: ${n}`);
    return b;
  };
  const u16 = (n: string) => { const b = find(n); return b.codec ? (planes(buf, base + b.offset, b) as Uint16Array) : new Uint16Array(buf, base + b.offset, b.bytes / 2); };
  return {
    header, u16,
    f32: (n) => {
      const b = find(n);
      if (!b.codec) return new Float32Array(buf, base + b.offset, b.bytes / 4);
      const q = planes(buf, base + b.offset, b), out = new Float32Array(q.length);
      if (b.half) { for (let i = 0; i < q.length; i++) out[i] = DataUtils.fromHalfFloat(q[i]); return out; }
      const k = b.min!.length;
      for (let i = 0; i < q.length; i++) out[i] = b.min![i % k] + b.step![i % k] * q[i];
      return out;
    },
    i16: (n) => { const v = u16(n); return new Int16Array(v.buffer, v.byteOffset, v.length); },
    u8: (n) => { const b = find(n); return b.codec ? (planes(buf, base + b.offset, b) as Uint8Array) : new Uint8Array(buf, base + b.offset, b.bytes); },
  };
}

/** Rig files are gzip files; unpack in the browser. */
export async function unpackRig(data: ArrayBuffer): Promise<RigFile> {
  const h = new Uint8Array(data, 0, 2);
  if (h[0] !== 0x1f || h[1] !== 0x8b) return parseRig(data);
  if (typeof DecompressionStream === "undefined") throw new Error("This browser is too old for the 3D characters. Please update it.");
  return parseRig(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
