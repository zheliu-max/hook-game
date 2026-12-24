export type GameMode = "solo" | "host" | "guest";

type GameSocketHandler = (data: any) => void;

/**
 * Socket.IO-shaped client over a single WebSocket connection.
 * The server groups connections into rooms and relays the exact same events
 * the old Socket.IO server used, so game code does not need to know the transport.
 */
export class GameSocket {
  connected = false;
  id: string | null = null;

  private ws: WebSocket | null = null;
  private handlers = new Map<string, Set<GameSocketHandler>>();
  private pending = new Map<number, { callback: (data: unknown) => void; timer: number }>();
  private ackSeq = 0;
  private reconnectTimer: number | null = null;
  private connectTimer: number | null = null;
  private connectionAttempts = 0;
  private closed = false;

  constructor() {
    this.connectTimer = window.setTimeout(() => this.connect(), 0);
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
    const socket = this.ws;
    if (!this.connected || !socket || socket.readyState !== WebSocket.OPEN) {
      if (ack) window.setTimeout(() => ack({ ok: false, error: "尚未连接房间服务器" }), 0);
      return this;
    }

    const ackId = ack ? ++this.ackSeq : null;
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
    this.failPendingAcks();
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.id = null;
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
        this.dispatch("connect", undefined);
      } else if (message.type === "ack") {
        const pending = this.pending.get(message.id);
        if (pending) {
          window.clearTimeout(pending.timer);
          this.pending.delete(message.id);
          pending.callback(message.data);
        }
      } else if (message.type === "event" && typeof message.event === "string") {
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
}

export type GuestActionType = "pointerDown" | "pointerUp" | "dash" | "melee";

export interface GuestAction {
  type: GuestActionType;
  aimAngle?: number;
  targetX?: number;
  targetY?: number;
  originX?: number;
  originY?: number;
  roundId?: number;
  seq?: number;
}

export type SnapshotHookTarget = "enemy" | "crate" | null;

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
}
