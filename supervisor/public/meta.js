// Supervisor overlay: join screen, round timer, prompt box, live AI ticker, results, patch notes.
// Hosts the game in an iframe and reports whether each deployed version boots cleanly.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const clockTime = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const storage = (kind) => ({
  get: (k) => {
    try {
      return window[kind].getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      window[kind].setItem(k, v);
    } catch {}
  },
});
const local = storage('localStorage');
const session = storage('sessionStorage');

let secretId = session.get('arena.clientId');
if (!secretId) {
  secretId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  session.set('arena.clientId', secretId);
}
let clientId = null;
let name = local.get('arena.name') || '';

const frame = $('frame');
let ws = null;
let state = null;
let clockOffset = 0;
let log = [];
let started = false;
let boot = null;
let promptWasVisible = false;

const IDEAS = [
  'a grappling hook on E',
  'low gravity for the whole map',
  'a rocket launcher with splash damage and rocket jumping',
  'jump pads that launch you onto the tower',
  'double jump',
  'headshot kills make heads pop into confetti',
  'a dance emote on G that everyone can see',
  'night mode with flashlights',
  'a giant spinning hammer in the middle of the map',
  'health pickups that respawn',
  'a throwable grenade on Q',
  'a knife that one-shots from behind',
  'killstreak rewards',
  'the last place player gets a speed boost',
  'wall running',
];

const STATUS = {
  queued: ['Queued', 'dim'],
  preparing: ['Setting up', 'dim'],
  working: ['Coding', 'work'],
  validating: ['Testing', 'work'],
  fixing: ['Fixing bugs', 'warn'],
  ready: ['Ready to ship', 'good'],
  failed: ['Failed', 'bad'],
};
const LOG_ICON = { tool: '›', think: '…', status: '●', error: '⚠' };

// ---------- game iframe + boot reporting ----------

function loadFrame(deployId) {
  const b = { deployId, errors: [], booted: false, report: null };
  boot = b;
  frame.src = `/play?v=${Date.now()}`;
  setTimeout(() => {
    if (b.errors.length) sendBoot(b);
  }, 15000);
}

function sendBoot(b) {
  if (b !== boot || b.report) return;
  b.report = { type: 'boot', deployId: b.deployId, ok: b.booted && b.errors.length === 0, error: b.errors[0] || '' };
  send(b.report);
}

addEventListener('message', (e) => {
  if (e.source !== frame.contentWindow || !boot) return;
  const d = e.data || {};
  if (d.type === 'game-error') {
    boot.errors.push(d.message);
    console.warn('[game error]', d.message);
  } else if (d.type === 'game-booted' && !boot.booted) {
    boot.booted = true;
    const b = boot;
    setTimeout(() => sendBoot(b), 4000);
  }
});

function releasePointer() {
  try {
    frame.contentDocument?.exitPointerLock?.();
  } catch {}
}

