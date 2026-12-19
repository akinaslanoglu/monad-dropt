// OTOMATİK ÜRETİLDİ — scripts/compile.mjs (solc 0.8.28+commit.7893614a.Emscripten.clang, evm: paris)
// Elle düzenleme; kontratı değiştirdiysen `npm run compile` çalıştır.
export const DROPT_ABI = [
  {
    "inputs": [],
    "stateMutability": "nonpayable",
    "type": "constructor"
  },
  {
    "inputs": [],
    "name": "DurationTooShort",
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
    "name": "InsufficientPayment",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidPrice",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "InvalidQuantity",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "LotNotFound",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotOwner",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotSeller",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "SoldOut",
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
        "name": "lotId",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "buyer",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "price",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "fee",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "remainingQty",
        "type": "uint256"
      }
    ],
    "name": "ItemPurchased",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "lotId",
        "type": "uint256"
      }
    ],
    "name": "LotClosed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "lotId",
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
        "internalType": "enum DroptDutch.SaleMode",
        "name": "mode",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "startPrice",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "floorPrice",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "duration",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint256",
        "name": "quantity",
        "type": "uint256"
      }
    ],
    "name": "LotCreated",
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
    "name": "MIN_DURATION",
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
        "name": "lotId",
        "type": "uint256"
      }
    ],
    "name": "buyNow",
    "outputs": [],
    "stateMutability": "payable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "lotId",
        "type": "uint256"
      }
    ],
    "name": "closeLot",
    "outputs": [],
    "stateMutability": "nonpayable",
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
        "internalType": "enum DroptDutch.SaleMode",
        "name": "mode",
        "type": "uint8"
      },
      {
        "internalType": "uint256",
        "name": "startPriceWei",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "floorPriceWei",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "durationSeconds",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "quantity",
        "type": "uint256"
      }
    ],
    "name": "createLot",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "lotId",
        "type": "uint256"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "getAllLots",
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
            "internalType": "enum DroptDutch.SaleMode",
            "name": "mode",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "startPrice",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "floorPrice",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "startTime",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "duration",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "initialQty",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "remainingQty",
            "type": "uint256"
          },
          {
            "internalType": "uint256",
            "name": "grossSales",
            "type": "uint256"
          },
          {
            "internalType": "bool",
            "name": "active",
            "type": "bool"
          }
        ],
        "internalType": "struct DroptDutch.Lot[]",
        "name": "all",
        "type": "tuple[]"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "lotId",
        "type": "uint256"
      }
    ],
    "name": "getCurrentPrice",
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
    "name": "lots",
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
        "internalType": "enum DroptDutch.SaleMode",
        "name": "mode",
        "type": "uint8"
      },
      {
        "internalType": "uint256",
        "name": "startPrice",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "floorPrice",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "startTime",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "duration",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "initialQty",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "remainingQty",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "grossSales",
        "type": "uint256"
      },
      {
        "internalType": "bool",
        "name": "active",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "nextLotId",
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
    "name": "withdrawTreasury",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  }
] as const;

