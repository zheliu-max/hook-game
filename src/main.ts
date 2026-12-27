import Phaser from "phaser";
import "./style.css";
import { GrayboxScene } from "./scene";
import { GameSocket, type GameContext, type GameMode, type PublicRoom } from "./net";

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
};

const lobby = $<HTMLDivElement>("lobby");
const lobbyStatus = $<HTMLDivElement>("lobbyStatus");
const soloRow = $<HTMLDivElement>("soloRow");
const lobbyDivider = $<HTMLDivElement>("lobbyDivider");
const lobbyOnline = $<HTMLDivElement>("lobbyOnline");
const onlineDetails = $<HTMLDetailsElement>("onlineDetails");
const soloBtn = $<HTMLButtonElement>("soloBtn");
const createBtn = $<HTMLButtonElement>("createBtn");
const joinBtn = $<HTMLButtonElement>("joinBtn");
const roomCodeInput = $<HTMLInputElement>("roomCodeInput");
const roomPanel = $<HTMLDivElement>("roomPanel");
const roomCode = $<HTMLElement>("roomCode");
const roomRole = $<HTMLElement>("roomRole");
const hostState = $<HTMLElement>("hostState");
const guestState = $<HTMLElement>("guestState");
const copyBtn = $<HTMLButtonElement>("copyBtn");
const startBtn = $<HTMLButtonElement>("startBtn");
const leaveBtn = $<HTMLButtonElement>("leaveBtn");
const roomHint = $<HTMLDivElement>("roomHint");
const leaveGameBtn = $<HTMLButtonElement>("leaveGameBtn");
const netMode = $<HTMLDivElement>("netMode");

const params = new URLSearchParams(window.location.search);
const autoSolo = params.has("solo");
const autoJoinCode = params.get("room");
// Keep old invite links and network tests usable without making the experimental
// online controls the default lobby experience.
const openOnlineFromQuery = Boolean(autoJoinCode) || params.has("online") || params.has("ably");

let socket: GameSocket | null = null;
let activeGame: Phaser.Game | null = null;
let currentRoom: PublicRoom | null = null;
let localIsHost = false;
let gameStarted = false;
let activeGameMode: GameMode | null = null;
let autoJoinAttempted = false;
let ablyConfigPromise: Promise<boolean> | null = null;
const ablyDisabledByParam = params.get("ably") === "0";

function getAblyConfig(): Promise<boolean> {
  if (ablyDisabledByParam) return Promise.resolve(false);
  if (!ablyConfigPromise) {
    ablyConfigPromise = fetch("/config", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { ably?: boolean } | null) => Boolean(payload?.ably))
      .catch(() => false);
  }
  return ablyConfigPromise;
}

function prepareAblyForRoom(roomCode: string): void {
  void getAblyConfig().then((enabled) => {
    if (enabled && currentRoom?.code === roomCode && socket) {
      socket.enableAbly(roomCode);
    }
  });
}

function setStatus(text: string, kind: "" | "ok" | "error" = ""): void {
  lobbyStatus.textContent = text;
  lobbyStatus.classList.toggle("ok", kind === "ok");
  lobbyStatus.classList.toggle("error", kind === "error");
}

function isConnected(): boolean {
  return Boolean(socket?.connected);
}

function updateLobbyUi(): void {
  const inRoom = Boolean(currentRoom);
  roomPanel.hidden = !inRoom;
  soloRow.hidden = inRoom;
  lobbyDivider.hidden = inRoom;
  lobbyOnline.hidden = inRoom;
  if (inRoom || openOnlineFromQuery) onlineDetails.open = true;

  createBtn.disabled = !isConnected();
  joinBtn.disabled = !isConnected();
  soloBtn.disabled = false;

  if (currentRoom) {
    roomCode.textContent = currentRoom.code;
    roomRole.textContent = localIsHost ? "主机" : "访客";
    hostState.textContent = "已加入";
    guestState.textContent = currentRoom.guestId ? "已加入" : "等待加入";
    copyBtn.hidden = false;
    leaveBtn.hidden = false;
    startBtn.hidden = !localIsHost;
    startBtn.disabled = !localIsHost || !currentRoom.guestId || !isConnected();

    if (localIsHost) {
      roomHint.textContent = currentRoom.guestId
        ? "两名玩家都到齐了，点“开始游戏”。开始后请保持主机页面在前台。"
        : "把邀请链接发给朋友；他加入后，点“开始游戏”。开始后请保持主机页面在前台。";
    } else {
      roomHint.textContent = "已加入房间，等待主机开始游戏。";
    }
  }

  if (!currentRoom) {
    startBtn.hidden = true;
    copyBtn.hidden = true;
    leaveBtn.hidden = true;
  }
}

