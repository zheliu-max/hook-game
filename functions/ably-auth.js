/**
 * Issues a short-lived Ably token scoped to one game-room channel.
 * The Ably API key stays in the Pages environment and is never sent to the
 * browser; the client only ever sees a room-scoped token.
 */
export async function onRequest(context) {
  const apiKey = context.env.ABLY_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: "Ably is not configured" }), {
      status: 503,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const params = new URL(context.request.url).searchParams;
  const room = (params.get("room") ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(room)) {
    return new Response(JSON.stringify({ error: "Invalid room" }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const keyName = apiKey.slice(0, apiKey.indexOf(":"));
  if (!keyName || !apiKey.includes(":")) {
    return new Response(JSON.stringify({ error: "Invalid Ably key" }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const capability = JSON.stringify({ [`hook-game:${room}`]: ["publish", "subscribe"] });
  // Device clients on an MAU-priced account must connect with a client ID,
  // and the token has to carry the same one.
  const clientId = params.get("clientId") ?? undefined;
  try {
    const response = await fetch(
      `https://rest.ably.io/keys/${encodeURIComponent(keyName)}/requestToken`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(apiKey)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          keyName,
          timestamp: Date.now(),
          ttl: 3600000,
          capability,
          ...(clientId ? { clientId } : {}),
        }),
      },
    );
    if (!response.ok) {
      return new Response(JSON.stringify({ error: "Ably authentication failed" }), {
        status: 502,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }
    const tokenDetails = await response.json();
    return new Response(JSON.stringify(tokenDetails), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(JSON.stringify({ error: "Ably authentication unavailable" }), {
      status: 502,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
}
