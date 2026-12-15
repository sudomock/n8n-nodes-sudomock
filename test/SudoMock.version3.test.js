const assert = require("node:assert/strict");
const test = require("node:test");
const { NodeHelpers } = require("n8n-workflow");
const { SudoMock } = require("../dist/nodes/SudoMock/SudoMock.node");

// Node version 3 keeps optional fields in collections and takes text layers
// and hidden layers as typed rows. Versions 1 and 2 keep the top-level fields
// their saved workflows hold. These tests run parameters through n8n's own
// normalisation, the step that fills defaults and drops hidden fields when a
// workflow loads, and then compare the requests the node sends.

const description = new SudoMock().description;
const properties = description.properties;

// Each moved field, the collection version 3 keeps it in, and the operations
// that show it.
const MOVED = {
  twoDName: { collection: "twoDCreateOptions", operations: ["create2DMockup"] },
  twoDCreateIsAsync: {
    collection: "twoDCreateOptions",
    operations: ["create2DMockup"],
  },
  twoDListLimit: {
    collection: "twoDListOptions",
    operations: ["list2DMockups"],
  },
  twoDListOffset: {
    collection: "twoDListOptions",
    operations: ["list2DMockups"],
  },
  twoDListCustomizableOnly: {
    collection: "twoDListOptions",
    operations: ["list2DMockups"],
  },
  twoDRenderIsAsync: {
    collection: "twoDRenderOptions",
    operations: ["render2DMockup"],
  },
  psdName: { collection: "uploadOptions", operations: ["uploadPsd"] },
  uploadIsAsync: { collection: "uploadOptions", operations: ["uploadPsd"] },
  isAsync: { collection: "renderOptions", operations: ["render"] },
  videoWebhookUrl: { collection: "videoOptions", operations: ["renderVideo"] },
  videoWaitForCompletion: {
    collection: "videoOptions",
    operations: ["renderVideo"],
  },
  jobWaitForCompletion: { collection: "jobOptions", operations: ["getJob"] },
  seamFixIdempotencyKey: {
    collection: "seamOptions",
    operations: ["fixSeams"],
  },
  seamFixWaitForResult: { collection: "seamOptions", operations: ["fixSeams"] },
  webhookDescription: {
    collection: "webhookCreateFields",
    operations: ["webhookCreate"],
  },
};

const RESOURCE_OF = {
  create2DMockup: "photoMockup",
  list2DMockups: "photoMockup",
  render2DMockup: "photoMockup",
  uploadPsd: "psdMockup",
  render: "psdMockup",
  renderVideo: "video",
  getJob: "job",
  checkSeams: "image",
  fixSeams: "image",
  webhookCreate: "webhook",
  webhookUpdate: "webhook",
};

function node(typeVersion, parameters) {
  return {
    id: "node-1",
    name: "SudoMock",
    type: "n8n-nodes-sudomock.sudoMock",
    typeVersion,
    position: [0, 0],
    parameters,
  };
}

function normalize(typeVersion, parameters) {
  return NodeHelpers.getNodeParameters(
    properties,
    parameters,
    true,
    false,
    node(typeVersion, parameters),
    description,
  );
}

function visibleProperties(typeVersion, parameters) {
  return properties.filter((property) =>
    NodeHelpers.displayParameter(
      parameters,
      property,
      node(typeVersion, parameters),
      description,
    ),
  );
}

// Saved parameters as n8n hands them to the node for a given version.
function saved(typeVersion, operation, parameters) {
  const selector =
    typeVersion === 1
      ? { operation }
      : { resource: RESOURCE_OF[operation], operation };
  return normalize(typeVersion, { ...selector, ...parameters });
}

function readPath(parameters, path) {
  if (Object.hasOwn(parameters, path)) return parameters[path];
  return path
    .split(".")
    .reduce(
      (value, key) =>
        value === undefined || value === null ? undefined : value[key],
      parameters,
    );
}

// Runs execute() the way n8n does: getNodeParameter reads the normalised
// parameters by path and falls back only when the value is missing.
async function run(typeVersion, operation, parameters, responses = []) {
  const normalized = saved(typeVersion, operation, parameters);
  const calls = [];
  const context = {
    getInputData: () => [{ json: {} }],
    getNodeParameter: (name, _index, fallback) => {
      const value = readPath(normalized, name);
      return value === undefined ? fallback : value;
    },
    getNode: () => ({ id: "node-1", typeVersion }),
    getExecutionId: () => "execution-1",
    continueOnFail: () => false,
    helpers: {
      httpRequestWithAuthentication: async (credential, options) => {
        calls.push({ credential, options });
        return (
          responses[Math.min(calls.length - 1, responses.length - 1)] ?? {
            success: true,
          }
        );
      },
    },
  };
  const output = await new SudoMock().execute.call(context);
  return { calls, output, normalized };
}

