// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Crypto, Global} from "libs/AVM.sol";

/// @title PQAI Lab: Falcon-1024 authorization of a Work Proof digest (AVM only)
/// @notice NOT portable Solidity: it calls the AVM's native falcon_verify
/// through puya-sol's libs/AVM.sol and only compiles with puya-sol. It is a
/// narrowly scoped lab experiment, separate from AgentCity's Ed25519 + ML-DSA-44
/// application-layer signatures. Falcon is not ML-DSA.
///
/// The enrolled key signs a domain-separated message that binds the network
/// (block.chainid, which puya-sol reads as the genesis hash under
/// --allow-divergence block-chainid), this application id, the key version,
/// the permitted action, a strictly sequential nonce, an expiry and the digest.
/// The nonce is consumed in the same call that verifies the signature.
contract FalconAuthLab {
    bytes32 public constant DOMAIN = "agentcity.pqai.falcon.lab.v1";
    uint256 public constant FALCON_PUBKEY_BYTES = 1793;

    address public immutable owner;
    bytes32 public keyHash; // sha256 of the enrolled Falcon public key; zero when none
    uint64 public keyVersion;
    uint64 public nextNonce;

    mapping(bytes32 digest => uint64 action) public authorized;

    event KeyEnrolled(uint64 keyVersion, bytes32 keyHash);
    event Authorized(bytes32 indexed digest, uint64 action, uint64 nonce, uint64 keyVersion);

    error NotOwner();
    error NoKey();
    error WrongKey();
    error BadKeyLength();
    error Expired();
    error BadNonce();
    error BadSignature();
    error AlreadyAuthorized();

    constructor(address owner_) {
        owner = owner_;
    }

    /// @notice Enrolls a new key, or rotates to one. The previous key stops working at once.
    function enrollKey(bytes32 newKeyHash) external {
        if (msg.sender != owner) revert NotOwner();
        if (newKeyHash == bytes32(0)) revert NoKey();
        keyHash = newKeyHash;
        keyVersion += 1;
        emit KeyEnrolled(keyVersion, newKeyHash);
    }

    /// @notice The exact bytes the key must sign for this authorization.
    function message(bytes32 digest, uint64 action, uint64 nonce, uint64 expiry) public view returns (bytes memory) {
        return abi.encodePacked(
            DOMAIN, bytes32(block.chainid), Global.currentApplicationId(), keyVersion, action, nonce, expiry, digest
        );
    }

    /// @notice Authorizes `digest` for `action` with a Falcon-1024 signature from the enrolled key.
    function authorize(bytes calldata pubKey, bytes32 digest, uint64 action, uint64 nonce, uint64 expiry, bytes calldata signature)
        external
    {
        if (keyHash == bytes32(0)) revert NoKey();
        if (pubKey.length != FALCON_PUBKEY_BYTES) revert BadKeyLength();
        if (sha256(pubKey) != keyHash) revert WrongKey();
        if (block.timestamp > expiry) revert Expired();
        if (nonce != nextNonce) revert BadNonce();
        if (authorized[digest] != 0) revert AlreadyAuthorized();
        if (!Crypto.falconVerify(message(digest, action, nonce, expiry), signature, pubKey)) revert BadSignature();
        nextNonce = nonce + 1;
        authorized[digest] = action;
        emit Authorized(digest, action, nonce, keyVersion);
    }
}
