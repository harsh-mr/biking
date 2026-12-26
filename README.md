# Skybreak

Race down a sweeping curved grassy mountain ridge high above a 3D European valley city surrounded by towering limestone cliffs, domed basilicas, and Gothic spires.

You have **full manual control** — the bike starts completely stopped at `0 km/h` and only moves when you pedal or release the brakes downhill.

## Controls

- **Pedal / Faster:** `↑` or `W` (or drag virtual thumbstick up)
- **Brake / Drift (with steer):** `↓` or `S` (or drag thumbstick down)
- **Steer:** `←` / `→` or `A` / `D` (or virtual thumbstick left/right)
- **Jump / Hold mid-air to backflip:** `Space` (or tap/hold bottom-right jump circle)
- **Camera toggle (First-Person POV / Chase):** `C` (or top-right camera button)
- **Pause:** `Esc` or `P` (or top-right pause button)
- **Respawn on ridge:** `R`
- **Sound / Fullscreen:** `M` / `F`

## Development

```sh
npm ci
npm test
npm run build
```

`build.cjs` bundles `game.js` (plus `course.mjs`, `physics.mjs`, `audio.mjs`), Three.js, and the Anton/Barlow fonts into a compact, self-contained `index.html` that works offline.
