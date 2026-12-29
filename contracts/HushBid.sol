// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, eaddress, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title HushBid
/// @notice Sealed-bid (first-price) auction for one lot. Bids are encrypted with Zama FHE,
///         the contract compares them while they stay encrypted, and only the winner and the
///         winning price are ever decrypted, after bidding closes.
///
/// Every bidder locks the same public bond. The bond caps the bid, so a winner can always pay
/// the price out of it. Losing bidders take their bond back; the winner gets bond minus price.
contract HushBid is ZamaBscConfig {
    enum Phase { Bidding, Closed, Settled, Cancelled }

    address public immutable seller;
    string public lot;
    uint64 public immutable bond;
    uint64 public immutable reservePrice;
    uint64 public immutable biddingEnds;
    uint32 public immutable maxBidders;

    Phase public phase;
    address[] public bidders;
    mapping(address => euint64) private bids;
    mapping(address => bool) public hasBid;
    mapping(address => bool) public refunded;

    euint64 private bestBid;
    eaddress private bestBidder;
    uint32 public tallied;

    address public winner;
    uint64 public winningPrice;
    bool public sellerPaid;

    event BidPlaced(address indexed bidder, bool replaced);
    event BiddingClosed(uint32 bidCount);
    event Tallied(uint32 upTo, uint32 total);
    event Settled(address indexed winner, uint64 price);
    event Cancelled();
    event Refunded(address indexed bidder, uint256 amount);
    event SellerPaid(uint256 amount);

    error NotSeller();
    error WrongPhase();
    error BiddingOver();
    error BiddingNotOver();
    error WrongBond();
    error AlreadyBid();
    error TooManyBidders();
    error NothingToRefund();
    error NotTallied();
    error TransferFailed();

    constructor(
        string memory lot_,
        uint64 bond_,
        uint64 reservePrice_,
        uint64 biddingSeconds,
        uint32 maxBidders_
    ) {
        require(bond_ > 0, "bond");
        require(reservePrice_ <= bond_, "reserve above bond");
        require(biddingSeconds >= 60, "too short");
        require(maxBidders_ > 0 && maxBidders_ <= 64, "max bidders");
        seller = msg.sender;
        lot = lot_;
        bond = bond_;
        reservePrice = reservePrice_;
        biddingEnds = uint64(block.timestamp) + biddingSeconds;
        maxBidders = maxBidders_;
    }

    /// @notice Place or replace your encrypted bid. Send exactly the bond.
    function bid(externalEuint64 encBid, bytes calldata inputProof) external payable {
        if (phase != Phase.Bidding) revert WrongPhase();
        if (block.timestamp >= biddingEnds) revert BiddingOver();
        bool replaced = hasBid[msg.sender];
        // The bond is locked once, with the first bid. Replacing a bid is free.
        if (msg.value != (replaced ? 0 : bond)) revert WrongBond();
        if (!replaced) {
            if (bidders.length >= maxBidders) revert TooManyBidders();
            bidders.push(msg.sender);
            hasBid[msg.sender] = true;
        }

        euint64 b = FHE.fromExternal(encBid, inputProof);
        // A bid above the bond counts as zero instead of reverting, so the revert
        // itself cannot leak that the bid was too high.
        b = FHE.select(FHE.le(b, bond), b, FHE.asEuint64(0));
        bids[msg.sender] = b;
        FHE.allowThis(b);
        FHE.allow(b, msg.sender);

        emit BidPlaced(msg.sender, replaced);
    }

    /// @notice Stop bidding. Allowed after the deadline, or earlier if every slot is taken.
    function closeBidding() external {
        if (phase != Phase.Bidding) revert WrongPhase();
        if (block.timestamp < biddingEnds && bidders.length < maxBidders) revert BiddingNotOver();
        phase = Phase.Closed;

        bestBid = FHE.asEuint64(reservePrice > 0 ? reservePrice - 1 : 0);
        bestBidder = FHE.asEaddress(address(0));
        FHE.allowThis(bestBid);
        FHE.allowThis(bestBidder);
        emit BiddingClosed(uint32(bidders.length));
    }

    /// @notice Compare the next batch of bids with the current best. Anyone can call.
    ///         Batches keep each transaction under the FHE compute limits.
    function tally(uint32 batch) external {
        if (phase != Phase.Closed) revert WrongPhase();
        uint32 total = uint32(bidders.length);
        if (tallied >= total) revert NotTallied();
        uint32 end = tallied + batch;
        if (end > total) end = total;

        euint64 best = bestBid;
        eaddress who = bestBidder;
        for (uint32 i = tallied; i < end; i++) {
            address bidder = bidders[i];
            ebool higher = FHE.gt(bids[bidder], best);
            best = FHE.select(higher, bids[bidder], best);
            who = FHE.select(higher, FHE.asEaddress(bidder), who);
        }
        bestBid = best;
        bestBidder = who;
        FHE.allowThis(bestBid);
        FHE.allowThis(bestBidder);
        tallied = end;

        if (end == total) {
            FHE.makePubliclyDecryptable(bestBid);
            FHE.makePubliclyDecryptable(bestBidder);
        }
        emit Tallied(end, total);
    }

    /// @notice Publish the decrypted winner and price together with the KMS proof.
    function settle(
        address winner_,
        uint64 price_,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        if (phase != Phase.Closed) revert WrongPhase();
        if (tallied < bidders.length) revert NotTallied();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(bestBidder);
        handles[1] = FHE.toBytes32(bestBid);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        (address w, uint64 p) = abi.decode(abiEncodedCleartexts, (address, uint64));
        require(w == winner_ && p == price_, "cleartext mismatch");

        if (winner_ == address(0)) {
            phase = Phase.Cancelled;
            emit Cancelled();
            return;
        }
        winner = winner_;
        winningPrice = price_;
        phase = Phase.Settled;
        emit Settled(winner_, price_);
    }

    /// @notice Cancel while bidding is open and nobody has bid yet.
    function cancel() external {
        if (msg.sender != seller) revert NotSeller();
        if (phase != Phase.Bidding || bidders.length != 0) revert WrongPhase();
        phase = Phase.Cancelled;
        emit Cancelled();
    }

    /// @notice Take back the bond (losers, or everyone if cancelled) or bond minus price (winner).
    function refund() external {
        uint256 amount;
        if (phase == Phase.Cancelled) {
            if (!hasBid[msg.sender] || refunded[msg.sender]) revert NothingToRefund();
            amount = bond;
        } else if (phase == Phase.Settled) {
            if (!hasBid[msg.sender] || refunded[msg.sender]) revert NothingToRefund();
            amount = msg.sender == winner ? bond - winningPrice : bond;
        } else {
            revert WrongPhase();
        }
        refunded[msg.sender] = true;
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Refunded(msg.sender, amount);
    }

    /// @notice Seller collects the winning price.
    function sellerWithdraw() external {
        if (msg.sender != seller) revert NotSeller();
        if (phase != Phase.Settled || sellerPaid) revert WrongPhase();
        sellerPaid = true;
        (bool ok, ) = seller.call{value: winningPrice}("");
        if (!ok) revert TransferFailed();
        emit SellerPaid(winningPrice);
    }

    /// @notice Your own encrypted bid. Only you can decrypt it.
    function myBid() external view returns (euint64) {
        return bids[msg.sender];
    }

    function encryptedResult() external view returns (eaddress, euint64) {
        return (bestBidder, bestBid);
    }

    function bidderCount() external view returns (uint256) {
        return bidders.length;
    }

    function allBidders() external view returns (address[] memory) {
        return bidders;
    }
}
