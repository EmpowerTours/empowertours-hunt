// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import "forge-std/StdInvariant.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ChipBoardPrizeVault} from "../src/ChipBoardPrizeVault.sol";

contract MockWMON is ERC20 {
    constructor() ERC20("Wrapped MON", "WMON") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// Builds a 4-leaf OpenZeppelin-standard Merkle tree (double-hashed leaves, sorted pairs).
abstract contract Tree {
    function leaf(uint256 season, address a, uint256 amt) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(season, a, amt))));
    }

    function hp(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    function build(bytes32[4] memory l) internal pure returns (bytes32 root, bytes32[][4] memory proofs) {
        bytes32 n01 = hp(l[0], l[1]);
        bytes32 n23 = hp(l[2], l[3]);
        root = hp(n01, n23);
        for (uint256 i; i < 4; i++) {
            proofs[i] = new bytes32[](2);
            proofs[i][0] = l[i ^ 1];
            proofs[i][1] = i < 2 ? n23 : n01;
        }
    }
}

contract PrizeVaultTest is Test, Tree {
    MockWMON wmon;
    ChipBoardPrizeVault v;
    address owner = makeAddr("adminSafe");
    address treasury = makeAddr("platformSafe");
    address signer = makeAddr("resultsSigner");
    address attester = makeAddr("didit");
    address relayer = makeAddr("platformRelayer");
    address[4] winners;
    uint256[4] amts = [uint256(250 ether), 150 ether, 100 ether, 75 ether];
    uint256 constant S = 1;
    uint256 constant T0 = 1_795_000_000;

    function setUp() public {
        vm.warp(T0);
        wmon = new MockWMON();
        v = new ChipBoardPrizeVault(address(wmon), owner, treasury, signer, attester);
        for (uint256 i; i < 4; i++) winners[i] = makeAddr(string(abi.encodePacked("winner", vm.toString(i))));
        vm.prank(owner);
        v.createSeason(S, uint64(T0 + 21 days), uint64(30 days));
        wmon.mint(treasury, 1000 ether);
        vm.startPrank(treasury);
        wmon.approve(address(v), type(uint256).max);
        v.fund(S, 1000 ether);
        vm.stopPrank();
    }

    function _tree() internal view returns (bytes32 root, bytes32[][4] memory proofs) {
        bytes32[4] memory l;
        for (uint256 i; i < 4; i++) l[i] = leaf(S, winners[i], amts[i]);
        return build(l);
    }

    function _publish() internal returns (bytes32[][4] memory proofs) {
        bytes32 root;
        (root, proofs) = _tree();
        vm.warp(T0 + 21 days);
        vm.prank(signer);
        v.publishResults(S, root, 575 ether);
    }

    function test_FullSeasonWinnersSignNothing() public {
        bytes32[][4] memory p = _publish();
        vm.expectRevert(ChipBoardPrizeVault.ClaimsNotOpen.selector);
        v.claimFor(S, winners[0], amts[0], p[0]);

        vm.warp(T0 + 21 days + 24 hours);
        for (uint256 i; i < 4; i++) {
            vm.prank(relayer); // the platform pays gas; winners sign nothing
            v.claimFor(S, winners[i], amts[i], p[i]);
            assertEq(wmon.balanceOf(winners[i]), amts[i], "prize to the winner only");
        }
        assertEq(wmon.balanceOf(relayer), 0);
        vm.expectRevert(ChipBoardPrizeVault.AlreadyClaimed.selector);
        v.claimFor(S, winners[0], amts[0], p[0]);

        vm.warp(T0 + 21 days + 24 hours + 30 days + 1);
        v.sweep(S);
        assertEq(wmon.balanceOf(treasury), 425 ether, "unprized remainder back to the treasury");
        assertEq(v.totalLocked(), 0);
    }

    function test_WrongAmountOrAccountRejected() public {
        bytes32[][4] memory p = _publish();
        vm.warp(T0 + 22 days);
        vm.expectRevert(ChipBoardPrizeVault.BadProof.selector);
        v.claimFor(S, winners[0], 999 ether, p[0]);
        vm.expectRevert(ChipBoardPrizeVault.BadProof.selector);
        v.claimFor(S, makeAddr("thief"), amts[0], p[0]);
    }

    function test_NoOwnerExitForPrizeFunds() public {
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.WouldTakeLockedFunds.selector);
        v.recoverToken(address(wmon), owner, 1);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.CannotRenounce.selector);
        v.renounceOwnership();
    }

    function test_ResultsOnlyAfterEndOnlyBySignerWithinFunding() public {
        (bytes32 root,) = _tree();
        vm.prank(signer);
        vm.expectRevert(ChipBoardPrizeVault.SeasonNotEnded.selector);
        v.publishResults(S, root, 575 ether);
        vm.warp(T0 + 21 days);
        vm.expectRevert(ChipBoardPrizeVault.NotSigner.selector);
        v.publishResults(S, root, 575 ether);
        vm.prank(signer);
        vm.expectRevert(abi.encodeWithSelector(ChipBoardPrizeVault.OverFunded.selector, 1001 ether, 1000 ether));
        v.publishResults(S, root, 1001 ether);
    }

    function test_VetoIsCapped() public {
        (bytes32 root,) = _tree();
        vm.warp(T0 + 21 days);
        for (uint256 i; i < 2; i++) {
            vm.prank(signer);
            v.publishResults(S, root, 575 ether);
            vm.prank(owner);
            v.vetoResults(S);
        }
        vm.prank(signer);
        v.publishResults(S, root, 575 ether);
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.ResultsFinal.selector);
        v.vetoResults(S);
    }

    function test_KycIsFixedPerSeasonAndOneWay() public {
        vm.prank(owner);
        v.setKycRequired(true);
        // Season S was created with KYC off and stays that way: the switch cannot freeze it.
        bytes32[][4] memory p = _publish();
        vm.warp(T0 + 22 days);
        v.claimFor(S, winners[0], amts[0], p[0]);

        // A season created after the switch requires KYC.
        uint256 S2 = 2;
        vm.prank(owner);
        v.createSeason(S2, uint64(block.timestamp + 1 days), uint64(30 days));
        (,,,,,,, bool kyc,,,,) = v.seasons(S2);
        assertTrue(kyc);
        vm.expectRevert(ChipBoardPrizeVault.NotAttester.selector);
        v.setVerified(winners[1]);
        vm.prank(attester);
        v.setVerified(winners[1]);
        assertTrue(v.verified(winners[1]));
    }

    function test_AttesterCannotBeRemoved() public {
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.AttesterRequired.selector);
        v.proposeRoles(treasury, signer, address(0));
    }

    /// cb-001 Medium: a role change used to apply at once, so the owner could become the
    /// results signer (or the treasury) and take a pool before anyone noticed.
    function test_RoleChangeWaitsTheDelay() public {
        vm.prank(owner);
        v.proposeRoles(owner, owner, attester);
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.NotReady.selector);
        v.applyRoles();
        assertEq(v.resultsSigner(), signer);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(); // not owner
        v.applyRoles();
        vm.prank(owner);
        v.applyRoles();
        assertEq(v.resultsSigner(), owner);
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.NothingPending.selector);
        v.applyRoles();
    }

    /// cb-004c: a role change not applied within ROLE_APPLY_WINDOW of becoming ready lapses.
    function test_StaleRoleChangeExpires() public {
        uint256 t0 = 1_900_000_000; // explicit: via_ir re-reads block.timestamp after vm.warp
        vm.warp(t0);
        vm.prank(owner);
        v.proposeRoles(owner, owner, attester);
        vm.warp(t0 + 48 hours + 72 hours + 1);
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.RolesExpired.selector);
        v.applyRoles();
        assertEq(v.resultsSigner(), signer);
        // Re-announcing starts a fresh notice period.
        vm.prank(owner);
        v.proposeRoles(owner, owner, attester);
        vm.warp(t0 + 48 hours + 72 hours + 1 + 48 hours);
        vm.prank(owner);
        v.applyRoles();
        assertEq(v.resultsSigner(), owner);
    }

    function test_RoleChangeAppliesAtEndOfWindow() public {
        uint256 t0 = 1_900_000_000; // explicit: via_ir re-reads block.timestamp after vm.warp
        vm.warp(t0);
        vm.prank(owner);
        v.proposeRoles(owner, owner, attester);
        vm.warp(t0 + 48 hours + 72 hours);
        vm.prank(owner);
        v.applyRoles();
        assertEq(v.resultsSigner(), owner);
    }

    /// cb-004c: a new owner cannot apply a role change the previous owner announced.
    function test_OwnershipTransferDropsPendingRoles() public {
        address next = makeAddr("nextOwner");
        uint256 t0 = 1_900_000_000; // explicit: via_ir re-reads block.timestamp after vm.warp
        vm.warp(t0);
        vm.startPrank(owner);
        v.proposeRoles(next, next, attester);
        v.transferOwnership(next);
        vm.stopPrank();
        (,,, uint64 readyAt) = v.pendingRoles();
        assertGt(readyAt, 0, "still pending until the transfer is accepted");
        vm.prank(next);
        v.acceptOwnership();
        (,,, readyAt) = v.pendingRoles();
        assertEq(readyAt, 0);
        vm.warp(t0 + 48 hours);
        vm.prank(next);
        vm.expectRevert(ChipBoardPrizeVault.NothingPending.selector);
        v.applyRoles();
    }

    function test_CancelledRoleChangeNeverApplies() public {
        vm.startPrank(owner);
        v.proposeRoles(owner, owner, attester);
        v.cancelRoles();
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(ChipBoardPrizeVault.NothingPending.selector);
        v.applyRoles();
        vm.stopPrank();
        assertEq(v.treasury(), treasury);
    }

    /// cb-001 Medium: a veto after endsAt + ABANDON_AFTER used to make the season sweepable
    /// at once, sending the pool to the treasury instead of the winners.
    function test_LateVetoRestartsTheAbandonTimer() public {
        (bytes32 root, bytes32[][4] memory p) = _tree();
        vm.warp(T0 + 21 days + 60 days - 1 hours);
        vm.prank(signer);
        v.publishResults(S, root, 575 ether);
        vm.warp(T0 + 21 days + 60 days + 1 hours); // past the old abandon deadline
        vm.prank(owner);
        v.vetoResults(S);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.prank(signer);
        v.publishResults(S, root, 575 ether); // the signer can still republish
        vm.warp(block.timestamp + 24 hours);
        v.claimFor(S, winners[0], amts[0], p[0]);
        assertEq(wmon.balanceOf(winners[0]), amts[0]);
    }

    function test_VetoedSeasonStillAbandonsEventually() public {
        (bytes32 root,) = _tree();
        vm.warp(T0 + 21 days);
        vm.prank(signer);
        v.publishResults(S, root, 575 ether);
        vm.prank(owner);
        v.vetoResults(S);
        uint256 vetoAt = block.timestamp;
        vm.warp(vetoAt + 60 days);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.warp(vetoAt + 60 days + 1);
        v.sweep(S);
        assertEq(wmon.balanceOf(treasury), 1000 ether);
    }

    function test_FundRefusedOnceAbandoned() public {
        vm.warp(T0 + 21 days + 60 days + 1);
        wmon.mint(address(this), 5 ether);
        wmon.approve(address(v), 5 ether);
        vm.expectRevert(ChipBoardPrizeVault.BadSeason.selector);
        v.fund(S, 5 ether);
    }

    function test_SeasonLengthIsCapped() public {
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.BadSeason.selector);
        v.createSeason(9, uint64(block.timestamp + 367 days), uint64(30 days));
        vm.prank(owner);
        v.createSeason(9, uint64(block.timestamp + 366 days), uint64(30 days));
    }

    function test_RecoverOnlySurplus() public {
        wmon.mint(address(v), 3 ether); // sent by mistake, outside any pool
        vm.prank(owner);
        v.recoverToken(address(wmon), owner, 3 ether);
        assertEq(wmon.balanceOf(owner), 3 ether);
        assertEq(wmon.balanceOf(address(v)), v.totalLocked());
    }

    /// cb-002 Medium: a stolen signer republished after each veto until the cap ran out.
    function test_StolenSignerIsRevokedAndVetoedInOneGo() public {
        (bytes32 root, bytes32[][4] memory p) = _tree();
        address thief = makeAddr("thief");
        bytes32 bad = leaf(S, thief, 1000 ether);
        vm.warp(T0 + 21 days);
        vm.prank(signer);
        v.publishResults(S, bad, 1000 ether);
        vm.startPrank(owner); // one Safe transaction: revoke, then veto
        v.revokeResultsSigner();
        v.vetoResults(S);
        vm.stopPrank();
        vm.prank(signer);
        vm.expectRevert(ChipBoardPrizeVault.NotSigner.selector);
        v.publishResults(S, bad, 1000 ether);
        assertEq(v.resultsSigner(), address(0));

        address fresh = makeAddr("freshSigner");
        vm.prank(owner);
        v.proposeRoles(treasury, fresh, attester);
        vm.warp(block.timestamp + 48 hours);
        vm.prank(owner);
        v.applyRoles();
        vm.prank(fresh);
        v.publishResults(S, root, 575 ether);
        vm.warp(block.timestamp + 24 hours);
        v.claimFor(S, winners[0], amts[0], p[0]);
        assertEq(wmon.balanceOf(winners[0]), amts[0]);
        assertEq(wmon.balanceOf(thief), 0);
    }

    /// Proposes at `at`, applies at `at + 48 h`.
    function _appoint(address fresh, uint256 at) internal {
        vm.warp(at);
        vm.prank(owner);
        v.proposeRoles(treasury, fresh, attester);
        vm.warp(at + 48 hours);
        vm.prank(owner);
        v.applyRoles();
    }

    /// cb-003 Medium: once a season's two vetoes were spent, a stolen signer's root was final.
    function test_StolenSignerRootVetoableAfterVetoesSpent() public {
        (bytes32 root, bytes32[][4] memory p) = _tree();
        address thief = makeAddr("thief");
        vm.warp(T0 + 21 days);
        for (uint256 i; i < 2; i++) {
            vm.prank(signer);
            v.publishResults(S, root, 575 ether);
            vm.prank(owner);
            v.vetoResults(S);
        }
        vm.prank(signer); // the key is stolen now
        v.publishResults(S, leaf(S, thief, 1000 ether), 1000 ether);
        // The cap still binds a root from the signer in office ...
        vm.prank(owner);
        vm.expectRevert(ChipBoardPrizeVault.ResultsFinal.selector);
        v.vetoResults(S);
        // ... but not once that signer is revoked: revoke and veto in one Safe transaction.
        vm.startPrank(owner);
        v.revokeResultsSigner();
        v.vetoResults(S);
        vm.stopPrank();
        vm.warp(T0 + 22 days);
        vm.expectRevert(ChipBoardPrizeVault.NoResults.selector);
        v.claimFor(S, thief, 1000 ether, new bytes32[](0));

        address fresh = makeAddr("freshSigner");
        _appoint(fresh, T0 + 22 days); // applied at T0 + 24 days
        vm.prank(fresh);
        v.publishResults(S, root, 575 ether);
        vm.prank(owner); // the new signer's root is under the cap again: final
        vm.expectRevert(ChipBoardPrizeVault.ResultsFinal.selector);
        v.vetoResults(S);
        vm.warp(T0 + 25 days);
        v.claimFor(S, winners[0], amts[0], p[0]);
        assertEq(wmon.balanceOf(winners[0]), amts[0]);
        assertEq(wmon.balanceOf(thief), 0);
    }

    /// cb-003 Medium: revoking the signer near the abandon deadline let anyone sweep the pool
    /// to the treasury before a replacement could be appointed (ROLE_DELAY).
    function test_RevokeNearAbandonDeadlineCannotSweepPool() public {
        (bytes32 root, bytes32[][4] memory p) = _tree();
        uint256 deadline = T0 + 21 days + 60 days;
        vm.warp(deadline - 1 hours);
        vm.prank(owner);
        v.revokeResultsSigner();
        vm.warp(deadline + 1);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.warp(deadline + 30 days); // a long vacancy still never counts
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);

        address fresh = makeAddr("freshSigner");
        _appoint(fresh, deadline + 30 days);
        uint256 since = v.signerSince();
        assertEq(since, deadline + 30 days + 48 hours);
        vm.warp(since + 60 days); // the new signer gets a full ABANDON_AFTER
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.prank(fresh);
        v.publishResults(S, root, 575 ether);
        vm.warp(since + 61 days);
        v.claimFor(S, winners[0], amts[0], p[0]);
        assertEq(wmon.balanceOf(winners[0]), amts[0]);
    }

    function test_NewSignerWindowStillAbandonsEventually() public {
        vm.warp(T0 + 21 days + 59 days);
        vm.prank(owner);
        v.revokeResultsSigner();
        _appoint(makeAddr("freshSigner"), T0 + 21 days + 59 days);
        uint256 since = v.signerSince();
        vm.warp(since + 60 days);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.warp(since + 60 days + 1);
        v.sweep(S);
        assertEq(wmon.balanceOf(treasury), 1000 ether);
    }

    function test_SameSignerReproposedKeepsItsClock() public {
        uint256 before = v.signerSince();
        _appoint(signer, T0 + 5 days); // treasury/attester refresh only
        assertEq(v.signerSince(), before);
    }

    function test_RevokeDropsPendingReappointment() public {
        vm.startPrank(owner);
        v.proposeRoles(treasury, signer, attester);
        v.revokeResultsSigner();
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(ChipBoardPrizeVault.NothingPending.selector);
        v.applyRoles();
        vm.stopPrank();
    }

    function test_OnlyOwnerRevokes() public {
        vm.prank(signer);
        vm.expectRevert();
        v.revokeResultsSigner();
    }

    /// cb-002 Medium: an identity-check outage used to cost KYC winners their prizes.
    function test_KycSeasonsGetGraceToClaim() public {
        vm.prank(owner);
        v.setKycRequired(true);
        uint256 S2 = 2;
        uint64 end = uint64(block.timestamp + 1 days);
        vm.prank(owner);
        v.createSeason(S2, end, uint64(7 days));
        vm.prank(treasury);
        v.fund(S2, 0); // zero is fine; pool funding is covered elsewhere
        bytes32 l = leaf(S2, winners[0], 0);
        vm.warp(end);
        vm.prank(signer);
        v.publishResults(S2, l, 0);
        uint256 deadline = v.claimDeadline(S2);
        assertEq(deadline, uint256(end) + 24 hours + 7 days + 90 days);
        vm.warp(uint256(end) + 24 hours + 7 days + 1);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S2);
        vm.prank(attester);
        v.setVerified(winners[0]);
        v.claimFor(S2, winners[0], 0, new bytes32[](0));
    }

    function test_ClaimsCloseAtDeadline() public {
        bytes32[][4] memory p = _publish();
        vm.warp(T0 + 21 days + 24 hours + 30 days + 1);
        vm.expectRevert(ChipBoardPrizeVault.ClaimsClosed.selector);
        v.claimFor(S, winners[0], amts[0], p[0]);
    }

    function test_AbandonedSeasonSweepsAfter60Days() public {
        vm.warp(T0 + 21 days + 60 days);
        vm.expectRevert(ChipBoardPrizeVault.NotSweepable.selector);
        v.sweep(S);
        vm.warp(T0 + 21 days + 60 days + 1);
        v.sweep(S);
        assertEq(wmon.balanceOf(treasury), 1000 ether);
    }

    function test_CannotFundAfterResults() public {
        _publish();
        vm.prank(treasury);
        vm.expectRevert(ChipBoardPrizeVault.BadSeason.selector);
        v.fund(S, 1 ether);
    }
}

