import Phaser from "phaser";
import { Sfx } from "./Sfx";
import type {
  GameContext,
  GameSnapshot,
  GuestAction,
  PlayerInput,
  SnapshotHookTarget,
  SnapshotPlayer,
  WeaponId,
} from "./net";

const WIDTH = 1280;
const HEIGHT = 720;

const ARENA = new Phaser.Geom.Rectangle(40, 96, 1200, 594);
const HAZARD = new Phaser.Geom.Rectangle(1000, 130, 205, 135);

const ROUND_TIME = 30;
const HOOK_RANGE = 440;
const HOOK_SPEED = 1700;
const PLAYER_SPEED = 250;
const PLAYER_RADIUS = 16;
const ENEMY_SPEED = 78;
const ENEMY_RADIUS = 18;
const ENEMY_BITE_RANGE = 84;
const ENEMY_BITE_WINDUP = 0.4;
const WALL_DAMAGE_SPEED = 520;
const WALL_KILL_SPEED = 1000;
const CRATE_RADIUS = 19;
const ANCHOR_POS = { x: 238, y: 168 };
const ANCHOR_RADIUS = 28;
const ANCHOR_PULL_SPEED = 760;
const ANCHOR_STOP_DISTANCE = 34;
const REEL_READY_DISTANCE = 58;
const PERFECT_WINDOW = 0.15;
const PERFECT_RELEASE_BONUS = 15;
const THROW_PERFECT_MULTIPLIER = 1.25;

// 2.5D presentation: the gameplay plane stays 2D, but is drawn as a tilted trapezoid.
const VIEW_TOP_Y = 134;
const VIEW_BOTTOM_Y = 650;
const VIEW_TOP_WIDTH = 1000;
const VIEW_BOTTOM_WIDTH = 1200;
const VIEW_CENTER_X = WIDTH / 2;
const VIEW_GROUND_Y_SCALE = 0.62;

const FONT = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';

type HookState = "idle" | "flying" | "attached" | "returning";
type ObjectState = "free" | "attached" | "thrown" | "recycled";
type ObjectKind = "enemy" | "crate" | "anchor";
type KillMethod = "furnace" | "wall" | "melee" | "nail";

interface WeaponDefinition {
  id: WeaponId;
  name: string;
  range: number;
  coneDeg: number;
  damage: number;
  knockback: number;
  cooldown: number;
  melee: boolean;
  maxAmmo: number;
  reloadTime: number;
  rootTime: number;
}

const WEAPON_ORDER: WeaponId[] = ["crowbar", "fork", "nailgun", "netgun"];
const WEAPON_DEFS: Record<WeaponId, WeaponDefinition> = {
  crowbar: {
    id: "crowbar",
    name: "撬棍",
    range: 65,
    coneDeg: 58,
    damage: 1,
    knockback: 520,
    cooldown: 0.38,
    melee: true,
    maxAmmo: 0,
    reloadTime: 0,
    rootTime: 0,
  },
  fork: {
    id: "fork",
    name: "长柄叉",
    range: 128,
    coneDeg: 58,
    damage: 1,
    knockback: 800,
    cooldown: 0.58,
    melee: true,
    maxAmmo: 0,
    reloadTime: 0,
    rootTime: 0,
  },
  nailgun: {
    id: "nailgun",
    name: "射钉枪",
    range: 320,
    coneDeg: 12,
    damage: 1,
    knockback: 160,
    cooldown: 0.5,
    melee: false,
    maxAmmo: 6,
    reloadTime: 1.2,
    rootTime: 0,
  },
  netgun: {
    id: "netgun",
    name: "网枪",
    range: 280,
    coneDeg: 16,
    damage: 0,
    knockback: 0,
    cooldown: 1.1,
    melee: false,
    maxAmmo: 0,
    reloadTime: 0,
    rootTime: 1.4,
  },
};

function isWeaponId(value: unknown): value is WeaponId {
  return typeof value === "string" && (WEAPON_ORDER as string[]).includes(value);
}

interface GrabObject {
  kind: ObjectKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  mass: number;
  state: ObjectState;
  alive: boolean;
  throwTimer: number;
  respawnTimer: number;
  hp: number;
  maxHp: number;
  impactCooldown: number;
  rootTime: number;
}

interface GamePlayer {
  index: number;
  x: number;
  y: number;
  hp: number;
  invuln: number;
  dashTime: number;
  dashCooldown: number;
  dashDx: number;
  dashDy: number;
  aimAngle: number;
  aimTargetX: number;
  aimTargetY: number;
  downed: boolean;
  reviveProgress: number;
  reviveHeld: boolean;
  pointerHeld: boolean;
  hookState: HookState;
  hookX: number;
  hookY: number;
  hookVx: number;
  hookVy: number;
  hookTarget: GrabObject | null;
  meleeCooldown: number;
  meleeAnim: number;
  meleeAngle: number;
  enemyBiteWindup: number;
  weapon: WeaponId;
  ammo: number;
  reloadTimer: number;
  perfectWindow: number;
  reelReady: boolean;
}

const ENEMY_SPAWNS = [
  { x: 700, y: 450 },
  { x: 620, y: 560 },
  { x: 360, y: 220 },
];
const CRATE_SPAWN = { x: 480, y: 330 };
const PLAYER_SPAWN = { x: 300, y: 430 };
const SECOND_PLAYER_SPAWN = { x: 300, y: 560 };
const REVIVE_RANGE = 78;
const REVIVE_TIME = 1.2;
const MELEE_ANIM = 0.16;
const HOOK_PREDICTION_TIMEOUT = 2.5;
const SNAPSHOT_INTERVAL = 1 / 30;
const REMOTE_DIRECT_INTERPOLATION_DELAY_MS = 180;
const REMOTE_TURN_INTERPOLATION_DELAY_MS = 260;
const REMOTE_UNKNOWN_INTERPOLATION_DELAY_MS = 220;
const REMOTE_RELAY_INTERPOLATION_DELAY_MS = 340;
const REMOTE_ABLY_INTERPOLATION_DELAY_MS = 160;
const SNAPSHOT_BUFFER_MS = 1000;

interface SnapshotPositions {
  players: Array<{ x: number; y: number; hookX: number; hookY: number }>;
  enemy: { x: number; y: number };
  crate: { x: number; y: number };
}

interface BufferedSnapshot {
  receivedAt: number;
  snapshot: GameSnapshot;
}

function positionsFromSnapshot(snapshot: GameSnapshot): SnapshotPositions {
  return {
    players: snapshot.players.map((player) => ({
      x: player.x,
      y: player.y,
      hookX: player.hookX,
      hookY: player.hookY,
    })),
    enemy: { x: snapshot.enemy.x, y: snapshot.enemy.y },
    crate: { x: snapshot.crate.x, y: snapshot.crate.y },
  };
}

function interpolatePositions(a: GameSnapshot, b: GameSnapshot, t: number): SnapshotPositions {
  return {
    players: a.players.map((player, index) => {
      const next = b.players[index] ?? player;
      return {
        x: player.x + (next.x - player.x) * t,
        y: player.y + (next.y - player.y) * t,
        hookX: player.hookX + (next.hookX - player.hookX) * t,
        hookY: player.hookY + (next.hookY - player.hookY) * t,
      };
    }),
    enemy: {
      x: a.enemy.x + (b.enemy.x - a.enemy.x) * t,
      y: a.enemy.y + (b.enemy.y - a.enemy.y) * t,
    },
    crate: {
      x: a.crate.x + (b.crate.x - a.crate.x) * t,
      y: a.crate.y + (b.crate.y - a.crate.y) * t,
    },
  };
}

export class GrayboxScene extends Phaser.Scene {
  private bg!: Phaser.GameObjects.Graphics;
  private groundGfx!: Phaser.GameObjects.Graphics;
  private gfx!: Phaser.GameObjects.Graphics;
  private titleText!: Phaser.GameObjects.Text;
  private objectiveText!: Phaser.GameObjects.Text;
  private controlsText!: Phaser.GameObjects.Text;
  private weaponText!: Phaser.GameObjects.Text;
  private scoreText!: Phaser.GameObjects.Text;
  private ratingText!: Phaser.GameObjects.Text;
  private hpText!: Phaser.GameObjects.Text;
  private timerText!: Phaser.GameObjects.Text;
  private bestText!: Phaser.GameObjects.Text;
  private biteText!: Phaser.GameObjects.Text;
  private reviveText!: Phaser.GameObjects.Text;
  private overlay!: Phaser.GameObjects.Rectangle;
  private gameOverText!: Phaser.GameObjects.Text;

  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private sfx = new Sfx();
  private context: GameContext = { mode: "solo", localIndex: 0 };
  private players: GamePlayer[] = [];
  private pointerMoved = false;
  private guestInput: PlayerInput = {
    moveX: 0,
    moveY: 0,
    aimAngle: 0,
    targetX: 640,
    targetY: 360,
    roundId: 0,
    reviveHeld: false,
    pointerHeld: false,
    weapon: "crowbar",
  };
  private latestSnapshot: GameSnapshot | null = null;
  private snapshotBuffer: BufferedSnapshot[] = [];
  private lastFxSnapshot: GameSnapshot | null = null;
  private roundId = 0;
  private guestActionSeq = 0;
  private lastGuestActionSeq = -1;
  private guestHookPredictionActive = false;
  private guestHookPredictionSeq = 0;
  private guestHookPredictionTime = 0;
  private guestHookPredictionTravel = 0;
  private snapshotAccumulator = 0;
  private inputAccumulator = 0;
  private hostClockOffset: number | null = null;
  private interpolationUnderruns = 0;
  private networkCleanup: Array<() => void> = [];

  private enemy: GrabObject = {
    kind: "enemy",
    x: 700,
    y: 450,
    vx: 0,
    vy: 0,
    radius: ENEMY_RADIUS,
    mass: 1,
    state: "free",
    alive: true,
    throwTimer: 0,
    respawnTimer: 0,
    hp: 2,
    maxHp: 2,
    impactCooldown: 0,
    rootTime: 0,
  };

  private crate: GrabObject = {
    kind: "crate",
    x: CRATE_SPAWN.x,
    y: CRATE_SPAWN.y,
    vx: 0,
    vy: 0,
    radius: CRATE_RADIUS,
    mass: 2.2,
    state: "free",
    alive: true,
    throwTimer: 0,
    respawnTimer: 0,
    hp: 0,
    maxHp: 0,
    impactCooldown: 0,
    rootTime: 0,
  };

  private anchor: GrabObject = {
    kind: "anchor",
    x: ANCHOR_POS.x,
    y: ANCHOR_POS.y,
    vx: 0,
    vy: 0,
    radius: ANCHOR_RADIUS,
    mass: 999,
    state: "free",
    alive: true,
    throwTimer: 0,
    respawnTimer: 0,
    hp: 0,
    maxHp: 0,
    impactCooldown: 0,
    rootTime: 0,
  };

  private score = 0;
  private rating = "D";
  private remainingTime = ROUND_TIME;
  private gameOver = false;
  private roundReason: "time" | "dead" | null = null;
  private shots = 0;
  private hookHits = 0;
  private kills = 0;
  private hitsTaken = 0;
  private perfectThrows = 0;
  private bestScore = 0;
  private paused = false;

  constructor() {
    super("graybox");
  }

  private projectWorld(x: number, y: number, z = 0): { x: number; y: number; scale: number } {
    const u = (x - ARENA.left) / ARENA.width;
    const v = (y - ARENA.top) / ARENA.height;
    const width = VIEW_TOP_WIDTH + (VIEW_BOTTOM_WIDTH - VIEW_TOP_WIDTH) * v;
    const scale = width / ARENA.width;
    return {
      x: VIEW_CENTER_X + (u - 0.5) * width,
      y: VIEW_TOP_Y + v * (VIEW_BOTTOM_Y - VIEW_TOP_Y) - z * scale,
      scale,
    };
  }

  private screenToWorld(screenX: number, screenY: number): { x: number; y: number } {
    const v = Phaser.Math.Clamp(
      (screenY - VIEW_TOP_Y) / (VIEW_BOTTOM_Y - VIEW_TOP_Y),
      0,
      1,
    );
    const width = VIEW_TOP_WIDTH + (VIEW_BOTTOM_WIDTH - VIEW_TOP_WIDTH) * v;
    const u = Phaser.Math.Clamp((screenX - VIEW_CENTER_X) / width + 0.5, 0, 1);
    return {
      x: ARENA.left + u * ARENA.width,
      y: ARENA.top + v * ARENA.height,
    };
  }

  private projectedPoints(points: Array<[number, number]>, z = 0): Phaser.Geom.Point[] {
    return points.map(([x, y]) => {
      const p = this.projectWorld(x, y, z);
      return new Phaser.Geom.Point(p.x, p.y);
    });
  }

  private arenaFloorPolygon(): Phaser.Geom.Point[] {
    return this.projectedPoints([
      [ARENA.left, ARENA.top],
      [ARENA.right, ARENA.top],
      [ARENA.right, ARENA.bottom],
      [ARENA.left, ARENA.bottom],
    ]);
  }

  private applyGroundMask(): void {
    const shape = this.make.graphics({ x: 0, y: 0 });
    shape.setVisible(false);
    shape.fillStyle(0xffffff, 1);
    shape.fillPoints(this.arenaFloorPolygon(), true);
    this.groundGfx.setMask(shape.createGeometryMask());
  }

  create(): void {
    this.context =
      (window as unknown as { __hookContext?: GameContext }).__hookContext ?? {
        mode: "solo",
        localIndex: 0,
      };

    this.cameras.main.setBackgroundColor("#070c14");
    try {
      this.bestScore = Number(window.localStorage.getItem("hook-graybox-best") ?? "0") || 0;
    } catch {
      this.bestScore = 0;
    }
    this.bg = this.add.graphics().setDepth(0);
    this.groundGfx = this.add.graphics().setDepth(1);
    this.gfx = this.add.graphics().setDepth(3);
    this.setupPlayers();
    this.createStaticBackground();
    this.applyGroundMask();
    this.createHud();
    this.createInput();
    this.resetGame();
    this.attachNetworking();

    if (this.context.mode === "solo") {
      window.addEventListener("blur", () => {
        this.paused = true;
      });
      window.addEventListener("focus", () => {
        this.paused = false;
      });
      document.addEventListener("visibilitychange", () => {
        this.paused = document.hidden;
      });
    }

    // Expose tiny debug hooks for the developer/tester. These do not affect play.
    (window as unknown as { __hookDebug?: () => unknown }).__hookDebug = () => this.getDebugState();
    (window as unknown as { __hookScene?: GrayboxScene }).__hookScene = this;
  }

