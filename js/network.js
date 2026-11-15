// Zero-Backend P2P Room Networking via WebRTC (PeerJS)
// Host-authoritative architecture with sanitized per-player views and mobile sleep/wake auto-reconnect.

const PEER_PREFIX = 'sh-dossier-2026-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CLIENT_TOKEN_KEY = 'sh_dossier_client_token_v2';

let PeerClass = null;

async function loadPeerJs() {
  if (PeerClass) return PeerClass;
  const urls = [
    'https://esm.sh/peerjs@1.5.4',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/+esm',
  ];
  for (const url of urls) {
    try {
      const mod = await import(url);
      PeerClass = mod.Peer || mod.default?.Peer || mod.default;
      if (PeerClass) return PeerClass;
    } catch (err) {
      console.warn('PeerJS CDN attempt failed:', url, err);
    }
  }
  throw new Error('Unable to load P2P signaling library. Check your internet connection or use Pass & Play.');
}

export function generateRoomCode() {
  let code = '';
  const arr = new Uint8Array(4);
  crypto.getRandomValues(arr);
  for (let i = 0; i < 4; i++) {
    code += ALPHABET[arr[i] % ALPHABET.length];
  }
  return code;
}

export function getOrCreateClientToken() {
  try {
    const botParam = new URLSearchParams(window.location.search).get('bot');
    if (botParam) {
      return 'p_bot_' + botParam.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
    }
    let token = localStorage.getItem(CLIENT_TOKEN_KEY);
    if (!token) {
      token = 'p_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      localStorage.setItem(CLIENT_TOKEN_KEY, token);
    }
    return token;
  } catch {
    return 'p_' + Math.random().toString(36).slice(2, 14);
  }
}

/**
 * Host P2P Room Controller
 */
export class HostRoom {
  constructor({ roomCode, onLobbyChange, onClientAction, onStatusChange, buildSyncPayload }) {
    this.roomCode = roomCode || generateRoomCode();
    this.onLobbyChange = onLobbyChange;
    this.onClientAction = onClientAction;
    this.onStatusChange = onStatusChange;
    this.buildSyncPayload = buildSyncPayload;

    this.peer = null;
    this.connections = new Map(); // playerId -> DataConnection
    this.spectators = new Set(); // DataConnection
    this.heartbeatTimer = null;
    this.destroyed = false;
    this.isResuming = Boolean(roomCode);
    this.resumeRetries = 0;
  }

  async start() {
    const Peer = await loadPeerJs();
    return new Promise((resolve, reject) => {
      let settled = false;

      const bootPeer = (codeToClaim) => {
        if (this.destroyed) return;
        this.roomCode = codeToClaim;
        const peerId = `${PEER_PREFIX}${codeToClaim}`;
        const peer = new Peer(peerId, { debug: 0 });
        this.peer = peer;

        peer.on('open', () => {
          this.onStatusChange?.({ connected: true, roomCode: this.roomCode, error: null });
          this.startHeartbeat();
          if (!settled) {
            settled = true;
            resolve(this.roomCode);
          }
        });

        peer.on('connection', (conn) => {
          this.handleIncomingConnection(conn);
        });

        peer.on('disconnected', () => {
          if (!this.destroyed && this.peer && !this.peer.destroyed) {
            this.onStatusChange?.({ connected: false, roomCode: this.roomCode, error: 'Reconnecting signaling…' });
            try {
              this.peer.reconnect();
            } catch {
              // ignore
            }
          }
        });

        peer.on('error', (err) => {
          if (err?.type === 'unavailable-id') {
            try {
              peer.destroy();
            } catch {}
            if (this.isResuming && this.resumeRetries < 3) {
              this.resumeRetries += 1;
              setTimeout(() => bootPeer(codeToClaim), 1200);
              return;
            }
            // Generate fresh code
            this.isResuming = false;
            bootPeer(generateRoomCode());
            return;
          }

          this.onStatusChange?.({
            connected: Boolean(this.peer?.open),
            roomCode: this.roomCode,
            error: err?.message || 'Network warning',
          });
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      };

      bootPeer(this.roomCode);
    });
  }

  handleIncomingConnection(conn) {
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'PING') {
        try {
          conn.send({ type: 'PONG', ts: Date.now() });
        } catch {}
        return;
      }

      if (msg.type === 'HELLO') {
        const result = this.onLobbyChange?.({
          type: 'JOIN_OR_RECONNECT',
          clientToken: String(msg.clientToken || ''),
          name: String(msg.name || 'Agent').slice(0, 22),
          conn,
        });

        if (result?.rejected) {
          try {
            conn.send({ type: 'REJECTED', reason: result.reason || 'Unable to join room.' });
          } catch {}
          return;
        }

        if (result?.spectator) {
          conn._spectator = true;
          this.spectators.add(conn);
          this.sendSyncToConnection(conn, null);
          return;
        }

        const playerId = result.playerId;
        conn._playerId = playerId;

        const prev = this.connections.get(playerId);
        if (prev && prev !== conn) {
          try {
            prev.close();
          } catch {}
        }
        this.connections.set(playerId, conn);
        this.broadcastSync();
        return;
      }

      if (msg.type === 'ACTION' && conn._playerId) {
        this.onClientAction?.(conn._playerId, msg.action, msg.payload);
      }
    });

