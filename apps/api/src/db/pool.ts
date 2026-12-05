import { Pool, type PoolConfig } from 'pg';

export interface DbPools {
  writePool: Pool;
  readPool: Pool;
  close: () => Promise<void>;
}

/**
 * Create separate Postgres write and read pools (§7 least privilege).
 * Falls back to `writeUrl` when `readUrl` is not separately configured.
 */
export function createDbPools(config: {
  writeUrl: string;
  readUrl?: string | undefined;
  poolOptions?: Omit<PoolConfig, 'connectionString'> | undefined;
}): DbPools {
  if (!config.writeUrl) {
    throw new Error('DATABASE_URL is required');
  }
  const writePool = new Pool({
    ...config.poolOptions,
    connectionString: config.writeUrl,
  });

  const hasSeparateRead = Boolean(config.readUrl && config.readUrl !== config.writeUrl);
  const readPool = hasSeparateRead
    ? new Pool({ ...config.poolOptions, connectionString: config.readUrl })
    : writePool;

  return {
    writePool,
    readPool,
    close: async () => {
      await writePool.end();
      if (readPool !== writePool) {
        await readPool.end();
      }
    },
  };
}
