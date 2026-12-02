import "../styles.css";

import { createAtlasTexture, upgradeAtlasToHd } from "../engine/textures";
import { Input } from "../engine/input";
import { Renderer, type Instance } from "../engine/renderer";
import type { Entity } from "../engine/ecs";
import registryJson from "../../packs/registry.json";
import {
  CameraRig,
  MedievalWorld,
  type Appearance,
  type Character,
  type Meta,
  type Transform,
} from "../game/world";
import { Council } from "./council";
import { AudioDirector } from "../engine/audio";
import { COAST_X, SITES } from "../game/geography";
import { biomeAt, biomeOf } from "../game/biomes";
import { ITEMS, ITEM_ORDER, type ItemId } from "../game/items";
import { restoreGame, serializeGame } from "../game/save";

/** The player's deliberate save slot. */
const GAME_KEY = "forge.game.v1";
/** Written once per in-game day; never allowed to clobber the manual slot. */
const AUTOSAVE_KEY = "forge.game.autosave.v1";
/** Scenes written by builds that only saved the entity list. */
const LEGACY_SCENE_KEY = "forge.scene.v1";

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const canvas = $<HTMLCanvasElement>("scene");
const boot = $("boot");
const statusEl = $("status");
const perfEl = $("perf");
const statsEl = $("stats");
const hierarchyEl = $<HTMLUListElement>("hierarchy");
const inspectorEl = $("inspector");
const entityCountEl = $("entity-count");
const modePill = $("mode-pill");
const hudHealth = $("hud-health");
const hudHealthBar = $("hud-healthbar");
const hudDay = $("hud-day");
const hudGold = $("hud-gold");
const hudWarband = $("hud-warband");
const hudFoes = $("hud-foes");
const hudLog = $("hud-log");
const searchEl = $<HTMLInputElement>("hierarchy-search");
const touchStickEl = $("touch-stick");
const touchKnobEl = $("touch-knob");

let game: MedievalWorld;
let renderer: Renderer;
let input: Input;
let council: Council | null = null;
const rig = new CameraRig();
const audio = new AudioDirector();
let playing = false;
let selected: Entity | null = null;
let filter = "";
/** last day the game has persisted, so a new day autosaves exactly once */
let lastDaySeen = 1;
/** cheap change detector so the satchel DOM is only rebuilt when it changes */
let satchelKey = "";

function setStatus(message: string): void {
  statusEl.textContent = message;
}

/** Keep the console handle pointing at the world currently being played. */
function publishHandle(): void {
  (window as unknown as { forge?: unknown }).forge = { game, rig, renderer, input };
}

