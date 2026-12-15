import { expect, it, vi } from 'vitest';
import type SchemaManager from '@tf2autobot/tf2-schema';
import type { TradeOffer } from '@tf2autobot/tradeoffer-manager';
import type Bot from './Bot';
import type Inventory from './Inventory';
import InventoryManager from './InventoryManager';
import { DEFAULTS } from './Options';
import Pricelist, { Entry, EntryData } from './Pricelist';
import Listings from './Listings';
import updateListings from './MyHandler/offer/accepted/updateListings';
import CommandParser from './CommandParser';
import CustomPricer from '../lib/pricer/custom/custom-pricer';
import CustomPricerApi from '../lib/pricer/custom/custom-pricer-api';
import CustomPricerSocketManager from '../lib/pricer/custom/custom-pricer-socket-manager';
import validator from '../lib/validator';

vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

const sku = '1196;6';
const schema = { getName: () => 'Taunt: Panzer Pants', checkExistence: () => true } as unknown as SchemaManager.Schema;
const data: EntryData = {
    sku,
    enabled: true,
    autoprice: true,
    intent: 2,
    min: 0,
    max: 2,
    buy: { keys: 0, metal: 10 },
    sell: { keys: 0, metal: 15 },
    time: Math.floor(Date.now() / 1000)
};

it('keeps the override separate from pricer updates and preserves it through cloning', () => {
    const entry = Entry.fromData(data, schema);
    expect(entry.canListBuy).toBe(true);
    entry.updateBuyingState(false);
    expect(entry.canListBuy).toBe(false);
    entry.buyOnBackpack = true;
    expect(entry.clone().canListBuy).toBe(true);
    entry.intent = 1;
    expect(entry.canListBuy).toBe(false);
    entry.intent = 2;
    entry.buyOnBackpack = false;
    entry.updateBuyingState(true);
    expect(entry.clone().canListBuy).toBe(false);
    entry.buyOnBackpack = 'auto';
    expect(entry.canListBuy).toBe(true);
    expect(validator({ ...data, buyOnBackpack: 'auto' }, 'pricelist')).toBeNull();
    expect(validator({ ...data, ...CommandParser.parseParams('buyOnBackpack=no') }, 'pricelist')).not.toBeNull();
});

it('withdraws paused and queued buys without suppressing a sell listing', () => {
    const entry = Entry.fromData({ ...data, isBuying: false }, schema);
    const remove = vi.fn();
    const createListing = vi.fn();
    const actions = {
        create: [
            { sku, intent: 0 },
            { sku, intent: 1 },
            { sku: '123;6', intent: 0 }
        ]
    };
    const bot = {
        options: DEFAULTS,
        pricelist: { getPrice: ({ priceKey }) => (priceKey === sku ? entry : null), hasPrice: () => false },
        listingManager: { actions, createListing, findListings: () => [{ intent: 0, id: '440_' + sku, remove }] },
        inventoryManager: {
            amountCanTrade: () => 1,
            getInventory: { findBySKU: () => ['123'], getItems: {}, getAmount: () => 1 }
        }
    } as unknown as Bot;
    new Listings(bot).checkByPriceKey({ priceKey: sku });
    expect(remove).toHaveBeenCalledOnce();
    expect(actions.create).toEqual([
        { sku, intent: 1 },
        { sku: '123;6', intent: 0 }
    ]);
    expect(createListing).toHaveBeenCalledOnce();
    expect(createListing).toHaveBeenCalledWith(expect.objectContaining({ intent: 1 }));
});