const SUCCEEDED_JOB = {
  job_id: "job-1",
  status: "succeeded",
  result_url: "https://cdn.example.com/result.png",
};

// Every operation that moved a field. "legacy" is how a version 1 or 2
// workflow holds the values; "collections" is how version 3 holds them.
const cases = [
  {
    operation: "uploadPsd",
    common: { psdFileUrl: "https://cdn.example.com/front.psd" },
    legacy: { psdName: "Front", uploadIsAsync: true },
    collections: { uploadOptions: { psdName: "Front", uploadIsAsync: true } },
  },
  {
    operation: "create2DMockup",
    common: {
      twoDSourceMode: "url",
      twoDSourceUrl: "https://cdn.example.com/product.png",
    },
    legacy: { twoDName: "T-Shirt Front", twoDCreateIsAsync: true },
    collections: {
      twoDCreateOptions: { twoDName: "T-Shirt Front", twoDCreateIsAsync: true },
    },
  },
  {
    operation: "list2DMockups",
    common: {},
    legacy: {
      twoDListLimit: 25,
      twoDListOffset: 10,
      twoDListCustomizableOnly: true,
    },
    collections: {
      twoDListOptions: {
        twoDListLimit: 25,
        twoDListOffset: 10,
        twoDListCustomizableOnly: true,
      },
    },
  },
  {
    operation: "render2DMockup",
    common: {
      twoDMockupUuid: "mockup-1",
      twoDRenderPrintAreas: {
        items: [
          {
            targetType: "savedPrintArea",
            uuid: "print-area-1",
            artworkSource: "url",
            artworkUrl: "https://cdn.example.com/art.png",
          },
        ],
      },
    },
    legacy: { twoDRenderIsAsync: true },
    collections: { twoDRenderOptions: { twoDRenderIsAsync: true } },
  },
  {
    operation: "render",
    common: {
      mockupUuid: "mockup-1",
      smartObjects: {
        items: [
          {
            uuid: "smart-object-1",
            assetUrl: "https://cdn.example.com/design.png",
            fit: "cover",
          },
        ],
      },
    },
    legacy: { isAsync: true },
    collections: { renderOptions: { isAsync: true } },
  },
  {
    operation: "renderVideo",
    common: {
      videoInputMode: "image",
      videoImageUrl: "https://cdn.example.com/product.png",
      videoOptions: { durationSeconds: 6 },
    },
    legacy: {
      videoWebhookUrl: "https://hooks.example.com/sudomock",
      videoWaitForCompletion: true,
      videoPollTimeout: 60,
    },
    collections: {
      videoOptions: {
        durationSeconds: 6,
        videoWebhookUrl: "https://hooks.example.com/sudomock",
        videoWaitForCompletion: true,
        videoPollTimeout: 60,
      },
    },
    responses: [SUCCEEDED_JOB],
  },
  {
    operation: "getJob",
    common: { jobId: "job-1" },
    legacy: { jobWaitForCompletion: true, jobPollTimeout: 60 },
    collections: {
      jobOptions: { jobWaitForCompletion: true, jobPollTimeout: 60 },
    },
    // Queued first, so waiting polls a second time and not waiting does not.
    responses: [{ job_id: "job-1", status: "queued" }, SUCCEEDED_JOB],
  },
  {
    operation: "fixSeams",
    common: {
      seamSourceMode: "url",
      seamSourceUrl: "https://cdn.example.com/tile.png",
      seamOptions: { cropAspect: 1.5 },
    },
    legacy: {
      seamFixIdempotencyKey: "tile-42",
      seamFixWaitForResult: true,
      seamFixPollTimeout: 60,
    },
    collections: {
      seamOptions: {
        cropAspect: 1.5,
        seamFixIdempotencyKey: "tile-42",
        seamFixWaitForResult: true,
        seamFixPollTimeout: 60,
      },
    },
    responses: [SUCCEEDED_JOB],
  },
  {
    operation: "webhookCreate",
    common: { webhookEndpointUrl: "https://hooks.example.com/sudomock" },
    legacy: {
      webhookDescription: "Order renders",
      webhookEvents: ["render.succeeded", "render.failed"],
    },
    collections: {
      webhookCreateFields: {
        webhookDescription: "Order renders",
        webhookEvents: ["render.succeeded", "render.failed"],
      },
    },
  },
  {
    operation: "webhookUpdate",
    common: {
      webhookId: "endpoint-1",
      webhookUpdateFields: { enabled: false },
    },
    legacy: { webhookEvents: ["render.failed"] },
    collections: {
      webhookUpdateFields: { enabled: false, webhookEvents: ["render.failed"] },
    },
  },
];

