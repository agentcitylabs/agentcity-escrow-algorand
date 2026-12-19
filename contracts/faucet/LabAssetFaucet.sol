// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Asset} from "libs/AVM.sol";
import {AsaToken} from "../escrow/c3/AsaToken.sol";

/// @title A faucet for the lab's test asset (AC-LAB), for TestNet
/// @notice Anybody whose account added the asset and holds less than 10 of it
/// gets 100. The caller pays the network fees; the faucet pays nothing but the
/// asset. There is no limit per person: a new account may ask again, so it
/// must only ever give out an asset without value.
contract LabAssetFaucet {
    uint256 public constant DRIP = 100_000_000; // 100, at 6 decimals
    uint256 public constant ENOUGH = 10_000_000; // an account holding this much is refused

    address public owner;
    address public token;

    event Dripped(address indexed to, uint256 amount);

    error NotOwner();
    error HoldsEnough();
    error Empty();

    constructor(address owner_, address token_) {
        owner = owner_;
        token = token_;
    }

    /// @notice Opts the faucet into its asset, once its account is funded.
    function open() external {
        if (msg.sender != owner) revert NotOwner();
        AsaToken.optIn(token);
    }

    function claim() external {
        if (Asset.balance(msg.sender, AsaToken.id(token)) >= ENOUGH) revert HoldsEnough();
        if (AsaToken.balance(token) < DRIP) revert Empty();
        AsaToken.send(token, msg.sender, DRIP);
        emit Dripped(msg.sender, DRIP);
    }

    /// @notice Takes the asset back out.
    function withdraw(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        AsaToken.send(token, owner, amount);
    }
}
