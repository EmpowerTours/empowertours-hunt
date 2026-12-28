// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import "forge-std/Test.sol";
import {ChipBoardSealedPicks} from "../src/ChipBoardSealedPicks.sol";

contract ChipBoardSealedPicksTest is Test {
    ChipBoardSealedPicks sp;
    address sealer = makeAddr("sealer");

    function setUp() public {
        vm.warp(1_800_000_000); // realistic chain time: round ids are block.timestamp / 20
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

    // ---- sp-002 regressions ----

    uint64 constant NOW_ROUND = 1_800_000_000 / 20;

    function test_RejectsMaxRound() public {
        vm.prank(sealer);
        vm.expectRevert(
            abi.encodeWithSelector(
                ChipBoardSealedPicks.RoundTooFarAhead.selector, type(uint64).max, uint256(NOW_ROUND) + 180
            )
        );
        sp.seal(type(uint64).max, keccak256("a"), 1, 1);
        assertEq(sp.lastRound(), 0);
    }

    function test_RejectsMillisecondTimestampAsRound() public {
        vm.prank(sealer);
        vm.expectRevert(
            abi.encodeWithSelector(
                ChipBoardSealedPicks.RoundTooFarAhead.selector, uint64(1_800_000_000_000), uint256(NOW_ROUND) + 180
            )
        );
        sp.seal(1_800_000_000_000, keccak256("a"), 1, 1);
    }

    /// The bound is inclusive, and a rejected seal leaves the log usable for real rounds.
    function test_BoundIsInclusiveAndLogStaysUsable() public {
        vm.startPrank(sealer);
        sp.seal(NOW_ROUND + 180, keccak256("a"), 1, 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                ChipBoardSealedPicks.RoundTooFarAhead.selector, NOW_ROUND + 181, uint256(NOW_ROUND) + 180
            )
        );
        sp.seal(NOW_ROUND + 181, keccak256("b"), 1, 1);
        vm.warp(1_800_000_020);
        sp.seal(NOW_ROUND + 181, keccak256("b"), 1, 1); // accepted once time catches up
        vm.stopPrank();
        assertEq(sp.sealedCount(), 2);
    }

    /// A bad far-future id after normal seals does not brick later rounds.
    function test_FarFutureIdDoesNotBrickLog() public {
        vm.startPrank(sealer);
        sp.seal(NOW_ROUND, keccak256("a"), 1, 1);
        vm.expectRevert();
        sp.seal(NOW_ROUND + 1_000_000_000, keccak256("b"), 1, 1);
        vm.warp(block.timestamp + 20);
        sp.seal(NOW_ROUND + 1, keccak256("c"), 1, 1);
        vm.stopPrank();
        assertEq(sp.lastRound(), NOW_ROUND + 1);
    }

    /// Revert precedence is unchanged: ordering is checked before the new bound.
    function test_OrderingErrorTakesPrecedenceOverBound() public {
        vm.startPrank(sealer);
        sp.seal(NOW_ROUND, keccak256("a"), 1, 1);
        vm.expectRevert(abi.encodeWithSelector(ChipBoardSealedPicks.RoundNotAfterLast.selector, NOW_ROUND, NOW_ROUND));
        sp.seal(NOW_ROUND, keccak256("b"), 1, 1);
        vm.stopPrank();
    }

    /// Late seals and long gaps (idle periods with no players) are still accepted.
    function testFuzz_LateOrGappedSealAccepted(uint32 lateRounds, uint32 gap) public {
        vm.prank(sealer);
        sp.seal(NOW_ROUND, keccak256("a"), 1, 1);
        uint256 wait = (uint256(gap) % 5_000_000) * 20 + (uint256(lateRounds) % 100_000) * 20;
        vm.warp(block.timestamp + wait + 20);
        vm.prank(sealer);
        sp.seal(NOW_ROUND + 1 + uint64(gap) % 5_000_000, keccak256("b"), 1, 1);
        assertEq(sp.sealedCount(), 2);
    }
}
