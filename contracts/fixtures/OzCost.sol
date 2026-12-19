// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

// What each OpenZeppelin 5.1.0 component costs on the AVM: the same small
// contract, plus one component at a time. `poke` is the measured call.
// Each *Plain contract is the hand-written equivalent to compare against.

contract CostBase {
    uint256 public n;

    function poke() external {
        n += 1;
    }
}

contract CostReentrancyGuard is ReentrancyGuard {
    uint256 public n;

    function poke() external nonReentrant {
        n += 1;
    }
}

contract CostPausable is Pausable {
    uint256 public n;

    function poke() external whenNotPaused {
        n += 1;
    }

    function pause() external {
        _pause();
    }

    function unpause() external {
        _unpause();
    }
}

contract CostPausablePlain {
    event Paused(address account);
    event Unpaused(address account);

    error EnforcedPause();
    error ExpectedPause();

    uint256 public n;
    uint256 private _paused; // a whole word: no masking around a packed bool

    function paused() external view returns (bool) {
        return _paused != 0;
    }

    function poke() external {
        if (_paused != 0) revert EnforcedPause();
        n += 1;
    }

    function pause() external {
        if (_paused != 0) revert EnforcedPause();
        _paused = 1;
        emit Paused(msg.sender);
    }

    function unpause() external {
        if (_paused == 0) revert ExpectedPause();
        _paused = 0;
        emit Unpaused(msg.sender);
    }
}

contract CostOwnable2Step is Ownable2Step {
    uint256 public n;

    constructor() Ownable(msg.sender) {}

    function poke() external onlyOwner {
        n += 1;
    }
}

contract CostOwnable2StepPlain {
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error OwnableUnauthorizedAccount(address account);

    uint256 public n;
    address public owner;
    address public pendingOwner;

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    function poke() external {
        if (msg.sender != owner) revert OwnableUnauthorizedAccount(msg.sender);
        n += 1;
    }

    function transferOwnership(address to) external {
        if (msg.sender != owner) revert OwnableUnauthorizedAccount(msg.sender);
        pendingOwner = to;
        emit OwnershipTransferStarted(owner, to);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert OwnableUnauthorizedAccount(msg.sender);
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    function renounceOwnership() external {
        if (msg.sender != owner) revert OwnableUnauthorizedAccount(msg.sender);
        emit OwnershipTransferred(owner, address(0));
        owner = address(0);
        pendingOwner = address(0);
    }
}

/// `poke` sends one token unit out: SafeERC20's raw call against a typed call.
contract CostSafeERC20 {
    using SafeERC20 for IERC20;

    uint256 public n;

    function poke(address token, address to) external {
        n += 1;
        IERC20(token).safeTransfer(to, 1);
    }
}

contract CostTypedERC20 {
    uint256 public n;

    function poke(address token, address to) external {
        n += 1;
        require(IERC20(token).transfer(to, 1), "transfer failed");
    }
}
