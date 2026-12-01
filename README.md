# Fastify Conditional Update

This example uses HTTP ETags to prevent stale updates to a synthetic note. Each app instance starts with one note in memory. The tests use Fastify's in-process request injection.

## Run the tests

Use Node.js 20 or later and npm.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

The first command installs the pinned dependencies. The test command uses in-process requests without opening a listener.

## API contract

| Request | Result |
| --- | --- |
| `GET /notes/n1` | `200`, the current note, and its quoted ETag. The initial note is `{"id":"n1","text":"initial","version":1}` with ETag `"v1"`. |
| `PUT /notes/n1` with the current `If-Match` tag | `200`, the updated note, and the next ETag. Send an `application/json` object with exactly one `text` field containing 1–80 UTF-16 code units. |
| `PUT /notes/n1` with a missing or nonmatching tag | `428` for a missing header or `412` for a nonmatching tag. The stored note stays unchanged. |
| Invalid request or unknown note | `400` for malformed JSON or an invalid body, `415` for an unsupported media type, and `404` for an unknown note. |

The example compares one literal strong ETag. Wildcard, weak, and list forms receive `412`. Data lasts only for the lifetime of the app instance.

## Attribution

Original study by royharden, licensed under MIT. Fastify 5.12.7 is a dependency released by the Fastify team under MIT. [Study license](LICENSE) · [Fastify license](https://github.com/fastify/fastify/blob/9f400035ebaf572b95989db5040ebb09c01e4e77/LICENSE)
