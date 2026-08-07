const FALLBACK_URL = window.MINIAPP_FALLBACK_URL || "";
const API = window.MINIAPP_BUY_API || "/api/buy";
const EXPECTED_CONTRACT = String(window.MINIAPP_COLLECTION_CONTRACT || "").toLowerCase();
const BASE_CHAIN_ID = Number(window.MINIAPP_CHAIN_ID || 8453);
const BASE_CHAIN_HEX = `0x${BASE_CHAIN_ID.toString(16)}`;
const MAX_CHECKOUT_WEI = BigInt(window.MINIAPP_MAX_CHECKOUT_WEI || "250000000000000000");
const MAX_CHECKOUT_QUANTITY = BigInt(window.MINIAPP_MAX_CHECKOUT_QUANTITY || "1");
const BUILDER_SUFFIX = String(window.MINIAPP_BUILDER_SUFFIX || "").replace(/^0x/, "");

// Seaport BasicOrderType: 0-3 pay ETH for an ERC-721, 4-7 pay ETH for an ERC-1155.
// 8 and above are paid in an ERC-20, where `value` no longer represents the price.
const ETH_TO_ERC721_MAX = 3n;
const ETH_TO_ERC1155_MAX = 7n;
const ERC1155_ITEM_TYPE = 3;

const ABI = [{ type: "function", name: "fulfillBasicOrder_efficient_6GL6yc", stateMutability: "payable", inputs: [{ name: "parameters", type: "tuple", components: [
  { name: "considerationToken", type: "address" }, { name: "considerationIdentifier", type: "uint256" }, { name: "considerationAmount", type: "uint256" }, { name: "offerer", type: "address" }, { name: "zone", type: "address" }, { name: "offerToken", type: "address" }, { name: "offerIdentifier", type: "uint256" }, { name: "offerAmount", type: "uint256" }, { name: "basicOrderType", type: "uint8" }, { name: "startTime", type: "uint256" }, { name: "endTime", type: "uint256" }, { name: "zoneHash", type: "bytes32" }, { name: "salt", type: "uint256" }, { name: "offererConduitKey", type: "bytes32" }, { name: "fulfillerConduitKey", type: "bytes32" }, { name: "totalOriginalAdditionalRecipients", type: "uint256" }, { name: "additionalRecipients", type: "tuple[]", components: [{ name: "amount", type: "uint256" }, { name: "recipient", type: "address" }] }, { name: "signature", type: "bytes" }
]}], outputs: [{ name: "fulfilled", type: "bool" }] }];
const UINT_FIELDS = ["considerationIdentifier", "considerationAmount", "offerIdentifier", "offerAmount", "basicOrderType", "startTime", "endTime", "salt", "totalOriginalAdditionalRecipients"];

const element = (id) => document.getElementById(id);
function status(message) { const node = element("buyStatus"); if (node) node.textContent = message || ""; }
function marketplaceFallback(message, tokenId) {
  const node = element("buyStatus");
  if (!node) return;
  node.textContent = `${message} `;
  if (!FALLBACK_URL) return;
  const link = document.createElement("a");
  link.href = tokenId ? `${FALLBACK_URL.replace(/\/$/, "")}/${tokenId}` : FALLBACK_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Verify on the marketplace ↗";
  node.append(link);
}

async function loadSdk() {
  try { return (await import("https://esm.sh/@farcaster/miniapp-sdk")).sdk; }
  catch (_) { return null; }
}

async function getProvider() {
  const sdk = await loadSdk();
  try {
    if (sdk?.isInMiniApp && await sdk.isInMiniApp()) {
      const provider = await sdk.wallet?.getEthereumProvider?.();
      if (provider) return provider;
    }
  } catch (_) {}
  return window.ethereum || null;
}

async function ensureChain(provider) {
  const current = await provider.request({ method: "eth_chainId" });
  if (parseInt(current, 16) === BASE_CHAIN_ID) return;
  try { await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: BASE_CHAIN_HEX }] }); }
  catch (_) {
    if (BASE_CHAIN_ID !== 8453) throw new Error("unsupported_chain_switch");
    await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: BASE_CHAIN_HEX, chainName: "Base", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://mainnet.base.org"], blockExplorerUrls: ["https://basescan.org"] }] });
  }
}

function address(value) { return /^0x[0-9a-fA-F]{40}$/.test(String(value || "")); }
function bigint(value) { try { return BigInt(String(value)); } catch (_) { return null; } }

