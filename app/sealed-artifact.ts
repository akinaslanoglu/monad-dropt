// OTOMATİK ÜRETİLDİ — scripts/compile.mjs (solc 0.8.28+commit.7893614a.Emscripten.clang, evm: paris)
// Elle düzenleme; kontratı değiştirdiysen `npm run compile` çalıştır.
export const SEALED_ABI = [
  {
    "inputs": [],
    "stateMutability": "nonpayable",
    "type": "constructor"
  },
  {
    "inputs": [],
    "name": "AlreadyCommitted",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "AlreadyRevealed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "AlreadySettled",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "CommitClosed",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "required",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "sent",
        "type": "uint256"
      }
    ],
    "name": "DepositTooLow",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "DropNotFound",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "EmptyHash",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "HashMismatch",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidBid",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidPrice",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoCommitment",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotEnded",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotOwner",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NothingToWithdraw",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "PhaseTooShort",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RevealClosed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "RevealNotOpen",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TransferFailed",
    "type": "error"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "bidder",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "bidHash",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "deposit",
        "type": "uint256"
      }
    ],
    "name": "BidCommitted",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "bidder",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "bidAmount",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "bool",
        "name": "leading",
        "type": "bool"
      }
    ],
    "name": "BidRevealed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "bidder",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "amount",
        "type": "uint256"
      }
    ],
    "name": "DepositReclaimed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "seller",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "string",
        "name": "title",
        "type": "string"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "minPrice",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "commitEndTime",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "revealEndTime",
        "type": "uint256"
      }
    ],
    "name": "DropCreated",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "winner",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "sellerAmount",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "fee",
        "type": "uint256"
      }
    ],
    "name": "DropSettled",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "to",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "amount",
        "type": "uint256"
      }
    ],
    "name": "TreasuryWithdrawn",
    "type": "event"
  },
  {
    "inputs": [],
    "name": "BPS",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "FEE_BPS",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "MIN_PHASE",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "bidder",
        "type": "address"
      },
      {
        "internalType": "uint256",
        "name": "bidAmount",
        "type": "uint256"
      },
      {
        "internalType": "bytes32",
        "name": "secret",
        "type": "bytes32"
      }
    ],
    "name": "bidHashOf",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "pure",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "internalType": "bytes32",
        "name": "bidHash",
        "type": "bytes32"
      }
    ],
    "name": "commitBid",
    "outputs": [],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "name": "commitments",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "string",
        "name": "title",
        "type": "string"
      },
      {
        "internalType": "uint256",
        "name": "minPriceWei",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "commitDurationSec",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "revealDurationSec",
        "type": "uint256"
      }
    ],
    "name": "createDrop",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "name": "deposits",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "name": "drops",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "seller",
        "type": "address"
      },
      {
        "internalType": "string",
        "name": "title",
        "type": "string"
      },
      {
        "internalType": "uint256",
        "name": "minPrice",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "commitEndTime",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "revealEndTime",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "highestBid",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "highestBidder",
        "type": "address"
      },
      {
        "internalType": "bool",
        "name": "settled",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "getAllDrops",
    "outputs": [
      {
        "components": [
          {
            "internalType": "uint256",
            "name": "id",
            "type": "uint256"
          },
          {
            "internalType": "address",
            "name": "seller",
            "type": "address"
          },
          {
            "internalType": "string",
            "name": "title",
            "type": "string"
          },
          {
            "internalType": "uint256",
            "name": "minPrice",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "commitEndTime",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "revealEndTime",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "highestBid",
            "type": "uint256"
          },
          {
            "internalType": "address",
            "name": "highestBidder",
            "type": "address"
          },
          {
            "internalType": "bool",
            "name": "settled",
            "type": "bool"
          }
        ],
        "internalType": "struct DroptSealed.Drop[]",
        "name": "all",
        "type": "tuple[]"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "nextDropId",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "owner",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "name": "pendingWithdrawals",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      }
    ],
    "name": "reclaimDeposit",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "bidAmount",
        "type": "uint256"
      },
      {
        "internalType": "bytes32",
        "name": "secret",
        "type": "bytes32"
      }
    ],
    "name": "revealBid",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "name": "revealed",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "dropId",
        "type": "uint256"
      }
    ],
    "name": "settleDrop",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "treasuryBalance",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "withdrawPending",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "withdrawTreasury",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  }
] as const;