    const handleClose = () => {
      if (conn._spectator) {
        this.spectators.delete(conn);
        return;
      }
      const pid = conn._playerId;
      if (pid && this.connections.get(pid) === conn) {
        this.connections.delete(pid);
        this.onLobbyChange?.({ type: 'DISCONNECT', playerId: pid });
        this.broadcastSync();
      }
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  sendSyncToConnection(conn, playerId) {
    if (!conn || !conn.open) return;
    const payload = this.buildSyncPayload?.(playerId);
    if (!payload) return;
    try {
      conn.send({ type: 'SYNC', ...payload });
    } catch {
      // ignore transient channel error
    }
  }

  broadcastSync() {
    for (const [playerId, conn] of this.connections.entries()) {
      this.sendSyncToConnection(conn, playerId);
    }
    for (const specConn of this.spectators) {
      this.sendSyncToConnection(specConn, null);
    }
  }

  kickPlayer(playerId) {
    const conn = this.connections.get(playerId);
    if (conn) {
      try {
        conn.send({ type: 'KICKED', reason: 'Removed from lobby by Host.' });
        setTimeout(() => conn.close(), 120);
      } catch {}
      this.connections.delete(playerId);
    }
  }

  startHeartbeat() {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.destroyed) return;
      if (this.peer && this.peer.disconnected && !this.peer.destroyed) {
        try {
          this.peer.reconnect();
        } catch {}
      }
      for (const conn of this.connections.values()) {
        if (conn.open) {
          try {
            conn.send({ type: 'HEARTBEAT', ts: Date.now() });
          } catch {}
        }
      }
    }, 4000);

    document.addEventListener('visibilitychange', this._onVisChange);
  }

  _onVisChange = () => {
    if (this.destroyed) return;
    if (document.visibilityState === 'visible') {
      if (this.peer && this.peer.disconnected && !this.peer.destroyed) {
        try {
          this.peer.reconnect();
        } catch {}
      }
      this.broadcastSync();
    }
  };

  destroy() {
    this.destroyed = true;
    clearInterval(this.heartbeatTimer);
    document.removeEventListener('visibilitychange', this._onVisChange);
    for (const conn of this.connections.values()) {
      try {
        conn.send({ type: 'ROOM_CLOSED' });
        conn.close();
      } catch {}
    }
    this.connections.clear();
    this.spectators.clear();
    try {
      this.peer?.destroy();
    } catch {}
  }
}

/**
 * Client P2P Connection Controller (with seamless mobile sleep/wake recovery)
 */
export class ClientRoom {
  constructor({ roomCode, playerName, clientToken, onSync, onStatusChange, onRejected }) {
    this.roomCode = roomCode.toUpperCase().trim();
    this.playerName = playerName.trim();
    this.clientToken = clientToken || getOrCreateClientToken();
    this.onSync = onSync;
    this.onStatusChange = onStatusChange;
    this.onRejected = onRejected;

    this.peer = null;
    this.conn = null;
    this.destroyed = false;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.lastPong = Date.now();
  }

