# HushBid

HushBid sells a single lot through a sealed-bid auction on BNB Smart Chain. Buyers send encrypted bids, the contract picks the highest one using [Zama FHE](https://docs.zama.ai/protocol), and the winner pays the amount they bid. Losing bids stay encrypted after the auction ends.

Demo: https://pplutocrat.github.io/hushbid/ (browser simulation and read-only testnet status, described below).

BSC testnet contract: [0x2bBe4d46486D5227ec824683f8761c97485a6445](https://testnet.bscscan.com/address/0x2bBe4d46486D5227ec824683f8761c97485a6445) ([deployment transaction](https://testnet.bscscan.com/tx/0x17d7c70c223492845a37087adfe7c98c05f487ddad2b1bfdbdf02fb6331ebdd7), [source verified on Sourcify](https://repo.sourcify.dev/97/0x2bBe4d46486D5227ec824683f8761c97485a6445/)).

## Why hide the bids

Take a collector selling a pair of studio monitors. In an open onchain auction, every buyer can see the current price. A buyer who arrives near the end can bid a little more than everyone else, and the seller may get much less than that buyer was willing to pay. Repeated auctions make this worse: a buyer's past bids show competitors what that buyer will spend.

A commit-reveal auction hides bids until the reveal phase, but every bidder has to come back and reveal. Anyone who misses that phase loses the chance to win, and once the bids are revealed, every losing amount is public too.

HushBid compares bids without decrypting them. Bidders send one encrypted transaction and can leave. Only the winning address and price are released for public decryption.

## The auction

1. The seller deploys one `HushBid` contract per lot. The constructor sets the lot description, the bond, the reserve price, the bidding duration and the maximum number of bidders (up to 64). The deployer is the seller.
2. Each bidder encrypts a bid and calls `bid`, sending the bond with the first transaction. All bidders pay the same bond, so the transaction value says nothing about the bid. Before the deadline, a bidder can replace their bid without paying again. The replacement keeps their original position in the tie order.
3. Anyone can call `closeBidding` after the deadline, or earlier if all bidder slots are filled.
4. Anyone can call `tally` to process bids in batches.
5. After the last batch, a client requests public decryption from Zama and passes the result and proof to `settle`.
6. Bidders call `refund` to collect what remains of their bond. The seller calls `sellerWithdraw` to collect the winning price.

For example, with a bond of 0.05 tBNB and a winning bid of 0.032 tBNB, the winner gets 0.018 tBNB back and the seller receives 0.032 tBNB. Every losing bidder gets all 0.05 tBNB back. If no bid reaches the reserve, `settle` cancels the auction and everyone can take their full bond back. The seller can also cancel with `cancel`, but only before the first bid.

## How the encrypted comparison works

The client encrypts the bid as a 64-bit unsigned integer with the Zama SDK. The encrypted input comes with a proof that binds it to the contract and the bidder. `FHE.fromExternal` takes that input and produces an `euint64` handle stored by the contract.

A bid larger than the bond is converted to an encrypted zero:

```solidity
b = FHE.select(FHE.le(b, bond), b, FHE.asEuint64(0));
```

The transaction still succeeds, so a revert does not reveal that the bid was too high. This also means the winner's bond always covers the price.

When bidding closes, the contract sets the starting best bid to one wei below the reserve and the starting winner to the zero address. With a reserve of zero, the starting value is zero, and a winning bid must be above zero. Each tally step then runs:

```solidity
ebool higher = FHE.gt(bids[bidder], best);
best = FHE.select(higher, bids[bidder], best);
who = FHE.select(higher, FHE.asEaddress(bidder), who);
```

`higher` is an encrypted boolean. `FHE.select` chooses between the two encrypted values without exposing the choice. Because the comparison is strictly greater-than, the earlier bidder wins a tie. The loop count depends only on the public number of bidders, and each bid takes the same operations.

At the end of every batch, the contract grants itself access to the new encrypted values. Only the batch that processes the final bidder calls `FHE.makePubliclyDecryptable` on the winner and winning price. `settle` checks the KMS proof against those two handles and checks that the supplied winner and price match the signed cleartexts.

| Data | Who can read it |
| --- | --- |
| Lot, seller, bond, reserve, deadline | Everyone |
| Bidder addresses, number of bids, replacement events | Everyone |
| An individual bid | That bidder only. The contract can compute on it but cannot read its plaintext. |
| Running best bid and bidder during tally | The contract, for computation only |
| Final winner and winning price | Everyone, after the final tally batch |
| Losing bids | Still only the bidders who made them |

This hides bid amounts, not participation. If there is one bidder and that bidder wins, the final price necessarily reveals their bid.

## Architecture

```mermaid
flowchart LR
    Seller[Seller] -->|Deploy one contract per lot| Auction
    Client[Bidder and Zama SDK] -->|Encrypted bid, input proof, fixed tBNB bond| Auction
    subgraph BSC[BNB Smart Chain testnet]
        Auction[HushBid.sol]
        ACL[Zama access control]
        Verifier[Zama KMS verifier]
    end
    Auction -->|Grant and check permissions| ACL
    Auction <-->|Compute comparisons on ciphertexts| Coprocessor[Zama coprocessors]
    Auction -->|Handle of a bidder's own bid| Client
    Client -->|Request own bid decryption| KMS[Zama key management]
    Relayer[Any caller after final tally] -->|Read result handles| Auction
    Relayer -->|Request public decryption| KMS
    KMS -->|Clear winner, price and proof| Relayer
    Relayer -->|settle| Auction
    Auction -->|Verify decryption proof| Verifier
    Auction -->|Withdrawals| Payouts[Seller and bidders]
    Web[Static browser demo] -.->|Simulates auction rules locally| Visitor[Visitor]
```

## Run the tests

Use Node.js 20 or later and Python 3 for the optional local web server.

```bash
npm ci
npm test
```

The eight tests in `test/hushbid.test.cjs` run on Hardhat's in-process network with the mock FHE implementation. They cover the winning bid and payouts, access to individual bids, ties, failure to meet the reserve, bids above the bond, replacement bids, deadlines and batched tallying.

To open the browser demo locally:

```bash
python3 -m http.server 8000 --directory web
```

Then visit http://localhost:8000. The page simulates the auction in the browser and displays sample bids encrypted with AES-GCM. A separate section reads the public state of the deployed auction from BSC testnet over a public RPC endpoint. The page does not connect to a wallet, send transactions or run FHE. The simulation still works if the RPC request fails. GitHub Pages publishes the contents of `web/` through `.github/workflows/pages.yml`.

## Deploy to BSC testnet

Create a dedicated testnet wallet if you do not already have `keys/deployer.json`:

```bash
mkdir -p keys
chmod 700 keys
node -e '
const fs = require("fs");
const { Wallet } = require("ethers");
const w = Wallet.createRandom();
fs.writeFileSync("keys/deployer.json", JSON.stringify({address: w.address, privateKey: w.privateKey}, null, 2), {mode: 0o600, flag: "wx"});
console.log(w.address);
'
```

The `keys/` directory is ignored by Git. Use this wallet for testnet only.

Send free BSC testnet tBNB to the public address using one of the options in [BNB Chain's faucet guide](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet). Then deploy:

```bash
npm run deploy:bsc-testnet
```

This runs `hardhat run scripts/deploy.cjs --network bscTestnet`. The network uses chain ID 97. On BSC testnet, the config loads only Hardhat's ethers plugin because the installed Zama Hardhat plugin does not support initializing that network. The deployed contract itself selects Zama's BSC contracts in its constructor. The deployment account becomes the seller, and each successful deployment creates a new auction. The script writes the contract address and transaction hash to `deployments/bscTestnet.json`. The BSC testnet config sends transactions at 0.1 gwei.

The current deployment is recorded in [deployments/bscTestnet.json](deployments/bscTestnet.json). It was deployed in block 151421867 using 3,350,672 gas, which cost 0.0003350672 tBNB. The auction uses the default parameters. The deployer and seller is [0x0C668A1d6200D916C470290C3F87Ab56dAaD3fF6](https://testnet.bscscan.com/address/0x0C668A1d6200D916C470290C3F87Ab56dAaD3fF6). Bidding ends on January 6, 2027 at 03:31:44 UTC.

The defaults are a 0.05 tBNB bond, a 0.005 tBNB reserve, seven days of bidding and 32 bidders. Override them with environment variables:

```bash
LOT="Signed test pressing, 1 of 20" BOND=0.05 RESERVE=0.005 \
BIDDING_SECONDS=3600 MAX_BIDDERS=16 npm run deploy:bsc-testnet
```

Set `RPC_URL` to use another BSC testnet RPC endpoint. The script refuses to deploy to any chain other than 97.

To interact with the deployed auction, use the ABI in `artifacts/contracts/HushBid.sol/HushBid.json` and the [Zama SDK](https://docs.zama.ai/protocol). For final settlement, decrypt the two handles returned by `encryptedResult()`, in order: winner first, then price. Pass the resulting ABI-encoded cleartexts and decryption proof to `settle`. The helper functions at the top of the test file show the same sequence on the local mock network.

## Limits before mainnet

The current contract holds native tBNB and pays out native tBNB. It does not integrate confidential stablecoins. Bids and bonds are 64-bit integers counted in wei, which limits the bond to less than 18.45 BNB. Delivering the lot is left to the seller after payment.

HushBid has not been audited. Before using real funds, it needs an audit and a decision on whether to add a factory, confidential token payments and a fallback for wallets that cannot receive refunds.

## Files

- `contracts/HushBid.sol`: auction contract
- `test/hushbid.test.cjs`: Hardhat tests
- `scripts/deploy.cjs`: BSC testnet deployment
- `web/index.html`: browser demo and read-only testnet status
- `deployments/bscTestnet.json`: current BSC testnet deployment

Built by type33dev for the [BNB Privacy Hackathon](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon), Zama Confidential Onchain Finance track. See [SUBMISSION.md](SUBMISSION.md).
