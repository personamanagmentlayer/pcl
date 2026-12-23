-- Registers `pcl-lsp` with whichever Neovim LSP API is available.
--
--   Neovim 0.11+          vim.lsp.config() + vim.lsp.enable()
--   nvim-lspconfig        a custom entry in lspconfig.configs
--   Neovim 0.8 - 0.10     a FileType autocmd calling vim.lsp.start()
--
-- All three launch the same command and use the same root markers, so the
-- server sees the same project whichever path was taken.

local M = {}

local SERVER = 'pcl_lsp'

local function missing_binary_message(cmd)
  return string.format(
    "pcl.nvim: '%s' is not executable. Build PCL (npm run build) and put the "
      .. "'pcl-lsp' binary on PATH, or pass cmd = { 'node', '/path/to/dist/lsp/server.js', '--stdio' } "
      .. 'to require("pcl").setup().',
    cmd[1]
  )
end

--- A refusal that names what is missing, once, instead of a silent no-op.
local function check_binary(cmd)
  if vim.fn.executable(cmd[1]) == 0 then
    vim.notify(missing_binary_message(cmd), vim.log.levels.WARN)
    return false
  end
  return true
end

local function native(options)
  vim.lsp.config(SERVER, {
    cmd = options.cmd,
    filetypes = { 'pcl' },
    root_markers = options.root_markers,
    capabilities = options.capabilities,
    on_attach = options.on_attach,
  })
  vim.lsp.enable(SERVER)
end

local function via_lspconfig(options)
  local lspconfig = require('lspconfig')
  local configs = require('lspconfig.configs')
  local util = require('lspconfig.util')

  if not configs[SERVER] then
    configs[SERVER] = {
      default_config = {
        cmd = options.cmd,
        filetypes = { 'pcl' },
        root_dir = util.root_pattern(unpack(options.root_markers)),
        single_file_support = true,
      },
      docs = {
        description = 'PCL language server (pcl-lsp): diagnostics, completion, hover, '
          .. 'definition, references, rename and formatting for .pcl files.',
      },
    }
  end

  lspconfig[SERVER].setup({
    cmd = options.cmd,
    capabilities = options.capabilities,
    on_attach = options.on_attach,
  })
end

local function via_autocmd(options)
  vim.api.nvim_create_autocmd('FileType', {
    group = vim.api.nvim_create_augroup('PclLsp', { clear = true }),
    pattern = 'pcl',
    callback = function(args)
      local name = vim.api.nvim_buf_get_name(args.buf)
      local found = vim.fs.find(options.root_markers, {
        path = name ~= '' and vim.fs.dirname(name) or vim.uv.cwd(),
        upward = true,
      })[1]
      vim.lsp.start({
        name = SERVER,
        cmd = options.cmd,
        root_dir = found and vim.fs.dirname(found) or nil,
        capabilities = options.capabilities,
        on_attach = options.on_attach,
      })
    end,
  })
end

---@param options pcl.Options
function M.setup(options)
  -- Warns when the binary is missing but still registers: it may be installed
  -- later in the session, and the warning says why nothing attaches until then.
  check_binary(options.cmd)

  if vim.lsp.config and vim.lsp.enable then
    native(options)
  elseif pcall(require, 'lspconfig') then
    via_lspconfig(options)
  else
    via_autocmd(options)
  end
end

return M
