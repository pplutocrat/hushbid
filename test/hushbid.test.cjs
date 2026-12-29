async function reverts(p) {
  try { await p; } catch { return true; }
  return false;
}

const { FhevmType } = require("@fhevm/hardhat-plugin");
const { expect } = require("chai");
const { ethers } = require("ethers");
const hre = require("hardhat");

const BOND = ethers.parseEther("1");
const RESERVE = ethers.parseEther("0.1");

async function deploy(biddingSeconds = 3600, maxBidders = 8) {
  const [seller] = await hre.ethers.getSigners();
  const f = await hre.ethers.getContractFactory("HushBid");
  const c = await f.connect(seller).deploy("Signed test pressing, 1 of 20", BOND, RESERVE, biddingSeconds, maxBidders);
  await c.waitForDeployment();
  return c;
}

async function placeBid(c, who, amount, value = 0n) {
  const addr = await c.getAddress();
  const input = hre.fhevm.createEncryptedInput(addr, who.address);
  input.add64(amount);
  const enc = await input.encrypt();
  const tx = await c.connect(who).bid(enc.handles[0], enc.inputProof, { value });
  return tx.wait();
}

async function closeAndTally(c) {
  await (await c.closeBidding()).wait();
  while ((await c.tallied()) < (await c.bidderCount())) {
    await (await c.tally(4)).wait();
  }
}

async function settleWithKms(c) {
  const [bestBidder, bestBid] = await c.encryptedResult();
  const r = await hre.fhevm.publicDecrypt([bestBidder, bestBid]);
  const winner = r.clearValues[bestBidder];
  const price = r.clearValues[bestBid];
  await (await c.settle(winner, price, r.abiEncodedClearValues, r.decryptionProof)).wait();
  return { winner, price };
}

async function increaseTime(seconds) {
  await hre.network.provider.send("evm_increaseTime", [seconds]);
  await hre.network.provider.send("evm_mine");
}

