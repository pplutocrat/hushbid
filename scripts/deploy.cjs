const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

function integer(value, name) {
  if (!/^\d+$/.test(String(value))) throw new Error(name + " must be a positive integer");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(name + " must be a positive integer");
  return n;
}

async function main() {
  const { ethers } = hre;
  const net = await ethers.provider.getNetwork();
  if (hre.network.name !== "bscTestnet" || net.chainId !== 97n) {
    throw new Error("Run with --network bscTestnet (chain ID 97)");
  }
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No deployer account loaded from keys/deployer.json");

  const lot = process.env.LOT || "Demo lot: studio monitor pair";
  const bond = ethers.parseEther(process.env.BOND || "0.05");
  const reserve = ethers.parseEther(process.env.RESERVE || "0.005");
  const seconds = integer(process.env.BIDDING_SECONDS || 7 * 24 * 3600, "BIDDING_SECONDS");
  const maxBidders = integer(process.env.MAX_BIDDERS || 32, "MAX_BIDDERS");

  if (bond <= 0n || bond > 2n ** 64n - 1n) throw new Error("BOND must be greater than 0 and fit in uint64 wei");
  if (reserve < 0n || reserve > bond) throw new Error("RESERVE must be between 0 and BOND");
  if (seconds < 60 || Date.now() / 1000 + seconds > Number(2n ** 64n - 1n)) {
    throw new Error("BIDDING_SECONDS must be at least 60");
  }
  if (maxBidders > 64) throw new Error("MAX_BIDDERS cannot exceed 64");

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("chain", net.chainId.toString(), "deployer", deployer.address, "balance", ethers.formatEther(balance), "tBNB");
  if (balance === 0n) throw new Error("Deployer has no tBNB. Fund the public address above from a BSC testnet faucet.");

  const factory = await ethers.getContractFactory("HushBid", deployer);
  const c = await factory.deploy(lot, bond, reserve, seconds, maxBidders);
  const tx = c.deploymentTransaction();
  console.log("deploy tx", tx.hash);
  await c.waitForDeployment();
  const address = await c.getAddress();
  console.log("HushBid at", address);

  const dir = path.join(__dirname, "../deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "bscTestnet.json"),
    JSON.stringify({
      network: "bscTestnet",
      chainId: 97,
      address,
      deployer: deployer.address,
      deployTx: tx.hash,
      lot,
      bond: bond.toString(),
      reserve: reserve.toString(),
      biddingSeconds: seconds,
      maxBidders,
    }, null, 2) + "\n"
  );
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || "Deployment failed");
  process.exitCode = 1;
});
