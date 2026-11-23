// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import {ChipBoardTrophy} from "../src/ChipBoardTrophy.sol";

contract TrophyHarness is ChipBoardTrophy {
    constructor(address o, address s) ChipBoardTrophy(o, s) {}

    function place(uint8 kind, uint8 rank) external pure returns (string memory) {
        return _place(Trophy(1, kind, rank));
    }
}

contract TrophyTest is Test {
    ChipBoardTrophy t;
    address owner = makeAddr("adminSafe");
    address signer = makeAddr("awardsSigner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    bytes32 la;
    bytes32 lb;

    function _leaf(uint256 s, address a, uint8 k, uint8 r) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(s, a, k, r))));
    }

    function setUp() public {
        t = new ChipBoardTrophy(owner, signer);
        la = _leaf(1, alice, 0, 1); // alice: 1st, best total score
        lb = _leaf(1, bob, 4, 0); // bob: season player badge
        bytes32 root = la < lb ? keccak256(abi.encodePacked(la, lb)) : keccak256(abi.encodePacked(lb, la));
        vm.prank(signer);
        t.publishAwards(1, root);
    }

    function _p(bytes32 sib) internal pure returns (bytes32[] memory p) {
        p = new bytes32[](1);
        p[0] = sib;
    }

    function test_MintToWinnerAnyoneCanSubmit() public {
        vm.prank(makeAddr("platformRelayer"));
        uint256 id = t.mintFor(1, alice, 0, 1, _p(lb));
        assertEq(t.ownerOf(id), alice);
        uint256 id2 = t.mintFor(1, bob, 4, 0, _p(la));
        assertEq(t.ownerOf(id2), bob);
        vm.expectRevert(ChipBoardTrophy.AlreadyMinted.selector);
        t.mintFor(1, alice, 0, 1, _p(lb));
    }

    function test_WrongAwardRejected() public {
        vm.expectRevert(ChipBoardTrophy.BadProof.selector);
        t.mintFor(1, alice, 0, 2, _p(lb)); // claims 2nd... wrong data
        vm.expectRevert(ChipBoardTrophy.BadProof.selector);
        t.mintFor(1, makeAddr("eve"), 0, 1, _p(lb));
        vm.expectRevert(ChipBoardTrophy.NoAwards.selector);
        t.mintFor(2, alice, 0, 1, _p(lb));
    }

    function test_Soulbound() public {
        uint256 id = t.mintFor(1, alice, 0, 1, _p(lb));
        vm.startPrank(alice);
        vm.expectRevert(ChipBoardTrophy.Soulbound.selector);
        t.transferFrom(alice, bob, id);
        vm.expectRevert(ChipBoardTrophy.Soulbound.selector);
        t.safeTransferFrom(alice, bob, id);
        vm.expectRevert(ChipBoardTrophy.Soulbound.selector);
        t.approve(bob, id);
        vm.expectRevert(ChipBoardTrophy.Soulbound.selector);
        t.setApprovalForAll(bob, true);
        vm.stopPrank();
    }

    function test_OnlySignerPublishes() public {
        vm.expectRevert(ChipBoardTrophy.NotSigner.selector);
        t.publishAwards(2, bytes32(uint256(1)));
        vm.prank(owner);
        vm.expectRevert(ChipBoardTrophy.CannotRenounce.selector);
        t.renounceOwnership();
    }

    function test_TokenUriIsOnChainJson() public {
        uint256 id = t.mintFor(1, alice, 0, 1, _p(lb));
        string memory uri = t.tokenURI(id);
        assertEq(bytes(uri).length > 200, true);
        console.log(uri);
        console.log(t.tokenURI(t.mintFor(1, bob, 4, 0, _p(la))));
        bytes memory prefix = bytes("data:application/json;base64,");
        for (uint256 i; i < prefix.length; i++) assertEq(bytes(uri)[i], prefix[i]);
    }

    function test_Ordinals() public {
        TrophyHarness h = new TrophyHarness(owner, signer);
        string[12] memory want = ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "103rd", "111th"];
        uint8[12] memory r = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 103, 111];
        for (uint256 i; i < 12; i++) assertEq(h.place(0, r[i]), want[i]);
    }

    /// cb-001: a player who tops several weeks gets one weekly trophy per week.
    function test_OneWeeklyTrophyPerWeek() public {
        bytes32 w1 = _leaf(3, alice, 3, 1);
        bytes32 w2 = _leaf(3, alice, 3, 2);
        bytes32 root = w1 < w2 ? keccak256(abi.encodePacked(w1, w2)) : keccak256(abi.encodePacked(w2, w1));
        vm.prank(signer);
        t.publishAwards(3, root);
        t.mintFor(3, alice, 3, 2, _p(w1));
        assertTrue(t.minted(3, alice, 3, 2));
        assertFalse(t.minted(3, alice, 3, 1));
        t.mintFor(3, alice, 3, 1, _p(w2));
        vm.expectRevert(ChipBoardTrophy.AlreadyMinted.selector);
        t.mintFor(3, alice, 3, 1, _p(w2));
        assertEq(t.balanceOf(alice), 2);
    }

    function test_SeasonIdMustFitTheRecord() public {
        vm.prank(signer);
        vm.expectRevert(ChipBoardTrophy.BadSeason.selector);
        t.publishAwards(uint256(type(uint32).max) + 1, bytes32(uint256(1)));
    }
}
