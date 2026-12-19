/**
 * MongoDBBackend against a real server: runs when `mongodb` is installed and
 * `PCL_TEST_MONGODB_URI` names a deployment (a replica set exercises the
 * transaction cases; a standalone server skips them). Each test gets its own
 * database, dropped afterwards. Skipped otherwise — neither is available on
 * the development host, so this suite has not been executed there.
 */

import { randomUUID } from 'node:crypto';
import { MongoDBBackend } from '../../../src/registry/backends/mongodb';
import { mongoContract } from './mongodb-suite';

const uri = process.env.PCL_TEST_MONGODB_URI;

type Driver = {
  MongoClient: new (uri: string) => {
    connect(): Promise<unknown>;
    db(name: string): {
      command(command: object): Promise<Record<string, unknown>>;
      dropDatabase(): Promise<unknown>;
    };
    close(): Promise<void>;
  };
};

const driver: Driver | null = uri
  ? await import(
      // @ts-expect-error - optional peer dependency, absent on the development host
      'mongodb'
    ).then(
      (module: Driver) => module,
      () => null
    )
  : null;

const reason =
  uri === undefined
    ? 'PCL_TEST_MONGODB_URI is not set'
    : driver === null
      ? 'the mongodb package is not installed'
      : null;

if (reason !== null || driver === null || uri === undefined) {
  describe.skip(`MongoDBBackend on a real server (${reason})`, () => {
    it('needs a server', () => undefined);
  });
} else {
  const admin = new driver.MongoClient(uri);
  await admin.connect();
  const hello = await admin.db('admin').command({ hello: 1 });
  const transactions =
    typeof hello.setName === 'string' || hello.msg === 'isdbgrid';
  const databases: string[] = [];

  afterAll(async () => {
    for (const name of databases) await admin.db(name).dropDatabase();
    await admin.close();
  });

  mongoContract(
    'real server',
    async () => {
      const database = `pcl_test_${randomUUID().replace(/-/g, '')}`;
      databases.push(database);
      const backend = new MongoDBBackend({ uri, database });
      const result = await backend.connect();
      if (!result.ok) throw new Error(result.error.message);
      return backend;
    },
    { transactions }
  );
}
