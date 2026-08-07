# BasePaint Archive

Collect any day from the BasePaint archive without leaving the app.

A new canvas is painted every day, but only **today's** canvas is mintable. Every earlier day
already exists on Base — 1,000+ of them — and the only way to collect one is to leave for a
marketplace, find the right token id, and pick through listings. This app puts the whole archive
behind one tap: browse the days that are actually listed right now, cheapest first, and buy in-app.

Built for the BasePaint hackathon (August 2026).

## What it does

- `/api/days` collapses the live OpenSea listing feed into **one row per day**, keeping the cheapest
  offer for each, and attaches the day's theme and palette.
- The grid renders those days with the real canvas image from `basepaint.net`.
- `/api/buy` fetches Seaport fulfillment data for one exact day, and the browser re-verifies the
  result before the wallet is ever asked to sign.

## Why an ERC-1155 archive needs its own checkout

BasePaint editions are ERC-1155, not ERC-721, and that changes the safety model:

- **The same day is listed by many sellers at once.** Day #273 had three live listings within a
  fraction of a wei of each other while this was being built. Picking "a listing for #273" is not
  enough; it has to be the cheapest *valid* one.
- **One listing can offer several copies.** A bundle of 10 editions for 100 wei is cheaper per unit
  than a single edition for 20 wei, but it costs 5× more to buy. Ranking by total price is wrong,
  so listings are ranked by **unit price** and a `MAX_QUANTITY` cap keeps a checkout to a single
  edition unless it is raised deliberately.
- **Seaport's `basicOrderType` encodes the payment asset.** Values 0–3 pay ETH for an ERC-721 and
  4–7 pay ETH for an ERC-1155, but **8 and above are paid in an ERC-20**, where the transaction's
  `value` no longer represents the price at all. The client rejects anything above 7.

## Checks performed before the wallet prompt

- chain id matches the configured chain
- the returned day equals the day the button asked for
- the offer contract equals the configured collection
- the transaction target equals the Seaport protocol address
- `value` is above zero and under a hard cap
- `offerAmount` equals the quantity the server reported, and the quantity is within the cap
- `basicOrderType` is in the ETH-paying range, and its ERC-721/ERC-1155 half agrees with the
  item type the server parsed
- offers containing more than one item, non-NFT item types, and listings whose amount ramps
  between `startAmount` and `endAmount` are discarded server-side

This reduces implementation mistakes; it is not a substitute for an independent security review.

## Setup

1. Copy `.env.example` to `.env` (local) or into your host's environment.
2. Set `OPENSEA_API_KEY`. **This is effectively required** — the keyless fallback key is rate
   limited hard, and was observed answering `429` on mint and `401` on use after a couple of
   requests.
3. `npm test` to run the suite, `npm run dev` to serve locally on port 3000.

Working offline or without a key? Set `USE_FIXTURES=1` and the dev server answers `/api/days`
from `tests/fixtures/days.json` so the interface can be worked on. The deployed app never
reads fixtures.

## Configuration

| Variable | Purpose |
|---|---|
| `COLLECTION_SLUG` | OpenSea collection slug (`basepaint`) |
| `COLLECTION_CONTRACT` | Collection contract, checked again in the browser |
| `OPENSEA_API_KEY` | Required in practice |
| `MAX_QUANTITY` | Largest number of editions one checkout may buy (default 1) |
| `CHAIN_ID` | 8453 for Base mainnet |

## Layout

```text
api/_opensea.js   shared OpenSea client: key handling, retry, listing paging
api/days.js       one row per day, cheapest first, with theme and palette
api/buy.js        listing selection and Seaport fulfillment for one exact day
public/index.html the archive grid
public/buy.js     wallet connection, verification, encoding, transaction
dev-server.mjs    local-only host for public/ and the API handlers
tests/            deterministic tests for selection, quantity and grid shaping
```

## Credits

BasePaint is by [@w1nt3r](https://farcaster.xyz/w1nt3r). Canvas images and theme data come from
`basepaint.net` and `basepaint.xyz`. The checkout core is extracted from
[base-miniapp-buy-starter](https://github.com/muhammet424342/base-miniapp-buy-starter) and adapted
here from ERC-721 to ERC-1155.

## License

MIT
