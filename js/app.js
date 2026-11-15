// Secret Hitler — Main Application Controller (Pass & Play + P2P QR Room)

import { BOARD_CONFIG, POWER_META, ICONS } from './constants.js';
import {
  createGame,
  shuffleArray,
  getPlayerById,
  getSecretKnowledge,
  getEligibleChancellorIds,
  getEligibleInvestigationIds,
  getEligibleOtherAliveIds,
  advancePassPlayRoleReveal,
  acknowledgeRole,
  finishRoleReveal,
  nominateChancellor,
  castBallot,
  confirmVoteReveal,
  resolveVerbalVote,
  presidentDiscardPolicy,
  chancellorProposeVeto,
  presidentRespondVeto,
  chancellorDiscardPolicy,
  completePolicyPeek,
  investigatePlayer,
  completeInvestigation,
  selectSpecialPresident,
  executePlayer,
  buildPlayerView,
} from './engine.js';
import { renderQrSvg } from './qrcode.js';
import { HostRoom, ClientRoom, getOrCreateClientToken } from './network.js';
import {
  playSfx,
  haptic,
  isSoundEnabled,
  toggleSound,
  isWakeLockActive,
  toggleWakeLock,
  initAutoWakeLock,
} from './audio.js';

const STORAGE_KEYS = {
  PASS_PLAY_GAME: 'sh_passplay_game_v2',
  SAVED_ROSTER: 'sh_saved_roster_v2',
  HOST_SESSION: 'sh_host_session_v2',
  PLAYER_NAME: 'sh_player_name_v2',
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function loadJson(key, fallback = null) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, val) {
  try {
    if (val === null || val === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors
  }
}

// --- Application State ---
const app = {
  screen: 'HOME', // 'HOME' | 'PASS_SETUP' | 'PASS_GAME' | 'HOST_SETUP' | 'HOST_LOBBY' | 'HOST_GAME' | 'CLIENT_JOIN' | 'CLIENT_LOBBY' | 'CLIENT_GAME'

  // Pass & Play setup & runtime
  setupCount: 5,
  setupNames: loadJson(STORAGE_KEYS.SAVED_ROSTER, [
    'Player 1', 'Player 2', 'Player 3', 'Player 4', 'Player 5',
    'Player 6', 'Player 7', 'Player 8', 'Player 9', 'Player 10',
  ]),
  gameState: null, // Authoritative gameState (Pass & Play or Host)
  passSealed: true, // Whether secret handoff curtain is closed in Pass & Play

  // Shared UI selections
  selectedTargetId: null,
  selectedCardIndex: null,
  secretDrawerOpen: false,
  devTapCount: 0,
  devUnlocked: new URLSearchParams(window.location.search).get('dev') === '1',
  modal: null, // null | { type: 'RULES' | 'SLOT_INFO' | 'CONFIRM_RESET' | 'HOST_TOOLS', data?: any }
  toast: null,

  // Multi-Phone Host state
  hostName: loadJson(STORAGE_KEYS.PLAYER_NAME, ''),
  hostPlays: true,
  hostVotingMode: 'BALLOT',
  roomCode: '',
  lobbyPlayers: [], // [{ id, name, isHost, online }]
  hostNetwork: null,
  hostStatus: { connected: false, error: null },

  // Multi-Phone Client state
  joinCode: '',
  clientName: loadJson(STORAGE_KEYS.PLAYER_NAME, ''),
  clientNetwork: null,
  clientStatus: { state: 'idle', message: '' },
  clientSync: null, // Latest payload from Host (`lobby` or sanitized `view`)
  clientError: null,
};

let toastTimer = null;
function showToast(msg) {
  app.toast = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    app.toast = null;
    render();
  }, 2800);
}

// --- Persistence Helpers ---

function persistPassPlay() {
  if (app.screen === 'PASS_GAME' && app.gameState) {
    saveJson(STORAGE_KEYS.PASS_PLAY_GAME, {
      gameState: app.gameState,
      passSealed: app.passSealed,
    });
  }
}

function persistHostSession() {
  if ((app.screen === 'HOST_LOBBY' || app.screen === 'HOST_GAME') && app.roomCode) {
    saveJson(STORAGE_KEYS.HOST_SESSION, {
      roomCode: app.roomCode,
      hostName: app.hostName,
      hostPlays: app.hostPlays,
      hostVotingMode: app.hostVotingMode,
      lobbyPlayers: app.lobbyPlayers,
      gameState: app.gameState,
    });
  }
}

// --- Multi-Phone Host Logic ---

async function startHostSession({ resumeData = null } = {}) {
  if (app.hostNetwork) {
    app.hostNetwork.destroy();
    app.hostNetwork = null;
  }

  const hostToken = 'host_' + getOrCreateClientToken();

  if (resumeData) {
    app.roomCode = resumeData.roomCode;
    app.hostName = resumeData.hostName;
    app.hostPlays = resumeData.hostPlays;
    app.hostVotingMode = resumeData.hostVotingMode || 'BALLOT';
    app.lobbyPlayers = resumeData.lobbyPlayers.map((p) => ({
      ...p,
      online: Boolean(p.isHost),
    }));
    app.gameState = resumeData.gameState || null;
  } else {
    app.gameState = null;
    app.lobbyPlayers = app.hostPlays
      ? [{ id: hostToken, name: app.hostName.trim() || 'Host', isHost: true, online: true }]
      : [];
  }

  const hostRoom = new HostRoom({
    roomCode: resumeData ? resumeData.roomCode : undefined,
    onStatusChange: (st) => {
      app.hostStatus = st;
      app.roomCode = st.roomCode || app.roomCode;
      persistHostSession();
      render();
    },
    onLobbyChange: (evt) => {
      if (evt.type === 'DISCONNECT') {
        const entry = app.lobbyPlayers.find((p) => p.id === evt.playerId);
        if (entry) entry.online = false;
        persistHostSession();
        render();
        return;
      }

      if (evt.type === 'JOIN_OR_RECONNECT') {
        const { clientToken, name } = evt;
        const cleanName = name.trim() || 'Agent';

        // 1. Check exact token match
        let existing = app.lobbyPlayers.find((p) => p.id === clientToken);

        // 2. If game already started and a player opened a new browser/scanner, match offline player with same name
        if (!existing && app.gameState) {
          existing = app.lobbyPlayers.find(
            (p) => !p.isHost && !p.online && p.name.toLowerCase() === cleanName.toLowerCase()
          );
        }

        if (existing) {
          existing.online = true;
          if (!app.gameState) {
            existing.name = cleanName;
          }
          persistHostSession();
          render();
          return { playerId: existing.id };
        }

        // If game is already running, connect unknown device as live Tabletop Spectator
        if (app.gameState) {
          return { spectator: true };
        }

        if (app.lobbyPlayers.length >= 10) {
          return { rejected: true, reason: 'Room is full (maximum 10 players).' };
        }

        const newPlayer = {
          id: clientToken,
          name: cleanName,
          isHost: false,
          online: true,
        };
        app.lobbyPlayers.push(newPlayer);
        playSfx('tap');
        persistHostSession();
        render();
        return { playerId: newPlayer.id };
      }
    },
    onClientAction: (playerId, action, payload) => {
      handleAuthoritativeAction(playerId, action, payload, false);
    },
    buildSyncPayload: (viewerId) => {
      if (!app.gameState) {
        return {
          mode: 'LOBBY',
          roomCode: app.roomCode,
          votingMode: app.hostVotingMode,
          players: app.lobbyPlayers,
          youId: viewerId,
        };
      }
      return {
        mode: 'GAME',
        roomCode: app.roomCode,
        lobbyPlayers: app.lobbyPlayers,
        view: buildPlayerView(app.gameState, viewerId),
      };
    },
  });

  app.hostNetwork = hostRoom;
  app.screen = app.gameState ? 'HOST_GAME' : 'HOST_LOBBY';
  render();

  try {
    await hostRoom.start();
    persistHostSession();
    hostRoom.broadcastSync();
    render();
  } catch (err) {
    showToast(err?.message || 'Could not start P2P room.');
  }
}

/** Execute a validated game action on Host (either by Host themselves or a connected Client) */
function handleAuthoritativeAction(actorId, action, payload = {}, isHostOverride = false) {
  const gs = app.gameState;
  if (!gs) return;

  try {
    switch (action) {
      case 'ACK_ROLE':
        acknowledgeRole(gs, actorId);
        break;
      case 'FORCE_FINISH_REVEAL':
        if (isHostOverride) finishRoleReveal(gs);
        break;
      case 'NOMINATE':
        if (actorId === gs.presidentId || isHostOverride) {
          nominateChancellor(gs, payload.targetId);
          playSfx('tap');
        }
        break;
      case 'CAST_BALLOT':
        castBallot(gs, isHostOverride && payload.voterId ? payload.voterId : actorId, payload.vote);
        if (gs.phase === 'VOTE_REVEAL') playSfx('stamp');
        break;
      case 'CONFIRM_VOTE_REVEAL':
        if (actorId === gs.presidentId || isHostOverride) {
          confirmVoteReveal(gs);
          playSfx('card');
        }
        break;
      case 'RESOLVE_VERBAL_VOTE':
        if (actorId === gs.presidentId || isHostOverride) {
          resolveVerbalVote(gs, payload.passed);
          playSfx('stamp');
        }
        break;
      case 'PRESIDENT_DISCARD':
        if (actorId === gs.presidentId || isHostOverride) {
          presidentDiscardPolicy(gs, payload.index);
          playSfx('card');
        }
        break;
      case 'PROPOSE_VETO':
        if (actorId === gs.chancellorId || isHostOverride) {
          chancellorProposeVeto(gs);
          playSfx('stamp');
        }
        break;
      case 'RESPOND_VETO':
        if (actorId === gs.presidentId || isHostOverride) {
          presidentRespondVeto(gs, payload.approve);
          playSfx('stamp');
        }
        break;
      case 'CHANCELLOR_DISCARD':
        if (actorId === gs.chancellorId || isHostOverride) {
          const prevLib = gs.policies.liberal;
          chancellorDiscardPolicy(gs, payload.index);
          playSfx(gs.policies.liberal > prevLib ? 'liberal' : 'fascist');
        }
        break;
      case 'COMPLETE_PEEK':
        if (actorId === gs.presidentId || isHostOverride) {
          completePolicyPeek(gs);
          playSfx('tap');
        }
        break;
      case 'INVESTIGATE':
        if (actorId === gs.presidentId || isHostOverride) {
          investigatePlayer(gs, payload.targetId);
          playSfx('card');
        }
        break;
      case 'COMPLETE_INVESTIGATE':
        if (actorId === gs.presidentId || isHostOverride) {
          completeInvestigation(gs);
          playSfx('tap');
        }
        break;
      case 'SPECIAL_ELECTION':
        if (actorId === gs.presidentId || isHostOverride) {
          selectSpecialPresident(gs, payload.targetId);
          playSfx('stamp');
        }
        break;
      case 'EXECUTE':
        if (actorId === gs.presidentId || isHostOverride) {
          executePlayer(gs, payload.targetId);
          playSfx('fascist');
        }
        break;
      default:
        return;
    }

    app.selectedTargetId = null;
    app.selectedCardIndex = null;
    persistHostSession();
    app.hostNetwork?.broadcastSync();
    render();
  } catch (err) {
    showToast(err?.message || 'Invalid game action.');
  }
}

// --- Multi-Phone Client Logic ---

async function joinClientRoom() {
  const code = app.joinCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const name = app.clientName.trim();
  if (code.length !== 4) {
    app.clientError = 'Enter the 4-character Room Code.';
    render();
    return;
  }
  if (!name) {
    app.clientError = 'Enter your name so players at the table recognize you.';
    render();
    return;
  }

  saveJson(STORAGE_KEYS.PLAYER_NAME, name);
  app.clientError = null;

  if (app.clientNetwork) {
    app.clientNetwork.destroy();
  }

  const client = new ClientRoom({
    roomCode: code,
    playerName: name,
    onStatusChange: (st) => {
      app.clientStatus = st;
      render();
    },
    onSync: (payload) => {
      const prevPhase = app.clientSync?.view?.phase;
      app.clientSync = payload;
      if (payload.mode === 'LOBBY') {
        app.screen = 'CLIENT_LOBBY';
      } else if (payload.mode === 'GAME') {
        if (prevPhase !== payload.view?.phase) {
          app.selectedTargetId = null;
          app.selectedCardIndex = null;
          haptic(18);
        }
        app.screen = 'CLIENT_GAME';
      }
      render();
    },
    onRejected: (reason) => {
      app.clientNetwork = null;
      app.clientSync = null;
      app.clientError = reason;
      app.screen = 'CLIENT_JOIN';
      render();
    },
  });

  app.clientNetwork = client;
  app.clientStatus = { state: 'connecting', message: `Connecting to ${code}…` };
  render();

  try {
    await client.connect();
    // Clean URL query param without reloading (preserving ?bot= if multi-tab testing)
    const cleanUrl = window.location.origin + window.location.pathname;
    const botParam = new URLSearchParams(window.location.search).get('bot');
    const botSuffix = botParam ? `&bot=${encodeURIComponent(botParam)}` : '';
    window.history.replaceState({}, '', `${cleanUrl}?room=${code}${botSuffix}`);
  } catch (err) {
    app.clientNetwork?.destroy();
    app.clientNetwork = null;
    app.clientError = err?.message || 'Could not connect to room.';
    app.clientStatus = { state: 'idle', message: '' };
    render();
  }
}

