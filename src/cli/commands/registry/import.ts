/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Import Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Imports into any configured backend (`--backend`, or the default) or a JSON
 * registry file (`--db`). It used to write JSON files only.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { IBackend } from '../../../registry/interfaces';
import { redactedDriverMessage } from '../../config/registry';
import { importRegistryFromFile } from '../../../registry/transfer';

export interface ImportOptions {
  input: string;
  /** The registry to write, opened by the caller and not yet connected. */
  registry: IBackend;
  /** How the registry is named in messages. */
  registryLabel: string;
  merge?: boolean;
  skipDuplicates?: boolean;
  compressed?: boolean;
}

export const importCommand = {
  handler: async (args: ImportOptions): Promise<void> => {
    const backend = args.registry;
    let failed = false;
    try {
      const inputPath = resolve(args.input);
      if (!existsSync(inputPath)) {
        console.error(`❌ Input file not found: ${inputPath}`);
        process.exit(1);
      }

      const connectResult = await backend.connect();
      if (!connectResult.ok) {
        console.error(
          '❌ Failed to connect to registry:',
          redactedDriverMessage(connectResult.error.message)
        );
        process.exit(1);
      }

      console.error(`📦 Importing from: ${inputPath}`);
      console.error(`📝 Target registry: ${args.registryLabel}`);

      const result = await importRegistryFromFile(backend, inputPath, {
        merge: args.merge,
        skipDuplicates: args.skipDuplicates,
        compressed: args.compressed,
      });

      if (!result.ok) {
        console.error('❌ Import failed:', result.error.message);
        process.exit(1);
      }

      const { imported, skipped, errors } = result.value;

      console.log('✅ Import completed!');
      console.log('');
      console.log('Results:');
      console.log(`  Imported: ${imported} artifacts`);
      console.log(`  Skipped: ${skipped} duplicates`);
      console.log(`  Errors: ${errors.length}`);

      if (errors.length > 0) {
        console.error('');
        console.error('Errors encountered:');
        for (const error of errors.slice(0, 10)) {
          console.error(`  ⚠️  ${error}`);
        }
        if (errors.length > 10) {
          console.error(`  ... and ${errors.length - 10} more errors`);
        }
      }

      console.log('');
      console.log('Options:');
      console.log(`  Merge mode: ${args.merge ? 'Yes' : 'No (replace)'}`);
      console.log(`  Skip duplicates: ${args.skipDuplicates ? 'Yes' : 'No'}`);
      console.log(`  Compressed: ${args.compressed ? 'Yes' : 'No'}`);

      failed = errors.length > 0;
    } catch (error) {
      console.error(
        '❌ Import error:',
        error instanceof Error ? error.message : String(error)
      );
      process.exit(1);
    } finally {
      await backend.disconnect();
    }
    if (failed) process.exit(1);
  },
};
