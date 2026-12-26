# Arena — guide for the AI developer

Krunker-style multiplayer browser FPS. Three.js client, Node.js server, JSON over WebSocket.
Friends are playing while you edit. Your change is checked automatically, then deployed at the end of the round:
the game server restarts and every player's game page reloads.

## Layout

```
server/index.js   HTTP (serves /play, /client/*, /shared/*), WebSocket at /ws, IPC with the supervisor
server/game.js    GameRoom: players, health, damage, kills, respawns, 30 Hz snapshots
shared/           Imported by BOTH server (Node) and client (browser). No DOM or Node APIs here.
  constants.js    tick rates, player size, movement tuning, colors
  map.js          MAPS (all maps) and MAP (the one being played); documents the map format
  maps/           one file per map: boxes (axis-aligned: min/max/color/tex), spawns, skyColor (sky/haze tint), scenery...
  jumppads.js     launch math for MAP.jumpPads
  weapons.js      WEAPONS table + LOADOUT (hitscan; pellets, spread, recoil, fire rate, ADS FOV)
  physics.js      stepPlayer(): acceleration, jump, crouch-slide, AABB collision, step-up
  raycast.js      rayBox / raycastBoxes
client/index.html page + HUD markup + import map
client/main.js    bootstrap, server message handling, frame loop, window.game
client/player.js  LocalPlayer: look, movement, weapons, client-side hit detection, sends state/shoot
client/avatars.js remote players: snapshot interpolation, soldier models with IK animation, name tags, hitboxes
client/world.js   map meshes (BUILDERS turns each box into a crate, container, wall...), materials, sky, scenery
client/gunmodels.js weapon models, used by both the first-person view and other players
client/gunmaterials.js weapon materials and generated textures (worn edges, walnut, grip texture)
client/viewmodel.js first-person gun + arms: ADS, recoil, reload, sway (separate scene drawn on top)
client/effects.js tracers, sparks, smoke, blood, debris, bullet holes, shell casings, muzzle light
client/lighting.js sun direction/color, sky brightness, haze, exposure: change the mood of the game here
client/lightbake.js bakes bounced light for MAP.boxes into a lightmap on the GPU at page load
client/graphics.js render pipeline (HDR, ambient occlusion, light shafts, bloom, grading) and quality levels
client/fullscreen.js helper for fullscreen shader passes
client/assets.js  streams textures/models from client/assets/ with placeholders; never blocks startup
client/assets/    CC0 photoscanned textures, sky, models and fonts (see CREDITS.md). Binary: don't read these.
client/jumppads.js draws the map's jump pads and launches the local player
client/combat.js  damage numbers, arcs pointing at attackers, kill rewards, match leader line
client/hud.js     DOM HUD (health, ammo, killfeed, scoreboard, chat, death screen)
client/audio.js   synthesized sound effects (WebAudio, no files)
client/input.js   keyboard/mouse + pointer lock
client/net.js     WebSocket + server clock estimate
```

## Networking model

- Movement is client-authoritative: the client runs `stepPlayer` and sends `state` 60×/s (`CLIENT_SEND_HZ`).
- Hit detection is client-side: the shooter raycasts against interpolated remote hitboxes and sends
  `shoot {weapon, origin, ends, hits:[{id, head}]}`. The server checks fire rate and applies damage.
- Look up weapons that a client names with `weaponById(id)`, never `WEAPONS[id]`: clients can send anything.
- The server owns health, kills, deaths, respawns, and broadcasts `snap` 30×/s (`SERVER_TICK_HZ`), less often to someone playing
  alone. Snapshots are most of the host's bandwidth: put only fast-changing values in them, and send the rest as its own
  message when it changes.

Client → server: `hello {name, session}`, `state {p, v, yaw, pitch, crouch, weapon}`, `shoot`, `chat {text}`, `ping {t}`, `fx {...}`
Server → client: `welcome {id, color, phase, round, serverTime}`, `snap {t, players[]}`, `respawn {p, yaw}`,
`hit`, `damaged`, `kill`, `shot`, `chat`, `join`, `leave`, `phase {phase, round}`, `pong`, and relayed `fx`.

`fx` is a generic relay: whatever a client sends with `type:'fx'` is broadcast to everyone else with `from` added.
It's the quickest way to sync cosmetic things (emotes, sounds, visual effects). Anything that affects gameplay
fairly (damage, pickups, scoring) should go through server logic in `server/game.js`.

## Extension points

- `window.game` exposes `{THREE, scene, camera, renderer, world, effects, avatars, hud, input, net, player, viewmodel, graphics, sfx, localId, phase, round, hooks}`.
- `game.hooks.update.push((dt, now) => …)` runs every frame; `game.hooks.message.push((msg) => …)` sees every server message.
- New weapons: add to `WEAPONS` and `LOADOUT` in shared/weapons.js; give them a model in client/gunmodels.js `BUILDERS`
  (unknown ids fall back to the rifle) and a sound in client/audio.js. Keys 1-9 are read from each weapon's `key`.
