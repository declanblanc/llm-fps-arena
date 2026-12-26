// DOM heads-up display.

import { PLAYER } from '../shared/constants.js';
import { WEAPONS } from '../shared/weapons.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (n) => `#${(n ?? 0xffffff).toString(16).padStart(6, '0')}`;

// Many HUD values are set every frame. Writing to the DOM forces style and layout work even when nothing
// changed, so compare with what's on the page first (reads like these don't trigger layout).
const written = new WeakMap();
export const setText = (el, text) => {
  text = String(text);
  if (el.textContent === text) return;
  written.delete(el);
  el.textContent = text;
};
export const setHtml = (el, html) => {
  if (written.get(el) === html) return;
  written.set(el, html);
  el.innerHTML = html;
};
export const setStyle = (el, prop, value) => {
  if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
};

export class Hud {
  constructor() {
    this.el = {
      crosshair: $('crosshair'),
      hitmarker: $('hitmarker'),
      vignette: $('vignette'),
      shield: $('spawn-shield'),
      killfeed: $('killfeed'),
      streak: $('streak'),
      phase: $('phase-tag'),
      chat: $('chat'),
      chatLog: $('chat-log'),
      chatInput: $('chat-input'),
      hpFill: $('hp-fill'),
      hpText: $('hp-text'),
      weaponName: $('weapon-name'),
      ammo: $('ammo'),
      slots: $('weapon-slots'),
      death: $('death'),
      deathBy: $('death-by'),
      respawnTimer: $('respawn-timer'),
      scoreboard: $('scoreboard'),
      scoreRows: $('score-rows'),
      clickToPlay: $('click-to-play'),
      conn: $('conn'),
      loading: $('loading'),
    };
    this.hitTimer = 0;
    this.vignette = 0;
    this.streakTimer = 0;
    this.respawnAt = 0;
    this.chatOpen = false;
  }

  slot(place = 'top') {
    const el = document.createElement('div');
    $(`slots-${place}`).append(el);
    return el;
  }

  addHelp(text) {
    $('help').append(` · ${text}`);
  }

  setHealth(hp, max = PLAYER.maxHealth) {
    const pct = Math.max(0, Math.min(1, hp / max));
    setStyle(this.el.hpFill, 'width', `${Math.round(pct * 1000) / 10}%`);
    this.el.hpFill.classList.toggle('low', pct <= 0.3);
    this.el.hpText.classList.toggle('low', pct <= 0.3);
    setText(this.el.hpText, Math.ceil(hp));
  }

  setAmmo(weaponId, ammo, reloading) {
    const def = WEAPONS[weaponId];
    setText(this.el.weaponName, def ? def.name : weaponId);
    setHtml(this.el.ammo, reloading ? '<small>RELOADING</small>' : `${ammo}<small> / ${def?.magSize ?? '-'}</small>`);
  }

  setWeaponSlots(loadout, active) {
    const html = loadout
      .map((id) => `<span class="${id === active ? 'active' : ''}">${esc(WEAPONS[id]?.key ?? '')} ${esc(WEAPONS[id]?.name ?? id)}</span>`)
      .join('');
    setHtml(this.el.slots, html);
  }

  hitmarker(head) {
    if (this.hitTimer > 0 && this.el.hitmarker.classList.contains('kill')) return; // don't cut a kill marker short
    this.el.hitmarker.classList.remove('kill');
    this.el.hitmarker.classList.add('show');
    this.el.hitmarker.classList.toggle('head', !!head);
    this.hitTimer = 0.12;
  }

  // Bigger, red and longer than a hit, for every kill
  killmarker() {
    const { classList } = this.el.hitmarker;
    classList.remove('head');
    classList.add('show', 'kill');
    this.hitTimer = 0.4;
  }

  damageFlash(amount) {
    this.vignette = Math.min(1, this.vignette + amount / 40);
  }

  killfeed({ killerName, victimName, weapon, head, isMe }) {
    const div = document.createElement('div');
    div.className = `kf${isMe ? ' me' : ''}`;
    const wName = weapon === 'fall' ? 'fell' : (WEAPONS[weapon]?.name ?? weapon);
    div.innerHTML = killerName && killerName !== victimName
      ? `${esc(killerName)}<span class="w">[${esc(wName)}${head ? ' ☠' : ''}]</span>${esc(victimName)}`
      : `${esc(victimName)}<span class="w">[${esc(wName)}]</span>`;
    this.el.killfeed.prepend(div);
    while (this.el.killfeed.children.length > 6) this.el.killfeed.lastChild.remove();
    setTimeout(() => div.remove(), 6000);
  }

