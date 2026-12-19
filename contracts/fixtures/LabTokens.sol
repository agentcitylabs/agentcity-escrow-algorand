// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Synthetic application-level ERC-20 for the lab. It is an AVM application,
/// not an Algorand Standard Asset, and has no relation to any real stablecoin.
contract LabToken is ERC20 {
    constructor() ERC20("AgentCity Lab Token", "AC-LAB") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// Unrestricted mint: synthetic balances for tests only.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Burns 1% of every transfer. The escrow must refuse it (FeeOnTransferToken).
contract LabTaxedToken is ERC20 {
    constructor() ERC20("AgentCity Lab Taxed", "AC-TAX") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 tax = value / 100;
            super._update(from, address(0), tax);
            value -= tax;
        }
        super._update(from, to, value);
    }
}