- New map geometry: push boxes in a shared/maps/ file (collision, rendering and bullets and baked lighting all use MAP.boxes automatically). Pick a `tex` from the list at the top of map.js.
- There are several maps and players switch between them, so features must work on all of them. Anything placed at fixed
  coordinates (pickups, portals, props) belongs in each map's file, read through `MAP`, with a fallback for maps
  that don't define it. A request to change "the map" without naming one means the default map unless it says otherwise;
  a request for a new or different map means a new file in shared/maps/ listed in `MAPS`: never overwrite an existing one.
- Light sources that look bright (glow): use a MeshBasicMaterial with color values above 1, e.g. `new THREE.Color(6, 2, 1)`.
- Movement tuning: shared/constants.js `MOVE`.

## Supervisor contract (do not break — the round system depends on it)

- `server/index.js` must listen on `127.0.0.1:${process.env.GAME_PORT}` and then call
  `process.send({type:'ready', map, maps:[{id, name, about}]})`. The supervisor's map selector is built from that. It switches
  maps by restarting the server with `GAME_MAP` set to the chosen id.
- The server must serve the game page at `/play`, client files under `/client/` and `/shared/`, and the WebSocket at `/ws`.
  Players get `/client/` and `/shared/` files straight from the supervisor, which compresses and caches them.
- The server receives IPC `{type:'phase', phase, round}` (phase is one of `lobby`, `prompting`, `playing`, `intermission`).
  Scores reset when `playing` starts. When the phase changes away from `playing`, it must send
  `process.send({type:'roundResults', round, scores:[{name, kills, deaths}]})`.
- The URL `/` and paths under `/__meta/` and `/vendor/` belong to the supervisor. `/vendor/three/` serves the `three`
  npm package: import `three` and `three/addons/...` via the import map in client/index.html.
- F9 and F10 belong to the supervisor (vote to end the round early, say no to a reset). Don't bind them.
- The game page runs inside an iframe; the supervisor's overlay (round timer, prompt box, AI ticker) sits on top.
  Keep the `game-booted` postMessage in client/main.js. An uncaught error in the page right after a deploy causes an
  automatic rollback of your change, so make sure new code can't throw.
- No new npm packages and no external URLs (CDNs, fonts, images from the web). Generate textures with canvas and
  sounds with WebAudio. Available packages: `ws` (server), `three` (client).
- Keep `package.json` `"type": "module"`.
- The server runs in a sandbox: it can read the game's own files and use the network, but it can't write files, start
  programs or read environment variables other than `GAME_PORT` and `GAME_MAP`. Keep state in memory.

## Automated deploy checks

A syntax check; a link check of every browser module (missing files and misspelled named imports fail); and, on every map,
a smoke test that boots the server and connects two bots that move, shoot, kill, chat and go through a round. If you have a
`run_checks` tool, use it when your edits are done. The checks also run after you finish, and if anything fails you get the
errors and a chance to fix them. They never open the page in a browser, so errors inside client functions go unnoticed:
re-read your client code for undefined names.

## Style

Plain modern JavaScript (ES modules), no build step, no TypeScript. Make features visible and fun: new HUD text,
sounds, and effects help players notice what changed.

## Look and feel

The style is realistic, in low sun: a freight yard (Sandbox Arena) and a sandstone desert town (Dust Town). Keep new
things consistent with both.

- Use `MeshStandardMaterial` with muted colors and sensible roughness/metalness. The sky lights it automatically.
  Set `castShadow`/`receiveShadow` on new meshes.
- Prefer beveled, detailed shapes over bare boxes: `RoundedBoxGeometry`, `LatheGeometry`, `ExtrudeGeometry`, or the
  `Parts` helper in gunmodels.js, which also merges everything into a few draw calls.
- Everything is rendered in HDR and tone mapped in graphics.js. Don't call `renderer.render` or change the render
  target, tone mapping or `scene.fog` elsewhere; haze comes from `LIGHT.fogDensity`.
- Boxes that move or disappear at runtime must not be in MAP.boxes at load: static boxes are merged and baked.
- Lights are compiled into every shader. Adding or removing one mid-game freezes the page, so create it at startup
  with intensity 0 and turn it up when needed.

## Performance

The game has to hold 60+ fps with ~10 players, often on laptops, and the host's machine is also running the server
and you. Things that have made it lag before:

- Creating and disposing materials per shot or per frame. When the last material using a shader is disposed, three.js
  deletes the compiled program, so the next one recompiles and the game freezes for a moment. Reuse materials:
  `effects.material(color)` for solid colors, `effects.beam(...)` or `effects.fadingMesh(geometry, color, opacity)`
  for fading effects (pooled, see client/effects.js).
- Writing to the DOM every frame when the value didn't change (use the helpers at the top of client/hud.js).
- Lots of separate meshes. Static map boxes are merged into one mesh per texture in client/world.js; anything that
  moves, changes, or disappears at runtime needs its own mesh (share geometries and materials between copies).
- Allocating in per-frame code (`hooks.update`, avatar updates). Reuse module-level vectors instead.