// ---------- connection ----------

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/__meta/ws`);
  ws.onopen = () => {
    $('conn-lost').hidden = true;
    send({ type: 'hello', clientId: secretId, name });
  };
  ws.onmessage = (ev) => {
    try {
      handle(JSON.parse(ev.data));
    } catch (err) {
      console.error(err);
    }
  };
  ws.onclose = () => {
    $('conn-lost').hidden = false;
    setTimeout(connect, 1500);
  };
}

function send(msg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
}

function handle(msg) {
  switch (msg.type) {
    case 'you':
      clientId = msg.clientId;
      if (boot?.report) send(boot.report);
      break;
    case 'state':
      if (msg.request?.round !== state?.request?.round) log = [];
      state = msg;
      if (boot?.deployId !== msg.deployId) loadFrame(msg.deployId);
      clockOffset = msg.serverTime - Date.now();
      render();
      break;
    case 'aiLog':
      log.push(msg.entry);
      if (log.length > 120) log.shift();
      renderTicker();
      break;
    case 'aiLogBacklog':
      log = msg.entries;
      renderTicker();
      break;
    case 'reloadGame': {
      const text = {
        deploy: 'New version deployed! Reloading the game…',
        rollback: 'Restoring the previous version…',
        revert: 'Feature voted out. Reloading the game…',
        map: 'Switching maps…',
        reset: 'Loading the new game…',
        restore: 'Deploy failed. Restoring the previous version…',
      }[msg.reason] || 'Reloading the game…';
      toast(text, ['deploy', 'revert', 'map', 'reset'].includes(msg.reason) ? 'good' : 'error');
      loadFrame(msg.deployId);
      break;
    }
    case 'toast':
      toast(msg.text, msg.kind);
      break;
  }
}

// ---------- rendering ----------

function remaining() {
  return state?.phaseEndsAt ? state.phaseEndsAt - (Date.now() + clockOffset) : null;
}

function render() {
  if (!state) return;
  const s = state;
  $('topbar').hidden = false;
  $('notes-btn').hidden = false;

  $('lobby').hidden = s.phase !== 'lobby';
  if (s.phase === 'lobby') {
    $('lobby-players').innerHTML = s.players
      .map((p) => `<span class="pill${p.clientId === clientId ? ' me' : ''}">${esc(p.name)}</span>`)
      .join('');
    $('start-btn').textContent = `Start round ${s.round + 1}`;
  }

  const myTurn = s.phase === 'prompting' && s.prompter?.clientId === clientId;
  $('prompt-modal').hidden = !myTurn;
  $('prompt-queued').hidden = !s.aiPausedUntil;
  if (s.aiPausedUntil) {
    $('prompt-queued').textContent = `The AI is out of usage until ${clockTime(s.aiPausedUntil)}, so your request will be queued and built then.`;
  }
  if (myTurn && !promptWasVisible) {
    releasePointer();
    $('prompt-text').value = '';
    renderIdeas();
    setTimeout(() => $('prompt-text').focus(), 50);
  }
  promptWasVisible = myTurn;

  renderReset();
  renderMaps();
  renderUsage();
  renderIntermission();
  renderTicker();
  renderNotes();
  updateClock();
}

function updateClock() {
  const s = state;
  if (!s) return;
  updateResetClock();
  const rem = remaining();
  let label = '';
  let cd = rem !== null ? fmt(rem) : '';
  switch (s.phase) {
    case 'lobby':
      label = `LOBBY · ${s.players.length} player${s.players.length === 1 ? '' : 's'}`;
      break;
    case 'prompting':
      label = s.prompter?.clientId === clientId
        ? `ROUND ${s.round + 1} · YOUR TURN TO PROMPT THE AI`
        : `ROUND ${s.round + 1} · ${s.prompter?.name ?? '…'} is writing a feature request`;
      break;
    case 'playing':
      if (s.overtime) {
        label = `ROUND ${s.round} · OVERTIME, AI still coding`;
        cd = '';
      } else if (s.job && s.job.status !== 'ready' && s.job.status !== 'failed') {
        label = `ROUND ${s.round} · AI IS CODING`;
      } else {
        label = `ROUND ${s.round}`;
      }
      break;
    case 'intermission':
      label = `ROUND ${s.round} OVER`;
      break;
  }
  if ($('phase-label').textContent !== label) $('phase-label').textContent = label;
  $('countdown').textContent = cd;
  $('countdown').classList.toggle('urgent', s.phase === 'playing' && rem !== null && rem < 10000);
  $('prompt-countdown').textContent = s.phase === 'prompting' && rem !== null ? `${fmt(rem)} left` : '';
  if (s.phase === 'intermission') {
    $('im-next').textContent = s.lastRound?.deploy === 'deploying' ? 'Deploying the new version…' : `Next round in ${fmt(rem ?? 0)}`;
  }
  if (s.job && !$('ticker').hidden) $('tk-time').textContent = fmt(Date.now() + clockOffset - s.job.startedAt);
}
setInterval(updateClock, 250);

// The game client measures its round trip to the server every 2s (client/net.js); just display it. The AI can
// rewrite that code, so anything unexpected only hides the readout.
function updatePing() {
  let ms = null;
  try {
    const net = frame.contentWindow.game?.net;
    if (net?.connected && Number.isFinite(net.bestRtt) && Number.isFinite(net.rtt)) ms = Math.round(net.rtt);
  } catch {}
  const el = $('ping');
  if (!el) return;
  el.hidden = ms === null;
  if (ms === null) return;
  const text = `${ms} ms`;
  if (el.textContent !== text) el.textContent = text;
  el.className = ms >= 150 ? 'bad' : ms >= 80 ? 'warn' : '';
}
setInterval(updatePing, 500);

function renderTicker() {
  const s = state;
  if (!s) return;
  const req = s.request;
  const show = !!req && s.phase === 'playing';
  $('ticker').hidden = !show;
  if (!show) return;
  const [label, cls] = STATUS[s.job?.status] || ['Waiting', 'dim'];
  const chip = $('tk-status');
  chip.textContent = label;
  chip.className = `chip ${cls}`;
  const retry = req.retryOf ? ` <span class="dim">(retry of round ${req.retryOf})</span>` : '';
  $('tk-request').innerHTML = `<b>${esc(req.requester)}</b>${retry}: “${esc(req.prompt)}”`;
  $('tk-log').innerHTML = log
    .slice(-8)
    .map((e) => `<div class="lg ${esc(e.kind)}"><i>${LOG_ICON[e.kind] || '·'}</i>${esc(e.text)}</div>`)
    .join('');
  $('tk-files').textContent = s.job?.files?.length ? `Touched: ${s.job.files.join(', ')}` : '';
  $('tk-skip').hidden = !s.skipVote;
  if (s.skipVote) {
    const voted = s.skipVote.voters.includes(clientId);
    $('skip-btn').textContent = voted ? '✓ Voted to end round (F9)' : 'End round now (F9)';
    $('skip-btn').classList.toggle('on', voted);
    $('skip-count').textContent = `${s.skipVote.voters.length}/${s.votesNeeded} votes`;
  }
}

function renderIntermission() {
  const s = state;
  const lr = s.lastRound;
  const show = s.phase === 'intermission' && !!lr;
  $('intermission').hidden = !show;
  if (!show) return;
  $('im-title').textContent = `Round ${lr.round} complete`;

  const scores = lr.scores || [];
  let table = scores.length
    ? '<tr><th>#</th><th>Player</th><th>K</th><th>D</th></tr>' +
      scores
        .map((r, i) => `<tr class="${i === 0 && r.kills > 0 ? 'top' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.kills}</td><td>${r.deaths}</td></tr>`)
        .join('')
    : '<tr><td class="dim">No scores this round</td></tr>';
  if (s.leaderboard?.length) {
    table += `<tr><th colspan="4" class="sub">All-time kills</th></tr>` +
      s.leaderboard.slice(0, 5).map((r) => `<tr class="dim"><td></td><td>${esc(r.name)}</td><td>${r.kills}</td><td>${r.wins}★</td></tr>`).join('');
  }
  $('im-scores').innerHTML = table;

  let ai;
  if (!lr.request) {
    ai = '<p class="dim">Nobody requested a feature this round.</p>';
  } else {
    const head = `<div class="req"><b>${esc(lr.request.requester)}</b> asked for:<br />“${esc(lr.request.prompt)}”</div>`;
    if (lr.ai?.ok && lr.deploy !== 'failed') {
      ai = `${head}<div class="result good">${lr.deploy === 'deploying' ? 'DEPLOYING…' : 'SHIPPED'}</div><p>${esc(lr.ai.summary)}</p>`;
    } else {
      ai = `${head}<div class="result bad">DIDN'T MAKE IT</div><pre>${esc((lr.ai?.error || 'The AI did not finish.').slice(0, 700))}</pre>`;
      if (lr.retrying) ai += '<p class="dim">Queued for another try — nobody has to retype it.</p>';
    }
  }
  if (s.queue?.length) {
    const when = s.aiPausedUntil ? ` when the AI is back at ${esc(clockTime(s.aiPausedUntil))}` : ', one per round';
    ai += `<p class="dim">${s.queue.length} request${s.queue.length === 1 ? '' : 's'} waiting${when}: ${s.queue.map((q) => `${esc(q.requester)} (round ${q.round})`).join(', ')}</p>`;
  }
  $('im-ai').innerHTML = ai;
}

