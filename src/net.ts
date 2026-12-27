import { createClient, type PubSubClient, type RealtimeChannel } from "@ably/pubsub-device";

export type GameMode = "solo" | "host" | "guest";
export type WeaponId = "crowbar" | "fork" | "nailgun" | "netgun";

type GameSocketHandler = (data: any) => void;

const ICE_SERVERS: RTCIceServer[] = [
  {
    urls: [
      "stun:stun.cloudflare.com:3478",
      "stun:stun.cloudflare.com:53",
      "stun:stun.qq.com:3478",
      "stun:stun.miwifi.com:3478",
      "stun:stun.l.google.com:19302",
    ],
  },
];

/**
 * Socket.IO-shaped client over a single WebSocket connection.
 * The server groups connections into rooms and relays the exact same events
 * the old Socket.IO server used, so game code does not need to know the transport.
 */
export class GameSocket {
  connected = false;
  id: string | null = null;
  connectionPath: "direct" | "turn" | "none" = "none";
  rttMs: number | null = null;
  relayRttMs: number | null = null;
  lastSnapshotAt: number | null = null;
  ablyReady = false;
  ablyRttMs: number | null = null;

  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<GameSocketHandler>>();
  private pending = new Map<number, { callback: (data: unknown) => void; timer: number }>();
  private ackSeq = 0;
  private reconnectTimer: number | null = null;
  private connectTimer: number | null = null;
  private connectionAttempts = 0;
  private closed = false;

  private peer: RTCPeerConnection | null = null;
  private stateChannel: RTCDataChannel | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private peerRole: "host" | "guest" | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private peerPromise: Promise<RTCPeerConnection> | null = null;
  private iceServersPromise: Promise<RTCIceServer[]> | null = null;
  private pathTimer: number | null = null;
  private relayPingTimer: number | null = null;
  private slowTurnSamples = 0;
  private readonly allowRelayFallback =
    new URLSearchParams(window.location.search).get("relayFallback") === "1";
  private ably: PubSubClient | null = null;
  private ablyChannel: RealtimeChannel | null = null;
  private ablyRoomCode: string | null = null;
  private ablySubscribed = false;
  private ablyPingTimer: number | null = null;

  constructor() {
    this.connectTimer = window.setTimeout(() => this.connect(), 0);
    void this.loadIceServers();
  }

  /** "p2p" once both WebRTC game channels are open; otherwise the relay is used. */
  get transport(): "p2p" | "relay" {
    return this.stateChannel?.readyState === "open" && this.inputChannel?.readyState === "open"
      ? "p2p"
      : "relay";
  }

  /**
   * Connect the room-scoped, low-latency Ably relay. Direct WebRTC used to be
   * the only game transport; Ably becomes the game-data transport when
   * configured, while the Cloudflare WebSocket remains the room/signaling
   * channel and the fallback.
   */
  enableAbly(roomCode: string): void {
    const normalized = roomCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(normalized)) return;
    if (this.ablyRoomCode === normalized && this.ably) return;
    this.disableAbly();
    this.ablyRoomCode = normalized;

