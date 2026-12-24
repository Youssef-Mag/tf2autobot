import TradeOfferManager, { OfferData, TradeOffer } from '@tf2autobot/tradeoffer-manager';
import Currencies from '@tf2autobot/tf2-currencies';
import Bot from '../../../Bot';
import Inventory from '../../../Inventory';
import Pricelist from '../../../Pricelist';
import log from '../../../../lib/logger';
import { valueInScrap } from '../../../../lib/tools/pure';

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

// Accepted offers can lack item descriptions. The saved counts still identify the trade.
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

function currencyValue(bot: Bot, sku: string, keyScrap: number): number {
    const pure = valueInScrap(sku, keyScrap);
    if (pure) return pure;
    const weapons = bot.options.miscSettings.weaponsAsCurrency;
    if (
        weapons.enable &&
        (bot.craftWeapons?.includes(sku) || (weapons.withUncraft && bot.uncraftWeapons?.includes(sku)))
    ) {
        return 0.5;
    }
    return 0;
}

// Only a one-way purchase or sale has a payment attributable to the priced items.
function applyPayment(documents: TradeDocument[], paid: number, keysPaid: number, keyScrap: number): void {
    if (!documents.length || documents.some(doc => doc.type !== documents[0].type)) return;
    const direction = documents[0].type === 'buy' ? 1 : -1;
    const payment = paid * direction;
    if (payment <= 0 || !Number.isFinite(payment)) return;

    const weights = documents.map(doc => Currencies.toScrap(doc.priceRef));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let keysLeft = Math.max(0, keysPaid * direction);
    let cumulative = 0;
    let allocated = 0;
    documents.forEach((doc, index) => {
        // Round cumulative shares to half scrap so even indivisible payments sum exactly.
        cumulative += total ? weights[index] : 1;
        const share = Math.round((payment * 2 * cumulative) / (total || documents.length)) / 2;
        const scrap = share - allocated;
        allocated = share;
        const keys = keyScrap > 0 ? Math.min(keysLeft, Math.floor(scrap / keyScrap)) : 0;
        keysLeft -= keys;
        doc.price = { keys, metal: Currencies.toRefined(scrap - keys * keyScrap) };
        doc.priceRef = Currencies.toRefined(scrap);
    });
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
    const keyScrap = Currencies.toScrap(keyRate);
    const offerTotalsScrap = { our: data.value?.our?.total, their: data.value?.their?.total };
    const documents: TradeDocument[] = [];
    let paid = 0;
    let keysPaid = 0;
    let complete = true;
    for (const side of ['their', 'our'] as const) {
        const type = side === 'their' ? 'buy' : 'sell';
        const assets = offerAssets(bot, offer, side, data);
        for (const [priceKey, count] of Object.entries(data.dict[side])) {
            if (!Number.isSafeInteger(count) || count < 1) {
                if (count !== 0) complete = false;
                continue;
            }
            // Payment currencies have no item quote. Keys traded for metal do.
            const quote = data.prices[priceKey] ?? data.prices[Pricelist.genericSku(priceKey)];
            if (!quote?.[type]) {
                const value = currencyValue(bot, priceKey, keyScrap);
                if (!value) complete = false;
                const amount = side === 'our' ? count : -count;
                paid += amount * value;
                if (priceKey === '5021;6') keysPaid += amount;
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
    if (complete) applyPayment(documents, paid, keysPaid, keyScrap);
    return documents;
}
