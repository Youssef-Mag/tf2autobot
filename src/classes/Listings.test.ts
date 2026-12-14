import { expect, it, vi } from 'vitest';
import type SchemaManager from '@tf2autobot/tf2-schema';
import type Bot from './Bot';
import { DEFAULTS } from './Options';
import Pricelist, { Entry, EntryData } from './Pricelist';
import Listings from './Listings';
import CommandParser from './CommandParser';
import CustomPricer from '../lib/pricer/custom/custom-pricer';
import CustomPricerApi from '../lib/pricer/custom/custom-pricer-api';
import validator from '../lib/validator';

vi.mock('../lib/logger', () => ({ default: { debug: vi.fn(), error: vi.fn() } }));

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

it('syncs buying on startup and reconciles a live state change with identical prices', async () => {
    const options = { ...DEFAULTS, customPricerUrl: 'http://localhost', enableSocket: true };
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
    vi.spyOn(api, 'getPrice').mockResolvedValue({ success: true, ...quote, sku: '5021;6', isBuying: undefined });
    vi.spyOn(api, 'getPricelist').mockResolvedValue({ success: true, items: [quote] });
    const bind = vi.spyOn(pricer, 'bindHandlePriceEvent').mockImplementation(() => undefined);
    const createListing = vi.fn();
    const bot = {
        options,
        listingManager: { actions: { create: [] }, createListing, findListings: () => [], listings: [] },
        inventoryManager: {
            amountCanTrade: () => 1,
            getInventory: { findBySKU: () => [], getAmount: () => 0 }
        }
    } as unknown as Bot;
    const prices = new Pricelist(pricer, schema, options, bot);
    Object.assign(bot, { pricelist: prices });
    const entry = Entry.fromData(data, schema);
    prices.setNewPricelist({ [sku]: entry });
    prices.init();
    await prices.setupPricelist();
    expect(entry.canListBuy).toBe(false);
    const listings = new Listings(bot);
    const reconcile = vi.fn(() => listings.checkByPriceKey({ priceKey: sku }));
    prices.on('price', reconcile);
    listings.checkByPriceKey({ priceKey: sku });
    expect(createListing).not.toHaveBeenCalled();
    const onPrice = bind.mock.calls[0][0];
    const live = pricer.parsePricesGetItemPriceResponse({ ...quote, success: true, isBuying: true });
    onPrice(live);
    onPrice(live);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(createListing).toHaveBeenCalledWith(expect.objectContaining({ sku, intent: 0 }));
    onPrice({ ...live, isBuying: false });
    onPrice({ ...live, isBuying: undefined });
    expect(entry.canListBuy).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(2);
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
