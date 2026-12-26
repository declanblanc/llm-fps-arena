# Arena: guide for the AI developer

Krunker-style multiplayer browser FPS. Three.js client, Node.js server, JSON over WebSocket.
Friends are playing while you edit. Your change is checked automatically, then deployed at the end of the round:
the game server restarts and every player's game page reloads.

## Adding a feature

A new feature is new files, loaded automatically from these folders. Don't list them anywhere:

```
client/features/<name>.js   export default (game) => { ... }   runs once, before the game connects
server/features/<name>.js   export default (room) => { ... }   runs once, when the server starts
shared/features/<name>.js   optional: constants and math both sides import
```

Players can vote a feature out, which reverts its commit. That only works if later features haven't edited the same lines,
so keep everything in the feature's own files and edit other files only when no hook below fits. If a request changes an
existing feature, edit that feature's file; if it removes one, replace the file's contents with `export default () => {};`.
Every `.js` file directly in client/features/ or server/features/ is loaded as a feature, so put helpers in shared/features/
or a subfolder. `client/features/jumppads.js` and `client/features/combat.js` are good
examples to copy from.

Example: medkits that respawn.

```js
// server/features/medkits.js
import { MAP } from '../../shared/map.js';
const RESPAWN_MS = 15000;

export default (room) => {
  const kits = (MAP.medkits ?? MAP.spawns.slice(0, 4)).map((pos) => ({ pos, takenUntil: 0 }));
  const publish = () => room.share('medkits', kits.map((k) => ({ pos: k.pos, up: !k.takenUntil })));
  publish();
  room.on('tick', (dt, now) => {
    for (const kit of kits) {
      if (kit.takenUntil) {
        if (now < kit.takenUntil) continue;
        kit.takenUntil = 0;
        publish();
      }
      for (const p of room.players.values()) {
        if (!p.alive || p.hp >= 100 || Math.hypot(p.pos[0] - kit.pos[0], p.pos[1] - kit.pos[1], p.pos[2] - kit.pos[2]) > 1.2) continue;
        p.hp = Math.min(100, p.hp + 50);
        kit.takenUntil = now + RESPAWN_MS;
        room.send(p, { type: 'medkit' });
        publish();
        break;
      }
    }
  });
};

// client/features/medkits.js
export default (game) => {
  const { THREE, scene, sfx, hud } = game;
  const geometry = new THREE.BoxGeometry(0.5, 0.25, 0.35);
  const material = new THREE.MeshStandardMaterial({ color: 0xb8322a, roughness: 0.6 });
  const meshes = [];
  game.on('shared:medkits', (kits) => kits.forEach((kit, i) => {
    if (!meshes[i]) {
      meshes[i] = new THREE.Mesh(geometry, material);
      meshes[i].castShadow = true;
      scene.add(meshes[i]);
    }
    meshes[i].position.set(kit.pos[0], kit.pos[1] + 0.4, kit.pos[2]);
    meshes[i].visible = kit.up;
  }));
  game.on('msg:medkit', () => {
    sfx.tone({ freq: 520, to: 1040, dur: 0.25, gain: 0.2, type: 'sine' });
    hud.system('Picked up a medkit');
  });
  game.on('update', (dt) => meshes.forEach((m) => (m.rotation.y += dt)));
};
```

### Server: `room`

| | |
| --- | --- |
| `room.on('tick', (dt, now) => …)` | 30×/s |
| `room.on('join' / 'leave' / 'spawn', (p) => …)` | a player joined, left or (re)spawned. `join` comes first, before the player has a position. In `spawn`, set `p.pos` to choose where. It runs before the client hears of the spawn |
| `room.on('damage', (hit) => …)` | before damage: `{target, attacker, weapon, head, amount}`. `attacker` can be null. Change `hit.amount`; 0 cancels |
| `room.on('kill', ({victim, killer, weapon, head}) => …)` | `killer` is null if nobody did it, and the victim after a fall |
| `room.on('phase', (phase, previous) => …)` | on `playing`, everyone has already respawned |
| `room.on('msg:<type>', (p, msg) => …)` | your own message from a client, not the core ones (`hello`, `state`, `shoot`, `chat`, `fx`, `ping`). Never trust its contents. A client can send 60 a second, all features together |
| `room.after(ms, () => …)` | once, later: fuses, cooldowns, respawns. `clearTimeout` cancels it. Never use `setTimeout` or `setInterval` on the server: an error in one stops the game for everyone. For repeating work use `tick` |
| `room.share(name, value)` | state everyone sees, sent now and to anyone who joins later. Call it when it changes, not every tick |
| `room.send(p, msg)`, `room.broadcast(msg, exceptId)` | one-off messages |
| `room.damage(target, amount, attacker, weaponId, head)` | `attacker` gets the kill, null for nobody. Attackers can't hurt someone who just spawned |
| `room.addWeapon(def)` | see Weapon below |
| `room.addBot(name)`, `room.removePlayer(p)` | a player without a connection. Move it by setting `pos`, `vel`, `yaw` on every tick |

`room.players` is a Map of `{id, name, bot, pos, vel, yaw, pitch, crouch, weapon, hp, alive, kills, deaths, …}`. Add your own
fields to players if you need them.

### Client: `game`

`{THREE, scene, camera, renderer, world, effects, avatars, hud, input, net, player, viewmodel, graphics, sfx, localId, phase, round, shared}`

