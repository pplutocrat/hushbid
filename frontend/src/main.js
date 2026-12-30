import { ethers } from "ethers";
import { ZamaSDK, indexedDBStorage } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { web } from "@zama-fhe/sdk/web";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { HUSHBID_ABI, HUSHBID_BYTECODE } from "./hushbid-artifact.js";
import { initSimulation } from "./sim.js";

const BSC_TESTNET_CHAIN_ID = 97;
const BSC_TESTNET_HEX = "0x61";
const BSC_TESTNET_RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const BSCSCAN = "https://testnet.bscscan.com";

const PRESETS = {
  open: "0x2bBe4d46486D5227ec824683f8761c97485a6445",
  settled: "0x35710C07975815235733a42b3516337298a55540",
};

const PHASES = ["Bidding", "Closed", "Settled", "Cancelled"];

const readProvider = new ethers.JsonRpcProvider(BSC_TESTNET_RPC);

let currentContractAddr = PRESETS.open;
let currentState = null;
let walletProvider = null;
let walletSigner = null;
let walletAddress = null;
let walletChainId = null;
let zamaSdk = null;

const $ = (id) => document.getElementById(id);

function shortAddr(a) {
  if (!a || a.length < 12) return a || "";
  return a.slice(0, 6) + "..." + a.slice(-4);
}

function fmtBNB(wei) {
  const s = ethers.formatEther(wei);
  return s.replace(/(.d*?[1-9])0+$/, "$1").replace(/.0$/, "") + " tBNB";
}

function log(msg) {
  const el = $("activity-log");
  if (!el) return;
  const ts = new Date().toLocaleTimeString();
  el.textContent = `[${ts}] ${msg}\n` + el.textContent;
}

function setBanner(el, type, html) {
  if (!el) return;
  el.className = "banner " + type;
  el.innerHTML = html;
}

function txLink(hash) {
  return `<a class="mono" href="${BSCSCAN}/tx/${hash}" target="_blank" rel="noreferrer">${hash.slice(0, 10)}...${hash.slice(-6)}</a>`;
}

function getChainConfig() {
  return { ...bscTestnet, network: BSC_TESTNET_RPC };
}

function getZamaSdk() {
  if (!window.ethereum || !walletAddress) {
    throw new Error("Connect a browser wallet on BSC Testnet first.");
  }
  if (walletChainId !== BSC_TESTNET_CHAIN_ID) {
    throw new Error("Switch your wallet to BNB Smart Chain Testnet (chain ID 97).");
  }
  if (!zamaSdk) {
    const chain = getChainConfig();
    zamaSdk = new ZamaSDK(
      createConfig({
        chains: [chain],
        ethereum: window.ethereum,
        storage: indexedDBStorage,
        relayers: {
          [chain.id]: web({ offloadEncrypt: "auto", timeout: 180_000 }),
        },
      })
    );
  }
  return zamaSdk;
}

function getReadOnlyZamaSdk() {
  // Public decryption works even without a connected wallet signer,
  // but we still need a wallet to submit the settle() transaction.
  return getZamaSdk();
}

function updateWalletUI() {
  const netPill = $("net-pill");
  const switchBtn = $("btn-switch-net");
  const connectBtn = $("btn-connect");
  const acctLabel = $("acct-label");

  if (!walletAddress) {
    netPill.textContent = "Not connected";
    netPill.className = "pill";
    switchBtn.classList.add("hidden");
    connectBtn.textContent = "Connect Wallet";
    acctLabel.textContent = "";
    return;
  }

  acctLabel.textContent = walletAddress;
  connectBtn.textContent = shortAddr(walletAddress);
  if (walletChainId === BSC_TESTNET_CHAIN_ID) {
    netPill.textContent = "BSC Testnet (97)";
    netPill.className = "pill ok";
    switchBtn.classList.add("hidden");
  } else {
    netPill.textContent = `Wrong network (${walletChainId})`;
    netPill.className = "pill warn";
    switchBtn.classList.remove("hidden");
  }
}

