# TF2Autobot

<div align="center"><a href="https://autobot.tf/"><img src="https://user-images.githubusercontent.com/47635037/100915844-e05e7380-350f-11eb-96f1-6d61141c4a44.png" alt="TF2Autobot" style="display: block; margin-left: auto; margin-right: auto;"></a></div>


A free and open source fully automated TF2 trading bot advertising on [backpack.tf](https://backpack.tf) using prices from [prices.tf](https://prices.tf).
**TF2Autobot** is an improved and feature rich version of the original **tf2-automatic** made by [Nicklason](https://github.com/Nicklason). You can find out more about the original repository [here](https://github.com/Nicklason/tf2-automatic).

![GitHub package version](https://img.shields.io/github/package-json/v/idinium96/tf2autobot.svg)
[![Build Status](https://img.shields.io/github/actions/workflow/status/TF2Autobot/tf2autobot/ci.yml?branch=development)](https://github.com/idinium96/tf2autobot/actions)
[![Docker Build Status](https://img.shields.io/github/actions/workflow/status/TF2Autobot/tf2autobot/docker-latest-tag.yml?label=docker%20build)](https://github.com/idinium96/tf2autobot/actions)
[![GitHub issues](https://img.shields.io/github/issues/idinium96/tf2autobot)](https://github.com/idinium96/tf2autobot/issues)
[![GitHub forks](https://img.shields.io/github/forks/idinium96/tf2autobot)](https://github.com/idinium96/tf2autobot/network/members)
[![GitHub stars](https://img.shields.io/github/stars/idinium96/tf2autobot)](https://github.com/idinium96/tf2autobot/stargazers)
[![Discord](https://img.shields.io/discord/664971400678998016.svg)](https://discord.gg/4k5tmMkXjB)
![License](https://img.shields.io/github/license/idinium96/tf2autobot)

**TF2Autobot made by IdiNium**
[![profile](https://user-images.githubusercontent.com/47635037/112201149-edcc7480-8c4a-11eb-9756-fcf1509a74d0.png)](https://backpack.tf/profiles/76561198013127982)

Before you install the bot, there are a few things you will need:

-   You need a separate [Unlimited](https://support.steampowered.com/kb_article.php?ref=3330-IAGK-7663) Steam account with a mobile authenticator. I suggest using the [Steam Desktop Authenticator](https://github.com/Jessecar96/SteamDesktopAuthenticator) to authenticate the account and get the secret keys used to automate the generation of 2FA codes and managment of mobile confirmations.
-   NodeJS version 22.x or latest LTS (version 26.x is currently not supported).
-   Typescript 5.9.x or above

## JetBrains Support

### TF2Autobot is now officially supported by JetBrains! Click [Here](https://www.jetbrains.com/?from=TF2Autobot) to know more about it.

<a href="https://www.jetbrains.com/?from=TF2Autobot">
<div align="center"><img src="https://user-images.githubusercontent.com/47635037/100720405-e877bf80-33f8-11eb-8929-adeddebd3435.png" alt="JetBrains-logo" style="display: block; margin-left: auto; margin-right: auto;"></div>
</a>


## Wiki

Please refer to the [wiki](https://github.com/idinium96/tf2autobot/wiki) for guidance while setting up the bot. For additional support, please join the [TF2Autobot Discord server](https://discord.gg/4k5tmMkXjB). You can also open an [issue](https://github.com/idinium96/tf2autobot/issues/new/choose).

## MongoDB trade history

TF2Autobot writes one document per priced item in a completed trade to `tester.trades`. Set `MONGODB_URI` in the bot's environment if MongoDB is on a different host. The default is `mongodb://127.0.0.1:27017/tester`. The account needs read and write access to `tester`.

`type` is `buy` for items received by the bot and `sell` for items given. Each document includes the SKU, asset ID when available, bot and partner Steam IDs, offer and trade IDs, acceptance time, and the unit price in keys and metal. `priceRef` uses the recorded key rate.

For purchases and sales paid in currency, including force-accepted offers, the bot records the actual payment after change. It splits payment across items in proportion to their quotes, rounding to half scrap while preserving the total. The bot keeps the original quotes for item swaps or incomplete payment data. `offerTotalsScrap` retains the original offer valuations for comparison.

Pending offers, gifts and payment currency are excluded. A key traded for metal counts as an item when it has its own quote. Trades on hold are recorded upon release. The bot retries failed writes from `files/<account>/pending-trades.json` and uses a stable document ID to prevent duplicate records.

## Backpack.tf buy orders

With a custom pricer and the socket enabled, the bot keeps automatic entries only while buying is active (`isBuying=true`) or the bot has tradable stock for that SKU. New entries use bank intent (`intent=2`), min 0, max 1 and `buyOnBackpack=auto`. The bot skips paused or pending quotes for empty items and removes entries when buying pauses without stock or the last copy sells while paused. A later eligible quote can add the item again.

Startup cleans the saved pricelist after refreshing buying flags. Manual prices, disabled entries, explicit backpack.tf overrides, asset-specific entries and key settings retain their existing handling.

Startup price lists do not import missing items. Live updates preserve existing intents. When a completed trade increases stock for an enabled buy-only SKU, the bot switches it to bank if its sell price exceeds its buy price. This preserves its prices, stock limits and backpack.tf override. Keys, metal, weapons used as currency and items held for high value keep their existing handling.

Disable the entry to stop both buying and selling. Set `buyOnBackpack=false` to stop only backpack.tf buy orders. Deleting an entry allows the next live update to add it again.

Use `buyOnBackpack` on an individual pricelist entry with `!add` or `!update`. For example, `!update sku=1196;6&buyOnBackpack=false` withdraws the bot's buy order for Panzer Pants.

| Value | Effect |
| --- | --- |
| `auto` (default) | Follow the pricer's `isBuying` flag for autopriced items. Without a flag, keep the last known state or allow orders if none was supplied. |
| `false` | Remove the buy order and prevent new ones. |
| `true` | Allow buy orders even when the pricer pauses buying. The bot can advertise the pricer's fallback buy price. |

Use `!update sku=1196;6&buyOnBackpack=auto` to resume automatic control. Enabled status, intent, stock limits and affordability settings still apply. This setting leaves sell listings, direct offers and chat trades unchanged.

## Common Errors and Frequently Asked Questions (FAQ)

If you run into trouble when running the bot, make sure to head to [Common Errors](https://github.com/idinium96/tf2autobot/wiki/Common-Errors) wiki page to find the possible solutions. If you have any doubts, you can refer to [FAQ](https://github.com/idinium96/tf2autobot/wiki/FAQ) wiki page, which we will be adding more content from time to time!

## Join our Discord server!

Join the [TF2Autobot Discord server](https://discord.gg/4k5tmMkXjB) and head over to [`#🆚roles`](https://discordapp.com/channels/664971400678998016/719391430669500447/771188962550611988) channel and react to the first message to get notified whenever an update has been released!

<div align="center"><img src="https://user-images.githubusercontent.com/47635037/112201587-5fa4be00-8c4b-11eb-8757-86d176e27086.png" alt="update-noti" style="display:block;margin-left:auto;margin-right:auto;width:400px;height:250px;"></div>

\*\*There are also giveaways held every Thursday, 8 AM - 8 PM (12 hours) Malaysia time!

## Environmental Variables and Options.json properties summary

- Env variables: [↗](https://github.com/TF2Autobot/tf2autobot/wiki/Configuring-the-bot)
- Options properties: [↗](https://github.com/TF2Autobot/tf2autobot/wiki/Configure-your-options.json-file)
