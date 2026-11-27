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
 *      When a season was created with KYC on, a claim also needs `verified[account]`, set by
 *      the attester (the identity-check webhook) — switched on only if the legal answer
 *      requires it. The KYC rule is fixed per season at creation, and a verification can
 *      never be revoked, so neither can be used to freeze winners out of a live season.
 *
 *      Trust model: the owner (admin Safe) and the results signer are trusted to publish the
 *      true leaderboard. Appointing a treasury, signer or attester takes ROLE_DELAY (48 h)
 *      and is announced on chain first, so a role swap can never land unseen. Removing the
 *      results signer is instant ({revokeResultsSigner}): it only takes power away, and it
 *      is the answer to a stolen signer key — revoke and veto in one Safe transaction, so the
 *      key never gets to republish. On KYC seasons the claim window is KYC_GRACE longer, so
 *      an identity-check outage does not cost winners their prizes; a KYC season does trust
 *      the attester to verify real winners.
 *
 *      The veto cap (MAX_VETOES) binds only roots published by the signer still in office: a
 *      root from a signer that has since been revoked or replaced can always be vetoed inside
 *      its dispute window, so a stolen key cannot win just because a season's vetoes are
 *      spent. While no signer is appointed nobody can publish, so the abandon timer does not
 *      run then, and a newly appointed signer always gets a full ABANDON_AFTER to publish.
 */
