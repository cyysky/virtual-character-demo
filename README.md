# Virtual character, static version

A plain HTML page with two 3D characters and a row of buttons. Each button plays a recorded line, with lips, face, head and arms moving in time. There is no AI, account or microphone behind it.

| File | |
| --- | --- |
| `index.html` | The page: layout, buttons, behaviour |
| `avatar.js` | The 3D engine, built from `src/` |
| `assets/` | Characters, gestures, recordings (`speech/*.mp3`) and their timing (`speech.json`) |
| `lines.json` | What the buttons say and how she moves |
| `serve.mjs` | A small web server |

## Run

```sh
npm start                      # http://localhost:3220
HOSTS=0.0.0.0 npm start        # also for other devices on your network
```

Arm movement is smaller than in the original project, because large lifts show parts of the sleeve the 3D scan never captured (`PROFILES` in `src/motion.ts`).

Nothing needs installing to run it. Plain HTTP is enough, because the page uses no microphone. To host it elsewhere, copy `index.html`, `avatar.js` and `assets/` to any web server. Opening the file by double-click does not work, because browsers block loading the assets that way.

`PORT` and `HOSTS` (comma separated) change where it listens.

## Change what she says

1. Edit `lines.json`. Each line has a button `label`, a language (`en` or `zh`), its sentences, and an `act`:
   - `emotion`: neutral, happy, amused, tender, curious, thinking, surprised, concerned, sad, proud, playful
   - `head`: still, nod, shake, tilt_left, tilt_right
   - `gaze`: user, away, down, up
   - `gestures`: open_palm, offer, beat, count, hand_chest, shrug, wave, small_bow, think, each with the number of the sentence it goes with, starting at 0
2. Run `npm run record`. It needs `ffmpeg` and the speech service of the [virtual-character](https://github.com/cyysky/virtual-character) project running on the same machine.
3. Reload the page.

To change the engine: `npm ci --ignore-scripts`, edit `src/`, then `npm run typecheck && npm run build`.

## Credits

Thank you to [@aipixz](https://x.com/aipixz) for the base character models, from <https://splat-model.deepmint.studio>.

By [www.fmcv.my](https://www.fmcv.my).

## Sources and licences

The code is AGPL-3.0 (see [LICENSE](LICENSE)). It comes from the virtual-character project by the same owner. See [NOTICE.md](NOTICE.md) for the character models and other third-party material.