    try {
      const clientId =
        typeof crypto.randomUUID === "function"
          ? `hook-${crypto.randomUUID()}`
          : `hook-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const ably = createClient({
        authUrl: new URL("/ably-auth", window.location.origin).toString(),
        authMethod: "GET",
        authParams: { room: normalized },
        clientId,
        echoMessages: false,
        transports: ["web_socket", "comet", "xhr_polling"],
      });
      this.ably = ably;
      ably.connection.on((stateChange) => {
        if (this.ably !== ably) return;
        this.ablyReady = stateChange.current === "connected" && this.ablySubscribed;
      });

      const channel = ably.channels.get(`hook-game:${normalized}`);
      this.ablyChannel = channel;
      void channel
        .subscribe((message) => {
          if (this.ablyChannel !== channel || !message?.name) return;
          if (message.name === "snapshot") {
            this.lastSnapshotAt = performance.now();
          }
          if (
            message.name === "snapshot" ||
            message.name === "guestInput" ||
            message.name === "guestAction" ||
            message.name === "guestResetRequest"
          ) {
            this.dispatch(message.name, message.data);
          }
        })
        .then(() => {
          if (this.ably !== ably) return;
          this.ablySubscribed = true;
          if (ably.connection.state === "connected") {
            this.ablyReady = true;
            this.startAblyPing();
          }
        })
        .catch(() => {
          if (this.ably === ably) {
            this.ablyReady = false;
            this.ablySubscribed = false;
          }
        });
    } catch {
      this.disableAbly();
    }
  }

  private startAblyPing(): void {
    void this.pingAbly();
    if (this.ablyPingTimer !== null) return;
    this.ablyPingTimer = window.setInterval(() => {
      void this.pingAbly();
    }, 2000);
  }

  private async pingAbly(): Promise<void> {
    const ably = this.ably;
    if (!ably || !this.ablyReady) return;
    try {
      this.ablyRttMs = await ably.connection.ping();
    } catch {
      // The room fallback remains available if the heartbeat fails.
    }
  }

  private disableAbly(): void {
    if (this.ablyPingTimer !== null) {
      window.clearInterval(this.ablyPingTimer);
      this.ablyPingTimer = null;
    }
    const ably = this.ably;
    const channel = this.ablyChannel;
    this.ably = null;
    this.ablyChannel = null;
    this.ablyRoomCode = null;
    this.ablySubscribed = false;
    this.ablyReady = false;
    this.ablyRttMs = null;
    try {
      channel?.unsubscribe();
    } catch {
      // The channel may already be detached.
    }
    try {
      ably?.close();
    } catch {
      // Closing is best-effort.
    }
  }

  private sendViaWebSocket(event: string, data: unknown): void {
    const socket = this.ws;
    if (!this.connected || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "emit", id: null, event, data }));
  }

  private publishAbly(event: string, data: unknown): boolean {
    const channel = this.ablyChannel;
    if (!channel || !this.ablyReady) return false;
    const name = event === "hostSnapshot" ? "snapshot" : event;
    void channel.publish(name, data).catch(() => {
      this.sendViaWebSocket(event, data);
    });
    return true;
  }

  private startRelayPing(): void {
    this.pingRelay();
    if (this.relayPingTimer !== null) return;
    this.relayPingTimer = window.setInterval(() => this.pingRelay(), 2000);
  }

  private pingRelay(): void {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const started = performance.now();
    this.emit("ping", (result: any) => {
      if (!result?.ok) return;
      const sample = performance.now() - started;
      this.relayRttMs =
        this.relayRttMs === null ? sample : this.relayRttMs + (sample - this.relayRttMs) * 0.35;
      this.maybePreferRelay();
    });
  }

  private maybePreferRelay(): void {
    if (!this.allowRelayFallback) return;
    if (this.transport !== "p2p" || this.connectionPath !== "turn") {
      this.slowTurnSamples = 0;
      return;
    }
    if (this.rttMs === null || this.relayRttMs === null) return;
    // Cloudflare TURN for mainland-China ISPs often routes through the US.
    // If the room WebSocket path is clearly faster, fall back to it instead of
    // keeping a 300ms+ TURN relay for the sake of a green badge.
    if (this.rttMs > 180 && this.relayRttMs + 40 < this.rttMs) {
      this.slowTurnSamples += 1;
      if (this.slowTurnSamples >= 2 && this.peer) {
        this.closePeer();
        this.slowTurnSamples = 0;
      }
    } else {
      this.slowTurnSamples = 0;
    }
  }

  private startPathTracking(): void {
    if (this.pathTimer !== null) return;
    this.pathTimer = window.setInterval(() => {
      void this.refreshConnectionPath();
    }, 1000);
    void this.refreshConnectionPath();
  }

  private async refreshConnectionPath(): Promise<void> {
    const peer = this.peer;
    if (!peer || peer.connectionState === "closed") return;
    try {
      const stats = await peer.getStats();
      const candidates = new Map<string, any>();
      let selected: any = null;
      let fallback: any = null;
      stats.forEach((report: any) => {
        if (report.type === "local-candidate" || report.type === "remote-candidate") {
          candidates.set(report.id, report);
        } else if (report.type === "candidate-pair") {
          if (report.state === "succeeded" && Number.isFinite(report.currentRoundTripTime)) {
            fallback = report;
          }
          if ((report.selected || report.nominated) && report.state === "succeeded") {
            if (!selected || (report.selected && !selected.selected)) selected = report;
          }
        }
      });
      const pair = selected ?? fallback;
      if (!pair) return;
      const local = candidates.get(pair.localCandidateId);
      const remote = candidates.get(pair.remoteCandidateId);
      if (local?.candidateType === "relay" || remote?.candidateType === "relay") {
        this.connectionPath = "turn";
      } else if (local && remote) {
        this.connectionPath = "direct";
      }
      if (Number.isFinite(pair.currentRoundTripTime)) {
        this.rttMs = Math.max(0, (pair.currentRoundTripTime as number) * 1000);
      } else if (
        Number.isFinite(pair.totalRoundTripTime) &&
        Number.isFinite(pair.responsesReceived) &&
        pair.responsesReceived > 0
      ) {
        this.rttMs = Math.max(0, ((pair.totalRoundTripTime as number) / (pair.responsesReceived as number)) * 1000);
      }
      this.maybePreferRelay();
    } catch {
      // getStats is diagnostic only; a failure must not disturb the connection.
    }
  }

  on(event: string, handler: GameSocketHandler): this {
    let handlers = this.handlers.get(event);
    if (!handlers) {
      handlers = new Set();
      this.handlers.set(event, handlers);
    }
    handlers.add(handler);
    return this;
  }

  off(event: string, handler: GameSocketHandler): this {
    this.handlers.get(event)?.delete(handler);
    return this;
  }

  emit(event: string, ...args: any[]): this {
    let ack: ((data: any) => void) | null = null;
    if (args.length > 0 && typeof args[args.length - 1] === "function") {
      ack = args.pop() as (data: any) => void;
    }
    const data = args.length === 0 ? null : args.length === 1 ? args[0] : args;
    if (event === "leaveRoom") {
      this.closePeer();
      this.disableAbly();
    }
    const gameEvent =
      event === "hostSnapshot" ||
      event === "guestInput" ||
      event === "guestAction" ||
      event === "guestResetRequest";
    if (gameEvent && this.ablyReady && this.publishAbly(event, data)) return this;
    const socket = this.ws;
    if (!this.connected || !socket || socket.readyState !== WebSocket.OPEN) {
      if (ack) window.setTimeout(() => ack({ ok: false, error: "尚未连接房间服务器" }), 0);
      return this;
    }

    const ackId = ack ? ++this.ackSeq : null;
    if (ackId === null && this.routeViaPeer(event, data)) return this;
    if (ack && ackId !== null) {
      const timer = window.setTimeout(() => {
        const pending = this.pending.get(ackId);
        if (pending) {
          this.pending.delete(ackId);
          pending.callback({ ok: false, error: "服务器响应超时" });
        }
      }, 10000);
      this.pending.set(ackId, { callback: ack, timer });
    }
    socket.send(JSON.stringify({ type: "emit", id: ackId, event, data }));
    return this;
  }

  close(): void {
    this.closed = true;
    if (this.connectTimer !== null) window.clearTimeout(this.connectTimer);
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.relayPingTimer !== null) {
      window.clearInterval(this.relayPingTimer);
      this.relayPingTimer = null;
    }
    this.relayRttMs = null;
    this.lastSnapshotAt = null;
    this.failPendingAcks();
    this.closePeer();
    this.disableAbly();
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.id = null;
  }

  /**
   * Start (host) or prepare (guest) the direct WebRTC game channel. Signaling
   * still uses the room WebSocket; game events use WebRTC once both channels
   * are open and fall back to the relay if they close.
   */
  beginPeer(isHost: boolean): void {
    void this.startPeer(isHost).catch(() => {});
  }

  private async startPeer(isHost: boolean): Promise<void> {
    if (typeof RTCPeerConnection === "undefined") return;
    // Ably is the low-latency game transport now. Do not keep a parallel TURN
    // allocation open; the Cloudflare WebSocket remains the fallback.
    if (this.ablyRoomCode !== null) return;
    const role = isHost ? "host" : "guest";
    if (this.peer && this.peerRole === role) return;
    if (this.peer) this.closePeer();
    this.peerRole = role;
    this.lastSnapshotAt = null;
    const peer = await this.ensurePeer();
    if (!isHost) return;

    try {
      const state = peer.createDataChannel("state", { ordered: false, maxRetransmits: 0 });
      const input = peer.createDataChannel("input", { ordered: true });
      this.attachStateChannel(state);
      this.attachInputChannel(input);
    } catch {
      return;
    }

    void peer
      .createOffer()
      .then((offer) => peer.setLocalDescription(offer))
      .then(() => {
        if (this.peer === peer && peer.localDescription) {
          this.sendRtcSignal({ kind: "offer", sdp: peer.localDescription });
        }
      })
      .catch(() => {});
  }

  private ensurePeer(): Promise<RTCPeerConnection> {
    if (this.peer) return Promise.resolve(this.peer);
    if (!this.peerPromise) {
      this.peerPromise = this.createPeer().finally(() => {
        this.peerPromise = null;
      });
    }
    return this.peerPromise;
  }

  private loadIceServers(): Promise<RTCIceServer[]> {
    if (!this.iceServersPromise) {
      this.iceServersPromise = fetch("/turn", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) return ICE_SERVERS;
          const payload = (await response.json()) as { iceServers?: RTCIceServer[] };
          return Array.isArray(payload.iceServers) && payload.iceServers.length
            ? payload.iceServers
            : ICE_SERVERS;
        })
        .catch(() => ICE_SERVERS);
    }
    return this.iceServersPromise;
  }

  private async createPeer(): Promise<RTCPeerConnection> {
    const iceServers = await this.loadIceServers();
    if (this.peerRole === null) throw new Error("Peer setup was cancelled");
    if (this.peer) return this.peer;
    const forceRelay = new URLSearchParams(window.location.search).get("ice") === "relay";
    const peer = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: forceRelay ? "relay" : "all",
    });
    this.peer = peer;
    this.startPathTracking();

    peer.onicecandidate = (event) => {
      if (!event.candidate) return;
      try {
        this.sendRtcSignal({ kind: "ice", candidate: event.candidate.toJSON() });
      } catch {
        // Ignore candidates that cannot be serialized; another candidate may still work.
      }
    };
    peer.ondatachannel = (event) => {
      if (event.channel.label === "state") this.attachStateChannel(event.channel);
      else if (event.channel.label === "input") this.attachInputChannel(event.channel);
    };
    peer.onconnectionstatechange = () => {
      if (this.peer === peer && (peer.connectionState === "failed" || peer.connectionState === "closed")) {
        this.closePeer();
      }
    };
    return peer;
  }

  private async handleRtcSignal(signal: any): Promise<void> {
    if (!signal || typeof signal.kind !== "string") return;

    if (signal.kind === "offer") {
      if (this.peerRole === "host") return;
      this.peerRole = "guest";
      const peer = await this.ensurePeer();
      await peer.setRemoteDescription(signal.sdp);
      await this.flushPendingCandidates();
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      if (this.peer === peer && peer.localDescription) {
        this.sendRtcSignal({ kind: "answer", sdp: peer.localDescription });
      }
      return;
    }

    if (signal.kind === "answer") {
      if (this.peerRole !== "host" || !this.peer) return;
      const peer = this.peer;
      await peer.setRemoteDescription(signal.sdp);
      await this.flushPendingCandidates();
      return;
    }

    if (signal.kind === "ice") {
      const candidate = signal.candidate as RTCIceCandidateInit | undefined;
      if (!candidate) return;
      const peer = this.peer;
      if (!peer || !peer.remoteDescription) {
        this.pendingCandidates.push(candidate);
        return;
      }
      await peer.addIceCandidate(candidate).catch(() => {});
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    const peer = this.peer;
    if (!peer || !peer.remoteDescription) return;
    const candidates = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of candidates) {
      await peer.addIceCandidate(candidate).catch(() => {});
    }
  }

  private attachStateChannel(channel: RTCDataChannel): void {
    this.stateChannel = channel;
    channel.onclose = () => {
      if (this.stateChannel === channel) this.stateChannel = null;
    };
    channel.onerror = () => {
      if (this.stateChannel === channel) this.stateChannel = null;
    };
    channel.onmessage = (event) => {
      if (this.stateChannel !== channel || this.peerRole !== "guest") return;
      this.handlePeerMessage(event.data);
    };
  }

  private attachInputChannel(channel: RTCDataChannel): void {
    this.inputChannel = channel;
    channel.onclose = () => {
      if (this.inputChannel === channel) this.inputChannel = null;
    };
    channel.onerror = () => {
      if (this.inputChannel === channel) this.inputChannel = null;
    };
    channel.onmessage = (event) => {
      if (this.inputChannel !== channel || this.peerRole !== "host") return;
      this.handlePeerMessage(event.data);
    };
  }

  private handlePeerMessage(data: unknown): void {
    let message: any;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!message || typeof message.event !== "string") return;
    if (message.event === "snapshot") {
      this.lastSnapshotAt = performance.now();
    }
    if (
      message.event === "snapshot" ||
      message.event === "guestInput" ||
      message.event === "guestAction" ||
      message.event === "guestResetRequest"
    ) {
      this.dispatch(message.event, message.data);
    }
  }

  private routeViaPeer(event: string, data: unknown): boolean {
    if (event === "hostSnapshot" && this.stateChannel?.readyState === "open") {
      return this.sendPeerMessage(this.stateChannel, { event: "snapshot", data });
    }
    if (
      (event === "guestInput" ||
        event === "guestAction" ||
        event === "guestResetRequest") &&
      this.inputChannel?.readyState === "open"
    ) {
      return this.sendPeerMessage(this.inputChannel, { event, data });
    }
    return false;
  }

  private sendPeerMessage(channel: RTCDataChannel, message: unknown): boolean {
    try {
      channel.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private sendRtcSignal(signal: unknown): void {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "emit", id: null, event: "rtcSignal", data: signal }));
  }

  private closePeer(): void {
    const peer = this.peer;
    const state = this.stateChannel;
    const input = this.inputChannel;
    if (this.pathTimer !== null) {
      window.clearInterval(this.pathTimer);
      this.pathTimer = null;
    }
    this.peer = null;
    this.stateChannel = null;
    this.inputChannel = null;
    this.peerRole = null;
    this.pendingCandidates = [];
    this.connectionPath = "none";
    this.rttMs = null;
    this.lastSnapshotAt = null;
    this.slowTurnSamples = 0;
    try {
      state?.close();
    } catch {
      // The channel may already be closed.
    }
    try {
      input?.close();
    } catch {
      // The channel may already be closed.
    }
    try {
      peer?.close();
    } catch {
      // The connection may already be closed.
    }
  }

  private connect(): void {
    if (this.closed) return;
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.connectionAttempts = 0;
    };
    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      let message: any;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      if (message.type === "hello") {
        this.id = typeof message.id === "string" ? message.id : null;
        this.connected = true;
        this.startRelayPing();
        this.dispatch("connect", undefined);
      } else if (message.type === "ack") {
        const pending = this.pending.get(message.id);
        if (pending) {
          window.clearTimeout(pending.timer);
          this.pending.delete(message.id);
          pending.callback(message.data);
        }
      } else if (message.type === "event" && typeof message.event === "string") {
        if (message.event === "rtcSignal") {
          void this.handleRtcSignal(message.data).catch(() => {});
          return;
        }
        if (message.event === "snapshot" && this.stateChannel?.readyState === "open") return;
        if (
          (message.event === "guestInput" ||
            message.event === "guestAction" ||
            message.event === "guestResetRequest") &&
          this.inputChannel?.readyState === "open"
        ) {
          return;
        }
        if (message.event === "roomClosed" || message.event === "peerLeft") {
          this.closePeer();
          this.disableAbly();
        }
        if (message.event === "snapshot") {
          this.lastSnapshotAt = performance.now();
        }
        this.dispatch(message.event, message.data);
      }
    };
    socket.onerror = () => {
      if (this.ws !== socket) return;
      if (!this.connected) this.dispatch("connect_error", undefined);
    };
    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.connected = false;
      this.id = null;
      this.closePeer();
      this.failPendingAcks();
      this.dispatch("disconnect", undefined);
      if (!this.closed) this.scheduleReconnect();
    };
  }

  private dispatch(event: string, data: unknown): void {
    const handlers = this.handlers.get(event);
    if (!handlers) return;
    for (const handler of [...handlers]) handler(data);
  }

  private failPendingAcks(): void {
    for (const [id, pending] of this.pending) {
      window.clearTimeout(pending.timer);
      pending.callback({ ok: false, error: "与房间服务器的连接已断开" });
      this.pending.delete(id);
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = Math.min(5000, 800 + this.connectionAttempts * 700);
    this.connectionAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}

export interface GameContext {
  mode: GameMode;
  socket?: GameSocket;
  roomCode?: string;
  localIndex: number;
}

export interface RoomPlayer {
  id: string;
  slot: 0 | 1;
  role: "host" | "guest";
}

export interface PublicRoom {
  code: string;
  hostId: string;
  guestId: string | null;
  started: boolean;
  players: RoomPlayer[];
}

export interface PlayerInput {
  moveX: number;
  moveY: number;
  aimAngle: number;
  targetX: number;
  targetY: number;
  roundId: number;
  reviveHeld: boolean;
  pointerHeld: boolean;
  weapon?: WeaponId;
}

export type GuestActionType =
  | "pointerDown"
  | "pointerUp"
  | "dash"
  | "melee"
  | "reload"
  | "switchWeapon";

export interface GuestAction {
  type: GuestActionType;
  weapon?: WeaponId;
  aimAngle?: number;
  targetX?: number;
  targetY?: number;
  originX?: number;
  originY?: number;
  roundId?: number;
  seq?: number;
  perfectRelease?: boolean;
}

export type SnapshotHookTarget = "enemy" | "crate" | "anchor" | null;

export interface SnapshotPlayer {
  x: number;
  y: number;
  aimAngle: number;
  hp: number;
  invuln: number;
  downed: boolean;
  reviveProgress: number;
  hookState: "idle" | "flying" | "attached" | "returning";
  hookX: number;
  hookY: number;
  hookTarget: SnapshotHookTarget;
  meleeAnim: number;
  meleeAngle: number;
  enemyBiteWindup: number;
  weapon: WeaponId;
  ammo: number;
  reloadTimer: number;
}

export interface SnapshotObject {
  x: number;
  y: number;
  state: "free" | "attached" | "thrown" | "recycled";
  alive: boolean;
}

export interface SnapshotEnemy extends SnapshotObject {
  hp: number;
  maxHp: number;
  rootTime: number;
}

export interface SnapshotCrate extends SnapshotObject {}

export interface GameSnapshot {
  t: number;
  roundId: number;
  lastGuestActionSeq: number;
  players: SnapshotPlayer[];
  enemy: SnapshotEnemy;
  crate: SnapshotCrate;
  score: number;
  rating: string;
  remainingTime: number;
  gameOver: boolean;
  roundReason: "time" | "dead" | null;
  shots: number;
  hookHits: number;
  kills: number;
  hitsTaken: number;
  perfectThrows: number;
}