export const SEALED_BYTECODE = "0x608060405260018055348015601357600080fd5b50600080546001600160a01b0319163317905561171a806100356000396000f3fe60806040526004361061011f5760003560e01c80638da5cb5b116100a0578063bf333f2c11610064578063bf333f2c1461034d578063ce0ef31014610363578063cf18872514610379578063e90d4c0614610399578063f3f43703146103d157600080fd5b80638da5cb5b146102775780639468cb61146102af57806396e438a1146102c257806398ec97d9146102e2578063b17569961461030257600080fd5b80634d380a0d116100e75780634d380a0d146101b557806353a58de1146101d55780635eb399681461020d5780637edbceb114610242578063888d9bd71461025757600080fd5b8063166bab9514610124578063222be9301461013b578063249d39e914610166578063313dab201461018a5780633ce808fa146101a0575b600080fd5b34801561013057600080fd5b506101396103fe565b005b34801561014757600080fd5b50610150610501565b60405161015d91906111aa565b60405180910390f35b34801561017257600080fd5b5061017c61271081565b60405190815260200161015d565b34801561019657600080fd5b5061017c60025481565b3480156101ac57600080fd5b5061017c600a81565b3480156101c157600080fd5b506101396101d036600461129d565b610724565b3480156101e157600080fd5b5061017c6101f03660046112e5565b600560209081526000928352604080842090915290825290205481565b34801561021957600080fd5b5061022d610228366004611311565b610995565b60405161015d9998979695949392919061132a565b34801561024e57600080fd5b50610139610a7f565b34801561026357600080fd5b5061017c610272366004611394565b610ace565b34801561028357600080fd5b50600054610297906001600160a01b031681565b6040516001600160a01b03909116815260200161015d565b6101396102bd36600461141e565b610cd0565b3480156102ce57600080fd5b506101396102dd366004611311565b610e2c565b3480156102ee57600080fd5b5061017c6102fd366004611440565b610f24565b34801561030e57600080fd5b5061033d61031d3660046112e5565b600660209081526000928352604080842090915290825290205460ff1681565b604051901515815260200161015d565b34801561035957600080fd5b5061017c6101f481565b34801561036f57600080fd5b5061017c60015481565b34801561038557600080fd5b50610139610394366004611311565b610f74565b3480156103a557600080fd5b5061017c6103b43660046112e5565b600460209081526000928352604080842090915290825290205481565b3480156103dd57600080fd5b5061017c6103ec36600461147b565b60076020526000908152604090205481565b6000546001600160a01b03163314610429576040516330cd747160e01b815260040160405180910390fd5b600254600081900361044e57604051630686827b60e51b815260040160405180910390fd5b600060025560405181815233907f41fdd680478135993bc53fb2ffaf9560951b57ef62ff6badd02b61e018b4f17f9060200160405180910390a26000336001600160a01b0316826040515b60006040518083038185875af1925050503d80600081146104d6576040519150601f19603f3d011682016040523d82523d6000602084013e6104db565b606091505b50509050806104fd576040516312171d8360e31b815260040160405180910390fd5b5050565b606060006001805461051391906114b3565b90508067ffffffffffffffff81111561052e5761052e6114cc565b6040519080825280602002602001820160405280156105c257816020015b6105af6040518061012001604052806000815260200160006001600160a01b03168152602001606081526020016000815260200160008152602001600081526020016000815260200160006001600160a01b031681526020016000151581525090565b81526020019060019003908161054c5790505b50915060005b8181101561071f57600360006105df8360016114e2565b815260208082019290925260409081016000208151610120810183528154815260018201546001600160a01b0316938101939093526002810180549192840191610628906114f5565b80601f0160208091040260200160405190810160405280929190818152602001828054610654906114f5565b80156106a15780601f10610676576101008083540402835291602001916106a1565b820191906000526020600020905b81548152906001019060200180831161068457829003601f168201915b5050509183525050600382015460208201526004820154604082015260058201546060820152600682015460808201526007909101546001600160a01b03811660a0830152600160a01b900460ff16151560c090910152835184908390811061070c5761070c61152f565b60209081029190910101526001016105c8565b505090565b600083815260036020526040902060018101546001600160a01b031661075d5760405163c9062f8d60e01b815260040160405180910390fd5b8060040154421015610782576040516366643ff560e11b815260040160405180910390fd5b806005015442106107a657604051636c4b02a360e11b815260040160405180910390fd5b6000848152600460209081526040808320338452909152902054806107de57604051635b07c98960e01b815260040160405180910390fd5b600085815260066020908152604080832033845290915290205460ff16156108195760405163a89ac15160e01b815260040160405180910390fd5b8061082686338787610f24565b1461084457604051633f4d605360e01b815260040160405180910390fd5b6000858152600560209081526040808320338452909152902054600383015485108061086f57508085115b1561088d5760405163c6388ef760e01b815260040160405180910390fd5b600086815260066020818152604080842033808652908352818520805460ff191660011790558a85526005835281852090855290915282208290558401546007850154818811926001600160a01b03919091169190831561091457600687018990556007870180546001600160a01b0319163317905561090d89866114b3565b9050610917565b50835b604080518a8152851515602082015233918c917f18e12105801f19bd11c1eab40db783709bb72a09bef3a44bf2062be4963922d9910160405180910390a383801561096a57506001600160a01b03831615155b156109795761097983836110d2565b80156109895761098933826110d2565b50505050505050505050565b60036020526000908152604090208054600182015460028301805492936001600160a01b03909216926109c7906114f5565b80601f01602080910402602001604051908101604052809291908181526020018280546109f3906114f5565b8015610a405780601f10610a1557610100808354040283529160200191610a40565b820191906000526020600020905b815481529060010190602001808311610a2357829003601f168201915b50505060038401546004850154600586015460068701546007909701549596929591945092506001600160a01b0381169060ff600160a01b9091041689565b3360009081526007602052604081205490819003610ab057604051630686827b60e51b815260040160405180910390fd5b33600081815260076020526040808220829055519091908390610499565b600083600003610af05760405162bfc92160e01b815260040160405180910390fd5b600a831080610aff5750600a82105b15610b1d5760405163660af27960e01b815260040160405180910390fd5b60018054906000610b2d83611545565b9091555090506000610b3f84426114e2565b90506000610b4d84836114e2565b9050604051806101200160405280848152602001336001600160a01b0316815260200189898080601f016020809104026020016040519081016040528093929190818152602001838380828437600092018290525093855250505060208083018a90526040808401879052606084018690526080840183905260a0840183905260c0909301829052868252600381529082902083518155908301516001820180546001600160a01b0319166001600160a01b03909216919091179055908201516002820190610c1c90826115a5565b50606082015160038201556080820151600482015560a0820151600582015560c0820151600682015560e082015160079091018054610100909301511515600160a01b026001600160a81b03199093166001600160a01b0390921691909117919091179055604051339084907f89cf638475c28171cba387d4545004d78061ba89bbb5a1306e51294dea69dbf590610cbd908c908c908c9089908990611664565b60405180910390a3505095945050505050565b600082815260036020526040902060018101546001600160a01b0316610d095760405163c9062f8d60e01b815260040160405180910390fd5b80600401544210610d2d57604051631164ebab60e01b815260040160405180910390fd5b8060030154341015610d6557600381015460405163ea691a4b60e01b8152600481019190915234602482015260440160405180910390fd5b81610d8357604051631c37cddf60e21b815260040160405180910390fd5b600083815260046020908152604080832033845290915290205415610dbb576040516317fd8aab60e31b815260040160405180910390fd5b60008381526004602090815260408083203380855290835281842086905586845260058352818420818552835292819020349081905581518681529283015285917fac0361642c7caf4d76d0e2dfbe38804253aedd43a560146470da108817ceb405910160405180910390a3505050565b600081815260036020526040902060018101546001600160a01b0316610e655760405163c9062f8d60e01b815260040160405180910390fd5b8060050154421015610e8a57604051631a6031a360e31b815260040160405180910390fd5b600082815260056020908152604080832033845290915281205490819003610ec557604051630686827b60e51b815260040160405180910390fd5b600083815260056020908152604080832033808552908352818420939093555183815285917fb3a65d70bc5db5a103d2fdc1dd4cc9e2d57b146424cde978e6ec4a287df93f4a910160405180910390a3610f1f33826110d2565b505050565b6040805160208082019690965260609490941b6bffffffffffffffffffffffff19168482015260548401929092526074808401919091528151808403909101815260949092019052805191012090565b600081815260036020526040902060018101546001600160a01b0316610fad5760405163c9062f8d60e01b815260040160405180910390fd5b8060050154421015610fd257604051631a6031a360e31b815260040160405180910390fd5b6007810154600160a01b900460ff1615610ffe5760405162560ff960e81b815260040160405180910390fd5b60078101805460ff60a01b1916600160a01b179055600681015460006127106110296101f4846116ab565b61103391906116c2565b9050600061104182846114b3565b9050811561106157816002600082825461105b91906114e2565b90915550505b600784015460408051838152602081018590526001600160a01b039092169187917ffa62dcc0b1a0f26f793d620009997a7bb574618341f06dcfbd3f22f0f5493674910160405180910390a380156110cb5760018401546110cb906001600160a01b0316826110d2565b5050505050565b6000826001600160a01b03168261c35090604051600060405180830381858888f193505050503d8060008114611124576040519150601f19603f3d011682016040523d82523d6000602084013e611129565b606091505b5050905080610f1f576001600160a01b0383166000908152600760205260408120805484929061115a9084906114e2565b9091555050505050565b6000815180845260005b8181101561118a5760208185018101518683018201520161116e565b506000602082860101526020601f19601f83011685010191505092915050565b6000602082016020835280845180835260408501915060408160051b86010192506020860160005b8281101561129157603f19878603018452815180518652602081015161120360208801826001600160a01b03169052565b506040810151610120604088015261121f610120880182611164565b9050606082015160608801526080820151608088015260a082015160a088015260c082015160c088015260e082015161126360e08901826001600160a01b03169052565b50610100820151915061127b61010088018315159052565b95505060209384019391909101906001016111d2565b50929695505050505050565b6000806000606084860312156112b257600080fd5b505081359360208301359350604090920135919050565b80356001600160a01b03811681146112e057600080fd5b919050565b600080604083850312156112f857600080fd5b82359150611308602084016112c9565b90509250929050565b60006020828403121561132357600080fd5b5035919050565b8981526001600160a01b0389166020820152610120604082018190526000906113559083018a611164565b606083019890985250608081019590955260a085019390935260c08401919091526001600160a01b031660e08301521515610100909101529392505050565b6000806000806000608086880312156113ac57600080fd5b853567ffffffffffffffff8111156113c357600080fd5b8601601f810188136113d457600080fd5b803567ffffffffffffffff8111156113eb57600080fd5b8860208284010111156113fd57600080fd5b60209182019990985090870135966040810135965060600135945092505050565b6000806040838503121561143157600080fd5b50508035926020909101359150565b6000806000806080858703121561145657600080fd5b84359350611466602086016112c9565b93969395505050506040820135916060013590565b60006020828403121561148d57600080fd5b611496826112c9565b9392505050565b634e487b7160e01b600052601160045260246000fd5b818103818111156114c6576114c661149d565b92915050565b634e487b7160e01b600052604160045260246000fd5b808201808211156114c6576114c661149d565b600181811c9082168061150957607f821691505b60208210810361152957634e487b7160e01b600052602260045260246000fd5b50919050565b634e487b7160e01b600052603260045260246000fd5b6000600182016115575761155761149d565b5060010190565b601f821115610f1f57806000526020600020601f840160051c810160208510156115855750805b601f840160051c820191505b818110156110cb5760008155600101611591565b815167ffffffffffffffff8111156115bf576115bf6114cc565b6115d3816115cd84546114f5565b8461155e565b6020601f82116001811461160757600083156115ef5750848201515b600019600385901b1c1916600184901b1784556110cb565b600084815260208120601f198516915b828110156116375787850151825560209485019460019092019101611617565b50848210156116555786840151600019600387901b60f8161c191681555b50505050600190811b01905550565b60808152846080820152848660a0830137600060a08683010152600060a0601f19601f88011683010190508460208301528360408301528260608301529695505050505050565b80820281158282048414176114c6576114c661149d565b6000826116df57634e487b7160e01b600052601260045260246000fd5b50049056fea26469706673582212201a0a666230edc918df646c03ca9c8e806af4f6c7328b147699dc4f785e543adb64736f6c634300081c0033" as const;
