import { DurableObject } from "cloudflare:workers";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 5;

function normalizeCode(value) {
  return String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function makeRoomCode(rooms) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let code = "";
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error("Could not allocate a room code");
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

/**
 * Single Durable Object that owns the lobby and relay state for this
 * 2-player prototype. Later it can be sharded into one object per room
 * without changing the client protocol.
 */
export class RoomHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get("rooms");
      if (stored && typeof stored === "object") {
        this.rooms = new Map(Object.entries(stored));
      }
    });
  }

  async fetch(request) {
    if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const id = crypto.randomUUID().slice(0, 12);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, room: null, role: null });
    server.send(JSON.stringify({ type: "hello", id }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let msg;
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    if (!msg || msg.type !== "emit" || typeof msg.event !== "string") return;

    const ackId = Number.isInteger(msg.id) ? msg.id : null;
    let response = null;
    try {
      switch (msg.event) {
        case "createRoom":
          response = await this.handleCreateRoom(ws);
          break;
        case "joinRoom":
          response = await this.handleJoinRoom(ws, msg.data);
          break;
        case "leaveRoom":
          await this.removeFromRoom(ws, "left");
          response = { ok: true };
          break;
        case "startGame":
          response = await this.handleStartGame(ws);
          break;
        case "ping":
          response = { ok: true, t: Date.now() };
          break;
        case "hostSnapshot":
          await this.handleHostSnapshot(ws, msg.data);
          break;
        case "guestInput":
          await this.handleGuestInput(ws, msg.data);
          break;
        case "guestAction":
          await this.handleGuestAction(ws, msg.data);
          break;
        case "guestResetRequest":
          await this.handleGuestResetRequest(ws);
          break;
        case "rtcSignal":
          await this.handleRtcSignal(ws, msg.data);
          break;
        default:
          response = { ok: false, error: "未知事件" };
      }
    } catch (error) {
      response = { ok: false, error: "服务器内部错误" };
    }

    if (ackId !== null) this.sendAck(ws, ackId, response);
  }

  webSocketClose(ws) {
    void this.removeFromRoom(ws, "disconnected").catch(() => {});
  }

  webSocketError(ws) {
    void this.removeFromRoom(ws, "disconnected").catch(() => {});
  }

  async handleCreateRoom(ws) {
    const att = this.attachment(ws);
    if (att.room) return { ok: false, error: "Already in a room" };

    let code;
    try {
      code = makeRoomCode(this.rooms);
    } catch {
      return { ok: false, error: "No room codes available" };
    }

    const room = {
      code,
      hostId: att.id,
      guestId: null,
      started: false,
      createdAt: Date.now(),
    };
    this.rooms.set(code, room);
    ws.serializeAttachment({ ...att, room: code, role: "host" });
    await this.persist();
    this.broadcastRoom(room);
    return { ok: true, room: publicRoom(room), youAreHost: true };
  }

  async handleJoinRoom(ws, rawCode) {
    const att = this.attachment(ws);
    const code = normalizeCode(rawCode);
    const room = this.rooms.get(code);

    if (!room) return { ok: false, error: "房间不存在" };
    if (room.started) return { ok: false, error: "这一局已经开始" };
    if (room.hostId === att.id) return { ok: false, error: "你是这个房间的主机" };
    if (room.guestId) return { ok: false, error: "房间已满" };
    if (att.room) return { ok: false, error: "你已经在另一个房间" };

    room.guestId = att.id;
    ws.serializeAttachment({ ...att, room: code, role: "guest" });
    await this.persist();
    this.broadcastRoom(room);
    return { ok: true, room: publicRoom(room), youAreHost: false };
  }

  async handleStartGame(ws) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room) return { ok: false, error: "不在房间里" };
    if (room.hostId !== att.id) return { ok: false, error: "只有主机可以开始" };
    if (!room.guestId) return { ok: false, error: "还在等队友" };
    if (room.started) return { ok: false, error: "游戏已经开始" };

    room.started = true;
    await this.persist();
    const payload = { code: room.code, startedAt: Date.now() };
    for (const member of this.roomSockets(room.code)) {
      this.sendEvent(member, "startGame", payload);
    }
    return { ok: true, room: publicRoom(room) };
  }

  async handleHostSnapshot(ws, snapshot) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room || room.hostId !== att.id || !room.started || !room.guestId) return;
    const guest = this.findSocket(room.guestId);
    if (guest) this.sendEvent(guest, "snapshot", snapshot);
  }

  async handleGuestInput(ws, input) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room || room.guestId !== att.id || !room.started) return;
    const host = this.findSocket(room.hostId);
    if (host) this.sendEvent(host, "guestInput", input);
  }

  async handleGuestAction(ws, action) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room || room.guestId !== att.id || !room.started) return;
    const host = this.findSocket(room.hostId);
    if (host) this.sendEvent(host, "guestAction", action);
  }

  async handleGuestResetRequest(ws) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room || room.guestId !== att.id) return;
    const host = this.findSocket(room.hostId);
    if (host) this.sendEvent(host, "guestResetRequest", null);
  }

  async handleRtcSignal(ws, signal) {
    const att = this.attachment(ws);
    const room = att.room ? this.rooms.get(att.room) : null;
    if (!room || !room.started || !room.guestId) return;
    let peerId = null;
    if (room.hostId === att.id) peerId = room.guestId;
    else if (room.guestId === att.id) peerId = room.hostId;
    if (!peerId) return;
    const peer = this.findSocket(peerId);
    if (peer) this.sendEvent(peer, "rtcSignal", signal);
  }

  async removeFromRoom(ws, reason) {
    const att = this.attachment(ws);
    if (!att.room) return;

    const room = this.rooms.get(att.room);
    try {
      ws.serializeAttachment({ ...att, room: null, role: null });
    } catch {
      // A closing socket may already be detached.
    }
    if (!room) return;

    if (room.hostId === att.id) {
      const members = this.roomSockets(room.code);
      for (const member of members) {
        if (member === ws) continue;
        this.sendEvent(member, "roomClosed", { code: room.code, reason: reason ?? "hostLeft" });
        const memberAtt = this.attachment(member);
        member.serializeAttachment({ ...memberAtt, room: null, role: null });
      }
      this.rooms.delete(room.code);
      await this.persist();
      return;
    }

    if (room.guestId === att.id) {
      room.guestId = null;
      const host = this.findSocket(room.hostId);
      if (host) {
        this.sendEvent(host, "peerLeft", { code: room.code, reason: reason ?? "guestLeft" });
        if (!room.started) this.broadcastRoom(room);
      }
      await this.persist();
    }
  }

  attachment(ws) {
    return ws.deserializeAttachment() ?? {};
  }

  roomSockets(code) {
    return this.ctx.getWebSockets().filter((ws) => this.attachment(ws).room === code);
  }

  findSocket(id) {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.attachment(ws).id === id) return ws;
    }
    return null;
  }

  broadcastRoom(room) {
    for (const ws of this.roomSockets(room.code)) {
      this.sendEvent(ws, "roomUpdate", publicRoom(room));
    }
  }

  sendEvent(ws, event, data) {
    try {
      ws.send(JSON.stringify({ type: "event", event, data }));
    } catch {
      // The socket can close between the lookup and the send.
    }
  }

  sendAck(ws, id, data) {
    try {
      ws.send(JSON.stringify({ type: "ack", id, data }));
    } catch {
      // The socket can close between the lookup and the send.
    }
  }

  async persist() {
    await this.ctx.storage.put("rooms", Object.fromEntries(this.rooms));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      const id = env.ROOM_HUB.idFromName("global-apac-20261224");
      return env.ROOM_HUB.get(id, { locationHint: "apac" }).fetch(request);
    }
    if (url.pathname === "/health") {
      return Response.json({ ok: true, runtime: "cloudflare-workers" });
    }
    return new Response("Not found", { status: 404 });
  },
};