function clearGame(): void {
  if (activeGame) {
    activeGame.destroy(true);
    activeGame = null;
  }
  leaveGameBtn.hidden = true;
  gameStarted = false;
  activeGameMode = null;
  netMode.hidden = true;
}

function startGame(context: GameContext): void {
  clearGame();
  activeGameMode = context.mode;
  lobby.hidden = true;
  leaveGameBtn.hidden = context.mode === "solo";
  (window as unknown as { __hookContext?: GameContext }).__hookContext = context;
  activeGame = new Phaser.Game({
    type: Phaser.AUTO,
    parent: "game",
    backgroundColor: "#070c14",
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: 1280,
      height: 720,
    },
    render: {
      antialias: true,
      powerPreference: "high-performance",
    },
    scene: [GrayboxScene],
  });
  gameStarted = true;

  // In online mode Phaser's default blur pause would freeze the host's authoritative
  // loop whenever the host switches windows. Keep the simulation running instead.
  if (context.mode !== "solo" && activeGame) {
    const game = activeGame as unknown as {
      events: Phaser.Events.EventEmitter;
      onBlur: (...args: unknown[]) => void;
      onFocus: (...args: unknown[]) => void;
      onHidden: (...args: unknown[]) => void;
      onVisible: (...args: unknown[]) => void;
    };
    game.events.off(Phaser.Core.Events.BLUR, game.onBlur, activeGame);
    game.events.off(Phaser.Core.Events.FOCUS, game.onFocus, activeGame);
    game.events.off(Phaser.Core.Events.HIDDEN, game.onHidden, activeGame);
    game.events.off(Phaser.Core.Events.VISIBLE, game.onVisible, activeGame);
  }
}

function returnToLobby(message: string, kind: "" | "ok" | "error" = ""): void {
  clearGame();
  currentRoom = null;
  localIsHost = false;
  lobby.hidden = false;
  updateLobbyUi();
  setStatus(message, kind);
}