function start(): void {
  const gl = canvas.getContext("webgl2");
  if (!gl) {
    boot.textContent = "This browser has no WebGL2 support.";
    return;
  }
  const atlas = createAtlasTexture(gl);
  renderer = new Renderer(canvas, atlas);
  // Stream the HD texture pack in once the world is already on screen.
  void upgradeAtlasToHd(gl, atlas).catch((error) => {
    console.warn("HD texture pack unavailable:", (error as Error).message);
  });
  input = new Input(canvas);
  game = new MedievalWorld();
  game.onSound = (id) => audio.play(id);
  audio.setMusic("overworld");
  refreshWorldUI();
  renderSatchel();
  lastDaySeen = game.day;
  boot.classList.add("hidden");
  initTouchControls();
  initCouncil();
  // The sandbox is the product, not the editor: it starts live so opening the
  // build puts you straight into the world. Pause is one button away.
  setPlaying(true);
  setStatus("World ready — the basin is running.");
  // Console handle for staging, inspecting and automated smoke tests. It only
  // exposes the running objects; it does not let the browser change the build.
  publishHandle();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------- editing

function refreshWorldUI(): void {
  selected = null;
  renderHierarchy();
  renderInspector();
  const counts = game.world.counts();
  entityCountEl.textContent = `${counts.entities} entities · ${game.world.query("Meta").length} authored`;
}

function renderHierarchy(): void {
  hierarchyEl.replaceChildren();
  const groups = new Map<string, Entity[]>();
  for (const id of game.world.query("Meta", "Transform")) {
    const meta = game.world.require<Meta>(id, "Meta");
    if (filter && !meta.name.toLowerCase().includes(filter)) continue;
    const list = groups.get(meta.group) ?? [];
    list.push(id);
    groups.set(meta.group, list);
  }
  for (const [group, ids] of groups) {
    const heading = document.createElement("li");
    heading.className = "group";
    heading.textContent = group;
    heading.style.cssText = "color:#8a7c5a;font-size:10px;letter-spacing:.08em;text-transform:uppercase;cursor:default;padding:8px 7px 3px";
    hierarchyEl.append(heading);

    for (const id of ids) {
      const meta = game.world.require<Meta>(id, "Meta");
      const appearance = game.world.get<Appearance>(id, "Appearance");
      const li = document.createElement("li");
      li.dataset.entity = String(id);
      if (selected === id) li.classList.add("selected");

      const swatch = document.createElement("span");
      swatch.className = "swatch";
      if (appearance) {
        const hex = `rgb(${Math.round(Math.min(1, appearance.r) * 255)},${Math.round(Math.min(1, appearance.g) * 255)},${Math.round(Math.min(1, appearance.b) * 255)})`;
        swatch.style.background = hex;
      }
      const label = document.createElement("span");
      label.textContent = meta.name;
      label.style.overflow = "hidden";
      label.style.textOverflow = "ellipsis";

      li.append(swatch, label);
      li.addEventListener("click", () => {
        selected = id;
        renderHierarchy();
        renderInspector();
        setStatus(`Selected ${meta.name}`);
      });
      hierarchyEl.append(li);
    }
  }
  if (hierarchyEl.children.length === 0) {
    hierarchyEl.innerHTML = '<li style="color:#7c7d84;cursor:default">Nothing matches.</li>';
  }
}

function renderInspector(): void {
  inspectorEl.replaceChildren();
  if (selected === null || !game.world.has(selected)) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Select an entity in the World list.";
    inspectorEl.append(p);
    return;
  }
  const id = selected;
  const meta = game.world.get<Meta>(id, "Meta");
  const t = game.world.get<Transform>(id, "Transform");
  const a = game.world.get<Appearance>(id, "Appearance");
  const c = game.world.get<Character>(id, "Character");

  const title = document.createElement("h3");
  title.textContent = meta?.name ?? `Entity ${id}`;
  inspectorEl.append(title);
  if (c) {
    const badge = document.createElement("p");
    badge.className = "muted";
    badge.textContent = `${c.faction} · ${Math.max(0, Math.round(c.hp))}/${c.maxHp} HP`;
    inspectorEl.append(badge);
  }

  if (t) {
    const row = (label: string, axes: Array<keyof Transform>, step = 0.1, apply: (axis: keyof Transform, value: number) => void) => {
      const wrap = document.createElement("div");
      wrap.className = "field";
      const lab = document.createElement("label");
      lab.textContent = label;
      const triple = document.createElement("div");
      triple.className = "triple";
      for (const axis of axes) {
        const field = document.createElement("input");
        field.type = "number";
        field.step = String(step);
        field.value = (t[axis] as number).toFixed(2);
        field.addEventListener("input", () => {
          const value = Number(field.value);
          if (Number.isFinite(value)) apply(axis, value);
        });
        triple.append(field);
      }
      wrap.append(lab, triple);
      inspectorEl.append(wrap);
    };
    row("Position", ["x", "y", "z"], 0.1, (axis, value) => { t[axis] = value; });
    row("Scale", ["sx", "sy", "sz"], 0.1, (axis, value) => { t[axis] = Math.max(0.02, value); });
    row("Rotation", ["yaw", "pitch"], 0.05, (axis, value) => { t[axis] = value; });
  }

  if (a) {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const lab = document.createElement("label");
    lab.textContent = "Colour";
    const color = document.createElement("input");
    color.type = "color";
    const toHex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
    color.value = `#${toHex(a.r)}${toHex(a.g)}${toHex(a.b)}`;
    color.addEventListener("input", () => {
      const value = color.value;
      a.r = parseInt(value.slice(1, 3), 16) / 255;
      a.g = parseInt(value.slice(3, 5), 16) / 255;
      a.b = parseInt(value.slice(5, 7), 16) / 255;
      renderHierarchy();
    });
    wrap.append(lab, color);
    inspectorEl.append(wrap);

    const emissive = document.createElement("div");
    emissive.className = "field";
    emissive.innerHTML = "<label>Glow</label>";
    const range = document.createElement("input");
    range.type = "range";
    range.min = "0";
    range.max = "1";
    range.step = "0.05";
    range.value = String(a.emissive);
    range.addEventListener("input", () => { a.emissive = Number(range.value); });
    emissive.append(range);
    inspectorEl.append(emissive);
  }
}