async function checkout(button) {
  const requestedToken = button.dataset.buyToken || "";
  const label = button.querySelector("span") || button;
  const originalLabel = label.textContent;
  button.disabled = true;
  try {
    status("Connecting wallet...");
    const provider = await getProvider();
    if (!provider) return marketplaceFallback("No compatible wallet found.", requestedToken);
    const accounts = await provider.request({ method: "eth_requestAccounts" });
    const buyer = accounts?.[0];
    if (!address(buyer)) throw new Error("invalid_wallet_account");
    await ensureChain(provider);

    status(requestedToken ? `Checking token #${requestedToken}...` : "Checking eligible live listings...");
    const query = new URLSearchParams({ address: buyer });
    if (requestedToken) query.set("tokenId", requestedToken);
    const response = await fetch(`${API}?${query}`, { headers: { accept: "application/json" } });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || `checkout_${response.status}`);

    if (Number(data.chainId) !== BASE_CHAIN_ID) throw new Error("chain_mismatch");
    if (requestedToken && String(data.tokenId) !== BigInt(requestedToken).toString()) throw new Error("token_mismatch");
    if (!address(data.to) || !address(data.protocolAddress)) throw new Error("invalid_transaction_target");
    if (data.to.toLowerCase() !== data.protocolAddress.toLowerCase()) throw new Error("protocol_mismatch");
    const valueWei = BigInt(data.valueWei);
    if (valueWei <= 0n || valueWei > MAX_CHECKOUT_WEI || BigInt(data.valueHex) !== valueWei) throw new Error("price_out_of_range");
    if (String(data.parameters?.offerIdentifier) !== String(data.tokenId)) throw new Error("fulfillment_token_mismatch");
    if (EXPECTED_CONTRACT && String(data.parameters?.offerToken || "").toLowerCase() !== EXPECTED_CONTRACT) throw new Error("collection_mismatch");

    // ERC-1155 editions are fungible: the same day can be listed by many sellers, and a
    // single listing can offer several copies. Confirm the quantity the wallet is about to
    // pay for, and that the order is actually settled in ETH rather than an ERC-20.
    const orderType = bigint(data.parameters?.basicOrderType);
    if (orderType == null || orderType < 0n || orderType > ETH_TO_ERC1155_MAX) throw new Error("unsupported_order_type");
    const quantity = bigint(data.quantity ?? "1");
    if (quantity == null || quantity <= 0n || quantity > MAX_CHECKOUT_QUANTITY) throw new Error("quantity_out_of_range");
    if (bigint(data.parameters?.offerAmount) !== quantity) throw new Error("fulfillment_quantity_mismatch");
    const isErc1155Order = orderType > ETH_TO_ERC721_MAX;
    if (isErc1155Order !== (Number(data.itemType) === ERC1155_ITEM_TYPE)) throw new Error("item_type_mismatch");
    if (!isErc1155Order && quantity !== 1n) throw new Error("quantity_out_of_range");

    const { encodeFunctionData } = await import("https://esm.sh/viem@2.45.0");
    const parameters = { ...data.parameters };
    UINT_FIELDS.forEach((key) => { parameters[key] = BigInt(parameters[key]); });
    parameters.additionalRecipients = (parameters.additionalRecipients || []).map((recipient) => ({ amount: BigInt(recipient.amount), recipient: recipient.recipient }));
    let calldata = encodeFunctionData({ abi: ABI, functionName: "fulfillBasicOrder_efficient_6GL6yc", args: [parameters] });
    calldata += String(data.calldataSuffix || "").replace(/^0x/, "");
    calldata += BUILDER_SUFFIX;

    const currency = data.currency || "ETH";
    const item = quantity === 1n ? `#${data.tokenId}` : `${quantity}× #${data.tokenId}`;
    const unit = quantity === 1n || data.unitPriceEth == null ? "" : ` (${data.unitPriceEth} ${currency} each)`;
    label.textContent = `Buy ${item} · ${data.priceEth ?? "?"} ${currency}`;
    status(`Confirm ${item} for ${data.priceEth ?? "the displayed amount"} ${currency}${unit} in your wallet.`);
    const hash = await provider.request({ method: "eth_sendTransaction", params: [{ from: buyer, to: data.to, value: data.valueHex, data: calldata }] });
    status(`Purchase submitted: ${hash}`);
  } catch (error) {
    const message = String(error?.message || error);
    if (/reject|denied|4001/i.test(message)) status("Transaction cancelled. Nothing was submitted.");
    else if (/token_not_listed|no_eligible_listings/i.test(message)) marketplaceFallback("No eligible live listing was found.", requestedToken);
    else if (/price_out_of_range|quantity_out_of_range|unsupported_order_type|mismatch|invalid_transaction/i.test(message)) marketplaceFallback("Checkout stopped because a safety check failed.", requestedToken);
    else marketplaceFallback("In-app checkout is temporarily unavailable.", requestedToken);
    console.error("[miniapp-buy]", error);
  } finally {
    button.disabled = false;
    if (!element("buyStatus")?.textContent?.startsWith("Purchase submitted")) label.textContent = originalLabel;
  }
}

// Delegated so buttons rendered after the grid loads are handled too.
document.addEventListener("click", (event) => {
  const button = event.target?.closest?.("[data-buy], [data-buy-token]");
  if (button && !button.disabled) checkout(button);
});
(async () => { const sdk = await loadSdk(); try { await sdk?.actions?.ready(); } catch (_) {} })();
