/**
 * Issues short-lived WebRTC TURN credentials to the browser.
 *
 * Preferred: a read-only Hugging Face token, which provides Cloudflare TURN
 * credentials through the FastRTC relay (1 GB/month free).
 * Fallback: a Cloudflare Realtime TURN key configured directly.
 * If neither is present, the client falls back to STUN only.
 */
export async function onRequest(context) {
  const { env } = context;
  let iceServers = [];

  if (env.HF_TOKEN) {
    try {
      const response = await fetch("https://fastrtc-turn-service.hf.space/credentials?ttl=3600", {
        headers: {
          Authorization: `Bearer ${env.HF_TOKEN}`,
          "Content-Type": "application/json",
        },
      });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data.iceServers) && data.iceServers.length) {
          iceServers = data.iceServers;
        }
      }
    } catch {
      // Fall through to the other credential source.
    }
  }

  if (!iceServers.length && env.TURN_KEY_ID && env.TURN_KEY_SECRET) {
    try {
      const response = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.TURN_KEY_SECRET}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ ttl: 3600 }),
        },
      );
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data.iceServers)) iceServers = data.iceServers;
      }
    } catch {
      // Fall back to STUN-only configuration.
    }
  }

  return new Response(JSON.stringify({ iceServers }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
