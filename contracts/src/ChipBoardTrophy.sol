// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "@openzeppelin/contracts/utils/Base64.sol";
import "@openzeppelin/contracts/utils/Strings.sol";

/**
 * @title ChipBoardTrophy
 * @notice Soulbound Chip Board season trophies and player badges. Minted to the player by
 *         the platform (which pays the gas) from the season's published awards list; they can
 *         never be transferred or sold. Artwork is drawn on chain.
 * @author EmpowerTours
 *
 * @dev Deliberately separate from ChipBoardPrizeVault: a mint can never block a prize payout
 *      and a payout can never block a mint (the NadArena finding where coupling the two let
 *      the trophy owner freeze payouts).
 *
 *      Awards per season are a Merkle root over (seasonId, account, kind, rank), leaves
 *      double-hashed as in OpenZeppelin's standard tree. kind: 0 total score, 1 accuracy,
 *      2 best round, 3 weekly (rank = week number), 4 season player badge (rank = 0).
 */
contract ChipBoardTrophy is ERC721, Ownable2Step {
    using Strings for uint256;

    struct Trophy {
        uint32 seasonId;
        uint8 kind;
        uint8 rank;
    }

    uint8 public constant KIND_SCORE = 0;
    uint8 public constant KIND_ACCURACY = 1;
    uint8 public constant KIND_BEST_ROUND = 2;
    uint8 public constant KIND_WEEKLY = 3;
    uint8 public constant KIND_PLAYER = 4;

    address public awardsSigner;
    uint256 public totalMinted;
    mapping(uint256 => bytes32) public awardsRoot; // seasonId => root
    mapping(uint256 => Trophy) public trophyOf; // tokenId => trophy
    /// @dev seasonId => account => kind => minted. One of each kind per season per player.
    /// @dev seasonId => account => award slot (see `_slot`) => minted
    mapping(uint256 => mapping(address => mapping(uint16 => bool))) internal _minted;

    event AwardsPublished(uint256 indexed seasonId, bytes32 root);
    event TrophyMinted(uint256 indexed tokenId, address indexed to, uint256 indexed seasonId, uint8 kind, uint8 rank);
    event AwardsSignerSet(address signer);

    error NotSigner();
    error ZeroAddress();
    error NoAwards();
    error BadSeason();
    error AlreadyMinted();
    error BadProof();
    error BadKind();
    error Soulbound();
    error CannotRenounce();

    constructor(address owner_, address awardsSigner_) ERC721("Chip Board Trophy", "CHIPTROPHY") Ownable(owner_) {
        if (awardsSigner_ == address(0)) revert ZeroAddress();
        awardsSigner = awardsSigner_;
        emit AwardsSignerSet(awardsSigner_);
    }

    /// @notice Publish (or correct) a season's awards list. Trophies carry no money, so a
    ///         corrected list simply replaces the old one; trophies already minted stay.
    function publishAwards(uint256 seasonId, bytes32 root) external {
        if (msg.sender != awardsSigner) revert NotSigner();
        if (root == bytes32(0)) revert NoAwards();
        if (seasonId > type(uint32).max) revert BadSeason();
        awardsRoot[seasonId] = root;
        emit AwardsPublished(seasonId, root);
    }

    /// @notice Mint `account`'s trophy. Anyone may call (the platform does); it goes only to
    ///         `account`.
    function mintFor(uint256 seasonId, address account, uint8 kind, uint8 rank, bytes32[] calldata proof)
        external
        returns (uint256 tokenId)
    {
        if (kind > KIND_PLAYER) revert BadKind();
        bytes32 root = awardsRoot[seasonId];
        if (root == bytes32(0)) revert NoAwards();
        uint16 slot = _slot(kind, rank);
        if (_minted[seasonId][account][slot]) revert AlreadyMinted();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(seasonId, account, kind, rank))));
        if (!MerkleProof.verifyCalldata(proof, root, leaf)) revert BadProof();

        _minted[seasonId][account][slot] = true;
        tokenId = ++totalMinted;
        trophyOf[tokenId] = Trophy(uint32(seasonId), kind, rank);
        _mint(account, tokenId);
        emit TrophyMinted(tokenId, account, seasonId, kind, rank);
    }

    /// @notice Whether `account`'s award (kind, rank) for the season is already minted. Every
    ///         kind is one per season except weekly, which is one per week (rank = week).
    function minted(uint256 seasonId, address account, uint8 kind, uint8 rank) external view returns (bool) {
        return _minted[seasonId][account][_slot(kind, rank)];
    }

    function _slot(uint8 kind, uint8 rank) internal pure returns (uint16) {
        return kind == KIND_WEEKLY ? uint16(0x100) | rank : uint16(kind);
    }

    // ------------------------------------------------------------- soulbound

    /// @dev Mints only. Every transfer, including by an approved operator, reverts.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (_ownerOf(tokenId) != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    function approve(address, uint256) public pure override {
        revert Soulbound();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }

    // ------------------------------------------------------------------ admin

    function setAwardsSigner(address s) external onlyOwner {
        if (s == address(0)) revert ZeroAddress();
        awardsSigner = s;
        emit AwardsSignerSet(s);
    }

    function renounceOwnership() public view override onlyOwner {
        revert CannotRenounce();
    }

    // -------------------------------------------------------------- metadata

    function _kindName(uint8 kind) internal pure returns (string memory) {
        if (kind == KIND_SCORE) return "Best total score";
        if (kind == KIND_ACCURACY) return "Most accurate";
        if (kind == KIND_BEST_ROUND) return "Best single round";
        if (kind == KIND_WEEKLY) return "Weekly top score";
        return "Season player";
    }

    function _place(Trophy memory t) internal pure returns (string memory) {
        if (t.kind == KIND_PLAYER) return "Played the season";
        if (t.kind == KIND_WEEKLY) return string.concat("Week ", uint256(t.rank).toString());
        uint256 r = t.rank;
        uint256 teen = r % 100;
        string memory suffix = (teen >= 11 && teen <= 13)
            ? "th"
            : r % 10 == 1 ? "st" : r % 10 == 2 ? "nd" : r % 10 == 3 ? "rd" : "th";
        return string.concat(r.toString(), suffix);
    }

    function _medal(Trophy memory t) internal pure returns (string memory) {
        if (t.kind == KIND_PLAYER) return "#3ee6a8";
        if (t.kind == KIND_WEEKLY || t.rank == 1) return "#ff9f1c";
        if (t.rank == 2) return "#c9c4d6";
        return "#cd7f4a";
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        Trophy memory t = trophyOf[tokenId];
        string memory season = uint256(t.seasonId).toString();
        string memory kind = _kindName(t.kind);
        string memory place = _place(t);
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">',
            '<rect width="400" height="400" fill="#120a2a"/>',
            '<circle cx="200" cy="165" r="86" fill="none" stroke="', _medal(t), '" stroke-width="10"/>',
            '<text x="200" y="182" font-family="sans-serif" font-size="44" font-weight="800" fill="', _medal(t),
            '" text-anchor="middle">', t.kind == KIND_PLAYER ? string.concat("S", season) : place, "</text>",
            '<text x="200" y="300" font-family="sans-serif" font-size="24" font-weight="700" fill="#f6efe4" text-anchor="middle">',
            kind, "</text>",
            '<text x="200" y="336" font-family="monospace" font-size="16" fill="#b3a7c9" text-anchor="middle">CHIP BOARD - SEASON ',
            season, "</text></svg>"
        );
        string memory json = string.concat(
            '{"name":"Chip Board S', season, " - ", kind, " - ", place,
            '","description":"Soulbound Chip Board trophy. Earned, not bought; cannot be transferred.",',
            '"attributes":[{"trait_type":"Season","value":', season,
            '},{"trait_type":"Award","value":"', kind, '"},{"trait_type":"Place","value":"', place, '"}],',
            '"image":"data:image/svg+xml;base64,', Base64.encode(bytes(svg)), '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }
}
