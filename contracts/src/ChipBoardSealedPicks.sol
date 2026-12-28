// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title ChipBoardSealedPicks
/// @notice Records one commitment per Chip Board round, in round order, on a Monad Domain.
///         The game server seals a round's picks when the round locks, before its settle price
///         exists. The block this contract records is the proof that the picks were fixed then.
/// @dev Holds no funds and has no admin. Each seal folds into {head}, a hash chain over every
///      seal so far: publishing the picks later lets anyone rebuild the chain and compare.
///      A seal costs one storage word update and one event, because the domain's gas is paid
///      for on the L1 at a fixed price and a round is sealed every 20 seconds.
contract ChipBoardSealedPicks {
    /// @notice The only account that may seal: the game server's sealing key.
    address public immutable sealer;

    /// @notice Highest round sealed so far. Rounds are sealed in strictly increasing order, so
    ///         a round can never be sealed twice or replaced.
    uint64 public lastRound;
    /// @notice Number of rounds sealed.
    uint64 public sealedCount;
    /// @notice Hash chain over every seal: keccak256(abi.encode(previous head, round, picksRoot,
    ///         players, chips, block.number, block.timestamp)).
    bytes32 public head;

    /// @dev `by` is indexed because a domain's RPC serves an account only the logs that carry
    ///      its own address as a topic: without it the sealer could not read its own seals.
    event Sealed(
        uint64 indexed round,
        address indexed by,
        bytes32 picksRoot,
        uint32 players,
        uint64 chips,
        uint256 sealedAtBlock,
        uint256 sealedAtTime,
        bytes32 head
    );

    error ZeroAddress();
    error NotSealer();
    error EmptyRoot();
    error RoundNotAfterLast(uint64 round, uint64 lastRound);
    error RoundTooFarAhead(uint64 round, uint256 maxRound);

    /// @notice Seconds per round: round k opens at k * 20 s (UTC epoch).
    uint256 public constant ROUND_PERIOD = 20;
    /// @notice How many rounds ahead of block.timestamp / 20 a seal may be (1 hour). Covers
    ///         clock skew between the server and the chain.
    uint64 public constant MAX_SKEW = 180;

    constructor(address sealer_) {
        if (sealer_ == address(0)) revert ZeroAddress();
        sealer = sealer_;
    }

    /// @notice Seal one round's picks.
    /// @param round The round id (the server's 20-second round index).
    /// @param picksRoot Merkle root over the round's picks, one leaf per player.
    /// @param players Number of players with a pick in the round.
    /// @param chips Total chips placed in the round.
    function seal(uint64 round, bytes32 picksRoot, uint32 players, uint64 chips) external {
        if (msg.sender != sealer) revert NotSealer();
        if (picksRoot == bytes32(0)) revert EmptyRoot();
        if (round <= lastRound) revert RoundNotAfterLast(round, lastRound);
        // A far-future or mistyped round id would block every later round for good.
        uint256 maxRound = block.timestamp / ROUND_PERIOD + MAX_SKEW;
        if (round > maxRound) revert RoundTooFarAhead(round, maxRound);
        lastRound = round;
        unchecked {
            sealedCount++; // one per transaction: cannot reach 2^64
        }
        bytes32 next = keccak256(abi.encode(head, round, picksRoot, players, chips, block.number, block.timestamp));
        head = next;
        emit Sealed(round, msg.sender, picksRoot, players, chips, block.number, block.timestamp, next);
    }
}
