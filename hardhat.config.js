const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
const useBscTestnet =
  args.some((arg, i) =>
    (arg === "--network" && args[i + 1] === "bscTestnet") ||
    arg === "--network=bscTestnet"
  ) || process.env.HARDHAT_NETWORK === "bscTestnet";

// The installed FHE plugin does not initialize on BSC testnet.
// HushBid selects the BSC protocol contracts in its constructor.
if (!useBscTestnet) {
  require("@fhevm/hardhat-plugin");
}
require("@nomicfoundation/hardhat-ethers");

function deployerAccounts() {
  if (!useBscTestnet) return [];

  const file = path.join(__dirname, "keys", "deployer.json");
  if (!fs.existsSync(file)) {
    throw new Error("Missing keys/deployer.json. Create it with an address and privateKey.");
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("Could not read keys/deployer.json as JSON.");
  }
  const { Wallet } = require("ethers");
  let wallet;
  try {
    wallet = new Wallet(data.privateKey);
  } catch {
    throw new Error("keys/deployer.json does not contain a valid privateKey.");
  }
  if (data.address && data.address.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error("The address in keys/deployer.json does not match its private key.");
  }
  return [data.privateKey];
}

module.exports = {
  solidity: "0.8.27",
  networks: {
    bscTestnet: {
      url: process.env.RPC_URL || "https://bsc-testnet-dataseed.bnbchain.org",
      chainId: 97,
      gasPrice: 100000000, // 0.1 gwei
      accounts: deployerAccounts(),
    },
  },
};
