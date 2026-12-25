import * as THREE from "three";
import { ExtSplats, SplatMesh, dyno } from "@sparkjsdev/spark";
import type { RigFile, RigHeader } from "./rigFile";

const TEX_W = 2048;
const VTX_W = 128;

const PATCH_W = 1024;
const SPZ_COLOUR = 0.28209479177387814 / 0.15;

const GLSL = /* glsl */ `
float vcGap(sampler2D tGap, float u, int n) {
  float x = clamp(u, 0.0, 1.0) * float(n - 1);
  int i = min(int(x), n - 2);
  return mix(texelFetch(tGap, ivec2(i, 0), 0).x, texelFetch(tGap, ivec2(i + 1, 0), 0).x, x - float(i));
}
void vcDeform(inout Gsplat g, usampler2D tSkinI, usampler2D tSkinW, usampler2D tFaceI, usampler2D tFaceW,
              sampler2D tVtx, sampler2D tBone, sampler2D tPatch, sampler2D tGap, vec4 gaze, vec4 face, vec4 info, vec4 live) {
  ivec2 c = ivec2(g.index % ${TEX_W}, g.index / ${TEX_W});
  uvec4 fw = texelFetch(tFaceW, c, 0);
  uvec4 fi = texelFetch(tFaceI, c, 0);
  if (fw.z > 0u) {
    vec3 b = vec3(float(fw.x), float(fw.y), 0.0) / 255.0;
    b.z = max(0.0, 1.0 - b.x - b.y);
    vec3 d = vec3(0.0);
    for (int k = 0; k < 3; k++) {
      int v = int(fi[k]);
      d += b[k] * texelFetch(tVtx, ivec2(v % ${VTX_W}, v / ${VTX_W}), 0).xyz;
    }
    g.center += d * (float(fw.z) / 255.0);
  }
  // Resting face: the untouched capture. Moving parts fade to their rebuilt versions.
  if (fi.w > 0u) {
    float on = live[int(fi.w & 3u) - 1];
    g.rgba.a *= (fi.w >> 2u) == 1u ? 1.0 - smoothstep(0.45, 1.0, on) : smoothstep(0.0, 0.55, on);
  }
  // Baked lips, lids and eyes. See tools/face_patch.py for the row layout.
  int pi = g.index - int(info.x);
  if (pi >= 0) {
    ivec2 pc = ivec2((pi % ${PATCH_W}) * 3, pi / ${PATCH_W});
    vec4 p0 = texelFetch(tPatch, pc, 0), p1 = texelFetch(tPatch, pc + ivec2(1, 0), 0), p2 = texelFetch(tPatch, pc + ivec2(2, 0), 0);
    int kind = int(p2.x + 0.5);
    float bl = p2.w < 0.5 ? face.x : face.y;
    float on = kind >= 1 && kind <= 3 ? (p2.w < 0.5 ? live.x : live.y) : live.z;
    if (kind == 1) { // lid: slides over the eyeball on an arc
      g.center += p0.xyz * bl;
      g.center.z += p0.w * 4.0 * bl * (1.0 - bl);
      bool lash = p2.z > 1.5;
      float m = lash ? smoothstep(0.35, 0.9, bl) : smoothstep(0.05, 0.75, bl);
      g.rgba = mix(g.rgba, p1, m);
    } else if (kind == 2 || kind == 3) { // iris, eyeball
      vec2 o = p2.w < 0.5 ? gaze.xy : gaze.zw;
      if (kind == 3) {
        // No white under the iris: the layers are closer than the depth sort can tell apart.
        g.rgba.a *= smoothstep(0.80, 0.94, length(p0.xy - o * p0.z));
        o = vec2(0.0);
      } else {
        g.center.xy += o;
        g.center.z += dot(p0.xy, o) + dot(p0.zw, o * o); // stay on the eyeball
      }
      g.rgba.rgb *= 1.0 - 0.45 * clamp(bl, 0.0, 1.0);
      // Nothing behind a lid may show through it.
      float oy = o.y / info.z;
      g.rgba.a *= (1.0 - smoothstep(0.12, 0.26, bl - p2.y + oy * p1.a)) * smoothstep(-0.9, -0.3, p2.z + oy - 1.3 * bl);
    } else if (kind == 4) { // lip skin: the contact shadow lifts as the lips part
      float gp = vcGap(tGap, p2.y, int(info.y));
      g.rgba.rgb = mix(g.rgba.rgb, p1.rgb, p2.z * smoothstep(0.2, 2.4, gp));
    } else if (kind >= 5) { // inside of the mouth
      // Judged by the opening right here: where the lips touch, nothing inside may show.
      float gp = vcGap(tGap, p2.y, int(info.y));
      g.rgba = vec4(p1.rgb, p1.a * (p2.z > 0.5 ? smoothstep(0.12, 0.7, gp) : smoothstep(0.5, 1.8, gp)));
      if (p2.z < 0.5) g.rgba.rgb *= mix(0.5, 1.0, smoothstep(0.5, 8.0, face.z));
    }
    g.rgba.a *= smoothstep(0.0, 0.55, on);
    // The renderer widens every splat by a fixed blur in pixels. From afar that is many times the size of
    // these fine splats, so lids and eye white would spread over the iris. Thin them out by the same factor.
    vec2 s2 = g.scales.xy * g.scales.xy;
    g.rgba.a = 1.0 - pow(1.0 - min(g.rgba.a, 0.9995), sqrt(s2.x * s2.y / ((s2.x + live.w) * (s2.y + live.w))));
  }
  uvec4 si = texelFetch(tSkinI, c, 0);
  vec4 sw = vec4(texelFetch(tSkinW, c, 0)) / 255.0;
  vec3 p = vec3(0.0);
  vec4 q = vec4(0.0);
  vec4 h = vec4(g.center, 1.0);
  for (int k = 0; k < 4; k++) {
    if (sw[k] <= 0.0) continue;
    int b = int(si[k]);
    p += sw[k] * vec3(dot(texelFetch(tBone, ivec2(0, b), 0), h), dot(texelFetch(tBone, ivec2(1, b), 0), h),
                      dot(texelFetch(tBone, ivec2(2, b), 0), h));
    q += sw[k] * texelFetch(tBone, ivec2(3, b), 0);
  }
  g.center = p;
  q = normalize(q);
  vec4 r = g.quaternion;
  g.quaternion = vec4(q.w * r.xyz + r.w * q.xyz + cross(q.xyz, r.xyz), q.w * r.w - dot(q.xyz, r.xyz));
}`;