// ------------------------------------------------------------------ invariants

contract VaultHandler is Test, Tree {
    ChipBoardPrizeVault public v;
    MockWMON public wmon;
    address owner;
    address signer;
    address[4] public winners;
    uint256[4] public amts;
    bytes32 public root;
    bytes32[][4] proofs;
    uint256 public paidIn;
    uint256 public t;
    uint256 constant S = 1;

    constructor(ChipBoardPrizeVault v_, MockWMON w_, address owner_, address signer_, uint256 t0) {
        v = v_;
        wmon = w_;
        owner = owner_;
        signer = signer_;
        t = t0;
        bytes32[4] memory l;
        for (uint256 i; i < 4; i++) {
            winners[i] = address(uint160(0xA000 + i));
            amts[i] = (i + 1) * 10 ether;
            l[i] = leaf(S, winners[i], amts[i]);
        }
        (root, proofs) = build(l);
    }

    function fund(uint96 a) external {
        uint256 amt = uint256(a) % 200 ether;
        wmon.mint(address(this), amt);
        wmon.approve(address(v), amt);
        try v.fund(S, amt) {
            paidIn += amt;
        } catch {
            wmon.transfer(address(0xdead), amt);
        }
    }

    function publish() external {
        vm.prank(signer);
        try v.publishResults(S, root, 100 ether) {} catch {}
    }

    function veto() external {
        vm.prank(owner);
        try v.vetoResults(S) {} catch {}
    }

    function claim(uint8 i) external {
        uint256 k = i % 4;
        try v.claimFor(S, winners[k], amts[k], proofs[k]) {} catch {}
    }

    function sweep() external {
        try v.sweep(S) {} catch {}
    }

    function warp(uint32 dt) external {
        t += uint256(dt) % 20 days;
        vm.warp(t);
    }
}

