import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { Collection, MongoBulkWriteError, MongoClient } from 'mongodb';
import log from '../lib/logger';
import TradeOfferManager, { TradeOffer } from '@tf2autobot/tradeoffer-manager';
import type Bot from './Bot';
import { DEFAULTS } from './Options';
import { tradeDocuments } from './MyHandler/offer/accepted/tradeDocuments';
import TradeHistory from './TradeHistory';

vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), warn: vi.fn() } }));

const hat = '30936;5;u267';
const states = TradeOfferManager.ETradeOfferState as unknown as Record<string, number>;
const taunt = '1196;6';
const acceptedAt = new Date('2026-12-15T00:00:00Z');
const bot = {
    manager: { steamID: { getSteamID64: () => '100' } },
    pricelist: { getPrice: () => ({ sku: taunt }), getKeyPrice: { metal: 90 } },
    schemaManager: { schema: {} },
    craftWeapons: ['13;6'],
    uncraftWeapons: [],
    options: DEFAULTS
} as unknown as Bot;

function trade() {
    const data = {
        handledByUs: true,
        dict: { our: { '12345': 1, '5021;6': 1 }, their: { [hat]: 2, '5002;6': 1 } },
        prices: {
            '12345': { sell: { keys: 1, metal: 5 } },
            '30936;5': { buy: { keys: 1, metal: 3 } }
        },
        value: { rate: 60, our: { total: 1125 }, their: { total: 1143 } }
    };
    const offer = {
        id: '123',
        tradeID: '456',
        updated: acceptedAt,
        state: states.Accepted,
        partner: { getSteamID64: () => '200' },
        itemsToGive: [],
        itemsToReceive: ['13', '14'].map(assetid => ({
            assetid,
            market_hash_name: 'Unusual Burning Beanie',
            getSKU: () => ({ sku: hat, isPainted: false })
        })),
        data: () => data
    } as unknown as TradeOffer;
    return { data, offer };
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it('records one row per unit from the bot perspective using the offer rate and prices', () => {
    const { offer } = trade();
    const docs = tradeDocuments(bot, offer);
    expect(docs).toHaveLength(3);
    expect(docs.map(d => [d.type, d.sku, d.assetId, d.priceRef])).toEqual([
        ['buy', hat, '13', 63],
        ['buy', hat, '14', 63],
        ['sell', taunt, '12345', 65]
    ]);
    expect(docs[0]).toMatchObject({
        acceptedAt,
        offerId: '123',
        tradeId: '456',
        botSteamId: '100',
        partnerSteamId: '200',
        keyRate: 60,
        price: { keys: 1, metal: 3 },
        offerTotalsScrap: { our: 1125, their: 1143 }
    });
    expect(new Set(docs.map(d => d._id)).size).toBe(3);
    expect(tradeDocuments(bot, offer)).toEqual(docs);
});

it('waits for escrow release and ignores declined, unmanaged and one-sided offers', () => {
    const { data, offer } = trade();
    for (const state of ['InEscrow', 'Declined', 'Active']) {
        offer.state = states[state];
        expect(tradeDocuments(bot, offer)).toEqual([]);
    }
    offer.state = states.Accepted;
    expect(tradeDocuments(bot, offer)).toHaveLength(3);
    data.handledByUs = false;
    expect(tradeDocuments(bot, offer)).toEqual([]);
    data.handledByUs = true;
    data.dict.our = {} as typeof data.dict.our;
    expect(tradeDocuments(bot, offer)).toEqual([]);
});

it('logs keys sold for metal when keys are the priced item', () => {
    const { offer } = trade();
    const data = {
        handledByUs: true,
        dict: { our: { '5021;6': 1 }, their: { '5002;6': 61 } },
        prices: { '5021;6': { sell: { keys: 0, metal: 59 } } }
    };
    offer.data = () => data;
    expect(tradeDocuments(bot, offer)).toMatchObject([{ type: 'sell', sku: '5021;6', priceRef: 61 }]);
});

it('records the net payment on a force-accepted buy instead of the 0.11 ref quote', () => {
    const { offer } = trade();
    const data = {
        handledByUs: true,
        action: { action: 'accept', reason: 'MANUAL-FORCE' },
        dict: { our: { '5021;6': 2, '5002;6': 7, '5001;6': 1 }, their: { [hat]: 1, '5002;6': 2 } },
        prices: { '30936;5': { buy: { keys: 0, metal: 0.11 } } },
        value: { rate: 60, our: { total: 1146 }, their: { total: 19 } }
    };
    offer.data = () => data;
    expect(tradeDocuments(bot, offer)).toMatchObject([
        {
            type: 'buy',
            sku: hat,
            price: { keys: 2, metal: 5.33 },
            priceRef: 125.33,
            keyRate: 60,
            offerTotalsScrap: { our: 1146, their: 19 }
        }
    ]);
    expect(data.prices['30936;5'].buy.metal).toBe(0.11);
});

it('records actual proceeds on an asset sale and subtracts change from a key', () => {
    const { offer } = trade();
    offer.data = () => ({
        handledByUs: true,
        dict: { our: { '12345': 1, '5002;6': 3 }, their: { '5021;6': 1 } },
        prices: { '12345': { sell: { keys: 0, metal: 55 } } },
        value: { rate: 60 }
    });
    expect(tradeDocuments(bot, offer)).toMatchObject([
        { type: 'sell', assetId: '12345', price: { keys: 0, metal: 57 }, priceRef: 57 }
    ]);
});

it('splits one payment across copies without losing the last half scrap', () => {
    const { offer } = trade();
    offer.data = () => ({
        handledByUs: true,
        dict: { our: { '5002;6': 1, '5000;6': 1 }, their: { [taunt]: 3 } },
        prices: { [taunt]: { buy: { keys: 0, metal: 0.11 } } }
    });
    expect(tradeDocuments(bot, offer).map(d => d.priceRef)).toEqual([0.38, 0.33, 0.38]);
});

it('counts unquoted currency weapons as half scrap and keeps the actual metal payment', () => {
    const { offer } = trade();
    offer.data = () => ({
        handledByUs: true,
        dict: { our: { '5002;6': 65, '13;6': 1 }, their: { [taunt]: 1 } },
        prices: { [taunt]: { buy: { keys: 1, metal: 0 } } },
        value: { rate: 60 }
    });
    expect(tradeDocuments(bot, offer)).toMatchObject([{ price: { keys: 0, metal: 65.05 }, priceRef: 65.05 }]);
});

it('apportions a bundle payment by quoted value and keeps unpriced items from distorting it', () => {
    const { offer } = trade();
    const data = {
        handledByUs: true,
        dict: { our: { '5002;6': 15 }, their: { [taunt]: 1, [hat]: 1 } },
        prices: { [taunt]: { buy: { metal: 2 } }, [hat]: { buy: { metal: 4 } } }
    };
    offer.data = () => data;
    expect(tradeDocuments(bot, offer).map(d => d.priceRef)).toEqual([5, 10]);
    data.dict.their['999;6'] = 1;
    expect(tradeDocuments(bot, offer).map(d => d.priceRef)).toEqual([2, 4]);
});

it('restores pending writes after restart and upserts by stable ID', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://127.0.0.1:1/tester');
    const directory = mkdtempSync(path.join(tmpdir(), 'tf2-trades-'));
    const file = path.join(directory, 'pending-trades.json');
    const docs = tradeDocuments(bot, trade().offer);
    const error = Object.assign(Object.create(MongoBulkWriteError.prototype) as MongoBulkWriteError, {
        message: 'mongodb://username:secret@example.org',
        writeErrors: [{ code: 13, errmsg: 'private trade contents' }],
        codeName: 'Unauthorized'
    });
    const write = vi.spyOn(Collection.prototype, 'bulkWrite').mockRejectedValueOnce(error).mockResolvedValue(undefined);
    const db = vi.spyOn(MongoClient.prototype, 'db');
    const first = new TradeHistory(directory);
    const restarted = new TradeHistory(directory);
    try {
        await first.save(docs);
        expect(log.warn).toHaveBeenCalledWith(
            'Trade history save failed while writing tester.trades (MongoBulkWriteError, code 13, Unauthorized). 3 item(s) pending.'
        );
        await first.close();
        expect(existsSync(file)).toBe(true);
        await restarted.save();
        expect(existsSync(file)).toBe(false);
        expect(db).toHaveBeenCalledWith('tester');
        expect(write).toHaveBeenCalledTimes(2);
        const operations = docs.map(doc => ({
            updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true }
        }));
        expect(write.mock.calls[1][0]).toEqual(operations);
        expect(write.mock.calls[1][0]).toEqual(write.mock.calls[0][0]);
    } finally {
        await restarted.close();
        for (const name of readdirSync(directory)) unlinkSync(path.join(directory, name));
        rmdirSync(directory);
    }
});
