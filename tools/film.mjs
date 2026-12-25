// Films the running page for the README, frame by frame, with the recordings as sound:
//   node tools/film.mjs intro|demo <out.mp4>
// Needs ffmpeg, Chrome, and puppeteer-core (npm i --no-save puppeteer-core).
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import puppeteer from "puppeteer-core";

const [what, out] = process.argv.slice(2), FPS = 30, W = 1280, H = 720, root = path.join(import.meta.dirname, "..");
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", headless: true, protocolTimeout: 180000, args: ["--use-angle=gl-egl", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const p = await browser.newPage();
await p.setViewport({ width: W, height: H });
await p.goto(process.env.WEB ?? "http://localhost:3220/");
const loaded = () => p.waitForFunction(() => { const x = document.querySelector("#lines button"); return x && !x.disabled; }, { timeout: 60000 });
await loaded();
await p.addStyleTag({ content: `
  #cursor { position: fixed; z-index: 9; width: 22px; height: 22px; margin: -11px; border-radius: 50%; background: rgb(255 255 255 / .85); box-shadow: 0 0 0 1px rgb(0 0 0 / .4), 0 2px 10px #000; pointer-events: none; left: 70%; top: 45%; } #cursor.down { background: #dcc08a; box-shadow: 0 0 0 9px rgb(220 192 138 / .35); }
  #card { position: fixed; inset: 0; z-index: 8; display: grid; place-content: center; justify-items: center; gap: .6rem; text-align: center; background: rgb(8 8 11 / .72); opacity: 0; pointer-events: none; } #card b { font-size: 3.4rem; font-weight: 600; letter-spacing: -.01em; } #card span { font-size: 1.35rem; color: #dcc08a; } #card i { font-style: normal; color: #b5aea4; }
  .intro .bar, .intro #lines, .intro #credits { display: none !important; } .intro footer { padding-bottom: 2.5rem; } .intro #caption { font-size: 1.7rem; }` });
await p.evaluate((what) => {
  document.body.classList.toggle("intro", what === "intro");
  document.body.insertAdjacentHTML("beforeend", '<div id="card"></div>' + (what === "demo" ? '<div id="cursor"></div>' : ""));
  const c = document.getElementById("cursor");
  if (c) { addEventListener("pointermove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; }, true); addEventListener("pointerdown", () => c.classList.add("down"), true); addEventListener("pointerup", () => c.classList.remove("down"), true); }
  // Replace the live clocks with a film clock that moves only when a frame is taken.
  const a = window.avatar, dec = new AudioContext(), f = (window.film = { t: 0, sounds: [] });
  let cur = null;
  a.stage.renderer.setAnimationLoop(null);
  a.stop = function () { cur = null; if (f.sounds.length) f.sounds.at(-1).end ??= f.t; a.performer?.setMode("idle"); a.performer?.setPlan(null); };
  a.say = async (take, plan) => {
    a.stop();
    const pcm = (await dec.decodeAudioData(await (await fetch(take.audio)).arrayBuffer())).getChannelData(0);
    cur = { take, pcm, at: f.t + 0.12, shown: -1 };
    f.sounds.push({ file: take.audio, at: cur.at });
    a.performer.setPlan({ ...plan, source: "rules" }); a.performer.setMode("speaking");
  };
  a.clock = () => {
    if (!cur) return null;
    const t = f.t - cur.at, s = cur.take.sentences;
    if (t < 0) return null;
    if (t > cur.take.seconds) { a.stop(); a.on.end(); return null; }
    let i = 0; while (i + 1 < s.length && t >= s[i + 1].start) i++;
    if (i !== cur.shown) { cur.shown = i; a.on.sentence(s[i].text); }
    const n = Math.floor(t * dec.sampleRate); let e = 0, k = 0;
    for (let j = Math.max(0, n - 1024); j < n; j++, k++) e += cur.pcm[j] ** 2;
    return { visemes: cur.take.visemes, t, level: Math.min(1, Math.sqrt(e / (k || 1)) * 7), sentence: i };
  };
  f.speaking = () => !!cur;
  f.step = async (dt) => { f.t += dt; a.stage.tick(f.t * 1000); await new Promise(requestAnimationFrame); };
}, what);

const video = path.join(root, "film.tmp.mp4");
const enc = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-c:v", "mjpeg", "-r", String(FPS), "-i", "-", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", video], { stdio: ["pipe", "inherit", "inherit"] });
const frame = async () => {
  await p.evaluate((dt) => window.film.step(dt), 1 / FPS);
  if (!enc.stdin.write(await p.screenshot({ type: "jpeg", quality: 95, optimizeForSpeed: true }))) await once(enc.stdin, "drain");
};
const run = async (s, each) => { const n = Math.round(s * FPS); for (let i = 1; i <= n; i++) { await each?.(i / n); await frame(); } };
const talk = async (max = 20) => { for (let i = 0; i < max * FPS && (await p.evaluate(() => window.film.speaking())); i++) await frame(); };
const settle = async () => { for (let i = 0; i < 12; i++) { await p.evaluate(() => window.film.step(1 / 30)); await new Promise((f) => setTimeout(f, 40)); } };
const speaking = () => p.waitForFunction(() => window.film.speaking());
const card = (html) => p.evaluate((h) => { document.getElementById("card").innerHTML = h; }, html);
const fade = (from, to, s) => run(s, (k) => p.evaluate((o) => { document.getElementById("card").style.opacity = o; }, from + (to - from) * k));
const tap = (sel) => p.$eval(sel, (e) => e.click());