contract PrizeVaultInvariantTest is StdInvariant, Test {
    ChipBoardPrizeVault v;
    MockWMON wmon;
    VaultHandler h;
    address treasury = address(0x7EA5);

    function setUp() public {
        vm.warp(1_795_000_000);
        wmon = new MockWMON();
        v = new ChipBoardPrizeVault(address(wmon), address(this), treasury, address(0x5161), address(0));
        v.createSeason(1, uint64(block.timestamp + 21 days), uint64(30 days));
        h = new VaultHandler(v, wmon, address(this), address(0x5161), block.timestamp);
        targetContract(address(h));
    }

    function _out() internal view returns (uint256 sum) {
        sum = wmon.balanceOf(treasury);
        for (uint256 i; i < 4; i++) sum += wmon.balanceOf(h.winners(i));
    }

    function invariant_Solvent() public view {
        assertEq(wmon.balanceOf(address(v)), v.totalLocked());
    }

    function invariant_Conserved() public view {
        assertEq(v.totalLocked() + _out(), h.paidIn());
    }

    function invariant_NeverPaysMoreThanTheRoot() public view {
        (,,,,,,,,,, uint256 total, uint256 claimed) = v.seasons(1);
        assertLe(claimed, total == 0 ? claimed : total);
        uint256 w;
        for (uint256 i; i < 4; i++) w += wmon.balanceOf(h.winners(i));
        assertLe(w, 100 ether, "winners never receive more than the published total");
    }
}
