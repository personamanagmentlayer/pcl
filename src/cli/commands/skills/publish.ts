/**
 * Skill Publish CLI Command
 *
 * Publishes a skill to the registry under a scoped name (ADR-079):
 * `pcl skill publish <file> --package @org/package` stores it as
 * `@org/package/<skill name>`, the reference `pcl skill install` resolves.
 *
 * There is no unscoped publish. A flat name belongs to nobody, so anyone
 * could publish the name a trusted skill is known by — dependency confusion.
 * Under a scope, the registry admits only members of `@org` (the first
 * publish under it claims it), so a name in `@acme/` was published by
 * someone `@acme` admitted.
 */

import { readFile } from 'fs/promises';
import { readFileSync } from 'fs';
import { createPrivateKey, type KeyObject } from 'node:crypto';
import { parseSkillMd } from '../../../skills/skill-loader.js';
import { SkillCompiler } from '../../../skills/skill-compiler.js';
import { openRegistryOrExit } from '../../config/registry.js';
import { formatError } from '../../utils/output.js';
import type { ArtifactType } from '../../../registry/interfaces.js';
import { parsePackageScope, SCOPED_SEGMENT } from '../../../registry/scope.js';
import {
  buildTextManifest,
  signManifest,
  SIGNATURE_ALGORITHMS,
  type DetachedSignature,
  type SignatureAlgorithm,
} from '../../../security/signature.js';
import { canonicalSkillDigest } from '../../../loader/skill-source.js';
import { skillVersionIdentity } from '../../../loader/skill-signature.js';

export interface SkillPublishOptions {
  backend?: string;
  /** `@org/package`: required. */
  package?: string;
  public?: boolean;
  tags?: string;
  author?: string;
  license?: string;
  /**
   * Signs the published version (ADR-081, reinforced signatures): a
   * `skillSources.registry.signers` policy refuses an unsigned version from
   * a listed organisation, and nothing in PCL produced that signature until
   * this flag existed. Requires at least one of `keyEd25519` / `keyMlDsa`.
   */
  signer?: string;
  keyEd25519?: string;
  keyMlDsa?: string;
}

/**
 * The private keys `--signer` names, one per algorithm, validated the way
 * `pcl sign` validates them (`src/cli/commands/sign.ts`): a key that does not
 * load, or loads as the wrong algorithm, refuses the publish before anything
 * is sent to the registry — signing with the wrong key is worse than not
 * signing, because a reader trusts the result.
 */
function signingKeys(
  options: Pick<SkillPublishOptions, 'keyEd25519' | 'keyMlDsa'>
): Partial<Record<SignatureAlgorithm, KeyObject>> {
  const paths: Partial<Record<SignatureAlgorithm, string>> = {
    ...(options.keyEd25519 ? { ed25519: options.keyEd25519 } : {}),
    ...(options.keyMlDsa ? { 'ml-dsa-65': options.keyMlDsa } : {}),
  };
  const keys: Partial<Record<SignatureAlgorithm, KeyObject>> = {};
  for (const algorithm of SIGNATURE_ALGORITHMS) {
    const path = paths[algorithm];
    if (!path) continue;
    let key: KeyObject;
    try {
      key = createPrivateKey(readFileSync(path, 'utf8'));
    } catch (error) {
      refuse(
        `Cannot sign: the ${algorithm} key at ${path} does not load.`,
        error instanceof Error ? error.message : String(error)
      );
    }
    if (key.asymmetricKeyType !== algorithm) {
      refuse(
        `Cannot sign: the key at ${path} is a ${key.asymmetricKeyType ?? 'non-asymmetric'} key.`,
        `--key-${algorithm} takes a ${algorithm} private key (pcl keygen writes <prefix>.${algorithm}.key).`
      );
    }
    keys[algorithm] = key;
  }
  return keys;
}

/**
 * The signature a publish of `identity` (`@org/package/name@version`) with
 * text `content` carries under `options`, or `undefined` when the caller
 * asked for none — `--signer` alone, with no key, is a usage error, never a
 * silent unsigned publish.
 *
 * The manifest is `buildTextManifest`'s (ADR-081): a skill is Markdown, not
 * a persona declaration, so this is not `pcl sign`'s manifest shape, but the
 * same `signManifest` over the same canonical digest
 * (`canonicalSkillDigest`) `pcl skill install` pins and `pinnedSignatureProblem`
 * verifies at every load — one digest function, never two.
 */
function signatureFor(
  identity: string,
  content: string,
  options: Pick<SkillPublishOptions, 'signer' | 'keyEd25519' | 'keyMlDsa'>
): DetachedSignature | undefined {
  if (
    options.signer === undefined &&
    options.keyEd25519 === undefined &&
    options.keyMlDsa === undefined
  ) {
    return undefined;
  }
  if (options.signer === undefined) {
    refuse(
      'Cannot sign: --signer is required.',
      'It is the label the signature records, matched against skillSources.registry.signers at load (--signer <label>, the --trusted-signer spelling).'
    );
  }
  const keys = signingKeys(options);
  if (Object.keys(keys).length === 0) {
    refuse(
      'Cannot sign: no signing key.',
      'Pass --key-ed25519 and/or --key-ml-dsa-65 (pcl keygen writes a key pair).'
    );
  }
  const digest = canonicalSkillDigest(content);
  return signManifest(
    buildTextManifest(identity, digest),
    options.signer,
    keys
  );
}

