# Game

Offline-first medieval fantasy sandbox for Android.

## Release 1.0.0

Version **1.0.0** (versionCode 10000, package `com.mahdiata1390.medievalsandbox`) is the
first public Android release. GitHub Actions builds the signed APK and uploads it with its
SHA-256 and release notes as the `medieval-sandbox-android-1.0.0` artifact.

The `v1.0.0` tag sits on `2702c3e`. Pushing a `v*` tag runs the `release` job, which opens a
**draft** GitHub Release holding `medieval-sandbox-1.0.0.apk`, its `.sha256`, the release
notes, the audio credits and `signing-fingerprint.txt`. A `v*` tag triggers this workflow
only — the legacy `Forge Engine Build` and `Godot Android Build` workflows ignore tags
(`tags-ignore: "**"`) and still run on branch pushes. For `v1.0.0` that draft exists as
*Medieval Sandbox 1.0.0*; publishing it is the only manual step, so nothing goes live by
accident:

```bash
gh release edit v1.0.0 --draft=false    # publish the draft that the tag opened
```

Bump `versionCode` in the same file before any later upload — Play and Android both refuse
two builds with the same code.

### Playable production build (GitHub Actions artifact)

Every push runs **Medieval Sandbox Production**
([.github/workflows/android-build.yml](.github/workflows/android-build.yml)). It installs
dependencies, type checks, runs `npm test`, builds the web game, packages it, builds and
verifies the signed APK, checks the package size, and uploads a single artifact:

**`medieval-sandbox-production`**

| Path in the artifact | What it is |
| --- | --- |
| `medieval-sandbox-1.0.0.apk` | signed Android build (versionCode 10000) |
| `medieval-sandbox-1.0.0.apk.sha256` | checksum of that APK |
| `playable/web/` | the same game as a static site |
| `playable/web/medieval-sandbox.html` | single-file build with the code inlined |
| `PLAY-ME.txt`, `SIZE-REPORT.txt`, `RELEASE_NOTES.md`, `CREDITS-audio.md`, `signing-fingerprint.txt` | how to play, package sizes and provenance |

Download it from **Actions → Medieval Sandbox Production → the run → Artifacts →
`medieval-sandbox-production`**. On Android, install the APK; on a computer, open
`playable/web/medieval-sandbox.html` with its `audio/` and `art/` folders beside it, or serve
`playable/web/` over a local static server.

Package sizes are reported honestly in `SIZE-REPORT.txt`. The download is roughly 35 MB of
real content (code, procedurally painted texture atlases, recorded music and effects). It is
not padded toward the 500 MB aspiration: high-resolution duplicates, empty files and fake
audio are not shipped to inflate the number. Real quality is added as authored geometry,
biomes, characters and rendering, not as file weight.

- [Release notes](RELEASE_NOTES.md) — what is in the build, install steps, requirements, credits.
- Build workflow: [.github/workflows/android-build.yml](.github/workflows/android-build.yml).
- Version lives in [android/app/build.gradle](android/app/build.gradle) (`versionName` / `versionCode`).

```bash
npm ci
npm run build && npx cap sync android
cd android && ./gradlew assembleRelease   # needs an Android SDK + release keystore
```

## The sandbox you actually play

The basin is a 332 × 332 unit open world with 35 settlements of four kinds (village, town,
city, castle), each owned by one of six houses with its own stone, roof, heraldry, weapon and
armour style. There is no campaign to follow and no mission list: the Free Company starts
with two holdings, a warband, a satchel and a war it can start whenever it likes.

- **Eight biomes** (`src/game/biomes.ts`): the cold Northern Reach, the Deepwood, the River
  Vale, open plains, the Eastern Steppe, the Western Highlands, the Southern Sands and the
  Silver Coast. Each owns its ground material and tint, tree species (pine, birch, oak,
  olive, palm, acacia, deadwood, cactus, scrub), rock colour, prop set and ambient bed.
- **Settlement archetypes**: 23 variants derived from the biome and the site — farming,
  forest, mountain, river, coastal, desert and tribal villages; trade, port, mining, military
  and desert towns; capitals, port, tribal, desert and clan cities; and six fortress
  traditions — each adding its own districts (smithy, tavern, granary, barracks, market hall,
  mine head, orchard, nomad camp, river landing, cliffs).
- **Characters with trades and ranks** (`src/game/roles.ts`): farmers, merchants, craftsmen,
  blacksmiths, labourers, sailors, nomads, prisoners and nobles; guards, infantry, archers,
  cavalry on real horses, officers, commanders, rulers, bandits, mercenaries and caravan
  hands — 22 roles with distinct clothes, hats, tools, weapons and silhouettes.
- **Sieges, camps and the sea**: besieged castles get a siege tower, scaling ladders, a
  collapsed gate, breached walls, rubble and smoke; castles also keep a field camp with
  pavilions, horses, wagons and a trebuchet. The Silver Coast carries fishing boats,
  merchantmen and war galleys under house sails, sea stacks and a lighthouse.

