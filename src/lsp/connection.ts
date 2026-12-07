/**
 * PCL Language Server - Connection Management
 *
 * Handles LSP connection setup and lifecycle
 */

import {
  Connection,
  createConnection,
  ProposedFeatures,
} from 'vscode-languageserver/node.js';

/** Transport selectors `vscode-languageserver` reads from the command line. */
const TRANSPORT_FLAG = /^--(?:stdio|node-ipc|socket|pipe)(?:=|$)/;

/**
 * Whether the command line already picks a transport.
 *
 * Only the arguments after the script name count, which is what the library
 * itself reads.
 */
function selectsTransport(args: readonly string[]): boolean {
  return args.slice(2).some((arg) => TRANSPORT_FLAG.test(arg));
}

/**
 * Create and configure LSP connection.
 *
 * With no transport flag the library throws "Connection input stream is not
 * set" and a stack trace, which is what an editor shows when its `cmd` is
 * `{ "pcl-lsp" }`. Every editor integration in `extensions/` launches the
 * server this way, so the default is stdio — the transport all of them
 * speak — and it is chosen the same way the flag would choose it, so the
 * console is redirected off the protocol stream exactly as with `--stdio`.
 */
export function createLSPConnection(): Connection {
  if (!selectsTransport(process.argv)) {
    process.argv.push('--stdio');
  }
  const connection = createConnection(ProposedFeatures.all);

  // Note: onError and onClose are not available in current LSP API version
  // Error handling is managed internally by the connection

  return connection;
}
