import * as THREE from "three";
import { SparkRenderer } from "@sparkjsdev/spark";
import { AvatarRig } from "./avatarRig";
import { loadAsset } from "./assetCache";
import { OrbitView, type Pose } from "./orbit";
import { unpackRig } from "./rigFile";

/** Pitch limits from the source site's catalogue. */
const PITCH: Record<string, [number, number]> = { "ivory-elf-3d": [-42, 78], "sleeve-qipao-b-3d": [-36, 76] };

export type ViewName = "face" | "portrait" | "half" | "full";

/**
 * The models were tuned in PlayCanvas, where a splat fades to exactly zero at its edge.
 * (It also skips sub-pixel splats. We must not: rebuilt lips and lids are finer than that.)
 */
function matchSourceViewer(spark: SparkRenderer) {
  const m = spark.material as THREE.ShaderMaterial;
  const swap = (src: string, from: string, to: string) => {
    if (!src.includes(from)) throw new Error("Spark's splat shader changed; review matchSourceViewer");
    return src.replace(from, to);
  };
  m.fragmentShader = swap(m.fragmentShader, "rgba.a * exp(-0.5 * z2)", "rgba.a * (exp(-0.5 * z2) - 0.01831563888) * 1.01865736");
}

/** Owns the renderer, camera and the current character. */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(26, 1, 0.05, 50);
  readonly controls: OrbitView;
  readonly spark: SparkRenderer;
  rig: AvatarRig | null = null;
  onFrame: ((dt: number, t: number) => void) | null = null;
  fps = 0;
  loadedFrom: "browser" | "network" | null = null;
  private timer = new THREE.Timer();
  private readonly head = new THREE.Vector3();
  private ro: ResizeObserver;
  private frames = 0;
  private fpsAt = 0;
  private loadId = 0;
  private view: ViewName = "half";

  constructor(private host: HTMLElement, opts: { pixelRatio?: number; preserve?: boolean } = {}) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: opts.preserve });
    this.renderer.setPixelRatio(opts.pixelRatio ?? Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setClearColor(0x0b0b0d, 1);
    host.appendChild(this.renderer.domElement);
    this.spark = new SparkRenderer({ renderer: this.renderer, accumExtSplats: true, sortRadial: false, preBlurAmount: 0.3, minAlpha: 1 / 255 });
    matchSourceViewer(this.spark);
    this.scene.add(this.spark);
    this.controls = new OrbitView(this.camera, this.renderer.domElement);
    this.controls.onReset = () => this.setView(this.view, 0, 600);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    this.renderer.setAnimationLoop((t) => this.tick(t));
  }

  private resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.rig && !this.controls.moved) this.setView(this.view);
  }

  /** Size on the model of the fixed screen blur, at the face. */
  private faceBlur(rig: AvatarRig) {
    const d = this.camera.position.distanceTo(rig.boneWorld("head", this.head));
    const px = (2 * d * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / this.renderer.domElement.height;
    return this.spark.preBlurAmount * px * px;
  }

  private tick(t: number) {
    this.timer.update(t);
    const dt = Math.min(this.timer.getDelta(), 0.1);
    this.onFrame?.(dt, t / 1000);
    if (this.rig) { this.rig.blur = this.faceBlur(this.rig); this.rig.update(); }
    this.controls.update(dt);
    this.renderer.render(this.scene, this.camera);
    this.frames++;
    if (t - this.fpsAt > 1000) { this.fps = (this.frames * 1000) / (t - this.fpsAt); this.frames = 0; this.fpsAt = t; }
  }

  async load(id: string, onProgress?: (f: number) => void) {
    const ticket = ++this.loadId;
    const { data, from } = await loadAsset(`/rig/${id}.rig`, onProgress);
    if (ticket !== this.loadId) return null;
    const file = await unpackRig(data);
    this.loadedFrom = from;
    if (ticket !== this.loadId) return null;
    const rig = new AvatarRig(file);
    await rig.mesh.initialized;
    if (ticket !== this.loadId) { rig.dispose(); return null; }
    this.rig?.dispose();
    this.rig = rig;
    this.scene.add(rig.group);
    this.setView(this.view);
    return rig;
  }

  setView(v: ViewName, yaw = 0, ms = 0) {
    this.view = v;
    if (!this.rig) return;
    const head = this.rig.joint("head"), hips = this.rig.joint("hips");
    const unit = this.rig.header.mm * 1000; // one GNM metre in model units
    const span = { face: 0.3, portrait: 0.52, half: 1.02, full: 0 }[v] * unit;
    const height = v === "full" ? 1.86 : span;
    const cy = v === "full" ? 0 : v === "half" ? head.y + 0.235 * unit - height / 2 : v === "portrait" ? head.y - 0.02 * unit : head.y + 0.035 * unit;
    const cx = v === "full" ? 0 : THREE.MathUtils.lerp(head.x, hips.x, 0.3);
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const minW = v === "half" ? 0.62 * unit : height * 0.55;
    const dist = Math.max(height / 2 / tan, minW / 2 / tan / this.camera.aspect);
    this.controls.pitchLimits = PITCH[this.rig.header.id] ?? [-42, 78];
    const pose: Pose = { yaw: yaw * THREE.MathUtils.RAD2DEG, pitch: 0, distance: dist, target: [cx, cy, 0] };
    this.controls.go(pose, ms);
  }

  dispose() {
    this.loadId++;
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    this.controls.dispose();
    this.rig?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
