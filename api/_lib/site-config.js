// Vercel Serverless Function: PIN-authenticated Site Config endpoint (/api/admin/site-config)
import {
  getSupabaseConfig,
  sbHeaders,
  parseJsonBody,
  extractAdminPin,
  verifyAdminPinServer,
  normalizeSiteConfigServer,
  fetchActiveSiteConfigServer
} from "../_shared.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Admin-Pin");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();

  if (req.method === "GET") {
    const cfg = await fetchActiveSiteConfigServer();
    return res.status(200).json({ ok: true, config: cfg });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const pin = extractAdminPin(req);
  const auth = await verifyAdminPinServer(pin, req);
  if (!auth.ok) {
    return res.status(auth.status || 401).json({ ok: false, error: auth.error });
  }

  try {
    const body = parseJsonBody(req);
    const rawConfig = body.config && typeof body.config === "object" ? body.config : body;
    const normalized = normalizeSiteConfigServer(rawConfig);
    const configStr = JSON.stringify(normalized);
    const sb = getSupabaseConfig();

    if (sb.hasServiceKey) {
      const saveRes = await fetch(`${sb.url}/rest/v1/state?on_conflict=key`, {
        method: "POST",
        headers: sbHeaders(sb.serviceKey, { Prefer: "resolution=merge-duplicates,return=minimal" }),
        body: JSON.stringify({ key: "site_config", value: configStr })
      });
      if (!saveRes.ok) {
        const errTxt = await saveRes.text().catch(() => "");
        return res.status(500).json({ ok: false, error: errTxt || "Failed saving site_config" });
      }
      if (normalized.contact && typeof normalized.contact === "object") {
        await fetch(`${sb.url}/rest/v1/state?on_conflict=key`, {
          method: "POST",
          headers: sbHeaders(sb.serviceKey, { Prefer: "resolution=merge-duplicates,return=minimal" }),
          body: JSON.stringify({
            key: "contact_info",
            value: JSON.stringify({
              address: String(normalized.contact.address || ""),
              phone: String(normalized.contact.phone || ""),
              updated_at: new Date().toISOString()
            })
          })
        }).catch(() => {});
      }
      return res.status(200).json({ ok: true, config: normalized });
    }

    // Fallback to PIN-authenticated Postgres RPC when SUPABASE_SERVICE_ROLE_KEY is unset
    const rpcRes = await fetch(`${sb.url}/rest/v1/rpc/admin_save_site_config`, {
      method: "POST",
      headers: sbHeaders(sb.key),
      body: JSON.stringify({ p_pin: pin, p_config: configStr })
    });
    if (!rpcRes.ok) {
      const errTxt = await rpcRes.text().catch(() => "");
      return res.status(400).json({ ok: false, error: errTxt || "Failed saving site_config via RPC" });
    }
    return res.status(200).json({ ok: true, config: normalized });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Server error" });
  }
}
