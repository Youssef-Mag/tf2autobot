import { MongoClient } from 'mongodb';
import path from 'path';
import * as files from '../lib/files';
import { exponentialBackoff } from '../lib/helpers';
import log from '../lib/logger';
import type { TradeDocument } from './MyHandler/offer/accepted/tradeDocuments';

export default class TradeHistory {
    private readonly pending = new Map<string, TradeDocument>();

    private readonly file: string;

    private client?: MongoClient;

    private retry?: NodeJS.Timeout;

    private attempts = 0;

    private closing = false;

    private restored = false;

    private work = Promise.resolve();

    constructor(directory: string) {
        this.file = path.join(directory, 'pending-trades.json');
    }

    // Serialize changes to the per-account file without blocking offer handling.
    save(documents: TradeDocument[] = []): Promise<void> {
        this.work = this.work
            .then(async () => {
                for (const doc of documents) {
                    if (!this.pending.has(doc._id)) this.pending.set(doc._id, doc);
                }
                if (!this.restored) {
                    const saved = (await files.readFile(this.file, true)) as TradeDocument[] | null;
                    for (const doc of saved ?? []) {
                        this.pending.set(doc._id, { ...doc, acceptedAt: new Date(doc.acceptedAt) });
                    }
                    this.restored = true;
                }
                if (!this.pending.size) return;
                const batch = Array.from(this.pending.values());
                await files.writeFile(this.file, batch, true);
                if (this.retry) return;

                this.client ??= new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/tester', {
                    serverSelectionTimeoutMS: 5000,
                    socketTimeoutMS: 10000
                });
                const trades = this.client.db('tester').collection<TradeDocument>('trades');
                await trades.bulkWrite(
                    batch.map(doc => ({
                        updateOne: {
                            filter: { _id: doc._id },
                            update: { $setOnInsert: doc },
                            upsert: true
                        }
                    })),
                    { ordered: false }
                );
                await files.deleteFile(this.file);
                this.pending.clear();
                this.attempts = 0;
            })
            .catch((err: Error) => {
                // Avoid logging connection strings or credentials from driver errors.
                log.warn(`Trade history save failed (${err.name}). ${this.pending.size} item(s) pending.`);
                if (!this.closing && !this.retry) {
                    this.retry = setTimeout(
                        () => {
                            this.retry = undefined;
                            void this.save();
                        },
                        exponentialBackoff(Math.min(this.attempts++, 6))
                    );
                }
            });
        return this.work;
    }

    async close(): Promise<void> {
        this.closing = true;
        clearTimeout(this.retry);
        await this.work;
        await this.client?.close();
    }
}
