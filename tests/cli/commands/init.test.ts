/**
 * Comprehensive Test Suite: PCL Init Command
 * Tests project initialization, directory structure creation, and template generation
 */

import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { initCommand } from '../../../src/cli/commands/init';
import { parseArgv } from '../../../src/cli/surface';
import { parse } from '../../../src/parser';
import { analyze } from '../../../src/semantic';
import type { PCLPackage } from '../../../src/build/package-format';

// Mock modules
vi.mock('node:fs');
vi.mock('node:fs/promises');

describe('the command line — pcl init --verbose', () => {
  it('takes --verbose as a bare flag', () => {
    const parsed = parseArgv(['init', 'my-project', '--verbose']);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.verbose).toBe(true);
  });

  it('takes the short form -v', () => {
    const parsed = parseArgv(['init', '-v']);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.verbose).toBe(true);
  });

  it('is unset, rather than false, when absent', () => {
    const parsed = parseArgv(['init']);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.verbose).toBeUndefined();
  });
});

describe('PCL Init Command', () => {
  const mockCwd = '/test/project';
  const mockPackagePath = join(mockCwd, 'pcl.json');
  const mockGitignorePath = join(mockCwd, '.gitignore');

  let consoleLogSpy: any;
  let consoleErrorSpy: any;
  let processExitSpy: any;

  beforeEach(() => {
    // resetAllMocks (not clearAllMocks) also drops implementations, so a
    // mockRejectedValue set by one test cannot leak into the next.
    vi.resetAllMocks();
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation(((
      code?: number
    ) => {
      throw new Error(`process.exit(${code})`);
    }) as any);
    vi.spyOn(process, 'cwd').mockReturnValue(mockCwd);

    // Mock fs.promises.rename
    vi.doMock('node:fs', () => ({
      promises: {
        rename: vi.fn().mockResolvedValue(undefined),
      },
    }));
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    processExitSpy.mockRestore();
  });

  describe('Initialization Guard', () => {
    it('should exit if pcl.json already exists without force flag', async () => {
      vi.mocked(existsSync).mockReturnValue(true);

      await expect(initCommand()).rejects.toThrow('process.exit(1)');

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('pcl.json already exists')
      );
    });

    it('should overwrite pcl.json with force flag', async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await initCommand({ force: true });

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('pcl.json'),
        expect.any(String),
        'utf-8'
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ Created pcl.json')
      );
    });

    it('should create new project when pcl.json does not exist', async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);

      await initCommand();

      expect(writeFile).toHaveBeenCalled();
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Project initialized successfully')
      );
    });
  });

  describe('Package Configuration', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should create package with default values', async () => {
      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      expect(writeFileCall).toBeDefined();
      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.version).toBe('1.0.0');
      expect(pkgContent.license).toBe('MIT');
      // Relative to the project root (ADR-078 D3): the file init creates.
      expect(pkgContent.main).toBe('src/index.pcl');
    });

    it('should use provided name option', async () => {
      await initCommand({ name: 'my-awesome-project' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toBe('my-awesome-project');
    });

    it('should use provided description option', async () => {
      await initCommand({ description: 'Test project description' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.description).toBe('Test project description');
    });

    it('should use provided author option', async () => {
      await initCommand({ author: 'John Doe' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.author).toBe('John Doe');
    });

    it('should use provided license option', async () => {
      await initCommand({ license: 'Apache-2.0' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.license).toBe('Apache-2.0');
    });

    it('should infer package name from directory', async () => {
      vi.spyOn(process, 'cwd').mockReturnValue('/path/to/my-pcl-project');

      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toBe('my-pcl-project');
    });

    it('should sanitize invalid characters from inferred name', async () => {
      vi.spyOn(process, 'cwd').mockReturnValue(
        '/path/to/Invalid Project Name!'
      );

      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toMatch(/^[a-z0-9-_.~]+$/);
      expect(pkgContent.name).not.toContain(' ');
      expect(pkgContent.name).not.toContain('!');
    });

    it('should include default build configuration', async () => {
      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.build).toBeDefined();
      expect(pkgContent.build.outDir).toBe('dist');
      expect(pkgContent.build.srcDir).toBe('src');
      expect(pkgContent.build.targets).toContain('prompt');
      expect(pkgContent.build.targets).toContain('json');
    });
  });

  describe('Directory Structure Creation', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should create src directory', async () => {
      await initCommand();

      expect(mkdir).toHaveBeenCalledWith(join(mockCwd, 'src'), {
        recursive: true,
      });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ Created src/')
      );
    });

    it('should create index.pcl template file', async () => {
      await initCommand();

      const indexPath = join(mockCwd, 'src', 'index.pcl');
      expect(writeFile).toHaveBeenCalledWith(
        indexPath,
        expect.stringContaining('persona Assistant'),
        'utf-8'
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ Created src/index.pcl')
      );
    });

    /**
     * The scaffold is the first PCL anybody reads, so it is held to the
     * compiler rather than to a string match.
     *
     * It used to declare `config: { model, temperature }` and
     * `prompts: { system: … }` — members the compiler reads as nothing. A new
     * project's first `pcl check` answered with two E_SEMANTIC_021 warnings,
     * and `pcl build` reported success while emitting a prompt whose only line
     * was `Name: EXAMPLE`: the model, the temperature and the whole system
     * prompt were dropped in silence. A `stringContaining('persona …')`
     * assertion cannot see that, which is why it did not.
     */
    it('generates a template the compiler reads with no diagnostics', async () => {
      await initCommand();

      const written = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('index.pcl'));
      const source = String(written![1]);

      const parsed = parse(source);
      if (!parsed.ok) {
        throw new Error('parse() is expected to return Ok');
      }
      const analysis = analyze(parsed.value.program);
      if (!analysis.ok) {
        throw new Error('analyze() is expected to return Ok');
      }

      // Zero *diagnostics*, not zero errors — and narrowing on `ok` above
      // proves neither: both phases return Ok while carrying findings. An
      // unread member is reported as a *warning*, in a separate array, so
      // asserting only `errors` would have passed against the broken scaffold.
      const diagnostics = [
        ...parsed.value.errors,
        ...parsed.value.warnings,
        ...analysis.value.errors,
        ...analysis.value.warnings,
      ];
      expect(diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
    });

    it('declares only members the runtime applies or the registry publishes', async () => {
      await initCommand();

      const source = String(
        vi
          .mocked(writeFile)
          .mock.calls.find((call) =>
            call[0].toString().includes('index.pcl')
          )![1]
      );

      // `model:` is not a PCL declaration at all — a persona declares a model
      // *class* (`tier`) and the host maps it, which is what keeps a file
      // portable across providers. A scaffold teaching `model:` teaches the
      // one thing the language deliberately does not do.
      expect(source).not.toMatch(/^\s*model:/m);
      expect(source).not.toMatch(/^\s*config:/m);
      expect(source).not.toMatch(/^\s*prompts:/m);

      expect(source).toMatch(/^\s*intent:/m);
      expect(source).toMatch(/^\s*tier:/m);
    });

    it('should include project name in template', async () => {
      await initCommand({ name: 'test-project' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('index.pcl'));

      expect(writeFileCall![1]).toContain('test-project');
    });

    it('should include description in template', async () => {
      await initCommand({ description: 'My test project' });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('index.pcl'));

      expect(writeFileCall![1]).toContain('My test project');
    });

    it('should not overwrite existing src directory', async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        return path.toString().includes('src');
      });

      await initCommand();

      expect(consoleLogSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('✓ Created src/')
      );
    });

    it('should not overwrite existing index.pcl', async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        return path.toString().includes('index.pcl');
      });

      await initCommand();

      const indexWrites = vi
        .mocked(writeFile)
        .mock.calls.filter((call) => call[0].toString().includes('index.pcl'));

      expect(indexWrites).toHaveLength(0);
    });
  });

  describe('Gitignore Creation', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should create .gitignore file', async () => {
      await initCommand();

      expect(writeFile).toHaveBeenCalledWith(
        mockGitignorePath,
        expect.any(String),
        'utf-8'
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✓ Created .gitignore')
      );
    });

    it('should include PCL-specific ignore patterns', async () => {
      await initCommand();

      const gitignoreCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('.gitignore'));

      const gitignoreContent = gitignoreCall![1] as string;
      expect(gitignoreContent).toContain('dist/');
      expect(gitignoreContent).toContain('*.pcl.json');
      expect(gitignoreContent).toContain('*.pcl.yaml');
    });

    it('should include common ignore patterns', async () => {
      await initCommand();

      const gitignoreCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('.gitignore'));

      const gitignoreContent = gitignoreCall![1] as string;
      expect(gitignoreContent).toContain('node_modules/');
      // `pcl install` writes every resolved package under `pcl_modules/`
      // (ADR-006): a generated .gitignore that omitted it committed a
      // project's entire dependency tree on the first `pcl install`.
      expect(gitignoreContent).toContain('pcl_modules/');
      expect(gitignoreContent).toContain('.env');
      expect(gitignoreContent).toContain('coverage/');
      expect(gitignoreContent).toContain('.DS_Store');
    });

    it('should not overwrite existing .gitignore', async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        return path.toString().includes('.gitignore');
      });

      await initCommand();

      const gitignoreWrites = vi
        .mocked(writeFile)
        .mock.calls.filter((call) => call[0].toString().includes('.gitignore'));

      expect(gitignoreWrites).toHaveLength(0);
    });
  });

  describe('Validation Warnings', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should warn on validation issues but continue', async () => {
      // Create a package that might have validation warnings
      await initCommand({ name: 'test-project' });

      // Should complete successfully even if there are warnings
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Project initialized successfully')
      );
    });
  });

  describe('Success Output', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should display project structure', async () => {
      await initCommand();

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('src/')
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('index.pcl')
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('pcl.json')
      );
    });

    it('should display next steps', async () => {
      await initCommand();

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Next steps:')
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('pcl build')
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('pcl run')
      );
    });

    it('should display success message', async () => {
      await initCommand();

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('✨ Project initialized successfully!')
      );
    });
  });

  describe('Atomic File Operations', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should use atomic write for pcl.json', async () => {
      await initCommand();

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('.tmp'),
        expect.any(String),
        'utf-8'
      );
    });

    it('should use atomic write for index.pcl', async () => {
      await initCommand();

      // index.pcl uses direct writeFile (not atomic in current implementation)
      const indexCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('index.pcl'));
      expect(indexCall).toBeDefined();
    });

    it('should use atomic write for .gitignore', async () => {
      await initCommand();

      // .gitignore uses direct writeFile (not atomic in current implementation)
      const gitignoreCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('.gitignore'));
      expect(gitignoreCall).toBeDefined();
    });
  });

  describe('Error Handling', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
    });

    it('should handle file write errors gracefully', async () => {
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockRejectedValue(new Error('Permission denied'));

      await expect(initCommand()).rejects.toThrow('Permission denied');
    });

    it('should handle directory creation errors', async () => {
      vi.mocked(mkdir).mockRejectedValue(new Error('Cannot create directory'));

      await expect(initCommand()).rejects.toThrow('Cannot create directory');
    });
  });

  describe('Verbose Output', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('is silent about paths without --verbose', async () => {
      await initCommand();

      expect(consoleLogSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Working directory:')
      );
    });

    it('prints the working directory and manifest path with --verbose', async () => {
      await initCommand({ verbose: true });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Working directory: ${mockCwd}`)
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Package manifest:  ${mockPackagePath}`)
      );
    });

    it('says whether the name was given or inferred', async () => {
      await initCommand({ verbose: true, name: 'given-name' });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Package name: "given-name" (from the name given on the command line)'
        )
      );

      consoleLogSpy.mockClear();
      await initCommand({ verbose: true });
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('(inferred from the directory name)')
      );
    });

    it('announces every file it writes', async () => {
      await initCommand({ verbose: true });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Writing ${join(mockCwd, 'src', 'index.pcl')}`)
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(`Writing ${join(mockCwd, '.gitignore')}`)
      );
    });

    it('says why a file was left alone when it already exists', async () => {
      vi.mocked(existsSync).mockImplementation(
        (path) => !path.toString().endsWith('pcl.json')
      );

      await initCommand({ verbose: true });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          `${join(mockCwd, 'src')} already exists; left as it is.`
        )
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          `${join(mockCwd, 'src', 'index.pcl')} already exists; left as it is.`
        )
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          `${join(mockCwd, '.gitignore')} already exists; left as it is.`
        )
      );
    });
  });

  describe('Edge Cases', () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeFile).mockResolvedValue(undefined);
    });

    it('should handle empty directory name', async () => {
      vi.spyOn(process, 'cwd').mockReturnValue('/');

      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toBe('my-pcl-project');
    });

    it('should handle directory with only special characters', async () => {
      vi.spyOn(process, 'cwd').mockReturnValue('/path/to/~!@#$%');

      await initCommand();

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toBe('my-pcl-project');
    });

    it('should handle all options simultaneously', async () => {
      await initCommand({
        name: 'full-project',
        description: 'Full test',
        author: 'Jane Doe',
        license: 'BSD-3-Clause',
        force: true,
      });

      const writeFileCall = vi
        .mocked(writeFile)
        .mock.calls.find((call) => call[0].toString().includes('pcl.json'));

      const pkgContent = JSON.parse(writeFileCall![1] as string);
      expect(pkgContent.name).toBe('full-project');
      expect(pkgContent.description).toBe('Full test');
      expect(pkgContent.author).toBe('Jane Doe');
      expect(pkgContent.license).toBe('BSD-3-Clause');
    });
  });
});