describe("HushBid", function () {
  before(function () {
    if (!hre.fhevm.isMock) this.skip();
  });

  it("picks the highest encrypted bid and settles money correctly", async function () {
    const [seller, alice, bob, carol] = await hre.ethers.getSigners();
    const c = await deploy();

    await placeBid(c, alice, ethers.parseEther("0.3"), BOND);
    await placeBid(c, bob, ethers.parseEther("0.7"), BOND);
    await placeBid(c, carol, ethers.parseEther("0.5"), BOND);
    expect(await c.bidderCount()).to.eq(3n);

    await increaseTime(3601);
    await closeAndTally(c);
    const { winner, price } = await settleWithKms(c);

    expect(winner).to.eq(bob.address);
    expect(price).to.eq(ethers.parseEther("0.7"));
    expect(await c.phase()).to.eq(2n);

    const before = await hre.ethers.provider.getBalance(alice.address);
    const rc = await (await c.connect(alice).refund()).wait();
    const after = await hre.ethers.provider.getBalance(alice.address);
    expect(after - before + rc.fee).to.eq(BOND);

    const bBefore = await hre.ethers.provider.getBalance(bob.address);
    const rb = await (await c.connect(bob).refund()).wait();
    const bAfter = await hre.ethers.provider.getBalance(bob.address);
    expect(bAfter - bBefore + rb.fee).to.eq(BOND - ethers.parseEther("0.7"));

    const sBefore = await hre.ethers.provider.getBalance(seller.address);
    const rs = await (await c.connect(seller).sellerWithdraw()).wait();
    const sAfter = await hre.ethers.provider.getBalance(seller.address);
    expect(sAfter - sBefore + rs.fee).to.eq(ethers.parseEther("0.7"));

    expect(await hre.ethers.provider.getBalance(await c.getAddress())).to.eq(BOND);
  });

  it("lets a bidder see only their own bid", async function () {
    const [, alice, bob] = await hre.ethers.getSigners();
    const c = await deploy();
    await placeBid(c, alice, ethers.parseEther("0.42"), BOND);
    const addr = await c.getAddress();

    const handle = await c.connect(alice).myBid();
    const clear = await hre.fhevm.userDecryptEuint(FhevmType.euint64, handle, addr, alice);
    expect(clear).to.eq(ethers.parseEther("0.42"));

    let refused = false;
    try {
      await hre.fhevm.userDecryptEuint(FhevmType.euint64, handle, addr, bob);
    } catch {
      refused = true;
    }
    expect(refused).to.eq(true);
  });

  it("keeps the earlier bidder on a tie", async function () {
    const [, alice, bob] = await hre.ethers.getSigners();
    const c = await deploy();
    await placeBid(c, alice, ethers.parseEther("0.6"), BOND);
    await placeBid(c, bob, ethers.parseEther("0.6"), BOND);
    await increaseTime(3601);
    await closeAndTally(c);
    const { winner } = await settleWithKms(c);
    expect(winner).to.eq(alice.address);
  });

  it("cancels when nobody reaches the reserve price", async function () {
    const [, alice, bob] = await hre.ethers.getSigners();
    const c = await deploy();
    await placeBid(c, alice, ethers.parseEther("0.05"), BOND);
    await placeBid(c, bob, ethers.parseEther("0.02"), BOND);
    await increaseTime(3601);
    await closeAndTally(c);
    await settleWithKms(c);
    expect(await c.phase()).to.eq(3n);

    const before = await hre.ethers.provider.getBalance(bob.address);
    const r = await (await c.connect(bob).refund()).wait();
    const after = await hre.ethers.provider.getBalance(bob.address);
    expect(after - before + r.fee).to.eq(BOND);
  });

  it("counts a bid above the bond as zero", async function () {
    const [, alice, bob] = await hre.ethers.getSigners();
    const c = await deploy();
    await placeBid(c, alice, ethers.parseEther("5"), BOND);
    await placeBid(c, bob, ethers.parseEther("0.2"), BOND);
    await increaseTime(3601);
    await closeAndTally(c);
    const { winner, price } = await settleWithKms(c);
    expect(winner).to.eq(bob.address);
    expect(price).to.eq(ethers.parseEther("0.2"));
  });

  it("lets a bidder replace a bid without paying the bond twice", async function () {
    const [, alice, bob] = await hre.ethers.getSigners();
    const c = await deploy();
    await placeBid(c, alice, ethers.parseEther("0.3"), BOND);
    await placeBid(c, bob, ethers.parseEther("0.4"), BOND);
    await placeBid(c, alice, ethers.parseEther("0.9"), 0n);
    expect(await c.bidderCount()).to.eq(2n);
    expect(await hre.ethers.provider.getBalance(await c.getAddress())).to.eq(BOND * 2n);

    expect(await reverts(placeBid(c, alice, ethers.parseEther("0.8"), BOND))).to.eq(true);
    expect(await reverts(placeBid(c, bob, ethers.parseEther("0.8"), 0n))).to.eq(false);

    await increaseTime(3601);
    await closeAndTally(c);
    const { winner, price } = await settleWithKms(c);
    expect(winner).to.eq(alice.address);
    expect(price).to.eq(ethers.parseEther("0.9"));
  });

  it("rejects bids after the deadline and closing before it", async function () {
    const [, alice] = await hre.ethers.getSigners();
    const c = await deploy();
    expect(await reverts(c.closeBidding())).to.eq(true);
    await increaseTime(3601);
    expect(await reverts(placeBid(c, alice, ethers.parseEther("0.3"), BOND))).to.eq(true);
  });

  it("tallies in batches", async function () {
    const signers = await hre.ethers.getSigners();
    const c = await deploy(3600, 8);
    const amounts = ["0.2", "0.25", "0.8", "0.3", "0.75", "0.1"];
    for (let i = 0; i < amounts.length; i++) {
      await placeBid(c, signers[i + 1], ethers.parseEther(amounts[i]), BOND);
    }
    await increaseTime(3601);
    await (await c.closeBidding()).wait();
    await (await c.tally(2)).wait();
    expect(await c.tallied()).to.eq(2n);
    expect(await reverts(c.settle(ethers.ZeroAddress, 0, "0x", "0x"))).to.eq(true);
    await (await c.tally(10)).wait();
    expect(await c.tallied()).to.eq(6n);
    const { winner, price } = await settleWithKms(c);
    expect(winner).to.eq(signers[3].address);
    expect(price).to.eq(ethers.parseEther("0.8"));
  });
});