function refuse(...lines: string[]): never {
  console.error(formatError(lines[0]!));
  for (const line of lines.slice(1)) console.error(line);
  process.exit(1);
}

/**
 * Publish a skill to the registry
 */
export async function skillPublishCommand(
  filePath: string,
  options: SkillPublishOptions = {}
): Promise<void> {
  const { backend, public: isPublic = false, tags, author, license } = options;

  // Decided before anything is read: a publish without a scope is refused,
  // never published under a flat name.
  if (options.package === undefined) {
    refuse(
      `Cannot publish ${filePath}: no scope.`,
      'A skill is published under an organisation it belongs to: --package @org/package.',
      'The first publish under an organisation claims it for you; later ones need a member of it.'
    );
  }
  const scope = parsePackageScope(options.package);
  if (scope === null) {
    refuse(
      `Cannot publish ${filePath}: "${options.package}" is not a scope.`,
      'Write --package @org/package: two parts, each lowercase letters, digits and hyphens (at most 64 characters, not starting with a hyphen).'
    );
  }

  try {
    console.log(`Publishing skill: ${filePath}`);

    // Read and parse skill
    const content = await readFile(filePath, 'utf-8');
    const skill = parseSkillMd(content);

    // Compile skill
    const compiler = new SkillCompiler();
    const result = compiler.compile(skill);

    if (!result.success) {
      console.error(formatError('Skill compilation failed!'));
      result.errors.forEach((err) => console.error(`  • ${err}`));
      process.exit(1);
    }

    // The published version is the document's own. Defaulting it here would
    // put a version in the registry that the skill file does not carry, so an
    // undeclared version is a refusal naming the field to add.
    if (!skill.version) {
      refuse(
        `Cannot publish ${filePath}`,
        'The skill declares no version, and the registry addresses every artifact by one.',
        `Add a semantic version to the frontmatter of ${filePath}, for example:`,
        '  version: 1.0.0'
      );
    }
    if (!SCOPED_SEGMENT.test(skill.name)) {
      refuse(
        `Cannot publish ${filePath}: its name "${skill.name}" cannot end a scoped name.`,
        'A skill name is lowercase letters, digits and hyphens (at most 64 characters, not starting with a hyphen).'
      );
    }
    const name = `@${scope.org}/${scope.package}/${skill.name}`;

    // Computed, and refused if it cannot be produced, before anything is
    // sent to the registry: a signature attached after the fact would leave
    // a window where the published version is unsigned.
    const signature = signatureFor(
      skillVersionIdentity(name, skill.version),
      content,
      options
    );

    // Connect to registry
    const registry = await openRegistryOrExit(backend, 'publish a skill');

    // `category`, `complexity` and `tools` are what `pcl skill search
    // --category/--complexity/--tools` filters on: left out, a published
    // skill is invisible to every one of those filters.
    const artifactVersion = skill.version;
    const metadata = {
      name,
      version: artifactVersion,
      description: skill.description,
      author: author || skill.metadata?.author,
      license: license || skill.metadata?.license || 'MIT',
      tags: tags ? tags.split(',').map((t) => t.trim()) : [],
      skills: skill.dependencies || [],
      category: skill.category,
      complexity: skill.complexity,
      tools: skill.tools ?? [],
      // Compiled figures, so `pcl skill search` shows the token and example
      // counts of the artifact instead of "N/A" and "0" for every result.
      tokenCount: result.skill!.metadata.tokenCount,
      exampleCount: result.skill!.metadata.exampleCount,
    };

    // A scoped name is unique among live artifacts (its slug is the name):
    // publishing it again adds a version to it.
    const existing = await registry.readBySlug(name);
    if (!existing.ok) refuse('Publish failed!', existing.error.message);

    let written;
    if (existing.value === null) {
      console.log('\nCreating artifact in registry...');
      written = await registry.create({
        type: 'skill' as ArtifactType,
        metadata,
        source: content,
        stats: { downloads: 0, stars: 0, views: 0 },
        published: isPublic,
        deleted: false,
        ...(signature && { signature }),
      });
    } else {
      console.log(`\nAdding version ${artifactVersion} to ${name}...`);
      const { name: _same, ...changed } = metadata;
      written = await registry.update(existing.value.id, {
        metadata: changed,
        source: content,
        ...(isPublic && { published: true }),
        ...(signature && { signature }),
      });
    }

    if (!written.ok) {
      if (written.error.code === 'FORBIDDEN') {
        refuse(
          `Cannot publish ${name}: @${scope.org} is not yours.`,
          written.error.message
        );
      }
      refuse('Publish failed!', written.error.message);
    }
    const stored = written.value;

    console.log('\n✓ Skill published successfully!');
    console.log(`  ID: ${stored.id}`);
    console.log(`  Name: ${stored.metadata.name}`);
    console.log(`  Version: ${stored.metadata.version}`);
    console.log(`  Hash: ${result.skill!.hash}`);
    console.log(`  Public: ${stored.published ? 'Yes' : 'No'}`);
    if (signature) {
      console.log(
        `  Signed: ${Object.keys(signature.signatures).join(' + ')} by ${signature.signer}`
      );
    }
    if (stored.published) {
      console.log('\nInstall it with:');
      console.log(`  pcl skill install ${name}@${stored.metadata.version}`);
    } else {
      console.log(
        `\nA draft: publish it with --public to make it installable.`
      );
    }
  } catch (error) {
    console.error(
      formatError(
        `Publish error: ${error instanceof Error ? error.message : String(error)}`
      )
    );
    process.exit(1);
  }
}
