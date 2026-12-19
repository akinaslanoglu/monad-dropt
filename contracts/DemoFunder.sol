// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Hücum demosu için tek işlemde fonlama
/// @notice Ürünün parçası değildir; DroptDutch'a dokunmaz. Constructor içinde dağıtır, geriye kod bırakmaz.
/// @dev Monad reserve kuralı cüzdan başına 3 blokta tek değer transferine izin verir.
///      N ayrı transfer ~N sn sürerken bu tek işlemdir. Biri başarısızsa hepsi geri alınır.
contract DemoFunder {
    constructor(address[] memory to, uint256[] memory amounts) payable {
        uint256 left = msg.value;
        for (uint256 i; i < to.length; i++) {
            left -= amounts[i];
            (bool ok, ) = to[i].call{value: amounts[i]}("");
            require(ok, "fonlama");
        }
        require(left == 0, "tutar");
        assembly {
            return(0, 0)
        }
    }
}
