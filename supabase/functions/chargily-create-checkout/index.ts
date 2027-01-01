import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

function json(data: unknown, status = 200, origin = "*") {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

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

Deno.serve(async (req: Request) => {
  const appBase = Deno.env.get("APP_BASE_URL")?.replace(/\/$/, "");
  const origin = req.headers.get("origin") || "";
  const allowedOrigins = (Deno.env.get("APP_ALLOWED_ORIGINS") || appBase || "")
    .split(",").map((v) => v.trim().replace(/\/$/, "")).filter(Boolean);
  const allowedOrigin = allowedOrigins.find((v) => {
    try { return new URL(v).origin === new URL(origin).origin; } catch { return false; }
  });
  if (req.method === "OPTIONS") {
    if (!allowedOrigin) return new Response(null, { status: 403 });
    return new Response("ok", { headers: corsHeaders(allowedOrigin) });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, allowedOrigin || "*");
  if (!allowedOrigin) return json({ error: "Origin not allowed" }, 403);
  if (!appBase) return json({ error: "Payment return URL is not configured" }, 503, allowedOrigin);

  try {
    const authorization = req.headers.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) return json({ error: "Authentication required" }, 401, allowedOrigin);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAdmin = createClient(supabaseUrl!, getSecretKey(), {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Invalid session" }, 401, allowedOrigin);
    const userId = authData.user.id;

    // Do not allow suspended, blocked, or unprovisioned accounts to initiate checkout.
    // This server-side check is intentional: an already-issued access token may remain valid
    // after an administrator changes the account status.
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("account_status")
      .eq("id", userId)
      .maybeSingle();
    if (profileError) throw profileError;
    if (!profile || profile.account_status !== "active") {
      return json({ error: "This account is not allowed to create payments" }, 403, allowedOrigin);
    }

    const body = await req.json().catch(() => ({}));
    const slug = body?.plan_slug;
    if (typeof slug !== "string" || !["pro", "business"].includes(slug)) {
      return json({ error: "Invalid subscription plan" }, 400, allowedOrigin);
    }

    const { data: plan, error: planError } = await supabaseAdmin
      .from("subscription_plans")
      .select("id,slug,name,max_projects,price_amount,billing_period_days,is_active")
      .eq("slug", slug).eq("is_active", true).single();
    if (planError || !plan || !Number.isInteger(plan.price_amount) || plan.price_amount < 1) {
      return json({ error: "This plan is not priced or available yet" }, 409, allowedOrigin);
    }

    const { count, error: countError } = await supabaseAdmin
      .from("subscription_payments").select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("status", "pending")
      .gte("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());
    if (countError) throw countError;
    if ((count || 0) >= 3) return json({ error: "Too many pending payment attempts. Try again later." }, 429, allowedOrigin);

    const mode = (Deno.env.get("CHARGILY_MODE") || "test").toLowerCase();
    if (mode !== "test" && mode !== "live") return json({ error: "Invalid payment mode" }, 500, allowedOrigin);
    const apiBase = mode === "live"
      ? "https://pay.chargily.net/api/v2"
      : "https://pay.chargily.net/test/api/v2";
    const chargilySecret = Deno.env.get("CHARGILY_SECRET_KEY");
    if (!chargilySecret) return json({ error: "Chargily API key is not configured" }, 503, allowedOrigin);

    const { data: payment, error: insertError } = await supabaseAdmin
      .from("subscription_payments")
      .insert({
        user_id: userId, plan_id: plan.id, amount_dzd: plan.price_amount,
        billing_period_days: plan.billing_period_days, provider: "chargily", status: "pending",
      })
      .select("id").single();
    if (insertError) throw insertError;

    const webhookUrl = supabaseUrl + "/functions/v1/chargily-webhook";
    const checkoutResponse = await fetch(apiBase + "/checkouts", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + chargilySecret,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify({
        amount: plan.price_amount,
        currency: "dzd",
        success_url: appBase + "/?payment=success&reference=" + encodeURIComponent(payment.id),
        failure_url: appBase + "/?payment=failure&reference=" + encodeURIComponent(payment.id),
        webhook_endpoint: webhookUrl,
        description: "Subscription " + plan.name,
        locale: "ar",
        metadata: { payment_id: payment.id, user_id: userId, plan_slug: plan.slug },
      }),
    });
    const checkout = await checkoutResponse.json().catch(() => ({}));
    if (!checkoutResponse.ok || !checkout?.id || !checkout?.checkout_url) {
      await supabaseAdmin.from("subscription_payments").update({ status: "failed", updated_at: new Date().toISOString() }).eq("id", payment.id);
      return json({ error: "Chargily could not create checkout", provider_status: checkoutResponse.status }, 502, allowedOrigin);
    }

    const { error: updateError } = await supabaseAdmin
      .from("subscription_payments")
      .update({
        provider_checkout_id: checkout.id,
        checkout_url: checkout.checkout_url,
        updated_at: new Date().toISOString(),
      }).eq("id", payment.id);
    if (updateError) throw updateError;

    return json({
      payment_id: payment.id,
      checkout_url: checkout.checkout_url,
      amount_dzd: plan.price_amount,
      plan_name: plan.name,
      mode,
    }, 200, allowedOrigin);
  } catch (error) {
    console.error("chargily-create-checkout error", error?.message || error);
    return json({ error: "Unable to create payment checkout" }, 500, origin || "*");
  }
});
