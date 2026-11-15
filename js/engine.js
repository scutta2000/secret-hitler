// Pure, Deterministic Secret Hitler Game Engine
// Supports both Single-Phone Pass & Play and Multi-Phone P2P Rooms (with sanitized per-player views)

import { BOARD_CONFIG, POWER_META } from './constants.js';

/** Crypto-safe random integer in [0, max) */
function randomInt(max) {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] % max;
  }
  return Math.floor(Math.random() * max);
}

/** Fisher-Yates shuffle returning a new array */
export function shuffleArray(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Build standard 17-card Policy Deck (6 Liberal, 11 Fascist) */
export function createPolicyDeck() {
  const deck = [
    ...Array(6).fill('Liberal'),
    ...Array(11).fill('Fascist'),
  ];
  return shuffleArray(deck);
}

/** Reshuffle discard into deck if fewer than `minCards` remain (official rule: < 3) */
function ensureDeckMinimum(state, minCards = 3) {
  if (state.deck.length < minCards && state.discard.length > 0) {
    state.deck = shuffleArray([...state.deck, ...state.discard]);
    state.discard = [];
    addPublicLog(state, `Policy deck reshuffled (${state.deck.length} tiles).`, 'neutral');
  }
}

function drawCards(state, count) {
  ensureDeckMinimum(state, count);
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (state.deck.length === 0 && state.discard.length > 0) {
      ensureDeckMinimum(state, 1);
    }
    const card = state.deck.pop();
    if (card) drawn.push(card);
  }
  return drawn;
}

function addPublicLog(state, message, tone = 'neutral') {
  state.publicLog.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    round: state.round,
    message,
    tone,
  });
  if (state.publicLog.length > 40) {
    state.publicLog.length = 40;
  }
}

/**
 * Create a new game state from a list of players.
 * @param {Array<{id: string, name: string}>} roster - 5 to 10 players in seating order
 * @param {Object} options - { mode: 'PASS_AND_PLAY' | 'MULTI_PHONE', votingMode: 'VERBAL' | 'BALLOT' }
 */
export function createGame(roster, options = {}) {
  const playerCount = roster.length;
  const config = BOARD_CONFIG[playerCount];
  if (!config) {
    throw new Error(`Invalid player count: ${playerCount}. Secret Hitler requires 5–10 players.`);
  }

  const mode = options.mode || 'PASS_AND_PLAY';
  const votingMode = options.votingMode || (mode === 'MULTI_PHONE' ? 'BALLOT' : 'VERBAL');

  // Build and shuffle roles
  const rolesPool = shuffleArray([
    ...Array(config.liberals).fill('Liberal'),
    ...Array(config.fascists).fill('Fascist'),
    'Hitler',
  ]);

  const players = roster.map((entry, idx) => {
    const role = rolesPool[idx];
    return {
      id: entry.id,
      seat: idx + 1,
      name: entry.name.trim() || `Player ${idx + 1}`,
      role,
      party: role === 'Liberal' ? 'Liberal' : 'Fascist',
      alive: true,
      wasInvestigated: false,
      investigatedBy: null,
      confirmedNotHitler: false,
      acknowledgedRole: false,
    };
  });

  // Randomize initial Presidential Candidate
  const initialRotationIndex = randomInt(playerCount);

  const state = {
    version: 2,
    mode,
    votingMode,
    playerCount,
    round: 1,
    phase: 'ROLE_REVEAL',
    revealIndex: 0, // Used in PASS_AND_PLAY role reveal

    players,
    rotationIndex: initialRotationIndex,
    specialReturnIndex: null,
    specialElectionActive: false,

    presidentId: players[initialRotationIndex].id,
    chancellorCandidateId: null,
    chancellorId: null,

    lastElectedPresidentId: null,
    lastElectedChancellorId: null,

    votes: {}, // { [playerId]: 'JA' | 'NEIN' }
    lastVoteResult: null, // { round, presidentId, chancellorCandidateId, passed, jaCount, neinCount, votes }

    policies: {
      liberal: 0,
      fascist: 0,
    },
    electionTracker: 0,

    deck: createPolicyDeck(),
    discard: [],
    drawnPolicies: [],
    vetoRejectedThisTurn: false,

    pendingPower: null,
    peekCards: [],
    investigationResult: null, // { targetId, targetName, party }
    lastBanner: null, // { title, subtitle, tone }

    currentSessionLog: null,
    secretLog: [], // Declassified ONLY when phase === 'GAME_OVER'
    publicLog: [],

    winner: null, // 'Liberal' | 'Fascist'
    winReason: null,
  };

  addPublicLog(
    state,
    `Dossiers sealed for ${playerCount} players. ${players[initialRotationIndex].name} is the first Presidential Candidate.`,
    'gold'
  );

  return state;
}

