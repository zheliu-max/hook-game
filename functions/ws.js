/**
 * Pages Function that forwards WebSocket upgrades for /ws to the shared
 * RoomHub Durable Object exported by the `hook-game` Worker.
 */
export async function onRequest(context) {
  const upgrade = context.request.headers.get("Upgrade") ?? "";
  if (upgrade.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket upgrade", { status: 426 });
  }
  const id = context.env.ROOM_HUB.idFromName("global-apac-20261224");
  return context.env.ROOM_HUB.get(id, { locationHint: "apac" }).fetch(context.request);
}
