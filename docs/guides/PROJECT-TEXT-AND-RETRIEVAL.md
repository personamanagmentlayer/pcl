# Prompts in files, and answers grounded on your documents

This guide builds a support persona whose instructions live in a Markdown file
of the project, and which answers from passages your own search returns before
each message. It uses two constructs of [LANGUAGE.md](../reference/LANGUAGE.md):

- `const X from "./file.md"` — a constant whose value is the text of a project
  file ([Text from a project file](../reference/LANGUAGE.md#text-from-a-project-file-const-x-from));
- `retrieval { }` — a capability the runtime invokes before the model
  ([Retrieval](../reference/LANGUAGE.md#retrieval-passages-before-each-message)).

PCL never fetches a URL and never talks to a database: the file names what is
asked for, and your code — in the project, or in the host — does the work.

## The project

```text
support-desk/
├── pcl.json
├── support.pcl
├── suite.json
├── prompts/
│   └── support-policy.md
└── capabilities/
    └── searchDocs.ts
```

`pcl.json` marks the root of the project. It is required: a text is read only
from a project that has one.

```json
{
  "name": "support-desk",
  "version": "0.1.0"
}
```

## 1. The instructions, as prose

`prompts/support-policy.md` is reviewed and versioned like any other document:

```markdown
You answer customer questions about the product.

- Answer only from the passages you are given; say so when they do not cover the question.
- Quote the source of every fact you use.
- Never promise a refund, a delivery date or a feature.
```

`support.pcl` names it once and reads it where a literal would go:

```pcl
// ⛔ compiles only inside the project above, with capabilities/searchDocs.ts
// (checked with `pcl check` and `pcl eval`, 2026-12-18)
const SupportPolicy from "./prompts/support-policy.md"

fn searchDocs(query: String, limit: Int) -> {
  passages: Array<{ text: String, source?: String }>
}

persona Support {
  intent: SupportPolicy
  retrieval {
    source: searchDocs
    limit: 4
    timeout: 5s
  }
}

workflow Answer {
  steps: Support
}
```

What `pcl check` holds the text to, before a byte reaches a prompt: a path
relative to the file, inside the project, committed (not excluded by a
`.gitignore`), not hidden (`.env*`, `.git/`…), not third-party code, one name
only (no hard link), at most 256 KiB of UTF-8, no invisible or control
character, no secret. Each refusal names the file relative to the project and
the line and column — never the text.

The text is an **instruction**: it reaches the system prompt exactly as the
literal would. Do not include a page you have not reviewed; content that must
stay data goes through retrieval, below.

## 2. The search, as your code

A `fn` declares the capability; its body lives in `capabilities/`. The shape a
retrieval source must have is fixed — `query` and `limit` in, `passages` out:

```ts
// capabilities/searchDocs.ts — the search PCL invokes before each message.
// PCL validates the arguments before this runs and the result after it.
export default async function searchDocs(
  args: { query: string; limit: number },
  context: {
    persona: string;
    agent: string | null;
    caller: string | null;
    signal?: AbortSignal;
  }
): Promise<{ passages: { text: string; source?: string }[] }> {
  const words = args.query.toLowerCase().split(/\W+/).filter(Boolean);
  const hits = DOCS.filter((doc) =>
    words.some((word) => doc.text.toLowerCase().includes(word))
  );
  return { passages: hits.slice(0, args.limit) };
}

const DOCS = [
  { text: 'Exports run nightly at 02:00 UTC.', source: 'docs/exports.md' },
  { text: 'An export can be re-run from Settings.', source: 'docs/exports.md' },
];
```

Replace `DOCS` with your index — a vector store, a full-text engine, an API.
A Python or Go search is a `capabilities/searchDocs.cap.json` running your
executable instead (one JSON request on stdin, one JSON response on stdout).

**Who is asking.** `context.caller` is the authenticated subject when the
persona is served over HTTP (`pcl serve`), and `null` from the CLI. A search
that serves several customers must use it to decide which documents a request
may see: PCL passes the identity and does not filter what you return. It never
writes `caller` to an event, a log or a prompt.

**What PCL does with the result.** It refuses more than `limit` passages, a
passage over 4 000 characters or a `source` over 256 — never cuts them; puts
each passage in the conversation, just before the message, inside
`<retrieved source="…">`, with the instruction that it is data — never in the
system prompt; and fails the send, with no model call, if the search throws,
times out or returns another shape. Your error's text is never shown to the
model, to an event or to an HTTP caller.

## 3. Check it, replay it

```sh
pcl check support.pcl
```

`pcl eval` replays a case offline, with no key and no network: the
retrieval consumes the scripted result of its capability, so what the persona
reads is fixed.

```json
{
  "name": "support-desk",
  "cases": [
    {
      "name": "answers from the retrieved passages",
      "file": "support.pcl",
      "workflow": "Answer",
      "input": "When do exports run?",
      "capabilities": {
        "searchDocs": [
          {
            "result": {
              "passages": [
                {
                  "text": "Exports run nightly at 02:00 UTC.",
                  "source": "docs/exports.md"
                }
              ]
            }
          }
        ]
      },
      "script": {
        "Support": [
          { "content": "Exports run nightly at 02:00 UTC (docs/exports.md)." }
        ]
      },
      "expect": {
        "status": "completed",
        "output": {
          "equals": "Exports run nightly at 02:00 UTC (docs/exports.md)."
        }
      }
    }
  ]
}
```

```sh
pcl eval suite.json
# ✓ answers from the retrieved passages — completed, 1 invocation(s), …
```

## 4. While you edit

- The editor's hover on `SupportPolicy` shows the file, its length and its
  SHA-256 digest; a session started with `pcl session` reloads the program when
  you save `support-policy.md`, and keeps the version it loaded last if the new
  text is refused.
- `explain` (`/persona explain Support` in a session) shows the constant as
  `text of prompts/support-policy.md (… characters, sha256 …)`, and states the
  data flow: every message the persona receives is sent to `searchDocs`.

## What this does not do

- **No URL is fetched.** `const X from "https://…"` is refused. Save the page
  in the project, or read it at run time with a capability whose URL argument
  is a resource governed by `access { }`.
- **Links in a Markdown text are not followed.** A relative link stays text,
  and `pcl check` warns with its line (E_SEMANTIC_189).
- **A signed, published or installed program cannot read a text**: it has no
  project around it, and the text would be outside what the signature and the
  registry cover.
- **Agentic search** — the model deciding when to search — is a capability in
  `capabilities: [...]`, which needs nothing from this guide.
