# Virtual character demo

**[Try it live: cyysky.github.io/virtual-character-demo](https://cyysky.github.io/virtual-character-demo/)**

[![Elowen and Lin Yue, the two characters](docs/media/characters.jpg)](https://cyysky.github.io/virtual-character-demo/)

Meet Elowen and Lin Yue, two 3D characters who talk to you in the browser. Press a button and she speaks, with her lips, face, head and arms moving in time. It is a plain HTML page with recorded lines: no AI, account or microphone behind it, and nothing to install.

## Introduction video

[![Lin Yue introducing herself](docs/media/intro-preview.webp)](https://cyysky.github.io/virtual-character-demo/docs/media/intro.mp4)

[Watch with sound](https://cyysky.github.io/virtual-character-demo/docs/media/intro.mp4) (40 seconds, English and Chinese)

## See it working

[![Pressing a button and turning Elowen while she talks](docs/media/demo-preview.webp)](https://cyysky.github.io/virtual-character-demo/docs/media/demo.mp4)

[Watch with sound](https://cyysky.github.io/virtual-character-demo/docs/media/demo.mp4) (43 seconds)

## What you can do

- Choose **Elowen** or **Lin Yue**. Each has eight lines in her own voice: a greeting, a joke, a fun fact and more, one of them in Chinese.
- Press a line to hear it, press it again to stop, or press another to switch.
- **Mouse:** drag to turn her, middle-drag to move her, wheel to zoom, double-click to reset.
- **Touch:** one finger turns, two fingers move and zoom.
- **Close**, **Half** and **Full** change the framing.

| On a computer | Turned by dragging | On a phone |
| --- | --- | --- |
| ![The page on a computer](docs/media/page.jpg) | ![Elowen seen from the side](docs/media/turn.jpg) | <img src="docs/media/phone.jpg" alt="The page at phone size" width="220"> |

The first visit downloads about 11 MB. The browser needs WebGL 2, which current versions of Chrome, Edge, Firefox and Safari have. It has been tested in Chrome.

## Files

| File | |
| --- | --- |
| `index.html` | The page: layout, buttons, behaviour |
| `avatar.js` | The 3D engine, built from `src/` |
| `assets/` | Characters, gestures, recordings (`speech/*.mp3`) and their timing (`speech.json`) |
| `lines.json` | What the buttons say and how she moves |
| `serve.mjs` | A small web server |
| `docs/media/` | Videos and pictures for this page |

## Run

```sh
npm start                      # http://localhost:3220
HOSTS=0.0.0.0 npm start        # also for other devices on your network
```

Elowen's arms stay close to her dress, because the hidden side of her cuffs was never captured and shows once they lift (`PROFILES` in `src/motion.ts`). Lin Yue moves her left arm more freely.

Nothing needs installing to run it. Plain HTTP is enough, because the page uses no microphone. On GitHub Pages it runs as it is: Settings, Pages, deploy from the `main` branch. To host it elsewhere, copy `index.html`, `avatar.js` and `assets/` to any web server. Opening the file by double-click does not work, because browsers block loading the assets that way.

`PORT` and `HOSTS` (comma separated) change where it listens.

## Change what she says

1. Edit `lines.json`. Each line has a button `label`, a language (`en` or `zh`), its sentences, and an `act`:
   - `emotion`: neutral, happy, amused, tender, curious, thinking, surprised, concerned, sad, proud, playful
   - `head`: still, nod, shake, tilt_left, tilt_right
   - `gaze`: user, away, down, up
   - `gestures`: open_palm, offer, beat, count, hand_chest, shrug, wave, small_bow, think, each with the number of the sentence it goes with, starting at 0
2. Run `npm run record`. It needs `ffmpeg` and the Kokoro speech service of the full virtual-character project, which is not public. `TTS_URL` in `tools/record.py` says where it runs.
3. Reload the page.

To change the engine: `npm ci --ignore-scripts`, edit `src/`, then `npm run typecheck && npm run build`.

To film the videos again: `npm i --no-save puppeteer-core`, start the page, then `node tools/film.mjs intro docs/media/intro.mp4` or `demo`. It needs Chrome and `ffmpeg`.

## Credits

Thank you to [@aipixz](https://x.com/aipixz) for the base character models, from <https://splat-model.deepmint.studio>.

By [www.fmcv.my](https://www.fmcv.my).

## Sources and licences

The code is AGPL-3.0 (see [LICENSE](LICENSE)). It comes from the virtual-character project by the same owner. See [NOTICE.md](NOTICE.md) for the character models and other third-party material.
