// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title TwinPool — a small constant-product AMM pool for one token pair.
/// @notice Original implementation for the HSK Horizon demo. Two instances of
///         this contract are deployed for the same pair so the agent can watch
///         both venues and trade the spread between them. The pool accumulates
///         cumulative prices so an external TWAP oracle can average them.
///         Liquidity shares are tracked internally (no separate LP token) to
///         keep the demo surface small.
contract TwinPool {
    uint256 public constant FEE_NUMERATOR = 997; // 0.3% swap fee
    uint256 public constant FEE_DENOMINATOR = 1000;

    address public immutable tokenBase;
    address public immutable tokenQuote;

    uint256 public reserveBase;
    uint256 public reserveQuote;

    // LP bookkeeping
    uint256 public totalShares;
    mapping(address => uint256) public sharesOf;

    // TWAP accumulation: sum of spot price (quote per base, scaled 1e18)
    // multiplied by seconds elapsed, Uniswap-V2 style.
    uint256 public priceCumulativeLast;
    uint32 public lastTimestamp;

    event LiquidityAdded(address indexed provider, uint256 amountBase, uint256 amountQuote, uint256 shares);
    event LiquidityRemoved(address indexed provider, uint256 amountBase, uint256 amountQuote, uint256 shares);
    event Swap(address indexed trader, address indexed tokenIn, uint256 amountIn, uint256 amountOut);

    constructor(address base_, address quote_) {
        tokenBase = base_;
        tokenQuote = quote_;
        lastTimestamp = uint32(block.timestamp);
    }

    /// @notice Spot price of base denominated in quote, scaled by 1e18.
    function spotPrice() public view returns (uint256) {
        if (reserveBase == 0) return 0;
        return (reserveQuote * 1e18) / reserveBase;
    }

    /// @notice Cumulative price as if accumulated up to the current block.
    function currentCumulative() public view returns (uint256) {
        uint256 cum = priceCumulativeLast;
        uint32 ts = uint32(block.timestamp);
        if (ts > lastTimestamp && reserveBase > 0) {
            cum += spotPrice() * uint256(ts - lastTimestamp);
        }
        return cum;
    }

    function _accumulate() internal {
        uint32 ts = uint32(block.timestamp);
        if (ts > lastTimestamp && reserveBase > 0) {
            priceCumulativeLast += spotPrice() * uint256(ts - lastTimestamp);
        }
        lastTimestamp = ts;
    }

    function addLiquidity(uint256 amountBase, uint256 amountQuote) external returns (uint256 shares) {
        require(amountBase > 0 && amountQuote > 0, "zero");
        _accumulate();
        IERC20Like(tokenBase).transferFrom(msg.sender, address(this), amountBase);
        IERC20Like(tokenQuote).transferFrom(msg.sender, address(this), amountQuote);
        if (totalShares == 0) {
            shares = _sqrt(amountBase * amountQuote);
        } else {
            uint256 shareBase = (amountBase * totalShares) / reserveBase;
            uint256 shareQuote = (amountQuote * totalShares) / reserveQuote;
            shares = shareBase < shareQuote ? shareBase : shareQuote;
        }
        require(shares > 0, "dust");
        reserveBase += amountBase;
        reserveQuote += amountQuote;
        totalShares += shares;
        sharesOf[msg.sender] += shares;
        emit LiquidityAdded(msg.sender, amountBase, amountQuote, shares);
    }

    function removeLiquidity(uint256 shares) external returns (uint256 amountBase, uint256 amountQuote) {
        require(sharesOf[msg.sender] >= shares && shares > 0, "shares");
        _accumulate();
        amountBase = (shares * reserveBase) / totalShares;
        amountQuote = (shares * reserveQuote) / totalShares;
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        reserveBase -= amountBase;
        reserveQuote -= amountQuote;
        IERC20Like(tokenBase).transfer(msg.sender, amountBase);
        IERC20Like(tokenQuote).transfer(msg.sender, amountQuote);
        emit LiquidityRemoved(msg.sender, amountBase, amountQuote, shares);
    }

    /// @notice Quote a swap without executing it.
    function quoteOut(address tokenIn, uint256 amountIn) public view returns (uint256) {
        require(tokenIn == tokenBase || tokenIn == tokenQuote, "token");
        (uint256 rIn, uint256 rOut) = tokenIn == tokenBase
            ? (reserveBase, reserveQuote)
            : (reserveQuote, reserveBase);
        require(rIn > 0 && rOut > 0, "empty");
        uint256 inWithFee = amountIn * FEE_NUMERATOR;
        return (inWithFee * rOut) / (rIn * FEE_DENOMINATOR + inWithFee);
    }

    /// @notice Execute a swap. `minOut` is the caller's slippage guard.
    function swap(address tokenIn, uint256 amountIn, uint256 minOut) external returns (uint256 amountOut) {
        require(amountIn > 0, "zero");
        amountOut = quoteOut(tokenIn, amountIn);
        require(amountOut >= minOut, "slippage");
        require(amountOut > 0, "dust out");
        _accumulate();
        address tokenOut = tokenIn == tokenBase ? tokenQuote : tokenBase;
        IERC20Like(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        if (tokenIn == tokenBase) {
            reserveBase += amountIn;
            reserveQuote -= amountOut;
        } else {
            reserveQuote += amountIn;
            reserveBase -= amountOut;
        }
        IERC20Like(tokenOut).transfer(msg.sender, amountOut);
        emit Swap(msg.sender, tokenIn, amountIn, amountOut);
    }

    function _sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        y = x;
        uint256 z = (x + 1) / 2;
        while (z < y) {
            y = z;
            z = (x / z + z) / 2;
        }
    }
}
