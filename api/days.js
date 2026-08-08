import { openseaClient, bestCollectionListings } from "./_opensea.js";
import { offerItemFromListing, priceWei } from "./buy.js";

const SLUG = String(process.env.COLLECTION_SLUG || "").trim();
const MAX_QUANTITY = BigInt(process.env.MAX_QUANTITY || 1);
const THEME_API = String(process.env.THEME_API || "https://basepaint.xyz/api/theme").replace(/\/$/, "");
const IMAGE_BASE = String(process.env.IMAGE_BASE || "https://basepaint.net/v3").replace(/\/$/, "");
const DEFAULT_LIMIT = 48;
const MAX_LIMIT = 96;

export function imageForDay(day) {
  return `${IMAGE_BASE}/${String(day).padStart(4, "0")}.png`;
}

/**
 * Collapses the listing feed into one row per day, keeping the cheapest unit price.
 * An ERC-1155 archive lists the same day many times over, so without this the grid
 * would show the same painting again and again instead of showing more days.
 */
export function cheapestPerDay(listings, maxQuantity = MAX_QUANTITY) {
  const byDay = new Map();
  for (const listing of listings || []) {
    const item = offerItemFromListing(listing);
    if (!item) continue;
    const total = priceWei(listing);
    if (total <= 0n) continue;
    if (maxQuantity > 0n && item.quantity > maxQuantity) continue;

    const existing = byDay.get(item.tokenId);
    // compare unit prices without integer division
    if (existing && existing.total * item.quantity <= total * existing.item.quantity) continue;
    byDay.set(item.tokenId, { item, total });
  }

  return [...byDay.values()]
    .sort((a, b) => {
      const left = a.total * b.item.quantity;
      const right = b.total * a.item.quantity;
      if (left !== right) return left < right ? -1 : 1;
      return Number(a.item.tokenId) - Number(b.item.tokenId);
    })
    .map(({ item, total }) => ({
      day: Number(item.tokenId),
      tokenId: item.tokenId,
      quantity: item.quantity.toString(),
      priceWei: total.toString(),
      priceEth: Number(total) / 1e18,
      image: imageForDay(item.tokenId)
    }));
}

async function themeFor(day) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(`${THEME_API}/${day}`, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const body = await response.json();
    return { theme: body.theme || null, proposer: body.proposer || null, palette: Array.isArray(body.palette) ? body.palette.slice(0, 6) : [] };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Themes are decoration: a slow or missing one must never cost us the grid. */
async function attachThemes(rows, concurrency = 8) {
  const queue = [...rows];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const row = queue.shift();
      if (!row) return;
      const theme = await themeFor(row.day);
      if (theme) Object.assign(row, theme);
    }
  });
  await Promise.allSettled(workers);
  return rows;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method && req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!SLUG) return res.status(500).json({ error: "server_not_configured" });

  const requestedLimit = Number(req.query.limit);
  const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(requestedLimit, MAX_LIMIT)
    : DEFAULT_LIMIT;

  try {
    const call = await openseaClient();
    const pool = await bestCollectionListings(call, SLUG);
    if (pool == null) return res.status(502).json({ error: "listings_unavailable" });

    const rows = cheapestPerDay(pool).slice(0, limit);
    if (!rows.length) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ days: [], scanned: pool.length });
    }

    await attachThemes(rows);
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).json({ days: rows, scanned: pool.length });
  } catch (error) {
    console.error("[days-api]", error);
    if (error?.code === "OPENSEA_NOT_CONFIGURED") return res.status(503).json({ error: "opensea_not_configured" });
    if (error?.code === "OPENSEA_API_KEY_REJECTED") return res.status(502).json({ error: "opensea_api_key_rejected" });
    return res.status(500).json({ error: "days_unavailable" });
  }
}
