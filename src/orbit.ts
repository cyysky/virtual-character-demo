import * as THREE from "three";

export interface Pose { yaw: number; pitch: number; distance: number; target: [number, number, number] }

/** Same feel and limits as the viewer the models come from: splat-model.deepmint.studio. */
export const ORBIT = { yaw: 0.28, pitch: 0.24, pan: 8.5e-4, wheel: 1.2e-3, near: 0.85, far: 9, low: [-0.9, -0.9, -0.9], high: [0.9, 1, 0.9] };
const clamp = THREE.MathUtils.clamp;

/** Which drag a pointer press starts. Left rotates; middle, right or Shift + left pans. */
export function dragKind(e: { button: number; shiftKey: boolean; pointerType?: string }): "rotate" | "pan" {
  return e.button === 1 || e.button === 2 || e.shiftKey ? "pan" : "rotate";
}

/** Orbit camera: drag to turn, middle-drag to pan, wheel or pinch to zoom at the pointer, double-click to reset. */
export class OrbitView {
  yaw = 0; pitch = 0; distance = 3; readonly target = new THREE.Vector3();
  pitchLimits: [number, number] = [-42, 78];
  /** True once the user has moved away from the framed view. */
  moved = false;
  onReset: (() => void) | null = null;
  private readonly points = new Map<number, { x: number; y: number }>();
  private drag: { id: number; kind: "rotate" | "pan"; x: number; y: number } | null = null;
  private pinch = { d: 1, x: 0, y: 0 };
  private tween: { from: Pose; to: Pose; t: number; dur: number } | null = null;
  private readonly off = new AbortController();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor(private readonly camera: THREE.PerspectiveCamera, private readonly el: HTMLElement) {
    const o = { signal: this.off.signal }, hard = { signal: this.off.signal, passive: false };
    el.style.touchAction = "none";
    el.style.cursor = "grab";
    // Middle button: stop autoscroll on Windows and paste-on-middle-click on Linux.
    el.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); }, hard);
    el.addEventListener("auxclick", (e) => e.preventDefault(), hard);
    el.addEventListener("contextmenu", (e) => e.preventDefault(), hard);
    for (const g of ["gesturestart", "gesturechange"]) el.addEventListener(g, (e) => e.preventDefault(), hard);
    el.addEventListener("pointerdown", (e) => this.down(e), o);
    el.addEventListener("pointermove", (e) => this.move(e), o);
    for (const n of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.addEventListener(n, (e) => this.release(e), o);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.tween = null;
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      this.zoom(Math.exp(clamp(px, -600, 600) * ORBIT.wheel * (e.ctrlKey || e.metaKey ? 2.2 : 1)), e.clientX, e.clientY);
    }, hard);
    el.addEventListener("dblclick", () => this.onReset?.(), o);
  }

  get pose(): Pose { return { yaw: this.yaw, pitch: this.pitch, distance: this.distance, target: this.target.toArray() }; }

  /** Jump, or glide in `ms`. */
  go(to: Pose, ms = 0) {
    this.moved = false;
    if (!ms) { this.tween = null; this.set(to); return; }
    const from = this.pose;
    from.yaw = to.yaw - ((((to.yaw - from.yaw) % 360) + 540) % 360 - 180); // shortest way round
    this.tween = { from, to, t: 0, dur: ms / 1000 };
  }

  update(dt: number) {
    const w = this.tween;
    if (!w) return;
    w.t = Math.min(1, w.t + dt / w.dur);
    const k = 1 - (1 - w.t) ** 3, m = (a: number, b: number) => a + (b - a) * k;
    this.set({ yaw: m(w.from.yaw, w.to.yaw), pitch: m(w.from.pitch, w.to.pitch), distance: m(w.from.distance, w.to.distance),
      target: w.from.target.map((v, i) => m(v, w.to.target[i])) as Pose["target"] });
    if (w.t >= 1) this.tween = null;
  }

  dispose() { this.off.abort(); }

  private set(p: Pose) { this.yaw = p.yaw; this.pitch = p.pitch; this.distance = p.distance; this.target.fromArray(p.target); this.apply(); }

  private apply() {
    this.pitch = clamp(this.pitch, ...this.pitchLimits);
    const y = this.yaw * THREE.MathUtils.DEG2RAD, p = this.pitch * THREE.MathUtils.DEG2RAD, c = Math.cos(p) * this.distance;
    this.camera.position.set(this.target.x + c * Math.sin(y), this.target.y + this.distance * Math.sin(p), this.target.z + c * Math.cos(y));
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  private slide(x: number, y: number) {
    this.right.setFromMatrixColumn(this.camera.matrixWorld, 0);
    this.up.setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.target.addScaledVector(this.right, x).addScaledVector(this.up, y);
    this.target.fromArray(this.target.toArray().map((v, i) => clamp(v, ORBIT.low[i], ORBIT.high[i])));
    this.moved = true;
  }

  private pan(dx: number, dy: number) { const k = this.distance * ORBIT.pan; this.slide(-dx * k, dy * k); this.apply(); }

  /** Zoom, keeping the point under the pointer in place. */
  private zoom(f: number, x: number, y: number) {
    const was = this.distance;
    this.distance = clamp(was * f, ORBIT.near, ORBIT.far);
    const r = this.el.getBoundingClientRect(), half = Math.tan((this.camera.fov * Math.PI) / 360) * (was - this.distance);
    this.slide((((x - r.left) / r.width) * 2 - 1) * half * this.camera.aspect, (1 - ((y - r.top) / r.height) * 2) * half);
    this.apply();
  }

  private down(e: PointerEvent) {
    this.tween = null;
    this.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (this.points.size >= 2) { this.pinch = this.spread(); this.drag = null; return; }
    this.drag = { id: e.pointerId, kind: dragKind(e), x: e.clientX, y: e.clientY };
    this.el.style.cursor = this.drag.kind === "pan" ? "move" : "grabbing";
  }

  private spread() {
    const [a, b] = [...this.points.values()];
    return { d: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  private move(e: PointerEvent) {
    const p = this.points.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (this.points.size >= 2) {
      const was = this.pinch, now = (this.pinch = this.spread());
      this.zoom(was.d / now.d, now.x, now.y);
      this.pan(now.x - was.x, now.y - was.y);
      return;
    }
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX; d.y = e.clientY;
    if (d.kind === "pan") this.pan(dx, dy);
    else { this.yaw -= dx * ORBIT.yaw; this.pitch += dy * ORBIT.pitch; this.moved = true; this.apply(); }
  }

  private release(e: PointerEvent) {
    if (!this.points.delete(e.pointerId)) return;
    this.drag = null;
    this.el.style.cursor = "grab";
    if (this.points.size === 1) { // one finger left after a pinch keeps turning
      const [id, p] = [...this.points][0];
      this.drag = { id, kind: "rotate", x: p.x, y: p.y };
    }
  }
}
