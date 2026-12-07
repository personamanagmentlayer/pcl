# PCL language server for JetBrains IDEs (LSP4IJ)

This template configures [LSP4IJ](https://github.com/redhat-developer/lsp4ij)
to start `pcl-lsp` for `*.pcl` files. There is no PCL plugin: LSP4IJ is the
client, `pcl-lsp` is the server, and nothing here is specific to one IDE.

The full walk-through, including highlighting and what to do when the server
does not start, is in `docs/guides/EDITORS.md`.

## Use the template

1. Install **LSP4IJ** from the JetBrains Marketplace.
2. `Settings | Languages & Frameworks | Language Servers`, then **+**.
3. Choose **Import from template** and select this directory
   (`extensions/jetbrains/lsp4ij-template`).

If your LSP4IJ version has no import, or rejects `template.json`, create the
server by hand. The template format was written from the LSP4IJ documentation
on a host with no JetBrains IDE and has not been loaded by LSP4IJ:

| Field       | Value                                        |
| ----------- | -------------------------------------------- |
| Name        | `PCL Language Server`                        |
| Command     | `pcl-lsp --stdio`                            |
| Mappings    | File name pattern `*.pcl`, language id `pcl` |

On Windows, `npm` installs `pcl-lsp.cmd`; use that name if the IDE cannot find
`pcl-lsp`.
