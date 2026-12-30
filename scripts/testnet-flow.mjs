import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { node, bscTestnet } from "@zama-fhe/sdk/node";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const RPC_URL = process.env.RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org";
const GAS_PRICE = 100_000_000n; // 0.1 gwei
const ADDRESS = "0x35710C07975815235733a42b3516337298a55540";

const keyData = JSON.parse(fs.readFileSync(path.join(root, "keys/deployer.json"), "utf8"));
const artifact = JSON.parse(
  fs.readFileSync(path.join(root, "artifacts/contracts/HushBid.sol/HushBid.json"), "utf8")
);

const provider = new ethers.JsonRpcProvider(RPC_URL);
const wallet = new ethers.Wallet(keyData.privateKey, provider);
const contract = new ethers.Contract(ADDRESS, artifact.abi, wallet);

const mem = new Map();
const storage = {
  async get(k) { return mem.has(k) ? mem.get(k) : null; },
  async set(k, v) { mem.set(k, v); },
  async remove(k) { mem.delete(k); },
};

const chain = { ...bscTestnet, network: RPC_URL };
const sdk = new ZamaSDK(
  createConfig({
    chains: [chain],
    signer: wallet,
    storage,
    relayers: { [chain.id]: node({ timeout: 180_000 }) },
  })
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(label, fn, attempts = 8, delayMs = 7000) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      console.log(`[${label}] attempt ${i}/${attempts} failed: ${e.shortMessage || e.message}`);
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw lastErr;
}

const deployTxHash = "0x3a1e7e43f9d12472cc9b994b9223f7eae52f8257c6b6fd503f28891269a4cda2";
const bidTxHash = "0x65cf73f9200f8a936aa942558f7515510de655307f406356afba8bc871d166d2";
const [deployRcpt, bidRcpt] = await Promise.all([
  provider.getTransactionReceipt(deployTxHash),
  provider.getTransactionReceipt(bidTxHash),
]);

const bidValue = ethers.parseEther("0.00003");
const out = {
  network: "bscTestnet",
  chainId: 97,
  address: ADDRESS,
  deployer: wallet.address,
  lot: await contract.lot(),
  bond: (await contract.bond()).toString(),
  reserve: (await contract.reservePrice()).toString(),
  bidValue: bidValue.toString(),
  biddingEnds: Number(await contract.biddingEnds()),
  maxBidders: Number(await contract.maxBidders()),
  txs: {
    deploy: { hash: deployTxHash, gasUsed: deployRcpt.gasUsed.toString(), blockNumber: deployRcpt.blockNumber },
    bid: { hash: bidTxHash, gasUsed: bidRcpt.gasUsed.toString(), blockNumber: bidRcpt.blockNumber },
  },
};

console.log("Resuming on", ADDRESS, "balance:", ethers.formatEther(await provider.getBalance(wallet.address)), "tBNB");

// 3. Private decrypt of own bid
console.log("3. Reading myBid() and privately decrypting via Zama KMS...");
const myHandle = await contract.myBid();
console.log("   myBid handle:", myHandle);
const decMine = await retry("decryptValues", () =>
  sdk.decryption.decryptValues([{ encryptedValue: myHandle, contractAddress: ADDRESS }])
);
const clearMine = BigInt(decMine[myHandle]);
out.myBidHandle = myHandle;
out.privateDecryptVerified = clearMine === bidValue;
out.privateDecryptedWei = clearMine.toString();
console.log("   Decrypted own bid:", ethers.formatEther(clearMine), "tBNB (matches:", clearMine === bidValue, ")");

// 4. Ensure biddingEnds passed
const nowSec = () => Math.floor(Date.now() / 1000);
while (nowSec() <= out.biddingEnds + 3) {
  const wait = Math.min(15, out.biddingEnds + 4 - nowSec());
  if (wait > 0) {
    console.log(`4. Waiting ${wait}s for bidding window to end...`);
    await sleep(wait * 1000);
  }
}