function socketFixture(customPricerUrl = 'http://localhost') {
    const options = { ...DEFAULTS, customPricerUrl, enableSocket: true };
    const api = new CustomPricerApi(options.customPricerUrl);
    const pricer = new CustomPricer(api);
    const quote = {
        sku,
        name: 'Taunt: Panzer Pants',
        source: 'bptf',
        time: data.time,
        buy: data.buy,
        sell: data.sell,
        isBuying: false
    };
    const getPrice = vi
        .spyOn(api, 'getPrice')
        .mockResolvedValue({ success: true, ...quote, sku: '5021;6', isBuying: undefined });
    const getPricelist = vi.spyOn(api, 'getPricelist').mockResolvedValue({ success: true, items: [quote] });
    const bind = vi.spyOn(CustomPricerSocketManager.prototype, 'on').mockImplementation(() => undefined);
    const createListing = vi.fn();
    const bot = {
        options,
        listingManager: { actions: { create: [] }, createListing, findListings: () => [], listings: [] }
    } as unknown as Bot;
    const prices = new Pricelist(pricer, schema, options, bot);
    const assets: string[] = [];
    const inventory = { findBySKU: () => assets, getAmount: () => assets.length, getItems: {} } as unknown as Inventory;
    Object.assign(bot, { pricelist: prices, inventoryManager: new InventoryManager(prices, inventory) });
    prices.init();
    const onPrice = bind.mock.calls[0][1];
    bind.mockRestore();
    return { prices, getPrice, quote, bot, createListing, onPrice, assets, getPricelist };
}

it('syncs buying on startup and reconciles a live state change with identical prices', async () => {
    const { prices, bot, quote, createListing, onPrice } = socketFixture();
    const entry = Entry.fromData({ ...data, isBuying: true }, schema);
    prices.setNewPricelist({ [sku]: entry });
    await prices.setupPricelist();
    expect(entry.canListBuy).toBe(false);
    expect(prices.getLength).toBe(0);
    const listings = new Listings(bot);
    const reconcile = vi.fn(() => listings.checkByPriceKey({ priceKey: sku }));
    prices.on('price', reconcile);
    listings.checkByPriceKey({ priceKey: sku });
    expect(createListing).not.toHaveBeenCalled();
    const live = { ...quote, success: true, isBuying: true };
    onPrice(live);
    onPrice(live);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(createListing).toHaveBeenCalledWith(expect.objectContaining({ sku, intent: 0 }));
    onPrice({ ...live, isBuying: false });
    onPrice({ ...live, isBuying: undefined });
    expect(prices.hasPrice({ priceKey: sku })).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(2);
    onPrice(live);
    expect(prices.getPrice({ priceKey: sku }).canListBuy).toBe(true);
});

it('prunes the saved list once after refreshing buying flags and checking stock', async () => {
    const { prices, bot, getPricelist, quote } = socketFixture();
    const paused = '120;6';
    const unknown = '121;6';
    const stocked = '122;6';
    vi.spyOn(bot.inventoryManager.getInventory, 'getAmount').mockImplementation(({ priceKey }) =>
        priceKey === stocked ? 1 : 0
    );
    getPricelist.mockResolvedValue({
        success: true,
        items: [
            { ...quote, isBuying: true },
            { ...quote, sku: paused }
        ]
    });
    const saved = vi.fn();
    prices.on('pricelist', saved);
    try {
        await prices.setPricelist(
            {
                [sku]: { ...data, isBuying: false },
                [paused]: { ...data, sku: paused, isBuying: true },
                [unknown]: { ...data, sku: unknown },
                [stocked]: { ...data, sku: stocked, isBuying: false }
            },
            bot
        );
        expect(Object.keys(prices.getPrices).sort()).toEqual([sku, stocked].sort());
        expect(saved).toHaveBeenCalledExactlyOnceWith(prices.getPrices);
    } finally {
        clearInterval(prices.checkAssetidInPricelistInterval);
    }
});

it('banks a new live item, buying when empty and selling when stocked', async () => {
    const { prices, bot, getPrice, quote, createListing, onPrice, assets } = socketFixture();
    await prices.setupPricelist();
    const saved = vi.fn();
    prices.on('pricelist', saved);
    const listings = new Listings(bot);
    prices.on('price', (priceKey: string) => listings.checkByPriceKey({ priceKey }));
    onPrice(quote);
    onPrice({ ...quote, isBuying: undefined });
    expect(prices.getLength).toBe(0);
    expect(saved).not.toHaveBeenCalled();
    expect(createListing).not.toHaveBeenCalled();
    onPrice({ ...quote, isBuying: true });
    const entry = prices.getPrice({ priceKey: sku });
    expect(entry).toMatchObject({
        sku,
        enabled: true,
        autoprice: true,
        min: 0,
        max: 1,
        intent: 2,
        buyOnBackpack: 'auto',
        isBuying: true,
        buy: quote.buy,
        sell: quote.sell,
        time: quote.time
    });
    expect(prices.getLength).toBe(1);
    expect(saved).toHaveBeenCalledExactlyOnceWith({ [sku]: entry });
    expect(getPrice).toHaveBeenCalledExactlyOnceWith('5021;6');
    expect(createListing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ intent: 0, sku }));
    assets.push('123');
    createListing.mockClear();
    onPrice(quote);
    expect(prices.getPrice({ priceKey: sku }).canListBuy).toBe(false);
    expect(createListing).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ intent: 1, id: '123', currencies: quote.sell })
    );
});

