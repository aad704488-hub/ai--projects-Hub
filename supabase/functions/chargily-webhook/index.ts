import { createClient } from "npm:@supabase/supabase-js@2";

function getSecretKey(): string {
  const secretMap = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretMap) {
    const parsed = JSON.parse(secretMap);
    if (parsed.default) return parsed.default;
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  throw new Error("Supabase server secret is not configured");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const secret = Deno.env.get("CHARGILY_SECRET_KEY");
    if (!secret) return new Response("Webhook is not configured", { status: 503 });
    const signature = req.headers.get("signature") || "";
    const rawBody = await req.text();
    const received = hexToBytes(signature);
    if (!received) return new Response("Invalid signature", { status: 403 });

    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    const signed = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
    let diff = signed.length ^ received.length;
    for (let i = 0; i < signed.length; i++) diff |= signed[i] ^ received[i];
    if (diff !== 0) return new Response("Invalid signature", { status: 403 });

    const event = JSON.parse(rawBody);
    const checkout = event?.data;
    if (!event?.id || !checkout?.id) return new Response("Invalid event payload", { status: 400 });

    const eventToStatus: Record<string, string> = {
      "checkout.paid": "paid",
      "checkout.failed": "failed",
      "checkout.canceled": "canceled",
    };
    const status = eventToStatus[event.type];
    if (!status) return new Response("Event ignored", { status: 200 });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAdmin = createClient(supabaseUrl!, getSecretKey(), {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await supabaseAdmin.rpc("process_chargily_payment", {
      p_checkout_id: checkout.id,
      p_event_id: event.id,
      p_status: status,
      p_amount: Number.isInteger(checkout.amount) ? checkout.amount : -1,
      p_currency: String(checkout.currency || "").toLowerCase(),
    });
    if (error) {
      console.error("chargily-webhook database error", error.message);
      return new Response("Payment event could not be processed", { status: 500 });
    }
    if (data !== true) return new Response("Payment reference not found or already finalized", { status: 409 });
    return new Response("OK", { status: 200 });
  } catch (error) {
    console.error("chargily-webhook error", error?.message || error);
    return new Response("Invalid webhook request", { status: 400 });
  }
});
