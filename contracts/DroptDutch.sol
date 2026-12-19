// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Dropt — Düşen Fiyatlı (Dutch Auction) Anlık Gıda & Stok Borsası
/// @notice Fırın/kafe/restoranların elinde kalan ürünler, fiyatı saniye saniye düşen
///         ilanlarla satılır. İlk "Şimdi Kap" diyen o anki fiyattan alır.
/// @dev Monad paralel yürütme tasarımı:
///      - Her ilan kendi `lots[lotId]` storage slotlarında yaşar.
///      - buyNow() SADECE ilgili ilanın slotlarına yazar: global sayaç, global kilit
///        (ReentrancyGuard), global "toplam satış" değişkeni YOK.
///      - Platform kasası ayrı bir storage sayacı değil, kontratın kendi MON bakiyesidir
///        (satıcı payı ve fazla ödeme aynı tx içinde dışarı gönderilir, kontratta sadece %5 kalır).
///      Böylece farklı ilanlara gelen alımlar storage seviyesinde çakışmaz; aynı ilana gelen
///      eşzamanlı alımlar ise deterministik sıralanır ve stok 0'a inince geri kalanı
///      SoldOut ile reddedilir (oversell imkânsız).
contract DroptDutch {
    // ─────────────────────────────── Tipler ───────────────────────────────
    enum SaleMode {
        FreshSurplus, // 0: Gün içi fazla stok (Taze Fazla)
        ClosingDeal   // 1: Akşam 18:00 kapanış fırsatı
    }

    struct Lot {
        uint256 id;
        address seller;
        string title;
        SaleMode mode;
        uint256 startPrice;   // wei
        uint256 floorPrice;   // wei (alt sınır)
        uint256 startTime;    // unix saniye
        uint256 duration;     // saniye (start -> floor lineer düşüş)
        uint256 initialQty;   // "Kalan: 18/20" için toplam adet
        uint256 remainingQty;
        uint256 grossSales;   // bu ilandan toplam ciro (wei) — ilan-yerel, global değil
        bool active;
    }

    // ─────────────────────────────── State ────────────────────────────────
    uint256 public constant FEE_BPS = 500; // %5 platform komisyonu
    uint256 public constant BPS = 10_000;
    uint256 public constant MIN_DURATION = 15; // saniye

    address public owner;
    uint256 public nextLotId = 1; // sadece createLot'ta yazılır, buyNow'da asla
    mapping(uint256 => Lot) public lots;

    // ─────────────────────────────── Event'ler ────────────────────────────
    event LotCreated(
        uint256 indexed lotId,
        address indexed seller,
        string title,
        SaleMode mode,
        uint256 startPrice,
        uint256 floorPrice,
        uint256 duration,
        uint256 quantity
    );
    event ItemPurchased(
        uint256 indexed lotId,
        address indexed buyer,
        uint256 price,
        uint256 fee,
        uint256 remainingQty
    );
    event LotClosed(uint256 indexed lotId);
    event TreasuryWithdrawn(address indexed to, uint256 amount);

    // ─────────────────────────────── Hatalar ──────────────────────────────
    error NotOwner();
    error NotSeller();
    error InvalidPrice();
    error InvalidQuantity();
    error DurationTooShort();
    error LotNotFound();
    error SoldOut();
    error InsufficientPayment(uint256 required, uint256 sent);
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    // ─────────────────────────────── İşletme ──────────────────────────────

    /// @notice Yeni düşen fiyatlı ilan aç. Fiyat startPrice'tan floorPrice'a lineer düşer.
    function createLot(
        string calldata title,
        SaleMode mode,
        uint256 startPriceWei,
        uint256 floorPriceWei,
        uint256 durationSeconds,
        uint256 quantity
    ) external returns (uint256 lotId) {
        if (startPriceWei <= floorPriceWei) revert InvalidPrice();
        if (quantity == 0) revert InvalidQuantity();
        if (durationSeconds < MIN_DURATION) revert DurationTooShort();

        lotId = nextLotId++;
        lots[lotId] = Lot({
            id: lotId,
            seller: msg.sender,
            title: title,
            mode: mode,
            startPrice: startPriceWei,
            floorPrice: floorPriceWei,
            startTime: block.timestamp,
            duration: durationSeconds,
            initialQty: quantity,
            remainingQty: quantity,
            grossSales: 0,
            active: true
        });

        emit LotCreated(lotId, msg.sender, title, mode, startPriceWei, floorPriceWei, durationSeconds, quantity);
    }

    /// @notice Satıcı ilanı erken kapatabilir (ör. ürün tezgâhta satıldı).
    function closeLot(uint256 lotId) external {
        Lot storage lot = lots[lotId];
        if (lot.id == 0) revert LotNotFound();
        if (msg.sender != lot.seller) revert NotSeller();
        lot.active = false;
        emit LotClosed(lotId);
    }

    // ─────────────────────────────── Fiyat ────────────────────────────────

    /// @notice Şu anki fiyat: startPrice -> floorPrice lineer düşüş; süre dolduysa floorPrice.
    function getCurrentPrice(uint256 lotId) public view returns (uint256) {
        Lot storage lot = lots[lotId];
        if (lot.id == 0) revert LotNotFound();
        uint256 elapsed = block.timestamp - lot.startTime;
        if (elapsed >= lot.duration) return lot.floorPrice;
        return lot.startPrice - ((lot.startPrice - lot.floorPrice) * elapsed) / lot.duration;
    }

    // ─────────────────────────────── Alıcı ────────────────────────────────

    /// @notice "Şimdi Kap": güncel fiyattan 1 adet al. Fazla gönderilen MON anında iade edilir.
    /// @dev Checks-Effects-Interactions: stok düşümü dış çağrılardan ÖNCE yapılır.
    ///      Global ReentrancyGuard kullanılmaz (her tx'te yazılan global slot = paralellik katili).
    function buyNow(uint256 lotId) external payable {
        Lot storage lot = lots[lotId];
        if (lot.id == 0) revert LotNotFound();
        if (!lot.active || lot.remainingQty == 0) revert SoldOut();

        uint256 price = getCurrentPrice(lotId);
        if (msg.value < price) revert InsufficientPayment(price, msg.value);

        // Effects (sadece bu ilanın slotları)
        uint256 remaining = lot.remainingQty - 1;
        lot.remainingQty = remaining;
        if (remaining == 0) lot.active = false;
        lot.grossSales += price;

        uint256 fee = (price * FEE_BPS) / BPS; // %5 -> kontrat bakiyesinde kalır (kasa)
        uint256 sellerShare = price - fee;     // %95 -> anında işletmeye

        // Interactions
        _send(lot.seller, sellerShare);
        if (msg.value > price) _send(msg.sender, msg.value - price); // slippage iadesi

        emit ItemPurchased(lotId, msg.sender, price, fee, remaining);
    }

    // ─────────────────────────────── Kasa ─────────────────────────────────

    /// @notice Uygulama kasası (%5 komisyonların toplamı) = kontratın MON bakiyesi.
    function treasuryBalance() public view returns (uint256) {
        return address(this).balance;
    }

    function withdrawTreasury() external onlyOwner {
        uint256 amount = address(this).balance;
        _send(owner, amount);
        emit TreasuryWithdrawn(owner, amount);
    }

    // ─────────────────────────────── Okuma ────────────────────────────────

    function getAllLots() external view returns (Lot[] memory all) {
        uint256 n = nextLotId - 1;
        all = new Lot[](n);
        for (uint256 i = 0; i < n; i++) {
            all[i] = lots[i + 1];
        }
    }

    // ─────────────────────────────── İç ───────────────────────────────────

    function _send(address to, uint256 amount) private {
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
