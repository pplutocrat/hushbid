# HushBid

HushBid sells a single lot through a sealed-bid auction on BNB Smart Chain. Buyers encrypt bids client-side with [Zama FHE](https://docs.zama.ai/protocol), the contract compares ciphertexts on-chain without decrypting them, and only the winner and winning price are ever decrypted. Losing bids remain encrypted after settlement.

- **Live Web App (BSC Testnet, Zama FHE):** https://pplutocrat.github.io/hushbid/
- **Video Pitch (3 min, captioned):** https://github.com/pplutocrat/hushbid/releases/download/v0.2.0/hushbid-pitch-3min.mp4
- **Active Open Auction (BSC Testnet, chain 97):** [0x2bBe4d46486D5227ec824683f8761c97485a6445](https://testnet.bscscan.com/address/0x2bBe4d46486D5227ec824683f8761c97485a6445) ([deploy tx](https://testnet.bscscan.com/tx/0x17d7c70c223492845a37087adfe7c98c05f487ddad2b1bfdbdf02fb6331ebdd7), [Sourcify verified](https://repo.sourcify.dev/97/0x2bBe4d46486D5227ec824683f8761c97485a6445/))
- **Completed End-to-End Testnet Run:** [0x35710C07975815235733a42b3516337298a55540](https://testnet.bscscan.com/address/0x35710C07975815235733a42b3516337298a55540) (see verified tx log below)

## Why hide the bids

In an open on-chain auction, every buyer sees the current top bid. Late snipers win by adding a small increment, and sellers capture less than buyers were willing to pay. Commit-reveal auctions hide bids until the reveal phase, but every bidder has to return for a second transaction, and once bids are revealed every losing amount becomes public.

HushBid compares encrypted bids directly on-chain with Zama FHEVM. Bidders send one encrypted transaction and can leave. Only the winning address and winning price are marked publicly decryptable after the final tally batch.

## Auction flow

1. **Deploy:** The seller deploys one `HushBid` contract per lot (inheriting `ZamaBscConfig`), setting the lot description, fixed bond, reserve price, bidding duration (min 60s), and max bidders (up to 64). New auctions can also be deployed directly from the web app.
2. **Encrypted Bid:** Each bidder encrypts their `euint64` bid in wei using `@zama-fhe/sdk` and calls `bid(encBid, inputProof)`, locking the exact public `bond` on their first bid. Replacing a bid before the deadline costs 0 extra bond. Bids above the bond become encrypted `0` via `FHE.select` instead of reverting, so a revert cannot leak bid size.
3. **Private Decrypt:** A bidder can call `myBid()` and privately decrypt their own ciphertext handle via Zama KMS using an EIP-712 permit. No one else has ACL access.
4. **Close & Batched Tally:** After the deadline (or once all slots fill), anyone calls `closeBidding()` and then `tally(batch)`. Each batch compares ciphertexts with `FHE.gt` and `FHE.select` (ties go to the earlier bidder). Only the last batch calls `FHE.makePubliclyDecryptable` on `bestBid` and `bestBidder`.
5. **KMS Proof Settlement:** Anyone fetches the public decryption proof from Zama's relayer (`decryptPublicValues`) and calls `settle(winner, price, abiEncodedClearValues, decryptionProof)`. The contract verifies the KMS signatures on-chain via `FHE.checkSignatures`.
6. **Payouts:** The winner calls `refund()` to reclaim `bond - winningPrice`, losing bidders call `refund()` to reclaim their full `bond` (their bids stay encrypted), and the seller calls `sellerWithdraw()` to collect `winningPrice`. If no bid meets the reserve, the auction cancels and every bidder reclaims their full bond.

## Verified End-to-End BSC Testnet Run

Executed on BSC Testnet (chain ID 97) against `https://relayer.testnet.zama.org` using `@zama-fhe/sdk@3.10.0` on contract `0x35710C07975815235733a42b3516337298a55540` (bond `0.00005 tBNB`, reserve `0.00001 tBNB`, encrypted bid `0.00003 tBNB`). Recorded in `deployments/bscTestnet-flow.json`.

| Step | Details | Transaction |
| --- | --- | --- |
| Deploy HushBid | 3,395,364 gas | [0x3a1e7e...4cda2](https://testnet.bscscan.com/tx/0x3a1e7e43f9d12472cc9b994b9223f7eae52f8257c6b6fd503f28891269a4cda2) |
| Encrypted Bid | `0.00003 tBNB` (`euint64`) + `0.00005 tBNB` bond | [0x65cf73...166d2](https://testnet.bscscan.com/tx/0x65cf73f9200f8a936aa942558f7515510de655307f406356afba8bc871d166d2) |
| Private Decrypt | `myBid()` handle `0x9fcadc...610500` -> `0.00003 tBNB` | Off-chain Zama KMS (EIP-712 permit) |
| Close Bidding | Phase `Bidding -> Closed` (208,893 gas) | [0xdfd790...0790c](https://testnet.bscscan.com/tx/0xdfd790d0923c223199b28448cf55dc94f675736719dd72de5675af8a8220790c) |
| Tally Batch | `tally(4)` + `makePubliclyDecryptable` (297,784 gas) | [0x47d143...be13d](https://testnet.bscscan.com/tx/0x47d143d702298d341d0df8e0f567bd71d79778df6beeab04148d6c8c9b1be13d) |
| Public Decrypt & Settle | `FHE.checkSignatures` passed; settled at `0.00003 tBNB` | [0x2d7daa...6fad4](https://testnet.bscscan.com/tx/0x2d7daabf4ef5ce80aa884e410ec7ed0d40d9ed481a39c6f7cb50fca8d636fad4) |
| Winner Refund | `0.00002 tBNB` returned (`bond - price`) | [0x7982ef...661c9](https://testnet.bscscan.com/tx/0x7982ef464f48e73cedc40d1cf91688b157489fc3bf9bc0ecc906fff79c9661c9) |
| Seller Withdraw | `0.00003 tBNB` paid to seller | [0x255409...48d73](https://testnet.bscscan.com/tx/0x2554096ab5fdf9904181128b84b062abbd0ea7162a346a8a2f350f21a2148d73) |

## Development

```bash
npm install
npm test                  # 8 Hardhat FHEVM tests on local mock network
npm run build:web         # Builds frontend/ into web/ with Vite + @zama-fhe/sdk
npm run deploy:bsc-testnet
npm run flow:bsc-testnet  # Full end-to-end BSC testnet script
```

## Privacy model & limits

- **Private:** Individual bid amounts (only the bidder can decrypt via `myBid()`) and all losing bids after settlement.
- **Public:** Seller, lot description, bond, reserve, bidder addresses, and (after settlement) the winner and winning price.
- **Limits:** Uses native tBNB bonds (not confidential ERC-20 tokens), caps at 64 bidders per contract, and is an unaudited hackathon prototype.
