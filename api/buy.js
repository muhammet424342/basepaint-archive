import { OS, openseaClient, bestCollectionListings, asListingArray } from "./_opensea.js";

const SLUG = String(process.env.COLLECTION_SLUG || "").trim();
const CONTRACT = String(process.env.COLLECTION_CONTRACT || "").trim().toLowerCase();
const CHAIN_ID = Number(process.env.CHAIN_ID || 8453);
const MAX_QUANTITY = BigInt(process.env.MAX_QUANTITY || 1);

// Seaport ItemType: 2 = ERC721, 3 = ERC1155. Anything else is not a plain NFT sale.
export const ERC721 = 2;
export const ERC1155 = 3;

export { asListingArray };

export function normalizeTokenId(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d{1,78}$/.test(raw)) return null;
  try { return BigInt(raw).toString(); } catch (_) { return null; }
}

function curatedTokenIds() {
  const values = String(process.env.CURATED_TOKEN_IDS || "")
    .split(",")
    .map(normalizeTokenId)
    .filter(Boolean);
  return values.length ? new Set(values) : null;
}

/**
 * Reads the offered NFT out of a Seaport listing.
 * ERC-1155 listings carry a quantity; ERC-721 listings are always a single item.
 * A listing whose amount ramps between start and end has no fixed quantity, so it is rejected.
 */
export function offerItemFromListing(listing) {
  const offer = listing?.protocol_data?.parameters?.offer;
  if (!Array.isArray(offer) || offer.length !== 1) return null;
  const item = offer[0];
  const itemType = Number(item?.itemType);
  if (itemType !== ERC721 && itemType !== ERC1155) return null;

  const tokenId = normalizeTokenId(item?.identifierOrCriteria);
  if (tokenId == null) return null;

  const start = normalizeTokenId(item?.startAmount ?? "1");
  const end = normalizeTokenId(item?.endAmount ?? start);
  if (start == null || end == null || start !== end) return null;

  const quantity = BigInt(start);
  if (quantity <= 0n) return null;
  if (itemType === ERC721 && quantity !== 1n) return null;

  return { tokenId, itemType, quantity };
}

export function tokenIdFromListing(listing) {
  return offerItemFromListing(listing)?.tokenId ?? null;
}

export function priceWei(listing) {
  try { return BigInt(listing?.price?.current?.value ?? 0); } catch (_) { return 0n; }
}

/**
 * Cheapest *per unit*, not cheapest total. On an ERC-1155 collection a bundle of 10
 * editions is not a better deal than a single edition just because both are listed.
 */
export function selectListing(listings, requestedTokenId, curated = curatedTokenIds(), maxQuantity = MAX_QUANTITY) {
  const requested = requestedTokenId == null ? null : normalizeTokenId(requestedTokenId);
  const candidates = [];

  for (const listing of listings || []) {
    const item = offerItemFromListing(listing);
    if (!item) continue;
    const total = priceWei(listing);
    if (total <= 0n) continue;
    if (maxQuantity > 0n && item.quantity > maxQuantity) continue;
    if (requested != null) { if (item.tokenId !== requested) continue; }
    else if (curated && !curated.has(item.tokenId)) continue;
    candidates.push({ listing, item, total });
  }

  // unit price comparison without integer division: a/qa < b/qb  <=>  a*qb < b*qa
  candidates.sort((a, b) => {
    const left = a.total * b.item.quantity;
    const right = b.total * a.item.quantity;
    return left < right ? -1 : left > right ? 1 : 0;
  });

  return candidates[0]?.listing || null;
}

/**
 * An archive of 1,000+ ERC-1155 days does not fit in the paged collection feed, so an
 * exact-day request asks for that token directly. That endpoint is not always reachable
 * (a throttled key answers 401), so a miss falls back to scanning the collection feed
 * instead of wrongly reporting the day as unlisted.
 */
async function listingsForToken(call, tokenId) {
  const url = `${OS}/listings/collection/${encodeURIComponent(SLUG)}/nfts/${encodeURIComponent(tokenId)}/best`;
  const response = await call(url);
  if (response.ok) {
    const direct = asListingArray(await response.json());
    if (direct.length) return direct;
  }
  const pool = await bestCollectionListings(call, SLUG, 8);
  if (pool == null) return null;
  return pool.filter((listing) => offerItemFromListing(listing)?.tokenId === tokenId);
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method && req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!SLUG || !/^0x[0-9a-f]{40}$/.test(CONTRACT)) return res.status(500).json({ error: "server_not_configured" });
  if (!Number.isSafeInteger(CHAIN_ID) || CHAIN_ID <= 0) return res.status(500).json({ error: "invalid_chain_configuration" });

  const buyer = String(req.query.address || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(buyer)) return res.status(400).json({ error: "invalid_address" });
  const requested = req.query.tokenId == null || req.query.tokenId === "" ? null : normalizeTokenId(req.query.tokenId);
  if (req.query.tokenId != null && req.query.tokenId !== "" && requested == null) {
    return res.status(400).json({ error: "invalid_token_id" });
  }

  try {
    const call = await openseaClient();
    const pool = requested != null ? await listingsForToken(call, requested) : await bestCollectionListings(call, SLUG);
    if (pool == null) return res.status(502).json({ error: "listings_unavailable" });

    const listing = selectListing(pool, requested);
    if (!listing) return res.status(404).json({ error: requested ? "token_not_listed" : "no_eligible_listings" });

    const item = offerItemFromListing(listing);
    if (requested != null && item.tokenId !== requested) return res.status(409).json({ error: "token_mismatch" });

    const fulfillment = await call(`${OS}/listings/fulfillment_data`, {
      method: "POST",
      body: JSON.stringify({
        listing: { hash: listing.order_hash, chain: listing.chain, protocol_address: listing.protocol_address },
        fulfiller: { address: buyer }
      })
    });
    if (!fulfillment.ok) return res.status(502).json({ error: "fulfillment_unavailable" });
    const transaction = (await fulfillment.json()).fulfillment_data?.transaction;
    if (!transaction?.to || !transaction?.input_data?.parameters || transaction.value == null) {
      return res.status(502).json({ error: "invalid_fulfillment" });
    }

    const price = listing.price?.current;
    const valueWei = String(transaction.value);
    const totalEth = price?.value == null ? null : Number(price.value) / (10 ** Number(price.decimals ?? 18));
    return res.status(200).json({
      to: transaction.to,
      protocolAddress: listing.protocol_address,
      valueHex: transaction.value_hex || `0x${BigInt(valueWei).toString(16)}`,
      valueWei,
      parameters: transaction.input_data.parameters,
      calldataSuffix: transaction.calldata_suffix || "",
      priceEth: totalEth,
      unitPriceEth: totalEth == null ? null : totalEth / Number(item.quantity),
      currency: price?.currency || "ETH",
      tokenId: item.tokenId,
      quantity: item.quantity.toString(),
      itemType: item.itemType,
      chainId: CHAIN_ID,
      listingHash: listing.order_hash
    });
  } catch (error) {
    console.error("[buy-api]", error);
    if (error?.code === "OPENSEA_NOT_CONFIGURED") return res.status(503).json({ error: "opensea_not_configured" });
    if (error?.code === "OPENSEA_API_KEY_REJECTED") return res.status(502).json({ error: "opensea_api_key_rejected" });
    return res.status(500).json({ error: "checkout_unavailable" });
  }
}