async function connectWallet() {
  if (!window.ethereum) {
    log("No injected EVM wallet found (install MetaMask, Rabby, or another EIP-1193 wallet).");
    alert("No browser wallet detected. Install MetaMask or Rabby, or use the Offline Simulation tab.");
    return;
  }
  try {
    walletProvider = new ethers.BrowserProvider(window.ethereum);
    await walletProvider.send("eth_requestAccounts", []);
    walletSigner = await walletProvider.getSigner();
    walletAddress = await walletSigner.getAddress();
    const net = await walletProvider.getNetwork();
    walletChainId = Number(net.chainId);
    zamaSdk = null;
    updateWalletUI();
    log(`Wallet connected: ${walletAddress} (chain ${walletChainId})`);
    if (walletChainId !== BSC_TESTNET_CHAIN_ID) {
      await switchToBscTestnet();
    }
    await loadContractState();
  } catch (e) {
    log("Wallet connection cancelled or failed: " + (e.shortMessage || e.message));
  }
}

async function switchToBscTestnet() {
  if (!window.ethereum) return;
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_TESTNET_HEX }],
    });
  } catch (err) {
    if (err && err.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: BSC_TESTNET_HEX,
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [BSC_TESTNET_RPC],
            blockExplorerUrls: [BSCSCAN],
          },
        ],
      });
    } else {
      throw err;
    }
  }
  walletProvider = new ethers.BrowserProvider(window.ethereum);
  walletSigner = await walletProvider.getSigner();
  walletAddress = await walletSigner.getAddress();
  walletChainId = Number((await walletProvider.getNetwork()).chainId);
  zamaSdk = null;
  updateWalletUI();
  log("Switched to BSC Testnet (chain 97).");
}

async function loadContractState() {
  const errBox = $("state-error");
  const grid = $("state-grid");
  const phasePill = $("phase-pill");
  const linksEl = $("contract-links");
  errBox.classList.add("hidden");
  phasePill.textContent = "Loading...";
  phasePill.className = "pill";

  try {
    if (!ethers.isAddress(currentContractAddr)) {
      throw new Error("Invalid contract address.");
    }
    const c = new ethers.Contract(currentContractAddr, HUSHBID_ABI, readProvider);
    const [lot, seller, bond, reserve, ends, maxB, phaseNum, count, tallied, winner, price, sellerPaid] =
      await Promise.all([
        c.lot(),
        c.seller(),
        c.bond(),
        c.reservePrice(),
        c.biddingEnds(),
        c.maxBidders(),
        c.phase(),
        c.bidderCount(),
        c.tallied(),
        c.winner(),
        c.winningPrice(),
        c.sellerPaid(),
      ]);

    let userHasBid = false;
    let userRefunded = false;
    if (walletAddress) {
      [userHasBid, userRefunded] = await Promise.all([
        c.hasBid(walletAddress),
        c.refunded(walletAddress),
      ]);
    }

    const phase = Number(phaseNum);
    const endsSec = Number(ends);
    const nowSec = Math.floor(Date.now() / 1000);
    const remaining = endsSec - nowSec;
    const endsText =
      remaining > 0
        ? `${new Date(endsSec * 1000).toLocaleString()} (${Math.ceil(remaining / 60)}m left)`
        : `${new Date(endsSec * 1000).toLocaleString()} (ended)`;

    currentState = {
      address: currentContractAddr,
      lot,
      seller,
      bond,
      reserve,
      biddingEnds: endsSec,
      maxBidders: Number(maxB),
      phase,
      bidderCount: Number(count),
      tallied: Number(tallied),
      winner,
      winningPrice: price,
      sellerPaid,
      userHasBid,
      userRefunded,
    };

    phasePill.textContent = PHASES[phase] || "Unknown";
    phasePill.className = phase === 0 || phase === 2 ? "pill ok" : "pill warn";

    const items = [
      ["Lot", lot],
      ["Bond (max bid)", fmtBNB(bond)],
      ["Reserve price", fmtBNB(reserve)],
      ["Bidders", `${count} / ${maxB}`],
      ["Bidding ends", endsText],
      ["Tallied", `${tallied} / ${count}`],
      ["Seller", shortAddr(seller)],
    ];
    if (phase === 2) {
      items.push(["Winner", shortAddr(winner)]);
      items.push(["Winning price", fmtBNB(price)]);
      items.push(["Seller paid", sellerPaid ? "Yes" : "Pending"]);
    }
    if (walletAddress) {
      items.push([
        "Your status",
        userHasBid ? (userRefunded ? "Bid placed (refunded)" : "Bid placed") : "No bid yet",
      ]);
    }

    grid.innerHTML = items
      .map(
        ([k, v]) =>
          `<div class="kv-item"><div class="kv-label">${k}</div><div class="kv-val">${v}</div></div>`
      )
      .join("");

    linksEl.innerHTML = `Contract: <a class="mono" href="${BSCSCAN}/address/${currentContractAddr}" target="_blank" rel="noreferrer">${currentContractAddr}</a>`;

    $("btn-bid").textContent = userHasBid ? "Encrypt & Replace Bid (0 bond)" : "Encrypt & Bid";
    const bidInput = $("bid-amount");
    if (!bidInput.value) {
      bidInput.placeholder = `e.g. ${ethers.formatEther(reserve)} to ${ethers.formatEther(bond)} tBNB`;
    }
  } catch (e) {
    currentState = null;
    phasePill.textContent = "Error";
    phasePill.className = "pill warn";
    errBox.textContent = "Could not load contract on BSC Testnet: " + (e.shortMessage || e.message);
    errBox.classList.remove("hidden");
  }
}

