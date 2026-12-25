import * as THREE from "three";
import type { AvatarRig } from "./avatarRig";
import { BLINK, EMOTION_FACE, blinkCurve, clampShape, closureAt, expander, mouthAt, type Shape } from "./face";
import { GesturePlayer, PROFILES, clampAngle, type ClipFile, type MotionProfile } from "./motion";
import type { Mode, Plan, Viseme } from "./types";

/** What the voice is doing right now, supplied by the audio player. */
export interface VoiceClock { visemes: Viseme[]; t: number; level: number; sentence: number }

const D = Math.PI / 180;
/** Smooth value noise in -1..1. */
function noise(t: number, seed: number) {
  const h = (n: number) => { const s = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return h(i) * (1 - u) + h(i + 1) * u;
}
const ease = (cur: number, to: number, rate: number, dt: number) => cur + (to - cur) * (1 - Math.exp(-rate * dt));

/** Turns mode + plan + voice into a pose, every frame, without calling the network. */
export class Performer {
  mode: Mode = "idle";
  private plan: Plan | null = null;
  private readonly profile: MotionProfile;
  private readonly gestures: GesturePlayer;
  private readonly expand: (n: string) => string[];
  private readonly face: Shape = {};
  private readonly mouth: Shape = {};
  private readonly target: Shape = {};
  private mood: Shape = {};
  private t = 0;
  private nextBlink = 1.5;
  private blinkT = -1;
  private again = false;
  private blinkDepth = 1;
  private blinkSkew = 0;
  private readonly lips: Shape = {};
  private gaze = new THREE.Vector2();
  private gazeTo = new THREE.Vector2();
  private nextGaze = 0;
  private readonly viewer = new THREE.Vector2();
  private readonly toViewer = new THREE.Vector2();
  /** 1 while the rebuilt eyes look right from the viewer's side, 0 from steep angles, where one can see behind them. */
  private front = 1;
  private frontTo = 1;
  private head = new THREE.Vector3(); // pitch, yaw, roll in degrees
  private body = new THREE.Vector3();
  private hair = new THREE.Vector2();
  private hairV = new THREE.Vector2();
  private headPrev = new THREE.Vector2();
  private nodT = -1;
  private shakeT = -1;
  private lastSentence = -1;
  private level = 0;
  private beatAt = 0;
  private sinceGesture = 9;
  private readonly e = new THREE.Euler();
  private readonly q = new THREE.Quaternion();

  constructor(private readonly rig: AvatarRig, clips: ClipFile, private readonly rnd = Math.random) {
    this.profile = PROFILES[rig.header.id] ?? PROFILES["ivory-elf-3d"];
    this.gestures = new GesturePlayer(clips, this.profile, rnd);
    this.expand = expander(rig.header.expressions);
    this.setPlan(null);
  }

  /** Where the viewer is, in degrees around her. She keeps eye contact while that is comfortable. */
  lookAt(yaw: number, pitch: number) {
    const y = ((((yaw % 360) + 540) % 360) - 180), near = 1 - THREE.MathUtils.smoothstep(Math.abs(y), 45, 80);
    this.viewer.set(THREE.MathUtils.clamp(y / 26, -0.85, 0.85) * near, THREE.MathUtils.clamp(pitch / 26, -0.7, 0.7) * near);
    const past = (v: number, from: number, to: number) => 1 - THREE.MathUtils.smoothstep(v, from, to);
    this.frontTo = past(Math.abs(y), 38, 50) * past(pitch, 15, 25) * past(-pitch, 18, 28);
  }

  setMode(m: Mode) {
    if (m === this.mode) return;
    if (this.mode === "speaking") { this.gestures.stop(); this.lastSentence = -1; }
    if (m === "listening") { this.gestures.stop(); this.mood = EMOTION_FACE.curious; }
    this.mode = m;
    this.nextGaze = 0;
  }

  setPlan(p: Plan | null) {
    this.plan = p;
    this.lastSentence = -1;
    this.mood = {};
    const src = EMOTION_FACE[p?.emotion ?? "neutral"], k = p ? 0.45 + 0.6 * p.intensity : 1;
    for (const n in src) this.mood[n] = src[n] * k;
  }

  private onSentence(i: number) {
    this.lastSentence = i;
    const p = this.plan;
    if (!p) return;
    if (i === 0) { if (p.head === "nod") this.nodT = 0; if (p.head === "shake") this.shakeT = 0; }
    const g = p.gestures.find((x) => x.sentence === i);
    if (g) { this.gestures.play(g.name, g.energy); this.sinceGesture = 0; }
  }

  private add(bone: string, x: number, y: number, z: number) {
    const q = this.bone(bone);
    if (q) q.multiply(this.q.setFromEuler(this.e.set(x * D, y * D, z * D)));
  }
  private bone = (b: string) => { const i = this.rig.bone[b]; return i === undefined ? undefined : this.rig.pose[i]; };

  update(dt: number, voice: VoiceClock | null) {
    const t = (this.t += dt), rig = this.rig;
    const speaking = this.mode === "speaking" && !!voice;
    if (voice && voice.sentence !== this.lastSentence && voice.sentence >= 0) this.onSentence(voice.sentence);
    this.level = ease(this.level, voice?.level ?? 0, 9, dt);
    this.sinceGesture += dt;
    for (const q of rig.pose) q.identity();

    // --- Body: breath, sway, then gestures on top ---
    const breath = Math.sin(t * (speaking ? 1.9 : 1.45));
    const sway = noise(t * 0.17, 1), lean = noise(t * 0.13, 2);
    this.body.x = ease(this.body.x, this.mode === "listening" ? 2.6 : this.mode === "thinking" ? -0.8 : 0.6, 2.5, dt);
    this.add("hips", 0, sway * 0.8, 0);
    this.add("spine", this.body.x * 0.5 + lean * 0.5, sway * 1.3, noise(t * 0.15, 3) * 0.9);
    this.add("chest", this.body.x * 0.5 - breath * 0.45, noise(t * 0.21, 4) * 1.2, noise(t * 0.19, 5) * 0.7);
    this.add("shoulderL", 0, 0, breath * 0.55); this.add("shoulderR", 0, 0, -breath * 0.55);
    this.add("skirt", noise(t * 0.4, 6) * 0.5, noise(t * 0.33, 7) * 0.6, -sway * 0.6);
    const arms = this.profile.scale.upperArmR === undefined ? 1 : 0;
    this.add("upperArmL", noise(t * 0.23, 8) * 0.8, 0, 0.6 + breath * 0.4);
    this.add("lowerArmL", -1.2 + noise(t * 0.27, 9) * 1.1, 0, 0);
    this.add("upperArmR", noise(t * 0.22, 10) * 0.8 * arms, 0, (-0.6 - breath * 0.4) * arms);
    this.add("lowerArmR", (-1.2 + noise(t * 0.25, 11) * 1.1) * arms, 0, 0);
    // Emphasis between planned gestures, so long sentences are not frozen.
    if (speaking && this.level > 0.55 && t > this.beatAt && this.sinceGesture > 2.6 && !this.gestures.busy) {
      this.gestures.play("beat", 0.2 + this.level * 0.4);
      this.sinceGesture = 0;
      this.beatAt = t + 2.2 + this.rnd() * 2.5;
    }
    this.gestures.apply(dt, this.bone);

    // --- Gaze ---
    if (t > this.nextGaze) {
      const plan = this.mode === "speaking" ? this.plan?.gaze : undefined;
      const wander = this.mode === "thinking" ? 1 : this.mode === "idle" ? 0.35 : this.mode === "speaking" ? 0.25 : 0.08;
      if (this.mode === "thinking") this.gazeTo.set(this.rnd() < 0.5 ? 0.75 : -0.75, 0.7);
      else if (plan && plan !== "user" && this.rnd() < 0.5) this.gazeTo.set(plan === "away" ? (this.rnd() < 0.5 ? 0.8 : -0.8) : 0.15, plan === "up" ? 0.8 : plan === "down" ? -0.8 : 0);
      else if (this.rnd() < wander) this.gazeTo.set((this.rnd() - 0.5) * 1.1, (this.rnd() - 0.5) * 0.6);
      else this.gazeTo.set((this.rnd() - 0.5) * 0.1, (this.rnd() - 0.5) * 0.08);
      this.nextGaze = t + 0.7 + this.rnd() * (this.mode === "thinking" ? 1.4 : 2.4);
      if (this.gazeTo.distanceTo(this.gaze) > 0.8 && this.rnd() < 0.6) this.nextBlink = Math.min(this.nextBlink, t + 0.03);
    }
    this.gaze.x = ease(this.gaze.x, this.gazeTo.x, 26, dt);
    this.gaze.y = ease(this.gaze.y, this.gazeTo.y, 26, dt);
    this.toViewer.x = ease(this.toViewer.x, this.viewer.x, 5, dt);
    this.toViewer.y = ease(this.toViewer.y, this.viewer.y, 5, dt);
    this.front = ease(this.front, this.frontTo, 7, dt);
    if (this.frontTo === 0 && this.front < 0.01) this.front = 0;
    rig.gaze.set(THREE.MathUtils.clamp(this.gaze.x + this.toViewer.x, -1, 1), THREE.MathUtils.clamp(this.gaze.y + this.toViewer.y, -1, 1)).multiplyScalar(this.front);

    // --- Head: follows gaze, sways, nods with the voice ---
    const tilt = this.mode === "listening" ? 4 : this.mode === "speaking" && this.plan?.head === "tilt_left" ? -5 : this.mode === "speaking" && this.plan?.head === "tilt_right" ? 5 : 0;
    const talk = speaking ? 1 : 0;
    const px = -this.viewer.y * 7 - this.gazeTo.y * 4 + noise(t * 0.31, 12) * 1.3 + talk * (noise(t * 1.5, 13) * 2.4 + this.level * 2.2) + (this.plan?.emotion === "proud" ? -2 : this.plan?.emotion === "sad" ? 4 : 0) * talk;
    const py = this.viewer.x * 9 + this.gazeTo.x * 7 + noise(t * 0.27, 14) * 2.4 + talk * noise(t * 0.9, 15) * 3.4;
    const pr = tilt + noise(t * 0.23, 16) * 1.3 + talk * noise(t * 0.8, 17) * 1.8;
    this.head.x = ease(this.head.x, px, 6, dt); this.head.y = ease(this.head.y, py, 4.5, dt); this.head.z = ease(this.head.z, pr, 3.5, dt);
    let nod = 0, shake = 0;
    if (this.mode === "listening" && this.nodT < 0 && this.rnd() < dt * 0.22) this.nodT = 0;
    if (this.nodT >= 0) { this.nodT += dt; nod = Math.sin(this.nodT * 9) * 5 * Math.max(0, 1 - this.nodT / 0.95); if (this.nodT > 0.95) this.nodT = -1; }
    if (this.shakeT >= 0) { this.shakeT += dt; shake = Math.sin(this.shakeT * 8.5) * 7 * Math.max(0, 1 - this.shakeT / 1.3); if (this.shakeT > 1.3) this.shakeT = -1; }
    const hx = this.head.x + Math.abs(nod) * 0.4 + nod, hy = this.head.y + shake, hz = this.head.z;
    this.add("neck", hx * 0.35, hy * 0.35, hz * 0.4);
    this.add("head", hx * 0.65, hy * 0.65, hz * 0.6);

    // --- Hair lags behind the head like a damped spring ---
    for (const [axis, now] of [["x", hx], ["y", hy]] as const) {
      const prev = this.headPrev[axis];
      this.hairV[axis] += (-(now - prev) * 26 - this.hair[axis] * 60 * dt) - this.hairV[axis] * Math.min(1, 7 * dt);
      this.hair[axis] = THREE.MathUtils.clamp(this.hair[axis] + this.hairV[axis] * dt, -7, 7);
      this.headPrev[axis] = now;
    }
    this.add("hair", this.hair.x, this.hair.y, noise(t * 0.5, 18) * 0.8);

    for (let i = 0; i < rig.pose.length; i++) {
      const n = rig.header.bones[i], lim = this.profile.limits[n] ?? this.profile.limits[n.replace(/[LR]$/, "")];
      if (lim) clampAngle(rig.pose[i], lim);
    }

    // --- Blink: quick to close, slower to open, now and then only half ---
    if (this.blinkT < 0 && t > this.nextBlink && this.front > 0.5) {
      this.blinkT = 0;
      this.blinkDepth = this.rnd() < 0.14 ? 0.45 + this.rnd() * 0.2 : 1;
      this.blinkSkew = (this.rnd() - 0.5) * 0.016;
    }
    let bl = 0, br = 0;
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      bl = blinkCurve(this.blinkT + this.blinkSkew) * this.blinkDepth;
      br = blinkCurve(this.blinkT - this.blinkSkew) * this.blinkDepth;
      if (this.blinkT > BLINK.total + 0.02) {
        this.blinkT = -1;
        this.again = !this.again && this.rnd() < 0.12;
        this.nextBlink = t + (this.again ? 0.14 : (this.mode === "listening" ? 3 : 2) + this.rnd() * 3.5);
      }
    }
    // Lids ride with the eyeball, and a smile narrows the eyes a little.
    const lid = this.front * (0.2 * Math.max(0, -rig.gaze.y) - 0.08 * Math.max(0, rig.gaze.y) + 0.12 * (this.face.cheek_raiser_l ?? 0));
    rig.blink.set(lid + (1 - lid) * bl, lid + (1 - lid) * br);

    // --- Face: mood underneath, mouth from phoneme timing on top ---
    for (const k in this.target) this.target[k] = 0;
    const talkAmp = speaking ? 0.7 : 1; // leave room for the visemes
    for (const n in this.mood) for (const m of this.expand(n)) this.target[m] = (this.target[m] ?? 0) + this.mood[n] * (/lip|jaw|chin/.test(n) ? talkAmp : 1);
    if (this.mode === "thinking") for (const n in EMOTION_FACE.thinking) for (const m of this.expand(n)) this.target[m] = Math.max(this.target[m] ?? 0, EMOTION_FACE.thinking[n]);
    for (const k in this.target) this.face[k] = ease(this.face[k] ?? 0, this.target[k], 5, dt);
    mouthAt(voice?.visemes ?? [], voice ? voice.t + 0.05 : 0, this.mouth);
    // Loudness changes the size of the movement slowly; per-frame loudness would make the lips flutter.
    const amp = voice ? 0.98 + 0.35 * this.level : 0;
    for (const n in this.lips) if (!(n in this.mouth)) this.mouth[n] = 0;
    for (const n in this.mouth) {
      const to = this.mouth[n] * amp, cur = this.lips[n] ?? 0;
      // Lips can shut faster than they open.
      this.lips[n] = ease(cur, to, to < cur && n === "jaw_drop" ? 38 : 26, dt);
    }
    rig.press = ease(rig.press, voice ? closureAt(voice.visemes, voice.t + 0.03) : 1, voice ? 45 : 10, dt);
    rig.expr.fill(0);
    for (const k in this.face) rig.setExpr(k, clampShape(k, this.face[k]));
    for (const n in this.lips) for (const m of this.expand(n)) rig.setExpr(m, clampShape(m, (this.face[m] ?? 0) + this.lips[n]));
    // Brows lift a touch on stressed syllables.
    if (speaking) for (const m of this.expand("inner_brow_raiser")) rig.setExpr(m, clampShape(m, (this.face[m] ?? 0) + Math.max(0, this.level - 0.45) * 0.35));
  }
}
