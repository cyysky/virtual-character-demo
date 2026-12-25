import * as THREE from "three";
import type { GestureName } from "./types";

interface Clip { fps: number; frames: number; bones: Record<string, number[]> }
export type ClipFile = { clips: Record<string, Clip> };

/** Per-character limits: how far the scan can bend before hidden, never-scanned surface shows. */
export interface MotionProfile {
  limits: Record<string, number>; // degrees
  scale: Record<string, number>;
  gestures: Record<GestureName, { clip: string; mirror?: boolean; gain?: number }[]>;
}

const both: MotionProfile["gestures"] = {
  open_palm: [{ clip: "g_open_both" }, { clip: "g_offer_l" }],
  offer: [{ clip: "g_offer_l" }, { clip: "g_offer_l", mirror: true }, { clip: "g_offer_both", gain: 0.85 }],
  beat: [{ clip: "g_beat_both", gain: 1.3 }, { clip: "g_beat_l", gain: 1.8 }, { clip: "g_beats3_l", gain: 1.8, mirror: true }],
  count: [{ clip: "g_count_l", gain: 1.2 }],
  hand_chest: [{ clip: "g_chest_r" }],
  shrug: [{ clip: "g_minishrug" }, { clip: "shrug", gain: 0.8 }],
  wave: [{ clip: "wave", gain: 0.6 }],
  small_bow: [{ clip: "bow" }],
  think: [{ clip: "g_youknow_l", gain: 0.7 }],
};
// Raising a hand to the head or fully waving would show sides of the arm that were
// never scanned, so 'wave' and 'think' are deliberately small versions.

export const PROFILES: Record<string, MotionProfile> = {
  "ivory-elf-3d": {
    // Her cuffs rest on the skirt, and their hidden side was never scanned: it shows as a smear once they lift off.
    limits: { upperArm: 1.6, lowerArm: 4.5, hand: 7, shoulder: 2, spine: 9, chest: 12, neck: 14, head: 18 },
    scale: { upperArm: 0.7, lowerArm: 1, hand: 0.6, shoulder: 1 },
    gestures: { ...both, small_bow: [{ clip: "bow", gain: 0.45 }] },
  },
  // Her right hand rests on her hip and is joined to the dress there, so the left arm does the talking.
  "sleeve-qipao-b-3d": {
    limits: { upperArm: 17, lowerArm: 34, hand: 20, shoulder: 12, spine: 8, chest: 10, neck: 14, head: 18, upperArmR: 1.5, lowerArmR: 1, handR: 1, shoulderR: 6 },
    scale: { upperArm: 0.6, lowerArm: 0.85, hand: 0.6, shoulder: 1, upperArmR: 0.05, lowerArmR: 0.02, handR: 0.02, shoulderR: 0.15 },
    gestures: {
      ...both,
      open_palm: [{ clip: "g_offer_l" }, { clip: "g_open_both" }],
      offer: [{ clip: "g_offer_l" }],
      beat: [{ clip: "g_beat_l", gain: 2 }, { clip: "g_beats3_l", gain: 2 }],
      hand_chest: [{ clip: "g_chest_r", mirror: true }],
      shrug: [{ clip: "g_minishrug" }],
      wave: [{ clip: "g_count_l", gain: 1.1 }],
    },
  },
};

const I = new THREE.Quaternion();
const swap = (b: string) => (b.endsWith("L") ? b.slice(0, -1) + "R" : b.endsWith("R") ? b.slice(0, -1) + "L" : b);

/** Clamp a rotation to a maximum angle. */
export function clampAngle(q: THREE.Quaternion, deg: number) {
  const a = 2 * Math.acos(Math.min(1, Math.abs(q.w))), m = THREE.MathUtils.degToRad(deg);
  // Soft limit: ease into the last third instead of stopping dead.
  const soft = m * 0.66;
  if (a > soft) q.slerp(I, 1 - (soft + (m - soft) * Math.tanh((a - soft) / (m - soft))) / a);
  return q;
}

export class GesturePlayer {
  private active: { clip: Clip; mirror: boolean; gain: number; t: number; dur: number; out: number }[] = [];
  private last = "";
  private readonly q0 = new THREE.Quaternion();
  private readonly q1 = new THREE.Quaternion();

  constructor(private readonly file: ClipFile, private readonly profile: MotionProfile, private readonly rnd = Math.random) {}

  get busy() { return this.active.some((a) => a.out < 0 && a.t < a.dur - 0.35); }

  play(name: GestureName, energy: number) {
    const opts = this.profile.gestures[name];
    const fresh = opts.filter((o) => o.clip + o.mirror !== this.last);
    const o = (fresh.length ? fresh : opts)[Math.floor(this.rnd() * (fresh.length || opts.length))];
    const clip = this.file.clips[o.clip];
    if (!clip) return;
    this.last = o.clip + o.mirror;
    for (const a of this.active) if (a.out < 0) a.out = 0;
    this.active.push({ clip, mirror: !!o.mirror, gain: (o.gain ?? 1) * (0.72 + 0.5 * energy), t: 0, dur: (clip.frames - 1) / clip.fps, out: -1 });
  }

  /** Ease out whatever is playing (used on interruption). */
  stop() { for (const a of this.active) if (a.out < 0) a.out = 0; }

  apply(dt: number, pose: (bone: string) => THREE.Quaternion | undefined) {
    for (const a of this.active) {
      a.t += dt;
      if (a.out >= 0) a.out += dt;
      const fade = Math.min(1, a.t / 0.18) * (a.out >= 0 ? Math.max(0, 1 - a.out / 0.35) : 1) * Math.min(1, Math.max(0, (a.dur - a.t) / 0.25));
      if (fade <= 0) continue;
      const f = Math.min(a.t * a.clip.fps, a.clip.frames - 1), i = Math.floor(f), k = f - i, j = Math.min(i + 1, a.clip.frames - 1);
      for (const src in a.clip.bones) {
        const d = a.clip.bones[src], bone = a.mirror ? swap(src) : src, dst = pose(bone);
        if (!dst) continue;
        this.q0.fromArray(d, i * 4).normalize().slerp(this.q1.fromArray(d, j * 4).normalize(), k);
        if (a.mirror) this.q0.set(this.q0.x, -this.q0.y, -this.q0.z, this.q0.w);
        const kind = bone.replace(/[LR]$/, "");
        const s = this.profile.scale[bone] ?? this.profile.scale[kind] ?? 1;
        const g = s * a.gain * fade;
        // Scale by angle so gains above one work too.
        const w = Math.min(1, this.q0.w), ang = Math.acos(w), sn = Math.sin(ang);
        if (sn > 1e-4) {
          const n = Math.sin(ang * g) / sn;
          this.q0.set(this.q0.x * n, this.q0.y * n, this.q0.z * n, Math.cos(ang * g));
        }
        dst.multiply(this.q0);
      }
    }
    this.active = this.active.filter((a) => a.t < a.dur && (a.out < 0 || a.out < 0.35));
  }
}
