// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

/// @title AgentCity Work Proof anchor (lab)
/// @notice Records a 32-byte Work Proof digest once per (identity, job) pair.
///
/// Written to compile unchanged with solc (EVM) and puya-sol (AVM):
/// - the publisher address has a storage slot of its own (no packing), so the
///   32-byte AVM address and the 20-byte EVM address both fit;
/// - entries are immutable: there is no update, delete or admin override;
/// - only the publisher fixed at construction can anchor.
///
/// What a matching anchor proves: the publisher committed to this digest for
/// this pair on this chain. It does not prove the work was done, that any
/// signature is valid, or that two chains observed each other.
contract WorkProofAnchor {
    address public immutable publisher;

    mapping(bytes32 key => bytes32 digest) private _digests;

    event Anchored(bytes32 indexed key, bytes32 indexed identityRef, bytes32 indexed jobRef, bytes32 digest);

    error BadAddress();
    error NotPublisher();
    error ZeroDigest();
    error AlreadyAnchored();

    constructor(address publisher_) {
        if (publisher_ == address(0)) revert BadAddress();
        publisher = publisher_;
    }

    /// @notice The storage key of an (identity, job) pair.
    function anchorKey(bytes32 identityRef, bytes32 jobRef) public pure returns (bytes32) {
        return keccak256(abi.encode(identityRef, jobRef));
    }

    /// @notice Anchors `digest` for the pair. Each pair can be anchored once.
    function anchor(bytes32 identityRef, bytes32 jobRef, bytes32 digest) external returns (bytes32 key) {
        if (msg.sender != publisher) revert NotPublisher();
        if (digest == bytes32(0)) revert ZeroDigest();
        key = anchorKey(identityRef, jobRef);
        if (_digests[key] != bytes32(0)) revert AlreadyAnchored();
        _digests[key] = digest;
        emit Anchored(key, identityRef, jobRef, digest);
    }

    /// @notice The digest anchored for the pair, or zero if none.
    function digestOf(bytes32 identityRef, bytes32 jobRef) external view returns (bytes32) {
        return _digests[anchorKey(identityRef, jobRef)];
    }

    /// @notice Whether the pair has an anchored digest equal to `digest`.
    function verify(bytes32 identityRef, bytes32 jobRef, bytes32 digest) external view returns (bool) {
        return digest != bytes32(0) && _digests[anchorKey(identityRef, jobRef)] == digest;
    }
}