function intTexture(data: Uint8Array | Uint16Array, count: number) {
  const h = Math.ceil(count / TEX_W);
  const short = data instanceof Uint16Array;
  const full = short ? new Uint16Array(TEX_W * h * 4) : new Uint8Array(TEX_W * h * 4);
  full.set(data);
  const t = new THREE.DataTexture(full, TEX_W, h, THREE.RGBAIntegerFormat, short ? THREE.UnsignedShortType : THREE.UnsignedByteType);
  t.internalFormat = short ? "RGBA16UI" : "RGBA8UI";
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

function floatTexture(w: number, h: number) {
  const t = new THREE.DataTexture(new Float32Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

/**
 * The rebuilt skin is a grid of flat splats that all face forward, so on the sides of the jaw it
 * opens like a blind and shows what is behind. Tilt and stretch each one along the slope of the
 * surface. Seen from the front that covers exactly the same area as before.
 */
function layOnSurface(h: RigHeader, pos: Float32Array, scl: Float32Array, quat: Float32Array, patch: Float32Array) {
  const { base, count } = h.patch, cell = 0.5 * h.mm, sum = new Map<number, [number, number]>();
  const key = (x: number, y: number) => Math.round(x / cell) * 65536 + Math.round(y / cell);
  const skin: number[] = [];
  for (let i = 0; i < count; i++) {
    const kind = patch[i * 12 + 8], o = (base + i) * 3;
    if (kind !== 0 && kind !== 4) continue;
    skin.push(base + i);
    const k = key(pos[o], pos[o + 1]), c = sum.get(k);
    if (c) { c[0] += pos[o + 2]; c[1]++; } else sum.set(k, [pos[o + 2], 1]);
  }
  const z = (x: number, y: number) => { const c = sum.get(key(x, y)); return c ? c[0] / c[1] : NaN; };
  const slope = (x: number, y: number, dx: number, dy: number) => {
    let t = 0, n = 0;
    for (const s of [2, 3]) {
      const a = z(x + dx * s * cell, y + dy * s * cell), b = z(x - dx * s * cell, y - dy * s * cell), m = z(x, y);
      const g = isNaN(a) ? (m - b) / (s * cell) : isNaN(b) ? (a - m) / (s * cell) : (a - b) / (2 * s * cell);
      if (!isNaN(g)) { t += g; n++; }
    }
    return n ? t / n : 0;
  };
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), u = new THREE.Vector3(), v = new THREE.Vector3(), w = new THREE.Vector3();
  for (const i of skin) {
    const o = i * 3, gx = slope(pos[o], pos[o + 1], 1, 0), gy = slope(pos[o], pos[o + 1], 0, 1), g = Math.hypot(gx, gy);
    if (g < 0.05) continue;
    const s = Math.min(g, 4); // beyond that it is a jump to something behind, not skin
    u.set(gx / g, gy / g, s).normalize(); v.set(-gy / g, gx / g, 0); w.crossVectors(u, v);
    q.setFromRotationMatrix(M.makeBasis(u, v, w));
    if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
    scl[o] += 0.5 * Math.log(1 + s * s);
    quat[o] = q.x; quat[o + 1] = q.y; quat[o + 2] = q.z;
  }
}

/**
 * While she talks, the captured skin around the mouth gives way to the rebuilt lips. From the side one
 * could see past the edge of the rebuilt part into the hollow scan. So captured splats that lie wholly
 * outside its inner area stay visible all the time.
 */
function keepOuterSkin(h: RigHeader, pos: Float32Array, scl: Float32Array, quat: Float32Array, patch: Float32Array, face: Uint16Array) {
  const { base, count } = h.patch, mm = h.mm, bins = new Map<number, [number, number]>();
  let x0 = Infinity, x1 = -Infinity;
  for (let i = 0; i < count; i++) {
    if (patch[i * 12 + 8] !== 4) continue; // the lips themselves, evenly above and below the line where they meet
    const o = (base + i) * 3, b = Math.round(pos[o] / mm), c = bins.get(b);
    x0 = Math.min(x0, pos[o]); x1 = Math.max(x1, pos[o]);
    if (c) { c[0] += pos[o + 1]; c[1]++; } else bins.set(b, [pos[o + 1], 1]);
  }
  const cx = (x0 + x1) / 2, hw = (x1 - x0) / 2;
  const seam = (x: number) => { const c = bins.get(Math.round(Math.min(x1 - mm, Math.max(x0 + mm, x)) / mm)); return c ? c[0] / c[1] : h.mouth[1]; };
  // 0 at the middle of the mouth, 1 at the edge of the rebuilt area; same shape as in tools/face_patch.py.
  const rho = (x: number, y: number) => {
    const d = y - seam(x);
    return Math.sqrt((Math.abs(x - cx) / (hw + 14 * mm)) ** 2.6 + (Math.abs(d) / ((d > 0 ? 14.5 : 24.5) * mm)) ** 2.6);
  };
  const q = new THREE.Quaternion(), a = new THREE.Vector3();
  for (let i = 0; i < base; i++) {
    if (face[i * 4 + 3] !== 3 + 4) continue; // mouth region, shown at rest
    const o = i * 3, x = quat[o], y = quat[o + 1], z = quat[o + 2];
    q.set(x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)));
    let near = rho(pos[o], pos[o + 1]);
    for (let k = 0; k < 3; k++) {
      a.set(+(k === 0), +(k === 1), +(k === 2)).applyQuaternion(q).multiplyScalar(2 * Math.exp(scl[o + k]));
      near = Math.min(near, rho(pos[o] + a.x, pos[o + 1] + a.y), rho(pos[o] - a.x, pos[o + 1] - a.y));
    }
    if (near > 0.5) face[i * 4 + 3] = 0;
  }
}

