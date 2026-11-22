// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title ChipBoardPrizeVault
 * @notice Holds a Chip Board tournament season's prize pool and pays winners. Play happens off
 *         chain with play chips; only prizes touch the chain.
 * @author EmpowerTours
 *
 * @dev Flow per season:
 *      1. owner creates the season (end time, claim window); anyone funds it.
 *      2. After the season ends, the results signer publishes a Merkle root of
 *         (seasonId, account, amount) over the public final leaderboard, plus the total.
 *      3. During DISPUTE_WINDOW the owner may veto a wrong root (the signer republishes).
 *         Nothing moves money in this window.
 *      4. Then anyone may call `claimFor(account, amount, proof)`; the prize goes ONLY to
 *         `account`. The platform calls it and pays the gas, so a winner signs nothing.
 *      5. After the claim deadline, whatever is unclaimed goes to the treasury.
 *
 *      Nobody can take a funded pool back mid-season: no owner withdrawal of prize funds
 *      exists. The only exits are winners' claims and the post-deadline sweep to the
 *      treasury; a season that never gets final results can be swept after ABANDON_AFTER.
 *
 *      When `kycRequired` is on, a claim also needs `verified[account]`, set by the attester
 *      (the identity-check webhook) — switched on only if the legal answer requires it.
 */
