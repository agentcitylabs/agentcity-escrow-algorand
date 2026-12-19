// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IEscrowWithdraw {
    function withdraw(address token) external;
}

/// Hostile ERC-20 for ESC-14. While armed, every transfer out of `target`
/// (the escrow paying a withdrawal) calls back into target.withdraw before the
/// balances move. On the EVM the escrow's ReentrancyGuard stops the nested call;
/// on the AVM the question is which layer stops it first.
contract LabReentrantToken is ERC20 {
    // target is kept out of the slot that holds armed: the ARC-4 profile refuses
    // an address packed beside other fields.
    address public target;
    uint256 public reentryAttempts;
    bool public armed;

    constructor() ERC20("AgentCity Lab Reentrant", "AC-RE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(address escrow) external {
        target = escrow;
        armed = true;
    }

    function disarm() external {
        armed = false;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (armed && from == target && to != address(0)) {
            reentryAttempts += 1;
            IEscrowWithdraw(target).withdraw(address(this));
        }
        super._update(from, to, value);
    }
}
