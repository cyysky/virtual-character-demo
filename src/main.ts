import { loadAsset } from "./assetCache";
import type { ClipFile } from "./motion";
import { Performer, type VoiceClock } from "./performer";
import { Stage, type ViewName } from "./stage";
import type { Plan, Viseme } from "./types";

/** One recording: written by tools/record.py into assets/speech.json. */
export interface Take { audio: string; seconds: number; sentences: { text: string; start: number; end: number }[]; visemes: Viseme[] }
export interface Events { progress?(f: number): void; sentence?(text: string): void; end?(): void }

/** A 3D character that plays recorded lines with lips, face and body in time. */
export class Avatar {
  readonly stage: Stage;
  private performer: Performer | null = null;
  private clips: Promise<ClipFile> | null = null;
  private ctx: AudioContext | null = null;
  private analyser!: AnalyserNode;
  private readonly wave = new Float32Array(1024);
  private readonly sounds = new Map<string, Promise<ArrayBuffer>>();
  private now: { take: Take; src: AudioBufferSourceNode; at: number; shown: number } | null = null;
  private turn = 0;

  constructor(host: HTMLElement, private readonly on: Events = {}) {
    this.stage = new Stage(host);
    this.stage.onFrame = (dt) => {
      const p = this.performer;
      if (!p) return;
      p.lookAt(this.stage.controls.yaw, this.stage.controls.pitch);
      p.update(dt, this.clock());
    };
  }

  async load(id: string) {
    this.stop();
    this.clips ??= loadAsset("/clips.json").then(({ data }) => JSON.parse(new TextDecoder().decode(data)) as ClipFile);
    const [rig, clips] = await Promise.all([this.stage.load(id, (f) => this.on.progress?.(f)), this.clips]);
    if (!rig) return false; // another character was chosen meanwhile
    this.performer = new Performer(rig, clips);
    return true;
  }

  view(v: ViewName) { this.stage.setView(v, 0, 600); }

  private sound(url: string) {
    let s = this.sounds.get(url);
    if (!s) {
      s = fetch(url).then((r) => { if (!r.ok) throw new Error(`${url} could not be loaded (${r.status})`); return r.arrayBuffer(); });
      s.catch(() => this.sounds.delete(url));
      this.sounds.set(url, s);
    }
    return s;
  }
  /** Fetch recordings ahead of time, so a button answers at once. */
  prepare(takes: Take[]) { for (const t of takes) this.sound(t.audio).catch(() => {}); }

  /** Call from a tap or key press: browsers block sound until then. */
  async say(take: Take, plan: Omit<Plan, "source">) {
    this.stop();
    const me = this.turn;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.connect(this.ctx.destination);
    }
    const ctx = this.ctx, waking = ctx.resume();
    const buffer = await ctx.decodeAudioData((await this.sound(take.audio)).slice(0));
    await waking;
    if (me !== this.turn) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    const at = ctx.currentTime + 0.12;
    src.onended = () => { if (me === this.turn) { this.stop(); this.on.end?.(); } };
    src.start(at);
    this.now = { take, src, at, shown: -1 };
    this.performer?.setPlan({ ...plan, source: "rules" });
    this.performer?.setMode("speaking");
  }

  stop() {
    this.turn++;
    const n = this.now;
    this.now = null;
    if (n) { n.src.onended = null; try { n.src.stop(); } catch { /* already over */ } n.src.disconnect(); }
    this.performer?.setMode("idle");
    this.performer?.setPlan(null);
  }

  private clock(): VoiceClock | null {
    const n = this.now;
    if (!n || !this.ctx) return null;
    const t = this.ctx.currentTime - (this.ctx.outputLatency || 0) - n.at; // what is audible now
    if (t < 0 || t > n.take.seconds) return null;
    let i = 0;
    while (i + 1 < n.take.sentences.length && t >= n.take.sentences[i + 1].start) i++;
    if (i !== n.shown) { n.shown = i; this.on.sentence?.(n.take.sentences[i].text); }
    this.analyser.getFloatTimeDomainData(this.wave);
    let s = 0;
    for (const v of this.wave) s += v * v;
    return { visemes: n.take.visemes, t, level: Math.min(1, Math.sqrt(s / this.wave.length) * 7), sentence: i };
  }
}
