// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface ITwinPool {
    function currentCumulative() external view returns (uint256);
    function spotPrice() external view returns (uint256);
}

/// @title TwapOracle — time-weighted average price reader for TwinPool.
/// @notice Anyone may call `update` to checkpoint a pool's cumulative price.
///         `twap` then averages the cumulative counter between the oldest
///         checkpoint still inside the requested window and "now", which makes
///         the reading expensive to manipulate with a single block's trade.
contract TwapOracle {
    struct Observation {
        uint32 timestamp;
        uint256 cumulative;
    }

    uint256 public constant MAX_OBSERVATIONS = 24;

    mapping(address => Observation[]) public observations;

    event Updated(address indexed pool, uint32 timestamp, uint256 cumulative);

    function observationCount(address pool) external view returns (uint256) {
        return observations[pool].length;
    }

    /// @notice Checkpoint the pool's current cumulative price.
    function update(address pool) external {
        Observation[] storage obs = observations[pool];
        uint32 ts = uint32(block.timestamp);
        if (obs.length > 0 && obs[obs.length - 1].timestamp == ts) return;
        uint256 cum = ITwinPool(pool).currentCumulative();
        obs.push(Observation({timestamp: ts, cumulative: cum}));
        if (obs.length > MAX_OBSERVATIONS) {
            // Drop the oldest half; the window logic only needs recent points.
            uint256 drop = obs.length - MAX_OBSERVATIONS / 2;
            for (uint256 i = 0; i + drop < obs.length; i++) {
                obs[i] = obs[i + drop];
            }
            for (uint256 i = 0; i < drop; i++) obs.pop();
        }
        emit Updated(pool, ts, cum);
    }

    /// @notice TWAP of quote-per-base (scaled 1e18) over the last `window`
    ///         seconds. Falls back to spot when there is not enough history.
    function twap(address pool, uint32 window) external view returns (uint256) {
        Observation[] storage obs = observations[pool];
        if (obs.length == 0) return ITwinPool(pool).spotPrice();
        uint32 nowTs = uint32(block.timestamp);
        uint256 cumNow = ITwinPool(pool).currentCumulative();
        uint32 target = window >= nowTs ? 0 : nowTs - window;
        // Oldest observation at or before the window start, else the earliest.
        Observation memory start = obs[0];
        for (uint256 i = 0; i < obs.length; i++) {
            if (obs[i].timestamp <= target) {
                start = obs[i];
            } else {
                break;
            }
        }
        if (nowTs <= start.timestamp) return ITwinPool(pool).spotPrice();
        return (cumNow - start.cumulative) / uint256(nowTs - start.timestamp);
    }
}
