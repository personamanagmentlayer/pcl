---
name: openapi-expert
version: 1.1.0
description: >-
  Expert-level OpenAPI/Swagger specification for API design, documentation, and code
  generation. Use when the user mentions swagger, API specs, REST, API design, or
  documentation, or when the task involves OpenAPI Specification, Webhooks, or
  Polymorphism.
category: api
license: Apache-2.0
tags: [openapi, swagger, api-spec, rest, api-design, documentation]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(openapi:*, swagger:*)
---

# OpenAPI Expert

Expert guidance for OpenAPI Specification (formerly Swagger) - industry-standard for describing RESTful APIs with automatic documentation and code generation.

## Core Concepts

### OpenAPI Specification (OAS)

- API description format (YAML/JSON)
- Version 3.1 (latest) and 3.0
- Machine-readable API contracts
- Automatic documentation generation
- Client/server code generation
- API validation and testing

### Key Components

- Paths (endpoints)
- Operations (HTTP methods)
- Parameters
- Request/Response bodies
- Schemas (data models)
- Security schemes
- Components (reusable objects)

## Advanced Features

### Webhooks (OpenAPI 3.1)

```yaml
webhooks:
  postCreated:
    post:
      summary: Post created webhook
      operationId: onPostCreated
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Post'
      responses:
        '200':
          description: Webhook received
```

### Polymorphism (oneOf/anyOf/allOf)

```yaml
components:
  schemas:
    Pet:
      oneOf:
        - $ref: '#/components/schemas/Cat'
        - $ref: '#/components/schemas/Dog'
      discriminator:
        propertyName: petType
        mapping:
          cat: '#/components/schemas/Cat'
          dog: '#/components/schemas/Dog'

    Cat:
      allOf:
        - $ref: '#/components/schemas/PetBase'
        - type: object
          properties:
            petType:
              type: string
              enum: [cat]
            meow:
              type: string

    Dog:
      allOf:
        - $ref: '#/components/schemas/PetBase'
        - type: object
          properties:
            petType:
              type: string
              enum: [dog]
            bark:
              type: string
```

## Code Generation

```bash
# Install OpenAPI Generator
npm install -g @openapitools/openapi-generator-cli

# Generate TypeScript client
openapi-generator-cli generate \
  -i openapi.yaml \
  -g typescript-axios \
  -o ./client

# Generate Python Flask server
openapi-generator-cli generate \
  -i openapi.yaml \
  -g python-flask \
  -o ./server

# Generate Java Spring server
openapi-generator-cli generate \
  -i openapi.yaml \
  -g spring \
  -o ./server
```

## Validation

```bash
# Install Spectral (OpenAPI linter)
npm install -g @stoplight/spectral-cli

# Validate spec
spectral lint openapi.yaml

# Custom ruleset
# .spectral.yaml
extends: spectral:oas
rules:
  operation-tags: error
  operation-operationId: error
  no-$ref-siblings: error
```

## Documentation Generation

```bash
# Swagger UI
docker run -p 8080:8080 \
  -e SWAGGER_JSON=/openapi.yaml \
  -v $(pwd):/usr/share/nginx/html \
  swaggerapi/swagger-ui

# Redoc
docker run -p 8080:80 \
  -e SPEC_URL=openapi.yaml \
  -v $(pwd):/usr/share/nginx/html \
  redocly/redoc
```

## Best Practices

- Use semantic versioning
- Include examples in schemas
- Provide clear descriptions
- Use components for reusability
- Define proper error responses
- Include security schemes
- Add operation IDs
- Tag operations logically
- Validate specifications
- Version your APIs

## Anti-Patterns

- **`additionalProperties` left open on a request body.** The default accepts any
  extra property, so a misspelled field is taken and silently ignored. Set
  `additionalProperties: false` on request schemas and list the fields you accept.
- **`200` for errors.** A body carrying `{"error": "..."}` under a success status
  forces every client to parse the payload to learn whether the call worked. Use
  the status code, and describe each failure as its own response with a schema
  (RFC 9457 `application/problem+json` is a good default).
- **Examples that contradict the schema.** An `example` is not validated against
  the schema it decorates unless you lint for it, and generated documentation
  shows the example, not the schema. Keep examples in `examples:` and validate
  them in CI.
- **Unbounded strings and arrays.** `type: string` with no `maxLength`, `pattern`
  or `format`, and `type: array` with no `maxItems`, publish an API with no input
  limits. Bound them in the schema so the contract and the server agree.
- **`nullable: true` in OpenAPI 3.1.** It was removed when 3.1 aligned with JSON
  Schema 2020-12. Write `type: ["string", "null"]` instead; tooling that still
  accepts `nullable` is reading your spec as 3.0.
- **One inline schema per operation.** Duplicated shapes drift apart and
  generated clients end up with a type per endpoint. Put them in
  `components/schemas` and `$ref` them.
- **Global `security` and nothing per operation.** Readers cannot tell which
  operations are public, and an operation meant to be anonymous needs an explicit
  `security: []` — omitting it inherits the global requirement instead.
- **A spec generated from code and never linted.** Round-tripping annotations
  produces a document that validates and still describes nothing. Run a linter
  (Spectral) in CI and treat its findings as build failures.
- **Breaking changes without a version change.** Removing a property, tightening
  `required` or narrowing an enum breaks deployed clients. Add, do not remove,
  and version the path or the media type when you must break.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Basic OpenAPI Specification](references/BASIC_OPENAPI_SPECIFICATION.md)

## Resources

- OpenAPI Spec: https://spec.openapis.org/
- Swagger Editor: https://editor.swagger.io/
- OpenAPI Tools: https://openapi.tools/
- Stoplight Studio: https://stoplight.io/studio