export function getPlayerById(state, id) {
  return state.players.find((p) => p.id === id) || null;
}

export function getAlivePlayers(state) {
  return state.players.filter((p) => p.alive);
}

/**
 * Compute secret knowledge for a given player according to official rules:
 * - Liberals know nothing.
 * - 5–6 players: Fascist and Hitler know each other.
 * - 7–10 players: Fascists know other Fascists and know who Hitler is; Hitler knows nobody.
 */
export function getSecretKnowledge(state, playerId) {
  const me = getPlayerById(state, playerId);
  if (!me) return { fellowFascists: [], hitler: null, hitlerBlind: false };

  const config = BOARD_CONFIG[state.playerCount];
  const hitlerPlayer = state.players.find((p) => p.role === 'Hitler');
  const fascists = state.players.filter((p) => p.role === 'Fascist' && p.id !== me.id);

  if (me.role === 'Liberal') {
    return { fellowFascists: [], hitler: null, hitlerBlind: false };
  }

  if (me.role === 'Fascist') {
    return {
      fellowFascists: fascists.map((p) => ({ id: p.id, name: p.name, seat: p.seat })),
      hitler: hitlerPlayer ? { id: hitlerPlayer.id, name: hitlerPlayer.name, seat: hitlerPlayer.seat } : null,
      hitlerBlind: false,
    };
  }

  // me.role === 'Hitler'
  if (config.hitlerKnowsFascists) {
    return {
      fellowFascists: fascists.map((p) => ({ id: p.id, name: p.name, seat: p.seat })),
      hitler: null,
      hitlerBlind: false,
    };
  }

  return {
    fellowFascists: [],
    hitler: null,
    hitlerBlind: true,
  };
}

/**
 * Compute eligible Chancellor Candidates according to official Term Limits:
 * - Living players excluding current Presidential Candidate
 * - Last elected Chancellor is ALWAYS term-limited
 * - Last elected President is ALSO term-limited ONLY when 6+ players are currently alive
 */
export function getEligibleChancellorIds(state) {
  const alive = getAlivePlayers(state);
  const restrictLastPresident = alive.length >= 6;

  return alive
    .filter((p) => {
      if (p.id === state.presidentId) return false;
      if (p.id === state.lastElectedChancellorId) return false;
      if (restrictLastPresident && p.id === state.lastElectedPresidentId) return false;
      return true;
    })
    .map((p) => p.id);
}

/** Get eligible targets for Investigate Loyalty */
export function getEligibleInvestigationIds(state) {
  return getAlivePlayers(state)
    .filter((p) => p.id !== state.presidentId && !p.wasInvestigated)
    .map((p) => p.id);
}

/** Get eligible targets for Special Election or Execution */
export function getEligibleOtherAliveIds(state) {
  return getAlivePlayers(state)
    .filter((p) => p.id !== state.presidentId)
    .map((p) => p.id);
}