  async connect() {
    const Peer = await loadPeerJs();
    this.cleanupPeerOnly();

    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new Peer({ debug: 0 });
      this.peer = peer;

      this.onStatusChange?.({ state: 'connecting', message: `Dialing Room ${this.roomCode}…` });

      peer.on('open', () => {
        if (this.destroyed) return;
        const hostPeerId = `${PEER_PREFIX}${this.roomCode}`;
        const conn = peer.connect(hostPeerId, { reliable: true });
        this.conn = conn;

        const connectTimeout = setTimeout(() => {
          if (!conn.open && !this.destroyed) {
            if (!settled) {
              settled = true;
              reject(new Error(`Could not reach Room ${this.roomCode}. Check the 4-letter code.`));
            } else {
              this.scheduleReconnect();
            }
          }
        }, 8500);

        conn.on('open', () => {
          clearTimeout(connectTimeout);
          this.lastPong = Date.now();
          this.onStatusChange?.({ state: 'connected', message: 'Connected' });
          conn.send({
            type: 'HELLO',
            clientToken: this.clientToken,
            name: this.playerName,
          });
          this.startPingLoop();
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          this.lastPong = Date.now();

          if (msg.type === 'SYNC') {
            this.onSync?.(msg);
          } else if (msg.type === 'REJECTED' || msg.type === 'KICKED') {
            this.destroyed = true;
            this.onRejected?.(msg.reason || 'Disconnected from room.');
            this.destroy();
          } else if (msg.type === 'ROOM_CLOSED') {
            this.destroyed = true;
            this.onRejected?.('The Host closed this room.');
            this.destroy();
          }
        });

        conn.on('close', () => {
          clearTimeout(connectTimeout);
          if (!this.destroyed) {
            this.onStatusChange?.({ state: 'reconnecting', message: 'Reconnecting to Host…' });
            this.scheduleReconnect();
          }
        });

        conn.on('error', () => {
          clearTimeout(connectTimeout);
          if (!this.destroyed) {
            this.scheduleReconnect();
          }
        });
      });

      peer.on('error', (err) => {
        if (err?.type === 'peer-unavailable') {
          if (!settled) {
            settled = true;
            reject(new Error(`Room "${this.roomCode}" was not found or Host is offline.`));
            return;
          }
        }
        if (!this.destroyed) {
          this.onStatusChange?.({ state: 'reconnecting', message: 'Reconnecting…' });
          this.scheduleReconnect();
        }
      });
    });
  }

  sendAction(action, payload = {}) {
    if (this.conn && this.conn.open) {
      try {
        this.conn.send({ type: 'ACTION', action, payload });
        return true;
      } catch {
        this.scheduleReconnect();
        return false;
      }
    } else {
      this.scheduleReconnect(100);
      return false;
    }
  }

  startPingLoop() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (this.destroyed) return;
      if (!this.conn || !this.conn.open || Date.now() - this.lastPong > 12000) {
        this.onStatusChange?.({ state: 'reconnecting', message: 'Syncing with table…' });
        this.scheduleReconnect(150);
        return;
      }
      try {
        this.conn.send({ type: 'PING', ts: Date.now() });
      } catch {}
    }, 3500);

    document.removeEventListener('visibilitychange', this._onVis);
    document.addEventListener('visibilitychange', this._onVis);
    window.removeEventListener('online', this._onVis);
    window.addEventListener('online', this._onVis);
  }

  _onVis = () => {
    if (this.destroyed) return;
    if (document.visibilityState === 'visible') {
      if (!this.conn || !this.conn.open || Date.now() - this.lastPong > 5000) {
        this.scheduleReconnect(80);
      } else {
        try {
          this.conn.send({
            type: 'HELLO',
            clientToken: this.clientToken,
            name: this.playerName,
          });
        } catch {
          this.scheduleReconnect(80);
        }
      }
    }
  };

  scheduleReconnect(delay = 1200) {
    if (this.destroyed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.destroyed) return;
      try {
        await this.connect();
      } catch {
        this.scheduleReconnect(2200);
      }
    }, delay);
  }

  cleanupPeerOnly() {
    clearInterval(this.pingTimer);
    try {
      this.conn?.close();
    } catch {}
    try {
      this.peer?.destroy();
    } catch {}
    this.conn = null;
    this.peer = null;
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.reconnectTimer);
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('online', this._onVis);
    this.cleanupPeerOnly();
  }
}
