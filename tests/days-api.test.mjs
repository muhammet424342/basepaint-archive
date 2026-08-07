import test from "node:test";
import assert from "node:assert/strict";
import { cheapestPerDay, imageForDay } from "../api/days.js";
import { ERC1155 } from "../api/buy.js";

function listing(tokenId, value, quantity = 1) {
  return {
    price: { current: { value: String(value), decimals: 18, currency: "ETH" } },
    protocol_data: {
      parameters: {
        offer: [{ itemType: ERC1155, identifierOrCriteria: String(tokenId), startAmount: String(quantity), endAmount: String(quantity) }]
      }
    }
  };
}

test("pads day numbers to the four-digit image path", () => {
  // basepaint.net/v3/273.png is a 404; only the zero-padded form resolves.
  assert.equal(imageForDay("273"), "https://basepaint.net/v3/0273.png");
  assert.equal(imageForDay(1093), "https://basepaint.net/v3/1093.png");
  assert.equal(imageForDay(7), "https://basepaint.net/v3/0007.png");
});

test("collapses repeated listings of the same day to the cheapest one", () => {
  // Day 273 is genuinely listed by several sellers at once.
  const rows = cheapestPerDay([listing(273, 1200n), listing(273, 900n), listing(273, 1100n)]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].priceWei, "900");
});

test("orders days by price and keeps one row per day", () => {
  const rows = cheapestPerDay([listing(207, 500n), listing(273, 900n), listing(226, 100n), listing(273, 950n)]);
  assert.deepEqual(rows.map((row) => row.day), [226, 207, 273]);
});

test("skips bundles above the quantity cap", () => {
  const rows = cheapestPerDay([listing(500, 10n, 5), listing(501, 80n, 1)], 1n);
  assert.deepEqual(rows.map((row) => row.day), [501]);
});

test("ignores unusable listings instead of rendering broken cards", () => {
  const rows = cheapestPerDay([listing(1, 0n), { protocol_data: { parameters: { offer: [] } } }, null]);
  assert.deepEqual(rows, []);
});

test("exposes the fields the grid renders", () => {
  const [row] = cheapestPerDay([listing(1093, 2000000000000000n)]);
  assert.equal(row.day, 1093);
  assert.equal(row.tokenId, "1093");
  assert.equal(row.quantity, "1");
  assert.equal(row.priceEth, 0.002);
  assert.equal(row.image, "https://basepaint.net/v3/1093.png");
});
