// Official Secret Hitler Rules, Distributions, and Custom Art Deco Iconography

export const BOARD_CONFIG = {
  5: {
    liberals: 3,
    fascists: 1,
    hitler: 1,
    hitlerKnowsFascists: true,
    boardLabel: '5–6 Players Track',
    knowledgeSummary: 'The Fascist and Secret Hitler know each other.',
    powers: [null, null, 'PEEK', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
  6: {
    liberals: 4,
    fascists: 1,
    hitler: 1,
    hitlerKnowsFascists: true,
    boardLabel: '5–6 Players Track',
    knowledgeSummary: 'The Fascist and Secret Hitler know each other.',
    powers: [null, null, 'PEEK', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
  7: {
    liberals: 4,
    fascists: 2,
    hitler: 1,
    hitlerKnowsFascists: false,
    boardLabel: '7–8 Players Track',
    knowledgeSummary: 'Fascists know each other and know Hitler. Hitler knows nobody.',
    powers: [null, 'INVESTIGATE', 'SPECIAL_ELECTION', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
  8: {
    liberals: 5,
    fascists: 2,
    hitler: 1,
    hitlerKnowsFascists: false,
    boardLabel: '7–8 Players Track',
    knowledgeSummary: 'Fascists know each other and know Hitler. Hitler knows nobody.',
    powers: [null, 'INVESTIGATE', 'SPECIAL_ELECTION', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
  9: {
    liberals: 5,
    fascists: 3,
    hitler: 1,
    hitlerKnowsFascists: false,
    boardLabel: '9–10 Players Track',
    knowledgeSummary: 'Fascists know each other and know Hitler. Hitler knows nobody.',
    powers: ['INVESTIGATE', 'INVESTIGATE', 'SPECIAL_ELECTION', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
  10: {
    liberals: 6,
    fascists: 3,
    hitler: 1,
    hitlerKnowsFascists: false,
    boardLabel: '9–10 Players Track',
    knowledgeSummary: 'Fascists know each other and know Hitler. Hitler knows nobody.',
    powers: ['INVESTIGATE', 'INVESTIGATE', 'SPECIAL_ELECTION', 'EXECUTION', 'EXECUTION', 'WIN'],
  },
};

export const POWER_META = {
  PEEK: {
    short: 'Peek',
    title: 'Policy Peek',
    description: 'The President secretly examines the top 3 tiles of the Policy Deck without changing their order.',
  },
  INVESTIGATE: {
    short: 'Inspect',
    title: 'Investigate Loyalty',
    description: 'The President inspects one player’s Party Membership card (Liberal or Fascist — never reveals if they are Hitler).',
  },
  SPECIAL_ELECTION: {
    short: 'Election',
    title: 'Special Election',
    description: 'The President chooses any other living player to be the next Presidential Candidate. Afterward, rotation returns to normal order.',
  },
  EXECUTION: {
    short: 'Execute',
    title: 'Execution',
    description: 'The President permanently executes one player. If that player is Secret Hitler, Liberals win immediately!',
  },
  WIN: {
    short: 'Victory',
    title: 'Fascist Victory',
    description: 'Enacting the 6th Fascist Policy results in an immediate Fascist victory.',
  },
};

export const ICONS = {
  dove: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M52 18C44 18 38 23 35 28C31 22 22 16 10 18C15 24 19 29 25 32C18 33 13 31 8 28C11 36 18 41 26 42L20 50H34L38 43C46 41 53 34 55 24L60 21L52 18Z" fill="currentColor"/>
    <circle cx="48" cy="23" r="2" fill="#141210"/>
    <path d="M12 50C18 53 26 54 34 54C42 54 50 53 56 50" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
  </svg>`,

  skull: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M32 8C19.85 8 12 16.5 12 28C12 34.8 15.2 40.3 20 43.4V51H26V46H30V51H34V46H38V51H44V43.4C48.8 40.3 52 34.8 52 28C52 16.5 44.15 8 32 8Z" fill="currentColor"/>
    <polygon points="21,26 28,29 24,35 18,32" fill="#141210"/>
    <polygon points="43,26 36,29 40,35 46,32" fill="#141210"/>
    <polygon points="32,33 29,40 35,40" fill="#141210"/>
    <path d="M14 56L50 56" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
  </svg>`,

  hitler: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M14 22L22 10L32 18L42 10L50 22H14Z" fill="currentColor"/>
    <path d="M32 24C21 24 15 30.5 15 39C15 44.5 18 49 22 51.5V57H42V51.5C46 49 49 44.5 49 39C49 30.5 43 24 32 24Z" fill="currentColor"/>
    <polygon points="22,37 29,39 25,44 19,42" fill="#141210"/>
    <polygon points="42,37 35,39 39,44 45,42" fill="#141210"/>
    <rect x="27" y="47" width="10" height="4" fill="#141210"/>
  </svg>`,

  PEEK: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="5" width="10" height="14" rx="1.5"/>
    <path d="M17 7h2a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 19 21h-8"/>
    <path d="M13 5h2a1.5 1.5 0 0 1 1.5 1.5v11"/>
    <circle cx="8" cy="12" r="2"/>
  </svg>`,

  INVESTIGATE: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="10.5" cy="10.5" r="6.5"/>
    <path d="M15.5 15.5L21 21"/>
    <path d="M8 10.5h5"/>
    <path d="M10.5 8v5"/>
  </svg>`,

  SPECIAL_ELECTION: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
  </svg>`,

  EXECUTION: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="8"/>
    <line x1="12" y1="2" x2="12" y2="6"/>
    <line x1="12" y1="18" x2="12" y2="22"/>
    <line x1="2" y1="12" x2="6" y2="12"/>
    <line x1="18" y1="12" x2="22" y2="12"/>
    <circle cx="12" cy="12" r="2" fill="currentColor"/>
  </svg>`,

  WIN: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 2L15 8L22 9L17 14L18 21L12 18L6 21L7 14L2 9L9 8L12 2Z" fill="currentColor"/>
  </svg>`,

  seal: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <circle cx="32" cy="32" r="27" stroke="currentColor" stroke-width="2.5" stroke-dasharray="4 3"/>
    <circle cx="32" cy="32" r="21" stroke="currentColor" stroke-width="2"/>
    <path d="M32 18L35.5 26.5L44.5 27.2L37.6 33.1L39.8 42L32 37.2L24.2 42L26.4 33.1L19.5 27.2L28.5 26.5L32 18Z" fill="currentColor"/>
  </svg>`,

  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="4" y="11" width="16" height="10" rx="2"/>
    <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
  </svg>`,

  eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>`,

  share: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>
    <polyline points="16 6 12 2 8 6"/>
    <line x1="12" y1="2" x2="12" y2="15"/>
  </svg>`,

  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="4"/>
    <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
  </svg>`,

  volumeOn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
  </svg>`,

  volumeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
    <line x1="23" y1="9" x2="17" y2="15"/>
    <line x1="17" y1="9" x2="23" y2="15"/>
  </svg>`,

  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
  </svg>`,
};
