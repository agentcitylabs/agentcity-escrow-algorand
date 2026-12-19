// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AsaToken} from "./AsaToken.sol";

/// @title Agentcity project escrow, AVM build (C3)
/// @notice Holds a client's offer for a project briefed to an agent in
/// Agentcity, until the work is delivered or the deal ends. Pays in microAlgos
/// or in Algorand Standard Assets (ASAs). AVM-only: it needs libs/AVM.sol.
///
/// Who can do what, so a stolen server key can never take a client's money:
/// - The client fixes the payee, token, amount and both deadlines when they
///   deposit. Nobody can change them afterwards.
/// - The arbiter (the Agentcity server, a hot key) can only accept the deal,
///   pay the fixed payee, or give the money back to the client.
/// - The client can cancel any time before the deal is accepted, and reclaim
///   it once the delivery deadline has passed without a payout. They may also
///   release the payment themselves.
/// - The payee can decline or refund, never pay itself.
/// - The owner sets the arbiter, fee, treasury and tokens. It has no way to
///   move escrowed money: recoverSurplus only returns what nobody is owed.
///
/// What differs from the EVM escrow (docs/RULES.md):
/// - What each side is owed is kept in the deal itself, and collected with
///   claim(id) and claimFees(ids) instead of withdraw(token). Settling a deal
///   therefore creates no storage, so it cannot be blocked by an empty reserve.
/// - The depositor pays for the storage of their deal, and gets it back when
///   they close the deal after everything was collected.
/// - An asset's issuer may keep freeze and clawback powers over it. The escrow
///   cannot prevent their use; only list assets whose issuer is trusted.
// ReentrancyGuard sits between the other two so that neither address shares a
// storage slot with Pausable's bool (contracts/repros/OzSeparated.sol).
contract AgentcityProjectEscrowAvm is Pausable, ReentrancyGuard, Ownable2Step {
    address public constant ETH = address(0);
    uint16 public constant MAX_FEE_BPS = 1_000; // 10%
    uint64 public constant MAX_ACCEPT_WINDOW = 30 days;
    uint64 public constant MIN_WORK_WINDOW = 1 days;
    uint64 public constant MAX_WORK_WINDOW = 90 days;

    enum Status {
        None,
        Funded,
        Accepted,
        Released,
        Refunded
    }

    struct Deal {
        address client;
        Status status;
        uint16 feeBps; // fixed at deposit: a later fee change never applies
        uint64 acceptBy; // the arbiter may accept until then
        address payee;
        uint64 deliverBy; // the arbiter may pay out until then; the client may reclaim after
        address token;
        uint256 amount;
    }

    /// The stored form of a Deal. Every address has a slot of its own (it is a
    /// 32-byte account here). The first and last words are never zero while the
    /// deal exists, and a stored span keeps the zero words inside it, so the
    /// record's size is fixed at deposit and settlement never grows it.
    struct StoredDeal {
        address client;
        address payee;
        address token;
        address feeTo; // the treasury at release, who alone may collect the fee
        uint256 amount;
        uint256 payeeOwed;
        uint256 clientOwed;
        uint256 feeOwed;
        Status status;
        uint16 feeBps;
        uint64 acceptBy;
        uint64 deliverBy;
    }

    struct TokenRule {
        bool allowed;
        bool optedIn; // assets only: this account holds the asset
        uint256 maxAmount; // per deposit; 0 means no cap
    }

    address public arbiter;
    address public treasury;

    mapping(address token => TokenRule) public tokenRules;
    /// @notice Deals by id, where id = dealId(client, ref).
    mapping(bytes32 id => StoredDeal) internal _deals;
    /// @notice Everything owed, per token: open deals plus what was not collected yet.
    mapping(address token => uint256) public held;

    // Declared after the mappings so it does not share a slot with treasury.
    uint16 public feeBps;

    event Deposited(
        bytes32 indexed id,
        bytes32 indexed ref,
        address indexed client,
        address payee,
        address token,
        uint256 amount,
        uint64 acceptBy,
        uint64 deliverBy
    );
    event Accepted(bytes32 indexed id);
    event Released(bytes32 indexed id, address indexed payee, uint256 toPayee, uint256 fee);
    event Refunded(bytes32 indexed id, address indexed client, address by);
    event Withdrawn(address indexed account, address indexed token, uint256 amount);
    event ArbiterSet(address arbiter);
    event FeeSet(uint16 feeBps, address treasury);
    event TokenSet(address indexed token, bool allowed, uint256 maxAmount);
    event Closed(bytes32 indexed id, address indexed client, uint256 storageRefund);
    event SurplusRecovered(address indexed token, address to, uint256 amount);

    error BadAddress();
    error BadAmount();
    error BadDeadline();
    error BadFee();
    error TokenNotAllowed();
    error DealExists();
    error WrongStatus(Status status);
    error NotAllowed();
    error TooLate();
    error TooEarly();
    error NothingToWithdraw();
    error TransferFailed();
    error Uncollected();
    /// A call would leave native liabilities above the spendable balance.
    error InsufficientReserve();
    /// The escrow would owe more of an asset than it holds.
    error InsufficientAssets();

    constructor(address admin, address arbiter_, address treasury_, uint16 feeBps_) Ownable(admin) {
        if (arbiter_ == address(0) || treasury_ == address(0)) revert BadAddress();
        if (feeBps_ > MAX_FEE_BPS) revert BadFee();
        arbiter = arbiter_;
        treasury = treasury_;
        feeBps = feeBps_;
        emit ArbiterSet(arbiter_);
        emit FeeSet(feeBps_, treasury_);
    }

    // ------------------------------------------------------------------ views

    /// @notice A deal's id: the client's address and their reference (the
    /// Agentcity project). Nobody can take another client's id first.
    function dealId(address client, bytes32 ref) public pure returns (bytes32) {
        return keccak256(abi.encode(client, ref));
    }

    /// @notice What is left to collect from a deal, and who may collect the fee.
    function owed(bytes32 id)
        external
        view
        returns (uint256 payeeOwed, uint256 clientOwed, uint256 feeOwed, address feeTo)
    {
        StoredDeal storage d = _deals[id];
        return (d.payeeOwed, d.clientOwed, d.feeOwed, d.feeTo);
    }

    function deals(bytes32 id) external view returns (Deal memory) {
        StoredDeal storage d = _deals[id];
        return Deal({
            client: d.client,
            status: d.status,
            feeBps: d.feeBps,
            acceptBy: d.acceptBy,
            payee: d.payee,
            deliverBy: d.deliverBy,
            token: d.token,
            amount: d.amount
        });
    }

    // ----------------------------------------------------------------- client

    /// @notice Puts an offer in escrow. The payment right before this call
    /// covers the storage the deal needs, plus `amount` for microAlgos. For an
    /// asset, the transfer of exactly `amount` comes right before that payment:
    ///   microAlgos: [payment(amount + storage), deposit]
    ///   asset:      [asset transfer(amount), payment(storage), deposit]
    function deposit(bytes32 ref, address payee, address token, uint256 amount, uint64 acceptBy, uint64 deliverBy)
        external
        payable
        whenNotPaused
        nonReentrant
        returns (bytes32 id)
    {
        if (payee == address(0) || payee == msg.sender) revert BadAddress();
        TokenRule memory rule = tokenRules[token];
        if (!rule.allowed) revert TokenNotAllowed();
        if (amount == 0 || amount > type(uint64).max || (rule.maxAmount != 0 && amount > rule.maxAmount)) revert BadAmount();
        if (acceptBy <= block.timestamp || acceptBy > block.timestamp + MAX_ACCEPT_WINDOW) revert BadDeadline();
        if (deliverBy < acceptBy + MIN_WORK_WINDOW || deliverBy > acceptBy + MAX_WORK_WINDOW) revert BadDeadline();

        id = dealId(msg.sender, ref);
        if (_deals[id].status != Status.None) revert DealExists();

        // The depositor pays the minimum balance of the storage this deposit
        // creates. It is measured, not configured: the spendable balance before
        // the writes (the payment already in it) less the one after them.
        uint256 principal = token == ETH ? amount : 0;
        if (msg.value < principal) revert BadAmount();
        if (token != ETH) AsaToken.requireDeposit(token, amount);
        uint256 spendableBefore = address(this).balance;

        _deals[id] = StoredDeal({
            client: msg.sender,
            payee: payee,
            token: token,
            feeTo: treasury,
            amount: amount,
            payeeOwed: 0,
            clientOwed: 0,
            feeOwed: 0,
            status: Status.Funded,
            feeBps: feeBps,
            acceptBy: acceptBy,
            deliverBy: deliverBy
        });
        held[token] += amount;
        uint256 storageUsed = spendableBefore - address(this).balance;
        if (msg.value != principal + storageUsed) revert BadAmount();
        emit Deposited(id, ref, msg.sender, payee, token, amount, acceptBy, deliverBy);
        _checkNativeReserve();
        if (token != ETH && AsaToken.balance(token) < held[token]) revert InsufficientAssets();
    }

    /// @notice The client takes the offer back: any time before the deal is
    /// accepted, or after the delivery deadline if it was never paid out.
    function cancel(bytes32 id) external {
        StoredDeal storage d = _deals[id];
        if (msg.sender != d.client) revert NotAllowed();
        if (d.status == Status.Accepted) {
            if (block.timestamp <= d.deliverBy) revert TooEarly();
        } else if (d.status != Status.Funded) {
            revert WrongStatus(d.status);
        }
        _refund(id, d);
    }

    // ---------------------------------------------------------------- arbiter

    /// @notice The agent takes the job. From here the client can no longer
    /// cancel until the delivery deadline.
    function accept(bytes32 id) external {
        if (msg.sender != arbiter) revert NotAllowed();
        StoredDeal storage d = _deals[id];
        if (d.status != Status.Funded) revert WrongStatus(d.status);
        if (block.timestamp > d.acceptBy) revert TooLate();
        d.status = Status.Accepted;
        emit Accepted(id);
    }

    /// @notice Pays the payee the client chose, less the fee fixed at deposit.
    /// The arbiter may do it until the delivery deadline; the client any time.
    function release(bytes32 id) external {
        StoredDeal storage d = _deals[id];
        if (d.status != Status.Accepted) revert WrongStatus(d.status);
        if (msg.sender == arbiter) {
            if (block.timestamp > d.deliverBy) revert TooLate();
        } else if (msg.sender != d.client) {
            revert NotAllowed();
        }
        d.status = Status.Released;
        uint256 fee = (d.amount * d.feeBps) / 10_000;
        uint256 toPayee = d.amount - fee;
        d.payeeOwed = toPayee;
        d.feeOwed = fee;
        d.feeTo = treasury;
        emit Released(id, d.payee, toPayee, fee);
        _checkNativeReserve();
    }

    /// @notice Gives the offer back to the client: the arbiter or the payee,
    /// before or after acceptance (a declined brief, a job that failed).
    function refund(bytes32 id) external {
        StoredDeal storage d = _deals[id];
        if (msg.sender != arbiter && msg.sender != d.payee) revert NotAllowed();
        if (d.status != Status.Funded && d.status != Status.Accepted) revert WrongStatus(d.status);
        _refund(id, d);
    }

    // --------------------------------------------------------------- everyone

    /// @notice Pays the caller what a deal owes them: the payee after a
    /// release, the client after a cancel or refund. If an asset payout cannot
    /// be delivered (the receiver has not opted in, or the issuer froze an
    /// account) the call fails, nothing changes, and it can be tried again.
    function claim(bytes32 id) external nonReentrant {
        StoredDeal storage d = _deals[id];
        uint256 amount;
        if (msg.sender == d.payee) {
            amount = d.payeeOwed;
            d.payeeOwed = 0;
        } else if (msg.sender == d.client) {
            amount = d.clientOwed;
            d.clientOwed = 0;
        } else {
            revert NotAllowed();
        }
        _pay(d.token, amount);
    }

    /// @notice The treasury collects the fees of several deals.
    function claimFees(bytes32[] calldata ids) external nonReentrant {
        for (uint256 i = 0; i < ids.length; i++) {
            StoredDeal storage d = _deals[ids[i]];
            if (msg.sender != d.feeTo) revert NotAllowed();
            uint256 amount = d.feeOwed;
            d.feeOwed = 0;
            _pay(d.token, amount);
        }
    }

    /// @notice Deletes a finished deal once everything was collected and gives
    /// the client back the storage payment they made for it. Only the client
    /// may: afterwards deals(id) reads None and they could use the same
    /// reference again, so the deal's history is in the events.
    function close(bytes32 id) external nonReentrant {
        StoredDeal storage d = _deals[id];
        if (msg.sender != d.client) revert NotAllowed();
        if (d.status != Status.Released && d.status != Status.Refunded) revert WrongStatus(d.status);
        if (d.payeeOwed != 0 || d.clientOwed != 0 || d.feeOwed != 0) revert Uncollected();
        uint256 spendableBefore = address(this).balance;
        delete _deals[id];
        uint256 freed = address(this).balance - spendableBefore;
        _send(ETH, msg.sender, freed);
        emit Closed(id, msg.sender, freed);
        _checkNativeReserve();
    }

    // ------------------------------------------------------------------ owner

    function setArbiter(address arbiter_) external onlyOwner {
        if (arbiter_ == address(0)) revert BadAddress();
        arbiter = arbiter_;
        emit ArbiterSet(arbiter_);
    }

    /// @notice Applies to new deposits only.
    function setFee(uint16 feeBps_, address treasury_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert BadFee();
        if (treasury_ == address(0)) revert BadAddress();
        feeBps = feeBps_;
        treasury = treasury_;
        emit FeeSet(feeBps_, treasury_);
    }

    /// @notice Which tokens may be deposited, and the most per deposit.
    /// Disallowing a token never touches deals already open in it. Allowing an
    /// asset for the first time opts this account into it. The owner pays, in
    /// the payment right before the call, for whatever minimum balance it adds.
    function setToken(address token, bool allowed, uint256 maxAmount) external payable onlyOwner {
        uint256 spendableBefore = address(this).balance;
        TokenRule storage rule = tokenRules[token];
        if (token != ETH && allowed && !rule.optedIn) {
            AsaToken.optIn(token);
            rule.optedIn = true;
        }
        rule.allowed = allowed;
        rule.maxAmount = maxAmount;
        uint256 spendable = address(this).balance;
        uint256 storageUsed = spendableBefore > spendable ? spendableBefore - spendable : 0;
        if (msg.value != storageUsed) revert BadAmount();
        emit TokenSet(token, allowed, maxAmount);
        _checkNativeReserve();
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Returns tokens sent here by mistake: only the balance above
    /// what is still owed. Escrowed money cannot be reached.
    function recoverSurplus(address token, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert BadAddress();
        uint256 balance = token == ETH ? address(this).balance : AsaToken.balance(token);
        uint256 reserved = held[token];
        if (balance <= reserved) revert NothingToWithdraw();
        uint256 surplus = balance - reserved;
        _send(token, to, surplus);
        emit SurplusRecovered(token, to, surplus);
    }

    // --------------------------------------------------------------- internal

    function _refund(bytes32 id, StoredDeal storage d) private {
        d.status = Status.Refunded;
        d.clientOwed = d.amount;
        emit Refunded(id, d.client, msg.sender);
        _checkNativeReserve();
    }

    function _pay(address token, uint256 amount) private {
        if (amount == 0) revert NothingToWithdraw();
        held[token] -= amount;
        _send(token, msg.sender, amount);
        emit Withdrawn(msg.sender, token, amount);
    }

    /// Storage a call creates is paid from the same Algo balance that holds
    /// native escrow, and address(this).balance is what stays spendable
    /// afterwards. Refuse any call that would leave native liabilities uncovered.
    function _checkNativeReserve() private view {
        if (address(this).balance < held[ETH]) revert InsufficientReserve();
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == ETH) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            AsaToken.send(token, to, amount);
        }
    }
}
