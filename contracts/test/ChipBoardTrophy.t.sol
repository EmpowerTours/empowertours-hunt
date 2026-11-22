// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import {ChipBoardTrophy} from "../src/ChipBoardTrophy.sol";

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
}
