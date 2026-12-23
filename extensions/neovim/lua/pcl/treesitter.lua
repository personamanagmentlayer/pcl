-- Registers the PCL tree-sitter grammar and its queries.
--
-- The grammar and the queries live in `extensions/tree-sitter-pcl`; they are
-- not copied here, so there is one set of queries to keep correct. The queries
-- are read from that directory and handed to Neovim with
-- vim.treesitter.query.set(), which needs no `queries/pcl/` directory on the
-- runtimepath.
--
-- The parser itself still has to be built from the grammar:
--
--   * with nvim-treesitter, `:TSInstall pcl` after setup() (needs the
--     tree-sitter CLI and a C compiler), or
--   * by hand: `cd extensions/tree-sitter-pcl && npx tree-sitter generate &&
--     npx tree-sitter build -o pcl.so`, then pass parser_path = '/abs/pcl.so'.

local M = {}

local QUERY_NAMES = { 'highlights', 'folds', 'indents', 'locals' }

--- Directory of tree-sitter-pcl: the option, else the sibling of this plugin.
local function grammar_dir(options)
  if options.grammar_dir then
    return options.grammar_dir
  end
  local source = debug.getinfo(1, 'S').source:sub(2)
  -- <repo>/extensions/neovim/lua/pcl/treesitter.lua -> <repo>/extensions/tree-sitter-pcl
  local plugin_root = vim.fs.dirname(vim.fs.dirname(vim.fs.dirname(source)))
  return vim.fs.joinpath(vim.fs.dirname(plugin_root), 'tree-sitter-pcl')
end

local function read(path)
  local file = io.open(path, 'rb')
  if not file then
    return nil
  end
  local text = file:read('*a')
  file:close()
  return text
end

local function register_queries(dir)
  local missing = {}
  for _, name in ipairs(QUERY_NAMES) do
    local text = read(vim.fs.joinpath(dir, 'queries', name .. '.scm'))
    if text then
      vim.treesitter.query.set('pcl', name, text)
    else
      table.insert(missing, name .. '.scm')
    end
  end
  if #missing > 0 then
    vim.notify(
      'pcl.nvim: missing tree-sitter queries in ' .. dir .. ': ' .. table.concat(missing, ', '),
      vim.log.levels.WARN
    )
  end
end

--- nvim-treesitter has two incompatible registration APIs (master and main).
local function register_with_nvim_treesitter(dir)
  local ok, parsers = pcall(require, 'nvim-treesitter.parsers')
  if not ok then
    return false
  end

  if type(parsers.get_parser_configs) == 'function' then
    -- master branch
    parsers.get_parser_configs().pcl = {
      install_info = {
        url = dir,
        files = { 'src/parser.c' },
        requires_generate_from_grammar = true,
      },
      filetype = 'pcl',
    }
    return true
  end

  -- main branch: parsers are plain entries, re-added on every TSUpdate.
  local function add()
    require('nvim-treesitter.parsers').pcl = {
      install_info = { path = dir, generate = true },
    }
  end
  add()
  vim.api.nvim_create_autocmd('User', {
    pattern = 'TSUpdate',
    group = vim.api.nvim_create_augroup('PclTreesitter', { clear = true }),
    callback = add,
  })
  return true
end

---@param options pcl.Options
function M.setup(options)
  local dir = grammar_dir(options)

  register_queries(dir)
  vim.treesitter.language.register('pcl', 'pcl')

  if options.parser_path then
    local ok, err = pcall(vim.treesitter.language.add, 'pcl', { path = options.parser_path })
    if not ok then
      vim.notify('pcl.nvim: cannot load the parser at ' .. options.parser_path .. ': ' .. tostring(err), vim.log.levels.WARN)
    end
  else
    register_with_nvim_treesitter(dir)
  end

  -- Start highlighting for PCL buffers once a parser exists. pcall: a buffer
  -- opened before the parser is built must not raise an error on every open.
  vim.api.nvim_create_autocmd('FileType', {
    group = vim.api.nvim_create_augroup('PclTreesitterStart', { clear = true }),
    pattern = 'pcl',
    callback = function(args)
      if not pcall(vim.treesitter.start, args.buf, 'pcl') then
        return
      end
      -- Tree-sitter indentation needs nvim-treesitter (main branch API).
      local has_plugin, plugin = pcall(require, 'nvim-treesitter')
      if has_plugin and type(plugin.indentexpr) == 'function' then
        vim.bo[args.buf].indentexpr = "v:lua.require'nvim-treesitter'.indentexpr()"
      end
    end,
  })
end

return M