- **Campaign layer** (`src/game/kingdom.ts`): treasuries, food, timber, stone and iron; taxes;
  recruitment of six troop types; buildings; diplomacy (gifts, peace, alliance, war); sieges
  that grind over days; and rival AI powers that declare war, besiege each other, lose
  holdings and make peace on their own, whether or not the player is watching.
- **Territory is visible**: when a holding changes hands, the sandbox repaints that
  settlement's banners, pennants and garrison to the new owner's arms and turns its soldiers
  friendly or hostile according to the war state (`MedievalWorld.applyTerritory`).
- **Combat**: player and AI strikes, reach and facing checks, damage, health, death, respawn,
  loot, friendly garrisons and multi-sided melees around settlements.
- **Satchel and loot**: fallen soldiers leave coin and sometimes bread, a healer's draught,
  salvaged iron, cloth or a champion's relic; food and medicine heal, and the HUD shows the
  whole inventory.
- **Saves**: `forge-game` v2 stores the campaign, clock, satchel and only the state that can
  diverge from the deterministic world build (character positions and wounds, the dead, and
  which holdings changed hands). That is about 20 KB instead of the 4 MB whole-scene dump the
  old format produced, so a manual slot and a daily autosave both fit in browser storage.
  Saves from another world build are refused by fingerprint rather than loading wrong ids.

Town content is procedural but specific: curtain walls, gatehouses and portcullises; keeps
with a different silhouette per house; jettied townhouses, markets, wells, chapels and
statues; fenced crop fields with scarecrows and a post mill; harbour quays with cranes,
warehouses, fish racks and ships (floating at coastal ports, hauled out for repair inland);
and a military camp with pavilions, horses, wagons and a trebuchet outside every castle.

```bash
npm test        # 42 tests: campaign AI, biomes, architecture, roles, combat, saves, ECS
```

## Forge Engine (own engine, new)

The active path is now **Forge Engine**, our own WebGL2 + TypeScript engine and editor, running the medieval world without Unity or Godot. It boots with zero binary art, draws the scene in a shadow pass, a sky pass and one instanced world pass, and includes a scene format, hierarchy/inspector editor, and an asset-pack registry with sizes and licences.

```bash
npm install
npm run dev     # editor + playable world at http://localhost:3000
npm run build   # typecheck + dist/
```

Read [docs/ENGINE.md](docs/ENGINE.md) for the architecture, the size budget, and an honest comparison against Godot (including what Forge does *not* do yet). Asset packs are opt-in: `npm run packs:list`.

### Art system

[**docs/DESIGN.md**](docs/DESIGN.md) is the art and design bible: five powers and a free company, each with its own masonry, roof, coat of arms, armour, helmet, shield and signature weapon; five distinct castle silhouettes with gatehouses and portcullises; twenty-instance character rigs; and thirty-five materials painted into a single 1024² atlas at boot. It includes the concept plates and in-engine captures.

Everything is authored in code. Rendering uses three passes — a sun shadow map, a sky
gradient and one instanced world draw — for roughly 32,000 rendered pieces from 22,000
authored entities, with static scenery chunk-culled around the camera. The world shader adds
per-pixel relief from the albedo gradient, metal specular, a 3×3 PCF shadow compare, filmic
tone mapping and a vignette. No binary art is committed.

## Current prototype foundation

The repository contains a Unity 2022.3 project marker and a greybox Prototype scene. At scene start, runtime setup creates a ground plane, placeholder player and enemy, third-person follow camera, touch drag-look area, virtual movement joystick, attack button, and player health HUD.

Gameplay source includes camera-relative movement, basic melee combat, a simple enemy behavior, local checkpoint persistence, automatic respawn, and a starter resource loop. The greybox now spawns finite wood, stone, and herb nodes; gathered counts appear in the HUD and persist locally. One herb restores up to 25 health. Three wood plus two stone craft one persistent campfire placed in front of the player; resting within three metres restores up to 50 health. Actions show brief on-screen feedback for gathering, healing, missing resources, and campfire restrictions; the campfire flame and light have a subtle flicker. Actions now show short on-screen feedback for missing resources, out-of-range resting, and successful gathering/healing; the campfire flame and light have a subtle flicker. The prototype player is configured to return to the saved spawn position with full health two seconds after defeat. Checkpoint loading rejects obviously invalid coordinates and restores full health if a saved checkpoint contains zero health.

All visuals remain temporary primitive placeholders. Resource nodes are colored primitives and disappear visually when depleted. This is a small systems prototype foundation, not the planned full open-world sandbox.

## Design and planning
- [Game Design Document](docs/GDD.md)
- [Development Roadmap](docs/ROADMAP.md)
- [Prototype scripts guide](Assets/Scripts/README.md)

## Honest build status

The Forge Engine path does produce a verified, signed APK (see the release section above and
[RELEASE_NOTES.md](RELEASE_NOTES.md)). The legacy Unity project files below are still in the
repository, but Unity Editor compilation, Play Mode testing and Unity-based Android packaging
have **not** been performed.

An Android build requires Unity 2022.3 with Android Build Support (SDK/NDK + OpenJDK). Unity Editor does not run natively on iPhone; a compatible computer or configured cloud build runner is required. A cloud build also needs valid Unity licensing/CI credentials.
