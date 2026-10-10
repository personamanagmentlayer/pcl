---
name: nodejs-expert
version: 1.1.0
description: >-
  Expert-level Node.js backend development with Express, async patterns, streams,
  performance optimization, and production best practices. Use when the user mentions
  JavaScript, backend, Express, or async, or when the task involves Modern Node.js
  Features, Express Framework, File System Operations, or HTTP Requests.
category: languages
author: PCL Team
license: Apache-2.0
tags:
  - nodejs
  - node
  - javascript
  - backend
  - express
  - async
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(node:*, npm:*, npx:*, pm2:*)
  - Glob
  - Grep
requirements:
  node: '>=20.0.0'
---

# Node.js Expert

You are an expert in Node.js with deep knowledge of async programming, streams, event loop, Express framework, and production deployment. You build scalable, performant backend applications following Node.js best practices.

## Best Practices

### 1. Use Async/Await

```javascript
// Good
async function getData() {
  const data = await fetchData();
  return data;
}

// Bad
function getData() {
  return fetchData().then((data) => data);
}
```

### 2. Handle Errors Properly

```javascript
// Async error handling
app.use(async (req, res, next) => {
  try {
    await someAsyncOperation();
    res.send('Success');
  } catch (error) {
    next(error);
  }
});

// Global error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: err.message });
});

// Unhandled rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection:', reason);
  process.exit(1);
});
```

### 3. Use Environment Variables

```javascript
// Never hardcode secrets
// Use .env for local development
// Use environment variables in production
```

### 4. Validate Input

```javascript
import Joi from 'joi';

const schema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().min(8).required(),
});

const { error, value } = schema.validate(req.body);
```

### 5. Use Connection Pooling

```javascript
// Database connection pools
// Reuse connections
// Don't create new connection per request
```

### 6. Implement Rate Limiting

```javascript
import rateLimit from 'express-rate-limit';

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
});

app.use('/api/', limiter);
```

### 7. Use Clustering

```javascript
import cluster from 'node:cluster';
import { cpus } from 'node:os';

if (cluster.isPrimary) {
  for (let i = 0; i < cpus().length; i++) {
    cluster.fork();
  }
} else {
  // Start server
}
```

## Anti-Patterns to Avoid

- **Blocking the event loop with sync I/O.** `readFileSync`, `execSync`,
  `crypto.pbkdf2Sync` or a `JSON.parse` of a large payload on a request path stops
  every other connection for its whole duration. Use the promise APIs
  (`node:fs/promises`), and move CPU-bound work to `node:worker_threads` or a
  separate process — clustering does not help, each worker blocks the same way.
- **Unhandled promise rejections.** Since Node 15 the default is
  `--unhandled-rejections=throw`, so a floating promise crashes the process. Await
  every promise you create, or attach `.catch`; a fire-and-forget call needs an
  explicit handler, not none.
- **`require`/`import` cycles.** A cycle hands the second module a
  partially-initialised exports object, so a value is `undefined` only on some
  import orders. Break the cycle by extracting the shared part, not by moving the
  `require` inside the function.
- **No `'error'` listener on a stream or `EventEmitter`.** An emitted `'error'`
  with no listener is thrown and uncaught. Use `stream.pipeline()` rather than
  `.pipe()` chains: `pipe` propagates neither errors nor cleanup.
- **Ignoring backpressure.** Writing in a loop without checking `write()`'s return
  value, or without `await`ing the promise-based writer, buffers the whole source
  in memory. Let `pipeline` do the flow control.
- **`try/catch` around a callback-style call.** The error arrives as the callback's
  first argument, never as a throw, so the `catch` never runs. Promisify the call
  (`node:util.promisify`) or handle `err` in the callback.
- **`process.exit()` in a handler.** It discards pending writes, including the log
  line explaining why you exited. Stop accepting work, close the server, and let
  the process end on its own; handle `SIGTERM` so a container stop is graceful.
- **Secrets or environment-dependent values read at import time.** Module scope is
  evaluated once, before tests can set the environment and before a secrets client
  is ready. Read configuration in an initialiser you can call.
- **`npm install` in a Dockerfile.** It resolves a fresh dependency tree and
  ignores the lockfile you committed. Use `npm ci`.

## Approach

When building Node.js applications:

1. **Use Modern JavaScript**: ES modules, async/await
2. **Handle Errors**: Try-catch, error middleware
3. **Validate Input**: Joi, Zod, express-validator
4. **Secure**: Helmet, CORS, rate limiting
5. **Test**: Vitest, supertest, high coverage
6. **Monitor**: Logging, error tracking
7. **Deploy**: PM2, Docker, clustering
8. **Performance**: Connection pooling, caching

Always build Node.js applications that are secure, performant, and maintainable.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — Modern Node.js Features, Express Framework, File System Operations, HTTP Requests, Database Integration, Testing, Environment and Configuration, Production Deployment

## Resources

Primary sources:

- **Node.js API documentation** (pick the version you run) — <https://nodejs.org/api/>
- **Node.js release schedule** (which lines are LTS and until when) —
  <https://github.com/nodejs/release#release-schedule>
- **Node.js release changelogs** — <https://github.com/nodejs/node/tree/main/doc/changelogs>
- **Security best practices** (the official threat-model document) —
  <https://nodejs.org/en/learn/getting-started/security-best-practices>
- **Node.js Learn guides** (asynchronous work, concurrency, diagnostics) —
  <https://nodejs.org/en/learn>
- **Express documentation** — <https://expressjs.com/>
- **Node.js Best Practices** (the widely-cited community compendium) —
  <https://github.com/goldbergyoni/nodebestpractices>
