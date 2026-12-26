# Skybreak

Carve down a sculpted 1.6 km mountain-edge trail above a sunlit city skyline. You have **full manual control** from the summit start deck — the bike starts stopped at `0 km/h` and only moves when you pedal or release the brakes downhill.

Open **index.html** in any WebGL 2 browser (works offline). Choose **Ride Solo** for an uncluttered downhill flow run, **Race AI** to face three trail-following computer riders, or **2 Players** for local split-screen racing on one keyboard.

## Controls

| Action | Player 1 | Player 2 (2P mode) |
| --- | --- | --- |
| Pedal | `W` (or `↑` in Solo/Race) | `↑` |
| Brake / Drift (with steer) | `S` (or `↓` in Solo/Race) | `↓` |
| Steer | `A` / `D` (or `←` / `→` in Solo/Race) | `←` / `→` |
| Jump / Hold mid-air to backflip | `Space` | `/` |
| Manual / Wheelie | `Shift` | `Right Shift` |

Press `C` to cycle camera modes (Chase / First-Person Handlebars / Low Action), `R` to respawn at your last checkpoint, `Esc` or `P` to pause, `M` to mute sound, and `F` for fullscreen.

## Features

- **Manual downhill physics (`physics.mjs`)**: Zero auto-run, real gravity/rolling-resistance balance, true full-stop braking, free steering (not on rails), spring-damper front & rear suspension, drifting, wheelies/manuals, backflips, tail whips, bad-landing crashes, rock/tree impacts, cliff wipeouts, and instant checkpoint respawns.
- **Sculpted trail (`course.mjs`)**: Banked dirt berms with corner chevron signs, twin tire ruts, 9 wooden jump ramps with bright takeoff strips, a canyon timber bridge, a rock garden slalom, an exposed cliffside sky-ridge, and 5 checkpoint gates ending at a checkered finish arch.
- **Procedural Web Audio (`audio.mjs`)**: Speed-scaled tire/gravel roll (silent at `0 km/h` and mid-air), coasting freehub ratchet ticks, drift skids, wind rush, jump/landing thuds, crash clatter, and checkpoint chimes.
- **60 FPS Three.js rendering (`game.js`)**: Golden-hour ACES Filmic lighting, opaque vertex-colored terrain chunks, instanced pines/boulders/grass tufts, articulated steerable & suspended 3D bike with IK pedaling legs, pooled dust particles, and tire skid marks.

## Development

Use Node.js 20 or newer and npm:

```sh
npm ci
npm test
npm run build
```

`build.cjs` bundles `game.js` (and `course.mjs`, `physics.mjs`, `audio.mjs`), Three.js, Anton/Barlow fonts, and `city.png` into the self-contained `index.html`.
