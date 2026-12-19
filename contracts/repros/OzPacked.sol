// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

// Repro 2: two OpenZeppelin 5.1.0 bases whose fields share a slot only because
// of the inheritance order: Ownable2Step's `_pendingOwner`, then Pausable's `_paused`.

/// Expected: refused.
contract OzPacked is Ownable2Step, Pausable {
    constructor() Ownable(msg.sender) {}

    function pause() external onlyOwner {
        _pause();
    }
}