// ============================================================================
// UI RENDERING HELPERS
// ============================================================================

function renderTopBar() {
  const soundOn = isSoundEnabled();
  const wakeOn = isWakeLockActive();
  const inActiveSession = app.screen !== 'HOME';

  return `
    <header class="topbar">
      <button type="button" class="brand-mini" data-action="nav-home-prompt">
        <span class="dot"></span>
        <span>Secret Hitler</span>
      </button>
      <div class="topbar-actions">
        <button type="button" class="icon-btn ${wakeOn ? 'active' : ''}" data-action="toggle-wake" title="Keep screen awake">
          ${ICONS.sun}
          <span>${wakeOn ? 'Awake' : 'Sleep'}</span>
        </button>
        <button type="button" class="icon-btn ${soundOn ? 'active' : ''}" data-action="toggle-sound" title="Toggle sound effects">
          ${soundOn ? ICONS.volumeOn : ICONS.volumeOff}
        </button>
        <button type="button" class="icon-btn" data-action="open-rules" title="Official Rules Summary">
          ${ICONS.book}
          <span>Rules</span>
        </button>
        ${
          app.screen === 'HOST_GAME' || app.screen === 'HOST_LOBBY'
            ? `<button type="button" class="icon-btn active" data-action="open-host-tools">Room ${esc(app.roomCode)}</button>`
            : inActiveSession
              ? `<button type="button" class="icon-btn" data-action="nav-home-prompt">Exit</button>`
              : ''
        }
      </div>
    </header>
  `;
}

function renderPolicyTile(policy, index, isSelected, clickable = true) {
  const isLib = policy === 'Liberal';
  return `
    <button
      type="button"
      class="policy-tile ${isLib ? 'liberal' : 'fascist'} ${isSelected ? 'marked-discard' : ''}"
      ${clickable ? `data-action="select-card" data-index="${index}"` : 'disabled style="opacity:1;cursor:default;"'}
    >
      <div class="policy-tile-inner">
        <div class="tile-art">${isLib ? ICONS.dove : ICONS.skull}</div>
        <div class="tile-title">${isLib ? 'Liberal' : 'Fascist'}</div>
      </div>
      ${
        isSelected
          ? `<div class="discard-stamp"><span>Discard</span></div>`
          : ''
      }
    </button>
  `;
}

function renderRoleShowcase(role, party, knowledge, playerCount) {
  const roleKey = role === 'Hitler' ? 'hitler' : role === 'Fascist' ? 'fascist' : 'liberal';
  const icon = role === 'Hitler' ? ICONS.hitler : role === 'Fascist' ? ICONS.skull : ICONS.dove;

  let intelHtml = '';
  if (role === 'Liberal') {
    intelHtml = `<p style="margin:10px 0 0;font-size:0.86rem;opacity:0.92;">You do not know anyone’s secret identity. Watch votes and enact 5 Liberal Policies or execute Hitler.</p>`;
  } else if (role === 'Hitler') {
    if (knowledge.hitlerBlind) {
      intelHtml = `
        <div style="margin-top:10px;padding:8px 10px;background:rgba(0,0,0,0.32);border-radius:6px;font-size:0.84rem;">
          <strong>7–10 Player Rule:</strong> Your Fascist teammates know who you are, but <strong>you do NOT know who they are</strong>. Stay above suspicion!
        </div>
      `;
    } else {
      const names = knowledge.fellowFascists.map((f) => esc(f.name)).join(', ') || 'None';
      intelHtml = `
        <div style="margin-top:10px;padding:8px 10px;background:rgba(0,0,0,0.32);border-radius:6px;font-size:0.86rem;">
          <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.1em;opacity:0.8;">Your Fascist Partner</div>
          <strong style="font-size:1.08rem;color:var(--gold-bright);">${names}</strong>
        </div>
      `;
    }
  } else {
    // Regular Fascist
    const others = knowledge.fellowFascists.map((f) => esc(f.name)).join(', ');
    const hitlerName = knowledge.hitler ? esc(knowledge.hitler.name) : 'Unknown';
    intelHtml = `
      <div style="margin-top:10px;padding:10px;background:rgba(0,0,0,0.34);border-radius:6px;font-size:0.85rem;display:flex;flex-direction:column;gap:6px;">
        ${
          others
            ? `<div><span style="opacity:0.78;">Fellow Fascist(s):</span> <strong>${others}</strong></div>`
            : ''
        }
        <div>
          <span style="opacity:0.78;">Secret Hitler:</span>
          <strong style="font-size:1.08rem;color:var(--gold-bright);margin-left:4px;">${hitlerName}</strong>
        </div>
        ${
          playerCount >= 7
            ? `<div style="font-size:0.74rem;opacity:0.8;">Remember: Hitler does NOT know who you are.</div>`
            : ''
        }
      </div>
    `;
  }

  return `
    <div class="role-card-showcase ${roleKey}">
      <div style="font-family:var(--font-mono);font-size:0.68rem;letter-spacing:0.16em;text-transform:uppercase;opacity:0.85;">
        Secret Role Assignment · ${esc(party)} Party
      </div>
      <div class="role-art-lg">${icon}</div>
      <div style="font-family:var(--font-display);font-size:2.2rem;letter-spacing:0.06em;text-transform:uppercase;line-height:1;">
        ${role === 'Hitler' ? 'Secret Hitler' : esc(role)}
      </div>
      ${intelHtml}
    </div>
  `;
}

function renderTracksAndBoard(view) {
  const boardCfg = BOARD_CONFIG[view.playerCount];
  const libPassed = view.policies.liberal;
  const fasPassed = view.policies.fascist;

  // Liberal 5 slots
  let libSlotsHtml = '';
  for (let i = 1; i <= 5; i++) {
    const enacted = i <= libPassed;
    libSlotsHtml += `
      <div class="track-slot liberal-slot ${enacted ? 'enacted-liberal' : ''}">
        <div class="slot-icon">${enacted ? ICONS.dove : ICONS.dove}</div>
        <div class="slot-text">${enacted ? 'Liberal' : i === 5 ? 'Victory' : `Slot ${i}`}</div>
      </div>
    `;
  }

  // Fascist 6 slots (interactive to inspect power!)
  let fasSlotsHtml = '';
  for (let i = 1; i <= 6; i++) {
    const enacted = i <= fasPassed;
    const powerKey = boardCfg.powers[i - 1];
    const meta = powerKey ? POWER_META[powerKey] : null;
    const isDanger = i >= 3;
    fasSlotsHtml += `
      <button
        type="button"
        class="track-slot fascist-slot ${isDanger ? 'danger-slot' : ''} ${enacted ? 'enacted-fascist' : ''}"
        data-action="inspect-slot"
        data-slot="${i}"
      >
        ${i === 5 ? `<span class="veto-mini">VETO</span>` : ''}
        <div class="slot-icon">${enacted ? ICONS.skull : powerKey ? ICONS[powerKey] : `<span style="font-family:var(--font-display);font-size:0.95rem;">${i}</span>`}</div>
        <div class="slot-text">${enacted ? 'Fascist' : meta ? meta.short : '—'}</div>
      </button>
    `;
  }

  return `
    <div class="board-header-strip">
      <div class="deck-stats">
        <span>DECK: <strong style="color:var(--parchment);">${view.deckCount}</strong></span>
        <span>DISCARD: <strong style="color:var(--parchment);">${view.discardCount}</strong></span>
      </div>
      <div class="election-pips" title="Failed Election Tracker (3 = Chaos)">
        <span style="font-family:var(--font-mono);font-size:0.65rem;color:var(--text-muted);margin-right:2px;">FAILS:</span>
        ${[1, 2, 3]
          .map(
            (n) => `
          <span class="pip ${n === 3 ? 'chaos-warn' : ''} ${view.electionTracker >= n ? 'active' : ''}">
            ${n === 3 ? '!' : n}
          </span>
        `
          )
          .join('')}
      </div>
    </div>

    <!-- Liberal Track -->
    <section class="track-board liberal-board" aria-label="Liberal Policy Track">
      <div class="track-label-row">
        <span>Liberal Track</span>
        <span>${libPassed} / 5</span>
      </div>
      <div class="track-slots-liberal">
        ${libSlotsHtml}
      </div>
    </section>

    <!-- Fascist Track -->
    <section class="track-board fascist-board" aria-label="Fascist Policy Track">
      <div class="track-label-row">
        <span>Fascist Track <small style="font-family:var(--font-mono);font-size:0.64rem;opacity:0.75;">(${boardCfg.boardLabel} · Tap slot for info)</small></span>
        <span>${fasPassed} / 6</span>
      </div>
      <div class="danger-zone-bar">
        <div class="danger-span ${fasPassed >= 3 ? 'hot' : ''}">
          ${fasPassed >= 3 ? '⚠ HITLER CHANCELLOR = FASCIST WIN ACTIVE' : '3+ Policies: Hitler Chancellor Wins'}
        </div>
      </div>
      <div class="track-slots-fascist">
        ${fasSlotsHtml}
      </div>
    </section>
  `;
}

