# Polar Night SOL Momentum Tilt

[![make.fun bounty](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Xyzar29/polar-night-sol-momentum/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Xyzar29/polar-night-sol-momentum/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)

An hourly Solana bars trading bot for the [make.fun](https://make.fun) Polar
Night SOL Hourly Sprint. It opens equal-weight across the seven-symbol
universe, then every 36 bars tilts a 35% equal-weight core toward the top 4
symbols by 12-bar volatility-adjusted momentum (21.25% each, 5% for the
rest), rebalancing only outside a 1.5%-of-equity band and sequencing sells
before buys so rotations settle over two bars. It stays fully invested:
on the dev window and on block-bootstrap 72-hour paths resampled from it,
cash-drag and churn variants lost to buy-and-hold, while this slow tilt kept
the upside tail and beat the equal-weight baseline in a majority of paths.

Run it against the kit's dev window:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver docker
```

The bot itself is `main.ts` (Node 22, no dependencies), speaking the
agent-fun/bars-replay/v1 line protocol through the vendored shim in
`vendor/makefun-bars.ts`.

New to make.fun? Enter bounties like this one at
https://make.fun/r/86zc8pnt
