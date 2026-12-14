// Vercel Serverless Function Dispatcher: consolidates admin & PIN endpoints to stay under Hobby plan 12-function limit
import analyticsHandler from "./_lib/analytics.js";
import siteConfigHandler from "./_lib/site-config.js";
import ordersStatusHandler from "./_lib/orders-status.js";
import verifyPinHandler from "./_lib/verify-pin.js";
import changePinHandler from "./_lib/change-pin.js";
import { handlePrepBom, handlePrepShipCost, handlePrepOrders, handleSyncSheetsRecipes, handleTgOpsWebhook, handleOpsGeminiProxy } from "./_lib/prep-finance.js";
import { handleAdminReviewAction, handleAdminUploadImage } from "./_lib/reviews-admin.js";

function resolveAction(req) {
  const qAct = String(req?.query?.action || "").trim().toLowerCase();
  if (qAct) return qAct;
  const urlPath = String(req?.url || "").split("?")[0].toLowerCase();
  if (urlPath.endsWith("/analytics")) return "analytics";
  if (urlPath.endsWith("/site-config")) return "site-config";
  if (urlPath.endsWith("/orders/status") || urlPath.endsWith("/orders-status")) return "orders-status";
  if (urlPath.endsWith("/prep-bom")) return "prep-bom";
  if (urlPath.endsWith("/prep-ship-cost")) return "prep-ship-cost";
  if (urlPath.endsWith("/prep-orders")) return "prep-orders";
  if (urlPath.endsWith("/sync-sheets-recipes") || urlPath.endsWith("/sync_sheets_recipes")) return "sync_sheets_recipes";
  if (urlPath.endsWith("/verify-pin")) return "verify-pin";
  if (urlPath.endsWith("/change-pin")) return "change-pin";
  if (urlPath.endsWith("/review-action")) return "review-action";
  if (urlPath.endsWith("/upload-image")) return "upload-image";
  return "";
}

export default async function handler(req, res) {
  const action = resolveAction(req);
  if (action === "analytics") return analyticsHandler(req, res);
  if (action === "site-config") return siteConfigHandler(req, res);
  if (action === "orders-status") return ordersStatusHandler(req, res);
  if (action === "prep-bom") return handlePrepBom(req, res);
  if (action === "prep-ship-cost") return handlePrepShipCost(req, res);
  if (action === "prep-orders") return handlePrepOrders(req, res);
  if (action === "sync_sheets_recipes" || action === "sync-sheets-recipes") return handleSyncSheetsRecipes(req, res);
  if (action === "tg_ops_webhook") return handleTgOpsWebhook(req, res);
  if (action === "ops_gemini") return handleOpsGeminiProxy(req, res);
  if (action === "verify-pin") return verifyPinHandler(req, res);
  if (action === "change-pin") return changePinHandler(req, res);
  if (action === "review-action") return handleAdminReviewAction(req, res);
  if (action === "upload-image") return handleAdminUploadImage(req, res);
  return res.status(404).json({ ok: false, error: "Unknown admin action" });
}
