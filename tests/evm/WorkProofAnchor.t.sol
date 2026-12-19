// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {WorkProofAnchor} from "../../contracts/work-proof/WorkProofAnchor.sol";

/// EVM reference behaviour for the Work Proof anchor. The same digest from
/// tests/vectors/work-proof-lab-v1.json is anchored on the AVM build.
contract WorkProofAnchorTest is Test {
    // Literals, not sha256(...) expressions: a precompile call would consume vm.prank.
    // sha256("lab-identity:LAB-FIXTURE-AGENT-1")
    bytes32 constant IDENTITY = 0x9b0b5db5b86a3859fef408002f26a5b0b7aba0f05aad3d38cc6b7f0c69f33c00;
    // sha256("lab-job-001")
    bytes32 constant JOB = 0x1adad3399ffe59151bd7da7d28a4c950f8728efe336fe7c7ed4eaf6f6e951a41;
    // OTHER_JOB
    bytes32 constant OTHER_JOB = 0x0d775aac9c173f9a9e66ab9424a423159405c2abfaf07104a57245841fa8c593;
    // OTHER_IDENTITY
    bytes32 constant OTHER_IDENTITY = 0x5620d8a11c55948a29754075bd94331e8d5f615b9220a9817e4beac3e78c9571;
    // Digest of the "base" vector in tests/vectors/work-proof-lab-v1.json.
    bytes32 constant DIGEST = 0x873845551eb7a413d3b7fa85a642a2c04b45086cb3bd493e2ec3b1355390f1b5;

    address publisher = makeAddr("publisher");
    address attacker = makeAddr("attacker");
    WorkProofAnchor anchor;

    function setUp() public {
        anchor = new WorkProofAnchor(publisher);
    }

    function test_storesAndReadsTheDigest() public {
        vm.prank(publisher);
        bytes32 key = anchor.anchor(IDENTITY, JOB, DIGEST);
        assertEq(key, keccak256(abi.encode(IDENTITY, JOB)));
        assertEq(anchor.digestOf(IDENTITY, JOB), DIGEST);
        assertTrue(anchor.verify(IDENTITY, JOB, DIGEST));
    }

    function test_emitsAnchored() public {
        vm.expectEmit(true, true, true, true);
        emit WorkProofAnchor.Anchored(keccak256(abi.encode(IDENTITY, JOB)), IDENTITY, JOB, DIGEST);
        vm.prank(publisher);
        anchor.anchor(IDENTITY, JOB, DIGEST);
    }

    function test_duplicateIsRejected() public {
        vm.startPrank(publisher);
        anchor.anchor(IDENTITY, JOB, DIGEST);
        vm.expectRevert(WorkProofAnchor.AlreadyAnchored.selector);
        anchor.anchor(IDENTITY, JOB, DIGEST);
        vm.expectRevert(WorkProofAnchor.AlreadyAnchored.selector);
        anchor.anchor(IDENTITY, JOB, bytes32(uint256(1)));
        vm.stopPrank();
        assertEq(anchor.digestOf(IDENTITY, JOB), DIGEST);
    }

    function test_wrongActorIsRejected() public {
        vm.prank(attacker);
        vm.expectRevert(WorkProofAnchor.NotPublisher.selector);
        anchor.anchor(IDENTITY, JOB, DIGEST);
        assertEq(anchor.digestOf(IDENTITY, JOB), bytes32(0));
    }

    function test_zeroDigestIsRejected() public {
        vm.prank(publisher);
        vm.expectRevert(WorkProofAnchor.ZeroDigest.selector);
        anchor.anchor(IDENTITY, JOB, bytes32(0));
    }

    function test_wrongPairOrChangedDigestDoesNotVerify() public {
        vm.prank(publisher);
        anchor.anchor(IDENTITY, JOB, DIGEST);
        assertFalse(anchor.verify(IDENTITY, OTHER_JOB, DIGEST));
        assertFalse(anchor.verify(OTHER_IDENTITY, JOB, DIGEST));
        assertFalse(anchor.verify(IDENTITY, JOB, DIGEST ^ bytes32(uint256(1))));
        assertFalse(anchor.verify(IDENTITY, JOB, bytes32(0)));
        assertEq(anchor.digestOf(IDENTITY, OTHER_JOB), bytes32(0));
    }

    function test_zeroPublisherIsRefused() public {
        vm.expectRevert(WorkProofAnchor.BadAddress.selector);
        new WorkProofAnchor(address(0));
    }

    function test_wrongDigestLengthIsRejectedByTheAbi() public {
        bytes memory shortCall = abi.encodePacked(WorkProofAnchor.anchor.selector, IDENTITY, JOB, bytes31(DIGEST));
        vm.prank(publisher);
        (bool ok,) = address(anchor).call(shortCall);
        assertFalse(ok);
        assertEq(anchor.digestOf(IDENTITY, JOB), bytes32(0));
    }
}