contract ChipBoardPrizeVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Season {
        uint64 endsAt;
        uint64 resultsAt; // 0 until a root is published
        uint64 claimWindow;
        bool exists;
        bytes32 root;
        uint256 funded;
        uint256 total; // sum of all prizes in the root
        uint256 claimed;
        bool swept;
        uint8 vetoes;
    }

    uint256 public constant DISPUTE_WINDOW = 24 hours;
    uint256 public constant MIN_CLAIM_WINDOW = 7 days;
    uint256 public constant MAX_CLAIM_WINDOW = 180 days;
    /// @notice A season without final results by this long after its end can be swept.
    uint256 public constant ABANDON_AFTER = 60 days;
    /// @notice Vetoes allowed per season. Without a cap, repeated vetoes could run out the
    ///         abandon timer and send the pool to the treasury instead of the winners.
    uint8 public constant MAX_VETOES = 2;

    IERC20 public immutable token;
    address public treasury;
    address public resultsSigner;
    address public attester;
    bool public kycRequired;

    mapping(uint256 => Season) public seasons;
    mapping(uint256 => mapping(address => bool)) public claimed;
    mapping(address => bool) public verified;
    /// @notice Sum of every season's funded-but-not-yet-paid-or-swept pool.
    uint256 public totalLocked;

    event SeasonCreated(uint256 indexed seasonId, uint64 endsAt, uint64 claimWindow);
    event SeasonFunded(uint256 indexed seasonId, address indexed from, uint256 amount, uint256 funded);
    event ResultsPublished(uint256 indexed seasonId, bytes32 root, uint256 total, uint256 claimsOpenAt);
    event ResultsVetoed(uint256 indexed seasonId, bytes32 root);
    event PrizeClaimed(uint256 indexed seasonId, address indexed account, uint256 amount);
    event Swept(uint256 indexed seasonId, uint256 amount);
    event Verified(address indexed account, bool ok);
    event RolesSet(address treasury, address resultsSigner, address attester);
    event KycRequiredSet(bool required);

    error ZeroAddress();
    error BadSeason();
    error SeasonExists();
    error NotSigner();
    error NotAttester();
    error SeasonNotEnded();
    error ResultsFinal();
    error NoResults();
    error OverFunded(uint256 total, uint256 funded);
    error ClaimsNotOpen();
    error ClaimsClosed();
    error AlreadyClaimed();
    error BadProof();
    error NotVerified();
    error NotSweepable();
    error WouldTakeLockedFunds();
    error CannotRenounce();

    constructor(address token_, address owner_, address treasury_, address resultsSigner_, address attester_)
        Ownable(owner_)
    {
        if (token_ == address(0) || treasury_ == address(0) || resultsSigner_ == address(0)) revert ZeroAddress();
        token = IERC20(token_);
        treasury = treasury_;
        resultsSigner = resultsSigner_;
        attester = attester_;
        emit RolesSet(treasury_, resultsSigner_, attester_);
    }

    // ---------------------------------------------------------------- seasons

    function createSeason(uint256 seasonId, uint64 endsAt, uint64 claimWindow) external onlyOwner {
        if (seasons[seasonId].exists) revert SeasonExists();
        if (endsAt <= block.timestamp) revert BadSeason();
        if (claimWindow < MIN_CLAIM_WINDOW || claimWindow > MAX_CLAIM_WINDOW) revert BadSeason();
        seasons[seasonId] = Season(endsAt, 0, claimWindow, true, bytes32(0), 0, 0, 0, false, 0);
        emit SeasonCreated(seasonId, endsAt, claimWindow);
    }

    /// @notice Add to a season's prize pool. Anyone may fund (the treasury, a sponsor).
    function fund(uint256 seasonId, uint256 amount) external nonReentrant {
        Season storage s = seasons[seasonId];
        if (!s.exists || s.resultsAt != 0 || s.swept) revert BadSeason();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = token.balanceOf(address(this)) - before;
        s.funded += got;
        totalLocked += got;
        emit SeasonFunded(seasonId, msg.sender, got, s.funded);
    }

    // ---------------------------------------------------------------- results

    /**
     * @notice Publish the final prize list as a Merkle root. Allowed once the season has
     *         ended, and again only while the dispute window is open (after a veto).
     * @dev Leaves are `keccak256(bytes.concat(keccak256(abi.encode(seasonId, account, amount))))`
     *      — OpenZeppelin's standard double-hashed leaf.
     */
    function publishResults(uint256 seasonId, bytes32 root, uint256 total) external {
        if (msg.sender != resultsSigner) revert NotSigner();
        Season storage s = seasons[seasonId];
        if (!s.exists || s.swept) revert BadSeason();
        if (block.timestamp < s.endsAt) revert SeasonNotEnded();
        if (s.resultsAt != 0) revert ResultsFinal(); // veto first
        if (root == bytes32(0)) revert NoResults();
        if (total > s.funded) revert OverFunded(total, s.funded);
        s.root = root;
        s.total = total;
        s.resultsAt = uint64(block.timestamp);
        emit ResultsPublished(seasonId, root, total, block.timestamp + DISPUTE_WINDOW);
    }

    /// @notice Withdraw a wrong root during the dispute window so the signer can republish.
    function vetoResults(uint256 seasonId) external onlyOwner {
        Season storage s = seasons[seasonId];
        if (s.resultsAt == 0) revert NoResults();
        if (block.timestamp >= s.resultsAt + DISPUTE_WINDOW) revert ResultsFinal();
        if (s.vetoes >= MAX_VETOES) revert ResultsFinal();
        s.vetoes++;
        emit ResultsVetoed(seasonId, s.root);
        s.root = bytes32(0);
        s.total = 0;
        s.resultsAt = 0;
    }

    // ----------------------------------------------------------------- claims

    /// @notice Pay `account` its prize. Anyone may call (the platform does, paying gas); the
    ///         tokens go only to `account`.
    function claimFor(uint256 seasonId, address account, uint256 amount, bytes32[] calldata proof)
        external
        nonReentrant
    {
        Season storage s = seasons[seasonId];
        if (s.resultsAt == 0) revert NoResults();
        uint256 opens = uint256(s.resultsAt) + DISPUTE_WINDOW;
        if (block.timestamp < opens) revert ClaimsNotOpen();
        if (block.timestamp > opens + s.claimWindow || s.swept) revert ClaimsClosed();
        if (claimed[seasonId][account]) revert AlreadyClaimed();
        if (kycRequired && !verified[account]) revert NotVerified();

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(seasonId, account, amount))));
        if (!MerkleProof.verifyCalldata(proof, s.root, leaf)) revert BadProof();

        claimed[seasonId][account] = true;
        s.claimed += amount;
        if (s.claimed > s.total) revert OverFunded(s.claimed, s.total); // a root can never pay more than it declared
        totalLocked -= amount;
        token.safeTransfer(account, amount);
        emit PrizeClaimed(seasonId, account, amount);
    }

    /// @notice After the claim deadline (or ABANDON_AFTER with no final results), send what is
    ///         left of the pool to the treasury. Anyone may call.
    function sweep(uint256 seasonId) external nonReentrant {
        Season storage s = seasons[seasonId];
        if (!s.exists || s.swept) revert NotSweepable();
        bool closed = s.resultsAt != 0
            && block.timestamp > uint256(s.resultsAt) + DISPUTE_WINDOW + s.claimWindow;
        bool abandoned = s.resultsAt == 0 && block.timestamp > uint256(s.endsAt) + ABANDON_AFTER;
        if (!closed && !abandoned) revert NotSweepable();
        s.swept = true;
        uint256 left = s.funded - s.claimed;
        totalLocked -= left;
        if (left > 0) token.safeTransfer(treasury, left);
        emit Swept(seasonId, left);
    }

    // ------------------------------------------------------------- identity

    function setVerified(address account, bool ok) external {
        if (msg.sender != attester) revert NotAttester();
        verified[account] = ok;
        emit Verified(account, ok);
    }

    // ------------------------------------------------------------------ admin

    function setRoles(address treasury_, address resultsSigner_, address attester_) external onlyOwner {
        if (treasury_ == address(0) || resultsSigner_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        resultsSigner = resultsSigner_;
        attester = attester_;
        emit RolesSet(treasury_, resultsSigner_, attester_);
    }

    function setKycRequired(bool required) external onlyOwner {
        kycRequired = required;
        emit KycRequiredSet(required);
    }

    /// @notice Recover tokens sent here by mistake. Can never touch a prize pool.
    function recoverToken(address token_, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (token_ == address(token)) {
            uint256 bal = token.balanceOf(address(this));
            if (bal < totalLocked || amount > bal - totalLocked) revert WouldTakeLockedFunds();
        }
        IERC20(token_).safeTransfer(to, amount);
    }

    function renounceOwnership() public view override onlyOwner {
        revert CannotRenounce();
    }

    // ------------------------------------------------------------------ views

    function claimsOpenAt(uint256 seasonId) external view returns (uint256) {
        Season storage s = seasons[seasonId];
        return s.resultsAt == 0 ? 0 : uint256(s.resultsAt) + DISPUTE_WINDOW;
    }

    function claimDeadline(uint256 seasonId) external view returns (uint256) {
        Season storage s = seasons[seasonId];
        return s.resultsAt == 0 ? 0 : uint256(s.resultsAt) + DISPUTE_WINDOW + s.claimWindow;
    }
}