async function ensureConnectedSigner() {
  if (!walletSigner || !walletAddress) {
    await connectWallet();
  }
  if (!walletSigner || !walletAddress) {
    throw new Error("Wallet is not connected.");
  }
  if (walletChainId !== BSC_TESTNET_CHAIN_ID) {
    await switchToBscTestnet();
  }
  return new ethers.Contract(currentContractAddr, HUSHBID_ABI, walletSigner);
}

async function handlePlaceBid() {
  const statusEl = $("bid-status");
  const btn = $("btn-bid");
  try {
    btn.disabled = true;
    const raw = $("bid-amount").value.trim();
    if (!raw || Number(raw) < 0) throw new Error("Enter a valid bid amount in tBNB.");
    const contract = await ensureConnectedSigner();
    if (!currentState) await loadContractState();
    const bidWei = ethers.parseEther(raw);
    if (bidWei > 2n ** 64n - 1n) throw new Error("Bid exceeds uint64 wei.");

    setBanner(statusEl, "warn", "Encrypting bid with Zama SDK (WASM + relayer)...");
    log(`Encrypting bid of ${raw} tBNB for ${shortAddr(currentContractAddr)}...`);

    const sdk = getZamaSdk();
    const enc = await sdk.encrypt({
      values: [{ value: bidWei, type: "euint64" }],
      contractAddress: currentContractAddr,
      userAddress: walletAddress,
    });
    const handle = enc.encryptedValues[0];
    log(`Encrypted handle: ${handle.slice(0, 18)}... (proof ${(enc.inputProof.length - 2) / 2} bytes)`);

    const valueToSend = currentState.userHasBid ? 0n : currentState.bond;
    setBanner(
      statusEl,
      "warn",
      `Encrypted handle <span class="mono">${handle.slice(0, 18)}...</span> ready. Confirm transaction in wallet...`
    );

    const tx = await contract.bid(handle, enc.inputProof, { value: valueToSend });
    log("Bid tx broadcast: " + tx.hash);
    setBanner(statusEl, "warn", `Transaction sent: ${txLink(tx.hash)}. Waiting for confirmation...`);
    await tx.wait();
    log("Bid confirmed: " + tx.hash);
    setBanner(statusEl, "ok", `Encrypted bid confirmed on BSC Testnet! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("Bid failed: " + msg);
    setBanner(statusEl, "err", "Bid failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleDecryptMyBid() {
  const outEl = $("my-bid-out");
  const btn = $("btn-decrypt-mine");
  try {
    btn.disabled = true;
    const contract = await ensureConnectedSigner();
    setBanner(outEl, "warn", "Reading myBid() handle from contract...");
    const handle = await contract.myBid();
    if (!handle || /^0x0+$/.test(handle)) {
      setBanner(outEl, "warn", "No encrypted bid found for this wallet on this contract.");
      return;
    }
    log(`myBid() handle: ${handle}. Requesting private decryption (sign EIP-712 permit if prompted)...`);
    setBanner(
      outEl,
      "warn",
      `Handle <span class="mono">${handle.slice(0, 18)}...</span> loaded. Sign EIP-712 permit in wallet if prompted...`
    );

    const sdk = getZamaSdk();
    const decrypted = await sdk.decryption.decryptValues([
      { encryptedValue: handle, contractAddress: currentContractAddr },
    ]);
    const clearWei = BigInt(decrypted[handle]);
    log(`Decrypted own bid: ${fmtBNB(clearWei)}`);
    setBanner(
      outEl,
      "ok",
      `Your decrypted bid: <strong>${fmtBNB(clearWei)}</strong><br/><span class="mono">Handle: ${handle}</span>`
    );
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("Decrypt failed: " + msg);
    setBanner(outEl, "err", "Decrypt failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleCloseBidding() {
  const statusEl = $("settle-status");
  const btn = $("btn-close");
  try {
    btn.disabled = true;
    const contract = await ensureConnectedSigner();
    setBanner(statusEl, "warn", "Confirm closeBidding() in wallet...");
    const tx = await contract.closeBidding();
    log("closeBidding tx: " + tx.hash);
    await tx.wait();
    setBanner(statusEl, "ok", `Bidding closed! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("closeBidding failed: " + msg);
    setBanner(statusEl, "err", "closeBidding failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleTally() {
  const statusEl = $("settle-status");
  const btn = $("btn-tally");
  try {
    btn.disabled = true;
    const batch = Math.max(1, parseInt($("tally-batch").value || "8", 10));
    const contract = await ensureConnectedSigner();
    setBanner(statusEl, "warn", `Confirm tally(${batch}) in wallet...`);
    const tx = await contract.tally(batch);
    log(`tally(${batch}) tx: ${tx.hash}`);
    await tx.wait();
    setBanner(statusEl, "ok", `Tally batch confirmed! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("tally failed: " + msg);
    setBanner(statusEl, "err", "tally failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleSettle() {
  const statusEl = $("settle-status");
  const btn = $("btn-settle");
  try {
    btn.disabled = true;
    const contract = await ensureConnectedSigner();
    setBanner(statusEl, "warn", "Reading encryptedResult() and fetching KMS public decryption proof...");
    const [bestBidderHandle, bestBidHandle] = await contract.encryptedResult();
    log(`Requesting KMS public decryption for handles ${bestBidderHandle.slice(0, 14)}... & ${bestBidHandle.slice(0, 14)}...`);

    const sdk = getReadOnlyZamaSdk();
    const pubDec = await sdk.decryption.decryptPublicValues([bestBidderHandle, bestBidHandle]);
    const winnerAddr = ethers.getAddress(String(pubDec.clearValues[bestBidderHandle]));
    const winningPrice = BigInt(pubDec.clearValues[bestBidHandle]);
    log(`KMS decrypted winner ${winnerAddr} at ${fmtBNB(winningPrice)}. Submitting settle()...`);

    setBanner(
      statusEl,
      "warn",
      `KMS proof ready (winner ${shortAddr(winnerAddr)}, ${fmtBNB(winningPrice)}). Confirm settle() in wallet...`
    );
    const tx = await contract.settle(
      winnerAddr,
      winningPrice,
      pubDec.abiEncodedClearValues,
      pubDec.decryptionProof
    );
    log("settle tx: " + tx.hash);
    await tx.wait();
    setBanner(statusEl, "ok", `Auction settled on-chain! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("settle failed: " + msg);
    setBanner(statusEl, "err", "settle failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleRefund() {
  const statusEl = $("withdraw-status");
  const btn = $("btn-refund");
  try {
    btn.disabled = true;
    const contract = await ensureConnectedSigner();
    setBanner(statusEl, "warn", "Confirm refund() in wallet...");
    const tx = await contract.refund();
    log("refund tx: " + tx.hash);
    await tx.wait();
    setBanner(statusEl, "ok", `Refund claimed! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("refund failed: " + msg);
    setBanner(statusEl, "err", "refund failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleSellerWithdraw() {
  const statusEl = $("withdraw-status");
  const btn = $("btn-seller-withdraw");
  try {
    btn.disabled = true;
    const contract = await ensureConnectedSigner();
    setBanner(statusEl, "warn", "Confirm sellerWithdraw() in wallet...");
    const tx = await contract.sellerWithdraw();
    log("sellerWithdraw tx: " + tx.hash);
    await tx.wait();
    setBanner(statusEl, "ok", `Seller payout withdrawn! ${txLink(tx.hash)}`);
    await loadContractState();
  } catch (e) {
    const msg = e.shortMessage || e.message || String(e);
    log("sellerWithdraw failed: " + msg);
    setBanner(statusEl, "err", "sellerWithdraw failed: " + msg);
  } finally {
    btn.disabled = false;
  }
}

async function handleDeployAuction() {
  const btn = $("btn-deploy");
  try {
    btn.disabled = true;
    await ensureConnectedSigner();
    const lot = $("new-lot").value.trim() || "Untitled HushBid lot";
    const bond = ethers.parseEther($("new-bond").value.trim());
    const reserve = ethers.parseEther($("new-reserve").value.trim());
    const seconds = BigInt(parseInt($("new-seconds").value.trim(), 10));
    const maxBidders = parseInt($("new-max").value.trim(), 10);

    if (bond <= 0n || reserve > bond) throw new Error("Bond must be > 0 and reserve <= bond.");
    if (seconds < 60n) throw new Error("Duration must be at least 60 seconds.");
    if (maxBidders < 1 || maxBidders > 64) throw new Error("Max bidders must be 1..64.");

    log(`Deploying new HushBid ("${lot}", bond ${fmtBNB(bond)}, ${seconds}s)...`);
    const factory = new ethers.ContractFactory(HUSHBID_ABI, HUSHBID_BYTECODE, walletSigner);
    const deployed = await factory.deploy(lot, bond, reserve, seconds, maxBidders);
    const tx = deployed.deploymentTransaction();
    log("Deploy tx broadcast: " + tx.hash);
    await deployed.waitForDeployment();
    const newAddr = await deployed.getAddress();
    log("New HushBid deployed at: " + newAddr);

    currentContractAddr = newAddr;
    $("contract-input").value = newAddr;
    $("preset-open").classList.remove("active-preset");
    $("preset-settled").classList.remove("active-preset");
    $("create-details").open = false;
    await loadContractState();
  } catch (e) {
    log("Deploy failed: " + (e.shortMessage || e.message));
    alert("Deploy failed: " + (e.shortMessage || e.message));
  } finally {
    btn.disabled = false;
  }
}

function selectPreset(key) {
  currentContractAddr = PRESETS[key];
  $("contract-input").value = currentContractAddr;
  $("preset-open").classList.toggle("active-preset", key === "open");
  $("preset-settled").classList.toggle("active-preset", key === "settled");
  loadContractState();
}

function setupTabs() {
  const tabLive = $("tab-live");
  const tabSim = $("tab-sim");
  const panelLive = $("panel-live");
  const panelSim = $("panel-sim");

  tabLive.addEventListener("click", () => {
    tabLive.classList.add("active");
    tabSim.classList.remove("active");
    panelLive.classList.remove("hidden");
    panelSim.classList.add("hidden");
  });

  tabSim.addEventListener("click", () => {
    tabSim.classList.add("active");
    tabLive.classList.remove("active");
    panelSim.classList.remove("hidden");
    panelLive.classList.add("hidden");
  });
}

function boot() {
  setupTabs();
  initSimulation();

  $("contract-input").value = currentContractAddr;
  $("btn-connect").addEventListener("click", connectWallet);
  $("btn-switch-net").addEventListener("click", switchToBscTestnet);
  $("preset-open").addEventListener("click", () => selectPreset("open"));
  $("preset-settled").addEventListener("click", () => selectPreset("settled"));
  $("btn-refresh").addEventListener("click", loadContractState);
  $("btn-load-contract").addEventListener("click", () => {
    currentContractAddr = $("contract-input").value.trim();
    $("preset-open").classList.remove("active-preset");
    $("preset-settled").classList.remove("active-preset");
    loadContractState();
  });

  $("btn-deploy").addEventListener("click", handleDeployAuction);
  $("btn-bid").addEventListener("click", handlePlaceBid);
  $("btn-decrypt-mine").addEventListener("click", handleDecryptMyBid);
  $("btn-close").addEventListener("click", handleCloseBidding);
  $("btn-tally").addEventListener("click", handleTally);
  $("btn-settle").addEventListener("click", handleSettle);
  $("btn-refund").addEventListener("click", handleRefund);
  $("btn-seller-withdraw").addEventListener("click", handleSellerWithdraw);

  if (window.ethereum) {
    window.ethereum.on("accountsChanged", (accounts) => {
      walletAddress = accounts[0] || null;
      zamaSdk = null;
      if (walletAddress && window.ethereum) {
        walletProvider = new ethers.BrowserProvider(window.ethereum);
        walletProvider.getSigner().then((s) => {
          walletSigner = s;
          updateWalletUI();
          loadContractState();
        });
      } else {
        walletSigner = null;
        updateWalletUI();
      }
    });
    window.ethereum.on("chainChanged", (hex) => {
      walletChainId = parseInt(hex, 16);
      zamaSdk = null;
      updateWalletUI();
    });
  }

  loadContractState();
}

boot();
