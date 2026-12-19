// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Repro 1, fixed: the same data, with nothing small enough to share the
// address's slot declared next to it.

/// Expected: compiles.
contract PackedAddressFixed {
    struct Job {
        address client;
        uint256 amount;
        uint8 status;
        uint64 dueBy;
    }

    mapping(bytes32 => Job) public jobs;

    function open(bytes32 id, uint256 amount, uint64 dueBy) external {
        jobs[id] = Job(msg.sender, amount, 1, dueBy);
    }
}
