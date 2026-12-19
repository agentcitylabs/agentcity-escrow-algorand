// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

// Repro 2, worked around: ReentrancyGuard's uint256 between the two fills a
// word, so neither address shares a slot. Any full-word base would do.

/// Expected: compiles.
contract OzSeparated is Pausable, ReentrancyGuard, Ownable2Step {
    constructor() Ownable(msg.sender) {}

    function pause() external onlyOwner {
        _pause();
    }
}
