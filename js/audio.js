// Tactile Foley Audio (Web Audio API), Mobile Haptics, and Screen Wake Lock

const PREFS_KEY = 'sh_dossier_prefs_v2';

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const prefs = loadPrefs();
let soundEnabled = prefs.soundEnabled !== false; // default ON
let wakeLockPreferred = prefs.wakeLockPreferred !== false; // default ON
let wakeLockSentinel = null;
let audioCtx = null;

function getCtx() {
  if (!soundEnabled) return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!audioCtx) {
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function haptic(pattern = 15) {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

export function playSfx(kind) {
  if (!soundEnabled) return;
  try {
    const ctx = getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (kind === 'tap') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.045);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.055);
    } else if (kind === 'card') {
      // Crisp paper flick
      const bufferSize = Math.floor(ctx.sampleRate * 0.065);
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.35));
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1400;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      noise.connect(filter).connect(gain).connect(ctx.destination);
      noise.start(now);
    } else if (kind === 'stamp') {
      // Heavy dossier rubber stamp thud
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    } else if (kind === 'liberal') {
      [392, 493.88, 587.33].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.08);
        gain.gain.setValueAtTime(0.11, now + i * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.28);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.08);
        osc.stop(now + i * 0.08 + 0.3);
      });
    } else if (kind === 'fascist') {
      [196, 155.56, 130.81].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 520;
        osc.frequency.setValueAtTime(freq, now + i * 0.1);
        gain.gain.setValueAtTime(0.09, now + i * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.32);
        osc.connect(filter).connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.1);
        osc.stop(now + i * 0.1 + 0.34);
      });
    }
  } catch {
    // ignore audio restrictions
  }
}

export function isSoundEnabled() {
  return soundEnabled;
}

export function toggleSound() {
  soundEnabled = !soundEnabled;
  prefs.soundEnabled = soundEnabled;
  savePrefs(prefs);
  if (soundEnabled) playSfx('tap');
  return soundEnabled;
}

// --- Wake Lock ---

export async function acquireWakeLock(onChange) {
  if (!('wakeLock' in navigator)) return false;
  if (wakeLockSentinel) return true;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      if (onChange) onChange(false);
    });
    if (onChange) onChange(true);
    return true;
  } catch {
    wakeLockSentinel = null;
    return false;
  }
}

export async function releaseWakeLock(onChange) {
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // ignore
    }
    wakeLockSentinel = null;
  }
  if (onChange) onChange(false);
}

export function isWakeLockActive() {
  return Boolean(wakeLockSentinel);
}

export function isWakeLockPreferred() {
  return wakeLockPreferred;
}

export async function toggleWakeLock(onChange) {
  wakeLockPreferred = !wakeLockPreferred;
  prefs.wakeLockPreferred = wakeLockPreferred;
  savePrefs(prefs);
  if (wakeLockPreferred) {
    return acquireWakeLock(onChange);
  } else {
    await releaseWakeLock(onChange);
    return false;
  }
}

export function initAutoWakeLock(onChange) {
  const tryLock = () => {
    if (wakeLockPreferred && !wakeLockSentinel && document.visibilityState === 'visible') {
      acquireWakeLock(onChange);
    }
  };
  document.addEventListener('visibilitychange', tryLock);
  document.addEventListener('pointerdown', tryLock, { once: true });
}
