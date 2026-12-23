-- PCL for Neovim: filetype, language server and tree-sitter in one call.
--
--   require('pcl').setup()
--
-- Nothing here parses PCL. Diagnostics, completion, hover, definition,
-- references, rename and formatting come from `pcl-lsp`; highlighting, folding
-- and indentation come from the tree-sitter grammar in `../tree-sitter-pcl`.
-- This module only wires the two to Neovim.
--
-- This file was written on a host without Neovim: it has not been loaded.
-- `docs/guides/EDITORS.md` lists the commands that check it.

local M = {}

---@class pcl.Options
---@field cmd string[] Command that starts the language server.
---@field root_markers string[] Files or directories that mark a PCL project.
---@field lsp boolean Register and enable the language server.
---@field treesitter boolean Register the tree-sitter grammar and its queries.
---@field grammar_dir string|nil Directory of `tree-sitter-pcl`; found from this file when nil.
---@field parser_path string|nil A compiled `pcl.so` / `pcl.dll`, when the parser is not built by nvim-treesitter.
---@field on_attach fun(client: table, bufnr: integer)|nil
---@field capabilities table|nil

---@type pcl.Options
M.defaults = {
  cmd = { 'pcl-lsp', '--stdio' },
  -- `pcl.json` is the project manifest, `.pcl/` holds local configuration; the
  -- CLI resolves a project root from the same two names.
  root_markers = { 'pcl.json', '.pcl', '.git' },
  lsp = true,
  treesitter = true,
  grammar_dir = nil,
  parser_path = nil,
  on_attach = nil,
  capabilities = nil,
}

--- Register `*.pcl` as filetype `pcl`. Safe to call more than once.
function M.register_filetype()
  vim.filetype.add({ extension = { pcl = 'pcl' } })
end

---@param opts pcl.Options|nil
function M.setup(opts)
  local options = vim.tbl_deep_extend('force', M.defaults, opts or {})

  M.register_filetype()

  if options.lsp then
    require('pcl.lsp').setup(options)
  end

  if options.treesitter then
    require('pcl.treesitter').setup(options)
  end

  return options
end

return M
