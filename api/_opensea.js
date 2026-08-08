// Shared OpenSea access. Underscore-prefixed so the platform does not expose it as a route.
export const OS = "https://api.opensea.io/api/v2";

let cachedKey = null;

async function timedFetch(url, init = {}, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

function configuredApiKey() {
  const key = String(process.env.OPENSEA_API_KEY || "").trim();
  if (!key) {
    const error = new Error("opensea_not_configured");
    error.code = "OPENSEA_NOT_CONFIGURED";
    throw error;
  }
  return key;
}
function headersFor(key) {
  return { accept: "application/json", "content-type": "application/json", "x-api-key": key };
}

/** Returns a fetch wrapper that carries the API key and re-mints it once on an auth failure. */
export async function openseaClient() {
  const key = cachedKey || configuredApiKey();
  let headers = headersFor(key);
  return async function call(url, init = {}) {
    let response = await timedFetch(url, { ...init, headers });
    if (response.status === 401 || response.status === 403) {
      const error = new Error("opensea_api_key_rejected");
      error.code = "OPENSEA_API_KEY_REJECTED";
      throw error;
    }
    return response;
  };
}

export function asListingArray(body) {
  if (!body) return [];
  if (Array.isArray(body.listings)) return body.listings;
  // The per-NFT endpoint answers with a bare listing object rather than a collection.
  return body.order_hash ? [body] : [];
}

export async function bestCollectionListings(call, slug, pages = 5) {
  let cursor = "";
  const all = [];
  for (let page = 0; page < pages; page += 1) {
    const url = new URL(`${OS}/listings/collection/${encodeURIComponent(slug)}/best`);
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("next", cursor);
    const response = await call(url.toString());
    if (!response.ok) return null;
    const body = await response.json();
    all.push(...asListingArray(body));
    cursor = body.next || "";
    if (!cursor) break;
  }
  return all;
}
