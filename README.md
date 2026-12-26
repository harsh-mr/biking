# Skybreak

Race down a 1.56 km grassy ridge above a city. Choose a line along the high ground to build speed, use crests to launch, and land upright for a boost.

Open **index.html** in a WebGL 2 browser. The bundled game works offline. Choose Solo Race to face three computer riders or 2 Players to race on one keyboard in split screen.

| Action | Player 1 | Player 2 |
| --- | --- | --- |
| Steer | A / D | Left / Right |
| Pedal | W | Up |
| Brake | S | Down |
| Jump | Space | / |

Brake while turning to drift. Hold jump to rotate, then release as the wheels align with the landing. Press C to switch cameras, Esc to pause, R to restart or M to toggle sound.

## Development

Use Node.js 20 or newer and npm. From the repository root, run the following commands.

```sh
npm ci
npm test
npm run build
```

Edit the Three.js simulation and rendering in game.js and the interface in ui.html. The build bundles the scripts, fonts and generated city panorama into index.html. Commit the rebuilt file alongside source changes.

Three.js and the Anton and Barlow fonts are bundled with their license notices in index.html.
