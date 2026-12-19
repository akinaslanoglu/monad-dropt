// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Dropt — Mühürlü (Kör) Teklif İhalesi, Commit-Reveal
/// @notice Satıcı bir "drop" açar. Alıcılar önce teklifinin hash'ini (mühür) ve bir teminat
///         kilitler; süre dolunca zarflarını açar (reveal). En yüksek açılan teklif kazanır.
///         Kazanan teklifin %95'i satıcıya, %5'i Dropt kasasına gider; diğer herkes anında iade alır.
/// @dev Neden zincirde: teklifler mühür aşamasında hiç kimseye (platform sahibi dahil) görünmez,
///      kimse son saniye kopyalayamaz. Mühür, drop id + teklif veren adres + tutar + gizli anahtar
///      üzerinden alınır; başkasının mührünü kopyalamak işe yaramaz.
///
///      Monad paralel yürütme tasarımı:
///      - commitBid() SADECE commitments[dropId][msg.sender] ve deposits[dropId][msg.sender]
///        slotlarına yazar. Aynı ihaleye aynı blokta gelen 6 mühür bile ortak bir slota
///        dokunmaz (global sayaç, global kilit yok) → tamamen paralel.
///      - revealBid() sadece ilgili drop'un lider alanlarına yazar.
///      - Global yazım (treasuryBalance) yalnızca settleDrop'ta, drop başına bir kez olur.
///
///      Not: Teminat (msg.value) zincirde görünür; teklif tutarı görünmez. Arayüz, teklifin
///      üzerine rastgele bir pay ekleyerek teminattan tutar tahmin edilmesini zorlaştırır.
contract DroptSealed {
    // ─────────────────────────────── Tipler ───────────────────────────────
    struct Drop {
        uint256 id;
        address seller;
        string title;
        uint256 minPrice;      // wei
        uint256 commitEndTime; // unix sn — bu ana kadar mühür verilir
        uint256 revealEndTime; // unix sn — bu ana kadar zarf açılır
        uint256 highestBid;    // wei — şu anki lider teklif (açılmış olanlar arasında)
        address highestBidder;
        bool settled;
    }

    // ─────────────────────────────── State ────────────────────────────────
    uint256 public constant FEE_BPS = 500; // %5
    uint256 public constant BPS = 10_000;
    uint256 public constant MIN_PHASE = 10; // saniye
    uint256 private constant PAY_GAS = 50_000; // alıcıya gönderimde gas sınırı (griefing'e karşı)

    address public owner;
    uint256 public nextDropId = 1;
    uint256 public treasuryBalance; // yalnızca settleDrop'ta artar

    mapping(uint256 => Drop) public drops;
    mapping(uint256 => mapping(address => bytes32)) public commitments;
    mapping(uint256 => mapping(address => uint256)) public deposits;
    mapping(uint256 => mapping(address => bool)) public revealed;
    /// @notice Doğrudan gönderilemeyen ödemeler (ör. ETH kabul etmeyen kontrat) buradan çekilir.
    mapping(address => uint256) public pendingWithdrawals;

    // ─────────────────────────────── Event'ler ────────────────────────────
    event DropCreated(
        uint256 indexed dropId,
        address indexed seller,
        string title,
        uint256 minPrice,
        uint256 commitEndTime,
        uint256 revealEndTime
    );
    event BidCommitted(uint256 indexed dropId, address indexed bidder, bytes32 bidHash, uint256 deposit);
    event BidRevealed(uint256 indexed dropId, address indexed bidder, uint256 bidAmount, bool leading);
    event DropSettled(uint256 indexed dropId, address indexed winner, uint256 sellerAmount, uint256 fee);
    event DepositReclaimed(uint256 indexed dropId, address indexed bidder, uint256 amount);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    // ─────────────────────────────── Hatalar ──────────────────────────────
    error NotOwner();
    error InvalidPrice();
    error PhaseTooShort();
    error DropNotFound();
    error CommitClosed();
    error RevealNotOpen();
    error RevealClosed();
    error DepositTooLow(uint256 required, uint256 sent);
    error EmptyHash();
    error AlreadyCommitted();
    error NoCommitment();
    error AlreadyRevealed();
    error HashMismatch();
    error InvalidBid();
    error NotEnded();
    error AlreadySettled();
    error NothingToWithdraw();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    // ─────────────────────────────── Satıcı ───────────────────────────────
    function createDrop(
        string calldata title,
        uint256 minPriceWei,
        uint256 commitDurationSec,
        uint256 revealDurationSec
    ) external returns (uint256 dropId) {
        if (minPriceWei == 0) revert InvalidPrice();
        if (commitDurationSec < MIN_PHASE || revealDurationSec < MIN_PHASE) revert PhaseTooShort();

        dropId = nextDropId++;
        uint256 commitEnd = block.timestamp + commitDurationSec;
        uint256 revealEnd = commitEnd + revealDurationSec;
        drops[dropId] = Drop({
            id: dropId,
            seller: msg.sender,
            title: title,
            minPrice: minPriceWei,
            commitEndTime: commitEnd,
            revealEndTime: revealEnd,
            highestBid: 0,
            highestBidder: address(0),
            settled: false
        });
        emit DropCreated(dropId, msg.sender, title, minPriceWei, commitEnd, revealEnd);
    }

    // ─────────────────────────────── Alıcı ────────────────────────────────
    /// @notice Mühür = keccak256(abi.encodePacked(dropId, msg.sender, bidAmount, secret))
    function bidHashOf(uint256 dropId, address bidder, uint256 bidAmount, bytes32 secret)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(dropId, bidder, bidAmount, secret));
    }

    function commitBid(uint256 dropId, bytes32 bidHash) external payable {
        Drop storage d = drops[dropId];
        if (d.seller == address(0)) revert DropNotFound();
        if (block.timestamp >= d.commitEndTime) revert CommitClosed();
        if (msg.value < d.minPrice) revert DepositTooLow(d.minPrice, msg.value);
        if (bidHash == bytes32(0)) revert EmptyHash();
        if (commitments[dropId][msg.sender] != bytes32(0)) revert AlreadyCommitted();

        commitments[dropId][msg.sender] = bidHash;
        deposits[dropId][msg.sender] = msg.value;
        emit BidCommitted(dropId, msg.sender, bidHash, msg.value);
    }

    function revealBid(uint256 dropId, uint256 bidAmount, bytes32 secret) external {
        Drop storage d = drops[dropId];
        if (d.seller == address(0)) revert DropNotFound();
        if (block.timestamp < d.commitEndTime) revert RevealNotOpen();
        if (block.timestamp >= d.revealEndTime) revert RevealClosed();
        bytes32 c = commitments[dropId][msg.sender];
        if (c == bytes32(0)) revert NoCommitment();
        if (revealed[dropId][msg.sender]) revert AlreadyRevealed();
        if (bidHashOf(dropId, msg.sender, bidAmount, secret) != c) revert HashMismatch();
        uint256 dep = deposits[dropId][msg.sender];
        if (bidAmount < d.minPrice || bidAmount > dep) revert InvalidBid();

        // Effects
        revealed[dropId][msg.sender] = true;
        deposits[dropId][msg.sender] = 0;

        bool leading = bidAmount > d.highestBid; // eşitlikte önce açan kazanır
        address prevBidder = d.highestBidder;
        uint256 prevBid = d.highestBid;
        uint256 refundSelf;
        if (leading) {
            d.highestBid = bidAmount;
            d.highestBidder = msg.sender;
            refundSelf = dep - bidAmount; // teklif kilitli kalır, fazla teminat iade
        } else {
            refundSelf = dep; // kaybeden: teminatın tamamı iade
        }
        emit BidRevealed(dropId, msg.sender, bidAmount, leading);

        // Interactions
        if (leading && prevBidder != address(0)) _payOrCredit(prevBidder, prevBid);
        if (refundSelf > 0) _payOrCredit(msg.sender, refundSelf);
    }

    /// @notice Zarfını süresinde açmayan, teminatını reveal bittikten sonra geri alır.
    function reclaimDeposit(uint256 dropId) external {
        Drop storage d = drops[dropId];
        if (d.seller == address(0)) revert DropNotFound();
        if (block.timestamp < d.revealEndTime) revert NotEnded();
        uint256 dep = deposits[dropId][msg.sender];
        if (dep == 0) revert NothingToWithdraw();
        deposits[dropId][msg.sender] = 0;
        emit DepositReclaimed(dropId, msg.sender, dep);
        _payOrCredit(msg.sender, dep);
    }

    // ─────────────────────────────── Sonuç ────────────────────────────────
    function settleDrop(uint256 dropId) external {
        Drop storage d = drops[dropId];
        if (d.seller == address(0)) revert DropNotFound();
        if (block.timestamp < d.revealEndTime) revert NotEnded();
        if (d.settled) revert AlreadySettled();
        d.settled = true;

        uint256 bid = d.highestBid;
        uint256 fee = (bid * FEE_BPS) / BPS;
        uint256 sellerAmount = bid - fee;
        if (fee > 0) treasuryBalance += fee;
        emit DropSettled(dropId, d.highestBidder, sellerAmount, fee);
        if (sellerAmount > 0) _payOrCredit(d.seller, sellerAmount);
    }

    function withdrawPending() external {
        uint256 amt = pendingWithdrawals[msg.sender];
        if (amt == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amt}("");
        if (!ok) revert TransferFailed();
    }

    function withdrawTreasury() external onlyOwner {
        uint256 amt = treasuryBalance;
        if (amt == 0) revert NothingToWithdraw();
        treasuryBalance = 0;
        emit TreasuryWithdrawn(msg.sender, amt);
        (bool ok, ) = payable(msg.sender).call{value: amt}("");
        if (!ok) revert TransferFailed();
    }

    // ─────────────────────────────── Okuma ────────────────────────────────
    function getAllDrops() external view returns (Drop[] memory all) {
        uint256 n = nextDropId - 1;
        all = new Drop[](n);
        for (uint256 i = 0; i < n; i++) all[i] = drops[i + 1];
    }

    // ─────────────────────────────── İç ───────────────────────────────────
    /// @dev Gönderim başarısızsa para kaybolmaz, pendingWithdrawals'a yazılır
    ///      (kötü niyetli alıcı, başkasının reveal/settle işlemini kilitleyemez).
    function _payOrCredit(address to, uint256 amt) private {
        (bool ok, ) = payable(to).call{value: amt, gas: PAY_GAS}("");
        if (!ok) pendingWithdrawals[to] += amt;
    }
}