  streak(text) {
    this.el.streak.textContent = text;
    this.el.streak.classList.add('show');
    this.streakTimer = 1.6;
  }

  setCrosshairSpread(px) {
    setStyle(this.el.crosshair, '--gap', `${Math.round(px)}px`);
  }

  // 1 = invisible: aiming down sights uses the gun's own sight
  setCrosshairFade(k) {
    setStyle(this.el.crosshair, 'opacity', String(Math.round((1 - Math.min(1, k * 1.4)) * 20) / 20));
  }

  // Thin progress line while textures and models stream in (the game is playable meanwhile)
  setLoading(k) {
    setStyle(this.el.loading, 'transform', `scaleX(${Math.round(k * 100) / 100})`);
    this.el.loading.classList.toggle('done', k >= 1);
  }

  // The scope itself is drawn in graphics.js; it has its own reticle
  showScope(show) {
    this.el.crosshair.classList.toggle('hidden', show);
  }

  setSpawnShield(on) {
    this.el.shield.classList.toggle('show', on);
  }

  setDead(dead, byName = '', respawnAt = 0) {
    this.el.death.classList.toggle('show', dead);
    if (dead) {
      this.el.deathBy.textContent = byName ? `by ${byName}` : '';
      this.respawnAt = respawnAt;
    }
  }

  showScoreboard(show, players = [], localId = null) {
    this.el.scoreboard.classList.toggle('show', show);
    if (!show) return;
    const rows = [...players]
      .sort((a, b) => b.k - a.k || a.d - b.d)
      .map((p) => `<tr class="${p.id === localId ? 'me' : ''}"><td><span class="swatch" style="background:${hex(p.color)}"></span>${esc(p.name)}</td><td>${p.k}</td><td>${p.d}</td></tr>`)
      .join('');
    setHtml(this.el.scoreRows, rows);
  }

  chatMessage(name, text, color) {
    const div = document.createElement('div');
    div.innerHTML = `<b style="color:${hex(color)}">${esc(name)}:</b> ${esc(text)}`;
    this.addChatLine(div);
  }

  system(text) {
    const div = document.createElement('div');
    div.className = 'sys';
    div.textContent = text;
    this.addChatLine(div);
  }

  addChatLine(div) {
    this.el.chatLog.append(div);
    while (this.el.chatLog.children.length > 8) this.el.chatLog.firstChild.remove();
    setTimeout(() => div.remove(), 12000);
  }

  openChat(onSend, onClose) {
    if (this.chatOpen) return;
    this.chatOpen = true;
    const input = this.el.chatInput;
    this.el.chat.classList.add('open');
    input.value = '';
    setTimeout(() => input.focus(), 0);
    const finish = (send) => {
      input.removeEventListener('keydown', onKey);
      this.el.chat.classList.remove('open');
      this.chatOpen = false;
      if (send && input.value.trim()) onSend(input.value.trim());
      input.blur();
      onClose();
    };
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    };
    input.addEventListener('keydown', onKey);
  }

  setPhase(text) {
    this.el.phase.textContent = text;
  }

  setClickToPlay(show) {
    this.el.clickToPlay.classList.toggle('hidden', !show);
  }

  setConnection(ok) {
    this.el.conn.classList.toggle('show', !ok);
  }

  update(dt) {
    if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0) this.el.hitmarker.classList.remove('show');
    }
    this.vignette = Math.max(0, this.vignette - dt * 1.5);
    setStyle(this.el.vignette, 'opacity', String(Math.round(this.vignette * 1000) / 1000));
    if (this.streakTimer > 0) {
      this.streakTimer -= dt;
      if (this.streakTimer <= 0) this.el.streak.classList.remove('show');
    }
    if (this.el.death.classList.contains('show')) {
      const s = Math.max(0, (this.respawnAt - Date.now()) / 1000);
      setText(this.el.respawnTimer, `Respawning in ${s.toFixed(1)}s`);
    }
  }
}