it('keeps a paused item until the last copy sells, then removes it from memory and disk', async () => {
    const { prices, bot, assets, onPrice, quote } = socketFixture();
    await prices.setupPricelist();
    assets.push('1', '2');
    onPrice(quote);
    assets.pop();
    completeTrade(bot, { [sku]: -1 });
    expect(prices.hasPrice({ priceKey: sku })).toBe(true);
    const saved = vi.fn();
    prices.on('pricelist', saved);
    assets.pop();
    completeTrade(bot, { [sku]: -1 });
    expect(prices.getLength).toBe(0);
    expect(saved).toHaveBeenCalledExactlyOnceWith({});
    onPrice(quote);
    expect(prices.getLength).toBe(0);
});

function completeTrade(bot: Bot, diff: Record<string, number>): void {
    const offer = { getDiff: () => diff, data: () => ({ our: {}, their: {} }) } as unknown as TradeOffer;
    Object.assign(bot, { craftWeapons: ['0;6'], uncraftWeapons: [], isAdmin: () => false });
    bot.options.miscSettings = { ...DEFAULTS.miscSettings, pricecheckAfterTrade: { enable: false } };
    updateListings(offer, bot, schema, { isDisableSKU: [], theirItems: [], items: {} });
}

it('banks an existing buy-only item on receipt and lists it for sale even with buying paused', async () => {
    const { prices, bot, assets, createListing, getPrice } = socketFixture();
    await prices.setupPricelist();
    const original = Entry.fromData(
        { ...data, intent: 0, isBuying: false, buyOnBackpack: false, group: 'taunts' },
        schema
    );
    prices.setNewPricelist({ [sku]: original });
    const saved = vi.fn();
    prices.on('pricelist', saved);
    const listings = new Listings(bot);
    prices.on('price', (priceKey: string) => listings.checkByPriceKey({ priceKey }));
    assets.push('456');
    completeTrade(bot, { [sku]: 1 });
    completeTrade(bot, { [sku]: 1 });
    const entry = prices.getPrice({ priceKey: sku });
    expect(entry.getJSON()).toEqual({ ...original.getJSON(), intent: 2 });
    expect(saved).toHaveBeenCalledExactlyOnceWith({ [sku]: entry });
    expect(createListing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ intent: 1, id: '456' }));
    expect(getPrice).toHaveBeenCalledExactlyOnceWith('5021;6');
});

it.each([
    { reason: 'outgoing', delta: -1, fields: {} },
    { reason: 'unchanged stock', delta: 0, fields: {} },
    { reason: 'disabled', delta: 1, fields: { enabled: false } },
    { reason: 'sell-only', delta: 1, fields: { intent: 1 as const } },
    { reason: 'invalid sell price', delta: 1, fields: { sell: data.buy } },
    { reason: 'key', delta: 1, fields: { sku: '5021;6' } },
    { reason: 'metal', delta: 1, fields: { sku: '5002;6' } },
    { reason: 'weapon used as currency', delta: 1, fields: { sku: '0;6' } }
])('preserves trade intent for $reason', async ({ delta, fields }) => {
    const { prices, bot, assets } = socketFixture();
    await prices.setupPricelist();
    if (delta > 0) {
        assets.push('1');
    }
    const entry = Entry.fromData({ ...data, isBuying: true, intent: 0, ...fields }, schema);
    const before = entry.getJSON();
    prices.setNewPricelist({ [entry.sku]: entry });
    const changed = vi.fn();
    prices.on('price', changed);
    completeTrade(bot, { [entry.sku]: delta });
    expect(changed).not.toHaveBeenCalled();
    expect(prices.getPrice({ priceKey: entry.sku }).getJSON()).toEqual(before);
});

