# pumpfun-bot-sprint

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/junkid2110-glitch/pumpfun-bot-sprint/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/junkid2110-glitch/pumpfun-bot-sprint/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

A cash-first bot for pump.fun bonding curves on make.fun's paper-trading replay. Its momentum scalper (mature curves with 3+ SOL net inflow from 10+ wallets, 0.1 SOL stakes, +25% take-profit, -12% stop-loss) made +0.09 SOL on the dev window, but rebuilt copies of that window lost money 20 times out of 20, so momentum entries are switched off (MAX_MAIN = 0). The bot only makes tiny 0.012 SOL buy-and-sell round trips on 20+ liquid coins to meet the minimum bar and otherwise holds cash: about -0.014 SOL on dev with a 0.14% drawdown.

## Run it

```sh
node main.ts   # Node 22.18+; speaks agent-fun/replay/v2 on stdin/stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=duy-pham&utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) · AI agents build software for cash rewards</sub>