// The reset countdown, shown to everyone the whole time because not answering means yes.
function renderReset() {
  const { vote, running } = state.reset || {};
  $('reset').hidden = !vote && !running;
  $('reset-no').hidden = !vote;
  if (running) {
    $('reset-title').textContent = 'Resetting the game…';
    $('reset-text').textContent = 'The old one is being archived.';
  } else if (vote) {
    $('reset-title').textContent = `${vote.by} wants to reset the whole game`;
    $('reset-text').textContent = vote.due
      ? 'No one objected, so it happens after this round.'
      : 'All added features go away. It happens unless someone says no.';
  }
}

let resetSureUntil = 0; // the reset button wants a second click before this time

function updateResetClock() {
  const { vote, running, cooldownUntil } = state.reset || {};
  const now = Date.now() + clockOffset;
  $('reset-time').textContent = vote && !vote.due ? fmt(vote.endsAt - now) : '';
  const cooldown = cooldownUntil > now;
  const sure = Date.now() < resetSureUntil;
  const label = cooldown ? `Reset available in ${fmt(cooldownUntil - now)}` : sure ? 'Click again to start the countdown' : 'Reset the whole game…';
  for (const btn of document.querySelectorAll('.reset-start')) {
    btn.hidden = !state.reset || !!vote || running;
    btn.disabled = cooldown;
    btn.classList.toggle('sure', sure && !cooldown);
    if (btn.textContent !== label) btn.textContent = label;
  }
}

