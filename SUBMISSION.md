# HushBid submission

**Project name:** HushBid

**One-liner:** A sealed-bid auction on BNB Smart Chain that finds the highest bid with Zama FHE and reveals only the winner and the winning price.

**Hackathon:** [BNB Privacy Hackathon on HackQuest](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon)

**Track:** Zama: Confidential Onchain Finance (prizes in cUSDT)

**Team:** type33dev

## Description

HushBid is for people selling individual items, such as collectibles or second-hand equipment, who want buyers to bid without showing their prices to competitors. In a public auction, later buyers can see what earlier buyers offered. Those earlier bids also remain onchain for future sales.

The seller creates an auction and sets a reserve price and a fixed bond. Every buyer locks the same amount of testnet BNB and submits an encrypted bid. Buyers can change their bid before the deadline. Once bidding closes, anyone can run the tally. The contract uses `FHE.gt` and `FHE.select` to find the highest bid while all amounts remain encrypted, processing up to 64 bidders in batches.

After tallying, the Zama key management service releases the winner's address and the winning price. The contract verifies the decryption proof before recording the result. The winner pays their own bid out of the bond and receives the remainder. Losing buyers withdraw their full bonds, and their bids remain encrypted. If no bid meets the reserve, all buyers get a full refund. Buyers never need to return for a reveal transaction.

Each buyer can decrypt their own bid. The auction contract can perform operations on encrypted bids. The seller, reserve price, bond, buyer addresses and final result are public.

The current version has eight passing tests on Hardhat with mock FHE and a browser demo of the auction rules. The browser demo is a standalone simulation. Connecting it to a BSC testnet deployment is the remaining integration work. Payments currently use native tBNB.

## Tech stack

- Solidity 0.8.27 on BNB Smart Chain testnet
- Zama FHEVM Solidity 0.14.9, Zama SDK 0.13.9
- Hardhat 2, Zama Hardhat plugin, ethers.js 6
- Plain HTML, CSS and JavaScript, hosted on GitHub Pages

## Links

- Codebase: https://github.com/pplutocrat/hushbid
- Contract: https://github.com/pplutocrat/hushbid/blob/main/contracts/HushBid.sol
- Browser demo: https://pplutocrat.github.io/hushbid/
- BSC testnet contract: pending deployment after funding the deployer wallet
- Video pitch: pending recording
- X thread: pending publication