// 5. Close bidding
let phase = Number(await contract.phase());
if (phase === 0) {
  console.log("5. Calling closeBidding()...");
  const closeTx = await contract.closeBidding({ gasPrice: GAS_PRICE });
  const closeRcpt = await closeTx.wait();
  out.txs.closeBidding = { hash: closeTx.hash, gasUsed: closeRcpt.gasUsed.toString(), blockNumber: closeRcpt.blockNumber };
  console.log("   closeBidding tx:", closeTx.hash, "gas:", closeRcpt.gasUsed.toString());
  phase = 1;
}

// 6. Tally
const tallied = Number(await contract.tallied());
const totalBidders = Number(await contract.bidderCount());
if (phase === 1 && tallied < totalBidders) {
  console.log("6. Calling tally(4)...");
  const tallyTx = await contract.tally(4, { gasPrice: GAS_PRICE });
  const tallyRcpt = await tallyTx.wait();
  out.txs.tally = { hash: tallyTx.hash, gasUsed: tallyRcpt.gasUsed.toString(), blockNumber: tallyRcpt.blockNumber };
  console.log("   tally tx:", tallyTx.hash, "gas:", tallyRcpt.gasUsed.toString());
}

// 7. Public decrypt + settle
if (phase === 1) {
  console.log("7. Reading encryptedResult() and requesting KMS public decryption proof...");
  const [bestBidderHandle, bestBidHandle] = await contract.encryptedResult();
  console.log("   handles:", bestBidderHandle, bestBidHandle);
  await sleep(8000);
  const pubDec = await retry("decryptPublicValues", () =>
    sdk.decryption.decryptPublicValues([bestBidderHandle, bestBidHandle]),
    10,
    8000
  );
  const winnerAddr = ethers.getAddress(String(pubDec.clearValues[bestBidderHandle]));
  const winningPrice = BigInt(pubDec.clearValues[bestBidHandle]);
  console.log("   Publicly decrypted winner:", winnerAddr, "price:", ethers.formatEther(winningPrice), "tBNB");

  const settleTx = await contract.settle(
    winnerAddr,
    winningPrice,
    pubDec.abiEncodedClearValues,
    pubDec.decryptionProof,
    { gasPrice: GAS_PRICE }
  );
  const settleRcpt = await settleTx.wait();
  out.winner = winnerAddr;
  out.winningPrice = winningPrice.toString();
  out.txs.settle = { hash: settleTx.hash, gasUsed: settleRcpt.gasUsed.toString(), blockNumber: settleRcpt.blockNumber };
  console.log("   settle tx:", settleTx.hash, "gas:", settleRcpt.gasUsed.toString());
}

// 8. Refund (winner gets bond - price)
if (!(await contract.refunded(wallet.address))) {
  console.log("8. Calling refund()...");
  const refundTx = await contract.refund({ gasPrice: GAS_PRICE });
  const refundRcpt = await refundTx.wait();
  out.txs.refund = { hash: refundTx.hash, gasUsed: refundRcpt.gasUsed.toString(), blockNumber: refundRcpt.blockNumber };
  console.log("   refund tx:", refundTx.hash, "gas:", refundRcpt.gasUsed.toString());
}

// 9. Seller withdraw (seller gets winningPrice)
if (!(await contract.sellerPaid())) {
  console.log("9. Calling sellerWithdraw()...");
  const withdrawTx = await contract.sellerWithdraw({ gasPrice: GAS_PRICE });
  const withdrawRcpt = await withdrawTx.wait();
  out.txs.sellerWithdraw = { hash: withdrawTx.hash, gasUsed: withdrawRcpt.gasUsed.toString(), blockNumber: withdrawRcpt.blockNumber };
  console.log("   sellerWithdraw tx:", withdrawTx.hash, "gas:", withdrawRcpt.gasUsed.toString());
}

const endBal = await provider.getBalance(wallet.address);
out.finishedAt = new Date().toISOString();
out.remainingBalanceBNB = ethers.formatEther(endBal);

fs.writeFileSync(
  path.join(root, "deployments/bscTestnet-flow.json"),
  JSON.stringify(out, null, 2) + "\n"
);
console.log("DONE! Remaining balance:", out.remainingBalanceBNB, "tBNB");
