import express from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";

const app = express();
app.use(express.static(distDir));
app.get("/health", (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() });
});

// Serve the Vite build for all non-Socket.IO GET requests. Refresh-safe for lobby links.
app.use((req, res, next) => {
  if (req.method !== "GET" || req.path.startsWith("/socket.io")) {
    next();
    return;
  }
  const indexFile = path.join(distDir, "index.html");
  if (fs.existsSync(indexFile)) {
    res.sendFile(indexFile);
  } else {
    res.status(503).send("Client build not found. Run `pnpm build` first.");
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

/** @typedef {{ code: string, hostId: string, guestId: string | null, started: boolean, createdAt: number }} Room */

/** @type {Map<string, Room>} */
const rooms = new Map();
/** @type {Map<string, string>} */
const memberRoom = new Map();

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 5;

function makeRoomCode() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error("Could not allocate a room code");
}

function normalizeCode(value) {
  return String(value ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    guestId: room.guestId,
    started: room.started,
    players: [
      { id: room.hostId, slot: 0, role: "host" },
      ...(room.guestId ? [{ id: room.guestId, slot: 1, role: "guest" }] : []),
    ],
  };
}

function getRoom(socket) {
  const code = memberRoom.get(socket.id);
  return code ? rooms.get(code) ?? null : null;
}

function broadcastRoom(room) {
  io.to(room.code).emit("roomUpdate", publicRoom(room));
}

function removeFromRoom(socket, reason) {
  const code = memberRoom.get(socket.id);
  if (!code) return;
  memberRoom.delete(socket.id);
  socket.leave(code);

  const room = rooms.get(code);
  if (!room) return;

  if (room.hostId === socket.id) {
    io.to(code).emit("roomClosed", { code, reason: reason ?? "hostLeft" });
    rooms.delete(code);
    if (room.guestId) memberRoom.delete(room.guestId);
    io.in(code).socketsLeave(code);
    return;
  }

  if (room.guestId === socket.id) {
    room.guestId = null;
    io.to(room.hostId).emit("peerLeft", { code, reason: reason ?? "guestLeft" });
    if (!room.started) broadcastRoom(room);
    return;
  }
}

io.on("connection", (socket) => {
  socket.on("createRoom", (ack) => {
    const existing = getRoom(socket);
    if (existing) {
      if (typeof ack === "function") ack({ ok: false, error: "Already in a room" });
      return;
    }

    let code;
    try {
      code = makeRoomCode();
    } catch (error) {
      if (typeof ack === "function") ack({ ok: false, error: "No room codes available" });
      return;
    }

    /** @type {Room} */
    const room = {
      code,
      hostId: socket.id,
      guestId: null,
      started: false,
      createdAt: Date.now(),
    };
    rooms.set(code, room);
    memberRoom.set(socket.id, code);
    socket.join(code);
    if (typeof ack === "function") {
      ack({ ok: true, room: publicRoom(room), youAreHost: true });
    }
    broadcastRoom(room);
    console.log(`[room ${code}] created by ${socket.id}`);
  });

  socket.on("joinRoom", (rawCode, ack) => {
    const code = normalizeCode(rawCode);
    const room = rooms.get(code);
    if (!room) {
      if (typeof ack === "function") ack({ ok: false, error: "房间不存在" });
      return;
    }
    if (room.started) {
      if (typeof ack === "function") ack({ ok: false, error: "这一局已经开始" });
      return;
    }
    if (room.hostId === socket.id) {
      if (typeof ack === "function") ack({ ok: false, error: "你是这个房间的主机" });
      return;
    }
    if (room.guestId) {
      if (typeof ack === "function") ack({ ok: false, error: "房间已满" });
      return;
    }
    if (memberRoom.has(socket.id)) {
      if (typeof ack === "function") ack({ ok: false, error: "你已经在另一个房间" });
      return;
    }

    room.guestId = socket.id;
    memberRoom.set(socket.id, code);
    socket.join(code);
    if (typeof ack === "function") {
      ack({ ok: true, room: publicRoom(room), youAreHost: false });
    }
    broadcastRoom(room);
    io.to(room.hostId).emit("guestJoined", { code });
    console.log(`[room ${code}] guest joined ${socket.id}`);
  });

  socket.on("leaveRoom", (_payload, ack) => {
    removeFromRoom(socket, "left");
    if (typeof ack === "function") ack({ ok: true });
  });

  socket.on("startGame", (_payload, ack) => {
    const room = getRoom(socket);
    if (!room) {
      if (typeof ack === "function") ack({ ok: false, error: "不在房间里" });
      return;
    }
    if (room.hostId !== socket.id) {
      if (typeof ack === "function") ack({ ok: false, error: "只有主机可以开始" });
      return;
    }
    if (!room.guestId) {
      if (typeof ack === "function") ack({ ok: false, error: "还在等队友" });
      return;
    }
    if (room.started) {
      if (typeof ack === "function") ack({ ok: false, error: "游戏已经开始" });
      return;
    }

    room.started = true;
    const payload = { code: room.code, startedAt: Date.now() };
    if (typeof ack === "function") ack({ ok: true, room: publicRoom(room) });
    io.to(room.code).emit("startGame", payload);
    console.log(`[room ${room.code}] started`);
  });

  // Host → guest: authoritative world snapshot.
  socket.on("hostSnapshot", (snapshot) => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.id || !room.started || !room.guestId) return;
    io.to(room.guestId).emit("snapshot", snapshot);
  });

  // Guest → host: continuous input + one-shot actions.
  socket.on("guestInput", (input) => {
    const room = getRoom(socket);
    if (!room || room.guestId !== socket.id || !room.started) return;
    io.to(room.hostId).emit("guestInput", input);
  });

  socket.on("guestAction", (action) => {
    const room = getRoom(socket);
    if (!room || room.guestId !== socket.id || !room.started) return;
    io.to(room.hostId).emit("guestAction", action);
  });

  socket.on("guestResetRequest", () => {
    const room = getRoom(socket);
    if (!room || room.guestId !== socket.id) return;
    io.to(room.hostId).emit("guestResetRequest");
  });

  socket.on("disconnect", () => {
    removeFromRoom(socket, "disconnected");
    console.log(`[socket ${socket.id}] disconnected`);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Hook game server listening on http://127.0.0.1:${PORT} (bind ${HOST})`);
});