function makeInviteLink(code: string): string {
  return `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
}

function copyInviteLink(): void {
  if (!currentRoom) return;
  const link = makeInviteLink(currentRoom.code);
  void navigator.clipboard
    .writeText(link)
    .then(() => setStatus("邀请链接已复制，发给朋友打开即可。", "ok"))
    .catch(() => {
      setStatus(`复制失败，请手动发送：${link}`, "error");
    });
}

function leaveRoom(): void {
  if (socket?.connected) socket.emit("leaveRoom", {});
  currentRoom = null;
  localIsHost = false;
  updateLobbyUi();
  setStatus("已离开房间。");
}

function joinRoom(code: string): void {
  if (!socket?.connected) {
    setStatus("房间服务器还没连上，请稍等。", "error");
    return;
  }
  const normalized = code.trim().toUpperCase();
  if (normalized.length < 5) {
    setStatus("请输入 5 位房间码。", "error");
    return;
  }
  joinBtn.disabled = true;
  socket.emit("joinRoom", normalized, (response: { ok: boolean; room?: PublicRoom; error?: string }) => {
    joinBtn.disabled = !isConnected();
    if (response?.ok && response.room) {
      currentRoom = response.room;
      localIsHost = response.room.hostId === socket?.id;
      updateLobbyUi();
      prepareAblyForRoom(currentRoom.code);
      setStatus("已加入房间，等待主机开始。", "ok");
    } else {
      setStatus(response?.error ?? "加入失败。", "error");
    }
  });
}

function connectSocket(): void {
  if (socket) return;
  setStatus("正在连接房间服务器…");
  socket = new GameSocket();
  (window as unknown as { __hookSocket?: GameSocket }).__hookSocket = socket;

  socket.on("connect", () => {
    setStatus("已连接房间服务器。", "ok");
    updateLobbyUi();

    if (autoJoinCode && !currentRoom && !autoJoinAttempted) {
      autoJoinAttempted = true;
      roomCodeInput.value = autoJoinCode.toUpperCase();
      joinRoom(autoJoinCode);
    }
  });

  socket.on("disconnect", () => {
    setStatus("与房间服务器断开。正在重连…", "error");
    updateLobbyUi();
  });

  socket.on("connect_error", () => {
    setStatus("房间服务器连接失败；单人模式不受影响。", "error");
    updateLobbyUi();
  });

  socket.on("roomUpdate", (room: PublicRoom) => {
    if (!currentRoom || currentRoom.code === room.code) {
      currentRoom = room;
      localIsHost = room.hostId === socket?.id;
      updateLobbyUi();
      prepareAblyForRoom(room.code);
    }
  });

  socket.on("startGame", async () => {
    if (!currentRoom || gameStarted) return;
    const roomCode = currentRoom.code;
    if (await getAblyConfig() && currentRoom?.code === roomCode && socket) {
      socket.enableAbly(roomCode);
    }
    socket?.beginPeer(localIsHost);
    updateLobbyUi();
    startGame({
      mode: localIsHost ? "host" : "guest",
      socket: socket ?? undefined,
      roomCode,
      localIndex: localIsHost ? 0 : 1,
    });
  });

  socket.on("roomClosed", () => {
    returnToLobby("主机离开了，房间已关闭。", "error");
  });

  socket.on("peerLeft", () => {
    if (currentRoom) {
      currentRoom.guestId = null;
    }
    if (gameStarted) {
      if (socket?.connected) socket.emit("leaveRoom", {});
      returnToLobby("队友离开了，本局结束。", "error");
      return;
    }
    updateLobbyUi();
    setStatus("队友离开了，正在等待新队友加入。", "error");
  });
}

function updateNetModeUi(): void {
  if (!gameStarted || !socket || activeGameMode === null || activeGameMode === "solo") {
    netMode.hidden = true;
    return;
  }
  const transport = socket.transport;
  netMode.hidden = false;
  const staleHost =
    activeGameMode === "guest" &&
    socket.lastSnapshotAt !== null &&
    performance.now() - socket.lastSnapshotAt > 1500;
  if (staleHost) {
    netMode.textContent = "主机画面暂停 · 请保持主机窗口在前台";
    netMode.dataset.mode = "stale";
    return;
  }
  if (socket.ablyReady) {
    netMode.textContent =
      socket.ablyRttMs !== null
        ? `Ably 中转 · ${Math.round(socket.ablyRttMs)}ms`
        : "Ably 中转";
    netMode.dataset.mode = "ably";
    return;
  }
  if (transport === "p2p") {
    const path = socket.connectionPath;
    let label = "WebRTC 连接";
    let mode = "p2p";
    if (path === "turn") {
      label = "TURN 中转";
      mode = "turn";
    } else if (path === "direct") {
      label = "P2P 直连";
    }
    if (socket.rttMs !== null) {
      label += ` · ${Math.round(socket.rttMs)}ms`;
    }
    netMode.textContent = label;
    netMode.dataset.mode = mode;
  } else {
    netMode.textContent =
      socket.relayRttMs !== null
        ? `云端中继 · ${Math.round(socket.relayRttMs)}ms`
        : "云端中继";
    netMode.dataset.mode = transport;
  }
}

function bindUi(): void {
  roomCodeInput.addEventListener("input", () => {
    roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
  });
  roomCodeInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") joinRoom(roomCodeInput.value);
  });

  soloBtn.addEventListener("click", () => {
    startGame({ mode: "solo", localIndex: 0 });
  });

  leaveGameBtn.addEventListener("click", () => {
    if (socket?.connected) socket.emit("leaveRoom", {});
    returnToLobby("已离开房间，可以重新创建或加入。");
  });

  createBtn.addEventListener("click", () => {
    if (!socket?.connected) {
      setStatus("房间服务器还没连上，请稍等。", "error");
      return;
    }
    createBtn.disabled = true;
    socket.emit("createRoom", (response: { ok: boolean; room?: PublicRoom; error?: string }) => {
      createBtn.disabled = !isConnected();
      if (response?.ok && response.room) {
        currentRoom = response.room;
        localIsHost = true;
        updateLobbyUi();
        prepareAblyForRoom(currentRoom.code);
        setStatus("房间已创建，等待队友加入。", "ok");
      } else {
        setStatus(response?.error ?? "创建失败。", "error");
      }
    });
  });

  joinBtn.addEventListener("click", () => joinRoom(roomCodeInput.value));
  copyBtn.addEventListener("click", copyInviteLink);
  leaveBtn.addEventListener("click", leaveRoom);

  startBtn.addEventListener("click", () => {
    if (!socket?.connected || !currentRoom) return;
    socket.emit("startGame", {}, (response: { ok: boolean; error?: string }) => {
      if (!response?.ok) {
        setStatus(response?.error ?? "无法开始游戏。", "error");
        updateLobbyUi();
      }
    });
  });
}

if (autoSolo) {
  lobby.hidden = true;
  startGame({ mode: "solo", localIndex: 0 });
} else {
  if (autoJoinCode) roomCodeInput.value = autoJoinCode.toUpperCase();
  bindUi();
  updateLobbyUi();
  connectSocket();
  window.setInterval(updateNetModeUi, 500);
}
