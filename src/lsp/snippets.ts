/**
 * PCL Language Server - Code Snippets
 *
 * Snippet templates for common PCL patterns
 */

import { MERGE_MODES, PERSONA_TIERS } from '../types';
import { SnippetDefinition } from './completion-types';

/**
 * All PCL snippets
 */
export const PCL_SNIPPETS: SnippetDefinition[] = [
  // Persona snippets
  {
    label: 'persona',
    detail: 'Create a new persona',
    documentation:
      'Persona declaration with registry metadata, its intent and the settings the runtime applies',
    snippet: `persona \${1:PERSONA_NAME} {
  name: "\${2:Display Name}"
  version: "\${3:1.0.0}"
  description: "\${4:Description of the persona}"

  intent: """
  \${5:What the persona does, and how}
  """
  tier: \${6|${PERSONA_TIERS.join(',')}|}
  temperature: \${7:0.7}
}`,
    contexts: ['global'],
    sortPriority: 1,
  },

  {
    label: 'persona-minimal',
    detail: 'Create a minimal persona',
    documentation: 'Minimal persona: an intent',
    snippet: `persona \${1:PERSONA_NAME} {
  intent: "\${2:What the persona does}"
}`,
    contexts: ['global'],
    sortPriority: 2,
  },

  // Team snippets — a team is its clauses and has no property (E_SEMANTIC_139)
  {
    label: 'team',
    detail: 'Create a new team',
    documentation: 'Team declaration with multiple personas',
    snippet: `team \${1:TEAM_NAME} {
  members: [\${2:PERSONA1}, \${3:PERSONA2}]
  primary: \${4:PERSONA1}
  merge: \${5|${MERGE_MODES.join(',')}|}
}`,
    contexts: ['global'],
    sortPriority: 3,
  },

  {
    label: 'team-consensus',
    detail: 'Create a consensus-based team',
    documentation: 'Team using consensus merge strategy',
    snippet: `team \${1:TEAM_NAME} {
  members: [\${2:PERSONA1}, \${3:PERSONA2}, \${4:PERSONA3}]
  merge: consensus
  quorum: \${5:2}/\${6:3}
}`,
    contexts: ['global'],
    sortPriority: 4,
  },

  // Workflow snippets — `name` is the identifier (E_SEMANTIC_105)
  {
    label: 'workflow',
    detail: 'Create a new workflow',
    documentation: 'Sequential workflow declaration',
    snippet: `workflow \${1:WORKFLOW_NAME} {
  description: "\${2:What the workflow produces}"
  version: "\${3:1.0.0}"

  steps: \${4:PERSONA1} -> \${5:PERSONA2}
}`,
    contexts: ['global'],
    sortPriority: 5,
  },

  {
    label: 'workflow-parallel',
    detail: 'Create a parallel workflow',
    documentation: 'Workflow with parallel execution',
    snippet: `workflow \${1:WORKFLOW_NAME} {
  steps: \${2:PERSONA1} || \${3:PERSONA2} || \${4:PERSONA3}
}`,
    contexts: ['global'],
    sortPriority: 6,
  },

  {
    label: 'workflow-conditional',
    detail: 'Create a conditional workflow',
    documentation: 'Workflow with conditional branching',
    snippet: `workflow \${1:WORKFLOW_NAME} {
  steps: if \${2:input.urgent} then \${3:PERSONA1} else \${4:PERSONA2}
}`,
    contexts: ['global'],
    sortPriority: 7,
  },

  // Skill snippets — one property, description, and its members (E_SEMANTIC_140)
  {
    label: 'skill',
    detail: 'Create a new skill',
    documentation:
      'Skill declaration: a fragment a persona composes with requires(...)',
    snippet: `skill \${1:SKILL_NAME} {
  description: "\${2:What the skill adds}"
  instructions: "\${3:What a persona composing it is told}"
  category: "\${4:technical}"
  items: [
    "\${5:skill-item-1}",
    "\${6:skill-item-2}"
  ]
}`,
    contexts: ['global'],
    sortPriority: 8,
  },

  // Property snippets
  {
    label: 'settings',
    detail: 'Add model settings',
    documentation:
      'The model class and sampling settings the runtime applies. The host maps a tier to a model (createRuntime({ tierModels })); to pin the id itself, write `model: "…"` instead of `tier` — never both (E_SEMANTIC_162).',
    snippet: `tier: \${1|${PERSONA_TIERS.join(',')}|}
temperature: \${2:0.7}
max_tokens: \${3:2000}`,
    contexts: ['persona'],
    sortPriority: 10,
  },

  {
    label: 'metadata',
    detail: 'Add metadata block',
    documentation:
      'Free-form metadata every document export carries (the ARAL metadata section on a persona). A team has no metadata (E_SEMANTIC_139).',
    snippet: `metadata: {
  id: "\${1:id}"
  name: "\${2:Name}"
  version: "\${3:1.0.0}"
}`,
    contexts: ['persona', 'workflow'],
    sortPriority: 11,
  },

  {
    label: 'intent',
    detail: 'Add a multi-line intent',
    documentation: "The persona's purpose, stated to the model",
    snippet: `intent: """
\${1:What the persona does, and how}
"""`,
    contexts: ['persona'],
    sortPriority: 12,
  },

  {
    label: 'access',
    detail: 'Add an access block (resource authorization)',
    documentation:
      "What the persona's capabilities may be called with, decided before the handler runs — default deny (ADR-015). A capability argument must be typed `Path`, `Url`, … to be governed.",
    snippet: `access {
  path {
    platform: \${1|posix,windows|}
    allow read under "\${2:/srv/project}"
    deny under "\${3:/srv/project/.git}"
  }
}`,
    contexts: ['persona'],
    sortPriority: 13,
  },

  // Import/Export snippets
  {
    label: 'import',
    detail: 'Import from another file',
    documentation: 'Import declarations from another PCL file',
    snippet: `import { \${1:PERSONA} } from "\${2:./file.pcl}"`,
    contexts: ['global'],
    sortPriority: 20,
  },

  {
    label: 'export',
    detail: 'Export declarations',
    documentation: 'Export declarations for use in other files',
    snippet: `export { \${1:PERSONA} }`,
    contexts: ['global'],
    sortPriority: 21,
  },

  // Comment snippets
  {
    label: 'comment-block',
    detail: 'Add a block comment',
    documentation: 'Multi-line comment block',
    snippet: `/**
 * \${1:Description}
 */`,
    contexts: ['global'],
    sortPriority: 30,
  },
];

/**
 * Get snippets applicable in the current context
 */
export function getSnippetsForContext(context: string): SnippetDefinition[] {
  // A snippet with no declared contexts is valid everywhere; otherwise it must
  // list the requested context. Accepting anything tagged 'global' regardless
  // of the request would offer top-level declarations inside a block.
  //
  // A context nobody declares (or an empty one) means the caller could not
  // determine where the cursor is: fall back to the top level rather than
  // returning nothing.
  const knownContexts = new Set(
    PCL_SNIPPETS.flatMap((snippet) => snippet.contexts ?? [])
  );
  const effectiveContext = knownContexts.has(context) ? context : 'global';

  return PCL_SNIPPETS.filter(
    (snippet) =>
      !snippet.contexts || snippet.contexts.includes(effectiveContext)
  ).sort((a, b) => (a.sortPriority || 100) - (b.sortPriority || 100));
}
