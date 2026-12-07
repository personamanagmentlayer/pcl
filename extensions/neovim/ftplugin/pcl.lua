-- Buffer-local defaults for PCL files. `pcl-lsp` formats with two spaces unless
-- the client asks otherwise (src/formatter), so the editor settings agree with
-- the formatter instead of fighting it on every save.
vim.bo.commentstring = '// %s'
vim.bo.comments = 's1:/*,mb:*,ex:*/,://'
vim.bo.shiftwidth = 2
vim.bo.softtabstop = 2
vim.bo.expandtab = true