export const DROPT_BYTECODE = "0x608060405260018055348015601357600080fd5b50600080546001600160a01b0319163317905561116f806100356000396000f3fe6080604052600436106100c25760003560e01c80638e3bea6f1161007f578063c55d0f5611610059578063c55d0f56146101d2578063d666f29e146101f2578063e72575f914610208578063f1648e841461022857600080fd5b80638e3bea6f14610185578063b6a6d177146101a7578063bf333f2c146101bc57600080fd5b806308a0f32f146100c75780630aea18fc146100dc578063166bab951461010f578063249d39e914610124578063313dab201461013a5780638da5cb5b1461014d575b600080fd5b6100da6100d5366004610bf4565b610260565b005b3480156100e857600080fd5b506100fc6100f7366004610c21565b6103f7565b6040519081526020015b60405180910390f35b34801561011b57600080fd5b506100da610647565b34801561013057600080fd5b506100fc61271081565b34801561014657600080fd5b50476100fc565b34801561015957600080fd5b5060005461016d906001600160a01b031681565b6040516001600160a01b039091168152602001610106565b34801561019157600080fd5b5061019a6106cf565b6040516101069190610d47565b3480156101b357600080fd5b506100fc600f81565b3480156101c857600080fd5b506100fc6101f481565b3480156101de57600080fd5b506100fc6101ed366004610bf4565b6108d2565b3480156101fe57600080fd5b506100fc60015481565b34801561021457600080fd5b506100da610223366004610bf4565b610970565b34801561023457600080fd5b50610248610243366004610bf4565b610a08565b6040516101069c9b9a99989796959493929190610e56565b6000818152600260205260408120805490910361029057604051632fa05a2d60e21b815260040160405180910390fd5b600b81015460ff1615806102a657506009810154155b156102c4576040516352df9fe560e01b815260040160405180910390fd5b60006102cf836108d2565b9050803410156102ff5760405163b99e2ab760e01b81526004810182905234602482015260440160405180910390fd5b6000600183600901546103129190610eec565b600984018190559050600081900361033157600b8301805460ff191690555b8183600a0160008282546103459190610f05565b909155506000905061271061035c6101f485610f18565b6103669190610f2f565b905060006103748285610eec565b600186015490915061038f906001600160a01b031682610afe565b833411156103aa576103aa336103a58634610eec565b610afe565b6040805185815260208101849052908101849052339087907fd05d394efceb83a0d2d701ba83941954893931d283f941ff5c61964bc5d799aa9060600160405180910390a3505050505050565b60008385116104185760405162bfc92160e01b815260040160405180910390fd5b816000036104395760405163524f409b60e01b815260040160405180910390fd5b600f83101561045b576040516325c3636760e01b815260040160405180910390fd5b6001805490600061046b83610f51565b919050559050604051806101800160405280828152602001336001600160a01b0316815260200189898080601f0160208091040260200160405190810160405280939291908181526020018383808284376000920191909152505050908252506020018760018111156104e0576104e0610d0f565b8152602080820188905260408083018890524260608401526080830187905260a0830186905260c08301869052600060e084018190526001610100909401849052858152600280845290829020855181559285015193830180546001600160a01b0319166001600160a01b039095169490941790935583015190918201906105689082611008565b50606082015160038201805460ff19166001838181111561058b5761058b610d0f565b02179055506080820151600482015560a0820151600582015560c0820151600682015560e0820151600782015561010082015160088201556101208201516009820155610140820151600a82015561016090910151600b909101805460ff1916911515919091179055604051339082907f96c6a731623b107f4618f9b14903905e340248d2a15c5236f4db27f3ffac3a9490610634908c908c908c908c908c908c908c906110c7565b60405180910390a3979650505050505050565b6000546001600160a01b03163314610672576040516330cd747160e01b815260040160405180910390fd5b600054479061068a906001600160a01b031682610afe565b6000546040518281526001600160a01b03909116907f41fdd680478135993bc53fb2ffaf9560951b57ef62ff6badd02b61e018b4f17f9060200160405180910390a250565b60606000600180546106e19190610eec565b90508067ffffffffffffffff8111156106fc576106fc610f6a565b60405190808252806020026020018201604052801561073557816020015b610722610b77565b81526020019060019003908161071a5790505b50915060005b818110156108cd5760026000610752836001610f05565b815260208082019290925260409081016000208151610180810183528154815260018201546001600160a01b031693810193909352600281018054919284019161079b90610f80565b80601f01602080910402602001604051908101604052809291908181526020018280546107c790610f80565b80156108145780601f106107e957610100808354040283529160200191610814565b820191906000526020600020905b8154815290600101906020018083116107f757829003601f168201915b5050509183525050600382015460209091019060ff16600181111561083b5761083b610d0f565b600181111561084c5761084c610d0f565b815260048201546020820152600582015460408201526006820154606082015260078201546080820152600882015460a0820152600982015460c0820152600a82015460e0820152600b9091015460ff1615156101009091015283518490839081106108ba576108ba611123565b602090810291909101015260010161073b565b505090565b60008181526002602052604081208054820361090157604051632fa05a2d60e21b815260040160405180910390fd5b60008160060154426109139190610eec565b90508160070154811061092b57506005015492915050565b816007015481836005015484600401546109459190610eec565b61094f9190610f18565b6109599190610f2f565b82600401546109689190610eec565b949350505050565b600081815260026020526040812080549091036109a057604051632fa05a2d60e21b815260040160405180910390fd5b60018101546001600160a01b031633146109cd57604051635ec8235160e01b815260040160405180910390fd5b600b8101805460ff1916905560405182907f77bb862977b376a4dab1fb2fc9488d0749c452e7f77a6e7985fc65177bf9f26090600090a25050565b600260208190526000918252604090912080546001820154928201805491936001600160a01b03169291610a3b90610f80565b80601f0160208091040260200160405190810160405280929190818152602001828054610a6790610f80565b8015610ab45780601f10610a8957610100808354040283529160200191610ab4565b820191906000526020600020905b815481529060010190602001808311610a9757829003601f168201915b50505060038401546004850154600586015460068701546007880154600889015460098a0154600a8b0154600b909b0154999a60ff9788169a96995094975092959194909391168c565b6000826001600160a01b03168260405160006040518083038185875af1925050503d8060008114610b4b576040519150601f19603f3d011682016040523d82523d6000602084013e610b50565b606091505b5050905080610b72576040516312171d8360e31b815260040160405180910390fd5b505050565b6040518061018001604052806000815260200160006001600160a01b031681526020016060815260200160006001811115610bb457610bb4610d0f565b8152602001600081526020016000815260200160008152602001600081526020016000815260200160008152602001600081526020016000151581525090565b600060208284031215610c0657600080fd5b5035919050565b803560028110610c1c57600080fd5b919050565b600080600080600080600060c0888a031215610c3c57600080fd5b873567ffffffffffffffff811115610c5357600080fd5b8801601f81018a13610c6457600080fd5b803567ffffffffffffffff811115610c7b57600080fd5b8a6020828401011115610c8d57600080fd5b602091820198509650610ca1908901610c0d565b96999598509596604081013596506060810135956080820135955060a0909101359350915050565b6000815180845260005b81811015610cef57602081850181015186830182015201610cd3565b506000602082860101526020601f19601f83011685010191505092915050565b634e487b7160e01b600052602160045260246000fd5b60028110610d4357634e487b7160e01b600052602160045260246000fd5b9052565b6000602082016020835280845180835260408501915060408160051b86010192506020860160005b82811015610e4a57603f198786030184528151805186526020810151610da060208801826001600160a01b03169052565b5060408101516101806040880152610dbc610180880182610cc9565b90506060820151610dd06060890182610d25565b506080820151608088015260a082015160a088015260c082015160c088015260e082015160e08801526101008201516101008801526101208201516101208801526101408201516101408801526101608201519150610e3461016088018315159052565b9550506020938401939190910190600101610d6f565b50929695505050505050565b8c81526001600160a01b038c16602082015261018060408201819052600090610e819083018d610cc9565b9050610e90606083018c610d25565b608082019990995260a081019790975260c087019590955260e0860193909352610100850191909152610120840152610140830152151561016090910152949350505050565b634e487b7160e01b600052601160045260246000fd5b81810381811115610eff57610eff610ed6565b92915050565b80820180821115610eff57610eff610ed6565b8082028115828204841417610eff57610eff610ed6565b600082610f4c57634e487b7160e01b600052601260045260246000fd5b500490565b600060018201610f6357610f63610ed6565b5060010190565b634e487b7160e01b600052604160045260246000fd5b600181811c90821680610f9457607f821691505b602082108103610fb457634e487b7160e01b600052602260045260246000fd5b50919050565b601f821115610b7257806000526020600020601f840160051c81016020851015610fe15750805b601f840160051c820191505b818110156110015760008155600101610fed565b5050505050565b815167ffffffffffffffff81111561102257611022610f6a565b611036816110308454610f80565b84610fba565b6020601f82116001811461106a57600083156110525750848201515b600019600385901b1c1916600184901b178455611001565b600084815260208120601f198516915b8281101561109a578785015182556020948501946001909201910161107a565b50848210156110b85786840151600019600387901b60f8161c191681555b50505050600190811b01905550565b60c081528660c0820152868860e0830137600060e08883010152600060e0601f19601f8a011683010190506110ff6020830188610d25565b8560408301528460608301528360808301528260a083015298975050505050505050565b634e487b7160e01b600052603260045260246000fdfea2646970667358221220b46ef00868d68dcdc6cef3ab1caf818f4168e4dd768b33cc56157b30ccc8119164736f6c634300081c0033" as const;