await settle();
if (what === "intro") {
  await card("<b>Virtual characters</b><span>They talk, smile and move, right in your browser</span>");
  await p.evaluate(() => { document.getElementById("card").style.opacity = 1; });
  await run(2); await fade(1, 0, 0.6);
  await tap('#lines [data-id="hello"]'); await speaking(); await talk(); await run(0.4);
  await tap('#view [data-id="portrait"]'); await tap('#lines [data-id="about"]'); await speaking(); await talk(); await run(0.3);
  await card(""); await fade(0, 1, 0.3);
  await tap('#who [data-id="sleeve-qipao-b-3d"]'); await loaded(); await tap('#view [data-id="half"]'); await run(0.7); await fade(1, 0, 0.4);
  await tap('#lines [data-id="hello"]'); await speaking(); await talk(); await run(0.3);
  await tap('#view [data-id="portrait"]'); await tap('#lines [data-id="hello-zh"]'); await speaking(); await talk(); await run(0.3);
  await card("<b>Try it yourself</b><span>cyysky.github.io/virtual-character-demo</span><i>www.fmcv.my · Character models by @aipixz</i>");
  await fade(0, 1, 0.5); await run(3);
} else {
  let at = { x: W * 0.7, y: H * 0.45 };
  await p.mouse.move(at.x, at.y);
  const go = async (x, y, s = 0.6) => { const a = { ...at }; await run(s, (k) => { const e = k * k * (3 - 2 * k); at = { x: a.x + (x - a.x) * e, y: a.y + (y - a.y) * e }; return p.mouse.move(at.x, at.y); }); };
  const click = async (sel, wait = true) => { const r = await p.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }); await go(...r); await p.mouse.down(); await run(0.12); await p.mouse.up(); if (wait) await speaking(); };
  const line = (id) => click(`#lines [data-id="${id}"]`);
  const drag = async (dx, dy, s, button = "left") => { await p.mouse.down({ button }); await go(at.x + dx, at.y + dy, s); await p.mouse.up({ button }); };
  await run(0.8);
  await line("joke"); await talk();
  await line("fact"); await go(760, 330); await drag(-150, 0, 1.3); await drag(300, 10, 1.8); await drag(-150, -10, 1.1); await talk();
  await click('#view [data-id="portrait"]', false); await run(0.4);
  await line("motivate"); await talk();
  await click('#who [data-id="sleeve-qipao-b-3d"]', false); await loaded(); await run(0.5);
  await click('#view [data-id="full"]', false); await run(0.9); await click('#view [data-id="half"]', false); await run(0.4);
  await line("surprise"); await talk();
  await line("goodbye"); await talk(); await run(0.8);
}
const { sounds, t } = await p.evaluate(() => ({ sounds: window.film.sounds, t: window.film.t }));
enc.stdin.end(); await once(enc, "close"); await browser.close();
const lead = 12 / 30; // the settling frames were not filmed
const mix = sounds.map((s, i) => `[${i + 1}]atrim=0:${((s.end ?? t) - s.at).toFixed(3)},adelay=${Math.round((s.at - lead) * 1000)}:all=1[a${i}]`).join(";") + ";" + sounds.map((_, i) => `[a${i}]`).join("") + `amix=inputs=${sounds.length}:normalize=0,apad[a]`;
const ff = spawn("ffmpeg", ["-v", "error", "-y", "-i", video, ...sounds.flatMap((s) => ["-i", path.join(root, s.file)]), "-filter_complex", mix, "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", out], { stdio: "inherit" });
const [code] = await once(ff, "close");
(await import("node:fs")).rmSync(video);
console.log(code ? "sound failed" : `${out}  ${(t - lead).toFixed(1)} s`, JSON.stringify(sounds)); process.exitCode = code;
