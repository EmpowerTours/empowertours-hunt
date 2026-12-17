// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import "forge-std/Test.sol";
import {ChipBoardSealedPicks} from "../src/ChipBoardSealedPicks.sol";

contract ChipBoardSealedPicksTest is Test {
    ChipBoardSealedPicks sp;
    address sealer = makeAddr("sealer");

    function setUp() public {
        sp = new ChipBoardSealedPicks(sealer);
    }

    function test_ConstructorRejectsZeroSealer() public {
        vm.expectRevert(ChipBoardSealedPicks.ZeroAddress.selector);
        new ChipBoardSealedPicks(address(0));
    }

    function test_OnlySealer() public {
        vm.expectRevert(ChipBoardSealedPicks.NotSealer.selector);
        sp.seal(1, bytes32(uint256(1)), 1, 1);
    }

    function test_RejectsEmptyRoot() public {
        vm.prank(sealer);
        vm.expectRevert(ChipBoardSealedPicks.EmptyRoot.selector);
        sp.seal(1, bytes32(0), 1, 1);
    }

    function test_SealRecordsBlockAndChainsHead() public {
        vm.roll(500);
        vm.warp(1_800_000_000);
        bytes32 root = keccak256("r7");
        bytes32 want = keccak256(
            abi.encode(bytes32(0), uint64(7), root, uint32(3), uint64(120), uint256(500), uint256(1_800_000_000))
        );
        vm.expectEmit(true, true, false, true);
        emit ChipBoardSealedPicks.Sealed(7, sealer, root, 3, 120, 500, 1_800_000_000, want);
        vm.prank(sealer);
        sp.seal(7, root, 3, 120);
        assertEq(sp.head(), want);
        assertEq(sp.lastRound(), 7);
        assertEq(sp.sealedCount(), 1);

        vm.roll(501);
        bytes32 root2 = keccak256("r9");
        vm.prank(sealer);
        sp.seal(9, root2, 1, 5); // gaps are fine: empty rounds are not sealed
        assertEq(
            sp.head(),
            keccak256(abi.encode(want, uint64(9), root2, uint32(1), uint64(5), uint256(501), uint256(1_800_000_000)))
        );
        assertEq(sp.sealedCount(), 2);
    }

    function test_RoundCannotBeResealedOrBackdated() public {
        vm.startPrank(sealer);
        sp.seal(10, keccak256("a"), 1, 1);
        vm.expectRevert(abi.encodeWithSelector(ChipBoardSealedPicks.RoundNotAfterLast.selector, 10, 10));
        sp.seal(10, keccak256("b"), 1, 1);
        vm.expectRevert(abi.encodeWithSelector(ChipBoardSealedPicks.RoundNotAfterLast.selector, 9, 10));
        sp.seal(9, keccak256("b"), 1, 1);
        vm.stopPrank();
    }

    /// Any sequence of seals: rounds strictly increase and the head equals the folded chain.
    function testFuzz_HeadIsTheFoldOfEverySeal(uint64[8] memory steps, bytes32[8] memory roots) public {
        bytes32 h;
        uint64 round;
        uint64 n;
        vm.startPrank(sealer);
        for (uint256 i; i < 8; i++) {
            if (roots[i] == bytes32(0)) continue;
            uint64 step = steps[i] % 1000 + 1;
            round += step;
            vm.roll(block.number + 1);
            sp.seal(round, roots[i], uint32(i), uint64(i) * 10);
            h = keccak256(abi.encode(h, round, roots[i], uint32(i), uint64(i) * 10, block.number, block.timestamp));
            n++;
        }
        vm.stopPrank();
        assertEq(sp.head(), h);
        assertEq(sp.sealedCount(), n);
        assertEq(sp.lastRound(), round);
    }
}
