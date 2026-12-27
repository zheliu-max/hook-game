/**
 * Public, non-sensitive runtime capabilities. This lets the client decide
 * whether a low-latency Ably relay is available without exposing any key.
 */
export async function onRequest(context) {
  return new Response(JSON.stringify({ ably: Boolean(context.env.ABLY_API_KEY) }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
