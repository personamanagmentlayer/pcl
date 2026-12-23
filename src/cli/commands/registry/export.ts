/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * CLI Registry Export Command
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Exports any configured backend (`--backend`, or the default) or a JSON
 * registry file (`--db`). It used to read JSON files only.
 */

import { resolve } from 'node:path';
import type { IBackend } from '../../../registry/interfaces';
import { redactedDriverMessage } from '../../config/registry';
import { exportRegistryToFile } from '../../../registry/transfer';

export interface ExportOptions {
  output: string;
  /** The registry to read, opened by the caller and not yet connected. */
  registry: IBackend;
  /** How the registry is named in messages. */
  registryLabel: string;
  includeVersions?: boolean;
  includeDeleted?: boolean;
  compress?: boolean;
  pretty?: boolean;
}

export const exportCommand = {
  handler: async (args: ExportOptions): Promise<void> => {
    const backend = args.registry;
    try {
      const outputPath = resolve(args.output);

      const connectResult = await backend.connect();
      if (!connectResult.ok) {
        console.error(
          '❌ Failed to connect to registry:',
          redactedDriverMessage(connectResult.error.message)
        );
        process.exit(1);
      }

      console.error(`📦 Exporting registry from: ${args.registryLabel}`);
      console.error(`📝 Output file: ${outputPath}`);

      const result = await exportRegistryToFile(backend, outputPath, {
        includeVersions: args.includeVersions,
        includeDeleted: args.includeDeleted,
        compress: args.compress,
        pretty: args.pretty,
      });

      if (!result.ok) {
        console.error('❌ Export failed:', result.error.message);
        process.exit(1);
      }

      console.log('✅ Export completed successfully!');
      console.log('');
      console.log('Options:');
      console.log(`  Include versions: ${args.includeVersions ? 'Yes' : 'No'}`);
      console.log(`  Include deleted: ${args.includeDeleted ? 'Yes' : 'No'}`);
      console.log(`  Compressed: ${args.compress ? 'Yes' : 'No'}`);
      console.log(`  Pretty-print: ${args.pretty ? 'Yes' : 'No'}`);
    } catch (error) {
      console.error(
        '❌ Export error:',
        error instanceof Error ? error.message : String(error)
      );
      process.exit(1);
    } finally {
      await backend.disconnect();
    }
  },
};
