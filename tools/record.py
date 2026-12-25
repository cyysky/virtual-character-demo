"""Records every line in lines.json with both voices: python3 tools/record.py

Needs ffmpeg, and the speech service of the virtual-character project on this machine.
Only recording needs it. The finished page does not.
"""
import base64, json, os, subprocess, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
TTS = os.environ.get("TTS_URL", "http://127.0.0.1:3212/tts")
GAP, SR = .28, 24000

cfg = json.load(open(f"{ROOT}/lines.json", encoding="utf-8"))
out = {"characters": [{k: c[k] for k in ("id", "name", "look")} for c in cfg["characters"]],
       "lines": [{k: l[k] for k in ("id", "label", "lang", "act")} for l in cfg["lines"]], "takes": {}}
for c in cfg["characters"]:
    takes = out["takes"][c["id"]] = {}
    os.makedirs(f"{ROOT}/assets/speech/{c['id']}", exist_ok=True)
    for l in cfg["lines"]:
        pcm, sentences, visemes, t = b"", [], [], 0.0
        for i, raw in enumerate(l["say"]):
            text = raw.format(name=c["name"], nameZh=c["nameZh"])
            req = urllib.request.Request(TTS, json.dumps({"text": text, "voice": c["voice"][l["lang"]]}).encode(), {"Content-Type": "application/json"})
            r = json.load(urllib.request.urlopen(req, timeout=120))
            assert r["sampleRate"] == SR and r["visemes"], text
            if i:
                pcm += bytes(int(GAP * SR) * 2); visemes.append({"t": round(t, 3), "d": GAP, "v": "sil"}); t = len(pcm) / 2 / SR
            pcm += base64.b64decode(r["pcm"])
            visemes += [{**v, "t": round(v["t"] + t, 3)} for v in r["visemes"]]
            end = len(pcm) / 2 / SR
            sentences.append({"text": text, "start": round(t, 3), "end": round(end, 3)}); t = end
        path = f"assets/speech/{c['id']}/{l['id']}.mp3"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-", "-b:a", "64k", f"{ROOT}/{path}"], input=pcm, check=True)
        takes[l["id"]] = {"audio": path, "seconds": round(t, 3), "sentences": sentences, "visemes": visemes}
        print(f"{path}  {t:.1f} s")
json.dump(out, open(f"{ROOT}/assets/speech.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
