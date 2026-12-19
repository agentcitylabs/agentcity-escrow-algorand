// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Asset, Global, Group, Txn} from "libs/AVM.sol";

/// @title Every Algorand Standard Asset (ASA) operation the escrow uses
/// @notice Kept in one place so that a canonical ASA-backed token standard can
/// replace it. The escrow itself names assets only by `address token`.
library AsaToken {
    uint64 private constant AXFER = 4;

    error BadAssetTransfer();
    error NotAnAsset();

    /// @notice An asset as an address: bzero24 ++ itob(id), the form puya-sol
    /// uses for applications. Algorand numbers both from one counter.
    function id(address token) internal pure returns (uint64 assetId) {
        uint256 raw = uint256(bytes32(abi.encode(token)));
        if (raw == 0 || raw > type(uint64).max) revert NotAnAsset();
        assetId = uint64(raw);
    }

    function optIn(address token) internal {
        Asset.optIn(id(token));
    }

    function balance(address token) internal view returns (uint256) {
        return Asset.balance(address(this), id(token));
    }

    function send(address token, address to, uint256 amount) internal {
        Asset.transfer(id(token), address(this), to, uint64(amount));
    }

    /// @notice Requires the group [axfer, payment, this call]. msg.value is the
    /// payment right before the call, so the asset transfer sits before that.
    /// Each call reads its own two predecessors, so one transfer can never
    /// count for two calls.
    ///
    /// libs/AVM.sol does not expose AssetSender, so a clawback by the asset's
    /// issuer (including one out of this very account) cannot be told from a
    /// transfer here. The escrow compares its balance with what it owes after
    /// recording the deposit, which refuses such a transfer.
    function requireDeposit(address token, uint256 amount) internal view {
        uint64 here = Txn.groupIndex();
        if (here < 2) revert BadAssetTransfer();
        uint64 index = here - 2;
        if (
            Group.txnTypeEnum(index) != AXFER || Group.txnSender(index) != Txn.sender() || Group.txnAssetId(index) != id(token)
                || Group.txnAssetReceiver(index) != Global.currentApplicationAddress()
                || Group.txnAssetAmount(index) != amount || Group.txnAssetCloseTo(index) != address(0)
                || Group.txnRekeyTo(index) != address(0)
        ) revert BadAssetTransfer();
    }
}