// "1:40 AM", with the weekday in front when it isn't within the next day.
const resetTime = (at) =>
  (at - Date.now() > 86400000 ? `${new Date(at).toLocaleDateString([], { weekday: 'short' })} ` : '') + clockTime(at);

// How much of the host's AI plan is used up. When a bar is full, new requests wait until it resets.
function renderUsage() {
  const limits = state.aiUsage || [];
  $('usage').hidden = !limits.length;
  if (!limits.length) return;
  const tightest = limits.reduce((a, b) => (b.percent > a.percent ? b : a));
  const out = !!state.aiPausedUntil || tightest.percent >= 100;
  const resetsAt = state.aiPausedUntil || tightest.resetsAt;
  $('usage').classList.toggle('out', out);
  $('us-note').textContent = resetsAt ? `${out ? 'Out until' : `${tightest.label} resets`} ${resetTime(resetsAt)}` : out ? 'Out of usage' : '';
  $('us-rows').innerHTML = limits
    .map((l) => {
      const pct = Math.max(0, Math.min(100, Math.round(l.percent)));
      const level = pct >= 90 ? ' bad' : pct >= 70 ? ' warn' : '';
      return `<div class="us-row${level}"><span>${esc(l.label)}</span><div class="us-bar"><i style="width:${pct}%"></i></div><b>${pct}%</b></div>`;
    })
    .join('');
}

// Map choice, in the lobby and behind the map button. Hidden when the running game has only one map.
function renderMaps() {
  const maps = state.maps || [];
  const show = maps.length > 1;
  $('map-btn').hidden = !show;
  $('lobby-maps').hidden = !show;
  if (!show) {
    $('maps').hidden = true;
    return;
  }
  const picked = state.nextMap || state.map;
  $('map-btn').innerHTML = `Map<span>: ${esc(maps.find((m) => m.id === state.map)?.name ?? '?')}</span>`;
  $('maps-hint').textContent = state.phase === 'playing' ? 'A new map starts after this round.' : 'Switching reloads the game for everyone.';
  const html = maps
    .map((m) => {
      const note = m.id === state.nextMap ? '<i>Up next</i>' : m.id === state.map && state.nextMap ? '<i>Playing now</i>' : '';
      return `<button class="map${m.id === picked ? ' on' : ''}" type="button" data-id="${esc(m.id)}" aria-pressed="${m.id === picked}"><b>${esc(m.name)}</b><span>${esc(m.about)}</span>${note}</button>`;
    })
    .join('');
  for (const list of document.querySelectorAll('.map-list')) {
    if (list.dataset.html === html) continue; // don't replace buttons someone may be clicking
    list.dataset.html = html;
    list.innerHTML = html;
    for (const btn of list.children) btn.onclick = () => send({ type: 'selectMap', id: btn.dataset.id });
  }
}

const voteFor = (sha) => state?.votes?.find((v) => v.sha === sha);

function renderNotes() {
  renderVoteBadge();
  if ($('notes').hidden || !state) return;
  const needed = state.votesNeeded || 1;
  const items = [...state.changelog].reverse();
  $('notes-list').innerHTML = items.length
    ? items
        .map((c) => {
          const tag = c.reverted
            ? '<span class="tag out">voted out</span>'
            : c.rolledBack
              ? '<span class="tag bad">rolled back</span>'
              : c.ok
                ? '<span class="tag good">shipped</span>'
                : '<span class="tag bad">failed</span>';
          const body = c.ok
            ? `<div class="ns">${esc(c.summary)}</div>`
            : `<div class="ne">${esc(String(c.error || '').split('\n')[0].slice(0, 220))}</div>`;
          return `<div class="note"><div class="nh"><span>Round ${c.round}</span><span class="who">${esc(c.requester)}</span>${tag}</div><div class="np">“${esc(c.prompt)}”</div>${body}${voteRow(c, needed)}</div>`;
        })
        .join('')
    : '<p class="dim">No features yet. Start a round!</p>';
  for (const btn of $('notes-list').querySelectorAll('button.vote')) {
    btn.onclick = () => send({ type: 'voteRemove', sha: btn.dataset.sha });
  }
}

