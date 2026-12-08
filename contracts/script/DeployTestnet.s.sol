// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import "forge-std/Script.sol";
import {MockWMON} from "../test/ChipBoardPrizeVault.t.sol";
import {ChipBoardPrizeVault} from "../src/ChipBoardPrizeVault.sol";
import {ChipBoardTrophy} from "../src/ChipBoardTrophy.sol";

/// Chip Board on Monad TESTNET only (chain 10143). One wallet holds every role on testnet:
/// owner, treasury, results signer and awards signer. No attester (KYC switch stays off).
/// The prize token is a freely mintable mock WMON so seasons can be tested end to end.
contract DeployTestnet is Script {
    function run() external {
        require(block.chainid == 10143, "testnet only");
        uint256 key = vm.envUint("CB_DEPLOYER_KEY");
        address d = vm.addr(key);
        vm.startBroadcast(key);
        MockWMON token = new MockWMON();
        ChipBoardPrizeVault vault = new ChipBoardPrizeVault(address(token), d, d, d, address(0));
        ChipBoardTrophy trophy = new ChipBoardTrophy(d, d);
        vm.stopBroadcast();
        console.log("deployer", d);
        console.log("MockWMON", address(token));
        console.log("ChipBoardPrizeVault", address(vault));
        console.log("ChipBoardTrophy", address(trophy));
    }
}