/** A splat character: skeleton pose + GNM face expression in, deformed splats out. */
export class AvatarRig {
  readonly group = new THREE.Group();
  readonly header: RigHeader;
  readonly mesh: SplatMesh;
  /** Local rotation of every bone relative to the scanned pose. */
  readonly pose: THREE.Quaternion[];
  /** Hips translation in model units. */
  readonly rootOffset = new THREE.Vector3();
  /** GNM OpenXR expression weights, by header.expressions index. */
  readonly expr: Float32Array;
  /** Gaze, -1..1 (x = character's left, y = up). */
  readonly gaze = new THREE.Vector2();
  /** 0 open .. 1 closed, for left and right eye. Slightly negative opens wider. */
  readonly blink = new THREE.Vector2();
  readonly bone: Record<string, number> = {};
  private readonly exprIndex: Record<string, number> = {};
  private readonly exprData: Int16Array;
  private readonly vtxTex: THREE.DataTexture;
  private readonly boneTex: THREE.DataTexture;
  private readonly textures: THREE.Texture[] = [];
  private readonly world: THREE.Matrix4[];
  private readonly worldQ: THREE.Quaternion[];
  private readonly gazeU = new THREE.Vector4();
  private readonly faceU = new THREE.Vector4();
  private readonly infoU = new THREE.Vector4();
  private readonly liveU = new THREE.Vector4();
  /** Variance of the renderer's blur at the face, in model units. Set by the stage. */
  blur = 0;
  /** Checks only: 1 forces the rebuilt eyes and mouth even at rest. */
  forceLive = 0;
  private readonly gapTex: THREE.DataTexture;
  private readonly rimIndex: Uint16Array;
  private readonly rimBlend: Float32Array;
  private readonly sealVertex: Uint16Array;
  private readonly sealWeight: Float32Array;
  /** 0..1: how firmly the lips are pressed together, for p, b, m and rest. */
  press = 0;
  private readonly mouthExpr: boolean[];
  private lastDisp = "";