/** Advance Presidential placard to next living player (handling Special Election return) */
function advancePresidency(state) {
  const total = state.players.length;
  let startIdx = state.rotationIndex;

  if (state.specialElectionActive && state.specialReturnIndex !== null) {
    startIdx = state.specialReturnIndex;
    state.specialElectionActive = false;
    state.specialReturnIndex = null;
  }

  let nextIdx = (startIdx + 1) % total;
  for (let step = 0; step < total; step++) {
    const candidateIdx = (startIdx + 1 + step) % total;
    if (state.players[candidateIdx].alive) {
      nextIdx = candidateIdx;
      break;
    }
  }

  state.rotationIndex = nextIdx;
  state.presidentId = state.players[nextIdx].id;
  state.chancellorCandidateId = null;
  state.chancellorId = null;
  state.votes = {};
  state.vetoRejectedThisTurn = false;
  state.round += 1;
}

// --- Phase Actions ---

/** Pass-and-Play: advance role reveal to next player or start Nomination */
export function advancePassPlayRoleReveal(state) {
  if (state.phase !== 'ROLE_REVEAL') return state;
  const current = state.players[state.revealIndex];
  if (current) current.acknowledgedRole = true;

  state.revealIndex += 1;
  if (state.revealIndex >= state.playerCount) {
    state.revealIndex = 0;
    state.phase = 'NOMINATION';
  }
  return state;
}

/** Multi-Phone: mark a player as having acknowledged their secret role */
export function acknowledgeRole(state, playerId) {
  if (state.phase !== 'ROLE_REVEAL') return state;
  const player = getPlayerById(state, playerId);
  if (player) {
    player.acknowledgedRole = true;
  }
  if (state.players.every((p) => p.acknowledgedRole)) {
    state.phase = 'NOMINATION';
  }
  return state;
}

/** Force-start Nomination from Role Reveal (Host convenience) */
export function finishRoleReveal(state) {
  if (state.phase !== 'ROLE_REVEAL') return state;
  state.players.forEach((p) => {
    p.acknowledgedRole = true;
  });
  state.phase = 'NOMINATION';
  return state;
}

/** Nominate a Chancellor Candidate */
export function nominateChancellor(state, chancellorId) {
  if (state.phase !== 'NOMINATION') return state;
  const eligible = getEligibleChancellorIds(state);
  if (!eligible.includes(chancellorId)) {
    throw new Error('Selected player is not eligible to be nominated as Chancellor.');
  }

  const pres = getPlayerById(state, state.presidentId);
  const chan = getPlayerById(state, chancellorId);

  state.chancellorCandidateId = chancellorId;
  state.votes = {};
  state.lastBanner = null;
  state.phase = 'VOTING';

  addPublicLog(state, `${pres.name} nominated ${chan.name} for Chancellor.`, 'gold');
  return state;
}

/** Cast an individual JA or NEIN ballot (used when votingMode === 'BALLOT') */
export function castBallot(state, playerId, choice) {
  if (state.phase !== 'VOTING') return state;
  if (choice !== 'JA' && choice !== 'NEIN') return state;

  const voter = getPlayerById(state, playerId);
  if (!voter || !voter.alive) return state;

  state.votes[playerId] = choice;

  const alive = getAlivePlayers(state);
  const allVoted = alive.every((p) => state.votes[p.id] === 'JA' || state.votes[p.id] === 'NEIN');

  if (allVoted) {
    let jaCount = 0;
    let neinCount = 0;
    const voteBreakdown = {};
    alive.forEach((p) => {
      const v = state.votes[p.id];
      voteBreakdown[p.id] = v;
      if (v === 'JA') jaCount += 1;
      else neinCount += 1;
    });

    const passed = jaCount > neinCount; // Strict majority required; ties fail
    state.lastVoteResult = {
      round: state.round,
      presidentId: state.presidentId,
      chancellorCandidateId: state.chancellorCandidateId,
      passed,
      jaCount,
      neinCount,
      votes: voteBreakdown,
    };
    state.phase = 'VOTE_REVEAL';
  }

  return state;
}

/** Proceed after viewing revealed ballots */
export function confirmVoteReveal(state) {
  if (state.phase !== 'VOTE_REVEAL' || !state.lastVoteResult) return state;
  return applyElectionOutcome(state, state.lastVoteResult.passed, state.lastVoteResult);
}