function renderPlayerChips(view, { selectableIds = [], selectedId = null, lobbyOnlineMap = null } = {}) {
  const aliveCount = view.players.filter((p) => p.alive).length;
  const restrictLastPres = aliveCount >= 6;

  return `
    <div class="player-grid">
      ${view.players
        .map((p) => {
          const isSelectable = selectableIds.includes(p.id);
          const isSelected = selectedId === p.id;
          const isPres = view.presidentId === p.id;
          const isChan = view.chancellorId === p.id;
          const isCand = !view.chancellorId && view.chancellorCandidateId === p.id;
          const isTermLimited =
            p.alive &&
            (p.id === view.lastElectedChancellorId ||
              (restrictLastPres && p.id === view.lastElectedPresidentId));

          const onlineState = lobbyOnlineMap ? lobbyOnlineMap.get(p.id) : undefined;

          return `
            <button
              type="button"
              class="player-chip ${isSelectable ? 'selectable' : ''} ${isPres ? 'is-president' : ''} ${isChan ? 'is-chancellor' : ''} ${!p.alive ? 'is-dead' : ''}"
              ${isSelectable ? `data-action="pick-target" data-id="${esc(p.id)}"` : 'disabled style="opacity:' + (p.alive ? '1' : '0.42') + ';cursor:default;"'}
              style="${isSelected ? 'border-color:var(--gold-bright);background:rgba(212,168,83,0.22);box-shadow:0 0 0 2px rgba(212,168,83,0.35);' : ''}"
            >
              <div class="chip-top">
                <span class="chip-name">
                  ${
                    onlineState !== undefined
                      ? `<span class="status-dot ${onlineState ? '' : 'offline'}" style="margin-right:4px;"></span>`
                      : ''
                  }
                  ${esc(p.name)}
                </span>
                <span class="chip-seat">#${p.seat}</span>
              </div>
              <div class="chip-tags">
                ${!p.alive ? `<span class="placard-tag placard-dead">Executed</span>` : ''}
                ${p.alive && isPres ? `<span class="placard-tag placard-pres">${view.specialElectionActive ? 'Special Pres' : 'President'}</span>` : ''}
                ${p.alive && isChan ? `<span class="placard-tag placard-chan">Chancellor</span>` : ''}
                ${p.alive && isCand ? `<span class="placard-tag placard-cand">Nominee</span>` : ''}
                ${!isPres && !isChan && isTermLimited ? `<span class="placard-tag placard-term">Term Limit</span>` : ''}
                ${p.confirmedNotHitler && p.alive ? `<span class="placard-tag placard-clean">Not Hitler</span>` : ''}
                ${p.wasInvestigated ? `<span class="placard-tag placard-term">Inspected</span>` : ''}
                ${view.phase === 'VOTING' && view.votingMode === 'BALLOT' && p.alive ? `<span class="placard-tag ${p.hasVoted ? 'placard-clean' : 'placard-term'}">${p.hasVoted ? 'Voted ✓' : 'Voting…'}</span>` : ''}
              </div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderDeclassifiedGameOver(view, isPassAndPlay, canTriggerRematch) {
  const libWon = view.winner === 'Liberal';
  const reasonMap = {
    LIBERAL_POLICIES: '5 Liberal Policies Enacted',
    HITLER_EXECUTED: 'Secret Hitler Assassinated',
    FASCIST_POLICIES: '6 Fascist Policies Enacted',
    HITLER_ELECTED: 'Secret Hitler Elected Chancellor (3+ Fascist Policies)',
  };

  return `
    <div class="deco-panel" style="border-color:${libWon ? 'var(--liberal-bright)' : 'var(--fascist-bright)'};margin-bottom:12px;">
      <div style="text-align:center;padding:8px 0 14px;">
        <span class="stamp-tag" style="border-color:${libWon ? 'var(--liberal-bright)' : 'var(--fascist-bright)'};color:${libWon ? 'var(--liberal-bright)' : '#ff8784'};">
          Dossier Declassified · Round ${view.round}
        </span>
        <div style="width:60px;height:60px;margin:8px auto;color:${libWon ? 'var(--liberal-bright)' : 'var(--fascist-bright)'};">
          ${libWon ? ICONS.dove : ICONS.skull}
        </div>
        <h1 class="hero-title" style="color:${libWon ? 'var(--liberal-bright)' : 'var(--fascist-bright)'};font-size:2.4rem;">
          ${libWon ? 'Liberals Win!' : 'Fascists Win!'}
        </h1>
        <p style="margin:6px 0 0;color:var(--parchment);font-weight:600;font-size:0.95rem;">
          ${esc(reasonMap[view.winReason] || '')}
        </p>
      </div>

      ${
        canTriggerRematch
          ? `
        <div style="display:flex;gap:8px;margin-bottom:16px;">
          <button type="button" class="btn btn-gold" data-action="${isPassAndPlay ? 'pass-rematch' : 'host-rematch'}">
            Play Again (Same Group)
          </button>
        </div>
      `
          : `<p style="text-align:center;font-size:0.8rem;color:var(--text-muted);margin-bottom:14px;">Waiting for Host to deal next game…</p>`
      }

      <div class="deco-divider">Full Identity Reveal</div>
      <div class="player-grid" style="margin-bottom:14px;">
        ${view.players
          .map((p) => {
            const badgeCls =
              p.role === 'Liberal' ? 'badge-liberal' : p.role === 'Hitler' ? 'badge-gold' : 'badge-fascist';
            return `
              <div class="player-chip ${!p.alive ? 'is-dead' : ''}" style="opacity:${p.alive ? '1' : '0.68'};">
                <div class="chip-top">
                  <span class="chip-name">${esc(p.name)}</span>
                  <span class="badge-pill ${badgeCls}">${p.role === 'Hitler' ? 'Hitler' : esc(p.role)}</span>
                </div>
                ${!p.alive ? `<div class="chip-tags"><span class="placard-tag placard-dead">Executed</span></div>` : ''}
              </div>
            `;
          })
          .join('')}
      </div>

      ${
        view.secretLog && view.secretLog.length > 0
          ? `
        <div class="deco-divider">Legislative Truth Archive</div>
        <div>
          ${view.secretLog
            .map((entry) => {
              if (entry.type === 'CHAOS') {
                return `
                  <div class="declassified-row">
                    <strong>Round ${entry.round} · CHAOS</strong> — Top deck card enacted:
                    <span class="mini-card ${entry.enacted}">${entry.enacted}</span>
                  </div>
                `;
              }
              return `
                <div class="declassified-row">
                  <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                    <strong>R${entry.round}: ${esc(entry.presidentName)} → ${esc(entry.chancellorName)}</strong>
                    ${
                      entry.vetoed
                        ? `<span class="badge-pill badge-gold">Vetoed</span>`
                        : `<span class="mini-card ${entry.enacted}">Enacted ${entry.enacted}</span>`
                    }
                  </div>
                  <div style="font-size:0.76rem;color:var(--text-secondary);display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                    <span>Drew: <span class="mini-cards-inline">${entry.drawn.map((c) => `<span class="mini-card ${c}">${c[0]}</span>`).join('')}</span></span>
                    <span>→ Passed: <span class="mini-cards-inline">${(entry.passedToChancellor || []).map((c) => `<span class="mini-card ${c}">${c[0]}</span>`).join('')}</span></span>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
          : ''
      }
    </div>
  `;
}

// ============================================================================
// SCREEN VIEWS
// ============================================================================

function renderHomeScreen() {
  const savedPass = loadJson(STORAGE_KEYS.PASS_PLAY_GAME);
  const savedHost = loadJson(STORAGE_KEYS.HOST_SESSION);

  return `
    ${renderTopBar()}
    <main style="flex:1;display:flex;flex-direction:column;justify-content:center;">
      <div class="hero-header">
        <span class="stamp-tag">Weimar Republic · 1932 Dossier</span>
        <h1 class="hero-title">Secret <span>Hitler</span></h1>
        <p class="hero-subtitle">
          Complete tabletop social deduction — play on a single shared phone or scan a QR code so everyone plays from their own device.
        </p>
      </div>

      ${
        savedPass?.gameState && savedPass.gameState.phase !== 'GAME_OVER'
          ? `
        <div class="event-banner" style="margin-bottom:12px;">
          <div>
            <strong>Saved Pass & Play Game</strong>
            <span>Round ${savedPass.gameState.round} · ${savedPass.gameState.playerCount} Players</span>
          </div>
          <button type="button" class="btn btn-gold" style="width:auto;min-height:38px;padding:6px 14px;font-size:0.9rem;" data-action="resume-pass">
            Resume
          </button>
        </div>
      `
          : ''
      }

      ${
        savedHost?.roomCode
          ? `
        <div class="event-banner liberal" style="margin-bottom:12px;">
          <div>
            <strong>Active Host Room: ${esc(savedHost.roomCode)}</strong>
            <span>${savedHost.lobbyPlayers?.length || 0} Players · Tap to reopen room</span>
          </div>
          <button type="button" class="btn btn-liberal" style="width:auto;min-height:38px;padding:6px 14px;font-size:0.9rem;" data-action="resume-host">
            Reopen
          </button>
        </div>
      `
          : ''
      }

      <div class="mode-grid">
        <button type="button" class="mode-card primary-mode" data-action="go-host-setup">
          <div class="mode-emblem">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>
              <path d="M14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 18v3"/>
            </svg>
          </div>
          <div>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
              <h3 style="margin:0;">Host QR Party Room</h3>
              <span class="badge-pill badge-gold">Multi-Phone</span>
            </div>
            <p>Create a live P2P room with a QR code. Players scan to get their secret role, vote JA!/NEIN!, and enact policies privately on their own phones.</p>
          </div>
        </button>

        <button type="button" class="mode-card" data-action="go-client-join">
          <div class="mode-emblem teal">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>
            </svg>
          </div>
          <div>
            <h3>Join Room with Code</h3>
            <p>Already have a 4-letter Room Code from the Host? Enter it here to join the table.</p>
          </div>
        </button>

        <button type="button" class="mode-card" data-action="go-pass-setup">
          <div class="mode-emblem crimson">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="6" y="2" width="12" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>
            </svg>
          </div>
          <div>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:2px;">
              <h3 style="margin:0;">Pass & Play</h3>
              <span class="badge-pill badge-fascist">1 Phone · Offline</span>
            </div>
            <p>Play the entire game around one shared phone with sealed privacy screens, named roles, policy deck, and all executive powers.</p>
          </div>
        </button>
      </div>

      <footer style="margin-top:20px;text-align:center;font-size:0.72rem;color:var(--text-muted);line-height:1.5;">
        Adapted from <a href="https://www.secrethitler.com/" target="_blank" rel="noopener" style="color:var(--gold);">SecretHitler.com</a> under
        <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noopener" style="color:var(--gold);">CC BY-NC-SA 4.0</a>.
      </footer>
    </main>
  `;
}

function renderPassSetupScreen() {
  const count = app.setupCount;
  const cfg = BOARD_CONFIG[count];

  return `
    ${renderTopBar()}
    <div class="deco-panel">
      <div class="phase-kicker">Single-Device Mode</div>
      <h2 class="phase-heading">Pass & Play Setup</h2>
      <p class="phase-desc">Choose player count and enter names in clockwise seating order around the table.</p>

      <label class="field-label">Players (${count})</label>
      <div class="count-pills">
        ${[5, 6, 7, 8, 9, 10]
          .map(
            (n) => `
          <button type="button" class="count-pill ${n === count ? 'selected' : ''}" data-action="set-count" data-count="${n}">
            ${n}
          </button>
        `
          )
          .join('')}
      </div>

      <div class="dist-box">
        <div class="dist-counts">
          <span style="color:var(--liberal-bright);">${cfg.liberals} Liberals</span>
          <span style="color:#ff807d;">${cfg.fascists} Fascist${cfg.fascists > 1 ? 's' : ''}</span>
          <span style="color:var(--gold-bright);">1 Hitler</span>
        </div>
        <div style="color:var(--text-secondary);">${esc(cfg.knowledgeSummary)}</div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <label class="field-label" style="margin:0;">Seating Order</label>
        <button type="button" class="icon-btn" style="height:28px;font-size:0.7rem;" data-action="shuffle-setup-names">
          Shuffle Seats
        </button>
      </div>

      <div class="roster-inputs">
        ${Array.from({ length: count })
          .map(
            (_, idx) => `
          <div class="seat-input-wrap">
            <span class="seat-num">#${idx + 1}</span>
            <input
              type="text"
              class="text-input setup-name-input"
              data-idx="${idx}"
              maxlength="18"
              value="${esc(app.setupNames[idx] || `Player ${idx + 1}`)}"
              placeholder="Player ${idx + 1}"
            />
          </div>
        `
          )
          .join('')}
      </div>

      <button type="button" class="btn btn-gold" data-action="start-pass-game">
        Seal Dossiers & Deal Roles
      </button>
    </div>
  `;
}

// --- PASS & PLAY GAMEPLAY RENDERER ---

function renderPassGameScreen() {
  const gs = app.gameState;
  if (!gs) return renderHomeScreen();

  const view = buildPlayerView(gs, null);

  if (gs.phase === 'GAME_OVER') {
    return `
      ${renderTopBar()}
      ${renderDeclassifiedGameOver(view, true, true)}
      ${renderTracksAndBoard(view)}
    `;
  }

  // Determine if current phase requires a private Pass-Phone screen
  const isSecretPhase =
    gs.phase === 'ROLE_REVEAL' ||
    gs.phase === 'LEGISLATION_PRESIDENT' ||
    gs.phase === 'LEGISLATION_CHANCELLOR' ||
    gs.phase === 'EXECUTIVE_PEEK' ||
    gs.phase === 'EXECUTIVE_INVESTIGATE_RESULT';

  if (isSecretPhase) {
    let holderPlayer = null;
    let roleSubtitle = '';

    if (gs.phase === 'ROLE_REVEAL') {
      holderPlayer = gs.players[gs.revealIndex];
      roleSubtitle = `Role Assignment (${gs.revealIndex + 1} of ${gs.playerCount})`;
    } else if (gs.phase === 'LEGISLATION_PRESIDENT') {
      holderPlayer = getPlayerById(gs, gs.presidentId);
      roleSubtitle = 'Presidential Legislative Draw (3 Tiles)';
    } else if (gs.phase === 'LEGISLATION_CHANCELLOR') {
      holderPlayer = getPlayerById(gs, gs.chancellorId);
      roleSubtitle = 'Chancellor Legislative Enactment (2 Tiles)';
    } else if (gs.phase === 'EXECUTIVE_PEEK') {
      holderPlayer = getPlayerById(gs, gs.presidentId);
      roleSubtitle = 'Executive Action · Policy Peek';
    } else if (gs.phase === 'EXECUTIVE_INVESTIGATE_RESULT') {
      holderPlayer = getPlayerById(gs, gs.presidentId);
      roleSubtitle = 'Executive Action · Loyalty Dossier';
    }

    // 1. Sealed Curtain View
    if (app.passSealed) {
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel" style="text-align:center;padding:28px 18px;">
            <div class="wax-emblem">${ICONS.seal}</div>
            <span class="stamp-tag">${esc(roleSubtitle)}</span>
            <p style="margin:8px 0 4px;color:var(--text-secondary);font-size:0.9rem;">Hand the phone privately to:</p>
            <h1 class="hero-title" style="font-size:2.3rem;margin-bottom:18px;color:var(--gold-bright);">
              ${esc(holderPlayer?.name || 'Player')}
            </h1>
            <p style="font-size:0.8rem;color:var(--text-muted);margin:0 auto 20px;max-width:30ch;">
              Shield the screen from other players around the table before unsealing.
            </p>
            <button type="button" class="btn btn-gold" data-action="unseal-pass">
              ${ICONS.lock} I am ${esc(holderPlayer?.name)} — Unseal
            </button>
          </div>
        </div>
      `;
    }

    // 2. Unsealed Secret Views
    if (gs.phase === 'ROLE_REVEAL') {
      const knowledge = getSecretKnowledge(gs, holderPlayer.id);
      const isLast = gs.revealIndex === gs.playerCount - 1;
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="phase-kicker">Confidential Identity</span>
              <span class="badge-pill badge-gold">Seat #${holderPlayer.seat} · ${esc(holderPlayer.name)}</span>
            </div>
            ${renderRoleShowcase(holderPlayer.role, holderPlayer.party, knowledge, gs.playerCount)}
            <button type="button" class="btn btn-gold" data-action="next-pass-reveal">
              ${isLast ? 'Re-seal & Open Game Board' : 'Re-seal & Pass to Next Player'}
            </button>
          </div>
        </div>
      `;
    }

    if (gs.phase === 'LEGISLATION_PRESIDENT') {
      const chan = getPlayerById(gs, gs.chancellorId);
      const hasSel = app.selectedCardIndex !== null;
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel" style="text-align:center;">
            <div class="phase-kicker">Legislative Session · Step 1 of 2</div>
            <h2 class="phase-heading">President ${esc(holderPlayer.name)}</h2>
            <p class="phase-desc">Speak NOTHING. Tap <strong>1 policy to DISCARD</strong> face-down. The remaining 2 will be passed to Chancellor <strong>${esc(chan?.name)}</strong>.</p>
            <div class="policy-hand">
              ${gs.drawnPolicies.map((p, idx) => renderPolicyTile(p, idx, app.selectedCardIndex === idx, true)).join('')}
            </div>
            <button type="button" class="btn btn-crimson" ${!hasSel ? 'disabled' : ''} data-action="pass-pres-discard">
              ${hasSel ? `Discard Selected & Pass to ${esc(chan?.name)}` : 'Tap a Policy Tile to Discard'}
            </button>
          </div>
        </div>
      `;
    }

    if (gs.phase === 'LEGISLATION_CHANCELLOR') {
      const hasSel = app.selectedCardIndex !== null;
      const canVeto = gs.policies.fascist >= 5 && !gs.vetoRejectedThisTurn;
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel" style="text-align:center;">
            <div class="phase-kicker">Legislative Session · Step 2 of 2</div>
            <h2 class="phase-heading">Chancellor ${esc(holderPlayer.name)}</h2>
            <p class="phase-desc">Tap <strong>1 policy to DISCARD</strong>. The other policy will be immediately <strong>ENACTED</strong> onto the board!</p>
            <div class="policy-hand">
              ${gs.drawnPolicies.map((p, idx) => renderPolicyTile(p, idx, app.selectedCardIndex === idx, true)).join('')}
            </div>
            <button type="button" class="btn btn-gold" ${!hasSel ? 'disabled' : ''} data-action="pass-chan-discard">
              ${hasSel ? 'Discard Selected & Enact Other' : 'Tap a Policy Tile to Discard'}
            </button>
            ${
              canVeto
                ? `
              <button type="button" class="btn btn-outline" style="margin-top:10px;" data-action="pass-propose-veto">
                Propose Veto to President
              </button>
            `
                : gs.vetoRejectedThisTurn
                  ? `<p style="margin-top:10px;font-size:0.78rem;color:#ff8784;">President rejected Veto — you must enact one of these policies.</p>`
                  : ''
            }
          </div>
        </div>
      `;
    }

    if (gs.phase === 'EXECUTIVE_PEEK') {
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel" style="text-align:center;">
            <div class="phase-kicker">Executive Action · Classified</div>
            <h2 class="phase-heading">Top 3 Policy Tiles</h2>
            <p class="phase-desc">President <strong>${esc(holderPlayer.name)}</strong>: these are the next 3 cards to be drawn from the Policy Deck. You may tell the truth—or lie.</p>
            <div class="policy-hand">
              ${gs.peekCards.map((p, idx) => renderPolicyTile(p, idx, false, false)).join('')}
            </div>
            <button type="button" class="btn btn-gold" data-action="pass-complete-peek">
              Re-seal Deck & Return to Board
            </button>
          </div>
        </div>
      `;
    }

    if (gs.phase === 'EXECUTIVE_INVESTIGATE_RESULT' && gs.investigationResult) {
      const res = gs.investigationResult;
      const isLib = res.party === 'Liberal';
      return `
        ${renderTopBar()}
        <div class="seal-screen">
          <div class="deco-panel" style="text-align:center;">
            <div class="phase-kicker">Party Membership Investigation</div>
            <h2 class="phase-heading">${esc(res.targetName)}’s Loyalty</h2>
            <div class="role-card-showcase ${isLib ? 'liberal' : 'fascist'}">
              <div style="font-family:var(--font-mono);font-size:0.7rem;letter-spacing:0.15em;text-transform:uppercase;">Party Membership Only</div>
              <div class="role-art-lg">${isLib ? ICONS.dove : ICONS.skull}</div>
              <div style="font-family:var(--font-display);font-size:2.1rem;text-transform:uppercase;">
                ${esc(res.party)} Party
              </div>
              <p style="margin:8px 0 0;font-size:0.78rem;opacity:0.85;">
                (Remember: Secret Hitler holds a Fascist Party Membership card.)
              </p>
            </div>
            <button type="button" class="btn btn-gold" data-action="pass-complete-investigate">
              Close Dossier & Return to Board
            </button>
          </div>
        </div>
      `;
    }
  }

  // 3. Public Tabletop Board Views (Nomination, Table Vote, Veto Confirm, Target Picking)
  const pres = getPlayerById(gs, gs.presidentId);
  const chanCand = getPlayerById(gs, gs.chancellorCandidateId || gs.chancellorId);

  let dockHtml = '';

  if (gs.phase === 'NOMINATION') {
    const eligIds = getEligibleChancellorIds(gs);
    const chosen = app.selectedTargetId ? getPlayerById(gs, app.selectedTargetId) : null;
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Round ${gs.round} · Chancellor Nomination</div>
        <h2 class="phase-heading">President: ${esc(pres?.name)}</h2>
        <p class="phase-desc">Tap an eligible player below to nominate as your <strong>Chancellor Candidate</strong>.</p>
        ${renderPlayerChips(view, { selectableIds: eligIds, selectedId: app.selectedTargetId })}
        <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="pass-confirm-nominate">
          ${chosen ? `Nominate ${esc(chosen.name)} for Chancellor` : 'Select an Eligible Chancellor'}
        </button>
      </div>
    `;
  } else if (gs.phase === 'VOTING') {
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Round ${gs.round} · Table Election</div>
        <h2 class="phase-heading">${esc(pres?.name)} + ${esc(chanCand?.name)}</h2>
        <p class="phase-desc">
          Everyone living votes simultaneously around the table (<strong>JA!</strong> or <strong>NEIN!</strong>). Strict majority of JA! required — ties fail!
        </p>
        <div class="ballot-pair">
          <button type="button" class="ballot-card ballot-ja" data-action="pass-vote-result" data-passed="true">
            <span class="ballot-word">JA!</span>
            <span class="ballot-sub">Majority Elected</span>
          </button>
          <button type="button" class="ballot-card ballot-nein" data-action="pass-vote-result" data-passed="false">
            <span class="ballot-word">NEIN!</span>
            <span class="ballot-sub">Tie / Failed</span>
          </button>
        </div>
        <button type="button" class="btn btn-subtle" style="margin-top:6px;" data-action="pass-undo-nomination">
          ← Change Chancellor Nominee
        </button>
      </div>
    `;
  } else if (gs.phase === 'LEGISLATION_VETO_CONFIRM') {
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Veto Power Invoked</div>
        <h2 class="phase-heading">President ${esc(pres?.name)}’s Decision</h2>
        <p class="phase-desc">
          Chancellor <strong>${esc(chanCand?.name)}</strong> wishes to VETO both remaining policies. Do you agree to discard the agenda (+1 Election Tracker)?
        </p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button type="button" class="btn btn-gold" data-action="pass-respond-veto" data-approve="true">
            Approve Veto
          </button>
          <button type="button" class="btn btn-crimson" data-action="pass-respond-veto" data-approve="false">
            Reject Veto
          </button>
        </div>
      </div>
    `;
  } else if (gs.phase === 'EXECUTIVE_INVESTIGATE') {
    const eligIds = getEligibleInvestigationIds(gs);
    const chosen = app.selectedTargetId ? getPlayerById(gs, app.selectedTargetId) : null;
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Presidential Power · Investigate Loyalty</div>
        <h2 class="phase-heading">President ${esc(pres?.name)}</h2>
        <p class="phase-desc">Choose one uninvestigated player to privately inspect their Party Membership card.</p>
        ${renderPlayerChips(view, { selectableIds: eligIds, selectedId: app.selectedTargetId })}
        <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="pass-confirm-investigate">
          ${chosen ? `Inspect ${esc(chosen.name)}’s Party Card` : 'Select a Player to Investigate'}
        </button>
      </div>
    `;
  } else if (gs.phase === 'EXECUTIVE_SPECIAL_ELECTION') {
    const eligIds = getEligibleOtherAliveIds(gs);
    const chosen = app.selectedTargetId ? getPlayerById(gs, app.selectedTargetId) : null;
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Presidential Power · Special Election</div>
        <h2 class="phase-heading">President ${esc(pres?.name)}</h2>
        <p class="phase-desc">Choose any other living player to serve as the next Presidential Candidate.</p>
        ${renderPlayerChips(view, { selectableIds: eligIds, selectedId: app.selectedTargetId })}
        <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="pass-confirm-special">
          ${chosen ? `Appoint ${esc(chosen.name)} as Next President` : 'Select Next President'}
        </button>
      </div>
    `;
  } else if (gs.phase === 'EXECUTIVE_EXECUTION') {
    const eligIds = getEligibleOtherAliveIds(gs);
    const chosen = app.selectedTargetId ? getPlayerById(gs, app.selectedTargetId) : null;
    dockHtml = `
      <div class="action-dock" style="border-color:var(--fascist-bright);">
        <div class="phase-kicker" style="color:#ff8784;">Presidential Power · Execution</div>
        <h2 class="phase-heading">President ${esc(pres?.name)}</h2>
        <p class="phase-desc">Formally execute one player. If they are Secret Hitler, Liberals win immediately!</p>
        ${renderPlayerChips(view, { selectableIds: eligIds, selectedId: app.selectedTargetId })}
        <button type="button" class="btn btn-crimson" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="pass-confirm-execute">
          ${chosen ? `Execute ${esc(chosen.name)} Permanently` : 'Select Target for Execution'}
        </button>
      </div>
    `;
  }

  return `
    ${renderTopBar()}
    ${
      view.lastBanner
        ? `
      <div class="event-banner ${esc(view.lastBanner.tone)}">
        <div>
          <strong>${esc(view.lastBanner.title)}</strong>
          <span>${esc(view.lastBanner.subtitle)}</span>
        </div>
      </div>
    `
        : ''
    }
    ${renderTracksAndBoard(view)}
    ${dockHtml}
    ${
      gs.phase === 'VOTING' || gs.phase === 'LEGISLATION_VETO_CONFIRM'
        ? `<div class="deco-panel" style="padding:12px;"><div class="field-label">Players at the Table</div>${renderPlayerChips(view)}</div>`
        : ''
    }
    ${renderPublicLogBox(view.publicLog)}
  `;
}

// ============================================================================
// MULTI-PHONE QR ROOM VIEWS (HOST + CLIENT)
// ============================================================================

function renderHostSetupScreen() {
  return `
    ${renderTopBar()}
    <div class="deco-panel">
      <div class="phase-kicker">Zero-Server P2P Room</div>
      <h2 class="phase-heading">Create QR Party Room</h2>
      <p class="phase-desc">Host a live table directly from your browser. Players scan your QR code with their phone camera to join.</p>

      <label class="field-label" for="host-name-in">Your Name</label>
      <input
        id="host-name-in"
        type="text"
        class="text-input"
        maxlength="18"
        placeholder="e.g. Marco"
        value="${esc(app.hostName)}"
        style="margin-bottom:14px;"
      />

      <label class="field-label">Host Device Role</label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px;">
        <button type="button" class="count-pill ${app.hostPlays ? 'selected' : ''}" style="font-size:0.86rem;height:44px;" data-action="set-host-plays" data-val="true">
          I’m Playing Too
        </button>
        <button type="button" class="count-pill ${!app.hostPlays ? 'selected' : ''}" style="font-size:0.86rem;height:44px;" data-action="set-host-plays" data-val="false">
          Table Board Only
        </button>
      </div>

      <label class="field-label">Election Voting Style</label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:18px;">
        <button type="button" class="count-pill ${app.hostVotingMode === 'BALLOT' ? 'selected' : ''}" style="font-size:0.86rem;height:44px;" data-action="set-voting-mode" data-val="BALLOT">
          Phone JA! / NEIN!
        </button>
        <button type="button" class="count-pill ${app.hostVotingMode === 'VERBAL' ? 'selected' : ''}" style="font-size:0.86rem;height:44px;" data-action="set-voting-mode" data-val="VERBAL">
          Verbal Thumbs Vote
        </button>
      </div>

      <button type="button" class="btn btn-gold" data-action="launch-host-room">
        Open Room & Generate QR
      </button>
    </div>
  `;
}

function renderHostLobbyScreen() {
  const joinUrl = `${window.location.origin}${window.location.pathname}?room=${app.roomCode}`;
  const qrSvg = app.roomCode ? renderQrSvg(joinUrl) : '';
  const count = app.lobbyPlayers.length;
  const canStart = count >= 5 && count <= 10;

  return `
    ${renderTopBar()}
    <div class="deco-panel" style="text-align:center;">
      <div class="phase-kicker">
        ${app.hostStatus.connected ? '● Room Live — Scan to Join' : 'Opening WebRTC Signaling…'}
      </div>
      <div class="room-code-banner">${esc(app.roomCode || '····')}</div>

      ${qrSvg ? `<div class="qr-frame">${qrSvg}</div>` : ''}

      <div style="display:flex;gap:8px;justify-content:center;margin-bottom:14px;">
        <button type="button" class="btn btn-outline" style="min-height:40px;font-size:0.88rem;width:auto;padding:8px 14px;" data-action="share-room-link">
          ${ICONS.share} Share Invite Link
        </button>
        <button type="button" class="btn btn-subtle" style="min-height:40px;font-size:0.88rem;width:auto;padding:8px 14px;" data-action="shuffle-lobby">
          Shuffle Seats
        </button>
      </div>

      <div class="deco-divider">Seated Players (${count} / 10)</div>

      <div class="lobby-list">
        ${
          count === 0
            ? `<p style="font-size:0.84rem;color:var(--text-muted);margin:8px 0;">Waiting for players to scan QR code…</p>`
            : app.lobbyPlayers
                .map(
                  (p, idx) => `
              <div class="lobby-row">
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="status-dot ${p.online ? '' : 'offline'}"></span>
                  <span style="font-family:var(--font-mono);font-size:0.72rem;color:var(--gold);">#${idx + 1}</span>
                  <strong>${esc(p.name)}</strong>
                  ${p.isHost ? `<span class="badge-pill badge-gold">Host</span>` : ''}
                </div>
                ${
                  !p.isHost
                    ? `<button type="button" style="color:#ff8784;font-size:0.75rem;padding:4px 8px;" data-action="kick-lobby" data-id="${esc(p.id)}">Remove</button>`
                    : ''
                }
              </div>
            `
                )
                .join('')
        }
      </div>

      ${
        canStart
          ? `<div class="dist-box" style="text-align:left;margin-top:10px;">
              <strong>${count} Players Ready:</strong> ${BOARD_CONFIG[count].liberals} Liberals · ${BOARD_CONFIG[count].fascists} Fascists · 1 Secret Hitler
             </div>`
          : `<p style="font-size:0.8rem;color:var(--text-muted);margin:10px 0;">Need at least <strong>${Math.max(0, 5 - count)} more player${5 - count === 1 ? '' : 's'}</strong> (5–10 total) to start.</p>`
      }

      <button type="button" class="btn btn-gold" ${!canStart ? 'disabled' : ''} data-action="start-multi-game">
        Deal Secret Roles (${count}/10)
      </button>
    </div>
  `;
}

function renderClientJoinScreen() {
  return `
    ${renderTopBar()}
    <div class="deco-panel">
      <div class="phase-kicker">Multi-Phone Party Room</div>
      <h2 class="phase-heading">Join Table</h2>
      <p class="phase-desc">Enter the 4-character Room Code shown on the Host’s screen and your name.</p>

      ${
        app.clientError
          ? `<div class="event-banner fascist" style="margin-bottom:12px;"><div><strong>Connection Notice</strong><span>${esc(app.clientError)}</span></div></div>`
          : ''
      }

      <label class="field-label" for="join-code-in">Room Code</label>
      <input
        id="join-code-in"
        type="text"
        class="text-input code-input"
        maxlength="4"
        placeholder="ABCD"
        value="${esc(app.joinCode)}"
        style="margin-bottom:14px;"
      />

      <label class="field-label" for="join-name-in">Your Name</label>
      <input
        id="join-name-in"
        type="text"
        class="text-input"
        maxlength="18"
        placeholder="Your first name"
        value="${esc(app.clientName)}"
        style="margin-bottom:18px;"
      />

      <button
        type="button"
        class="btn btn-gold"
        ${app.clientStatus.state === 'connecting' ? 'disabled' : ''}
        data-action="submit-join-room"
      >
        ${app.clientStatus.state === 'connecting' ? esc(app.clientStatus.message) : 'Connect to Room'}
      </button>
    </div>
  `;
}

function renderClientLobbyScreen() {
  const sync = app.clientSync;
  const players = sync?.players || [];
  return `
    ${renderTopBar()}
    <div class="deco-panel" style="text-align:center;">
      <span class="stamp-tag">Room ${esc(sync?.roomCode || app.joinCode)} · Connected</span>
      <h2 class="phase-heading" style="margin-top:8px;">Seated at the Table</h2>
      <p class="phase-desc">Keep this tab open. Your secret dossier will appear automatically when the Host deals roles.</p>

      <div class="lobby-list" style="text-align:left;">
        ${players
          .map(
            (p, idx) => `
          <div class="lobby-row">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="status-dot ${p.online ? '' : 'offline'}"></span>
              <span style="font-family:var(--font-mono);font-size:0.72rem;color:var(--gold);">#${idx + 1}</span>
              <strong>${esc(p.name)}</strong>
              ${p.id === sync?.youId ? `<span class="badge-pill badge-liberal">You</span>` : ''}
              ${p.isHost ? `<span class="badge-pill badge-gold">Host</span>` : ''}
            </div>
          </div>
        `
          )
          .join('')}
      </div>

      <p style="font-size:0.8rem;color:var(--text-muted);margin-top:12px;">
        ${players.length < 5 ? `Waiting for ${5 - players.length} more player(s)…` : 'Ready! Waiting for Host to deal roles…'}
      </p>
    </div>
  `;
}

/** Shared Multi-Phone Game Renderer (works identically for Host player, Host tabletop board, and Client phones!) */
function renderMultiPhoneGameView(view, lobbyPlayers, isHostDevice) {
  const mySecret = view.mySecret; // null if spectator / tabletop-only display
  const myId = mySecret?.id || null;

  const onlineMap = new Map();
  (lobbyPlayers || []).forEach((lp) => onlineMap.set(lp.id, lp.online));

  if (view.phase === 'GAME_OVER') {
    return `
      ${renderTopBar()}
      ${renderDeclassifiedGameOver(view, false, isHostDevice)}
      ${renderTracksAndBoard(view)}
    `;
  }

  // Connection notice for clients
  const reconnectingBanner =
    !isHostDevice && app.clientStatus.state === 'reconnecting'
      ? `<div class="event-banner warning"><div><strong>Reconnecting to Host…</strong><span>Waking live connection automatically</span></div></div>`
      : '';

  // Collapsible Secret Role Dossier Pocket (for active players after Role Reveal)
  let secretPocketHtml = '';
  if (mySecret && view.phase !== 'ROLE_REVEAL') {
    if (!app.secretDrawerOpen) {
      secretPocketHtml = `
        <button type="button" class="secret-pocket" style="width:100%;" data-action="toggle-secret-drawer">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="color:var(--gold);display:flex;">${ICONS.eye}</span>
            <span style="font-weight:700;font-size:0.86rem;">${esc(mySecret.name)}’s Secret Dossier</span>
            ${!mySecret.alive ? `<span class="placard-tag placard-dead">Executed</span>` : ''}
          </div>
          <span class="badge-pill badge-gold">Tap to Peek</span>
        </button>
      `;
    } else {
      secretPocketHtml = `
        <div class="secret-drawer-open">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <span class="phase-kicker">Classified — Shield Your Screen</span>
            <button type="button" class="btn btn-subtle" style="width:auto;min-height:30px;padding:4px 10px;font-size:0.75rem;" data-action="toggle-secret-drawer">
              Hide Dossier ✕
            </button>
          </div>
          ${renderRoleShowcase(mySecret.role, mySecret.party, mySecret.knowledge, view.playerCount)}
        </div>
      `;
    }
  }

  // Phase-specific Interactive Dock
  const pres = view.players.find((p) => p.id === view.presidentId);
  const chan = view.players.find((p) => p.id === (view.chancellorId || view.chancellorCandidateId));
  const iAmPres = myId && view.presidentId === myId;
  const iAmChan = myId && view.chancellorId === myId;

  let dockHtml = '';

  if (view.phase === 'ROLE_REVEAL') {
    const readyCount = view.players.filter((p) => p.acknowledgedRole).length;
    dockHtml = `
      <div class="action-dock">
        <div class="phase-kicker">Secret Role Briefing (${readyCount}/${view.playerCount} Ready)</div>
        ${
          mySecret
            ? `
          ${renderRoleShowcase(mySecret.role, mySecret.party, mySecret.knowledge, view.playerCount)}
          <button
            type="button"
            class="btn ${mySecret.acknowledgedRole ? 'btn-subtle' : 'btn-gold'}"
            ${mySecret.acknowledgedRole ? 'disabled' : ''}
            data-action="multi-ack-role"
          >
            ${mySecret.acknowledgedRole ? '✓ Ready — Waiting for Table…' : 'I Memorized My Role — Ready'}
          </button>
        `
            : `
          <h2 class="phase-heading">Players Inspecting Secret Dossiers</h2>
          <p class="phase-desc">Each player is privately reviewing their secret role on their phone (${readyCount}/${view.playerCount} ready).</p>
        `
        }
        ${
          isHostDevice && readyCount < view.playerCount
            ? `<button type="button" class="btn btn-outline" style="margin-top:10px;min-height:40px;font-size:0.85rem;" data-action="host-force-reveal">
                Begin Round 1 Now (Skip Waiting)
               </button>`
            : ''
        }
      </div>
    `;
  } else if (view.phase === 'NOMINATION') {
    if (iAmPres) {
      const chosen = view.players.find((p) => p.id === app.selectedTargetId);
      dockHtml = `
        <div class="action-dock" style="border-color:var(--gold-bright);">
          <div class="phase-kicker">Your Turn · Presidential Candidate</div>
          <h2 class="phase-heading">Nominate a Chancellor</h2>
          <p class="phase-desc">Choose an eligible player to run on your government ticket.</p>
          ${renderPlayerChips(view, {
            selectableIds: view.eligibleChancellorIds,
            selectedId: app.selectedTargetId,
            lobbyOnlineMap: onlineMap,
          })}
          <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="multi-nominate">
            ${chosen ? `Nominate ${esc(chosen.name)} for Chancellor` : 'Tap an Eligible Player'}
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Round ${view.round} · Nomination</div>
          <h2 class="phase-heading">President: ${esc(pres?.name)}</h2>
          <p class="phase-desc">Waiting for <strong>${esc(pres?.name)}</strong> to nominate an eligible Chancellor Candidate on their phone…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  } else if (view.phase === 'VOTING') {
    if (view.votingMode === 'VERBAL') {
      const canResolve = iAmPres || isHostDevice;
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Round ${view.round} · Verbal Table Vote</div>
          <h2 class="phase-heading">${esc(pres?.name)} + ${esc(chan?.name)}</h2>
          <p class="phase-desc">Vote around the table now! ${canResolve ? 'Record the table outcome below:' : `Waiting for ${esc(pres?.name)} or Host to record vote…`}</p>
          ${
            canResolve
              ? `
            <div class="ballot-pair">
              <button type="button" class="ballot-card ballot-ja" data-action="multi-verbal-vote" data-passed="true">
                <span class="ballot-word">JA!</span><span class="ballot-sub">Elected</span>
              </button>
              <button type="button" class="ballot-card ballot-nein" data-action="multi-verbal-vote" data-passed="false">
                <span class="ballot-word">NEIN!</span><span class="ballot-sub">Failed</span>
              </button>
            </div>
          `
              : ''
          }
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    } else {
      const aliveTotal = view.players.filter((p) => p.alive).length;
      const votedTotal = view.players.filter((p) => p.alive && p.hasVoted).length;
      const myVote = mySecret?.myVote;
      const canVote = mySecret && mySecret.alive;

      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Round ${view.round} · Secret Ballot (${votedTotal}/${aliveTotal} Cast)</div>
          <h2 class="phase-heading">${esc(pres?.name)} + ${esc(chan?.name)}</h2>
          <p class="phase-desc">
            ${
              canVote
                ? 'Cast your ballot! Votes stay hidden until everyone has voted.'
                : 'Living players are casting their JA! / NEIN! ballots…'
            }
          </p>
          ${
            canVote
              ? `
            <div class="ballot-pair">
              <button type="button" class="ballot-card ballot-ja ${myVote === 'JA' ? 'chosen' : ''}" data-action="multi-cast-ballot" data-vote="JA">
                <span class="ballot-word">JA!</span>
                <span class="ballot-sub">${myVote === 'JA' ? 'Locked In ✓' : 'Tap to Vote Yes'}</span>
              </button>
              <button type="button" class="ballot-card ballot-nein ${myVote === 'NEIN' ? 'chosen' : ''}" data-action="multi-cast-ballot" data-vote="NEIN">
                <span class="ballot-word">NEIN!</span>
                <span class="ballot-sub">${myVote === 'NEIN' ? 'Locked In ✓' : 'Tap to Vote No'}</span>
              </button>
            </div>
          `
              : ''
          }
          <div style="margin-top:10px;">
            ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
          </div>
        </div>
      `;
    }
  } else if (view.phase === 'VOTE_REVEAL' && view.lastVoteResult) {
    const vr = view.lastVoteResult;
    const canAdvance = iAmPres || isHostDevice;
    dockHtml = `
      <div class="action-dock" style="border-color:${vr.passed ? 'var(--gold-bright)' : '#ff8784'};">
        <div class="phase-kicker">Simultaneous Ballot Reveal</div>
        <h2 class="phase-heading" style="color:${vr.passed ? 'var(--gold-bright)' : '#ff8784'};">
          ${vr.passed ? `ELECTED (${vr.jaCount} JA – ${vr.neinCount} NEIN)` : `ELECTION FAILED (${vr.jaCount} JA – ${vr.neinCount} NEIN)`}
        </h2>
        <div class="vote-results-grid">
          ${view.players
            .filter((p) => p.alive && vr.votes?.[p.id])
            .map((p) => {
              const v = vr.votes[p.id];
              return `
                <div class="vote-pill-row">
                  <span>${esc(p.name)}</span>
                  <span class="${v === 'JA' ? 'vote-badge-ja' : 'vote-badge-nein'}">${v}!</span>
                </div>
              `;
            })
            .join('')}
        </div>
        ${
          canAdvance
            ? `<button type="button" class="btn btn-gold" data-action="multi-confirm-vote-reveal">
                ${vr.passed ? 'Draw 3 Policies for Legislation →' : 'Continue →'}
               </button>`
            : `<p style="text-align:center;font-size:0.8rem;color:var(--text-muted);margin:0;">Waiting for ${esc(pres?.name)} to continue…</p>`
        }
      </div>
    `;
  } else if (view.phase === 'LEGISLATION_PRESIDENT') {
    if (iAmPres && view.privateHand) {
      const hasSel = app.selectedCardIndex !== null;
      dockHtml = `
        <div class="action-dock" style="border-color:var(--gold-bright);text-align:center;">
          <div class="phase-kicker">Classified · Your Eyes Only</div>
          <h2 class="phase-heading">Presidential Draw</h2>
          <p class="phase-desc">Say NOTHING aloud. Tap <strong>1 policy to DISCARD</strong>; the remaining 2 go to Chancellor <strong>${esc(chan?.name)}</strong>.</p>
          <div class="policy-hand">
            ${view.privateHand.map((p, idx) => renderPolicyTile(p, idx, app.selectedCardIndex === idx, true)).join('')}
          </div>
          <button type="button" class="btn btn-crimson" ${!hasSel ? 'disabled' : ''} data-action="multi-pres-discard">
            ${hasSel ? `Discard & Send 2 Tiles to ${esc(chan?.name)}` : 'Select 1 Tile to Discard'}
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Legislative Session · In Silence</div>
          <h2 class="phase-heading">President ${esc(pres?.name)} Reviewing 3 Tiles</h2>
          <p class="phase-desc">No communication allowed during Legislation! ${esc(pres?.name)} is discarding 1 tile before passing 2 to Chancellor <strong>${esc(chan?.name)}</strong>…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  } else if (view.phase === 'LEGISLATION_CHANCELLOR') {
    if (iAmChan && view.privateHand) {
      const hasSel = app.selectedCardIndex !== null;
      const canVeto = view.vetoUnlocked && !view.vetoRejectedThisTurn;
      dockHtml = `
        <div class="action-dock" style="border-color:var(--liberal-bright);text-align:center;">
          <div class="phase-kicker">Classified · Chancellor’s Agenda</div>
          <h2 class="phase-heading">Enact a Policy</h2>
          <p class="phase-desc">Tap <strong>1 policy to DISCARD</strong>. The remaining policy will be <strong>ENACTED</strong>!</p>
          <div class="policy-hand">
            ${view.privateHand.map((p, idx) => renderPolicyTile(p, idx, app.selectedCardIndex === idx, true)).join('')}
          </div>
          <button type="button" class="btn btn-gold" ${!hasSel ? 'disabled' : ''} data-action="multi-chan-discard">
            ${hasSel ? 'Discard Selected & Enact Remaining' : 'Select 1 Tile to Discard'}
          </button>
          ${
            canVeto
              ? `<button type="button" class="btn btn-outline" style="margin-top:10px;" data-action="multi-propose-veto">
                  Propose Veto to President ${esc(pres?.name)}
                 </button>`
              : view.vetoRejectedThisTurn
                ? `<p style="margin-top:10px;font-size:0.78rem;color:#ff8784;">President rejected Veto — you must enact one of these policies.</p>`
                : ''
          }
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Legislative Session · Step 2</div>
          <h2 class="phase-heading">Chancellor ${esc(chan?.name)} Deliberating</h2>
          <p class="phase-desc">Chancellor <strong>${esc(chan?.name)}</strong> received 2 policies from ${esc(pres?.name)} and is choosing which one to enact…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  } else if (view.phase === 'LEGISLATION_VETO_CONFIRM') {
    if (iAmPres) {
      dockHtml = `
        <div class="action-dock" style="border-color:var(--gold-bright);">
          <div class="phase-kicker">Veto Requested by Chancellor</div>
          <h2 class="phase-heading">Approve Veto?</h2>
          <p class="phase-desc">Chancellor <strong>${esc(chan?.name)}</strong> proposed vetoing both policies (+1 Failed Election Tracker).</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <button type="button" class="btn btn-gold" data-action="multi-respond-veto" data-approve="true">Approve Veto</button>
            <button type="button" class="btn btn-crimson" data-action="multi-respond-veto" data-approve="false">Reject Veto</button>
          </div>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Veto Proposed!</div>
          <h2 class="phase-heading">Awaiting President ${esc(pres?.name)}</h2>
          <p class="phase-desc">Chancellor <strong>${esc(chan?.name)}</strong> proposed a Veto. Waiting for ${esc(pres?.name)} to Approve or Reject…</p>
        </div>
      `;
    }
  } else if (view.phase === 'EXECUTIVE_PEEK') {
    if (iAmPres && view.privatePeek) {
      dockHtml = `
        <div class="action-dock" style="text-align:center;border-color:var(--gold-bright);">
          <div class="phase-kicker">Executive Power · Policy Peek</div>
          <h2 class="phase-heading">Next 3 Policies in Deck</h2>
          <p class="phase-desc">Examine secretly, then tap Done.</p>
          <div class="policy-hand">
            ${view.privatePeek.map((p, idx) => renderPolicyTile(p, idx, false, false)).join('')}
          </div>
          <button type="button" class="btn btn-gold" data-action="multi-complete-peek">
            Done Inspecting Deck
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Executive Action</div>
          <h2 class="phase-heading">${esc(pres?.name)} Peeking at Policy Deck</h2>
          <p class="phase-desc">President <strong>${esc(pres?.name)}</strong> is secretly viewing the top 3 cards of the Policy Deck…</p>
        </div>
      `;
    }
  } else if (view.phase === 'EXECUTIVE_INVESTIGATE') {
    if (iAmPres) {
      const chosen = view.players.find((p) => p.id === app.selectedTargetId);
      dockHtml = `
        <div class="action-dock" style="border-color:var(--gold-bright);">
          <div class="phase-kicker">Executive Power · Investigate Loyalty</div>
          <h2 class="phase-heading">Inspect Party Membership</h2>
          <p class="phase-desc">Select a player to view their Party Membership card privately on your screen.</p>
          ${renderPlayerChips(view, {
            selectableIds: view.eligibleInvestigationIds,
            selectedId: app.selectedTargetId,
            lobbyOnlineMap: onlineMap,
          })}
          <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="multi-investigate">
            ${chosen ? `Inspect ${esc(chosen.name)}` : 'Select a Player'}
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Executive Action</div>
          <h2 class="phase-heading">Loyalty Investigation</h2>
          <p class="phase-desc">President <strong>${esc(pres?.name)}</strong> is choosing a player to investigate…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  } else if (view.phase === 'EXECUTIVE_INVESTIGATE_RESULT') {
    if (iAmPres && view.privateInvestigation) {
      const inv = view.privateInvestigation;
      const isLib = inv.party === 'Liberal';
      dockHtml = `
        <div class="action-dock" style="text-align:center;border-color:var(--gold-bright);">
          <div class="phase-kicker">Classified Investigation Result</div>
          <h2 class="phase-heading">${esc(inv.targetName)}’s Party</h2>
          <div class="role-card-showcase ${isLib ? 'liberal' : 'fascist'}">
            <div class="role-art-lg">${isLib ? ICONS.dove : ICONS.skull}</div>
            <div style="font-family:var(--font-display);font-size:2rem;text-transform:uppercase;">${esc(inv.party)} Party</div>
          </div>
          <button type="button" class="btn btn-gold" data-action="multi-complete-investigate">
            Close Dossier & Continue
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Executive Action</div>
          <h2 class="phase-heading">${esc(pres?.name)} Viewing Party Card</h2>
          <p class="phase-desc">President <strong>${esc(pres?.name)}</strong> is inspecting the selected player’s Party Membership…</p>
        </div>
      `;
    }
  } else if (view.phase === 'EXECUTIVE_SPECIAL_ELECTION') {
    if (iAmPres) {
      const chosen = view.players.find((p) => p.id === app.selectedTargetId);
      dockHtml = `
        <div class="action-dock" style="border-color:var(--gold-bright);">
          <div class="phase-kicker">Executive Power · Special Election</div>
          <h2 class="phase-heading">Appoint Next President</h2>
          <p class="phase-desc">Choose any other living player to become the next Presidential Candidate.</p>
          ${renderPlayerChips(view, {
            selectableIds: view.eligibleOtherAliveIds,
            selectedId: app.selectedTargetId,
            lobbyOnlineMap: onlineMap,
          })}
          <button type="button" class="btn btn-gold" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="multi-special-election">
            ${chosen ? `Appoint ${esc(chosen.name)} as President` : 'Select a Player'}
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock">
          <div class="phase-kicker">Executive Action</div>
          <h2 class="phase-heading">Special Election</h2>
          <p class="phase-desc">President <strong>${esc(pres?.name)}</strong> is choosing the next Presidential Candidate…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  } else if (view.phase === 'EXECUTIVE_EXECUTION') {
    if (iAmPres) {
      const chosen = view.players.find((p) => p.id === app.selectedTargetId);
      dockHtml = `
        <div class="action-dock" style="border-color:var(--fascist-bright);">
          <div class="phase-kicker" style="color:#ff8784;">Executive Power · Execution</div>
          <h2 class="phase-heading">Execute a Player</h2>
          <p class="phase-desc">Choose one player to execute permanently. If they are Secret Hitler, Liberals win immediately!</p>
          ${renderPlayerChips(view, {
            selectableIds: view.eligibleOtherAliveIds,
            selectedId: app.selectedTargetId,
            lobbyOnlineMap: onlineMap,
          })}
          <button type="button" class="btn btn-crimson" style="margin-top:12px;" ${!chosen ? 'disabled' : ''} data-action="multi-execute">
            ${chosen ? `Execute ${esc(chosen.name)} Permanently` : 'Select Target'}
          </button>
        </div>
      `;
    } else {
      dockHtml = `
        <div class="action-dock" style="border-color:var(--fascist-bright);">
          <div class="phase-kicker" style="color:#ff8784;">Executive Action</div>
          <h2 class="phase-heading">Presidential Execution</h2>
          <p class="phase-desc">President <strong>${esc(pres?.name)}</strong> must choose a player to execute…</p>
          ${renderPlayerChips(view, { lobbyOnlineMap: onlineMap })}
        </div>
      `;
    }
  }

  return `
    ${renderTopBar()}
    ${reconnectingBanner}
    ${secretPocketHtml}
    ${
      view.lastBanner
        ? `
      <div class="event-banner ${esc(view.lastBanner.tone)}">
        <div>
          <strong>${esc(view.lastBanner.title)}</strong>
          <span>${esc(view.lastBanner.subtitle)}</span>
        </div>
      </div>
    `
        : ''
    }
    ${renderTracksAndBoard(view)}
    ${dockHtml}
    ${renderPublicLogBox(view.publicLog)}
  `;
}

function renderPublicLogBox(logs) {
  if (!logs || logs.length === 0) return '';
  return `
    <div class="log-box">
      <div class="field-label" style="margin-bottom:6px;">Dossier Activity Log</div>
      <div class="log-list">
        ${logs
          .slice(0, 12)
          .map((item) => `<div><span style="color:var(--gold);font-family:var(--font-mono);">R${item.round}</span> · ${esc(item.message)}</div>`)
          .join('')}
      </div>
    </div>
  `;
}

// ============================================================================
// MODALS (Rules Reference, Slot Inspector, Exit Confirm, Host Room Tools)
// ============================================================================

function renderModal() {
  if (!app.modal) return '';

  if (app.modal.type === 'SLOT_INFO') {
    const slotNum = app.modal.slot;
    const count =
      app.gameState?.playerCount ||
      app.clientSync?.view?.playerCount ||
      app.setupCount ||
      5;
    const cfg = BOARD_CONFIG[count];
    const powerKey = cfg.powers[slotNum - 1];
    const meta = powerKey ? POWER_META[powerKey] : null;

    return `
      <div class="modal-backdrop" data-action="close-modal-bg">
        <div class="modal-sheet">
          <div class="phase-kicker">Fascist Track · Slot #${slotNum} (${cfg.boardLabel})</div>
          <h3 class="phase-heading">${meta ? esc(meta.title) : 'No Executive Power'}</h3>
          <p class="phase-desc">
            ${meta ? esc(meta.description) : 'Enacting a Fascist policy on this space grants no special Presidential action.'}
          </p>
          ${
            slotNum >= 3 && slotNum <= 5
              ? `<div class="event-banner fascist" style="margin-bottom:12px;">
                  <div><strong>Hitler Election Danger Zone</strong><span>Once 3 or more Fascist Policies are on the board, electing Secret Hitler as Chancellor immediately wins the game for the Fascists!</span></div>
                 </div>`
              : ''
          }
          ${
            slotNum === 5
              ? `<div class="event-banner" style="margin-bottom:12px;">
                  <div><strong>Veto Power Permanently Unlocked</strong><span>Starting after the 5th Fascist policy, the Chancellor and President may mutually agree to discard both drawn policies (+1 Failed Election).</span></div>
                 </div>`
              : ''
          }
          <button type="button" class="btn btn-gold" data-action="close-modal">Got It</button>
        </div>
      </div>
    `;
  }

  if (app.modal.type === 'RULES') {
    return `
      <div class="modal-backdrop" data-action="close-modal-bg">
        <div class="modal-sheet">
          <div class="phase-kicker">Field Manual</div>
          <h3 class="phase-heading">Secret Hitler Quick Rules</h3>
          <div style="font-size:0.84rem;color:var(--text-secondary);line-height:1.5;display:flex;flex-direction:column;gap:10px;margin-bottom:16px;">
            <div>
              <strong style="color:var(--liberal-bright);">Liberals Win If:</strong>
              5 Liberal Policies are enacted, OR Secret Hitler is executed.
            </div>
            <div>
              <strong style="color:#ff807d;">Fascists Win If:</strong>
              6 Fascist Policies are enacted, OR Secret Hitler is elected Chancellor when 3+ Fascist Policies are already on the board.
            </div>
            <div>
              <strong style="color:var(--gold-bright);">Term Limits:</strong>
              The last <em>elected</em> Chancellor cannot be nominated as Chancellor. When 6+ players are alive, the last <em>elected</em> President is also ineligible for Chancellor (with 5 players alive, the last President <em>may</em> be nominated Chancellor).
            </div>
            <div>
              <strong style="color:var(--gold-bright);">Elections & Chaos:</strong>
              Strict majority of <strong>JA!</strong> is required; ties fail! After 3 failed elections in a row, the top card of the Policy Deck is automatically enacted (any executive power on that space is ignored, and all term limits reset).
            </div>
            <div>
              <strong style="color:var(--gold-bright);">Legislation Silence:</strong>
              President draws 3 tiles, discards 1 in silence, and passes 2 to the Chancellor, who discards 1 and enacts 1. Afterward, both are free to tell the truth—or lie—about what they saw!
            </div>
          </div>
          <button type="button" class="btn btn-gold" data-action="close-modal">Close Manual</button>
        </div>
      </div>
    `;
  }

  if (app.modal.type === 'CONFIRM_EXIT') {
    return `
      <div class="modal-backdrop" data-action="close-modal-bg">
        <div class="modal-sheet" style="text-align:center;">
          <h3 class="phase-heading">Leave Current Game?</h3>
          <p class="phase-desc">Return to the Home screen? (Pass & Play and Host rooms can also be resumed or reset.)</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <button type="button" class="btn btn-crimson" data-action="confirm-exit-clear">End & Discard</button>
            <button type="button" class="btn btn-outline" data-action="confirm-exit-keep">Home (Keep Save)</button>
          </div>
          <button type="button" class="btn btn-subtle" style="margin-top:8px;" data-action="close-modal">Cancel</button>
        </div>
      </div>
    `;
  }

  if (app.modal.type === 'HOST_TOOLS') {
    const joinUrl = `${window.location.origin}${window.location.pathname}?room=${app.roomCode}`;
    const qrSvg = app.roomCode ? renderQrSvg(joinUrl) : '';
    const gs = app.gameState;
    const unvotedOffline =
      gs?.phase === 'VOTING' && gs.votingMode === 'BALLOT'
        ? gs.players.filter((p) => p.alive && !gs.votes[p.id])
        : [];

    return `
      <div class="modal-backdrop" data-action="close-modal-bg">
        <div class="modal-sheet" style="text-align:center;">
          <div class="phase-kicker" data-action="secret-dev-tap" style="cursor:pointer;user-select:none;">Host Room Controls</div>
          <div class="room-code-banner" style="font-size:1.9rem;">${esc(app.roomCode)}</div>
          <div class="qr-frame" style="width:168px;height:168px;">${qrSvg}</div>
          <p style="font-size:0.78rem;color:var(--text-secondary);margin:0 0 12px;">
            Disconnected players can scan again anytime to automatically reclaim their seat & role.
          </p>

          ${
            app.devUnlocked && gs
              ? `
            <div class="dist-box" style="text-align:left;border-color:var(--gold);">
              <div class="field-label">⚡ Dev Power Sandbox (Makes Host President)</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
                <button type="button" class="btn btn-subtle" style="min-height:36px;font-size:0.76rem;padding:4px 8px;" data-action="dev-trigger-power" data-power="PEEK">Policy Peek</button>
                <button type="button" class="btn btn-subtle" style="min-height:36px;font-size:0.76rem;padding:4px 8px;" data-action="dev-trigger-power" data-power="INVESTIGATE">Investigate</button>
                <button type="button" class="btn btn-subtle" style="min-height:36px;font-size:0.76rem;padding:4px 8px;" data-action="dev-trigger-power" data-power="SPECIAL_ELECTION">Special Election</button>
                <button type="button" class="btn btn-subtle" style="min-height:36px;font-size:0.76rem;padding:4px 8px;" data-action="dev-trigger-power" data-power="EXECUTION">Execution</button>
                <button type="button" class="btn btn-subtle" style="grid-column:1 / -1;min-height:36px;font-size:0.76rem;padding:4px 8px;" data-action="dev-trigger-power" data-power="VETO_TEST">Set 5 Fascist + Start Legislation (Veto Test)</button>
              </div>
            </div>
          `
              : ''
          }

          ${
            unvotedOffline.length > 0
              ? `
            <div class="dist-box" style="text-align:left;">
              <div class="field-label">Dead Battery / Proxy Ballot</div>
              ${unvotedOffline
                .map(
                  (p) => `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
                  <span>${esc(p.name)}</span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="vote-badge-ja" data-action="host-proxy-vote" data-voter="${esc(p.id)}" data-vote="JA">JA</button>
                    <button type="button" class="vote-badge-nein" data-action="host-proxy-vote" data-voter="${esc(p.id)}" data-vote="NEIN">NEIN</button>
                  </div>
                </div>
              `
                )
                .join('')}
            </div>
          `
              : ''
          }

          <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px;">
            ${
              gs
                ? `<button type="button" class="btn btn-outline" data-action="host-rematch">New Game (Same Room)</button>`
                : ''
            }
            <button type="button" class="btn btn-crimson" data-action="confirm-exit-clear">Close Room & Exit</button>
            <button type="button" class="btn btn-subtle" data-action="close-modal">Back to Game</button>
          </div>
        </div>
      </div>
    `;
  }

  return '';
}

// ============================================================================
// MASTER RENDER & DELEGATED EVENT DISPATCHER
// ============================================================================

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  let content = '';
  switch (app.screen) {
    case 'HOME':
      content = renderHomeScreen();
      break;
    case 'PASS_SETUP':
      content = renderPassSetupScreen();
      break;
    case 'PASS_GAME':
      content = renderPassGameScreen();
      break;
    case 'HOST_SETUP':
      content = renderHostSetupScreen();
      break;
    case 'HOST_LOBBY':
      content = renderHostLobbyScreen();
      break;
    case 'HOST_GAME': {
      const hostId = app.hostPlays ? 'host_' + getOrCreateClientToken() : null;
      const view = buildPlayerView(app.gameState, hostId);
      content = renderMultiPhoneGameView(view, app.lobbyPlayers, true);
      break;
    }
    case 'CLIENT_JOIN':
      content = renderClientJoinScreen();
      break;
    case 'CLIENT_LOBBY':
      content = renderClientLobbyScreen();
      break;
    case 'CLIENT_GAME': {
      if (!app.clientSync?.view) {
        content = renderClientJoinScreen();
      } else {
        content = renderMultiPhoneGameView(app.clientSync.view, app.clientSync.lobbyPlayers, false);
      }
      break;
    }
    default:
      content = renderHomeScreen();
  }

  root.innerHTML =
    content +
    renderModal() +
    (app.toast ? `<div class="toast-banner">${esc(app.toast)}</div>` : '');
}

function sendParticipantAction(action, payload = {}) {
  if (app.screen === 'HOST_GAME') {
    const hostId = app.hostPlays ? 'host_' + getOrCreateClientToken() : null;
    handleAuthoritativeAction(hostId, action, payload, !app.hostPlays);
  } else if (app.screen === 'CLIENT_GAME') {
    app.clientNetwork?.sendAction(action, payload);
  }
}

function attachGlobalListeners() {
  const root = document.getElementById('app');

  // Input syncing without full re-render stealing cursor focus
  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t.classList.contains('setup-name-input')) {
      const idx = Number(t.dataset.idx);
      app.setupNames[idx] = t.value;
      saveJson(STORAGE_KEYS.SAVED_ROSTER, app.setupNames);
    } else if (t.id === 'host-name-in') {
      app.hostName = t.value;
    } else if (t.id === 'join-code-in') {
      app.joinCode = t.value.toUpperCase();
    } else if (t.id === 'join-name-in') {
      app.clientName = t.value;
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target.id === 'join-code-in' || e.target.id === 'join-name-in')) {
      joinClientRoom();
    }
  });

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;

    if (action === 'close-modal-bg' && e.target !== btn) return;

    switch (action) {
      case 'toggle-sound':
        toggleSound();
        render();
        break;

      case 'toggle-wake': {
        const on = await toggleWakeLock(() => render());
        showToast(on ? 'Screen will stay awake' : 'Screen sleep unlocked');
        render();
        break;
      }

      case 'open-rules':
        playSfx('tap');
        app.modal = { type: 'RULES' };
        render();
        break;

      case 'open-host-tools':
        playSfx('tap');
        app.modal = { type: 'HOST_TOOLS' };
        render();
        break;

      case 'inspect-slot':
        playSfx('tap');
        app.modal = { type: 'SLOT_INFO', slot: Number(btn.dataset.slot) };
        render();
        break;

      case 'close-modal':
      case 'close-modal-bg':
        app.modal = null;
        render();
        break;

      case 'nav-home-prompt':
        if (app.screen === 'HOME') return;
        if (app.screen === 'PASS_SETUP' || app.screen === 'HOST_SETUP' || app.screen === 'CLIENT_JOIN') {
          app.screen = 'HOME';
          render();
          return;
        }
        app.modal = { type: 'CONFIRM_EXIT' };
        render();
        break;

      case 'confirm-exit-keep':
        app.modal = null;
        app.hostNetwork?.destroy();
        app.hostNetwork = null;
        app.clientNetwork?.destroy();
        app.clientNetwork = null;
        app.screen = 'HOME';
        render();
        break;

      case 'confirm-exit-clear':
        app.modal = null;
        if (app.screen === 'PASS_GAME') {
          saveJson(STORAGE_KEYS.PASS_PLAY_GAME, null);
          app.gameState = null;
        }
        if (app.screen === 'HOST_GAME' || app.screen === 'HOST_LOBBY') {
          saveJson(STORAGE_KEYS.HOST_SESSION, null);
          app.hostNetwork?.destroy();
          app.hostNetwork = null;
          app.gameState = null;
        }
        if (app.screen === 'CLIENT_GAME' || app.screen === 'CLIENT_LOBBY') {
          app.clientNetwork?.destroy();
          app.clientNetwork = null;
          app.clientSync = null;
          window.history.replaceState({}, '', window.location.origin + window.location.pathname);
        }
        app.screen = 'HOME';
        render();
        break;

      // --- Home Actions ---
      case 'go-pass-setup':
        playSfx('tap');
        app.screen = 'PASS_SETUP';
        render();
        break;

      case 'resume-pass': {
        const saved = loadJson(STORAGE_KEYS.PASS_PLAY_GAME);
        if (saved?.gameState) {
          app.gameState = saved.gameState;
          app.passSealed = saved.passSealed !== false;
          app.screen = 'PASS_GAME';
          playSfx('tap');
          render();
        }
        break;
      }

      case 'go-host-setup':
        playSfx('tap');
        app.screen = 'HOST_SETUP';
        render();
        break;

      case 'resume-host': {
        const saved = loadJson(STORAGE_KEYS.HOST_SESSION);
        if (saved?.roomCode) {
          await startHostSession({ resumeData: saved });
        }
        break;
      }

      case 'go-client-join':
        playSfx('tap');
        app.clientError = null;
        app.screen = 'CLIENT_JOIN';
        render();
        break;

      // --- Pass & Play Setup ---
      case 'set-count':
        playSfx('tap');
        app.setupCount = Number(btn.dataset.count);
        render();
        break;

      case 'shuffle-setup-names': {
        playSfx('card');
        const activeSlice = shuffleArray(app.setupNames.slice(0, app.setupCount));
        for (let i = 0; i < app.setupCount; i++) {
          app.setupNames[i] = activeSlice[i];
        }
        saveJson(STORAGE_KEYS.SAVED_ROSTER, app.setupNames);
        render();
        break;
      }

      case 'start-pass-game': {
        const roster = Array.from({ length: app.setupCount }, (_, idx) => ({
          id: `seat_${idx + 1}`,
          name: (app.setupNames[idx] || '').trim() || `Player ${idx + 1}`,
        }));
        saveJson(STORAGE_KEYS.SAVED_ROSTER, app.setupNames);
        app.gameState = createGame(roster, { mode: 'PASS_AND_PLAY', votingMode: 'VERBAL' });
        app.passSealed = true;
        app.selectedTargetId = null;
        app.selectedCardIndex = null;
        app.screen = 'PASS_GAME';
        playSfx('stamp');
        persistPassPlay();
        render();
        break;
      }

      case 'pass-rematch': {
        if (!app.gameState) break;
        const roster = app.gameState.players.map((p) => ({ id: p.id, name: p.name }));
        app.gameState = createGame(roster, { mode: 'PASS_AND_PLAY', votingMode: 'VERBAL' });
        app.passSealed = true;
        app.selectedTargetId = null;
        app.selectedCardIndex = null;
        playSfx('stamp');
        persistPassPlay();
        render();
        break;
      }

      // --- Pass & Play Runtime ---
      case 'unseal-pass':
        haptic(15);
        playSfx('card');
        app.passSealed = false;
        app.selectedCardIndex = null;
        persistPassPlay();
        render();
        break;

      case 'next-pass-reveal':
        haptic(15);
        playSfx('tap');
        advancePassPlayRoleReveal(app.gameState);
        app.passSealed = true;
        persistPassPlay();
        render();
        break;

      case 'pick-target':
        playSfx('tap');
        app.selectedTargetId = app.selectedTargetId === btn.dataset.id ? null : btn.dataset.id;
        render();
        break;

      case 'select-card': {
        playSfx('card');
        const idx = Number(btn.dataset.index);
        app.selectedCardIndex = app.selectedCardIndex === idx ? null : idx;
        render();
        break;
      }

      case 'pass-confirm-nominate':
        if (!app.selectedTargetId) break;
        nominateChancellor(app.gameState, app.selectedTargetId);
        app.selectedTargetId = null;
        playSfx('tap');
        persistPassPlay();
        render();
        break;

      case 'pass-undo-nomination':
        app.gameState.chancellorCandidateId = null;
        app.gameState.phase = 'NOMINATION';
        persistPassPlay();
        render();
        break;

      case 'pass-vote-result': {
        const passed = btn.dataset.passed === 'true';
        resolveVerbalVote(app.gameState, passed);
        app.passSealed = true;
        app.selectedCardIndex = null;
        playSfx('stamp');
        persistPassPlay();
        render();
        break;
      }

      case 'pass-pres-discard':
        if (app.selectedCardIndex === null) break;
        presidentDiscardPolicy(app.gameState, app.selectedCardIndex);
        app.selectedCardIndex = null;
        app.passSealed = true;
        playSfx('card');
        persistPassPlay();
        render();
        break;

      case 'pass-chan-discard': {
        if (app.selectedCardIndex === null) break;
        const prevLib = app.gameState.policies.liberal;
        chancellorDiscardPolicy(app.gameState, app.selectedCardIndex);
        app.selectedCardIndex = null;
        app.passSealed = true;
        playSfx(app.gameState.policies.liberal > prevLib ? 'liberal' : 'fascist');
        persistPassPlay();
        render();
        break;
      }

      case 'pass-propose-veto':
        chancellorProposeVeto(app.gameState);
        app.selectedCardIndex = null;
        app.passSealed = true;
        playSfx('stamp');
        persistPassPlay();
        render();
        break;

      case 'pass-respond-veto':
        presidentRespondVeto(app.gameState, btn.dataset.approve === 'true');
        app.passSealed = false; // If rejected, pass back to Chancellor with seal!
        if (app.gameState.phase === 'LEGISLATION_CHANCELLOR') app.passSealed = true;
        playSfx('stamp');
        persistPassPlay();
        render();
        break;

      case 'pass-complete-peek':
        completePolicyPeek(app.gameState);
        app.passSealed = true;
        playSfx('tap');
        persistPassPlay();
        render();
        break;

      case 'pass-confirm-investigate':
        if (!app.selectedTargetId) break;
        investigatePlayer(app.gameState, app.selectedTargetId);
        app.selectedTargetId = null;
        app.passSealed = true;
        playSfx('card');
        persistPassPlay();
        render();
        break;

      case 'pass-complete-investigate':
        completeInvestigation(app.gameState);
        app.passSealed = true;
        playSfx('tap');
        persistPassPlay();
        render();
        break;

      case 'pass-confirm-special':
        if (!app.selectedTargetId) break;
        selectSpecialPresident(app.gameState, app.selectedTargetId);
        app.selectedTargetId = null;
        playSfx('stamp');
        persistPassPlay();
        render();
        break;

      case 'pass-confirm-execute':
        if (!app.selectedTargetId) break;
        executePlayer(app.gameState, app.selectedTargetId);
        app.selectedTargetId = null;
        playSfx('fascist');
        persistPassPlay();
        render();
        break;

      // --- Multi-Phone Host Setup & Lobby ---
      case 'set-host-plays':
        app.hostPlays = btn.dataset.val === 'true';
        playSfx('tap');
        render();
        break;

      case 'set-voting-mode':
        app.hostVotingMode = btn.dataset.val;
        playSfx('tap');
        render();
        break;

      case 'launch-host-room':
        if (app.hostPlays && !app.hostName.trim()) {
          showToast('Enter your name to play as Host');
          return;
        }
        saveJson(STORAGE_KEYS.PLAYER_NAME, app.hostName.trim());
        playSfx('stamp');
        await startHostSession();
        break;

      case 'share-room-link': {
        const url = `${window.location.origin}${window.location.pathname}?room=${app.roomCode}`;
        if (navigator.share) {
          try {
            await navigator.share({
              title: `Secret Hitler — Room ${app.roomCode}`,
              text: `Join our Secret Hitler table (Code: ${app.roomCode})`,
              url,
            });
            return;
          } catch {}
        }
        try {
          await navigator.clipboard.writeText(url);
          showToast(`Invite link copied (${app.roomCode})`);
        } catch {
          showToast(url);
        }
        break;
      }

      case 'shuffle-lobby':
        app.lobbyPlayers = shuffleArray(app.lobbyPlayers);
        playSfx('card');
        persistHostSession();
        app.hostNetwork?.broadcastSync();
        render();
        break;

      case 'kick-lobby': {
        const kickId = btn.dataset.id;
        app.hostNetwork?.kickPlayer(kickId);
        app.lobbyPlayers = app.lobbyPlayers.filter((p) => p.id !== kickId);
        persistHostSession();
        app.hostNetwork?.broadcastSync();
        render();
        break;
      }

      case 'start-multi-game': {
        if (app.lobbyPlayers.length < 5 || app.lobbyPlayers.length > 10) break;
        const roster = app.lobbyPlayers.map((p) => ({ id: p.id, name: p.name }));
        app.gameState = createGame(roster, {
          mode: 'MULTI_PHONE',
          votingMode: app.hostVotingMode,
        });
        app.secretDrawerOpen = false;
        app.selectedTargetId = null;
        app.selectedCardIndex = null;
        app.screen = 'HOST_GAME';
        playSfx('stamp');
        persistHostSession();
        app.hostNetwork?.broadcastSync();
        render();
        break;
      }

      case 'host-rematch': {
        if (app.lobbyPlayers.length < 5) break;
        app.modal = null;
        const roster = app.lobbyPlayers.map((p) => ({ id: p.id, name: p.name }));
        app.gameState = createGame(roster, {
          mode: 'MULTI_PHONE',
          votingMode: app.hostVotingMode,
        });
        app.secretDrawerOpen = false;
        app.selectedTargetId = null;
        app.selectedCardIndex = null;
        playSfx('stamp');
        persistHostSession();
        app.hostNetwork?.broadcastSync();
        render();
        break;
      }

      case 'host-force-reveal':
        handleAuthoritativeAction(null, 'FORCE_FINISH_REVEAL', {}, true);
        break;

      case 'host-proxy-vote':
        handleAuthoritativeAction(
          null,
          'CAST_BALLOT',
          { voterId: btn.dataset.voter, vote: btn.dataset.vote },
          true
        );
        break;

      case 'secret-dev-tap':
        app.devTapCount = (app.devTapCount || 0) + 1;
        if (app.devTapCount >= 5 && !app.devUnlocked) {
          app.devUnlocked = true;
          playSfx('stamp');
          showToast('Developer Power Sandbox Unlocked');
          render();
        }
        break;

      case 'dev-trigger-power': {
        const gs = app.gameState;
        if (!gs) break;
        const hostId = app.hostPlays ? 'host_' + getOrCreateClientToken() : gs.players[0].id;
        const hostIdx = gs.players.findIndex((p) => p.id === hostId);
        if (hostIdx >= 0) {
          gs.rotationIndex = hostIdx;
          gs.presidentId = hostId;
        }
        const pwr = btn.dataset.power;
        app.selectedTargetId = null;
        app.selectedCardIndex = null;

        if (pwr === 'PEEK') {
          gs.pendingPower = 'PEEK';
          gs.peekCards = gs.deck.slice(-3).reverse();
          gs.phase = 'EXECUTIVE_PEEK';
        } else if (pwr === 'INVESTIGATE') {
          gs.players.forEach((p) => { p.wasInvestigated = false; });
          gs.pendingPower = 'INVESTIGATE';
          gs.phase = 'EXECUTIVE_INVESTIGATE';
        } else if (pwr === 'SPECIAL_ELECTION') {
          gs.pendingPower = 'SPECIAL_ELECTION';
          gs.phase = 'EXECUTIVE_SPECIAL_ELECTION';
        } else if (pwr === 'EXECUTION') {
          gs.pendingPower = 'EXECUTION';
          gs.phase = 'EXECUTIVE_EXECUTION';
        } else if (pwr === 'VETO_TEST') {
          gs.policies.fascist = 5;
          const otherAlive = gs.players.find((p) => p.alive && p.id !== gs.presidentId);
          gs.chancellorId = otherAlive ? otherAlive.id : gs.players[1].id;
          gs.drawnPolicies = ['Fascist', 'Fascist', 'Liberal'];
          gs.vetoRejectedThisTurn = false;
          gs.phase = 'LEGISLATION_PRESIDENT';
        }

        app.modal = null;
        playSfx('stamp');
        persistHostSession();
        app.hostNetwork?.broadcastSync();
        render();
        break;
      }

      // --- Multi-Phone Client & Shared Actions ---
      case 'submit-join-room':
        await joinClientRoom();
        break;

      case 'toggle-secret-drawer':
        haptic(10);
        app.secretDrawerOpen = !app.secretDrawerOpen;
        render();
        break;

      case 'multi-ack-role':
        haptic(15);
        playSfx('tap');
        sendParticipantAction('ACK_ROLE');
        break;

      case 'multi-nominate':
        if (!app.selectedTargetId) break;
        sendParticipantAction('NOMINATE', { targetId: app.selectedTargetId });
        app.selectedTargetId = null;
        break;

      case 'multi-cast-ballot':
        haptic(15);
        playSfx('tap');
        sendParticipantAction('CAST_BALLOT', { vote: btn.dataset.vote });
        break;

      case 'multi-verbal-vote':
        sendParticipantAction('RESOLVE_VERBAL_VOTE', { passed: btn.dataset.passed === 'true' });
        break;

      case 'multi-confirm-vote-reveal':
        sendParticipantAction('CONFIRM_VOTE_REVEAL');
        break;

      case 'multi-pres-discard':
        if (app.selectedCardIndex === null) break;
        sendParticipantAction('PRESIDENT_DISCARD', { index: app.selectedCardIndex });
        app.selectedCardIndex = null;
        break;

      case 'multi-chan-discard':
        if (app.selectedCardIndex === null) break;
        sendParticipantAction('CHANCELLOR_DISCARD', { index: app.selectedCardIndex });
        app.selectedCardIndex = null;
        break;

      case 'multi-propose-veto':
        sendParticipantAction('PROPOSE_VETO');
        break;

      case 'multi-respond-veto':
        sendParticipantAction('RESPOND_VETO', { approve: btn.dataset.approve === 'true' });
        break;

      case 'multi-complete-peek':
        sendParticipantAction('COMPLETE_PEEK');
        break;

      case 'multi-investigate':
        if (!app.selectedTargetId) break;
        sendParticipantAction('INVESTIGATE', { targetId: app.selectedTargetId });
        app.selectedTargetId = null;
        break;

      case 'multi-complete-investigate':
        sendParticipantAction('COMPLETE_INVESTIGATE');
        break;

      case 'multi-special-election':
        if (!app.selectedTargetId) break;
        sendParticipantAction('SPECIAL_ELECTION', { targetId: app.selectedTargetId });
        app.selectedTargetId = null;
        break;

      case 'multi-execute':
        if (!app.selectedTargetId) break;
        sendParticipantAction('EXECUTE', { targetId: app.selectedTargetId });
        app.selectedTargetId = null;
        break;
    }
  });
}

// --- Bootstrapping ---
function boot() {
  initAutoWakeLock(() => render());

  // Check if user scanned a QR code (`?room=ABCD`)
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom && /^[A-Za-z0-9]{4}$/.test(urlRoom.trim())) {
    const code = urlRoom.trim().toUpperCase();
    const savedHost = loadJson(STORAGE_KEYS.HOST_SESSION);
    // If this device isn't the Host of that exact room, open Join screen pre-filled!
    if (!savedHost || savedHost.roomCode !== code) {
      app.joinCode = code;
      app.screen = 'CLIENT_JOIN';
    }
  }

  attachGlobalListeners();
  render();
}

window.addEventListener('DOMContentLoaded', boot);