  private createPlayer(index: number, spawn: { x: number; y: number }): GamePlayer {
    return {
      index,
      x: spawn.x,
      y: spawn.y,
      hp: 3,
      invuln: 0,
      dashTime: 0,
      dashCooldown: 0,
      dashDx: 1,
      dashDy: 0,
      aimAngle: 0,
      aimTargetX: spawn.x + 100,
      aimTargetY: spawn.y,
      downed: false,
      reviveProgress: 0,
      reviveHeld: false,
      pointerHeld: false,
      hookState: "idle",
      hookX: spawn.x,
      hookY: spawn.y,
      hookVx: 0,
      hookVy: 0,
      hookTarget: null,
      meleeCooldown: 0,
      meleeAnim: 0,
      meleeAngle: 0,
      enemyBiteWindup: 0,
      weapon: "crowbar",
      ammo: WEAPON_DEFS.nailgun.maxAmmo,
      reloadTimer: 0,
      perfectWindow: 0,
      reelReady: false,
    };
  }

  private setupPlayers(): void {
    this.players = [this.createPlayer(0, PLAYER_SPAWN)];
    if (this.context.mode !== "solo") {
      this.players.push(this.createPlayer(1, SECOND_PLAYER_SPAWN));
    }
  }

  private get localPlayer(): GamePlayer {
    return this.players[this.context.localIndex] ?? this.players[0];
  }

  private isAuthority(): boolean {
    return this.context.mode !== "guest";
  }

  private isOnline(): boolean {
    return this.context.mode !== "solo";
  }

  private socket() {
    return this.context.socket;
  }

  private sendGuestAction(type: GuestAction["type"]): number {
    if (this.context.mode !== "guest") return -1;
    const local = this.localPlayer;
    const target = this.getPointerWorld();
    this.guestActionSeq += 1;
    const seq = this.guestActionSeq;
    this.socket()?.emit("guestAction", {
      type,
      weapon: local.weapon,
      aimAngle: Phaser.Math.Angle.Between(local.x, local.y, target.x, target.y),
      targetX: target.x,
      targetY: target.y,
      originX: local.x,
      originY: local.y,
      roundId: this.roundId,
      seq,
      perfectRelease: type === "pointerUp" ? local.perfectWindow > 0 : undefined,
    } satisfies GuestAction);
    return seq;
  }

