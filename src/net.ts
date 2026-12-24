import type { Socket } from "socket.io-client";

export type GameMode = "solo" | "host" | "guest";

export interface GameContext {
  mode: GameMode;
  socket?: Socket;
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