it('imports live Unusuals but preserves manually disabled entries and overrides', async () => {
    const { prices, quote, onPrice } = socketFixture();
    const manual = Entry.fromData(
        { ...data, enabled: false, autoprice: false, max: 4, intent: 0, buyOnBackpack: false },
        schema
    );
    prices.setNewPricelist({ [sku]: manual });
    await prices.setupPricelist();
    onPrice({ ...quote, isBuying: true });
    expect(prices.getPrice({ priceKey: sku })).toBe(manual);
    expect(manual).toMatchObject({ enabled: false, autoprice: false, max: 4, intent: 0, buyOnBackpack: false });
    const unusual = '30936;5;u267';
    onPrice({ ...quote, sku: unusual, isBuying: true });
    expect(prices.getPrice({ priceKey: unusual })).toMatchObject({ intent: 2, canListBuy: true });
});

it('does not backfill on startup or turn key rates and malformed messages into entries', async () => {
    const { prices, quote, onPrice } = socketFixture();
    const existing = '123;6';
    prices.setNewPricelist({ [existing]: Entry.fromData({ ...data, sku: existing, isBuying: true }, schema) });
    await prices.setupPricelist();
    expect(prices.hasPrice({ priceKey: sku })).toBe(false);
    for (const bad of ['5021;6', '12345678', 'oops', '1196;6;bad', undefined]) {
        onPrice({ ...quote, sku: bad, isBuying: true });
    }
    onPrice({ ...quote, isBuying: true, buy: null });
    onPrice({ ...quote, isBuying: true, sell: { metal: 'invalid' } });
    onPrice({ ...quote, isBuying: true, buy: { metal: -1 } });
    onPrice({ ...quote, isBuying: true, sell: quote.buy });
    expect(prices.getLength).toBe(1);
    onPrice({ ...quote, isBuying: undefined });
    expect(prices.hasPrice({ priceKey: sku })).toBe(false);
});

it('keeps the default PriceDB feed from adding items', async () => {
    const { prices, quote, onPrice } = socketFixture('');
    await prices.setupPricelist();
    onPrice({ ...quote, isBuying: true });
    expect(prices.getLength).toBe(0);
});

it('does not retain paused, empty entries through single and bulk price requests', async () => {
    const { prices, getPrice, quote, assets } = socketFixture();
    await prices.setupPricelist();
    getPrice.mockResolvedValue({ ...quote, success: true });
    const input = { ...data };
    delete input.time;
    await expect(prices.addPrice({ entryData: input, emitChange: true })).rejects.toThrow('no tradable stock');
    assets.push('1');
    const entry = await prices.addPrice({ entryData: input, emitChange: true });
    expect(prices.getLength).toBe(1);
    assets.pop();
    await prices.updatePrice({
        priceKey: sku,
        entryData: input,
        emitChange: true,
        isBulk: true,
        isLast: true,
        pricerItems: [{ ...quote, buy: entry.buy, sell: entry.sell }]
    });
    expect(prices.getLength).toBe(0);
});

it('preserves the override through single, bulk and automatic updates', async () => {
    const api = new CustomPricerApi('http://localhost');
    const pricer = new CustomPricer(api);
    const prices = new Pricelist(pricer, schema, DEFAULTS);
    const quote = { ...data, success: true, source: 'bptf', isBuying: false };
    vi.spyOn(api, 'getPrice')
        .mockResolvedValueOnce({ ...quote, sku: '5021;6' })
        .mockResolvedValue(quote);
    await prices.setupPricelist();
    const input = { ...data };
    delete input.time;
    const added = await prices.addPrice({ entryData: { ...input, buyOnBackpack: true }, emitChange: false });
    expect(added.isBuying).toBe(false);
    expect(added.canListBuy).toBe(true);
    const updated = await prices.updatePrice({ priceKey: sku, entryData: input, emitChange: false });
    expect(updated.buyOnBackpack).toBe(true);
    const reset = await prices.updatePrice({
        priceKey: sku,
        entryData: { ...input, buyOnBackpack: 'auto' },
        emitChange: false,
        isBulk: true,
        isLast: true,
        pricerItems: [pricer.parseMessageEvent(new MessageEvent('price', { data: JSON.stringify({ data: quote }) }))]
    });
    expect(reset.canListBuy).toBe(false);
});
