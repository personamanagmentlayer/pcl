-- Loaded at startup when this directory is on the runtimepath, so `*.pcl`
-- files are recognised even if require('pcl').setup() is never called.
vim.filetype.add({ extension = { pcl = 'pcl' } })
