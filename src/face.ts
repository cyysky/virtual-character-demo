import type { Emotion, Viseme } from "./types";

/** GNM OpenXR expression weights. Names without _l/_r apply to both sides. */
export type Shape = Record<string, number>;

export const VISEMES: Record<string, Shape> = {
  sil: {},
  PP: { lip_pressor: 0.4 },
  FF: { jaw_drop: 0.05, lip_suck_b: 0.4, upper_lip_raiser: 0.12 },
  TH: { jaw_drop: 0.13, tongue_out: 0.12, lower_lip_depressor: 0.1 },
  DD: { jaw_drop: 0.12, lower_lip_depressor: 0.15, upper_lip_raiser: 0.06 },
  kk: { jaw_drop: 0.15, lip_stretcher: 0.1 },
  CH: { jaw_drop: 0.1, lip_funneler: 0.4 },
  SS: { jaw_drop: 0.05, lip_stretcher: 0.2, lower_lip_depressor: 0.2 },
  RR: { jaw_drop: 0.11, lip_pucker: 0.25, lip_funneler: 0.1 },
  aa: { jaw_drop: 0.36, lower_lip_depressor: 0.12, upper_lip_raiser: 0.08 },
  E: { jaw_drop: 0.22, lip_stretcher: 0.22, lower_lip_depressor: 0.08 },
  ih: { jaw_drop: 0.14, lip_stretcher: 0.28 },
  oh: { jaw_drop: 0.25, lip_funneler: 0.35, lip_pucker: 0.2 },
  ou: { jaw_drop: 0.13, lip_pucker: 0.6, lip_funneler: 0.15 },
};

export const EMOTION_FACE: Record<Emotion, Shape> = {
  neutral: { lip_corner_puller: 0.04 },
  happy: { lip_corner_puller: 0.4, cheek_raiser: 0.35, outer_brow_raiser: 0.1 },
  amused: { lip_corner_puller: 0.45, cheek_raiser: 0.45, lid_tightener: 0.12 },
  tender: { lip_corner_puller: 0.22, cheek_raiser: 0.15, inner_brow_raiser: 0.25 },
  curious: { inner_brow_raiser: 0.35, outer_brow_raiser: 0.35, lip_corner_puller: 0.1, upper_lid_raiser: 0.12 },
  thinking: { brow_lowerer: 0.25, lip_pressor: 0.15, lid_tightener: 0.15 },
  surprised: { inner_brow_raiser: 0.6, outer_brow_raiser: 0.6, upper_lid_raiser: 0.4, jaw_drop: 0.05 },
  concerned: { inner_brow_raiser: 0.5, brow_lowerer: 0.25, lip_corner_depressor: 0.15 },
  sad: { inner_brow_raiser: 0.55, brow_lowerer: 0.15, lip_corner_depressor: 0.3 },
  proud: { lip_corner_puller: 0.28, cheek_raiser: 0.12, chin_raiser_b: 0.1 },
  playful: { lip_corner_puller_l: 0.45, lip_corner_puller_r: 0.22, cheek_raiser: 0.25, outer_brow_raiser_l: 0.35 },
};

/** Highest weight that still looks natural on these faces. */
const LIMIT: Shape = { jaw_drop: 0.42, lip_pucker: 0.7, lip_corner_puller: 0.5, lip_funneler: 0.5, tongue_out: 0.2, default: 0.65 };
export function clampShape(name: string, w: number) {
  const base = name.replace(/_(lb|rb|lt|rt|l|r)$/, "");
  return Math.min(LIMIT[base] ?? LIMIT.default, Math.max(0, w));
}

/** Expand 'lip_pucker' to its left/right (and top/bottom) parts present in the rig. */
export function expander(names: string[]) {
  const all = new Set(names), cache = new Map<string, string[]>();
  return (n: string): string[] => {
    let r = cache.get(n);
    if (!r) {
      const m = /^(.*)_b$/.exec(n);
      r = all.has(n) ? [n] : [`${n}_l`, `${n}_r`, `${n}_lb`, `${n}_lt`, `${n}_rb`, `${n}_rt`, ...(m ? [`${m[1]}_lb`, `${m[1]}_rb`] : [])].filter((x) => all.has(x));
      cache.set(n, r);
    }
    return r;
  };
}

/**
 * Mouth target at time t. Neighbouring sounds overlap (coarticulation), and
 * closures (p, b, m, f, v) win so the lips really meet.
 */
export function mouthAt(vis: Viseme[], t: number, out: Shape): Shape {
  for (const k in out) delete out[k];
  const REACH = 0.07;
  let close = 0, sum = 0;
  for (const v of vis) {
    if (v.t > t + REACH) break;
    if (v.t + v.d < t - REACH) continue;
    const mid = v.t + v.d / 2, half = v.d / 2 + REACH;
    const x = Math.max(0, 1 - Math.abs(t - mid) / half);
    const w = x * x * (3 - 2 * x);
    sum += w;
    if (v.v === "PP" || v.v === "FF") close = Math.max(close, Math.min(1, w * 1.4));
    const s = VISEMES[v.v] ?? {};
    for (const k in s) out[k] = (out[k] ?? 0) + s[k] * w;
  }
  if (sum > 1) for (const k in out) out[k] /= sum;
  if (out.jaw_drop) out.jaw_drop *= 1 - 0.9 * close;
  return out;
}

/** How firmly the lips are shut at time t: 1 in the middle of a p, b or m, else 0. */
export function closureAt(vis: Viseme[], t: number) {
  let c = 0;
  for (const v of vis) {
    if (v.v !== "PP") continue;
    // Hold the contact long enough to be seen at 30 frames a second.
    const mid = v.t + v.d / 2, half = Math.max(v.d / 2, 0.035);
    c = Math.max(c, 1 - Math.max(0, Math.abs(t - mid) - half * 0.6) / (half * 0.4 + 0.045));
  }
  return Math.max(0, c);
}

/** Seconds: closing is about twice as fast as opening. */
export const BLINK = { close: 0.075, hold: 0.03, open: 0.17, total: 0.275 };
export function blinkCurve(t: number) {
  const s = (x: number) => x * x * (3 - 2 * x);
  if (t <= 0 || t >= BLINK.total) return 0;
  if (t < BLINK.close) return s(t / BLINK.close);
  if (t < BLINK.close + BLINK.hold) return 1;
  const x = 1 - (t - BLINK.close - BLINK.hold) / BLINK.open;
  return s(x) * (0.35 + 0.65 * x); // eases to a stop
}
