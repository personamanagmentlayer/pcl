/**
 * VSCode Extension for PCL Language Support
 */

import * as fs from 'fs';
import * as path from 'path';
import { workspace, ExtensionContext, window } from 'vscode';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
} from 'vscode-languageclient/node';

let client: LanguageClient;

/**
 * How to start the language server, most specific first:
 *
 *   1. `pcl.server.path` — a `.js` file is run with this Node over IPC, anything
 *      else is a command speaking stdio;
 *   2. `dist/lsp/server.js` of the repository this extension sits in
 *      (`extensions/vscode-extension` -> `../../dist`), for development;
 *   3. `pcl-lsp` on PATH, which is what `npm install -g` provides and the only
 *      choice that works from an installed .vsix.
 *
 * This used to be `../dist/lsp/server.js` only, which was right when the
 * extension lived at the repository root and has pointed at
 * `extensions/dist/lsp/server.js` — a file that does not exist — since it moved.
 */
function serverOptionsFor(context: ExtensionContext): ServerOptions {
  const configured = workspace
    .getConfiguration('pcl')
    .get<string>('server.path', '')
    .trim();

  const debugOptions = { execArgv: ['--nolazy', '--inspect=6009'] };
  const ipc = (serverModule: string): ServerOptions => ({
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: debugOptions,
    },
  });
  const stdio = (command: string): ServerOptions => ({
    command,
    args: ['--stdio'],
    transport: TransportKind.stdio,
    // `pcl-lsp` is a .cmd shim on Windows, which cannot be spawned directly.
    options: { shell: process.platform === 'win32' },
  });

  if (configured) {
    return configured.endsWith('.js') ? ipc(configured) : stdio(configured);
  }

  const repositoryBuild = context.asAbsolutePath(
    path.join('..', '..', 'dist', 'lsp', 'server.js')
  );
  if (fs.existsSync(repositoryBuild)) {
    return ipc(repositoryBuild);
  }

  return stdio('pcl-lsp');
}

export function activate(context: ExtensionContext) {
  const serverOptions = serverOptionsFor(context);

  // Client options: configure the language client
  const clientOptions: LanguageClientOptions = {
    // Register the server for PCL documents
    documentSelector: [{ scheme: 'file', language: 'pcl' }],
    synchronize: {
      // Notify the server about file changes to PCL files in the workspace
      fileEvents: workspace.createFileSystemWatcher('**/*.pcl'),
    },
    // Get configuration from workspace settings
    initializationOptions: {
      trace: workspace.getConfiguration('pcl').get('trace.server'),
      maxCachedDocuments: workspace
        .getConfiguration('pcl')
        .get('maxCachedDocuments'),
      diagnosticsDebounce: workspace
        .getConfiguration('pcl')
        .get('diagnosticsDebounce'),
    },
  };

  // Create the language client. The first argument is also the settings
  // section `vscode-languageclient` reads on its own for the client-side
  // protocol trace (`<id>.trace.server`) — it was `pclLanguageServer`, so the
  // library watched `pclLanguageServer.trace.server`, a setting this
  // extension never declared, while `package.json` declared and this file
  // forwarded `pcl.trace.server` into `initializationOptions.trace` instead.
  // One setting now drives both: the client's own trace output and the
  // value the server receives.
  client = new LanguageClient(
    'pcl',
    'PCL Language Server',
    serverOptions,
    clientOptions
  );

  // Start the client (this will also launch the server)
  client.start();

  // Log activation
  window.showInformationMessage('PCL Language Support activated!');
}

export function deactivate(): Thenable<void> | undefined {
  if (!client) {
    return undefined;
  }
  return client.stop();
}