// ------------------------------------------------------------- scene actions

function saveGame(autosave = false): void {
  try {
    const raw = serializeGame(game);
    localStorage.setItem(autosave ? AUTOSAVE_KEY : GAME_KEY, raw);
    setStatus(
      autosave
        ? `Autosaved day ${game.day} in the background.`
        : `Saved day ${game.day}: ${game.gold} gold, ${Math.round(raw.length / 1024)} KiB.`,
    );
  } catch (error) {
    setStatus(`Save failed: ${(error as Error).message}`);
  }
}

function loadSavedScene(): void {
  const manual = localStorage.getItem(GAME_KEY);
  const raw = manual ?? localStorage.getItem(AUTOSAVE_KEY) ?? localStorage.getItem(LEGACY_SCENE_KEY);
  if (!raw) {
    setStatus("No save yet — the company has not camped here before.");
    return;
  }
  try {
    const next = restoreGame(raw, (id) => audio.play(id));
    game = next;
    // A loaded game is a game you wanted to play, not a paused inspector.
    setPlaying(true);
    refreshWorldUI();
    initCouncil();
    lastDaySeen = game.day;
    updateHud();
    publishHandle();
    setStatus(
      `${manual ? "Loaded your save" : "Loaded the day autosave"}: day ${game.day}, ` +
        `${game.kingdom.playerHoldings.length} holdings, ${game.gold} gold.`,
    );
  } catch (error) {
    setStatus(`Load failed: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------- inventory

function renderSatchel(): void {
  const container = $("satchel-items");
  container.replaceChildren();
  for (const id of ITEM_ORDER) {
    const count = game.inventory[id] ?? 0;
    const item = ITEMS[id];
    const row = document.createElement("button");
    row.type = "button";
    row.className = "satchel-item";
    row.disabled = count <= 0 || item.heal <= 0;
    const label = document.createElement("span");
    label.className = "satchel-name";
    label.textContent = item.name;
    const amount = document.createElement("span");
    amount.className = "satchel-count";
    amount.textContent = `×${count}`;
    row.title = item.blurb;
    row.append(label, amount);
    row.addEventListener("click", () => {
      game.useItem(id);
      renderSatchel();
      updateHud();
    });
    container.append(row);
  }
  $("satchel-gold").textContent = `${game.gold} gold`;
}

function useFirstAid(): void {
  const order: ItemId[] = ["potion", "bread"];
  for (const id of order) {
    if ((game.inventory[id] ?? 0) > 0) {
      game.useItem(id);
      renderSatchel();
      updateHud();
      return;
    }
  }
  setStatus("Nothing to eat or drink in the satchel.");
}

function newWorld(): void {
  game = new MedievalWorld();
  game.onSound = (id) => audio.play(id);
  playing = false;
  syncPlayButtons();
  refreshWorldUI();
  initCouncil();
  lastDaySeen = game.day;
  renderSatchel();
  updateHud();
  publishHandle();
  setStatus("New world generated.");
}

// ------------------------------------------------------------------- council

// The council is rebuilt whenever the world is, so its holdings always point at
// the settlements actually standing in the sandbox.
function initCouncil(): void {
  council?.destroy();
  council = new Council({
    kingdom: game.kingdom,
    onChange: (message, ok) => {
      if (message) setStatus(ok ? message : `The council refuses: ${message}`);
    },
    onEndDay: () => {
      game.advanceDay();
      lastDaySeen = game.day;
      renderSatchel();
      updateHud();
      saveGame(true);
      setStatus(`Day ${game.day}: the council has ruled.`);
    },
    onSfx: (id) => audio.play(id),
  });
}

function openCouncil(): void {
  if (!council) return;
  setPlaying(false);
  audio.setMusic("council");
  audio.setAmbience("fire");
  audio.play("gate");
  council.show();
  setStatus("The council is seated.");
}

function toggleCouncil(): void {
  if (!council) return;
  if (council.open) {
    council.close();
    audio.setMusic("overworld");
    setStatus("The council rises.");
  } else {
    openCouncil();
  }
}

window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement) return;
  if (event.code === "KeyM") {
    event.preventDefault();
    toggleCouncil();
  }
  if (event.code === "KeyH") {
    event.preventDefault();
    useFirstAid();
  }
});

function setPlaying(next: boolean): void {
  playing = next;
  syncPlayButtons();
  setStatus(next ? "Simulation running." : "Simulation paused.");
}

let touchLayer = false;

function syncPlayButtons(): void {
  $("btn-play").classList.toggle("active", playing);
  modePill.textContent = playing ? "Playing" : "Edit";
  modePill.classList.toggle("playing", playing);
  $("touch-play").textContent = playing ? "Pause" : "Play";
}

// Touch build: the editor chrome is hidden, so the stick, the strike button and a
// play toggle are the whole interface. The simulation starts on its own because a
// phone has no visible Play button.
function initTouchControls(): void {
  const touch = input.isTouch || "ontouchstart" in window;
  if (!touch) return;
  touchLayer = true;
  document.body.classList.add("touch");
  $("touch-strike").addEventListener("pointerdown", (event) => {
    event.preventDefault();
    input.queueAttack();
  });
  $("touch-play").addEventListener("click", () => setPlaying(!playing));
  $("touch-audio").addEventListener("click", toggleAudio);
  $("touch-heal").addEventListener("pointerdown", (event) => {
    event.preventDefault();
    useFirstAid();
  });
  $("touch-bag").addEventListener("click", () => {
    const open = $("satchel").classList.toggle("open");
    $("touch-bag").classList.toggle("active", open);
  });
  setPlaying(true);
}

function updateTouchVisual(): void {
  const visual = input.stickVisual;
  touchStickEl.classList.toggle("active", visual.active);
  if (!visual.active) return;
  touchStickEl.style.left = `${visual.originX}px`;
  touchStickEl.style.top = `${visual.originY}px`;
  touchKnobEl.style.transform = `translate(${visual.x * 30}px, ${visual.y * 30}px)`;
}

function toggleAudio(): void {
  const muted = audio.toggleMute();
  syncAudioButton(muted);
  setStatus(muted ? "Sound muted." : "Sound on.");
}

function syncAudioButton(muted: boolean): void {
  const button = $("btn-audio");
  button.textContent = muted ? "♪ Muted" : "♪ Sound";
  button.classList.toggle("active", !muted);
  button.setAttribute("aria-pressed", String(!muted));
  const touch = $("touch-audio");
  touch.textContent = muted ? "♪̸" : "♪";
  touch.setAttribute("aria-label", muted ? "Unmute sound" : "Mute sound");
}

syncAudioButton(audio.muted);
$("btn-audio").addEventListener("click", toggleAudio);
$("btn-council").addEventListener("click", openCouncil);
$("btn-play").addEventListener("click", () => setPlaying(true));
$("btn-stop").addEventListener("click", () => setPlaying(false));
$("btn-save").addEventListener("click", () => saveGame());
$("btn-load").addEventListener("click", loadSavedScene);
$("btn-reset").addEventListener("click", newWorld);
searchEl.addEventListener("input", () => {
  filter = searchEl.value.trim().toLowerCase();
  renderHierarchy();
});

// --------------------------------------------------------------- asset packs

type Pack = {
  id: string;
  name: string;
  category: string;
  license: string;
  approxSizeMB: number;
  url: string | null;
  homepage: string;
  contents: string;
  why: string;
};

function loadPacks(): void {
  const container = $("packs");
  try {
    const registry = registryJson as unknown as { packs: Pack[] };
    container.replaceChildren();
    let total = 0;
    for (const pack of registry.packs) {
      total += pack.approxSizeMB;
      const item = document.createElement("div");
      item.className = "pack";
      const top = document.createElement("div");
      top.className = "pack-top";
      const name = document.createElement("span");
      name.className = "pack-name";
      name.textContent = pack.name;
      const size = document.createElement("span");
      size.className = "pack-size";
      size.textContent = `~${pack.approxSizeMB} MB`;
      top.append(name, size);

      const meta = document.createElement("div");
      meta.className = "pack-meta";
      meta.append(document.createTextNode(`${pack.category} · ${pack.license} · ${pack.contents}`));
      if (pack.url) {
        meta.append(document.createTextNode(" · direct download"));
      } else {
        meta.append(document.createTextNode(" · manual download"));
      }

      const code = document.createElement("code");
      code.textContent = pack.url
        ? `npm run packs:fetch -- --pack=${pack.id}`
        : `open ${pack.homepage.replace(/^https?:\/\//, "")} → packs/${pack.id}/`;

      item.append(top, meta, code);
      container.append(item);
    }
    $("pack-total").textContent = `${registry.packs.length} packs · ~${total.toFixed(1)} MB if all fetched · 0 MB committed`;
  } catch (error) {
    container.innerHTML = `<p class="muted">Registry unavailable (${(error as Error).message}). Run npm run packs:list.</p>`;
  }
}

// ------------------------------------------------------------------ main loop

let last = performance.now();
let fpsAccum = 0;
let fpsFrames = 0;
let hudTick = 0;
const instances: Instance[] = [];

function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;

  renderer.resize();
  const playerTransform = game.world.get<Transform>(game.player, "Transform");
  const target = playerTransform
    ? { x: playerTransform.x, y: playerTransform.y, z: playerTransform.z }
    : { x: 0, y: 0, z: 0 };

  const camera = rig.update(input, target, (distance) =>
    game.cameraDistance(target, rig.yaw, rig.pitch, distance));
  game.update(dt, input, rig.facing, playing);

  // A day passing is the natural save point: the campaign has just ticked and
  // the player is somewhere they chose to be.
  if (game.day !== lastDaySeen) {
    lastDaySeen = game.day;
    saveGame(true);
  }

  instances.length = 0;
  game.buildInstances(instances, selected, now / 1000, camera.eye);
  renderer.begin(camera, game.light());
  for (const instance of instances) renderer.push(instance);
  renderer.flush();

  fpsAccum += dt;
  fpsFrames++;
  hudTick += dt;
  if (hudTick > 0.15) {
    hudTick = 0;
    const fps = fpsFrames / Math.max(fpsAccum, 0.0001);
    fpsAccum = 0;
    fpsFrames = 0;
    perfEl.textContent = `${fps.toFixed(0)} fps`;
    statsEl.textContent = `${instances.length} instances · ${renderer.stats.drawCalls} draw call · ${(renderer.stats.gpuInstancesKiB / 1024).toFixed(2)} MiB`;
    updateHud();
    updateAudioScene();
  }

  if (touchLayer) updateTouchVisual();
  input.endFrame();
  requestAnimationFrame(frame);
}

function updateHud(): void {
  const player = game.world.get<Character>(game.player, "Character");
  const hp = player ? Math.max(0, Math.round(player.hp)) : 0;
  const max = player?.maxHp ?? 100;
  hudHealth.textContent = `${hp} / ${max}`;
  hudHealthBar.style.width = `${(hp / max) * 100}%`;
  hudDay.textContent = String(game.day);
  hudGold.textContent = String(game.gold);
  hudWarband.textContent = String(game.aliveAllies);
  hudFoes.textContent = String(game.aliveEnemies);
  hudLog.textContent = game.log;

  const key = `${game.gold}|${ITEM_ORDER.map((id) => game.inventory[id] ?? 0).join(",")}`;
  if (key !== satchelKey) {
    satchelKey = key;
    renderSatchel();
  }
}

// Audio may only start from a real gesture; the first tap or key starts the
// score and everything after it is unlocked.
let ambientCueAt = 0;
function wakeAudio(): void {
  audio.unlock();
  updateAudioScene();
}
for (const type of ["pointerdown", "keydown", "touchstart"] as const) {
  window.addEventListener(type, wakeAudio, { once: true, passive: true });
}

// The score follows the sandbox: drums when a warband closes on the player,
// a night bed after dusk, surf on the Silver Sea coast, and a hearth indoors.
function updateAudioScene(): void {
  if (!audio.unlocked || !game) return;
  if (council?.open) return;
  const here = game.world.get<Transform>(game.player, "Transform");
  if (!here) return;
  let danger = false;
  for (const id of game.world.query("Character", "Transform")) {
    const other = game.world.get<Character>(id, "Character");
    if (!other || other.faction !== "enemy" || other.hp <= 0) continue;
    const at = game.world.get<Transform>(id, "Transform");
    if (!at) continue;
    if (Math.hypot(at.x - here.x, at.z - here.z) < 26) {
      danger = true;
      break;
    }
  }
  const night = game.hour < 6 || game.hour > 20;
  const coastal = here.x > COAST_X - 46;
  const biome = biomeOf(biomeAt(here.x, here.z));
  const inSettlement = SITES.some((site) => Math.hypot(site.x - here.x, site.z - here.z) < 20);
  audio.setMusic(
    danger
      ? "battle"
      : inSettlement
        ? "fair"
        : night
          ? "night"
          : biome.id === "plains"
            ? "peasant"
            : "overworld",
  );

  // The bed follows the ground you stand on: pine wind in the north, surf on
  // the Silver Coast, hearth and hammer inside a settlement, dry wind in the
  // dunes. It is the same recorded library, but it is no longer one loop for
  // the whole basin.
  audio.setAmbience(inSettlement ? "fire" : biome.ambience);
  const now = performance.now();
  if (now > ambientCueAt) {
    ambientCueAt = now + 18000 + Math.random() * 24000;
    const cue = inSettlement
      ? (Math.random() < 0.5 ? "anvil" : "bell")
      : biome.id === "forest" ? "crows"
        : biome.id === "coast" ? "seagull"
          : biome.id === "steppe" ? "horse-gallop"
            : "wind";
    audio.play(cue, { volume: cue === "bell" ? 0.16 : 0.26 });
  }
  // Coastal gulls are worth hearing even when the bed is the surf itself.
  if (coastal && biome.id !== "coast" && now > ambientCueAt - 14000) {
    audio.play("seagull", { volume: 0.2 });
  }
}

// The Android back button pauses the sandbox before the activity leaves.
window.addEventListener("forge:pause", () => {
  setPlaying(false);
  audio.setMusic("campaign");
});

loadPacks();
requestAnimationFrame(() => start());
