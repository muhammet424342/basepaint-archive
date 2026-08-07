import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTokenId, selectListing, tokenIdFromListing, offerItemFromListing, asListingArray, ERC721, ERC1155 } from "../api/buy.js";

function listing(tokenId, value, { itemType = ERC1155, quantity = 1, endAmount } = {}) {
  return {
    price: { current: { value: String(value), decimals: 18, currency: "ETH" } },
    protocol_data: {
      parameters: {
        offer: [{
          itemType,
          identifierOrCriteria: String(tokenId),
          startAmount: String(quantity),
          endAmount: String(endAmount ?? quantity)
        }]
      }
    }
  };
}

test("normalizes uint token IDs and rejects malformed values", () => {
  assert.equal(normalizeTokenId("01094"), "1094");
  assert.equal(normalizeTokenId("-1"), null);
  assert.equal(normalizeTokenId("1.2"), null);
});

test("extracts token IDs from Seaport listings", () => {
  assert.equal(tokenIdFromListing(listing(7, 5n)), "7");
  assert.equal(tokenIdFromListing({}), null);
});

test("reads ERC-1155 quantity from the offer item", () => {
  const item = offerItemFromListing(listing(1093, 10n, { quantity: 4 }));
  assert.equal(item.itemType, ERC1155);
  assert.equal(item.quantity, 4n);
});

test("rejects non-NFT offer item types", () => {
  // itemType 1 is ERC-20; paying ETH for it is not a collectible purchase.
  assert.equal(offerItemFromListing(listing(7, 5n, { itemType: 1 })), null);
});

test("rejects an ERC-721 listing that claims a quantity above one", () => {
  assert.equal(offerItemFromListing(listing(7, 5n, { itemType: ERC721, quantity: 3 })), null);
});

test("rejects a listing whose amount ramps between start and end", () => {
  assert.equal(offerItemFromListing(listing(7, 5n, { quantity: 1, endAmount: 5 })), null);
});

test("rejects bundled offers containing more than one item", () => {
  const bundle = listing(7, 5n);
  bundle.protocol_data.parameters.offer.push({ itemType: ERC1155, identifierOrCriteria: "8", startAmount: "1", endAmount: "1" });
  assert.equal(offerItemFromListing(bundle), null);
});

test("exact checkout never substitutes a cheaper token", () => {
  const picked = selectListing([listing(8, 1n), listing(7, 5n)], "7", new Set(["7", "8"]));
  assert.equal(tokenIdFromListing(picked), "7");
});

test("generic checkout selects the cheapest curated token only", () => {
  const picked = selectListing([listing(999, 1n), listing(8, 3n), listing(7, 5n)], null, new Set(["7", "8"]));
  assert.equal(tokenIdFromListing(picked), "8");
});

test("zero-value listings are ignored", () => {
  assert.equal(selectListing([listing(7, 0n)], null, null), null);
});

test("ranks ERC-1155 listings by unit price, not total price", () => {
  // 100 wei for 10 copies (10/unit) beats 20 wei for 1 copy (20/unit).
  const bundle = listing(7, 100n, { quantity: 10 });
  const single = listing(8, 20n, { quantity: 1 });
  const picked = selectListing([single, bundle], null, null, 10n);
  assert.equal(tokenIdFromListing(picked), "7");
});

test("quantity cap excludes bundles the buyer did not ask for", () => {
  const bundle = listing(7, 100n, { quantity: 10 });
  const single = listing(8, 20n, { quantity: 1 });
  const picked = selectListing([single, bundle], null, null, 1n);
  assert.equal(tokenIdFromListing(picked), "8");
});

test("a quantity cap of one still allows plain ERC-721 listings", () => {
  const picked = selectListing([listing(42, 7n, { itemType: ERC721, quantity: 1 })], null, null, 1n);
  assert.equal(tokenIdFromListing(picked), "42");
});

test("normalises both listing response shapes returned by OpenSea", () => {
  // collection feed
  assert.equal(asListingArray({ listings: [listing(1, 2n), listing(2, 3n)] }).length, 2);
  // per-NFT endpoint returns a bare listing object
  const bare = { ...listing(273, 5n), order_hash: "0xabc" };
  assert.equal(asListingArray(bare).length, 1);
  // an empty or unexpected body must not throw
  assert.deepEqual(asListingArray(null), []);
  assert.deepEqual(asListingArray({}), []);
});
