// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Repro 1: an address that shares a storage slot with a smaller field.
// Under the ARC-4 profile an address is a 32-byte account, so it needs a slot
// of its own. Compile each file entry with the default profile.

/// Expected: refused.
contract PackedAddress {
    struct Job {
        address client;
        uint8 status;
        uint64 dueBy;
    }

    mapping(bytes32 => Job) public jobs;

    function open(bytes32 id, uint64 dueBy) external {
        jobs[id] = Job(msg.sender, 1, dueBy);
    }
}
