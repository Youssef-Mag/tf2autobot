import TradeOfferManager, { OfferData, TradeOffer } from '@tf2autobot/tradeoffer-manager';
import Currencies from '@tf2autobot/tf2-currencies';
import Bot from '../../../Bot';
import Inventory from '../../../Inventory';
import Pricelist from '../../../Pricelist';
import log from '../../../../lib/logger';

export interface TradeDocument {
    _id: string;
    offerId: string;
    tradeId: string | null;
    botSteamId: string;
    partnerSteamId: string;
    acceptedAt: Date;
    type: 'buy' | 'sell';
    sku: string | null;
    assetId: string | null;
    price: { keys: number; metal: number };
    keyRate: number;
    priceRef: number;
    offerTotalsScrap: { our: number; their: number };
}

// Accepted offers can lack item descriptions. The saved item counts and quotes
// remain authoritative even when an individual asset cannot be identified.
function offerAssets(bot: Bot, offer: TradeOffer, side: 'our' | 'their', data: OfferData) {
    const assets = new Map<string, string[]>();
    for (const item of side === 'our' ? offer.itemsToGive : offer.itemsToReceive) {
        const id = item.assetid || item.id;
        if (!id || data.dict[side][id] || !item.market_hash_name) {
            continue;
        }
        try {
            const sku = Inventory.itemSku(item, bot.schemaManager.schema, bot.options, side);
            const ids = assets.get(sku) ?? [];
            ids.push(id);
            assets.set(sku, ids);
        } catch {
            log.debug(`Could not identify asset ${id} in trade offer ${offer.id}`);
        }
    }
    return assets;
}

export function tradeDocuments(bot: Bot, offer: TradeOffer): TradeDocument[] {
    if (offer.state !== TradeOfferManager.ETradeOfferState['Accepted'] || !offer.id) {
        return [];
    }
    const data = offer.data() as OfferData;
    if (
        !data.handledByUs ||
        !data.prices ||
        !data.dict ||
        data.donation ||
        data.buyBptfPremium ||
        data.action?.reason === 'ADMIN' ||
        !Object.keys(data.dict.our).length ||
        !Object.keys(data.dict.their).length
    ) {
        return [];
    }

    const botSteamId = bot.manager.steamID.getSteamID64();
    const partnerSteamId = offer.partner.getSteamID64();
    const acceptedAt = offer.updated ?? new Date(data.finishTimestamp ?? Date.now());
    const keyRate = data.value?.rate ?? bot.pricelist.getKeyPrice.metal;
    const offerTotalsScrap = { our: data.value?.our?.total, their: data.value?.their?.total };
    const documents: TradeDocument[] = [];
    for (const side of ['their', 'our'] as const) {
        const type = side === 'their' ? 'buy' : 'sell';
        const assets = offerAssets(bot, offer, side, data);
        for (const [priceKey, count] of Object.entries(data.dict[side])) {
            // Payment currencies have no item quote. Keys traded for metal do.
            const quote = data.prices[priceKey] ?? data.prices[Pricelist.genericSku(priceKey)];
            if (!quote?.[type] || !Number.isSafeInteger(count) || count < 1) {
                continue;
            }
            const price = new Currencies(quote[type]);
            const assetPriced = Pricelist.isAssetId(priceKey);
            const sku = assetPriced ? (bot.pricelist.getPrice({ priceKey })?.sku ?? null) : priceKey;
            const ids = assets.get(priceKey);
            for (let unit = 0; unit < count; unit++) {
                documents.push({
                    _id: `${botSteamId}:${offer.id}:${type}:${priceKey}:${unit}`,
                    offerId: offer.id,
                    tradeId: offer.tradeID ?? null,
                    botSteamId,
                    partnerSteamId,
                    acceptedAt,
                    type,
                    sku,
                    assetId: assetPriced ? priceKey : (ids?.[unit] ?? null),
                    price: price.toJSON(),
                    keyRate,
                    priceRef: Currencies.toRefined(price.toValue(keyRate)),
                    offerTotalsScrap
                });
            }
        }
    }
    return documents;
}
