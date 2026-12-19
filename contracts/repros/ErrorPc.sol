// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Repro 3: one custom error raised from several branches of one function. The
// question is whether ARC-56 sourceInfo lists the pc of every `err` it produces
// (tests/avm/repros.test.js compares it with the emitted TEAL).
contract ErrorPc {
    error BadDeadline();

    uint64 public constant MAX_ACCEPT = 30 days;
    uint64 public constant MIN_WORK = 1 days;
    uint64 public constant MAX_WORK = 90 days;

    uint256 public last;

    function check(uint64 acceptBy, uint64 deliverBy) external {
        if (acceptBy <= block.timestamp || acceptBy > block.timestamp + MAX_ACCEPT) revert BadDeadline();
        if (deliverBy < acceptBy + MIN_WORK || deliverBy > acceptBy + MAX_WORK) revert BadDeadline();
        last = deliverBy;
    }
}
