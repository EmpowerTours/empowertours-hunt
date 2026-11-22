// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ChipBoardPrizeVault} from "../src/ChipBoardPrizeVault.sol";

/// A full $1,000-style season against real WMON on a fork of Monad mainnet.
/// Run: forge test --match-contract PrizeVaultForkTest --fork-url https://rpc.monad.xyz
contract PrizeVaultForkTest is Test {
    IERC20 constant WMON = IERC20(0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A);
    address constant PLATFORM_SAFE = 0xf3b9D123E7Ac8C36FC9B5AB32135c665956725bA;

    function _leaf(uint256 s, address a, uint256 amt) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(s, a, amt))));
    }

    function test_SeasonOnRealWmon() public {
        if (block.chainid != 143) return;
        address admin = makeAddr("adminSafe");
        address signer = makeAddr("resultsSigner");
        ChipBoardPrizeVault v = new ChipBoardPrizeVault(address(WMON), admin, PLATFORM_SAFE, signer, address(0));

        vm.prank(admin);
        v.createSeason(1, uint64(block.timestamp + 21 days), uint64(30 days));

        // Fund from the real platform Safe's WMON balance (impersonated on the fork).
        uint256 pool = 300 ether;
        uint256 safeBefore = WMON.balanceOf(PLATFORM_SAFE);
        require(safeBefore >= pool, "fork: Safe has less WMON than the test pool");
        vm.startPrank(PLATFORM_SAFE);
        WMON.approve(address(v), pool);
        v.fund(1, pool);
        vm.stopPrank();

        address a = makeAddr("winnerA");
        address b = makeAddr("winnerB");
        bytes32 la = _leaf(1, a, 200 ether);
        bytes32 lb = _leaf(1, b, 50 ether);
        bytes32 root = la < lb ? keccak256(abi.encodePacked(la, lb)) : keccak256(abi.encodePacked(lb, la));

        vm.warp(block.timestamp + 21 days);
        vm.prank(signer);
        v.publishResults(1, root, 250 ether);
        vm.warp(block.timestamp + 24 hours);

        bytes32[] memory pa = new bytes32[](1);
        pa[0] = lb;
        bytes32[] memory pb = new bytes32[](1);
        pb[0] = la;
        v.claimFor(1, a, 200 ether, pa);
        v.claimFor(1, b, 50 ether, pb);
        assertEq(WMON.balanceOf(a), 200 ether);
        assertEq(WMON.balanceOf(b), 50 ether);

        vm.warp(block.timestamp + 30 days + 1);
        v.sweep(1);
        assertEq(WMON.balanceOf(PLATFORM_SAFE), safeBefore - 250 ether, "unprized 50 back to the Safe");
        assertEq(WMON.balanceOf(address(v)), 0);
    }
}