contract ChipBoardPrizeVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Season {
        uint64 endsAt;
        uint64 resultsAt; // 0 until a root is published
        uint64 lastVetoAt; // the abandon timer restarts from the latest veto
        uint32 claimWindow;
        bool exists;
        bool swept;
        uint8 vetoes;
        bool kyc; // kycRequired when the season was created; fixed for the season
        bytes32 root;
        uint256 funded;
        uint256 total; // sum of all prizes in the root
        uint256 claimed;
    }

    struct PendingRoles {
        address treasury;
        address resultsSigner;
        address attester;
        uint64 readyAt; // 0 = nothing pending
    }

    uint256 public constant DISPUTE_WINDOW = 24 hours;
    uint256 public constant MIN_CLAIM_WINDOW = 7 days;
    uint256 public constant MAX_CLAIM_WINDOW = 180 days;
    /// @notice A season without final results by this long after its end can be swept.
    uint256 public constant ABANDON_AFTER = 60 days;
    /// @notice Longest a season may run, so a mistyped end time cannot lock a pool forever.
    uint256 public constant MAX_SEASON_LENGTH = 366 days;
    /// @notice Delay between announcing a role change and applying it.
    uint256 public constant ROLE_DELAY = 48 hours;
    /// @notice A role change must be applied within this long after it becomes ready, or it
    ///         lapses and has to be announced again. Without it, a proposal announced months
    ///         earlier could be applied at a moment of the owner's choosing, with no fresh
    ///         notice (Ultrafuzz cb-004c).
    uint256 public constant ROLE_APPLY_WINDOW = 72 hours;
    /// @notice Extra claim time on KYC seasons, for winners waiting on the identity check.
    uint256 public constant KYC_GRACE = 90 days;
    /// @notice Vetoes allowed per season. Without a cap, repeated vetoes could run out the
    ///         abandon timer and send the pool to the treasury instead of the winners.
    uint8 public constant MAX_VETOES = 2;

    IERC20 public immutable token;
    address public treasury;
    address public resultsSigner;
    address public attester;
    /// @notice KYC rule for seasons created from now on (existing seasons keep theirs).
    bool public kycRequired;
    PendingRoles public pendingRoles;

    mapping(uint256 => Season) public seasons;
    mapping(uint256 => mapping(address => bool)) public claimed;
    mapping(address => bool) public verified;
    /// @notice Sum of every season's funded-but-not-yet-paid-or-swept pool.
    uint256 public totalLocked;
    /// @notice The signer that published each season's live root (zero when none is live).
    mapping(uint256 => address) public publisherOf;
    /// @notice When the current results signer took office; the abandon timer runs from here at the earliest.
    uint64 public signerSince;

    event SeasonCreated(uint256 indexed seasonId, uint64 endsAt, uint64 claimWindow, bool kyc);
    event SeasonFunded(uint256 indexed seasonId, address indexed from, uint256 amount, uint256 funded);
    event ResultsPublished(uint256 indexed seasonId, bytes32 root, uint256 total, uint256 claimsOpenAt);
    event ResultsVetoed(uint256 indexed seasonId, bytes32 root);
    event PrizeClaimed(uint256 indexed seasonId, address indexed account, uint256 amount);
    event Swept(uint256 indexed seasonId, uint256 amount);
    event Verified(address indexed account, bool ok);
    event RolesSet(address treasury, address resultsSigner, address attester);
    event RolesProposed(address treasury, address resultsSigner, address attester, uint256 readyAt);
    event RolesCancelled();
    event ResultsSignerRevoked(address signer);
    event TokenRecovered(address indexed token, address indexed to, uint256 amount);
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
    error OverClaimed(uint256 claimed, uint256 total);
    error NotReady();
    error NothingPending();
    error RolesExpired();
    error AttesterRequired();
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
        signerSince = uint64(block.timestamp);
        emit RolesSet(treasury_, resultsSigner_, attester_);
    }

    // ---------------------------------------------------------------- seasons

    function createSeason(uint256 seasonId, uint64 endsAt, uint64 claimWindow) external onlyOwner {
        if (seasons[seasonId].exists) revert SeasonExists();
        if (endsAt <= block.timestamp || endsAt > block.timestamp + MAX_SEASON_LENGTH) revert BadSeason();
        if (claimWindow < MIN_CLAIM_WINDOW || claimWindow > MAX_CLAIM_WINDOW) revert BadSeason();
        seasons[seasonId] = Season({
            endsAt: endsAt,
            resultsAt: 0,
            lastVetoAt: 0,
            claimWindow: uint32(claimWindow),
            exists: true,
            swept: false,
            vetoes: 0,
            kyc: kycRequired,
            root: bytes32(0),
            funded: 0,
            total: 0,
            claimed: 0
        });
        emit SeasonCreated(seasonId, endsAt, claimWindow, kycRequired);
    }

    /// @notice Add to a season's prize pool. Anyone may fund (the treasury, a sponsor).
    ///         Refused once the season is sweepable as abandoned, so a deposit can never go
    ///         straight to the treasury.
    function fund(uint256 seasonId, uint256 amount) external nonReentrant {
        Season storage s = seasons[seasonId];
        if (!s.exists || s.resultsAt != 0 || s.swept || _abandoned(s)) revert BadSeason();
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
        publisherOf[seasonId] = msg.sender;
        emit ResultsPublished(seasonId, root, total, block.timestamp + DISPUTE_WINDOW);
    }

    /// @notice Withdraw a wrong root during the dispute window so the signer can republish.
    ///         The veto cap applies only to a root from the signer still in office; a root from
    ///         a revoked or replaced signer can always be vetoed (a stolen key).
    function vetoResults(uint256 seasonId) external onlyOwner {
        Season storage s = seasons[seasonId];
        if (s.resultsAt == 0) revert NoResults();
        if (block.timestamp >= s.resultsAt + DISPUTE_WINDOW) revert ResultsFinal();
        if (s.vetoes >= MAX_VETOES && publisherOf[seasonId] == resultsSigner) revert ResultsFinal();
        if (s.vetoes < type(uint8).max) s.vetoes++;
        delete publisherOf[seasonId];
        s.lastVetoAt = uint64(block.timestamp);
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
        if (block.timestamp > opens + _window(s) || s.swept) revert ClaimsClosed();
        if (claimed[seasonId][account]) revert AlreadyClaimed();
        if (s.kyc && !verified[account]) revert NotVerified();

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(seasonId, account, amount))));
        if (!MerkleProof.verifyCalldata(proof, s.root, leaf)) revert BadProof();

        claimed[seasonId][account] = true;
        s.claimed += amount;
        if (s.claimed > s.total) revert OverClaimed(s.claimed, s.total); // a root can never pay more than it declared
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
            && block.timestamp > uint256(s.resultsAt) + DISPUTE_WINDOW + _window(s);
        if (!closed && !_abandoned(s)) revert NotSweepable();
        s.swept = true;
        uint256 left = s.funded - s.claimed;
        totalLocked -= left;
        if (left > 0) token.safeTransfer(treasury, left);
        emit Swept(seasonId, left);
    }

    function _window(Season storage s) internal view returns (uint256) {
        return s.kyc ? uint256(s.claimWindow) + KYC_GRACE : s.claimWindow;
    }

    /// @dev No final results, a signer is in office, and ABANDON_AFTER has passed since the
    ///      latest of: the season's end, its latest veto, and the current signer taking office.
    ///      A veto or a new signer therefore always leaves a full ABANDON_AFTER to publish
    ///      before the pool can go to the treasury, and a revoked signer's vacancy never
    ///      counts against the winners.
    function _abandoned(Season storage s) internal view returns (bool) {
        if (s.resultsAt != 0 || resultsSigner == address(0)) return false;
        uint256 from = s.lastVetoAt > s.endsAt ? s.lastVetoAt : s.endsAt;
        if (signerSince > from) from = signerSince;
        return block.timestamp > from + ABANDON_AFTER;
    }

    // ------------------------------------------------------------- identity

    /// @notice Mark `account` as identity-checked. One-way: a verification cannot be revoked,
    ///         so the attester can never freeze a winner out of a claim.
    function setVerified(address account) external {
        if (msg.sender != attester) revert NotAttester();
        if (account == address(0)) revert ZeroAddress();
        verified[account] = true;
        emit Verified(account, true);
    }

    // ------------------------------------------------------------------ admin

    /// @notice Announce new roles; they apply ROLE_DELAY later via `applyRoles`. Once an
    ///         attester is set it can be replaced but never removed.
    function proposeRoles(address treasury_, address resultsSigner_, address attester_) external onlyOwner {
        if (treasury_ == address(0) || resultsSigner_ == address(0)) revert ZeroAddress();
        if (attester_ == address(0) && (attester != address(0) || kycRequired)) revert AttesterRequired();
        uint64 readyAt = uint64(block.timestamp + ROLE_DELAY);
        pendingRoles = PendingRoles(treasury_, resultsSigner_, attester_, readyAt);
        emit RolesProposed(treasury_, resultsSigner_, attester_, readyAt);
    }

    /// @notice Remove the results signer at once (a stolen key). Nobody can publish until a
    ///         new signer is appointed through proposeRoles/applyRoles. Also drops any pending
    ///         role change that would re-appoint the revoked key.
    function revokeResultsSigner() external onlyOwner {
        address old = resultsSigner;
        resultsSigner = address(0);
        if (pendingRoles.readyAt != 0 && pendingRoles.resultsSigner == old) {
            delete pendingRoles;
            emit RolesCancelled();
        }
        emit ResultsSignerRevoked(old);
    }

    function cancelRoles() external onlyOwner {
        if (pendingRoles.readyAt == 0) revert NothingPending();
        delete pendingRoles;
        emit RolesCancelled();
    }

    function applyRoles() external onlyOwner {
        PendingRoles memory p = pendingRoles;
        if (p.readyAt == 0) revert NothingPending();
        if (block.timestamp < p.readyAt) revert NotReady();
        if (block.timestamp > uint256(p.readyAt) + ROLE_APPLY_WINDOW) revert RolesExpired();
        if (p.attester == address(0) && (attester != address(0) || kycRequired)) revert AttesterRequired();
        delete pendingRoles;
        treasury = p.treasury;
        if (p.resultsSigner != resultsSigner) signerSince = uint64(block.timestamp);
        resultsSigner = p.resultsSigner;
        attester = p.attester;
        emit RolesSet(p.treasury, p.resultsSigner, p.attester);
    }

    /// @notice KYC rule for seasons created after this call; live seasons keep their own.
    function setKycRequired(bool required) external onlyOwner {
        if (required && attester == address(0)) revert AttesterRequired();
        kycRequired = required;
        emit KycRequiredSet(required);
    }

    /// @notice Recover tokens sent here by mistake. Can never touch a prize pool: whatever
    ///         token is moved, the vault must still hold every locked prize afterwards.
    function recoverToken(address token_, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (token_ == address(token)) {
            uint256 bal = token.balanceOf(address(this));
            if (bal < totalLocked || amount > bal - totalLocked) revert WouldTakeLockedFunds();
        }
        IERC20(token_).safeTransfer(to, amount);
        if (token.balanceOf(address(this)) < totalLocked) revert WouldTakeLockedFunds();
        emit TokenRecovered(token_, to, amount);
    }

    /// @dev A new owner starts with no role change pending: one announced by the previous
    ///      owner must not be applied by the next without fresh notice.
    function _transferOwnership(address newOwner) internal override {
        if (pendingRoles.readyAt != 0) {
            delete pendingRoles;
            emit RolesCancelled();
        }
        super._transferOwnership(newOwner);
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
        return s.resultsAt == 0 ? 0 : uint256(s.resultsAt) + DISPUTE_WINDOW + _window(s);
    }
}