test("new nodes get version 3; versions 1 and 2 keep their top-level fields", () => {
  assert.deepEqual(description.version, [1, 2, 3]);
  for (const name of [
    ...Object.keys(MOVED),
    "twoDListLimit",
    "videoPollTimeout",
    "jobPollTimeout",
    "seamFixPollTimeout",
    "webhookEvents",
    "textLayers",
    "hiddenLayers",
  ]) {
    const property = properties.find((item) => item.name === name);
    assert.ok(property, `${name} is gone, so saved workflows would lose it`);
    assert.deepEqual(property.displayOptions.show["@version"], [1, 2], name);
  }
});

test("a saved version 2 workflow keeps every moved value, and version 3 keeps it in its collection", async (t) => {
  for (const [name, { collection, operations }] of Object.entries(MOVED)) {
    await t.test(name, () => {
      const operation = operations[0];
      const value = properties.find((item) => item.name === name).default;
      const changed =
        typeof value === "boolean"
          ? !value
          : typeof value === "number"
            ? value + 7
            : "set";
      assert.equal(saved(1, operation, { [name]: changed })[name], changed);
      assert.equal(saved(2, operation, { [name]: changed })[name], changed);
      // Version 3 does not show the top-level field...
      assert.equal(
        Object.hasOwn(saved(3, operation, { [name]: changed }), name),
        false,
      );
      // ...and holds the value in its collection instead.
      assert.equal(
        saved(3, operation, { [collection]: { [name]: changed } })[collection][
          name
        ],
        changed,
      );
    });
  }
});