  constructor(rig: RigFile) {
    const h = (this.header = rig.header);
    const n = h.splats;
    h.bones.forEach((b, i) => (this.bone[b] = i));
    h.expressions.forEach((e, i) => (this.exprIndex[e] = i));
    this.pose = h.bones.map(() => new THREE.Quaternion());
    this.world = h.bones.map(() => new THREE.Matrix4());
    this.worldQ = h.bones.map(() => new THREE.Quaternion());
    this.expr = new Float32Array(h.expressions.length);
    this.mouthExpr = h.expressions.map((n) => /^(lip|lower_lip|upper_lip|jaw|mouth|chin|cheek_puff|cheek_suck|dimpler|tongue)/.test(n));
    this.exprData = rig.i16("gnmExpr");

    const pos = rig.f32("position"), scl = rig.f32("logScale"), quat = rig.f32("quat"), rgba = rig.u8("rgba");
    const patchData = rig.f32("patch");
    const faceIndex = rig.u16("faceIndex").slice();
    keepOuterSkin(h, pos, scl, quat, patchData, faceIndex);
    layOnSurface(h, pos, scl, quat, patchData);
    const enc = new ExtSplats({ maxSplats: n });
    enc.ensureSplats(n);
    const c = new THREE.Vector3(), s = new THREE.Vector3(), q = new THREE.Quaternion(), col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      c.fromArray(pos, i * 3); s.set(Math.exp(scl[i * 3]), Math.exp(scl[i * 3 + 1]), Math.exp(scl[i * 3 + 2]));
      const x = quat[i * 3], y = quat[i * 3 + 1], z = quat[i * 3 + 2];
      q.set(x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))).normalize();
      // SPZ colour bytes: highlights decode to more than 1 and are only clamped on screen.
      col.r = (rgba[i * 4] / 255 - 0.5) * SPZ_COLOUR + 0.5; col.g = (rgba[i * 4 + 1] / 255 - 0.5) * SPZ_COLOUR + 0.5; col.b = (rgba[i * 4 + 2] / 255 - 0.5) * SPZ_COLOUR + 0.5;
      enc.setSplat(i, c, s, q, rgba[i * 4 + 3] / 255, col);
    }

    // Hand finished arrays to a fresh instance so its GPU textures are created from full data.
    const splats = new ExtSplats({ extArrays: enc.extArrays, numSplats: n });

    const tSkinI = intTexture(rig.u8("skinIndex"), n), tSkinW = intTexture(rig.u8("skinWeight"), n);
    const tFaceI = intTexture(faceIndex, n), tFaceW = intTexture(rig.u8("faceWeight"), n);
    this.vtxTex = floatTexture(VTX_W, Math.ceil(h.gnmVertices / VTX_W));
    this.boneTex = floatTexture(4, h.bones.length);
    const patch = floatTexture(PATCH_W * 3, Math.ceil(h.patch.count / PATCH_W));
    (patch.image.data as Float32Array).set(patchData);
    this.gapTex = floatTexture(h.patch.columns, 1);
    this.infoU.set(h.patch.base, h.patch.columns, h.mm, 0);
    this.textures.push(tSkinI, tSkinW, tFaceI, tFaceW, this.vtxTex, this.boneTex, patch, this.gapTex);

    const deform = new dyno.Dyno({
      inTypes: { gsplat: dyno.Gsplat, si: "usampler2D", sw: "usampler2D", fi: "usampler2D", fw: "usampler2D", vt: "sampler2D", bt: "sampler2D", pt: "sampler2D", gt: "sampler2D", gz: "vec4", fc: "vec4", nf: "vec4", lv: "vec4" },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => [dyno.unindent(GLSL)],
      statements: ({ inputs: a, outputs: o }) => [
        `${o.gsplat} = ${a.gsplat};`,
        `vcDeform(${o.gsplat}, ${a.si}, ${a.sw}, ${a.fi}, ${a.fw}, ${a.vt}, ${a.bt}, ${a.pt}, ${a.gt}, ${a.gz}, ${a.fc}, ${a.nf}, ${a.lv});`,
      ],
    });
    const uni = {
      si: new dyno.DynoUsampler2D({ value: tSkinI }), sw: new dyno.DynoUsampler2D({ value: tSkinW }),
      fi: new dyno.DynoUsampler2D({ value: tFaceI }), fw: new dyno.DynoUsampler2D({ value: tFaceW }),
      vt: new dyno.DynoSampler2D({ value: this.vtxTex }), bt: new dyno.DynoSampler2D({ value: this.boneTex }),
      pt: new dyno.DynoSampler2D({ value: patch }), gt: new dyno.DynoSampler2D({ value: this.gapTex }),
      gz: new dyno.DynoVec4({ value: this.gazeU }), fc: new dyno.DynoVec4({ value: this.faceU }), nf: new dyno.DynoVec4({ value: this.infoU }), lv: new dyno.DynoVec4({ value: this.liveU }),
    };
    const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => ({
      gsplat: deform.apply({ gsplat, ...uni } as never).gsplat,
    }));
    this.mesh = new SplatMesh({ extSplats: splats, objectModifiers: [modifier], editable: false, raycastable: false });
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);

    this.rimIndex = rig.u16("rimIndex");
    this.rimBlend = rig.f32("rimBlend");
    this.sealVertex = rig.u16("sealVertex");
    this.sealWeight = rig.f32("sealWeight");
    this.update();
  }

  setExpr(name: string, w: number) {
    const i = this.exprIndex[name];
    if (i === undefined) throw new Error(`Unknown GNM expression ${name}`);
    this.expr[i] = w;
  }

  joint(name: string) { return new THREE.Vector3(...this.header.joints[this.bone[name]]); }

  boneWorld(name: string, out = new THREE.Vector3()) {
    return out.set(...this.header.joints[this.bone[name]]).applyMatrix4(this.world[this.bone[name]]);
  }

  /** Recompute displacements and bones. Call once per frame after setting inputs. */
  update() {
    const h = this.header;
    // --- GNM face ---
    const e = this.expr;
    const sig = Array.from(e, (v) => Math.round(v * 2000)).join() + Math.round(this.press * 200);
    if (sig !== this.lastDisp) {
      this.lastDisp = sig;
      const nv = h.gnmVertices, out = this.vtxTex.image.data as Float32Array;
      out.fill(0);
      for (let k = 0; k < e.length; k++) {
        if (Math.abs(e[k]) < 1e-3) continue;
        const f = (e[k] * h.exprScale[k]) / 32767, d = this.exprData, o = k * nv * 3;
        for (let v = 0, a = 0, b = o; v < nv; v++, a += 4, b += 3) {
          out[a] += f * d[b]; out[a + 1] += f * d[b + 1]; out[a + 2] += f * d[b + 2];
        }
      }
      this.contactLips(out);
      this.vtxTex.needsUpdate = true;
    }
    // Eyeballs turn about 14 degrees sideways and 9 up or down at full gaze.
    const gx = this.gaze.x * 2.9 * h.mm, gy = this.gaze.y * 1.8 * h.mm;
    this.gazeU.set(gx, gy, gx, gy);
    this.faceU.set(this.blink.x, this.blink.y, this.gapMax, 0);

    // How far each part has left its resting state: left eye, right eye, mouth.
    const ss = THREE.MathUtils.smoothstep, look = ss(this.gaze.length(), 0.06, 0.28);
    let lips = 0;
    for (let i = 0; i < e.length; i++) if (this.mouthExpr[i]) lips = Math.max(lips, Math.abs(e[i]));
    this.liveU.set(Math.max(look, ss(Math.abs(this.blink.x), 0.015, 0.1), this.forceLive), Math.max(look, ss(Math.abs(this.blink.y), 0.015, 0.1), this.forceLive),
      Math.max(ss(lips, 0.06, 0.18), ss(this.gapMax, 0.03, 0.2), this.forceLive), this.blur);

    // --- Skeleton (rest pose has identity rotations) ---
    const bt = this.boneTex.image.data as Float32Array;
    const j = new THREE.Vector3(), m = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
    for (let b = 0; b < h.bones.length; b++) {
      j.set(...h.joints[b]);
      const p = h.parents[b];
      // skin matrix = parentSkin * T(j) R T(-j)
      const t = j.clone().sub(j.clone().applyQuaternion(this.pose[b]));
      if (p < 0) t.add(this.rootOffset);
      m.compose(t, this.pose[b], one);
      if (p < 0) { this.world[b].copy(m); this.worldQ[b].copy(this.pose[b]); }
      else { this.world[b].multiplyMatrices(this.world[p], m); this.worldQ[b].multiplyQuaternions(this.worldQ[p], this.pose[b]); }
      const q = this.worldQ[b];
      if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      const w = this.world[b].elements, o = b * 16;
      for (let row = 0; row < 3; row++) for (let c = 0; c < 4; c++) bt[o + row * 4 + c] = w[c * 4 + row];
      bt[o + 12] = q.x; bt[o + 13] = q.y; bt[o + 14] = q.z; bt[o + 15] = q.w;
    }
    this.boneTex.needsUpdate = true;
    this.mesh.updateVersion();
  }

  private gapMax = 0;
  /**
   * The two lips deform independently, so nothing stops them passing through each
   * other or leaving a hairline crack. Pull both rims to a shared contact line
   * wherever they overlap or nearly touch, and carry the nearby skin along.
   */
  private contactLips(out: Float32Array) {
    const n = this.header.patch.columns, mm = this.header.mm, gap = this.gapTex.image.data as Float32Array;
    // Movement of the lip edge at column k. The splats meet exactly at rest, so the difference is the gap.
    const move = (k: number, lip: number, axis: number) => {
      const o = (lip * n + k) * 3;
      let d = 0;
      for (let i = 0; i < 3; i++) d += out[this.rimIndex[o + i] * 4 + axis] * this.rimBlend[o + i];
      return d;
    };
    const fix = new Float32Array(n), fixZ = new Float32Array(n);
    this.gapMax = 0;
    for (let k = 0; k < n; k++) {
      const g = move(k, 0, 1) - move(k, 1, 1), p = Math.max(0, g), e = 0.45 * mm;
      const want = ((p * p) / (p + e)) * (1 - this.press);
      fix[k] = (want - g) / 2;
      // Where they touch, they also touch in depth.
      fixZ[k] = ((move(k, 1, 2) - move(k, 0, 2)) / 2) * Math.max(0, 1 - want / (1.5 * mm));
      gap[k * 4] = want / mm;
      this.gapMax = Math.max(this.gapMax, want / mm);
    }
    for (let i = 0; i < this.sealVertex.length; i++) {
      const c = this.sealWeight[i * 2], w = this.sealWeight[i * 2 + 1], j = Math.min(n - 2, Math.max(0, Math.floor(c))), f = Math.min(1, Math.max(0, c - j));
      const v = this.sealVertex[i] * 4;
      out[v + 1] += (fix[j] * (1 - f) + fix[j + 1] * f) * w;
      out[v + 2] += (fixZ[j] * (1 - f) + fixZ[j + 1] * f) * w;
    }
    this.gapTex.needsUpdate = true;
  }

  dispose() {
    this.mesh.dispose();
    this.textures.forEach((t) => t.dispose());
    this.group.removeFromParent();
  }
}