  private attachNetworking(): void {
    const socket = this.socket();
    if (!socket || this.context.mode === "solo") return;

    if (this.context.mode === "host") {
      const onGuestInput = (input: PlayerInput) => {
        this.guestInput = {
          moveX: Phaser.Math.Clamp(Number(input?.moveX) || 0, -1, 1),
          moveY: Phaser.Math.Clamp(Number(input?.moveY) || 0, -1, 1),
          aimAngle: Number.isFinite(input?.aimAngle) ? input.aimAngle : 0,
          targetX: Number.isFinite(input?.targetX) ? input.targetX : 640,
          targetY: Number.isFinite(input?.targetY) ? input.targetY : 360,
          roundId: Number.isFinite(input?.roundId) ? (input.roundId as number) : -1,
          reviveHeld: Boolean(input?.reviveHeld),
          pointerHeld: Boolean(input?.pointerHeld),
          weapon: isWeaponId(input?.weapon) ? input.weapon : this.guestInput.weapon,
        };
      };
      const onGuestAction = (action: GuestAction) => {
        const guest = this.players[1];
        if (!guest) return;
        if (Number.isFinite(action.roundId) && action.roundId !== this.roundId) return;
        if (Number.isFinite(action.seq)) {
          this.lastGuestActionSeq = action.seq as number;
        }
        if (isWeaponId(action.weapon)) {
          guest.weapon = action.weapon;
          this.guestInput.weapon = action.weapon;
        }
        if (Number.isFinite(action.originX) && Number.isFinite(action.originY)) {
          guest.x = Phaser.Math.Clamp(
            action.originX as number,
            ARENA.left + PLAYER_RADIUS,
            ARENA.right - PLAYER_RADIUS,
          );
          guest.y = Phaser.Math.Clamp(
            action.originY as number,
            ARENA.top + PLAYER_RADIUS,
            ARENA.bottom - PLAYER_RADIUS,
          );
        }
        if (Number.isFinite(action.targetX) && Number.isFinite(action.targetY)) {
          let targetX = action.targetX as number;
          let targetY = action.targetY as number;
          // A guest click is aimed at the enemy's position from one RTT ago. If the
          // click is near a grabbable object, resolve that starter shot against the
          // host's current object position. Throws are left untouched so the player
          // still controls the release direction.
          if (action.type === "pointerDown" || action.type === "melee") {
            const candidates =
              action.type === "melee"
                ? [this.enemy]
                : [this.enemy, this.crate, this.anchor];
            let best: GrabObject | null = null;
            let bestDistance = Number.POSITIVE_INFINITY;
            for (const candidate of candidates) {
              if (!candidate.alive || candidate.state !== "free") continue;
              const distance = Phaser.Math.Distance.Between(targetX, targetY, candidate.x, candidate.y);
              if (distance <= candidate.radius + 70 && distance < bestDistance) {
                best = candidate;
                bestDistance = distance;
              }
            }
            if (best) {
              targetX = best.x;
              targetY = best.y;
            }
          }
          guest.aimTargetX = targetX;
          guest.aimTargetY = targetY;
        } else if (Number.isFinite(action.aimAngle)) {
          guest.aimAngle = action.aimAngle as number;
        }
        if (
          Number.isFinite(action.targetX) &&
          Number.isFinite(action.targetY) &&
          Number.isFinite(guest.aimTargetX) &&
          Number.isFinite(guest.aimTargetY)
        ) {
          guest.aimAngle = Phaser.Math.Angle.Between(
            guest.x,
            guest.y,
            guest.aimTargetX,
            guest.aimTargetY,
          );
        } else if (Number.isFinite(action.aimAngle)) {
          guest.aimAngle = action.aimAngle as number;
        }
        if (action.type === "pointerDown") {
          guest.pointerHeld = true;
          this.tryStartHook(guest, guest.aimAngle);
        } else if (action.type === "pointerUp") {
          guest.pointerHeld = false;
          this.onPointerUp(guest, Boolean(action.perfectRelease));
        } else if (action.type === "dash") {
          this.performDash(guest, this.guestInput.moveX, this.guestInput.moveY);
        } else if (action.type === "melee") {
          this.tryWeaponAttack(guest);
        } else if (action.type === "reload") {
          this.startReload(guest);
        }
      };
      const onGuestResetRequest = () => {
        this.resetGame();
        this.sendSnapshot();
      };
      socket.on("guestInput", onGuestInput);
      socket.on("guestAction", onGuestAction);
      socket.on("guestResetRequest", onGuestResetRequest);
      this.networkCleanup.push(() => {
        socket.off("guestInput", onGuestInput);
        socket.off("guestAction", onGuestAction);
        socket.off("guestResetRequest", onGuestResetRequest);
      });
    } else {
      const onSnapshot = (snapshot: GameSnapshot) => {
        if (!this.queueSnapshot(snapshot)) return;
        if (Number.isFinite(snapshot.lastGuestActionSeq)) {
          this.lastGuestActionSeq = snapshot.lastGuestActionSeq;
        }
        this.playGuestSnapshotEffects(snapshot);
        this.latestSnapshot = snapshot;
      };
      socket.on("snapshot", onSnapshot);
      this.networkCleanup.push(() => socket.off("snapshot", onSnapshot));
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      for (const cleanup of this.networkCleanup) cleanup();
      this.networkCleanup = [];
    });
  }

  private makeSnapshot(): GameSnapshot {
    return {
      t: this.time.now,
      roundId: this.roundId,
      lastGuestActionSeq: this.lastGuestActionSeq,
      players: this.players.map(
        (player): SnapshotPlayer => ({
          x: player.x,
          y: player.y,
          aimAngle: player.aimAngle,
          hp: player.hp,
          invuln: player.invuln,
          downed: player.downed,
          reviveProgress: player.reviveProgress,
          hookState: player.hookState,
          hookX: player.hookX,
          hookY: player.hookY,
          hookTarget: (player.hookTarget?.kind ?? null) as SnapshotHookTarget,
          meleeAnim: player.meleeAnim,
          meleeAngle: player.meleeAngle,
          enemyBiteWindup: player.enemyBiteWindup,
          weapon: player.weapon,
          ammo: player.ammo,
          reloadTimer: player.reloadTimer,
        }),
      ),
      enemy: {
        x: this.enemy.x,
        y: this.enemy.y,
        state: this.enemy.state,
        alive: this.enemy.alive,
        hp: this.enemy.hp,
        maxHp: this.enemy.maxHp,
        rootTime: this.enemy.rootTime,
      },
      crate: {
        x: this.crate.x,
        y: this.crate.y,
        state: this.crate.state,
        alive: this.crate.alive,
      },
      score: this.score,
      rating: this.rating,
      remainingTime: this.remainingTime,
      gameOver: this.gameOver,
      roundReason: this.roundReason,
      shots: this.shots,
      hookHits: this.hookHits,
      kills: this.kills,
      hitsTaken: this.hitsTaken,
      perfectThrows: this.perfectThrows,
    };
  }

  private sendSnapshot(): void {
    if (this.context.mode !== "host") return;
    this.socket()?.emit("hostSnapshot", this.makeSnapshot());
  }

  private sendSnapshots(dt: number): void {
    if (this.context.mode !== "host") return;
    this.snapshotAccumulator += dt;
    while (this.snapshotAccumulator >= SNAPSHOT_INTERVAL) {
      this.snapshotAccumulator -= SNAPSHOT_INTERVAL;
      this.sendSnapshot();
    }
  }

  private queueSnapshot(snapshot: GameSnapshot): boolean {
    const last = this.snapshotBuffer[this.snapshotBuffer.length - 1];
    if (last) {
      if (snapshot.roundId < last.snapshot.roundId) return false;
      if (snapshot.roundId > last.snapshot.roundId) {
        this.snapshotBuffer = [];
      } else if (snapshot.t <= last.snapshot.t) {
        // State snapshots use a partially reliable channel. A late frame from
        // before a newer one must not roll the guest's simulated state back.
        return false;
      }
    }
    const now = performance.now();
    const clockSample = snapshot.t - now;
    if (this.hostClockOffset === null) {
      this.hostClockOffset = clockSample;
    } else {
      // Smooth out network-delivery jitter. The estimate is intentionally
      // based on the host's snapshot timestamps, not on when packets arrived.
      this.hostClockOffset += (clockSample - this.hostClockOffset) * 0.05;
    }
    this.snapshotBuffer.push({ receivedAt: now, snapshot });
    while (
      this.snapshotBuffer.length > 1 &&
      this.snapshotBuffer[0].receivedAt < now - SNAPSHOT_BUFFER_MS
    ) {
      this.snapshotBuffer.shift();
    }
    return true;
  }

  /**
   * Guests render remote actors slightly in the past and interpolate between
   * snapshots. The playback clock is based on the host's snapshot timestamps,
   * not local arrival times: network bursts would otherwise compress several
   * host frames into the same instant and make remote actors pause/jump even
   * over a healthy P2P link.
   */
  private getInterpolatedRemotePositions(): SnapshotPositions | null {
    const buffer = this.snapshotBuffer;
    if (buffer.length === 0) return null;

    const socket = this.context.socket;
    let delay: number;
    if (socket?.ablyReady) {
      delay = REMOTE_ABLY_INTERPOLATION_DELAY_MS;
    } else if (socket?.transport !== "p2p") {
      delay = REMOTE_RELAY_INTERPOLATION_DELAY_MS;
    } else if (socket.connectionPath === "turn") {
      delay = REMOTE_TURN_INTERPOLATION_DELAY_MS;
    } else if (socket.connectionPath === "direct") {
      delay = REMOTE_DIRECT_INTERPOLATION_DELAY_MS;
    } else {
      delay = REMOTE_UNKNOWN_INTERPOLATION_DELAY_MS;
    }
    if (this.hostClockOffset === null) {
      return positionsFromSnapshot(buffer[buffer.length - 1].snapshot);
    }
    const renderHostTime = performance.now() + this.hostClockOffset - delay;
    if (buffer.length === 1 || renderHostTime <= buffer[0].snapshot.t) {
      return positionsFromSnapshot(buffer[0].snapshot);
    }

    const last = buffer[buffer.length - 1];
    if (renderHostTime >= last.snapshot.t) {
      this.interpolationUnderruns += 1;
      return positionsFromSnapshot(last.snapshot);
    }

    for (let index = 1; index < buffer.length; index += 1) {
      if (renderHostTime <= buffer[index].snapshot.t) {
        const before = buffer[index - 1];
        const after = buffer[index];
        const span = after.snapshot.t - before.snapshot.t;
        const alpha = span > 0 ? (renderHostTime - before.snapshot.t) / span : 1;
        return interpolatePositions(before.snapshot, after.snapshot, alpha);
      }
    }
    return positionsFromSnapshot(last.snapshot);
  }

  private applySnapshot(
    snapshot: GameSnapshot,
    dt: number,
    localInput?: PlayerInput,
    remotePositions?: SnapshotPositions | null,
  ): void {
    const blend = 1 - Math.exp(-22 * dt);
    const roundChanged = snapshot.roundId !== this.roundId;
    this.roundId = snapshot.roundId;

    for (const player of this.players) {
      const target = snapshot.players[player.index];
      if (!target) continue;

      const previousHp = player.hp;
      const previousDowned = player.downed;
      const isLocal = player.index === this.context.localIndex;
      const remotePosition = isLocal ? undefined : remotePositions?.players[player.index];
      const positionX = remotePosition?.x ?? target.x;
      const positionY = remotePosition?.y ?? target.y;
      const dx = positionX - player.x;
      const dy = positionY - player.y;
      const distance = Math.hypot(dx, dy);

      if (isLocal) {
        if (
          roundChanged ||
          target.downed ||
          target.hp !== previousHp ||
          target.downed !== previousDowned ||
          distance > 700
        ) {
          player.x = target.x;
          player.y = target.y;
        } else if (!localInput) {
          player.x = target.x;
          player.y = target.y;
        }

        if (roundChanged) {
          player.dashTime = 0;
          player.dashCooldown = 0;
          player.meleeCooldown = 0;
          player.meleeAnim = 0;
        }
      } else if (roundChanged || distance > 500) {
        player.x = positionX;
        player.y = positionY;
      } else if (remotePosition) {
        player.x = positionX;
        player.y = positionY;
      } else {
        player.x += dx * blend;
        player.y += dy * blend;
      }

      let keepHookPrediction = false;
      if (isLocal && this.guestHookPredictionActive) {
        if (
          roundChanged ||
          target.downed ||
          target.hp !== previousHp ||
          target.downed !== previousDowned
        ) {
          this.guestHookPredictionActive = false;
        } else if (target.hookState === "attached" || target.hookState === "returning") {
          this.guestHookPredictionActive = false;
        } else if (
          target.hookState === "idle" &&
          snapshot.lastGuestActionSeq >= this.guestHookPredictionSeq
        ) {
          this.guestHookPredictionActive = false;
        } else {
          keepHookPrediction = true;
        }
      }

      player.aimAngle = target.aimAngle;
      player.hp = target.hp;
      player.invuln = target.invuln;
      player.downed = target.downed;
      player.reviveProgress = target.reviveProgress;
      if (!keepHookPrediction) {
        player.hookState = target.hookState;
        player.hookX = remotePosition?.hookX ?? target.hookX;
        player.hookY = remotePosition?.hookY ?? target.hookY;
        player.hookTarget =
          target.hookTarget === "enemy"
            ? this.enemy
            : target.hookTarget === "crate"
              ? this.crate
              : target.hookTarget === "anchor"
                ? this.anchor
                : null;
      }
      if (!isLocal || roundChanged) {
        player.weapon = target.weapon;
        player.ammo = target.ammo;
        player.reloadTimer = target.reloadTimer;
      }
      if (roundChanged) {
        player.perfectWindow = 0;
        player.reelReady = false;
      }
      // The guest predicts its own melee swing locally; don't overwrite it from a
      // host snapshot that arrives late. Remote players' swings still come from snapshots.
      if (!isLocal) {
        player.meleeAnim = target.meleeAnim;
        player.meleeAngle = target.meleeAngle;
      }
      player.enemyBiteWindup = target.enemyBiteWindup;
    }

    const setObjectPosition = (
      object: GrabObject,
      target: { x: number; y: number; state: ObjectState; alive: boolean },
      remotePosition?: { x: number; y: number },
    ) => {
      const positionX = remotePosition?.x ?? target.x;
      const positionY = remotePosition?.y ?? target.y;
      const dx = positionX - object.x;
      const dy = positionY - object.y;
      if (roundChanged || Math.hypot(dx, dy) > 180) {
        object.x = positionX;
        object.y = positionY;
      } else if (remotePosition) {
        object.x = positionX;
        object.y = positionY;
      } else {
        object.x += dx * blend;
        object.y += dy * blend;
      }
      object.state = target.state;
      object.alive = target.alive;
    };

    setObjectPosition(this.enemy, snapshot.enemy, remotePositions?.enemy);
    this.enemy.hp = snapshot.enemy.hp;
    this.enemy.maxHp = snapshot.enemy.maxHp;
    this.enemy.rootTime = snapshot.enemy.rootTime;
    setObjectPosition(this.crate, snapshot.crate, remotePositions?.crate);

    this.score = snapshot.score;
    this.rating = snapshot.rating;
    this.remainingTime = snapshot.remainingTime;
    this.shots = snapshot.shots;
    this.hookHits = snapshot.hookHits;
    this.kills = snapshot.kills;
    this.hitsTaken = snapshot.hitsTaken;
    this.perfectThrows = snapshot.perfectThrows;

    const wasGameOver = this.gameOver;
    this.gameOver = snapshot.gameOver;
    this.roundReason = snapshot.roundReason;

    if (this.gameOver) {
      const title =
        snapshot.roundReason === "time"
          ? "时间到！"
          : this.players.length > 1
            ? "队伍倒下了"
            : "被废料怪撞倒了";
      this.gameOverText.setText(
        `${title}\n回收分 ${this.score} · 风格 ${this.rating}\n钩中 ${this.hookHits}/${this.shots} · 击杀 ${this.kills} · 完美 ${this.perfectThrows} · 受伤 ${this.hitsTaken}\n按 R 再来一局`,
      );
      this.overlay.setVisible(true);
      this.gameOverText.setVisible(true);
    } else if (wasGameOver) {
      this.overlay.setVisible(false);
      this.gameOverText.setVisible(false);
    }
  }

  private playGuestSnapshotEffects(snapshot: GameSnapshot): void {
    const prev = this.lastFxSnapshot;
    this.lastFxSnapshot = snapshot;
    if (!prev || prev.roundId !== snapshot.roundId) return;

    const localIndex = this.context.localIndex;
    const killsDelta = snapshot.kills - prev.kills;
    const scoreDelta = snapshot.score - prev.score;
    const perfectDelta = snapshot.perfectThrows - prev.perfectThrows;

    if (killsDelta > 0) {
      let label = "击杀";
      let color = "#fff0b2";
      let burstColor = 0xff6b8a;
      if (killsDelta === 1 && scoreDelta === 100) {
        label = "环境击杀";
        color = "#ffe3a3";
      } else if (killsDelta === 1 && scoreDelta === 110) {
        label = "高速撞墙";
        color = "#ffd166";
      } else if (killsDelta === 1 && scoreDelta === 120) {
        label = "近战击杀";
        color = "#fff0b2";
        burstColor = 0xfff0b2;
      } else if (killsDelta === 1 && scoreDelta === 90) {
        label = "射钉枪补刀";
        color = "#bfeaff";
        burstColor = 0x9be7e0;
      }
      const shownScore = scoreDelta > 0 ? ` +${scoreDelta}` : "";
      const useHazard = killsDelta === 1 && scoreDelta === 100;
      const burstX = useHazard ? HAZARD.centerX : Phaser.Math.Clamp(snapshot.enemy.x, 80, 1200);
      const burstY = useHazard ? HAZARD.centerY : Phaser.Math.Clamp(snapshot.enemy.y, 110, 660);
      const textX = useHazard ? HAZARD.centerX : Phaser.Math.Clamp(snapshot.enemy.x, 120, 1120);
      const textY = useHazard ? HAZARD.bottom + 56 : burstY - 34;
      this.showFloatingText(textX, textY, `${label}${shownScore}`, color, 22, useHazard ? 18 : 44);
      this.spawnBurst(burstX, burstY, burstColor, 10);
      this.cameras.main.shake(150, 0.006);
      this.sfx.kill();
    } else if (snapshot.enemy.hp < prev.enemy.hp) {
      this.sfx.hit();
      this.cameras.main.shake(70, 0.004);
      this.showFloatingText(snapshot.enemy.x, snapshot.enemy.y - 30, "硬壳 -1", "#ffd166", 16);
    }

    if (perfectDelta > 0 && killsDelta === 0 && scoreDelta > 0) {
      this.sfx.perfectRelease();
      this.showFloatingText(
        this.localPlayer.x,
        this.localPlayer.y - 38,
        `完美释放 +${scoreDelta}`,
        "#9be7e0",
        18,
      );
    }

    if (snapshot.enemy.rootTime > prev.enemy.rootTime && snapshot.enemy.rootTime > 0) {
      this.sfx.netHit();
      this.showFloatingText(snapshot.enemy.x, snapshot.enemy.y - 36, "被网住！", "#9be7e0", 18);
      this.spawnBurst(snapshot.enemy.x, snapshot.enemy.y, 0x9be7e0, 6);
    }

    if (killsDelta === 0 && scoreDelta > 0 && perfectDelta === 0) {
      this.sfx.recycle();
      this.showFloatingText(
        HAZARD.centerX + 82,
        HAZARD.bottom + 56,
        `废料回收 +${scoreDelta}`,
        "#ffb057",
        17,
        18,
      );
      this.spawnBurst(HAZARD.centerX + 40, HAZARD.centerY, 0xffb057, 6);
    }

    for (let index = 0; index < snapshot.players.length; index += 1) {
      const player = snapshot.players[index];
      const before = prev.players[index];
      if (!before) continue;

      if (player.hp < before.hp) {
        this.sfx.hurt();
        this.cameras.main.flash(100, 255, 110, 135);
        this.cameras.main.shake(130, 0.007);
        this.showFloatingText(player.x, player.y - 32, "受伤！", "#ff9bab", 18);
        if (player.downed && !before.downed) {
          this.showFloatingText(player.x, player.y - 34, "倒地！", "#ff9bab", 20);
        }
      } else if (!player.downed && before.downed) {
        this.sfx.attach();
        this.showFloatingText(player.x, player.y - 36, "救起！", "#9be7e0", 20);
      }

      if (index !== localIndex) {
        if (before.hookState === "idle" && player.hookState === "flying") {
          this.sfx.hook();
        }
        if (before.meleeAnim <= 0 && player.meleeAnim > 0) {
          this.sfx.meleeSwing();
        }
      }

      if (before.hookState !== "attached" && player.hookState === "attached") {
        this.sfx.attach();
      } else if (
        before.hookState === "flying" &&
        (player.hookState === "returning" || player.hookState === "idle")
      ) {
        this.sfx.miss();
      } else if (
        before.hookState === "attached" &&
        player.hookState === "idle" &&
        snapshot.enemy.alive === prev.enemy.alive
      ) {
        this.sfx.throwObject();
      }

      if (player.enemyBiteWindup > 0 && before.enemyBiteWindup <= 0) {
        this.sfx.biteWarn();
      }
    }
  }

  private updateGuest(dt: number): void {
    const input = this.getLocalInput();
    if (this.latestSnapshot) {
      this.applySnapshot(
        this.latestSnapshot,
        dt,
        input,
        this.getInterpolatedRemotePositions(),
      );
    }

    const local = this.localPlayer;
    local.meleeCooldown = Math.max(0, local.meleeCooldown - dt);
    local.meleeAnim = Math.max(0, local.meleeAnim - dt);
    if (local.reloadTimer > 0) {
      local.reloadTimer = Math.max(0, local.reloadTimer - dt);
      if (local.reloadTimer === 0) {
        local.ammo = WEAPON_DEFS.nailgun.maxAmmo;
        this.sfx.reload();
      }
    }
    if (!local.downed && !this.gameOver) {
      local.aimAngle = input.aimAngle;
      local.aimTargetX = input.targetX;
      local.aimTargetY = input.targetY;
      local.reviveHeld = input.reviveHeld;
      local.dashTime = Math.max(0, local.dashTime - dt);
      local.dashCooldown = Math.max(0, local.dashCooldown - dt);

      if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
        this.performDash(local, input.moveX, input.moveY);
        this.sendGuestAction("dash");
      }

      if (this.guestHookPredictionActive) {
        this.guestHookPredictionTime += dt;
        const step = Math.hypot(local.hookVx, local.hookVy) * dt;
        const remaining = HOOK_RANGE - this.guestHookPredictionTravel;
        if (remaining <= 0 || this.guestHookPredictionTime > HOOK_PREDICTION_TIMEOUT) {
          this.guestHookPredictionActive = false;
        } else {
          const move = Math.min(step, remaining);
          const scale = move / (step || 1);
          local.hookX += local.hookVx * dt * scale;
          local.hookY += local.hookVy * dt * scale;
          this.guestHookPredictionTravel += move;
        }
      }

      const attachedSlowdown = local.hookState === "attached" ? 0.86 : 1;
      const anchorTarget =
        local.hookState === "attached" && local.hookTarget?.kind === "anchor" && input.pointerHeld
          ? local.hookTarget
          : null;
      if (anchorTarget) {
        this.pullPlayerTowardAnchor(local, anchorTarget, dt);
      } else if (local.dashTime > 0) {
        local.x += local.dashDx * 900 * dt;
        local.y += local.dashDy * 900 * dt;
      } else {
        local.x += input.moveX * PLAYER_SPEED * attachedSlowdown * dt;
        local.y += input.moveY * PLAYER_SPEED * attachedSlowdown * dt;
      }
      local.x = Phaser.Math.Clamp(local.x, ARENA.left + PLAYER_RADIUS, ARENA.right - PLAYER_RADIUS);
      local.y = Phaser.Math.Clamp(local.y, ARENA.top + PLAYER_RADIUS, ARENA.bottom - PLAYER_RADIUS);
      this.updatePerfectReleaseWindow(local, dt);
    } else {
      this.guestHookPredictionActive = false;
      local.reelReady = false;
      local.perfectWindow = 0;
    }

    this.inputAccumulator += dt;
    while (this.inputAccumulator >= SNAPSHOT_INTERVAL) {
      this.inputAccumulator -= SNAPSHOT_INTERVAL;
      this.socket()?.emit("guestInput", input);
    }

    this.renderGame();
    this.updateHud();
  }

  private createStaticBackground(): void {
    const { bg } = this;

    bg.fillStyle(0x070c14, 1);
    bg.fillRect(0, 0, WIDTH, HEIGHT);

    // Top HUD band.
    bg.fillStyle(0x0d1626, 1);
    bg.fillRect(0, 0, WIDTH, 96);
    bg.lineStyle(1, 0x1f4c60, 0.8);
    bg.lineBetween(0, 95, WIDTH, 95);

    // A small dark gap between the HUD and the far wall gives the room a horizon.
    bg.fillStyle(0x050b13, 1);
    bg.fillRect(0, 96, WIDTH, VIEW_TOP_Y - 96);

    const floor = this.arenaFloorPolygon();
    const topLeft = this.projectWorld(ARENA.left, ARENA.top);
    const topRight = this.projectWorld(ARENA.right, ARENA.top);
    const bottomLeft = this.projectWorld(ARENA.left, ARENA.bottom);
    const bottomRight = this.projectWorld(ARENA.right, ARENA.bottom);

    // Back wall behind the playable plane.
    const wallHeight = 24;
    const backWall = [
      new Phaser.Geom.Point(topLeft.x, topLeft.y),
      new Phaser.Geom.Point(topRight.x, topRight.y),
      new Phaser.Geom.Point(topRight.x, topRight.y - wallHeight),
      new Phaser.Geom.Point(topLeft.x, topLeft.y - wallHeight),
    ];
    bg.fillStyle(0x0c1a27, 1);
    bg.fillPoints(backWall, true);
    bg.lineStyle(2, 0x24556a, 0.9);
    bg.strokePoints(backWall, true, true);
    bg.lineStyle(1, 0x16384a, 0.85);
    for (let x = ARENA.left + 60; x < ARENA.right; x += 120) {
      const p = this.projectWorld(x, ARENA.top);
      bg.lineBetween(p.x, p.y, p.x, p.y - wallHeight);
    }

    // Front lip under the near edge.
    const lip = 12;
    bg.fillStyle(0x071018, 1);
    bg.fillPoints(
      [
        new Phaser.Geom.Point(bottomLeft.x, bottomLeft.y),
        new Phaser.Geom.Point(bottomRight.x, bottomRight.y),
        new Phaser.Geom.Point(bottomRight.x, bottomRight.y + lip),
        new Phaser.Geom.Point(bottomLeft.x, bottomLeft.y + lip),
      ],
      true,
    );

    // Playable floor.
    bg.fillStyle(0x09111d, 1);
    bg.fillPoints(floor, true);
    bg.lineStyle(3, 0x1f6b7c, 0.95);
    bg.strokePoints(floor, true, true);

    // Perspective floor grid.
    bg.lineStyle(1, 0x13263a, 0.38);
    for (let x = ARENA.x + 60; x < ARENA.right; x += 60) {
      const a = this.projectWorld(x, ARENA.top);
      const b = this.projectWorld(x, ARENA.bottom);
      bg.lineBetween(a.x, a.y, b.x, b.y);
    }
    for (let y = ARENA.y + 60; y < ARENA.bottom; y += 60) {
      const a = this.projectWorld(ARENA.left, y);
      const b = this.projectWorld(ARENA.right, y);
      bg.lineBetween(a.x, a.y, b.x, b.y);
    }

    // Hazard / recycler, drawn as a recessed pit on the floor.
    const hazardGlow = this.projectedPoints([
      [HAZARD.x - 12, HAZARD.y - 12],
      [HAZARD.right + 12, HAZARD.y - 12],
      [HAZARD.right + 12, HAZARD.bottom + 12],
      [HAZARD.x - 12, HAZARD.bottom + 12],
    ]);
    bg.fillStyle(0xff7a35, 0.07);
    bg.fillPoints(hazardGlow, true);

    const hazardOuter = this.projectedPoints([
      [HAZARD.x, HAZARD.y],
      [HAZARD.right, HAZARD.y],
      [HAZARD.right, HAZARD.bottom],
      [HAZARD.x, HAZARD.bottom],
    ]);
    bg.fillStyle(0x351b25, 1);
    bg.fillPoints(hazardOuter, true);
    bg.lineStyle(3, 0xff994d, 0.95);
    bg.strokePoints(hazardOuter, true, true);

    const hazardInner = this.projectedPoints([
      [HAZARD.x + 10, HAZARD.y + 10],
      [HAZARD.right - 10, HAZARD.y + 10],
      [HAZARD.right - 10, HAZARD.bottom - 10],
      [HAZARD.x + 10, HAZARD.bottom - 10],
    ]);
    bg.fillStyle(0x1c0d14, 1);
    bg.fillPoints(hazardInner, true);
    bg.lineStyle(1, 0x8b3e35, 0.75);
    bg.strokePoints(hazardInner, true, true);

    bg.lineStyle(1, 0x8b3e35, 0.55);
    for (let i = 0; i < 4; i += 1) {
      const x = HAZARD.x + 26 + i * 48;
      const a = this.projectWorld(x, HAZARD.bottom - 14);
      const b = this.projectWorld(x + 42, HAZARD.top + 14);
      bg.lineBetween(a.x, a.y, b.x, b.y);
    }

    // Overhead crane arm and its hookable anchor in the upper-left corner.
    const anchorBase = this.projectWorld(ANCHOR_POS.x, ANCHOR_POS.y);
    const anchorTop = this.projectWorld(ANCHOR_POS.x, ANCHOR_POS.y, 74);
    const boomEnd = this.projectWorld(ARENA.left + 24, ANCHOR_POS.y, 74);
    bg.lineStyle(10, 0x314454, 1);
    bg.lineBetween(boomEnd.x, boomEnd.y, anchorTop.x, anchorTop.y);
    bg.lineStyle(4, 0x6f8a9b, 0.95);
    bg.lineBetween(boomEnd.x, boomEnd.y - 4, anchorTop.x, anchorTop.y - 4);
    bg.lineStyle(8, 0x314454, 1);
    bg.lineBetween(anchorTop.x, anchorTop.y, anchorBase.x, anchorBase.y);
    bg.lineStyle(2, 0xffd166, 0.9);
    bg.lineBetween(anchorTop.x, anchorTop.y + 4, anchorBase.x, anchorBase.y);
    bg.fillStyle(0xffd166, 0.95);
    bg.fillCircle(anchorBase.x, anchorBase.y, 7);

    // Labels, placed through the same projection.
    const labels: Array<[number, number, string, string, number]> = [
      [HAZARD.centerX, HAZARD.top + 30, "回收炉", "#ffb057", 24],
      [HAZARD.centerX, HAZARD.top + 66, "把废料怪甩进来", "#e8a77e", 13],
      [ANCHOR_POS.x, ANCHOR_POS.y + 64, "吊机锚点", "#ffd166", 15],
      [ARENA.centerX, ARENA.bottom - 26, "废料场 · 30 秒灰盒 · 小心反咬", "#284a5c", 12],
    ];
    for (const [x, y, text, color, size] of labels) {
      const p = this.projectWorld(x, y);
      this.add
        .text(p.x, p.y, text, {
          fontFamily: FONT,
          fontSize: `${size}px`,
          fontStyle: size > 16 ? "bold" : "normal",
          color,
        })
        .setOrigin(0.5)
        .setDepth(2)
        .setResolution(2);
    }
  }

  private createHud(): void {
    this.titleText = this.add
      .text(44, 14, "钩住！", {
        fontFamily: FONT,
        fontSize: "26px",
        fontStyle: "bold",
        color: "#dff7f4",
      })
      .setDepth(5)
      .setResolution(2);

    this.objectiveText = this.add
      .text(158, 20, "灰盒 0.6 · 2.5D 双人联机 · 钩爪精通 / 多能工", {
        fontFamily: FONT,
        fontSize: "15px",
        color: "#9cc7d5",
      })
      .setDepth(5)
      .setResolution(2);

    this.controlsText = this.add
      .text(
        44,
        54,
        "WASD 移动 · 左键 抛钩/收线/甩出 · 右键 使用工具 · Q 切换工具 · R 射钉枪装填/重开 · 空格 冲刺 · E 救援",
        {
          fontFamily: FONT,
          fontSize: "13px",
          color: "#78a6b8",
        },
      )
      .setDepth(5)
      .setResolution(2);

    this.weaponText = this.add
      .text(44, 76, "工具：撬棍", {
        fontFamily: FONT,
        fontSize: "14px",
        fontStyle: "bold",
        color: "#ffd166",
      })
      .setDepth(5)
      .setResolution(2);

    this.scoreText = this.add
      .text(830, 18, "回收分 0000", {
        fontFamily: FONT,
        fontSize: "18px",
        fontStyle: "bold",
        color: "#ffe3a3",
      })
      .setDepth(5)
      .setResolution(2);

    this.ratingText = this.add
      .text(1080, 14, "风格 D", {
        fontFamily: FONT,
        fontSize: "22px",
        fontStyle: "bold",
        color: "#9be7e0",
      })
      .setDepth(5)
      .setResolution(2);

    this.hpText = this.add
      .text(1080, 48, "生命 ♥♥♥", {
        fontFamily: FONT,
        fontSize: "14px",
        color: "#ff9bab",
      })
      .setDepth(5)
      .setResolution(2);

    this.timerText = this.add
      .text(650, 17, "剩余 30.0s", {
        fontFamily: FONT,
        fontSize: "20px",
        fontStyle: "bold",
        color: "#dff7f4",
      })
      .setDepth(5)
      .setResolution(2);

    this.bestText = this.add
      .text(830, 46, "最佳 0000", {
        fontFamily: FONT,
        fontSize: "13px",
        color: "#7fa5b5",
      })
      .setDepth(5)
      .setResolution(2);

    this.biteText = this.add
      .text(0, 0, "反咬!", {
        fontFamily: FONT,
        fontSize: "15px",
        fontStyle: "bold",
        color: "#ff7b8f",
      })
      .setOrigin(0.5)
      .setDepth(6)
      .setResolution(2)
      .setVisible(false);

    this.reviveText = this.add
      .text(0, 0, "按住 E 救队友", {
        fontFamily: FONT,
        fontSize: "14px",
        fontStyle: "bold",
        color: "#9eb8ff",
      })
      .setOrigin(0.5)
      .setDepth(6)
      .setResolution(2)
      .setVisible(false);

    this.overlay = this.add
      .rectangle(WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, 0x02060c, 0.68)
      .setDepth(9)
      .setVisible(false);

    this.gameOverText = this.add
      .text(WIDTH / 2, HEIGHT / 2, "被废料怪撞倒了\n按 R 重开", {
        fontFamily: FONT,
        fontSize: "30px",
        fontStyle: "bold",
        color: "#ffd6de",
        align: "center",
        lineSpacing: 12,
      })
      .setOrigin(0.5)
      .setDepth(10)
      .setResolution(2)
      .setVisible(false);
  }

  private createInput(): void {
    this.keys = this.input.keyboard!.addKeys("W,A,S,D,SPACE,Q,R,E,F") as Record<string, Phaser.Input.Keyboard.Key>;
    this.input.keyboard!.addCapture("SPACE");
    this.input.mouse?.disableContextMenu();

    this.input.keyboard!.on("keydown-Q", (event: KeyboardEvent) => {
      if (event.repeat) return;
      const local = this.localPlayer;
      if (this.gameOver || local.downed) return;
      this.cycleWeapon(local);
      if (this.context.mode === "guest") {
        this.sendGuestAction("switchWeapon");
      }
    });

    this.input.keyboard!.on("keydown-R", (event: KeyboardEvent) => {
      if (event.repeat) return;
      const local = this.localPlayer;
      const nailgunReady = !this.gameOver && !local.downed && local.weapon === "nailgun";
      if (this.context.mode === "guest") {
        if (nailgunReady) {
          if (this.startReload(local)) this.sendGuestAction("reload");
          return;
        }
        this.socket()?.emit("guestResetRequest");
        return;
      }
      if (nailgunReady) {
        this.startReload(local);
        return;
      }
      this.resetGame();
    });

    this.input.on("pointermove", () => {
      this.pointerMoved = true;
    });

    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (this.context.mode === "guest") {
        const guest = this.localPlayer;
        const target = this.getPointerWorld();
        const aim = Phaser.Math.Angle.Between(guest.x, guest.y, target.x, target.y);
        if (pointer.button === 0) {
          const canPredict =
            !this.gameOver && !guest.downed && guest.hookState === "idle";
          if (!canPredict) return;
          this.tryStartHook(guest, aim);
          this.guestHookPredictionActive = true;
          this.guestHookPredictionTime = 0;
          this.guestHookPredictionTravel = 0;
          this.guestHookPredictionSeq = this.sendGuestAction("pointerDown");
        } else if (pointer.button === 2) {
          this.tryGuestWeaponAttack(guest, aim);
        }
        return;
      }

      const player = this.localPlayer;
      if (!player || player.downed) return;
      if (pointer.button === 0) {
        player.pointerHeld = true;
        this.tryStartHook(player, this.getPointerAimAngle(player, pointer));
      } else if (pointer.button === 2) {
        player.aimAngle = this.getPointerAimAngle(player, pointer);
        this.tryWeaponAttack(player);
      }
    });

    this.input.on("pointerup", (pointer: Phaser.Input.Pointer) => {
      if (pointer.button !== 0) return;
      if (this.context.mode === "guest") {
        this.sendGuestAction("pointerUp");
        return;
      }
      const player = this.localPlayer;
      player.pointerHeld = false;
      this.onPointerUp(player);
    });
  }

  private resetGame(): void {
    this.roundId += 1;
    for (const p of this.players) {
      const spawn = p.index === 0 ? PLAYER_SPAWN : SECOND_PLAYER_SPAWN;
      p.x = spawn.x;
      p.y = spawn.y;
      p.hp = 3;
      p.invuln = 0;
      p.dashTime = 0;
      p.dashCooldown = 0;
      p.dashDx = 1;
      p.dashDy = 0;
      p.aimAngle = 0;
      p.aimTargetX = spawn.x + 100;
      p.aimTargetY = spawn.y;
      p.downed = false;
      p.reviveProgress = 0;
      p.reviveHeld = false;
      p.pointerHeld = false;
      p.hookState = "idle";
      p.hookX = spawn.x;
      p.hookY = spawn.y;
      p.hookVx = 0;
      p.hookVy = 0;
      p.hookTarget = null;
      p.meleeCooldown = 0;
      p.meleeAnim = 0;
      p.meleeAngle = 0;
      p.enemyBiteWindup = 0;
      p.weapon = "crowbar";
      p.ammo = WEAPON_DEFS.nailgun.maxAmmo;
      p.reloadTimer = 0;
      p.perfectWindow = 0;
      p.reelReady = false;
    }

    this.score = 0;
    this.rating = "D";
    this.remainingTime = ROUND_TIME;
    this.gameOver = false;
    this.roundReason = null;
    this.shots = 0;
    this.hookHits = 0;
    this.kills = 0;
    this.hitsTaken = 0;
    this.perfectThrows = 0;
    this.guestInput = {
      moveX: 0,
      moveY: 0,
      aimAngle: 0,
      targetX: 640,
      targetY: 360,
      roundId: this.roundId,
      reviveHeld: false,
      pointerHeld: false,
      weapon: "crowbar",
    };
    this.latestSnapshot = null;
    this.snapshotBuffer = [];
    this.lastFxSnapshot = null;
    this.guestHookPredictionActive = false;
    this.snapshotAccumulator = 0;
    this.inputAccumulator = 0;

    this.resetEnemy(ENEMY_SPAWNS[0]);
    this.resetCrate();
    this.overlay.setVisible(false);
    this.gameOverText.setVisible(false);
    this.updateHud();
  }

  private resetEnemy(at: { x: number; y: number }): void {
    const e = this.enemy;
    e.x = at.x;
    e.y = at.y;
    e.vx = 0;
    e.vy = 0;
    e.state = "free";
    e.alive = true;
    e.throwTimer = 0;
    e.respawnTimer = 0;
    e.hp = 2;
    e.maxHp = 2;
    e.impactCooldown = 0;
    e.rootTime = 0;
  }

  private resetCrate(): void {
    const c = this.crate;
    c.x = CRATE_SPAWN.x;
    c.y = CRATE_SPAWN.y;
    c.vx = 0;
    c.vy = 0;
    c.state = "free";
    c.alive = true;
    c.throwTimer = 0;
    c.respawnTimer = 0;
    c.hp = 0;
    c.maxHp = 0;
    c.impactCooldown = 0;
    c.rootTime = 0;
  }

  private spawnEnemy(): void {
    const candidates = ENEMY_SPAWNS.filter((point) =>
      this.players.every(
        (player) => Phaser.Math.Distance.Between(point.x, point.y, player.x, player.y) > 260,
      ),
    );
    const point = Phaser.Utils.Array.GetRandom(candidates.length > 0 ? candidates : ENEMY_SPAWNS);
    this.resetEnemy(point);
  }

  private updateInputSafeguard(): void {
    if (!this.isAuthority()) return;
    const p = this.localPlayer;
    if (p.pointerHeld && !this.input.activePointer.leftButtonDown()) {
      p.pointerHeld = false;
      this.onPointerUp(p);
    }
  }

  private getPointerWorld(): { x: number; y: number } {
    const pointer = this.input.activePointer;
    return this.screenToWorld(pointer.x, pointer.y);
  }

  private makeTarget(pointer: Phaser.Input.Pointer): { x: number; y: number } {
    return this.screenToWorld(pointer.x, pointer.y);
  }

  private tryStartHook(player: GamePlayer, aimAngle: number): void {
    if (this.gameOver || player.downed || player.hookState !== "idle") return;

    this.shots += 1;
    player.enemyBiteWindup = 0;
    player.reelReady = false;
    player.perfectWindow = 0;
    player.hookState = "flying";
    player.hookX = player.x;
    player.hookY = player.y;
    player.hookVx = Math.cos(aimAngle) * HOOK_SPEED;
    player.hookVy = Math.sin(aimAngle) * HOOK_SPEED;
    player.hookTarget = null;
    this.sfx.hook();
  }

  private cycleWeapon(player: GamePlayer): void {
    if (this.gameOver || player.downed) return;
    const index = WEAPON_ORDER.indexOf(player.weapon);
    player.weapon = WEAPON_ORDER[(index + 1) % WEAPON_ORDER.length];
    this.sfx.switchWeapon();
    this.showFloatingText(player.x, player.y - 34, WEAPON_DEFS[player.weapon].name, "#ffd166", 14);
  }

  private startReload(player: GamePlayer): boolean {
    if (
      player.weapon !== "nailgun" ||
      player.reloadTimer > 0 ||
      player.ammo >= WEAPON_DEFS.nailgun.maxAmmo
    ) {
      return false;
    }
    player.reloadTimer = WEAPON_DEFS.nailgun.reloadTime;
    this.sfx.reload();
    return true;
  }

  private updatePerfectReleaseWindow(player: GamePlayer, dt: number): void {
    const target = player.hookTarget;
    if (player.hookState !== "attached" || !target || target.kind === "anchor" || !target.alive) {
      player.reelReady = false;
      player.perfectWindow = 0;
      return;
    }
    if (!player.reelReady) {
      const dist = Phaser.Math.Distance.Between(player.x, player.y, target.x, target.y);
      if (dist <= REEL_READY_DISTANCE) {
        player.reelReady = true;
        player.perfectWindow = PERFECT_WINDOW;
      }
    }
    if (player.reelReady) {
      player.perfectWindow = Math.max(0, player.perfectWindow - dt);
    }
  }

  private pullPlayerTowardAnchor(player: GamePlayer, anchor: GrabObject, dt: number): void {
    const dx = anchor.x - player.x;
    const dy = anchor.y - player.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= ANCHOR_STOP_DISTANCE) return;
    const step = Math.min(dist - ANCHOR_STOP_DISTANCE, ANCHOR_PULL_SPEED * dt);
    player.x += (dx / (dist || 1)) * step;
    player.y += (dy / (dist || 1)) * step;
  }

  private spawnTracer(x: number, y: number, angle: number, range: number, color: number): void {
    const start = this.projectWorld(x, y, 18);
    const end = this.projectWorld(x + Math.cos(angle) * range, y + Math.sin(angle) * range, 18);
    const tracer = this.add.graphics().setDepth(8);
    tracer.lineStyle(3, color, 0.9);
    tracer.lineBetween(start.x, start.y, end.x, end.y);
    tracer.fillStyle(color, 0.95);
    tracer.fillCircle(end.x, end.y, 3);
    this.tweens.add({
      targets: tracer,
      alpha: 0,
      duration: 160,
      onComplete: () => tracer.destroy(),
    });
  }

  private applyNet(enemy: GrabObject, rootTime: number): void {
    enemy.rootTime = rootTime;
    enemy.state = "free";
    enemy.vx = 0;
    enemy.vy = 0;
    for (const player of this.players) {
      if (player.hookTarget === enemy) {
        player.hookState = "idle";
        player.hookTarget = null;
        player.enemyBiteWindup = 0;
        player.reelReady = false;
        player.perfectWindow = 0;
      }
    }
    this.showFloatingText(enemy.x, enemy.y - 32, `定身 ${rootTime.toFixed(1)}s`, "#9be7e0", 16);
    this.sfx.netHit();
  }

  private tryGuestWeaponAttack(player: GamePlayer, aim: number): void {
    if (this.gameOver || player.downed || player.meleeCooldown > 0 || player.reloadTimer > 0) return;
    const def = WEAPON_DEFS[player.weapon];
    if (def.melee) {
      player.meleeCooldown = def.cooldown;
      player.meleeAnim = MELEE_ANIM;
      player.meleeAngle = aim;
      player.aimAngle = aim;
      if (player.weapon === "fork") this.sfx.forkSwing();
      else this.sfx.meleeSwing();
    } else {
      if (player.weapon === "nailgun") {
        if (player.ammo <= 0) {
          this.startReload(player);
          this.sendGuestAction("reload");
          return;
        }
      }
      player.meleeCooldown = def.cooldown;
      player.aimAngle = aim;
      if (player.weapon === "nailgun") {
        player.ammo = Math.max(0, player.ammo - 1);
        this.sfx.nailShot();
        if (player.ammo <= 0) this.startReload(player);
      } else {
        this.sfx.netShot();
      }
      this.spawnTracer(
        player.x,
        player.y,
        aim,
        def.range,
        player.weapon === "nailgun" ? 0xfff0b2 : 0x9be7e0,
      );
    }
    this.sendGuestAction("melee");
  }

  private tryWeaponAttack(player: GamePlayer): void {
    if (this.gameOver || player.downed || player.meleeCooldown > 0 || player.reloadTimer > 0) return;
    const def = WEAPON_DEFS[player.weapon];
    if (def.melee) {
      player.meleeCooldown = def.cooldown;
      player.meleeAnim = MELEE_ANIM;
      player.meleeAngle = player.aimAngle;
      if (player.weapon === "fork") this.sfx.forkSwing();
      else this.sfx.meleeSwing();
      this.meleeAttack(player, def);
      return;
    }

    if (player.weapon === "nailgun") {
      if (player.ammo <= 0) {
        this.startReload(player);
        return;
      }
    }

    player.meleeCooldown = def.cooldown;
    this.rangedAttack(player, def);
  }

  private meleeAttack(player: GamePlayer, def: WeaponDefinition): void {
    const e = this.enemy;
    if (!e.alive || e.state === "attached") return;

    const dx = e.x - player.x;
    const dy = e.y - player.y;
    const dist = Math.hypot(dx, dy);
    const angleToEnemy = Phaser.Math.Angle.Between(player.x, player.y, e.x, e.y);
    const angleDiff = Math.abs(Phaser.Math.Angle.Wrap(angleToEnemy - player.aimAngle));
    // The remote guest clicks against a slightly old enemy position. Give that
    // shot a little extra reach so a normal melee swing does not whiff only
    // because the host's copy of the enemy moved during the round trip.
    const meleeRange = def.range + (this.context.mode === "host" && player.index === 1 ? 32 : 0);
    if (dist > meleeRange || angleDiff > Phaser.Math.DegToRad(def.coneDeg)) return;

    e.hp -= def.damage;
    this.cameras.main.shake(70, 0.004);
    if (e.hp <= 0) {
      this.killEnemy("melee");
      return;
    }

    const nx = dx / (dist || 1);
    const ny = dy / (dist || 1);
    e.state = "thrown";
    e.vx = nx * def.knockback;
    e.vy = ny * def.knockback;
    e.throwTimer = 0.35;
    this.showFloatingText(e.x, e.y - 30, "硬壳 -1", "#ffd166", 16);
    this.sfx.hit();
  }

  private rangedAttack(player: GamePlayer, def: WeaponDefinition): void {
    const e = this.enemy;
    const dx = e.x - player.x;
    const dy = e.y - player.y;
    const dist = Math.hypot(dx, dy);
    const facing = Phaser.Math.Angle.Between(player.x, player.y, e.x, e.y);
    const angleDiff = Math.abs(Phaser.Math.Angle.Wrap(facing - player.aimAngle));
    const hit = e.alive && dist <= def.range && angleDiff <= Phaser.Math.DegToRad(def.coneDeg);
    const nx = dx / (dist || 1);
    const ny = dy / (dist || 1);
    const tracerColor = player.weapon === "nailgun" ? 0xfff0b2 : 0x9be7e0;
    this.spawnTracer(player.x, player.y, player.aimAngle, def.range, tracerColor);

    if (player.weapon === "nailgun") {
      player.ammo = Math.max(0, player.ammo - 1);
      this.sfx.nailShot();
      if (hit) {
        e.hp -= def.damage;
        this.cameras.main.shake(55, 0.003);
        if (e.hp <= 0) {
          this.killEnemy("nail");
        } else {
          if (e.state === "free") {
            e.state = "thrown";
            e.vx = nx * def.knockback;
            e.vy = ny * def.knockback;
            e.throwTimer = 0.18;
          }
          this.showFloatingText(e.x, e.y - 30, "硬壳 -1", "#bfeaff", 16);
          this.sfx.hit();
        }
      }
      if (player.ammo <= 0) this.startReload(player);
      return;
    }

    this.sfx.netShot();
    if (hit) this.applyNet(e, def.rootTime);
  }

  private getPointerAimAngle(player: GamePlayer, pointer?: Phaser.Input.Pointer): number {
    const p = pointer ?? this.input.activePointer;
    const world = this.screenToWorld(p.x, p.y);
    return Phaser.Math.Angle.Between(player.x, player.y, world.x, world.y);
  }

  private onPointerUp(player: GamePlayer, perfectRequested = false): void {
    if (player.hookState === "attached") {
      this.throwHook(player, perfectRequested);
    } else if (player.hookState === "flying") {
      player.hookState = "returning";
      this.sfx.miss();
    }
  }

  private throwHook(player: GamePlayer, perfectRequested = false): void {
    const target = player.hookTarget;
    if (!target || !target.alive) {
      player.hookState = "idle";
      player.hookTarget = null;
      player.enemyBiteWindup = 0;
      player.reelReady = false;
      player.perfectWindow = 0;
      return;
    }
    if (target.kind === "anchor") {
      player.hookState = "idle";
      player.hookTarget = null;
      player.enemyBiteWindup = 0;
      player.reelReady = false;
      player.perfectWindow = 0;
      return;
    }

    const perfect = player.perfectWindow > 0 || (perfectRequested && player.reelReady);

    let dx = player.aimTargetX - target.x;
    let dy = player.aimTargetY - target.y;
    let length = Math.hypot(dx, dy);
    if (length < 8) {
      dx = Math.cos(player.aimAngle);
      dy = Math.sin(player.aimAngle);
      length = Math.hypot(dx, dy);
    }
    if (length < 0.001) {
      dx = target.x - player.x;
      dy = target.y - player.y;
      length = Math.hypot(dx, dy);
    }
    if (length < 0.001) {
      dx = 1;
      dy = 0;
      length = 1;
    }

    const throwSpeed =
      (1100 / Math.sqrt(target.mass)) * (perfect ? THROW_PERFECT_MULTIPLIER : 1);
    target.vx = (dx / length) * throwSpeed;
    target.vy = (dy / length) * throwSpeed;
    target.state = "thrown";
    target.throwTimer = 0.8;

    player.hookState = "idle";
    player.hookTarget = null;
    player.enemyBiteWindup = 0;
    player.reelReady = false;
    player.perfectWindow = 0;
    if (perfect) {
      this.perfectThrows += 1;
      this.score += PERFECT_RELEASE_BONUS;
      this.updateRating();
      this.showFloatingText(
        target.x,
        target.y - 38,
        `完美释放 +${PERFECT_RELEASE_BONUS}`,
        "#9be7e0",
        18,
      );
      this.sfx.perfectRelease();
      this.updateHud();
    } else {
      this.sfx.throwObject();
    }
  }

  private getLocalInput(): PlayerInput {
    let moveX = 0;
    let moveY = 0;
    if (this.keys.A.isDown) moveX -= 1;
    if (this.keys.D.isDown) moveX += 1;
    if (this.keys.W.isDown) moveY -= 1;
    if (this.keys.S.isDown) moveY += 1;

    const length = Math.hypot(moveX, moveY);
    if (length > 0) {
      moveX /= length;
      moveY /= length;
    }

    const player = this.localPlayer;
    const target = this.getPointerWorld();
    return {
      moveX,
      moveY,
      aimAngle: Phaser.Math.Angle.Between(player.x, player.y, target.x, target.y),
      targetX: target.x,
      targetY: target.y,
      roundId: this.roundId,
      reviveHeld: this.keys.E.isDown || this.keys.F.isDown,
      pointerHeld: this.input.activePointer.leftButtonDown(),
      weapon: player.weapon,
    };
  }

  private getPlayerInput(player: GamePlayer): PlayerInput {
    if (player.index === this.context.localIndex) {
      return this.getLocalInput();
    }
    return this.guestInput;
  }

  private performDash(player: GamePlayer, moveX: number, moveY: number): void {
    if (this.gameOver || player.downed || player.dashCooldown > 0 || player.dashTime > 0) return;
    if (Math.hypot(moveX, moveY) > 0) {
      player.dashDx = moveX;
      player.dashDy = moveY;
    } else {
      player.dashDx = Math.cos(player.aimAngle);
      player.dashDy = Math.sin(player.aimAngle);
    }
    player.dashTime = 0.16;
    player.dashCooldown = 0.62;
    player.invuln = Math.max(player.invuln, 0.14);
    this.sfx.dash();
  }

  private updatePlayers(dt: number): void {
    for (const p of this.players) {
      p.invuln = Math.max(0, p.invuln - dt);
      p.dashCooldown = Math.max(0, p.dashCooldown - dt);
      p.dashTime = Math.max(0, p.dashTime - dt);
      p.meleeCooldown = Math.max(0, p.meleeCooldown - dt);
      p.meleeAnim = Math.max(0, p.meleeAnim - dt);
      if (p.reloadTimer > 0) {
        p.reloadTimer = Math.max(0, p.reloadTimer - dt);
        if (p.reloadTimer === 0) {
          p.ammo = WEAPON_DEFS.nailgun.maxAmmo;
          if (p.index === this.context.localIndex) this.sfx.reload();
        }
      }

      if (p.downed) {
        p.pointerHeld = false;
        p.reviveHeld = false;
        p.hookState = "idle";
        p.hookTarget = null;
        p.enemyBiteWindup = 0;
        p.reelReady = false;
        p.perfectWindow = 0;
        continue;
      }

      const input = this.getPlayerInput(p);
      const isLocalPlayer = p.index === this.context.localIndex;
      if (!isLocalPlayer && input.roundId !== this.roundId) {
        // Input from the previous round arrived after a host reset. Ignore it so
        // the guest's movement doesn't leak into the new round.
        continue;
      }
      p.aimAngle = input.aimAngle;
      p.aimTargetX = input.targetX;
      p.aimTargetY = input.targetY;
      if (
        p.index !== this.context.localIndex &&
        Number.isFinite(input.targetX) &&
        Number.isFinite(input.targetY)
      ) {
        p.aimAngle = Phaser.Math.Angle.Between(p.x, p.y, input.targetX, input.targetY);
      }
      p.reviveHeld = input.reviveHeld;
      if (p.index !== this.context.localIndex && isWeaponId(input.weapon)) {
        p.weapon = input.weapon;
      }

      const moveX = input.moveX;
      const moveY = input.moveY;
      const moveLength = Math.hypot(moveX, moveY);

      if (
        p.index === this.context.localIndex &&
        Phaser.Input.Keyboard.JustDown(this.keys.SPACE)
      ) {
        this.performDash(p, moveX, moveY);
      }

      const attachedSlowdown = p.hookState === "attached" ? 0.86 : 1;
      const anchorTarget =
        p.hookState === "attached" && p.hookTarget?.kind === "anchor" && input.pointerHeld
          ? p.hookTarget
          : null;
      if (anchorTarget) {
        this.pullPlayerTowardAnchor(p, anchorTarget, dt);
      } else if (p.dashTime > 0) {
        p.x += p.dashDx * 900 * dt;
        p.y += p.dashDy * 900 * dt;
      } else {
        p.x += moveX * PLAYER_SPEED * attachedSlowdown * dt;
        p.y += moveY * PLAYER_SPEED * attachedSlowdown * dt;
      }

      p.x = Phaser.Math.Clamp(p.x, ARENA.left + PLAYER_RADIUS, ARENA.right - PLAYER_RADIUS);
      p.y = Phaser.Math.Clamp(p.y, ARENA.top + PLAYER_RADIUS, ARENA.bottom - PLAYER_RADIUS);
    }
  }

  private updateHook(player: GamePlayer, dt: number): void {
    if (player.downed || player.hookState === "idle") return;

    if (player.hookState === "flying") {
      const px = player.hookX;
      const py = player.hookY;
      const nx = px + player.hookVx * dt;
      const ny = py + player.hookVy * dt;

      let hit: GrabObject | null = null;
      let hitDistance = Number.POSITIVE_INFINITY;
      for (const obj of [this.enemy, this.crate, this.anchor]) {
        if (!obj.alive || obj.state !== "free") continue;
        const distance = this.distanceToSegment(obj.x, obj.y, px, py, nx, ny);
        if (distance < obj.radius + 8 && distance < hitDistance) {
          hit = obj;
          hitDistance = distance;
        }
      }

      if (hit) {
        player.hookState = "attached";
        player.hookTarget = hit;
        player.reelReady = false;
        player.perfectWindow = 0;
        this.hookHits += 1;
        if (hit.kind !== "anchor") {
          hit.state = "attached";
          hit.vx = 0;
          hit.vy = 0;
        }
        player.hookX = hit.x;
        player.hookY = hit.y;
        this.sfx.attach();
        return;
      }

      player.hookX = nx;
      player.hookY = ny;

      const traveled = Phaser.Math.Distance.Between(player.x, player.y, player.hookX, player.hookY);
      if (traveled > HOOK_RANGE) {
        player.hookState = "returning";
        this.sfx.miss();
      }
      return;
    }

    if (player.hookState === "attached") {
      const target = player.hookTarget;
      if (!target || !target.alive) {
        player.enemyBiteWindup = 0;
        player.hookState = "idle";
        player.hookTarget = null;
        player.reelReady = false;
        player.perfectWindow = 0;
        return;
      }

      if (!player.pointerHeld) {
        this.throwHook(player);
        return;
      }

      if (target.kind === "anchor") {
        player.enemyBiteWindup = 0;
        player.hookX = target.x;
        player.hookY = target.y;
        return;
      }

      const dx = player.x - target.x;
      const dy = player.y - target.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 58) {
        const reelSpeed = 520 / Math.sqrt(target.mass);
        target.vx = (dx / dist) * reelSpeed;
        target.vy = (dy / dist) * reelSpeed;
      } else {
        target.vx = 0;
        target.vy = 0;
      }
      player.hookX = target.x;
      player.hookY = target.y;
      this.updatePerfectReleaseWindow(player, dt);

      if (target.kind === "enemy" && dist <= ENEMY_BITE_RANGE) {
        if (player.enemyBiteWindup <= 0) {
          player.enemyBiteWindup = ENEMY_BITE_WINDUP;
          this.sfx.biteWarn();
        } else {
          player.enemyBiteWindup -= dt;
        }
        if (player.enemyBiteWindup <= 0) {
          this.bitePlayer(player, target);
        }
      } else {
        player.enemyBiteWindup = 0;
      }
      return;
    }

    // Returning hook tip.
    const dx = player.x - player.hookX;
    const dy = player.y - player.hookY;
    const dist = Math.hypot(dx, dy);
    if (dist < 26) {
      player.hookState = "idle";
      return;
    }
    const step = Math.min(dist, 2200 * dt);
    player.hookX += (dx / dist) * step;
    player.hookY += (dy / dist) * step;
  }

  private updateHooks(dt: number): void {
    for (const player of this.players) {
      this.updateHook(player, dt);
    }
  }

  private nearestActivePlayer(x: number, y: number): GamePlayer | null {
    let best: GamePlayer | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const player of this.players) {
      if (player.downed) continue;
      const distance = Phaser.Math.Distance.Between(x, y, player.x, player.y);
      if (distance < bestDistance) {
        best = player;
        bestDistance = distance;
      }
    }
    return best;
  }

  private updateObjects(dt: number): void {
    for (const obj of [this.crate, this.enemy]) {
      if (!obj.alive) {
        if (obj.respawnTimer > 0) {
          obj.respawnTimer -= dt;
          if (obj.respawnTimer <= 0) {
            if (obj.kind === "enemy") this.spawnEnemy();
            else this.resetCrate();
          }
        }
        continue;
      }

      obj.impactCooldown = Math.max(0, obj.impactCooldown - dt);
      obj.rootTime = Math.max(0, obj.rootTime - dt);

      if (obj.state === "free") {
        if (obj.kind === "enemy") {
          if (obj.rootTime > 0) {
            obj.vx = 0;
            obj.vy = 0;
          } else {
            const target = this.nearestActivePlayer(obj.x, obj.y);
            if (target) {
              const dx = target.x - obj.x;
              const dy = target.y - obj.y;
              const dist = Math.hypot(dx, dy);
              if (dist > 18) {
                obj.vx = (dx / dist) * ENEMY_SPEED;
                obj.vy = (dy / dist) * ENEMY_SPEED;
              } else {
                obj.vx = 0;
                obj.vy = 0;
              }
            } else {
              obj.vx = 0;
              obj.vy = 0;
            }
          }
        } else {
          obj.vx = 0;
          obj.vy = 0;
        }
      } else if (obj.state === "thrown") {
        obj.throwTimer = Math.max(0, obj.throwTimer - dt);
        const speed = Math.hypot(obj.vx, obj.vy);
        if (speed > 0) {
          const drop = Math.min(speed, 380 * dt);
          obj.vx -= (obj.vx / speed) * drop;
          obj.vy -= (obj.vy / speed) * drop;
        }
        if (Math.hypot(obj.vx, obj.vy) < 70 && obj.throwTimer <= 0) {
          if (obj.kind === "enemy") {
            obj.state = "free";
          } else {
            obj.state = "free";
            obj.vx = 0;
            obj.vy = 0;
          }
        }
      }

      obj.x += obj.vx * dt;
      obj.y += obj.vy * dt;

      // Bounce off the playable arena.
      let wallImpactSpeed = 0;
      if (obj.x < ARENA.left + obj.radius) {
        obj.x = ARENA.left + obj.radius;
        wallImpactSpeed = Math.max(wallImpactSpeed, Math.hypot(obj.vx, obj.vy));
        obj.vx = Math.abs(obj.vx) * 0.35;
      } else if (obj.x > ARENA.right - obj.radius) {
        obj.x = ARENA.right - obj.radius;
        wallImpactSpeed = Math.max(wallImpactSpeed, Math.hypot(obj.vx, obj.vy));
        obj.vx = -Math.abs(obj.vx) * 0.35;
      }
      if (obj.y < ARENA.top + obj.radius) {
        obj.y = ARENA.top + obj.radius;
        wallImpactSpeed = Math.max(wallImpactSpeed, Math.hypot(obj.vx, obj.vy));
        obj.vy = Math.abs(obj.vy) * 0.35;
      } else if (obj.y > ARENA.bottom - obj.radius) {
        obj.y = ARENA.bottom - obj.radius;
        wallImpactSpeed = Math.max(wallImpactSpeed, Math.hypot(obj.vx, obj.vy));
        obj.vy = -Math.abs(obj.vy) * 0.35;
      }

      if (
        obj.kind === "enemy" &&
        obj.state === "thrown" &&
        wallImpactSpeed >= WALL_DAMAGE_SPEED &&
        obj.impactCooldown <= 0
      ) {
        if (this.damageEnemyByWall(obj, wallImpactSpeed)) {
          continue;
        }
      }

      if (obj.state === "thrown" && obj.kind === "enemy" && Phaser.Geom.Rectangle.Contains(HAZARD, obj.x, obj.y)) {
        this.killEnemy("furnace");
        continue;
      }
      if (obj.state === "thrown" && obj.kind === "crate" && Phaser.Geom.Rectangle.Contains(HAZARD, obj.x, obj.y)) {
        this.recycleCrate();
      }
    }
  }

  private updateContacts(): void {
    const { enemy, crate } = this;

    // Enemy contact hurts any active player.
    if (enemy.alive && enemy.state === "free") {
      for (const player of this.players) {
        if (
          !player.downed &&
          player.invuln <= 0 &&
          Phaser.Math.Distance.Between(player.x, player.y, enemy.x, enemy.y) <
            PLAYER_RADIUS + enemy.radius - 2
        ) {
          this.damagePlayer(player);
        }
      }
    }

    // A thrown crate can bowl an enemy into the hazard.
    if (
      crate.alive &&
      enemy.alive &&
      crate.state === "thrown" &&
      enemy.state === "free" &&
      Math.hypot(crate.vx, crate.vy) > 250 &&
      Phaser.Math.Distance.Between(crate.x, crate.y, enemy.x, enemy.y) < crate.radius + enemy.radius
    ) {
      enemy.state = "thrown";
      enemy.vx = crate.vx * 0.86;
      enemy.vy = crate.vy * 0.86;
      enemy.throwTimer = 0.7;
      crate.vx *= 0.42;
      crate.vy *= 0.42;
      this.sfx.hit();
      this.cameras.main.shake(90, 0.004);
      this.showFloatingText(enemy.x, enemy.y - 26, "保龄球！", "#9be7e0", 17);
    }
  }

  private bitePlayer(player: GamePlayer, target: GrabObject): void {
    player.enemyBiteWindup = 0;
    player.hookState = "idle";
    player.hookTarget = null;
    target.state = "free";
    target.vx = 0;
    target.vy = 0;

    if (player.invuln <= 0) {
      this.damagePlayer(player, "被反咬！");
    } else {
      this.showFloatingText(target.x, target.y - 30, "反咬落空", "#ffd166", 16);
    }
  }

  private damagePlayer(player: GamePlayer, label = "被撞了！"): void {
    if (this.gameOver || player.downed) return;
    if (player.invuln > 0) return;
    player.hp -= 1;
    this.hitsTaken += 1;
    player.invuln = 1.1;

    const dx = player.x - this.enemy.x;
    const dy = player.y - this.enemy.y;
    const dist = Math.hypot(dx, dy) || 1;
    player.x = Phaser.Math.Clamp(
      player.x + (dx / dist) * 34,
      ARENA.left + PLAYER_RADIUS,
      ARENA.right - PLAYER_RADIUS,
    );
    player.y = Phaser.Math.Clamp(
      player.y + (dy / dist) * 34,
      ARENA.top + PLAYER_RADIUS,
      ARENA.bottom - PLAYER_RADIUS,
    );

    this.cameras.main.flash(100, 255, 110, 135);
    this.cameras.main.shake(130, 0.007);
    this.sfx.hurt();
    this.showFloatingText(player.x, player.y - 32, label, "#ff9bab", 18);

    if (player.hp <= 0) {
      player.hp = 0;
      player.downed = true;
      player.reviveProgress = 0;
      player.pointerHeld = false;
      player.hookState = "idle";
      player.hookTarget = null;
      player.enemyBiteWindup = 0;

      if (this.players.every((candidate) => candidate.downed)) {
        this.endRound("dead");
      } else {
        this.showFloatingText(player.x, player.y - 34, "倒地！", "#ff9bab", 20);
      }
    }
    this.updateHud();
  }

  private updateRevives(dt: number): void {
    if (this.gameOver) return;

    for (const downed of this.players) {
      if (!downed.downed) continue;

      const reviver = this.players.find(
        (candidate) =>
          candidate !== downed &&
          !candidate.downed &&
          candidate.reviveHeld &&
          Phaser.Math.Distance.Between(candidate.x, candidate.y, downed.x, downed.y) <= REVIVE_RANGE,
      );

      if (reviver) {
        downed.reviveProgress = Math.min(1, downed.reviveProgress + dt / REVIVE_TIME);
        if (downed.reviveProgress >= 1) {
          downed.downed = false;
          downed.hp = 1;
          downed.invuln = 1.5;
          downed.reviveProgress = 0;
          this.showFloatingText(downed.x, downed.y - 36, "救起！", "#9be7e0", 20);
          this.sfx.attach();
        }
      } else {
        downed.reviveProgress = Math.max(0, downed.reviveProgress - dt * 0.45);
      }
    }
  }

  private endRound(reason: "time" | "dead"): void {
    if (this.gameOver) return;
    this.gameOver = true;
    this.roundReason = reason;
    for (const player of this.players) {
      player.pointerHeld = false;
      player.enemyBiteWindup = 0;
      player.hookState = "idle";
      player.hookTarget = null;
    }
    const title =
      reason === "time" ? "时间到！" : this.players.length > 1 ? "队伍倒下了" : "被废料怪撞倒了";
    const isNewBest = this.score > this.bestScore;
    if (isNewBest) {
      this.bestScore = this.score;
      try {
        window.localStorage.setItem("hook-graybox-best", String(this.bestScore));
      } catch {
        // localStorage can be unavailable in private mode; the round still ends.
      }
    }
    const bestLine = isNewBest ? "新纪录！" : `最佳 ${this.bestScore.toString().padStart(4, "0")}`;
    this.gameOverText.setText(
      `${title}\n回收分 ${this.score} · 风格 ${this.rating}\n钩中 ${this.hookHits}/${this.shots} · 击杀 ${this.kills} · 完美 ${this.perfectThrows} · 受伤 ${this.hitsTaken}\n${bestLine}\n按 R 再来一局`,
    );
    this.overlay.setVisible(true);
    this.gameOverText.setVisible(true);
    this.updateHud();
  }

  private damageEnemyByWall(obj: GrabObject, impactSpeed: number): boolean {
    if (obj.kind !== "enemy" || !obj.alive || obj.hp <= 0) return false;
    obj.impactCooldown = 0.2;
    const beforeHp = obj.hp;
    const lethal = impactSpeed >= WALL_KILL_SPEED;
    obj.hp = Math.max(lethal ? 0 : 1, obj.hp - 1);
    this.sfx.hit();
    this.cameras.main.shake(95, 0.005);

    if (obj.hp <= 0) {
      this.killEnemy("wall");
      return true;
    }

    const text = obj.hp < beforeHp ? "撞墙 -1" : "速度不够";
    this.showFloatingText(obj.x, obj.y - 30, text, "#ffd166", 16);
    return false;
  }

  private killEnemy(method: KillMethod): void {
    if (!this.enemy.alive) return;
    const e = this.enemy;
    e.alive = false;
    e.state = "recycled";
    e.vx = 0;
    e.vy = 0;
    e.respawnTimer = 1.0;

    for (const player of this.players) {
      if (player.hookTarget === e) {
        player.enemyBiteWindup = 0;
        player.hookState = "idle";
        player.hookTarget = null;
      }
    }

    const meta: Record<KillMethod, { points: number; label: string; color: string }> = {
      furnace: { points: 100, label: "环境击杀", color: "#ffe3a3" },
      wall: { points: 110, label: "高速撞墙", color: "#ffd166" },
      melee: { points: 120, label: "近战击杀", color: "#fff0b2" },
      nail: { points: 90, label: "射钉枪补刀", color: "#bfeaff" },
    };
    const { points, label, color } = meta[method];
    this.score += points;
    this.kills += 1;
    this.updateRating();

    const burstX = method === "furnace" ? HAZARD.centerX : Phaser.Math.Clamp(e.x, 80, 1200);
    const burstY = method === "furnace" ? HAZARD.centerY : Phaser.Math.Clamp(e.y, 110, 660);
    const textX = method === "furnace" ? HAZARD.centerX : Phaser.Math.Clamp(e.x, 120, 1120);
    const textY = method === "furnace" ? HAZARD.bottom + 56 : burstY - 34;
    this.showFloatingText(textX, textY, `${label} +${points}`, color, 22, method === "furnace" ? 18 : 44);
    const burstColor =
      method === "melee" ? 0xfff0b2 : method === "nail" ? 0x9be7e0 : 0xff6b8a;
    this.spawnBurst(burstX, burstY, burstColor, 10);
    this.cameras.main.shake(150, 0.006);
    this.sfx.kill();
    this.updateHud();
  }

  private recycleCrate(): void {
    if (!this.crate.alive) return;
    const c = this.crate;
    c.alive = false;
    c.state = "recycled";
    c.vx = 0;
    c.vy = 0;
    c.respawnTimer = 1.4;

    for (const player of this.players) {
      if (player.hookTarget === c) {
        player.hookState = "idle";
        player.hookTarget = null;
      }
    }

    this.score += 20;
    this.updateRating();
    this.showFloatingText(HAZARD.centerX + 82, HAZARD.bottom + 56, "废料回收 +20", "#ffb057", 17, 18);
    this.spawnBurst(HAZARD.centerX + 40, HAZARD.centerY, 0xffb057, 6);
    this.sfx.recycle();
    this.updateHud();
  }

  private updateRating(): void {
    this.rating =
      this.score >= 700 ? "S" : this.score >= 450 ? "A" : this.score >= 250 ? "B" : this.score >= 100 ? "C" : "D";
  }

  private showFloatingText(x: number, y: number, text: string, color: string, size: number, rise = 46): void {
    const screen = this.projectWorld(x, y, 24);
    const label = this.add
      .text(screen.x, screen.y, text, {
        fontFamily: FONT,
        fontSize: `${size}px`,
        fontStyle: "bold",
        color,
      })
      .setOrigin(0.5)
      .setDepth(8)
      .setResolution(2);
    this.tweens.add({
      targets: label,
      y: screen.y - rise,
      alpha: 0,
      duration: 760,
      ease: "Cubic.easeOut",
      onComplete: () => label.destroy(),
    });
  }

  private spawnBurst(x: number, y: number, color: number, count: number): void {
    const screen = this.projectWorld(x, y, 22);
    for (let i = 0; i < count; i += 1) {
      const angle = Phaser.Math.FloatBetween(0, Math.PI * 2);
      const distance = Phaser.Math.Between(18, 72);
      const circle = this.add.circle(screen.x, screen.y, Phaser.Math.Between(2, 5), color).setDepth(8);
      this.tweens.add({
        targets: circle,
        x: screen.x + Math.cos(angle) * distance,
        y: screen.y + Math.sin(angle) * distance * 0.7,
        alpha: 0,
        scale: 0.2,
        duration: Phaser.Math.Between(320, 520),
        ease: "Cubic.easeOut",
        onComplete: () => circle.destroy(),
      });
    }
  }

  private updateHud(): void {
    this.scoreText.setText(`回收分 ${this.score.toString().padStart(4, "0")}`);
    this.ratingText.setText(`风格 ${this.rating}`);
    const hpLine = this.players
      .map((player) => {
        if (player.downed) return `P${player.index + 1} 倒地`;
        const hearts = "♥".repeat(Math.max(0, player.hp)) + "♡".repeat(Math.max(0, 3 - player.hp));
        return `P${player.index + 1} ${hearts}`;
      })
      .join("  ");
    this.hpText.setText(hpLine);
    this.timerText.setText(`剩余 ${Math.max(0, this.remainingTime).toFixed(1)}s`);
    this.timerText.setColor(this.remainingTime <= 10 ? "#ff9bab" : "#dff7f4");
    this.bestText.setText(`最佳 ${this.bestScore.toString().padStart(4, "0")}`);
    const local = this.localPlayer;
    const def = WEAPON_DEFS[local.weapon];
    let weaponStatus = "";
    if (local.weapon === "nailgun") {
      weaponStatus =
        local.reloadTimer > 0
          ? ` · 装填中 ${local.reloadTimer.toFixed(1)}s`
          : ` · 钉子 ${local.ammo}/${def.maxAmmo}`;
    } else if (local.weapon === "netgun") {
      weaponStatus = " · 定身控制";
    } else if (local.weapon === "fork") {
      weaponStatus = " · 长距离推击";
    } else {
      weaponStatus = " · 短距离击退";
    }
    this.weaponText.setText(`工具：${def.name}${weaponStatus} · 收满后 0.15s 内松手可完美释放`);
  }

  private findHoveredObject(): GrabObject | null {
    if (
      !this.pointerMoved ||
      this.gameOver ||
      this.localPlayer.downed ||
      this.localPlayer.hookState !== "idle"
    ) {
      return null;
    }
    const pointer = this.getPointerWorld();
    let best: GrabObject | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const obj of [this.enemy, this.crate, this.anchor]) {
      if (!obj.alive || obj.state !== "free") continue;
      const distance = Phaser.Math.Distance.Between(pointer.x, pointer.y, obj.x, obj.y);
      if (distance <= obj.radius + 14 && distance < bestDistance) {
        best = obj;
        bestDistance = distance;
      }
    }
    return best;
  }

  private distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const vx = bx - ax;
    const vy = by - ay;
    const wx = px - ax;
    const wy = py - ay;
    const lenSq = vx * vx + vy * vy;
    let t = 0;
    if (lenSq > 0) {
      t = Phaser.Math.Clamp((wx * vx + wy * vy) / lenSq, 0, 1);
    }
    const cx = ax + t * vx;
    const cy = ay + t * vy;
    return Math.hypot(px - cx, py - cy);
  }

  private drawWorldCircle(
    g: Phaser.GameObjects.Graphics,
    cx: number,
    cy: number,
    radius: number,
    z: number,
    color: number,
    alpha: number,
    width: number,
  ): void {
    const points: Phaser.Geom.Point[] = [];
    const segments = 56;
    for (let i = 0; i < segments; i += 1) {
      const angle = (i / segments) * Math.PI * 2;
      const p = this.projectWorld(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, z);
      points.push(new Phaser.Geom.Point(p.x, p.y));
    }
    g.lineStyle(width, color, alpha);
    g.strokePoints(points, true, true);
  }

  private drawWorldArc(
    g: Phaser.GameObjects.Graphics,
    cx: number,
    cy: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    z: number,
    color: number,
    alpha: number,
    width: number,
  ): void {
    const segments = 20;
    g.lineStyle(width, color, alpha);
    g.beginPath();
    for (let i = 0; i <= segments; i += 1) {
      const angle = startAngle + ((endAngle - startAngle) * i) / segments;
      const p = this.projectWorld(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, z);
      if (i === 0) g.moveTo(p.x, p.y);
      else g.lineTo(p.x, p.y);
    }
    g.strokePath();
  }

  private drawCylinder(
    g: Phaser.GameObjects.Graphics,
    base: { x: number; y: number; scale: number },
    radius: number,
    height: number,
    sideColor: number,
    topColor: number,
    alpha: number,
  ): { topY: number; rx: number; ry: number } {
    const rx = radius * base.scale;
    const ry = rx * VIEW_GROUND_Y_SCALE;
    const topY = base.y - height * base.scale;

    g.fillStyle(0x02060b, 0.34 * alpha);
    g.fillEllipse(base.x, base.y + 4 * base.scale, rx * 2.4, ry * 1.9);

    g.fillStyle(sideColor, alpha);
    g.fillEllipse(base.x, base.y, rx * 2, ry * 2);
    g.fillEllipse(base.x, topY, rx * 2, ry * 2);
    g.fillRect(base.x - rx, topY, rx * 2, height * base.scale);

    g.fillStyle(0xffffff, 0.06 * alpha);
    g.fillRect(base.x - rx * 0.65, topY, rx * 0.28, height * base.scale);

    g.fillStyle(topColor, alpha);
    g.fillEllipse(base.x, topY, rx * 2, ry * 2);
    g.lineStyle(2, 0x07131f, 0.95);
    g.strokeEllipse(base.x, topY, rx * 2, ry * 2);
    return { topY, rx, ry };
  }

  private drawPlayer(g: Phaser.GameObjects.Graphics, p: GamePlayer): void {
    const base = this.projectWorld(p.x, p.y);
    const height = p.downed ? 20 : 38;
    const blink = p.invuln > 0 && Math.floor(this.time.now / 70) % 2 === 0;
    const alpha = p.downed ? 0.55 : blink ? 0.45 : 1;
    const sideColor = p.index === 0 ? 0x1c8a83 : 0x4a5fa8;
    const topColor = p.index === 0 ? 0x6fe9db : 0x9eb8ff;
    this.drawCylinder(g, base, PLAYER_RADIUS, height, sideColor, topColor, alpha);

    if (p.downed) return;

    const a = p.aimAngle;
    const eyeForward = 6;
    const eyeSide = 5;
    const eyePositions = [1, -1].map((side) =>
      this.projectWorld(
        p.x + Math.cos(a) * eyeForward - Math.sin(a) * eyeSide * side,
        p.y + Math.sin(a) * eyeForward + Math.cos(a) * eyeSide * side,
        height,
      ),
    );
    g.fillStyle(0xffffff, alpha);
    for (const eye of eyePositions) g.fillCircle(eye.x, eye.y, 3.2 * eye.scale);
    g.fillStyle(0x07131f, alpha);
    for (const eye of eyePositions) g.fillCircle(eye.x, eye.y, 1.5 * eye.scale);
  }

  private drawEnemy(g: Phaser.GameObjects.Graphics): void {
    const e = this.enemy;
    const base = this.projectWorld(e.x, e.y);
    const height = 34;
    this.drawCylinder(g, base, e.radius, height, 0x8e263e, 0xff6b8a, 1);

    const target = this.nearestActivePlayer(e.x, e.y) ?? this.players[0];
    const angle = Phaser.Math.Angle.Between(e.x, e.y, target.x, target.y);
    const eyeForward = e.radius * 0.34;
    const eyeSide = e.radius * 0.36;
    const eyePositions = [1, -1].map((side) =>
      this.projectWorld(
        e.x + Math.cos(angle) * eyeForward - Math.sin(angle) * eyeSide * side,
        e.y + Math.sin(angle) * eyeForward + Math.cos(angle) * eyeSide * side,
        height,
      ),
    );
    g.fillStyle(0xffffff, 0.95);
    for (const eye of eyePositions) g.fillCircle(eye.x, eye.y, 3.5 * eye.scale);
    g.fillStyle(0x2a0710, 1);
    for (const eye of eyePositions) g.fillCircle(eye.x, eye.y, 1.6 * eye.scale);

    if (e.maxHp > 0) {
      const top = this.projectWorld(e.x, e.y, height);
      const pipY = top.y - 12 * top.scale;
      for (let i = 0; i < e.maxHp; i += 1) {
        g.fillStyle(i < e.hp ? 0xffd166 : 0x4a2430, 0.95);
        g.fillCircle(
          top.x - ((e.maxHp - 1) * 5 * top.scale) / 2 + i * 5 * top.scale,
          pipY,
          2.4 * top.scale,
        );
      }
    }
  }

  private drawCrate(g: Phaser.GameObjects.Graphics): void {
    const c = this.crate;
    const base = this.projectWorld(c.x, c.y);
    const r = c.radius;
    const h = 36;
    const s = base.scale;

    g.fillStyle(0x02060b, 0.34);
    g.fillEllipse(base.x, base.y + 5 * s, r * s * 2.6, r * s * VIEW_GROUND_Y_SCALE * 1.9);

    const sideSign = base.x < VIEW_CENTER_X ? 1 : -1;
    const sideX = c.x + sideSign * r;
    const sideFace = [
      this.projectWorld(sideX, c.y - r, 0),
      this.projectWorld(sideX, c.y + r, 0),
      this.projectWorld(sideX, c.y + r, h),
      this.projectWorld(sideX, c.y - r, h),
    ].map((p) => new Phaser.Geom.Point(p.x, p.y));
    g.fillStyle(0x8a3d0c, 1);
    g.fillPoints(sideFace, true);

    const frontFace = [
      this.projectWorld(c.x - r, c.y + r, h),
      this.projectWorld(c.x + r, c.y + r, h),
      this.projectWorld(c.x + r, c.y + r, 0),
      this.projectWorld(c.x - r, c.y + r, 0),
    ].map((p) => new Phaser.Geom.Point(p.x, p.y));
    g.fillStyle(0xb45c1d, 1);
    g.fillPoints(frontFace, true);

    const topFace = [
      this.projectWorld(c.x - r, c.y - r, h),
      this.projectWorld(c.x + r, c.y - r, h),
      this.projectWorld(c.x + r, c.y + r, h),
      this.projectWorld(c.x - r, c.y + r, h),
    ].map((p) => new Phaser.Geom.Point(p.x, p.y));
    g.fillStyle(0xffb057, 1);
    g.fillPoints(topFace, true);
    g.lineStyle(2, 0x5c2e0d, 0.95);
    g.strokePoints(topFace, true, true);
    g.lineStyle(1.5, 0x8a3d0c, 0.85);
    g.lineBetween(topFace[0].x, topFace[0].y, topFace[2].x, topFace[2].y);
    g.lineBetween(topFace[1].x, topFace[1].y, topFace[3].x, topFace[3].y);
  }

  private renderGame(): void {
    const g = this.gfx;
    const ground = this.groundGfx;
    const local = this.localPlayer;
    g.clear();
    ground.clear();
    this.biteText.setVisible(false);
    this.reviveText.setVisible(false);

    if (!this.gameOver) {
      this.drawWorldCircle(ground, local.x, local.y, HOOK_RANGE, 0, 0x1f7a8c, 0.22, 1);
      this.drawWorldCircle(ground, this.anchor.x, this.anchor.y, this.anchor.radius + 6, 0, 0x5ec8df, 0.4, 2);

      const pointerWorld = this.getPointerWorld();
      const localAimAngle = this.getPointerAimAngle(local);
      const aimLength = Math.min(
        260,
        Phaser.Math.Distance.Between(local.x, local.y, pointerWorld.x, pointerWorld.y),
      );
      if (this.pointerMoved && !local.downed && aimLength > 20) {
        const aimX = local.x + Math.cos(localAimAngle) * aimLength;
        const aimY = local.y + Math.sin(localAimAngle) * aimLength;
        const from = this.projectWorld(local.x, local.y);
        const to = this.projectWorld(aimX, aimY);
        ground.lineStyle(1, 0x77d4d2, 0.18);
        ground.lineBetween(from.x, from.y, to.x, to.y);
      }

      const hovered = this.findHoveredObject();
      if (hovered) {
        this.drawWorldCircle(ground, hovered.x, hovered.y, hovered.radius + 10, 0, 0xfff0b2, 0.78, 2);
      }
    }

    // Enemy bite windup ring, drawn on the ground.
    const bitingPlayer = this.players.find((player) => player.enemyBiteWindup > 0);
    if (this.enemy.alive && bitingPlayer) {
      this.drawWorldCircle(ground, this.enemy.x, this.enemy.y, this.enemy.radius + 9, 0, 0x7a2332, 0.55, 2);
      const biteProgress = 1 - bitingPlayer.enemyBiteWindup / ENEMY_BITE_WINDUP;
      this.drawWorldArc(
        ground,
        this.enemy.x,
        this.enemy.y,
        this.enemy.radius + 9,
        -Math.PI / 2,
        -Math.PI / 2 + biteProgress * Math.PI * 2,
        0,
        0xff4d6d,
        0.95,
        3,
      );
    }

    // Perfect-release window rings, rooted enemy rings, and melee swing arcs.
    for (const player of this.players) {
      if (player.perfectWindow > 0) {
        this.drawWorldCircle(ground, player.x, player.y, PLAYER_RADIUS + 9, 0, 0xffd166, 0.9, 2);
      }
      if (player.meleeAnim <= 0) continue;
      const progress = 1 - player.meleeAnim / MELEE_ANIM;
      const swingAngle = player.meleeAngle - 0.85 + progress * 1.7;
      const meleeRange = WEAPON_DEFS[player.weapon].melee
        ? WEAPON_DEFS[player.weapon].range
        : 56;
      const arcColor = player.weapon === "fork" ? 0xffb057 : 0xfff0b2;
      this.drawWorldArc(
        ground,
        player.x,
        player.y,
        meleeRange * 0.85,
        swingAngle - 0.55,
        swingAngle + 0.55,
        18,
        arcColor,
        0.85,
        4,
      );
    }
    if (this.enemy.alive && this.enemy.rootTime > 0) {
      this.drawWorldCircle(ground, this.enemy.x, this.enemy.y, this.enemy.radius + 12, 0, 0x9be7e0, 0.8, 2);
    }

    // Hook ropes.
    for (const player of this.players) {
      if (player.hookState === "idle") continue;
      const target = player.hookTarget;
      const hx = target && target.alive ? target.x : player.hookX;
      const hy = target && target.alive ? target.y : player.hookY;
      const from = this.projectWorld(player.x, player.y, 16);
      const to = this.projectWorld(hx, hy, 16);
      ground.lineStyle(3, 0x9be7e0, 0.95);
      ground.lineBetween(from.x, from.y, to.x, to.y);
      ground.fillStyle(0xfff0b2, 1);
      ground.fillCircle(to.x, to.y, 5 * to.scale);
    }

    // Downed players: revival rings and the local rescue prompt.
    let revivePromptPlayer: GamePlayer | null = null;
    for (const player of this.players) {
      if (!player.downed) continue;
      this.drawWorldCircle(ground, player.x, player.y, PLAYER_RADIUS + 11, 0, 0x40557a, 0.5, 2);
      this.drawWorldArc(
        ground,
        player.x,
        player.y,
        PLAYER_RADIUS + 11,
        -Math.PI / 2,
        -Math.PI / 2 + player.reviveProgress * Math.PI * 2,
        0,
        0x9eb8ff,
        0.95,
        3,
      );
      if (
        !this.gameOver &&
        !local.downed &&
        Phaser.Math.Distance.Between(local.x, local.y, player.x, player.y) <= REVIVE_RANGE
      ) {
        revivePromptPlayer = player;
      }
    }

    // Depth-sort the interactive objects by their world Y.
    const drawables: Array<{ y: number; draw: () => void }> = [];
    if (this.crate.alive) drawables.push({ y: this.crate.y, draw: () => this.drawCrate(g) });
    if (this.enemy.alive) drawables.push({ y: this.enemy.y, draw: () => this.drawEnemy(g) });
    for (const player of this.players) {
      drawables.push({ y: player.y, draw: () => this.drawPlayer(g, player) });
    }
    drawables.sort((a, b) => a.y - b.y).forEach((drawable) => drawable.draw());

    if (this.enemy.alive && bitingPlayer) {
      const labelPos = this.projectWorld(this.enemy.x, this.enemy.y, 54);
      this.biteText.setPosition(labelPos.x, labelPos.y).setVisible(true);
    }
    if (revivePromptPlayer) {
      const pos = this.projectWorld(revivePromptPlayer.x, revivePromptPlayer.y, 48);
      this.reviveText.setPosition(pos.x, pos.y).setVisible(true);
    }

    // A subtle reticle at the pointer.
    const pointer = this.input.activePointer;
    if (
      this.pointerMoved &&
      Number.isFinite(pointer.x) &&
      pointer.x >= 0 &&
      pointer.x <= WIDTH &&
      pointer.y >= 0 &&
      pointer.y <= HEIGHT
    ) {
      g.lineStyle(1, 0xdff7f4, 0.3);
      g.strokeCircle(pointer.x, pointer.y, 6);
    }
  }

  private getDebugState(): unknown {
    const local = this.localPlayer;
    return {
      mode: this.context.mode,
      score: this.score,
      rating: this.rating,
      hp: local.hp,
      remainingTime: this.remainingTime,
      gameOver: this.gameOver,
      shots: this.shots,
      hookHits: this.hookHits,
      kills: this.kills,
      hitsTaken: this.hitsTaken,
      perfectThrows: this.perfectThrows,
      hookState: local.hookState,
      hookTarget: local.hookTarget?.kind ?? null,
      enemyBiteWindup: local.enemyBiteWindup,
      weapon: local.weapon,
      ammo: local.ammo,
      reloadTimer: local.reloadTimer,
      perfectWindow: local.perfectWindow,
      reelReady: local.reelReady,
      pointer: this.getPointerWorld(),
      transport: this.context.socket?.transport ?? "none",
      icePath: this.context.socket?.connectionPath ?? "none",
      rttMs: this.context.socket?.rttMs ?? null,
      relayRttMs: this.context.socket?.relayRttMs ?? null,
      ablyReady: this.context.socket?.ablyReady ?? false,
      ablyRttMs: this.context.socket?.ablyRttMs ?? null,
      interpolationUnderruns: this.interpolationUnderruns,
      player: {
        x: local.x,
        y: local.y,
        invuln: local.invuln,
        downed: local.downed,
        reviveProgress: local.reviveProgress,
      },
      players: this.players.map((player) => ({
        index: player.index,
        x: player.x,
        y: player.y,
        hp: player.hp,
        invuln: player.invuln,
        aimAngle: player.aimAngle,
        aimTargetX: player.aimTargetX,
        aimTargetY: player.aimTargetY,
        downed: player.downed,
        reviveProgress: player.reviveProgress,
        hookState: player.hookState,
        hookTarget: player.hookTarget?.kind ?? null,
        enemyBiteWindup: player.enemyBiteWindup,
        weapon: player.weapon,
        ammo: player.ammo,
        reloadTimer: player.reloadTimer,
        perfectWindow: player.perfectWindow,
      })),
      enemy: {
        x: this.enemy.x,
        y: this.enemy.y,
        state: this.enemy.state,
        alive: this.enemy.alive,
        hp: this.enemy.hp,
        maxHp: this.enemy.maxHp,
        rootTime: this.enemy.rootTime,
      },
      anchor: { x: this.anchor.x, y: this.anchor.y },
      crate: { x: this.crate.x, y: this.crate.y, state: this.crate.state, alive: this.crate.alive },
    };
  }

  update(_time: number, delta: number): void {
    const dt = Math.min(delta / 1000, 0.05);

    if (this.paused) {
      return;
    }

    if (this.context.mode === "guest") {
      this.updateGuest(dt);
      return;
    }

    if (this.gameOver) {
      this.renderGame();
      this.updateHud();
      this.sendSnapshots(dt);
      return;
    }

    this.remainingTime = Math.max(0, this.remainingTime - dt);
    if (this.remainingTime <= 0) {
      this.endRound("time");
      this.renderGame();
      this.updateHud();
      this.sendSnapshot();
      return;
    }

    this.updateInputSafeguard();
    this.updatePlayers(dt);
    this.updateHooks(dt);
    this.updateObjects(dt);
    this.updateContacts();
    this.updateRevives(dt);
    this.renderGame();
    this.updateHud();
    this.sendSnapshots(dt);
  }
}
