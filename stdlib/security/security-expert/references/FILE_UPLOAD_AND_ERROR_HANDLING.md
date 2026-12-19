# Security Expert — Safe File Upload and A10 Exceptional Conditions

Reference material for the `security-expert` skill. See [SKILL.md](../SKILL.md).

## Safe File Upload

Uploads combine A01, A05 and A10: path traversal, stored XSS through SVG or
HTML, parser exploits, decompression bombs and resource exhaustion.

```ts
import crypto from 'node:crypto';
import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';

const ALLOWED = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['application/pdf', 'pdf'],
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 },
});

app.post('/documents', requireUser, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  // Trust the bytes, not the client's filename or Content-Type
  const detected = await fileTypeFromBuffer(req.file.buffer);
  const ext = detected && ALLOWED.get(detected.mime);
  if (!detected || !ext)
    return res.status(415).json({ error: 'unsupported file type' });

  const key = `${req.user.tenantId}/${crypto.randomUUID()}.${ext}`; // server-chosen name
  await objectStore.put(key, req.file.buffer, {
    contentType: detected.mime,
    contentDisposition: 'attachment', // never rendered inline from the app origin
  });
  await scanQueue.enqueue(key); // quarantined until the malware scan passes
  res.status(201).json({ id: key });
});
```

Also store outside the web root, serve user content from a **separate sandbox
domain**, re-encode images to strip payloads and metadata, reject or sanitise
SVG server-side, and when extracting archives cap entry count and total size and
reject any entry whose resolved path escapes the target directory.

## A10: Mishandling of Exceptional Conditions

New in 2025: failing open, leaking internals in errors, unchecked return values,
partial transactions. **Fail closed, fail atomically, fail quietly to the client
and loudly to the logs.**

```ts
// Fail closed: any error inside the decision is a denial
async function canApprove(user: User, invoice: Invoice): Promise<boolean> {
  try {
    const decision = await policyClient.check({
      user,
      action: 'invoice:approve',
      resource: invoice,
    });
    return decision.allow === true; // undefined, null, "true" → deny
  } catch (err) {
    logger.error({ err, userId: user.id }, 'policy check failed; denying');
    return false;
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly publicMessage: string
  ) {
    super(publicMessage);
  }
}

// Express 5 forwards rejected promises here; register it after all routes
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    const correlationId = req.get('x-request-id') ?? crypto.randomUUID();
    const status = err instanceof HttpError ? err.status : 500;
    logger.error({ err, correlationId, path: req.path }, 'request failed');
    res
      .status(status)
      .type('application/problem+json')
      .json({
        title:
          err instanceof HttpError
            ? err.publicMessage
            : 'Internal Server Error',
        status,
        correlationId, // lets support find the log line; no stack, SQL or file paths
      });
  }
);
```

Multi-step state changes run in one database transaction that rolls back on
any exception (Python example in the A10 section of the reference).

The central handler is the ASVS last-resort handler (v5.0.0-16.5.4): one bad
request must not take the service down. A process-level `uncaughtException` is
different: Node documents the state as undefined, so log, drain and exit, and
keep availability through replicas and restarts. Also check the return value of every security-relevant call, put timeouts and
size limits on every external call and parser, release resources in `finally`
or context managers, and alert on error spikes: they often mean someone is
probing.