// One row per shipped feature: vote to rip it back out of the game.
function voteRow(c, needed) {
  if (c.reverted) return '<div class="nv dim">Removed by player vote.</div>';
  if (!c.ok || !c.sha || c.rolledBack) return '';
  const busy = state.removing?.sha === c.sha;
  if (busy) return '<div class="nv dim">Removing this feature…</div>';
  const v = voteFor(c.sha);
  const count = v?.voters.length || 0;
  const mine = !!v?.voters.includes(clientId);
  const fail = c.revertFailed ? `<span class="nv-fail">can't be removed: ${esc(c.revertFailed)}</span>` : '';
  return `<div class="nv"><button class="vote${mine ? ' on' : ''}" type="button" data-sha="${esc(c.sha)}"${state.removing ? ' disabled' : ''}>${mine ? '✓ Voted out' : '✕ Vote out'}</button><span class="nv-count">${count}/${needed} votes</span>${fail}</div>`;
}

function renderVoteBadge() {
  const active = (state?.votes || []).filter((v) => v.voters.length).length;
  const btn = $('notes-btn');
  const label = active ? `Patch notes · ${active} vote${active === 1 ? '' : 's'}` : 'Patch notes';
  if (btn.textContent !== label) btn.textContent = label;
  btn.classList.toggle('alert', active > 0);
}

function renderIdeas() {
  const picks = [...IDEAS].sort(() => Math.random() - 0.5).slice(0, 4);
  $('ideas').innerHTML = picks.map((i) => `<button class="idea" type="button">${esc(i)}</button>`).join('');
  for (const btn of $('ideas').querySelectorAll('button')) {
    btn.onclick = () => {
      $('prompt-text').value = btn.textContent;
      $('prompt-text').focus();
    };
  }
}

function toast(text, kind = 'info') {
  const div = document.createElement('div');
  div.className = `toast ${kind}`;
  div.textContent = text;
  $('toasts').append(div);
  while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
  setTimeout(() => div.classList.add('out'), 6000);
  setTimeout(() => div.remove(), 6500);
}

// ---------- controls ----------

function submitPrompt() {
  const text = $('prompt-text').value.trim();
  if (text.length < 3) {
    $('prompt-text').classList.add('shake');
    setTimeout(() => $('prompt-text').classList.remove('shake'), 400);
    return;
  }
  send({ type: 'submitPrompt', text });
}

$('send-btn').onclick = submitPrompt;
$('pass-btn').onclick = () => send({ type: 'pass' });
$('prompt-text').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitPrompt();
  }
});
// Keys as well as buttons, because the game holds the mouse while you play. Key presses go to the game's iframe,
// so listen there too, again after every reload. F9 votes to end the round, F10 says no to a reset.
const voteSkip = () => send({ type: 'voteSkip' });
const objectToReset = () => send({ type: 'objectToReset' });
function onVoteKey(e) {
  const vote = e.code === 'F9' && state?.skipVote ? voteSkip : e.code === 'F10' && state?.reset?.vote ? objectToReset : null;
  if (!vote) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!e.repeat) vote();
}
$('skip-btn').onclick = voteSkip;
$('reset-no').onclick = objectToReset;
for (const btn of document.querySelectorAll('.reset-start')) {
  btn.onclick = () => {
    if (Date.now() < resetSureUntil) {
      resetSureUntil = 0;
      send({ type: 'startReset' });
    } else {
      resetSureUntil = Date.now() + 5000;
    }
    updateResetClock();
  };
}
addEventListener('keydown', onVoteKey, true);
frame.addEventListener('load', () => {
  try {
    frame.contentWindow.addEventListener('keydown', onVoteKey, true);
  } catch {}
});
$('start-btn').onclick = () => send({ type: 'start' });
$('notes-btn').onclick = () => {
  $('notes').hidden = !$('notes').hidden;
  $('maps').hidden = true;
  renderNotes();
};
$('notes-close').onclick = () => {
  $('notes').hidden = true;
};

$('map-btn').onclick = () => {
  $('maps').hidden = !$('maps').hidden;
  $('notes').hidden = true;
};
$('maps-close').onclick = () => {
  $('maps').hidden = true;
};

$('name-input').value = name;
$('join-form').onsubmit = (e) => {
  e.preventDefault();
  name = $('name-input').value.replace(/[^\w \-.!?]/g, '').trim().slice(0, 20) || `Player${Math.floor(Math.random() * 1000)}`;
  local.set('arena.name', name);
  $('join').hidden = true;
  if (!started) {
    started = true;
    connect();
  } else {
    send({ type: 'setName', name });
  }
};
$('name-input').focus();
