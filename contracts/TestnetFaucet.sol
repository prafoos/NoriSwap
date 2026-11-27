// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IMintableTestToken {
    function mint(address to, uint256 amount) external;
}

contract TestnetFaucet {
    error InvalidConfiguration();
    error CooldownActive(uint256 availableAt);

    IMintableTestToken public immutable token;
    uint256 public immutable claimAmount;
    uint256 public immutable cooldown;
    mapping(address account => uint256 timestamp) public lastClaimAt;

    event Claimed(address indexed account, uint256 amount, uint256 nextClaimAt);

    constructor(address token_, uint256 claimAmount_, uint256 cooldown_) {
        if (token_ == address(0) || claimAmount_ == 0 || cooldown_ == 0) {
            revert InvalidConfiguration();
        }
        token = IMintableTestToken(token_);
        claimAmount = claimAmount_;
        cooldown = cooldown_;
    }

    function claim() external {
        uint256 lastClaim = lastClaimAt[msg.sender];
        uint256 availableAt = lastClaim + cooldown;
        if (lastClaim != 0 && block.timestamp < availableAt) {
            revert CooldownActive(availableAt);
        }

        uint256 nextClaimAt = block.timestamp + cooldown;
        lastClaimAt[msg.sender] = block.timestamp;
        token.mint(msg.sender, claimAmount);
        emit Claimed(msg.sender, claimAmount, nextClaimAt);
    }
}
