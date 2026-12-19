// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

// Repro 2b: the other order does not help. Pausable's `_paused` (1 byte) now
// comes first and Ownable's `_owner` (20 bytes) lands in the same slot.

/// Expected: refused.
contract OzReordered is Pausable, Ownable2Step {
    constructor() Ownable(msg.sender) {}

    function pause() external onlyOwner {
        _pause();
    }
}