test("version 3 shows no optional field, JSON or other, outside a collection", () => {
  const exempt = new Set(["resource", "operation"]);
  const standard = { returnAll: "boolean", limit: "number" };
  let checked = 0;
  for (const operation of properties
    .filter((property) => property.name === "operation")
    .flatMap((property) => property.options.map((option) => option.value))) {
    const resource = properties.find(
      (property) =>
        property.name === "operation" &&
        property.displayOptions?.show?.resource &&
        property.options.some((option) => option.value === operation),
    ).displayOptions.show.resource[0];
    const parameters = normalize(3, { resource, operation });
    for (const property of visibleProperties(3, parameters)) {
      if (exempt.has(property.name)) continue;
      if (["collection", "fixedCollection", "notice"].includes(property.type))
        continue;
      if (standard[property.name] === property.type) continue;
      assert.equal(
        property.required,
        true,
        `${operation}: ${property.name} is optional at the top level`,
      );
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test("the seam fix options show only on Fix Seams in version 3", () => {
  const options = {
    cropAspect: 2,
    seamFixIdempotencyKey: "tile-42",
    seamFixWaitForResult: true,
    seamFixPollTimeout: 60,
  };
  assert.deepEqual(
    saved(3, "fixSeams", { seamSourceUrl: "u", seamOptions: options })
      .seamOptions,
    options,
  );
  assert.deepEqual(
    saved(3, "checkSeams", { seamSourceUrl: "u", seamOptions: options })
      .seamOptions,
    { cropAspect: 2 },
  );
  // A version 2 node keeps these fields at the top level, not in Options.
  assert.deepEqual(
    saved(2, "fixSeams", { seamSourceUrl: "u", seamOptions: options })
      .seamOptions,
    { cropAspect: 2 },
  );
});

test("version 3 sends byte for byte the request versions 1 and 2 send", async (t) => {
  for (const testCase of cases) {
    const { operation, common, legacy, collections, responses } = testCase;
    await t.test(`${operation} with the moved fields set`, async () => {
      const v1 = await run(1, operation, { ...common, ...legacy }, responses);
      const v2 = await run(2, operation, { ...common, ...legacy }, responses);
      const v3 = await run(
        3,
        operation,
        { ...common, ...collections },
        responses,
      );
      assert.ok(v3.calls.length > 0);
      assert.equal(JSON.stringify(v2.calls), JSON.stringify(v1.calls));
      assert.equal(JSON.stringify(v3.calls), JSON.stringify(v2.calls));
      assert.equal(JSON.stringify(v3.output), JSON.stringify(v2.output));

      // The values reached the request: leaving them out changes it.
      const untouched = await run(2, operation, common, responses);
      assert.notEqual(
        JSON.stringify(untouched.calls),
        JSON.stringify(v2.calls),
      );
    });
    await t.test(`${operation} with the moved fields left out`, async () => {
      const v2 = await run(2, operation, common, responses);
      const v3 = await run(3, operation, common, responses);
      assert.ok(v3.calls.length > 0);
      assert.equal(JSON.stringify(v3.calls), JSON.stringify(v2.calls));
    });
  }
});

test("typed text layer and hidden layer rows send the body the JSON fields send", async (t) => {
  const textLayers = [
    {
      uuid: "b7f2c1a0-9e34-4d21-8f0a-1c2b3d4e5f60",
      text: "SUMMER SALE",
      font: "Poppins-Bold",
      font_size: 96,
      color: "#C0392B",
      stroke_color: "#FFFFFF",
      fit: "shrink",
      vertical_align: "center",
    },
    {
      uuid: "323e4567-e89b-12d3-a456-426614174002",
      segments: [
        { index: 0, text: "Jane " },
        { index: 1, text: "SMITH" },
      ],
    },
    {
      uuid: "4d7f1a2e-6c83-4b19-9e5a-2f0c8d3b6471",
      text: "Outlined",
      stroke_color: ["#FFFFFF", null, "#000000"],
      fit: "overflow",
    },
  ];
  const hiddenLayers = [
    "423e4567-e89b-12d3-a456-426614174003",
    "523e4567-e89b-12d3-a456-426614174004",
  ];
  const rows = {
    textLayers: {
      items: [
        {
          uuid: textLayers[0].uuid,
          text: "SUMMER SALE",
          textOptions: {
            font: "Poppins-Bold",
            fontSize: 96,
            color: "#C0392B",
            strokeColors: { items: [{ color: "#FFFFFF" }] },
            fit: "shrink",
            verticalAlign: "center",
          },
        },
        {
          uuid: textLayers[1].uuid,
          segments: {
            items: [
              { index: 0, text: "Jane " },
              { index: 1, text: "SMITH" },
            ],
          },
        },
        {
          uuid: textLayers[2].uuid,
          text: "Outlined",
          textOptions: {
            strokeColors: {
              items: [
                { color: "#FFFFFF" },
                { color: "" },
                { color: "#000000" },
              ],
            },
            fit: "overflow",
          },
        },
      ],
    },
    hiddenLayers: { items: hiddenLayers.map((uuid) => ({ uuid })) },
  };

  const scenarios = [
    {
      name: "text layers and hidden layers without smart objects",
      legacy: {
        textLayers: JSON.stringify(textLayers),
        hiddenLayers: JSON.stringify(hiddenLayers),
      },
      collections: { renderOptions: rows },
    },
    {
      name: "text layers only",
      legacy: { textLayers: JSON.stringify(textLayers) },
      collections: { renderOptions: { textLayers: rows.textLayers } },
    },
    {
      name: "hidden layers only, run asynchronously",
      legacy: { hiddenLayers: JSON.stringify(hiddenLayers), isAsync: true },
      collections: {
        renderOptions: { hiddenLayers: rows.hiddenLayers, isAsync: true },
      },
    },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const common = { mockupUuid: "mockup-1" };
      const v2 = await run(2, "render", { ...common, ...scenario.legacy });
      const v3 = await run(3, "render", { ...common, ...scenario.collections });
      assert.equal(v3.calls.length, 1);
      assert.equal(JSON.stringify(v3.calls), JSON.stringify(v2.calls));
    });
  }

  await t.test(
    "the body carries the entries exactly as the API documents them",
    async () => {
      const { calls } = await run(3, "render", {
        mockupUuid: "mockup-1",
        renderOptions: rows,
      });
      const body = calls[0].options.body;
      assert.equal(
        JSON.stringify(body.text_layers),
        JSON.stringify(textLayers),
      );
      assert.equal(
        JSON.stringify(body.hidden_layers),
        JSON.stringify(hiddenLayers),
      );
    },
  );

  await t.test(
    "a render with nothing to change still stops before the API",
    async () => {
      await assert.rejects(
        run(3, "render", { mockupUuid: "mockup-1", renderOptions: {} }),
        /at least one smart object, text layer override, or hidden layer/,
      );
    },
  );
});

test("a derived seam fix Idempotency-Key is the same in every version", async () => {
  const common = {
    seamSourceMode: "url",
    seamSourceUrl: "https://cdn.example.com/tile.png",
  };
  const keys = [];
  for (const typeVersion of [1, 2, 3]) {
    const { calls } = await run(typeVersion, "fixSeams", common);
    keys.push(calls[0].options.headers["Idempotency-Key"]);
  }
  assert.match(keys[0], /^[0-9a-f-]{36}$/);
  assert.deepEqual(keys, [keys[0], keys[0], keys[0]]);
});
