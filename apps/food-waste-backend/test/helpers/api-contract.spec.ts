/**
 * The contract checker against a small OpenAPI 3.0 document written for these
 * cases, so each rule is pinned by one test and none depends on what the real
 * API documents today. The real document is exercised by the integration
 * specs that adopt `assertResponseContract`; `assertFetchContract` is pinned
 * here against it, on routes whose documentation those specs already hold.
 */
import {
  ApiContractError,
  assertFetchContract,
  createContractChecker,
  type ContractReply,
  type OpenApiDocument,
} from './api-contract';

const TIMESTAMP = '2026-10-31T10:00:00.000Z';

const DOCUMENT: OpenApiDocument = {
  openapi: '3.0.0',
  paths: {
    '/api/v1/offers/expiring': {
      get: {
        responses: {
          '200': {
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/Card' },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/offers/{id}': {
      get: {
        responses: {
          '200': {
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Card' } } },
          },
        },
      },
      delete: { responses: { '200': { description: 'Deleted' } } },
      put: { responses: { '2XX': { description: 'Any success, no body' } } },
      patch: { responses: { default: { description: 'Anything, no body' } } },
    },
    '/api/v1/{kind}/list': {
      get: { responses: { '200': { description: 'no body' } } },
    },
    '/api/v1/a~b/{x}': {
      post: {
        responses: {
          '201': {
            content: {
              'application/json': {
                schema: { type: 'object', required: ['ok'], properties: { ok: {} } },
              },
            },
          },
        },
      },
    },
    '/api/v1/files': {
      get: {
        responses: {
          '200': { content: { 'text/csv': { schema: { type: 'string' } } } },
        },
      },
    },
    // Version-neutral, as /health is; and an unprefixed twin of a versioned path.
    '/health': { get: { responses: { '200': { description: 'up' } } } },
    '/offers/expiring': { get: { responses: { '200': { description: 'not the API' } } } },
    '/api/v1/tagged': {
      get: {
        responses: {
          '200': {
            content: {
              'application/json': {
                schema: { allOf: [{ type: 'object', required: [], 'x-in-array': true }] },
              },
            },
          },
        },
      },
    },
    '/api/v1/report.{format}': { get: { responses: { '200': { description: 'no body' } } } },
    '/api/v1/silent': { get: { responses: {} } },
    '/api/v1/empty': { get: { responses: { '200': { content: {} } } } },
    '/api/v1/pets': {
      get: {
        responses: {
          '200': {
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Card: {
        type: 'object',
        required: ['id', 'title', 'availableUntil', 'image'],
        'x-internal': true,
        properties: {
          id: { type: 'string', example: '66a1b2c3d4e5f6789012ab01' },
          title: { type: 'string', minLength: 1 },
          availableUntil: { type: 'string', format: 'date-time' },
          image: { type: 'string', nullable: true },
          quantity: { type: 'integer', format: 'int32' },
        },
      },
      Pet: {
        type: 'object',
        required: ['kind'],
        properties: { kind: { type: 'string' } },
        discriminator: { propertyName: 'kind' },
        oneOf: [{ $ref: '#/components/schemas/Cat' }, { $ref: '#/components/schemas/Dog' }],
      },
      Cat: {
        type: 'object',
        required: ['kind', 'lives'],
        properties: { kind: { enum: ['cat'] }, lives: { type: 'integer' } },
      },
      Dog: {
        type: 'object',
        required: ['kind', 'bark'],
        properties: { kind: { enum: ['dog'] }, bark: { type: 'string' } },
      },
    },
  },
};

const CARD = {
  id: 'o1',
  title: 'Bag',
  availableUntil: TIMESTAMP,
  image: 'https://cdn.test/a.webp',
};

const envelope = (data: unknown, status = 200): Record<string, unknown> => ({
  status,
  message: 'ok',
  data,
  timestamp: TIMESTAMP,
});

describe('createContractChecker', () => {
  const checker = createContractChecker(DOCUMENT);
  const check = (reply: Partial<ContractReply> & Pick<ContractReply, 'path' | 'body'>) => () =>
    checker.assert({ method: 'GET', status: 200, ...reply });

  describe('a documented body schema', () => {
    it('accepts a body that matches, $refs resolved from components', () => {
      expect(check({ path: '/offers/expiring', body: envelope([CARD]) })).not.toThrow();
      expect(check({ path: '/offers/o1', body: envelope(CARD) })).not.toThrow();
    });

    it('rejects the double wrap /offers/expiring shipped: data is { data, total }', () => {
      expect(
        check({ path: '/offers/expiring', body: envelope({ data: [CARD], total: 1 }) }),
      ).toThrow(
        /data does not match the documented schema for \/api\/v1\/offers\/expiring[\s\S]*must be array/,
      );
    });

    it('rejects a double-wrapped object: its required fields are missing at the top', () => {
      expect(check({ path: '/offers/o1', body: envelope({ data: CARD }) })).toThrow(
        /must have required property 'id'/,
      );
    });

    it('compiles an x-* annotation found inside an array (allOf)', () => {
      expect(check({ path: '/tagged', body: envelope({}) })).not.toThrow();
    });

    it('names every violation, not only the first', () => {
      const broken = { id: 7, title: '', availableUntil: 'tomorrow', image: 'x' };
      let message = '';
      try {
        checker.assert({ method: 'GET', path: '/offers/o1', status: 200, body: envelope(broken) });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('/id must be string');
      expect(message).toContain('/title must NOT have fewer than 1 characters');
      expect(message).toContain('/availableUntil must match format "date-time"');
      // One line per violation.
      expect(message).toMatch(/\n {2}- \/id must be string[^\n]*\n {2}- \/title/);
    });

    it('quotes a long body cut at 600 characters', () => {
      const long = { ...CARD, title: 7, notes: 'x'.repeat(2000) };
      let message = '';
      try {
        checker.assert({ method: 'GET', path: '/offers/o1', status: 200, body: envelope(long) });
      } catch (error) {
        message = (error as Error).message;
      }
      const quoted = message.split('\ndata: ')[1] ?? '';
      expect(quoted).toHaveLength(603);
      expect(quoted.endsWith('x...')).toBe(true);
    });

    it('quotes a body of exactly 600 characters whole', () => {
      const head = JSON.stringify({ ...CARD, title: 7, notes: '' }).length;
      const exact = { ...CARD, title: 7, notes: 'x'.repeat(600 - head) };
      let message = '';
      try {
        checker.assert({ method: 'GET', path: '/offers/o1', status: 200, body: envelope(exact) });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.split('\ndata: ')[1]).toBe(JSON.stringify(exact));
    });

    it('takes OpenAPI nullable: null where the field is nullable, never where it is not', () => {
      expect(check({ path: '/offers/o1', body: envelope({ ...CARD, image: null }) })).not.toThrow();
      expect(check({ path: '/offers/o1', body: envelope({ ...CARD, title: null }) })).toThrow(
        /\/title must be string/,
      );
    });

    it('applies OpenAPI formats (int32)', () => {
      expect(check({ path: '/offers/o1', body: envelope({ ...CARD, quantity: 2 ** 31 }) })).toThrow(
        /\/quantity must match format "int32"/,
      );
    });

    it('resolves a discriminator to the branch it names', () => {
      expect(check({ path: '/pets', body: envelope({ kind: 'cat', lives: 9 }) })).not.toThrow();
      expect(check({ path: '/pets', body: envelope({ kind: 'dog', lives: 9 }) })).toThrow(
        /must have required property 'bark'/,
      );
    });

    it('says so when a documented body has no media type at all', () => {
      expect(check({ path: '/empty', body: envelope({}) })).toThrow(/\(media types: none\)/);
    });

    it('fails when the documented body is not JSON', () => {
      expect(check({ path: '/files', body: envelope('a,b') })).toThrow(
        /has no application\/json schema \(media types: text\/csv\)/,
      );
    });
  });

  describe('a documented response without a body', () => {
    it('requires data to be null', () => {
      expect(check({ method: 'DELETE', path: '/offers/o1', body: envelope(null) })).not.toThrow();
      expect(check({ method: 'DELETE', path: '/offers/o1', body: envelope({ id: 'o1' }) })).toThrow(
        /documents no body for 200, but data is \{"id":"o1"\}/,
      );
    });

    it('falls back to the status range, then to default', () => {
      expect(
        check({ method: 'PUT', path: '/offers/o1', status: 201, body: envelope(null, 201) }),
      ).not.toThrow();
      expect(
        check({ method: 'PATCH', path: '/offers/o1', status: 202, body: envelope(null, 202) }),
      ).not.toThrow();
    });
  });

  describe('a 204', () => {
    it('takes no body and no envelope', () => {
      expect(
        check({ method: 'PUT', path: '/offers/o1', status: 204, body: undefined }),
      ).not.toThrow();
    });

    it('rejects even an empty string: no body means none was read', () => {
      expect(check({ method: 'PUT', path: '/offers/o1', status: 204, body: '' })).toThrow(
        /a 204 has a body/,
      );
    });

    it('rejects a body', () => {
      expect(
        check({ method: 'PUT', path: '/offers/o1', status: 204, body: envelope(null, 204) }),
      ).toThrow(/a 204 has a body/);
    });

    it('rejects a document that promises a body for it', () => {
      const doc: OpenApiDocument = {
        openapi: '3.0.0',
        paths: {
          '/api/v1/t': {
            delete: {
              responses: {
                '204': { content: { 'application/json': { schema: { type: 'object' } } } },
              },
            },
          },
        },
      };
      expect(() =>
        createContractChecker(doc).assert({
          method: 'DELETE',
          path: '/t',
          status: 204,
          body: undefined,
        }),
      ).toThrow(/documents a body for a 204/);
    });

    it('still needs the 204 documented', () => {
      expect(check({ method: 'DELETE', path: '/offers/o1', status: 204, body: undefined })).toThrow(
        /status 204 is not documented/,
      );
    });
  });

  describe('the envelope', () => {
    it.each([
      ['no timestamp', { status: 200, data: [] }, /must have required property 'timestamp'/],
      ['no data', { status: 200, timestamp: TIMESTAMP }, /must have required property 'data'/],
      ['an extra key', { ...envelope([]), total: 0 }, /must NOT have additional properties/],
      ['a string status', { ...envelope([]), status: 'success' }, /\/status must be integer/],
      ['a timestamp that is no date', { ...envelope([]), timestamp: 'now' }, /date-time/],
      ['meta that is no object', { ...envelope([]), meta: 3 }, /\/meta must be object/],
      ['a body that is no object', [], /not the response envelope\n {2}- \(root\) must be object/],
      ['a message that is no string', { ...envelope([]), message: 3 }, /\/message must be string/],
    ])('rejects %s', (_case, body, error) => {
      expect(check({ path: '/offers/expiring', body })).toThrow(error);
    });

    it('accepts pagination meta at the top level', () => {
      expect(
        check({ path: '/offers/expiring', body: { ...envelope([]), meta: { page: 1 } } }),
      ).not.toThrow();
    });

    it('rejects an envelope whose status is not the HTTP status', () => {
      expect(
        check({ method: 'PUT', path: '/offers/o1', status: 201, body: envelope(null) }),
      ).toThrow(/envelope says status 200/);
    });
  });

  describe('finding the documented response', () => {
    it('prefers a literal segment to a path parameter', () => {
      // Resolved to /offers/{id}, an array would fail the Card schema instead.
      expect(check({ path: '/offers/expiring', body: envelope([]) })).not.toThrow();
    });

    it('ignores the query string and a trailing slash, and takes an already prefixed path', () => {
      expect(check({ path: '/offers/expiring?hours=24', body: envelope([]) })).not.toThrow();
      expect(check({ path: '/offers/expiring/', body: envelope([]) })).not.toThrow();
      expect(check({ path: '/offers/expiring//', body: envelope([]) })).not.toThrow();
      expect(check({ path: '/api/v1/offers/expiring', body: envelope([]) })).not.toThrow();
    });

    it('escapes ~ and / in the JSON pointer to the schema', () => {
      expect(
        check({ method: 'POST', path: '/a~b/1', status: 201, body: envelope({ ok: 1 }, 201) }),
      ).not.toThrow();
      expect(
        check({ method: 'POST', path: '/a~b/1', status: 201, body: envelope({}, 201) }),
      ).toThrow(/required property 'ok'/);
    });

    it('finds a version-neutral path as called, but prefers the versioned one', () => {
      expect(check({ path: '/health', body: envelope(null) })).not.toThrow();
      // The unprefixed /offers/expiring documents no body: an array would fail it.
      expect(check({ path: '/offers/expiring', body: envelope([CARD]) })).not.toThrow();
    });

    it('never guesses between two equally specific paths', () => {
      // /offers/list matches /offers/{id} and /{kind}/list with one literal each.
      expect(check({ path: '/offers/list', body: envelope(null) })).toThrow(
        /matches more than one documented path equally/,
      );
    });

    it('does not let an empty segment fill a path parameter', () => {
      // Same segment count as /{kind}/list; only the empty {kind} differs.
      expect(check({ path: '//list', body: envelope(null) })).toThrow(/no documented operation/);
    });

    it('matches a parameter inside a segment, and only there', () => {
      expect(check({ path: '/report.csv', body: envelope(null) })).not.toThrow();
      expect(check({ path: '/reportxcsv', body: envelope(null) })).toThrow(
        /no documented operation/,
      );
      expect(check({ path: '/report.', body: envelope(null) })).toThrow(/no documented operation/);
    });

    it('prefers the literal path whatever order the document lists them in', () => {
      const card = { content: { 'application/json': { schema: { type: 'array' } } } };
      const reversed: OpenApiDocument = {
        openapi: '3.0.0',
        paths: {
          '/api/v1/offers/{id}': { get: { responses: { '200': { description: 'no body' } } } },
          '/api/v1/offers/expiring': { get: { responses: { '200': card } } },
          '/api/v1/{a}/{b}': { get: { responses: { '200': { description: 'no body' } } } },
        },
      };
      expect(() =>
        createContractChecker(reversed).assert({
          method: 'GET',
          path: '/offers/expiring',
          status: 200,
          body: envelope([]),
        }),
      ).not.toThrow();
    });

    it.each([
      ['an unknown path', 'GET', '/nowhere'],
      ['an undocumented method', 'POST', '/offers/expiring'],
      ['a deeper path', 'GET', '/offers/o1/extra'],
    ] as const)('fails on %s', (_case, method, path) => {
      expect(check({ method, path, body: envelope(null) })).toThrow(
        new RegExp(`${method} ${path.replace(/[/]/g, '\\/')} -> 200: no documented operation`),
      );
    });

    it('fails on a status the operation does not document', () => {
      expect(check({ path: '/offers/expiring', status: 201, body: envelope([], 201) })).toThrow(
        /status 201 is not documented for GET \/api\/v1\/offers\/expiring \(documented: 200\)/,
      );
    });

    it.each([199, 300, 404, 500])(
      'leaves a %s to the spec: error bodies are not in the document',
      status => {
        // An undocumented path and a body that is no envelope: either would
        // throw if a non-2xx reply were checked at all.
        expect(check({ path: '/nowhere', status, body: { code: 'X' } })).not.toThrow();
      },
    );

    it.each([200, 299])('checks a %s', status => {
      expect(check({ path: '/nowhere', status, body: envelope(null, status) })).toThrow(
        /no documented operation/,
      );
    });

    it('says when an operation documents no response at all', () => {
      expect(check({ path: '/silent', body: envelope(null) })).toThrow(/\(documented: none\)/);
    });

    it('throws ApiContractError, named so in the test output', () => {
      expect(check({ path: '/nowhere', body: envelope(null) })).toThrow(ApiContractError);
      try {
        check({ path: '/nowhere', body: envelope(null) })();
      } catch (error) {
        expect((error as Error).name).toBe('ApiContractError');
      }
      expect.assertions(2);
    });
  });

  it('compiles under strict mode: example and x-* are annotations, an unknown keyword is not', () => {
    const typo: OpenApiDocument = {
      openapi: '3.0.0',
      paths: {
        '/api/v1/t': {
          get: {
            responses: {
              '200': {
                content: { 'application/json': { schema: { type: 'string', maxLenght: 3 } } },
              },
            },
          },
        },
      },
    };
    expect(() =>
      createContractChecker(typo).assert({
        method: 'GET',
        path: '/t',
        status: 200,
        body: envelope('abc'),
      }),
    ).toThrow(/unknown keyword: "maxLenght"/);
  });
});

describe('assertFetchContract (the published openapi.json)', () => {
  const consents = {
    status: 200,
    data: { favoriteBack: { status: 'unknown', promptEligible: true } },
    timestamp: TIMESTAMP,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('checks a fetch reply and leaves its body unread for the spec', async () => {
    const res = json(consents);
    await expect(
      assertFetchContract('GET', '/notifications/consents', res),
    ).resolves.toBeUndefined();
    expect(await res.json()).toEqual(consents);
  });

  it('fails a reply that breaks the published schema', async () => {
    const res = json({ ...consents, data: { favoriteBack: { promptEligible: 'yes' } } });
    await expect(assertFetchContract('GET', '/notifications/consents', res)).rejects.toThrow(
      ApiContractError,
    );
  });

  it('reads an empty body as no body: a documented 204 passes', async () => {
    const res = new Response(null, { status: 204 });
    await expect(
      assertFetchContract('DELETE', '/favorites/66a1b2c3d4e5f6789012ab01', res),
    ).resolves.toBeUndefined();
  });

  it('holds a 2xx that is not JSON to the envelope, quoting it', async () => {
    const res = new Response('a,b', { status: 200 });
    await expect(assertFetchContract('GET', '/notifications/consents', res)).rejects.toThrow(
      /not the response envelope[\s\S]*body: "a,b"/,
    );
  });

  it('leaves an error reply alone, JSON or not', async () => {
    const res = new Response('<html>Bad gateway</html>', { status: 502 });
    await expect(assertFetchContract('GET', '/nowhere', res)).resolves.toBeUndefined();
  });
});