| | |
| --- | --- |
| `game.on('update', (dt, now) => …)` | every frame, after movement |
| `game.on('move', (wish, move, dt) => …)` | before movement physics. Change `wish` (`forward, right, jump, crouch, yaw`) or `move` (`pos, vel, onGround, …`): double jump, dash, grapple |
| `game.on('fire', (shot) => …)` | the player fired: `{weapon, origin, dir, muzzle}`. Set `shot.handled = true` to replace the bullets, e.g. with a projectile. The server and other players then hear nothing of the shot, so send your own message |
| `game.on('msg:<type>', (msg) => …)` | any server message, core ones included, after the game itself has handled it |
| `game.on('shared:<name>', (value) => …)` | what the server passed to `room.share` |
| `game.addWeapon(def, buildModel)` | see Weapon below |
| `game.net.send({type, …})` | to the server. `type: 'fx'` goes to all other players as is, with `from` added: enough for cosmetic things |
| `game.input.isHeld(code)`, `wasPressed(code)` | search client/ for the key first, so two features don't share one |
| `game.hud.slot('top' / 'left' / 'right')` | a new element in the HUD. Write to it with `setText`, `setHtml` from client/hud.js |
| `game.hud.addHelp('E grapple')`, `hud.system(text)`, `hud.streak(text)` | controls list on the start screen, chat line, big centered text |
| `game.sfx.tone({…})`, `sfx.noise({…})` | make sounds, see client/audio.js |

A handler that throws is switched off until the next deploy. If that happens during the deploy checks or right after the
deploy, the whole change is rejected.

### Other changes

- **Weapon**: define it in shared/features/<name>.js with the same fields as the ones in shared/weapons.js, sound and timing
  included. Then call `room.addWeapon(DEF)` in the server feature and `game.addWeapon(DEF, buildModel)` in the client feature.
  Don't add it to `WEAPONS`: two weapons there can't be voted out separately. A taken `key` is replaced by the next free number.
  `buildModel` is optional (the rifle's model is used without it) and works like the builders in client/gunmodels.js.
- **Movement or health tuning**: shared/constants.js.
- **Map geometry**: push boxes in a shared/maps/ file. Collision, rendering, bullets and baked lighting all use `MAP.boxes`.
  Pick a `tex` from the list at the top of shared/map.js.
- **Several maps**: players switch between them, so features must work on all of them. Anything at fixed coordinates belongs
  in each map's file, read through `MAP`, with a fallback for maps that don't define it. A request to change "the map" means
  the default map unless it names one. A request for a new map means a new file in shared/maps/ listed in `MAPS`: never
  overwrite an existing one.
- **Mood, sun, haze**: client/lighting.js.
- **Glowing things**: a MeshBasicMaterial with color values above 1, e.g. `new THREE.Color(6, 2, 1)`.

## Layout

Read only what the request needs.

```
server/game.js       GameRoom: players, health, damage, kills, respawns, snapshots
server/index.js      HTTP, WebSocket, IPC with the supervisor
shared/constants.js  rates, player size, movement tuning     shared/weapons.js  WEAPONS
shared/map.js        MAPS, MAP, the map format               shared/maps/       one file per map
shared/physics.js    stepPlayer(): movement and collision    shared/raycast.js  rayBox, raycastBoxes
shared/hooks.js      what runs the events above
client/main.js       startup, server messages, frame loop    client/player.js   the local player, weapons, hit detection
client/hud.js        HUD (markup in index.html, style.css)   client/audio.js    sounds
client/effects.js    tracers, sparks, smoke, blood, debris   client/avatars.js  other players: models, movement, hitboxes
client/gunmodels.js  weapon models                           client/viewmodel.js  first-person gun and arms
client/input.js      keyboard and mouse                      client/net.js      WebSocket, server clock
client/world.js      builds the map's meshes from its boxes (long; only for new kinds of scenery)
```

Rendering internals that features rarely need: client/graphics.js, quality.js, lightbake.js, fullscreen.js, gunmaterials.js, assets.js.
client/assets/ is binary: don't read it.

## Networking model

- Movement is client-authoritative: the client runs `stepPlayer` and sends `state` 60×/s (`CLIENT_SEND_HZ`).
- Hit detection is client-side: the shooter raycasts against interpolated remote hitboxes and sends
  `shoot {weapon, origin, ends, hits:[{id, head}]}`. The server checks fire rate and applies damage.
- Look up weapons that a client names with `weaponById(id)`, never `WEAPONS[id]`: clients can send anything.
- The server owns health, kills, deaths, respawns, and broadcasts `snap` 30×/s (`SERVER_TICK_HZ`), less often to someone playing
  alone. Snapshots are most of the host's bandwidth: put only fast-changing values in them, and send the rest as its own
  message when it changes.

Client → server: `hello {name, session}`, `state {p, v, yaw, pitch, crouch, weapon}`, `shoot`, `chat {text}`, `ping {t}`, `fx {...}`
Server → client: `welcome {id, color, phase, round, map, serverTime, shared}`, `snap {t, players[]}`, `respawn {p, yaw}`,
`hit`, `damaged`, `kill`, `shot`, `chat`, `join`, `leave`, `phase {phase, round}`, `pong`, `shared {name, value}`, and relayed `fx`.

`fx` is a generic relay: whatever a client sends with `type:'fx'` is broadcast to everyone else with `from` added.
It's the quickest way to sync cosmetic things (emotes, sounds, visual effects). Anything that affects gameplay
fairly (damage, pickups, scoring) belongs on the server.

## Supervisor contract (do not break: the round system depends on it)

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
- Allocating in per-frame code (`update`, `move`, avatar updates). Reuse module-level vectors instead.