/** Resolve verbal table vote directly (used in Pass & Play or Verbal mode) */
export function resolveVerbalVote(state, passed) {
  if (state.phase !== 'VOTING') return state;
  const summary = {
    round: state.round,
    presidentId: state.presidentId,
    chancellorCandidateId: state.chancellorCandidateId,
    passed: Boolean(passed),
    jaCount: null,
    neinCount: null,
    votes: null,
  };
  state.lastVoteResult = summary;
  return applyElectionOutcome(state, Boolean(passed), summary);
}

function triggerChaosEnactment(state, reasonPrefix) {
  const chaosCards = drawCards(state, 1);
  const chaosPolicy = chaosCards[0];
  state.electionTracker = 0;
  // Official rule: all term limits are cleared upon Chaos!
  state.lastElectedPresidentId = null;
  state.lastElectedChancellorId = null;

  if (!chaosPolicy) {
    advancePresidency(state);
    state.phase = 'NOMINATION';
    return state;
  }

  const key = chaosPolicy.toLowerCase();
  state.policies[key] += 1;

  state.secretLog.push({
    round: state.round,
    type: 'CHAOS',
    presidentName: getPlayerById(state, state.presidentId)?.name || 'Unknown',
    chancellorName: null,
    drawn: [chaosPolicy],
    passedToChancellor: null,
    enacted: chaosPolicy,
    vetoed: false,
  });

  addPublicLog(
    state,
    `${reasonPrefix} CHAOS! Top policy enacted automatically: ${chaosPolicy.toUpperCase()} (Term limits cleared, executive power ignored).`,
    chaosPolicy === 'Liberal' ? 'liberal' : 'fascist'
  );

  state.lastBanner = {
    title: `CHAOS — ${chaosPolicy.toUpperCase()} ENACTED!`,
    subtitle: '3 failed governments in a row. Top policy enacted; all term limits cleared.',
    tone: chaosPolicy === 'Liberal' ? 'liberal' : 'fascist',
  };

  ensureDeckMinimum(state, 3);

  // Check win condition (Chaos can win the game, though executive powers are ignored)
  if (state.policies.liberal >= 5) {
    state.winner = 'Liberal';
    state.winReason = 'LIBERAL_POLICIES';
    state.phase = 'GAME_OVER';
    addPublicLog(state, '5th Liberal Policy enacted via Chaos — LIBERALS WIN!', 'liberal');
    return state;
  }

  if (state.policies.fascist >= 6) {
    state.winner = 'Fascist';
    state.winReason = 'FASCIST_POLICIES';
    state.phase = 'GAME_OVER';
    addPublicLog(state, '6th Fascist Policy enacted via Chaos — FASCISTS WIN!', 'fascist');
    return state;
  }

  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

function applyElectionOutcome(state, passed, voteSummary) {
  const pres = getPlayerById(state, state.presidentId);
  const chan = getPlayerById(state, state.chancellorCandidateId);

  if (!passed) {
    const tallyText =
      voteSummary.jaCount !== null ? ` (${voteSummary.jaCount} JA – ${voteSummary.neinCount} NEIN)` : '';
    state.electionTracker += 1;

    if (state.electionTracker >= 3) {
      return triggerChaosEnactment(state, `Election for ${pres.name} & ${chan.name} failed${tallyText}.`);
    }

    addPublicLog(
      state,
      `Election failed${tallyText}. Election Tracker moved to ${state.electionTracker}/3.`,
      'warning'
    );
    state.lastBanner = {
      title: `ELECTION FAILED (${state.electionTracker}/3)`,
      subtitle:
        state.electionTracker === 2
          ? 'WARNING: One more failed election will trigger CHAOS!'
          : 'Presidency passes clockwise to the next candidate.',
      tone: 'warning',
    };

    advancePresidency(state);
    state.phase = 'NOMINATION';
    return state;
  }

  // Election PASSED!
  const tallyText =
    voteSummary.jaCount !== null ? ` (${voteSummary.jaCount} JA – ${voteSummary.neinCount} NEIN)` : '';
  state.electionTracker = 0;
  state.chancellorId = chan.id;
  state.lastElectedPresidentId = pres.id;
  state.lastElectedChancellorId = chan.id;

  // Check Hitler Election Win Condition (when 3+ Fascist Policies are already on the board)
  if (state.policies.fascist >= 3) {
    if (chan.role === 'Hitler') {
      state.winner = 'Fascist';
      state.winReason = 'HITLER_ELECTED';
      state.phase = 'GAME_OVER';
      addPublicLog(
        state,
        `${chan.name} (Secret Hitler!) was elected Chancellor with ${state.policies.fascist} Fascist policies on the board — FASCISTS WIN!`,
        'fascist'
      );
      return state;
    } else if (!chan.confirmedNotHitler) {
      chan.confirmedNotHitler = true;
      addPublicLog(
        state,
        `Government elected${tallyText}: ${pres.name} & ${chan.name}. (${chan.name} is confirmed NOT Hitler!)`,
        'liberal'
      );
    } else {
      addPublicLog(state, `Government elected${tallyText}: ${pres.name} & ${chan.name}.`, 'gold');
    }
  } else {
    addPublicLog(state, `Government elected${tallyText}: ${pres.name} & ${chan.name}.`, 'gold');
  }

  // Draw 3 Policies for Legislative Session
  ensureDeckMinimum(state, 3);
  const drawn = drawCards(state, 3);
  state.drawnPolicies = drawn;
  state.vetoRejectedThisTurn = false;
  state.currentSessionLog = {
    round: state.round,
    type: 'GOVERNMENT',
    presidentName: pres.name,
    chancellorName: chan.name,
    drawn: [...drawn],
    presidentDiscarded: null,
    passedToChancellor: null,
    chancellorDiscarded: null,
    enacted: null,
    vetoed: false,
  };

  state.phase = 'LEGISLATION_PRESIDENT';
  return state;
}

/** President discards 1 of the 3 drawn policies */
export function presidentDiscardPolicy(state, discardIndex) {
  if (state.phase !== 'LEGISLATION_PRESIDENT') return state;
  if (discardIndex < 0 || discardIndex >= state.drawnPolicies.length) return state;

  const [discarded] = state.drawnPolicies.splice(discardIndex, 1);
  state.discard.push(discarded);

  if (state.currentSessionLog) {
    state.currentSessionLog.presidentDiscarded = discarded;
    state.currentSessionLog.passedToChancellor = [...state.drawnPolicies];
  }

  state.phase = 'LEGISLATION_CHANCELLOR';
  return state;
}

/** Chancellor proposes Veto (available when 5 Fascist policies are enacted) */
export function chancellorProposeVeto(state) {
  if (state.phase !== 'LEGISLATION_CHANCELLOR') return state;
  if (state.policies.fascist < 5 || state.vetoRejectedThisTurn) return state;

  const chan = getPlayerById(state, state.chancellorId);
  addPublicLog(state, `Chancellor ${chan.name} proposed a VETO on the agenda.`, 'warning');
  state.phase = 'LEGISLATION_VETO_CONFIRM';
  return state;
}

/** President approves or rejects Chancellor's Veto proposal */
export function presidentRespondVeto(state, approve) {
  if (state.phase !== 'LEGISLATION_VETO_CONFIRM') return state;
  const pres = getPlayerById(state, state.presidentId);

  if (!approve) {
    state.vetoRejectedThisTurn = true;
    addPublicLog(
      state,
      `President ${pres.name} REJECTED the Veto. Chancellor must enact one of the 2 policies.`,
      'warning'
    );
    state.phase = 'LEGISLATION_CHANCELLOR';
    return state;
  }

  // Veto Approved: discard both remaining cards & advance Election Tracker
  state.discard.push(...state.drawnPolicies);
  state.drawnPolicies = [];

  if (state.currentSessionLog) {
    state.currentSessionLog.vetoed = true;
    state.secretLog.push(state.currentSessionLog);
    state.currentSessionLog = null;
  }

  ensureDeckMinimum(state, 3);
  state.electionTracker += 1;

  if (state.electionTracker >= 3) {
    return triggerChaosEnactment(state, `Agenda vetoed by ${pres.name} (3rd stalled government).`);
  }

  addPublicLog(
    state,
    `Agenda VETOED by agreement! Both policies discarded; Election Tracker moved to ${state.electionTracker}/3.`,
    'warning'
  );
  state.lastBanner = {
    title: `AGENDA VETOED (${state.electionTracker}/3)`,
    subtitle:
      state.electionTracker === 2
        ? 'WARNING: Next failed government will trigger CHAOS!'
        : 'Both policies discarded.',
    tone: 'warning',
  };

  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

/** Chancellor discards 1 of the 2 policies and enacts the remaining policy */
export function chancellorDiscardPolicy(state, discardIndex) {
  if (state.phase !== 'LEGISLATION_CHANCELLOR') return state;
  if (discardIndex < 0 || discardIndex >= state.drawnPolicies.length) return state;

  const [discarded] = state.drawnPolicies.splice(discardIndex, 1);
  state.discard.push(discarded);

  const enacted = state.drawnPolicies[0];
  state.drawnPolicies = [];

  const key = enacted.toLowerCase();
  state.policies[key] += 1;

  const pres = getPlayerById(state, state.presidentId);
  const chan = getPlayerById(state, state.chancellorId);

  if (state.currentSessionLog) {
    state.currentSessionLog.chancellorDiscarded = discarded;
    state.currentSessionLog.enacted = enacted;
    state.secretLog.push(state.currentSessionLog);
    state.currentSessionLog = null;
  }

  // Always check deck reshuffle (< 3 cards) right after session ends and BEFORE executive powers!
  ensureDeckMinimum(state, 3);

  // Win checks
  if (state.policies.liberal >= 5) {
    state.winner = 'Liberal';
    state.winReason = 'LIBERAL_POLICIES';
    state.phase = 'GAME_OVER';
    addPublicLog(
      state,
      `${pres.name} & ${chan.name} enacted the 5th LIBERAL Policy — LIBERALS WIN!`,
      'liberal'
    );
    return state;
  }

  if (state.policies.fascist >= 6) {
    state.winner = 'Fascist';
    state.winReason = 'FASCIST_POLICIES';
    state.phase = 'GAME_OVER';
    addPublicLog(
      state,
      `${pres.name} & ${chan.name} enacted the 6th FASCIST Policy — FASCISTS WIN!`,
      'fascist'
    );
    return state;
  }

  addPublicLog(
    state,
    `${pres.name} & ${chan.name} enacted a ${enacted.toUpperCase()} Policy (${state.policies.liberal}L / ${state.policies.fascist}F).`,
    enacted === 'Liberal' ? 'liberal' : 'fascist'
  );

  state.lastBanner = {
    title: `${enacted.toUpperCase()} POLICY ENACTED`,
    subtitle:
      enacted === 'Fascist' && state.policies.fascist === 3
        ? 'DANGER ZONE: Electing Hitler as Chancellor now wins the game for Fascists!'
        : enacted === 'Fascist' && state.policies.fascist === 5
          ? 'VETO POWER UNLOCKED for all future Legislative Sessions!'
          : `Government of ${pres.name} & ${chan.name}.`,
    tone: enacted === 'Liberal' ? 'liberal' : 'fascist',
  };

  // Trigger Executive Power if a Fascist Policy unlocked one
  if (enacted === 'Fascist') {
    const boardPowers = BOARD_CONFIG[state.playerCount].powers;
    const power = boardPowers[state.policies.fascist - 1];

    if (power && power !== 'WIN') {
      // Defensive check: ensure eligible targets exist
      if (power === 'INVESTIGATE' && getEligibleInvestigationIds(state).length === 0) {
        addPublicLog(state, 'No eligible uninvestigated players remain.', 'neutral');
      } else {
        state.pendingPower = power;
        addPublicLog(
          state,
          `Presidential Power unlocked for ${pres.name}: ${POWER_META[power].title}!`,
          'fascist'
        );

        if (power === 'PEEK') {
          ensureDeckMinimum(state, 3);
          // Top of deck is end of array (drawn via pop())
          state.peekCards = state.deck.slice(-3).reverse();
          state.phase = 'EXECUTIVE_PEEK';
          return state;
        }

        state.phase = `EXECUTIVE_${power}`;
        return state;
      }
    }
  }

  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

// --- Executive Power Handlers ---

export function completePolicyPeek(state) {
  if (state.phase !== 'EXECUTIVE_PEEK') return state;
  const pres = getPlayerById(state, state.presidentId);
  addPublicLog(state, `President ${pres.name} examined the top 3 tiles of the Policy Deck.`, 'neutral');

  state.peekCards = [];
  state.pendingPower = null;
  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

export function investigatePlayer(state, targetId) {
  if (state.phase !== 'EXECUTIVE_INVESTIGATE') return state;
  const eligible = getEligibleInvestigationIds(state);
  if (!eligible.includes(targetId)) {
    throw new Error('Player cannot be investigated.');
  }

  const pres = getPlayerById(state, state.presidentId);
  const target = getPlayerById(state, targetId);
  target.wasInvestigated = true;
  target.investigatedBy = pres.id;

  state.investigationResult = {
    targetId: target.id,
    targetName: target.name,
    party: target.party, // Always 'Liberal' or 'Fascist' — never leaks 'Hitler'
  };

  addPublicLog(state, `President ${pres.name} investigated ${target.name}'s Party Membership.`, 'neutral');
  state.phase = 'EXECUTIVE_INVESTIGATE_RESULT';
  return state;
}

export function completeInvestigation(state) {
  if (state.phase !== 'EXECUTIVE_INVESTIGATE_RESULT') return state;
  state.investigationResult = null;
  state.pendingPower = null;
  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

export function selectSpecialPresident(state, targetId) {
  if (state.phase !== 'EXECUTIVE_SPECIAL_ELECTION') return state;
  const eligible = getEligibleOtherAliveIds(state);
  if (!eligible.includes(targetId)) {
    throw new Error('Invalid Special Election target.');
  }

  const pres = getPlayerById(state, state.presidentId);
  const target = getPlayerById(state, targetId);

  // Remember normal rotation pointer so after this Special Election we resume right after `pres`
  if (!state.specialElectionActive) {
    state.specialReturnIndex = state.rotationIndex;
    state.specialElectionActive = true;
  }

  state.presidentId = target.id;
  state.chancellorCandidateId = null;
  state.chancellorId = null;
  state.votes = {};
  state.vetoRejectedThisTurn = false;
  state.pendingPower = null;
  state.round += 1;
  state.phase = 'NOMINATION';

  addPublicLog(
    state,
    `SPECIAL ELECTION: ${pres.name} chose ${target.name} as the next Presidential Candidate!`,
    'gold'
  );
  state.lastBanner = {
    title: `SPECIAL ELECTION — ${target.name.toUpperCase()}`,
    subtitle: `Chosen by ${pres.name}. Normal rotation will resume afterward.`,
    tone: 'gold',
  };
  return state;
}

export function executePlayer(state, targetId) {
  if (state.phase !== 'EXECUTIVE_EXECUTION') return state;
  const eligible = getEligibleOtherAliveIds(state);
  if (!eligible.includes(targetId)) {
    throw new Error('Invalid Execution target.');
  }

  const pres = getPlayerById(state, state.presidentId);
  const target = getPlayerById(state, targetId);
  target.alive = false;

  if (target.role === 'Hitler') {
    state.winner = 'Liberal';
    state.winReason = 'HITLER_EXECUTED';
    state.pendingPower = null;
    state.phase = 'GAME_OVER';
    addPublicLog(
      state,
      `President ${pres.name} executed ${target.name} — SECRET HITLER HAS BEEN ASSASSINATED! LIBERALS WIN!`,
      'liberal'
    );
    return state;
  }

  addPublicLog(
    state,
    `President ${pres.name} executed ${target.name}. ${target.name} was NOT Secret Hitler.`,
    'fascist'
  );
  state.lastBanner = {
    title: `${target.name.toUpperCase()} EXECUTED`,
    subtitle: `${target.name} was NOT Secret Hitler. Their party membership remains classified.`,
    tone: 'fascist',
  };

  state.pendingPower = null;
  advancePresidency(state);
  state.phase = 'NOMINATION';
  return state;
}

/**
 * Sanitize authoritative state for a specific P2P viewer (`viewerId`),
 * ensuring NO secret roles, deck order, unrevealed votes, or private hands leak over the wire.
 * Pass `viewerId = null` for a pure public Spectator / Tabletop Board display.
 */
export function buildPlayerView(state, viewerId) {
  const isGameOver = state.phase === 'GAME_OVER';
  const me = viewerId ? getPlayerById(state, viewerId) : null;
  const knowledge = viewerId ? getSecretKnowledge(state, viewerId) : null;

  const isPresident = viewerId && state.presidentId === viewerId;
  const isChancellor = viewerId && state.chancellorId === viewerId;

  // Public player list (roles hidden until GAME_OVER!)
  const publicPlayers = state.players.map((p) => ({
    id: p.id,
    seat: p.seat,
    name: p.name,
    alive: p.alive,
    wasInvestigated: p.wasInvestigated,
    confirmedNotHitler: p.confirmedNotHitler,
    acknowledgedRole: p.acknowledgedRole,
    hasVoted: Boolean(state.votes[p.id]),
    // Reveal full truth ONLY when game ends
    role: isGameOver ? p.role : undefined,
    party: isGameOver ? p.party : undefined,
  }));

  return {
    version: state.version,
    mode: state.mode,
    votingMode: state.votingMode,
    playerCount: state.playerCount,
    round: state.round,
    phase: state.phase,

    players: publicPlayers,
    presidentId: state.presidentId,
    chancellorCandidateId: state.chancellorCandidateId,
    chancellorId: state.chancellorId,
    lastElectedPresidentId: state.lastElectedPresidentId,
    lastElectedChancellorId: state.lastElectedChancellorId,
    specialElectionActive: state.specialElectionActive,

    eligibleChancellorIds: state.phase === 'NOMINATION' ? getEligibleChancellorIds(state) : [],
    eligibleInvestigationIds:
      state.phase === 'EXECUTIVE_INVESTIGATE' ? getEligibleInvestigationIds(state) : [],
    eligibleOtherAliveIds:
      state.phase === 'EXECUTIVE_SPECIAL_ELECTION' || state.phase === 'EXECUTIVE_EXECUTION'
        ? getEligibleOtherAliveIds(state)
        : [],

    policies: { ...state.policies },
    electionTracker: state.electionTracker,
    deckCount: state.deck.length,
    discardCount: state.discard.length,
    vetoUnlocked: state.policies.fascist >= 5,
    vetoRejectedThisTurn: state.vetoRejectedThisTurn,

    lastVoteResult: state.lastVoteResult,
    lastBanner: state.lastBanner,
    publicLog: state.publicLog,

    // Viewer-specific private dossier
    mySecret: me
      ? {
          id: me.id,
          name: me.name,
          seat: me.seat,
          role: me.role,
          party: me.party,
          alive: me.alive,
          acknowledgedRole: me.acknowledgedRole,
          myVote: state.votes[me.id] || null,
          knowledge,
        }
      : null,

    // Active private hands — ONLY sent to the player currently acting!
    privateHand:
      state.phase === 'LEGISLATION_PRESIDENT' && isPresident
        ? [...state.drawnPolicies]
        : (state.phase === 'LEGISLATION_CHANCELLOR' || state.phase === 'LEGISLATION_VETO_CONFIRM') &&
            isChancellor
          ? [...state.drawnPolicies]
          : null,

    privatePeek: state.phase === 'EXECUTIVE_PEEK' && isPresident ? [...state.peekCards] : null,

    privateInvestigation:
      state.phase === 'EXECUTIVE_INVESTIGATE_RESULT' && isPresident && state.investigationResult
        ? { ...state.investigationResult }
        : null,

    winner: state.winner,
    winReason: state.winReason,
    secretLog: isGameOver ? state.secretLog : null,
  };
}
