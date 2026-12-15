const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const NODE_DIST_PATH = path.join(__dirname, '..', 'dist', 'nodes', 'SudoMock', 'SudoMock.node.js');
const { SudoMock } = require(NODE_DIST_PATH);

// ---------------------------------------------------------------------------
// BACKEND CONTRACT (source of truth for this suite)
//
// These paths are the api.sudomock.com public surface: the Photo Mockups
// family lives under /api/v1/photo-mockups and the PSD family under
// /api/v1/psd-mockups. Earlier spellings stay served for workflows built on
// older versions of this package, but the node itself emits only the family
// paths. They are declared here independently of the node so the suite fails
// when the node drifts away from the API instead of agreeing with whatever
// the node happens to send.
//
// ALLOWED_API_URL_SHAPES below is the full set of URLs the built node may
// carry. Anything else is a failure, whether or not anyone anticipated it.
// ---------------------------------------------------------------------------
const API_BASE = 'https://api.sudomock.com/api/v1';
const PHOTO_MOCKUP_BASE = `${API_BASE}/photo-mockups`;
const PSD_MOCKUP_BASE = `${API_BASE}/psd-mockups`;
const WEBHOOK_BASE = `${API_BASE}/webhook-endpoints`;

const BACKEND_CONTRACT = {
	create2DMockup: { method: 'POST', url: () => PHOTO_MOCKUP_BASE },
	list2DMockups: { method: 'GET', url: () => PHOTO_MOCKUP_BASE },
	get2DMockup: { method: 'GET', url: (id) => `${PHOTO_MOCKUP_BASE}/${id}` },
	delete2DMockup: { method: 'DELETE', url: (id) => `${PHOTO_MOCKUP_BASE}/${id}` },
	set2DPrintAreas: {
		method: 'PUT',
		url: (id) => `${PHOTO_MOCKUP_BASE}/${id}/print-areas`,
	},
	// The mockup id travels in the PATH. The body carries print_areas and
	// export_options only; mockup_uuid in the body is not part of the contract.
	render2DMockup: {
		method: 'POST',
		url: (id) => `${PHOTO_MOCKUP_BASE}/${id}/render`,
	},
};

// The PSD family, pinned the same way. The parameter names are the ones a
// saved workflow already carries; only the path moved.
const PSD_BACKEND_CONTRACT = {
	listMockups: { method: 'GET', url: () => PSD_MOCKUP_BASE },
	getMockup: { method: 'GET', url: (id) => `${PSD_MOCKUP_BASE}/${id}` },
	updateMockup: { method: 'PATCH', url: (id) => `${PSD_MOCKUP_BASE}/${id}` },
	deleteMockup: { method: 'DELETE', url: (id) => `${PSD_MOCKUP_BASE}/${id}` },
};

// Every API URL shape the node is allowed to build, template literals and
// all. The built node is checked against this set rather than against a list
// of paths it must avoid: an allowlist catches a path nobody thought to
// forbid, and it names only paths the public API documents.
const ALLOWED_API_URL_SHAPES = new Set([
	`${API_BASE}/me`,
	`${API_BASE}/jobs`,
	`${API_BASE}/jobs/\${jobId}`,
	`${API_BASE}/fonts`,
	`${API_BASE}/fonts/\${fontUuid}`,
	`${API_BASE}/artworks/delete`,
	`${API_BASE}/psd/upload`,
	`${API_BASE}/renders`,
	`${API_BASE}/renders/video`,
	`${API_BASE}/remove-background`,
	`${API_BASE}/\${operation === 'checkSeams' ? 'check-seams' : 'fix-seams'}`,
	PHOTO_MOCKUP_BASE,
	`${PHOTO_MOCKUP_BASE}/\${mockupUuid}`,
	`${PHOTO_MOCKUP_BASE}/\${mockupUuid}/print-areas`,
	`${PHOTO_MOCKUP_BASE}/\${mockupUuid}/render`,
	PSD_MOCKUP_BASE,
	`${PSD_MOCKUP_BASE}/\${mockupUuid}`,
	`${PSD_MOCKUP_BASE}/\${mockupUuid}/layers`,
	WEBHOOK_BASE,
	`${WEBHOOK_BASE}/events`,
	`${WEBHOOK_BASE}/\${webhookId}`,
	`${WEBHOOK_BASE}/\${webhookId}/test`,
	`${WEBHOOK_BASE}/\${webhookId}/rotate-secret`,
	`${WEBHOOK_BASE}/\${webhookId}/deliveries`,
	`${WEBHOOK_BASE}/\${webhookId}/deliveries/replay-failed`,
	`${WEBHOOK_BASE}/\${webhookId}/deliveries/\${deliveryId}/replay`,
]);

const RENDER_BODY_FORBIDDEN_KEYS = ['mockup_uuid', 'mockupUuid', 'uuid'];

const existingOperations = [
	'deleteMockup',
	'getAccountInfo',
	'getMockup',
	'listMockups',
	'getJob',
	'listJobs',
	'render',
	'renderVideo',
	'updateMockup',
	'uploadPsd',
	'webhookCreate',
	'webhookDelete',
	'webhookEventsFeed',
	'webhookGet',
	'webhookListDeliveries',
	'webhookList',
	'webhookReplayDelivery',
	'webhookReplayFailed',
	'webhookRotateSecret',
	'webhookTest',
	'webhookUpdate',
	'deleteArtworks',
	'deleteFont',
	'getFont',
	'listFonts',
	'removeBackground',
	'uploadFont',
	'checkSeams',
	'fixSeams',
];

// Operations retired from the node. They must not reappear in the dropdown.
const retiredOperations = ['storeArtworks'];

const twoDOperations = Object.keys(BACKEND_CONTRACT);

test('2D operations are well formed without removing existing operations', () => {
	const properties = new SudoMock().description.properties;
	const operation = properties.find((property) => property.name === 'operation');
	const values = operation.options.map((option) => option.value);

	assert.equal(new Set(values).size, values.length);
	for (const value of [...existingOperations, ...twoDOperations]) {
		assert.ok(values.includes(value), `missing operation ${value}`);
	}
	for (const value of retiredOperations) {
		assert.ok(!values.includes(value), `retired operation ${value} is still exposed`);
	}

	// Each version/resource has its own Operation selector. Other parameter
	// names must stay unique so saved workflow values remain unambiguous.
	const propertyNames = properties
		.filter((property) => property.name !== 'operation')
		.map((property) => property.name);
	assert.equal(new Set(propertyNames).size, propertyNames.length);
	for (const property of properties.filter((item) => item.name.startsWith('twoD'))) {
		assert.ok(
			property.displayOptions?.show?.operation,
			`${property.name} has no operation display option`,
		);
	}
});

const PSD_MOCKUP_OPERATIONS = ['uploadPsd', 'render', ...Object.keys(PSD_BACKEND_CONTRACT)];

// The dropdown names the two families. Values stay what they were so a saved
// workflow keeps resolving its operation; only the words changed.
test('operation labels name the two families and keep their saved values', () => {
	const properties = new SudoMock().description.properties;
	const operation = properties.find((property) => property.name === 'operation');
	const byValue = new Map(operation.options.map((option) => [option.value, option]));

	for (const value of twoDOperations) {
		const option = byValue.get(value);
		assert.ok(option, `missing operation ${value}`);
		assert.ok(option.name.startsWith('Photo Mockup: '), `${value} is labelled ${option.name}`);
		for (const text of [option.name, option.description, option.action]) {
			assert.doesNotMatch(text, /\b2D\b/, `${value} still says 2D: ${text}`);
		}
	}
	for (const value of PSD_MOCKUP_OPERATIONS) {
		const option = byValue.get(value);
		assert.ok(option, `missing operation ${value}`);
		assert.ok(option.name.startsWith('PSD Mockup: '), `${value} is labelled ${option.name}`);
	}
	for (const property of properties.filter((item) => item.name.startsWith('twoD'))) {
		assert.doesNotMatch(
			JSON.stringify(property),
			/\b2D\b|2d_create|2d_render/,
			`${property.name} still describes the 2D spelling`,
		);
	}
});

test('2D public UI exposes exact render identifiers and allows backend-authoritative clearing', () => {
	const properties = new SudoMock().description.properties;
	const renderTargets = properties.find((property) => property.name === 'twoDRenderPrintAreas');
	const renderFields = renderTargets.options.find((option) => option.name === 'items').values;
	const targetType = renderFields.find((field) => field.name === 'targetType');
	const savedUuid = renderFields.find((field) => field.name === 'uuid');
	const surfaceUuid = renderFields.find((field) => field.name === 'surfaceUuid');
	const adjustments = renderFields.find((field) => field.name === 'adjustments');
	const setPrintAreas = properties.find((property) => property.name === 'twoDSetPrintAreas');

	// Only 'surface' is offered. 'fullSurface' is not in the picker any more but
	// is still shown, because a workflow saved before the rename holds that
	// value and its fields have to keep appearing.
	assert.deepEqual(
		targetType.options.map((option) => option.value),
		['savedPrintArea', 'surface'],
	);
	assert.deepEqual(savedUuid.displayOptions.show.targetType, ['savedPrintArea']);
	assert.deepEqual(surfaceUuid.displayOptions.show.targetType, ['surface', 'fullSurface']);
	assert.deepEqual(
		adjustments.options.map((option) => option.name),
		['blend_mode', 'blur', 'brightness', 'contrast', 'opacity', 'saturation', 'vibrance'],
	);
	assert.match(renderTargets.description, /exactly one/i);
	assert.match(setPrintAreas.description, /empty list/i);
	for (const name of ['twoDListLimit', 'twoDListOffset', 'twoDListCustomizableOnly']) {
		assert.deepEqual(
			properties.find((property) => property.name === name).displayOptions.show.operation,
			['list2DMockups'],
		);
	}
});

// A surface is a printable product, and a print area is a bounded zone somebody
// drew on one. They are separate render targets with separate dials: a surface
// takes coverage and no fit, a print area takes fit or an explicit box and no
// coverage. Each dial is bound to its own target kind so the node cannot offer
// the caller a combination the API answers with a 422.
test('each render target kind exposes only the placement dials that belong to it', () => {
	const properties = new SudoMock().description.properties;
	const renderFields = properties
		.find((property) => property.name === 'twoDRenderPrintAreas')
		.options.find((option) => option.name === 'items').values;
	const printAreaPlacement = renderFields.find((field) => field.name === 'placement');
	const surfacePlacement = renderFields.find((field) => field.name === 'surfacePlacement');

	assert.deepEqual(printAreaPlacement.displayOptions.show.targetType, ['savedPrintArea']);
	assert.deepEqual(surfacePlacement.displayOptions.show.targetType, ['surface', 'fullSurface']);

	assert.deepEqual(
		printAreaPlacement.options.map((option) => option.name),
		['fit', 'height', 'offset_x', 'offset_y', 'position', 'rotation', 'tile', 'tile_spacing', 'width'],
	);
	// A surface takes a percentage or an explicit box. The box is here because a
	// size drawn on a canvas cannot be written as a percentage once its
	// proportions differ from the surface it sits on.
	assert.deepEqual(
		surfacePlacement.options.map((option) => option.name),
		['coverage', 'height', 'offset_x', 'offset_y', 'position', 'rotation', 'tile', 'tile_spacing', 'width'],
	);
	// No fit on a surface, in either direction.
	assert.equal(
		surfacePlacement.options.find((option) => option.name === 'fit'),
		undefined,
	);
	assert.equal(
		printAreaPlacement.options.find((option) => option.name === 'coverage'),
		undefined,
	);

	// Defaults are what a caller gets the moment they add a dial, so they must
	// match what leaving the dial out already means. Omitting coverage covers
	// the whole surface, and omitting fit is the same as contain.
	assert.equal(
		surfacePlacement.options.find((option) => option.name === 'coverage').default,
		100,
	);
	assert.equal(printAreaPlacement.options.find((option) => option.name === 'fit').default, 'fit');
});

const MOCKUP_ID = 'mockup-1';

// Each case declares only the inputs and the request payload. Method and URL
// come from BACKEND_CONTRACT above, so a node that starts calling a different
// path fails here.
const cases = [
	{
		operation: 'create2DMockup',
		parameters: {
			twoDSourceMode: 'url',
			twoDSourceUrl: 'https://cdn.example.com/product.png',
			twoDName: 'T-Shirt Front',
			twoDCreateIsAsync: true,
			'twoDSetPrintAreas.items': [
				{
					point1X: 10,
					point1Y: 20,
					point2X: 110,
					point2Y: 20,
					point3X: 110,
					point3Y: 120,
					point4X: 10,
					point4Y: 120,
				},
			],
		},
		expected: {
			body: {
				source_url: 'https://cdn.example.com/product.png',
				name: 'T-Shirt Front',
				is_async: true,
				print_areas: [
					{
						points: [
							[10, 20],
							[110, 20],
							[110, 120],
							[10, 120],
						],
					},
				],
			},
			json: true,
		},
	},
	{
		name: 'create2DMockup with Base64',
		operation: 'create2DMockup',
		parameters: {
			twoDSourceMode: 'base64',
			twoDSourceBase64: 'aW1hZ2U=',
			twoDName: '',
		},
		expected: {
			body: { source_base64: 'aW1hZ2U=' },
			json: true,
		},
	},
	{
		operation: 'get2DMockup',
		parameters: { twoDMockupUuid: MOCKUP_ID },
		pathId: MOCKUP_ID,
		// surfaces[] holds one entry per printable product and quads[] holds only
		// genuinely drawn print areas. The retired surfaces[].coverage is left in
		// this fake upstream on purpose: the node reads no field of it, so a stale
		// payload must still pass through to the workflow untouched.
		response: {
			data: {
				quads: [{ print_area_id: 'print-area-1' }],
				surfaces: [{ surface_uuid: 'surface-1', coverage: 'full' }],
			},
		},
		expected: { json: true },
	},
	{
		operation: 'list2DMockups',
		parameters: {
			twoDListLimit: 50,
			twoDListOffset: 10,
			twoDListCustomizableOnly: true,
		},
		expected: {
			qs: { limit: 50, offset: 10, customizable_only: true },
			json: true,
		},
	},
	{
		operation: 'set2DPrintAreas',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDSetPrintAreas.items': [
				{
					point1X: 10,
					point1Y: 20,
					point2X: 110,
					point2Y: 20,
					point3X: 110,
					point3Y: 120,
					point4X: 10,
					point4Y: 120,
				},
			],
		},
		pathId: MOCKUP_ID,
		expected: {
			body: {
				print_areas: [
					{
						points: [
							[10, 20],
							[110, 20],
							[110, 120],
							[10, 120],
						],
					},
				],
			},
			json: true,
		},
	},
	{
		name: 'set2DPrintAreas with no saved areas',
		operation: 'set2DPrintAreas',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDSetPrintAreas.items': [],
		},
		pathId: MOCKUP_ID,
		expected: {
			body: { print_areas: [] },
			json: true,
		},
	},
	{
		operation: 'render2DMockup',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			twoDRenderIsAsync: true,
			'twoDRenderPrintAreas.items': [
				{
					targetType: 'savedPrintArea',
					uuid: 'print-area-1',
					artworkSource: 'base64',
					base64: 'aW1hZ2U=',
					color: '#FF0000',
					adjustments: {
						brightness: 5,
						blend_mode: 'multiply',
						x_field_a: 2,
						x_field_b: 10,
						x_field_c: 10,
						x_field_d: 100,
					},
					placement: { position: 'center', fit: 'cover' },
					surfacePlacement: { coverage: 55 },
				},
			],
			twoDExportOptions: {
				image_format: 'png',
				image_size: 2048,
				quality: 90,
				dpi: 300,
			},
		},
		pathId: MOCKUP_ID,
		expected: {
			body: {
				is_async: true,
				print_areas: [
					{
						uuid: 'print-area-1',
						base64: 'aW1hZ2U=',
						color: '#FF0000',
						adjustments: { brightness: 5, blend_mode: 'multiply' },
						placement: { position: 'center', fit: 'cover' },
					},
				],
				export_options: {
					image_format: 'png',
					image_size: 2048,
					quality: 90,
					dpi: 300,
				},
			},
			json: true,
		},
	},
	{
		name: 'render2DMockup with artwork URL',
		operation: 'render2DMockup',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDRenderPrintAreas.items': [
				{
					targetType: 'savedPrintArea',
					uuid: 'print-area-1',
					surfaceUuid: 'stale-surface',
					artworkSource: 'url',
					artworkUrl: 'https://cdn.example.com/design.png',
				},
			],
			twoDExportOptions: {},
		},
		pathId: MOCKUP_ID,
		expected: {
			body: {
				print_areas: [
					{
						uuid: 'print-area-1',
						artwork_url: 'https://cdn.example.com/design.png',
					},
				],
			},
			json: true,
		},
	},
	{
		name: 'render2DMockup on a surface',
		operation: 'render2DMockup',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDRenderPrintAreas.items': [
				{
					targetType: 'fullSurface',
					uuid: 'stale-saved-area',
					surfaceUuid: 'surface-1',
					artworkSource: 'url',
					artworkUrl: 'https://cdn.example.com/design.png',
				},
			],
			twoDExportOptions: {},
		},
		pathId: MOCKUP_ID,
		// Nothing the caller did not name travels: no placement was set, so the
		// body carries none and the API decides what the whole surface means.
		expected: {
			body: {
				print_areas: [
					{
						surface_uuid: 'surface-1',
						artwork_url: 'https://cdn.example.com/design.png',
					},
				],
			},
			json: true,
		},
	},
	{
		name: 'render2DMockup on a surface with coverage',
		operation: 'render2DMockup',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDRenderPrintAreas.items': [
				{
					targetType: 'fullSurface',
					surfaceUuid: 'surface-1',
					artworkSource: 'url',
					artworkUrl: 'https://cdn.example.com/design.png',
					surfacePlacement: { position: 'center', coverage: 60 },
					// Left over from a target that used to be a print area. It
					// belongs to the other kind, so it must not reach the API.
					placement: { fit: 'cover', width: 800, height: 800 },
				},
			],
			twoDExportOptions: {},
		},
		pathId: MOCKUP_ID,
		expected: {
			body: {
				print_areas: [
					{
						surface_uuid: 'surface-1',
						artwork_url: 'https://cdn.example.com/design.png',
						placement: { position: 'center', coverage: 60 },
					},
				],
			},
			json: true,
		},
	},
	{
		operation: 'delete2DMockup',
		parameters: { twoDMockupUuid: MOCKUP_ID },
		pathId: MOCKUP_ID,
		expected: {},
	},
];

function runOperation(testCase) {
	const calls = [];
	const response = testCase.response ?? { operation: testCase.operation };
	const context = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _index, fallback) => {
			if (name === 'operation') return testCase.operation;
			return Object.prototype.hasOwnProperty.call(testCase.parameters, name)
				? testCase.parameters[name]
				: fallback;
		},
		helpers: {
			httpRequestWithAuthentication: async (credential, options) => {
				calls.push({ credential, options });
				return response;
			},
		},
		continueOnFail: () => false,
		getNode: () => ({}),
	};

	return new SudoMock().execute.call(context).then((output) => ({ calls, output, response }));
}

function renderTarget(area) {
	return {
		operation: 'render2DMockup',
		parameters: {
			twoDMockupUuid: MOCKUP_ID,
			'twoDRenderPrintAreas.items': [area],
			twoDExportOptions: {},
		},
	};
}

test('a workflow saved before the rename still reaches its surface', async () => {
	// The picker only offers 'surface' now, but the value is what was written to
	// disk. Anything that stops recognising 'fullSurface' does not fail loudly:
	// it falls through to the print-area branch and renders the wrong target
	// while reporting success, which is why this is pinned.
	const { calls } = await runOperation(renderTarget({
		targetType: 'fullSurface',
		surfaceUuid: 'surface-legacy',
		artworkSource: 'url',
		artworkUrl: 'https://cdn.example.com/art.png',
		surfacePlacement: { coverage: 55 },
	}));
	const target = calls[0].options.body.print_areas[0];
	assert.equal(target.surface_uuid, 'surface-legacy');
	assert.equal('uuid' in target, false);
	assert.deepEqual(target.placement, { coverage: 55 });
});

test('a percentage saved on a print area is dropped rather than sent into a 422', async () => {
	// A workflow saved before 2026-08-19 holds coverage on a print area and has
	// no control left to remove it through. Forwarding it earns an immediate
	// 422 the author cannot trace back to a field they can no longer see.
	const { calls } = await runOperation(renderTarget({
		targetType: 'savedPrintArea',
		uuid: 'print-area-1',
		artworkSource: 'url',
		artworkUrl: 'https://cdn.example.com/art.png',
		placement: { coverage: 70, position: 'center' },
	}));
	assert.deepEqual(calls[0].options.body.print_areas[0].placement, { position: 'center' });

	// And when the percentage was the only thing there, no placement travels at
	// all rather than an empty object.
	const bare = await runOperation(renderTarget({
		targetType: 'savedPrintArea',
		uuid: 'print-area-1',
		artworkSource: 'url',
		artworkUrl: 'https://cdn.example.com/art.png',
		placement: { coverage: 70 },
	}));
	assert.equal('placement' in bare.calls[0].options.body.print_areas[0], false);
});

test('a surface takes a drawn box, but never alongside a percentage', async () => {
	const { calls } = await runOperation(renderTarget({
		targetType: 'surface',
		surfaceUuid: 'surface-1',
		artworkSource: 'url',
		artworkUrl: 'https://cdn.example.com/art.png',
		surfacePlacement: { width: 4459, height: 4500 },
	}));
	assert.deepEqual(calls[0].options.body.print_areas[0].placement, {
		width: 4459,
		height: 4500,
	});

	await assert.rejects(
		runOperation(renderTarget({
			targetType: 'surface',
			surfaceUuid: 'surface-1',
			artworkSource: 'url',
			artworkUrl: 'https://cdn.example.com/art.png',
			surfacePlacement: { coverage: 80, width: 4459, height: 4500 },
		})),
		/either Coverage or an explicit Width and Height/,
	);

	// Half a pair is refused on a surface too, not only on a print area.
	await assert.rejects(
		runOperation(renderTarget({
			targetType: 'surface',
			surfaceUuid: 'surface-1',
			artworkSource: 'url',
			artworkUrl: 'https://cdn.example.com/art.png',
			surfacePlacement: { width: 4459 },
		})),
		/Width and Height travel together/,
	);
});

test('photo mockup operations call the documented backend paths', async (t) => {
	for (const testCase of cases) {
		await t.test(testCase.name ?? testCase.operation, async () => {
			const contract = BACKEND_CONTRACT[testCase.operation];
			assert.ok(contract, `no backend contract declared for ${testCase.operation}`);

			const { calls, output, response } = await runOperation(testCase);

			assert.deepEqual(calls, [
				{
					credential: 'sudoMockApi',
					options: {
						method: contract.method,
						url: contract.url(testCase.pathId),
						...testCase.expected,
					},
				},
			]);

			if (testCase.operation !== 'delete2DMockup') {
				assert.strictEqual(output[0][0].json, response);
			} else {
				assert.deepEqual(output[0][0].json, {
					success: true,
					message: 'Photo mockup deleted successfully',
					mockupUuid: MOCKUP_ID,
					statusCode: 204,
				});
			}
		});
	}
});

test('every photo mockup operation targets the family collection, never a retired path', async (t) => {
	for (const testCase of cases) {
		await t.test(testCase.name ?? testCase.operation, async () => {
			const { calls } = await runOperation(testCase);
			const url = calls[0].options.url;

			assert.ok(
				url.startsWith(`${PHOTO_MOCKUP_BASE}/`) || url === PHOTO_MOCKUP_BASE,
				`${testCase.operation} must call ${PHOTO_MOCKUP_BASE}, got ${url}`,
			);
			if (testCase.pathId) {
				assert.ok(
					url.includes(`/${testCase.pathId}`),
					`${testCase.operation} must carry the mockup id in the path: ${url}`,
				);
			}
		});
	}
});

const psdCases = [
	{
		operation: 'listMockups',
		parameters: { returnAll: false, limit: 20, additionalOptions: { name: 'Tee' } },
		expected: { qs: { limit: '20', offset: '0', name: 'Tee' }, json: true },
	},
	{
		operation: 'getMockup',
		parameters: { getMockupUuid: MOCKUP_ID },
		pathId: MOCKUP_ID,
		expected: { json: true },
	},
	{
		operation: 'updateMockup',
		parameters: { updateMockupUuid: MOCKUP_ID, newName: 'Tee Front' },
		pathId: MOCKUP_ID,
		expected: { body: { name: 'Tee Front' }, json: true },
	},
	{
		operation: 'deleteMockup',
		parameters: { deleteMockupUuid: MOCKUP_ID },
		pathId: MOCKUP_ID,
		expected: {},
	},
];

test('PSD mockup operations call the documented backend paths', async (t) => {
	for (const testCase of psdCases) {
		await t.test(testCase.operation, async () => {
			const contract = PSD_BACKEND_CONTRACT[testCase.operation];
			const { calls, output, response } = await runOperation(testCase);

			assert.deepEqual(calls, [
				{
					credential: 'sudoMockApi',
					options: {
						method: contract.method,
						url: contract.url(testCase.pathId),
						...testCase.expected,
					},
				},
			]);
			const url = calls[0].options.url;
			assert.ok(
				url.startsWith(`${PSD_MOCKUP_BASE}/`) || url === PSD_MOCKUP_BASE,
				`${testCase.operation} must call ${PSD_MOCKUP_BASE}, got ${url}`,
			);

			if (testCase.operation === 'deleteMockup') {
				assert.deepEqual(output[0][0].json, {
					success: true,
					message: 'Mockup deleted successfully',
					mockupUuid: MOCKUP_ID,
					statusCode: 204,
				});
			} else if (testCase.operation !== 'listMockups') {
				assert.strictEqual(output[0][0].json, response);
			}
		});
	}
});

test('render sends the mockup id in the path only, never in the body', async () => {
	const renderCases = cases.filter((testCase) => testCase.operation === 'render2DMockup');
	assert.ok(renderCases.length > 0);

	for (const testCase of renderCases) {
		const { calls } = await runOperation(testCase);
		const { url, body } = calls[0].options;

		assert.equal(url, `${PHOTO_MOCKUP_BASE}/${MOCKUP_ID}/render`);
		for (const key of RENDER_BODY_FORBIDDEN_KEYS) {
			assert.ok(
				!Object.prototype.hasOwnProperty.call(body, key),
				`render body must not carry ${key}; the id belongs in the path`,
			);
		}
		assert.deepEqual(
			Object.keys(body).sort(),
			Object.keys(testCase.expected.body).sort(),
			'render body may carry only documented render fields',
		);
	}
});

test('a print area takes fit or an explicit box, never both and never half a pair', async (t) => {
	const rejected = [
		{
			name: 'fit alongside an explicit box',
			placement: { fit: 'cover', width: 800, height: 800 },
			message: /either Fit or an explicit Width and Height pair/i,
		},
		{
			name: 'width without height',
			placement: { position: 'center', width: 800 },
			message: /Width and Height travel together/i,
		},
		{
			name: 'height without width',
			placement: { position: 'center', height: 800 },
			message: /Width and Height travel together/i,
		},
	];

	for (const item of rejected) {
		await t.test(item.name, async () => {
			await assert.rejects(
				runOperation({
					operation: 'render2DMockup',
					parameters: {
						twoDMockupUuid: MOCKUP_ID,
						'twoDRenderPrintAreas.items': [
							{
								targetType: 'savedPrintArea',
								uuid: 'print-area-1',
								artworkSource: 'url',
								artworkUrl: 'https://cdn.example.com/design.png',
								placement: item.placement,
							},
						],
					},
				}),
				item.message,
			);
		});
	}
});

// A key written into the placement is the caller naming that option, whatever
// the write holds. The shared wire says so in
// `explicit_null_coverage_on_a_print_area`: the API answers a named option by
// name, so the node reads which keys were WRITTEN and not which ones hold a
// value. Two writes carry no value. Null is what a saved workflow holds once a
// value was cleared. Undefined is what an expression that resolved to nothing
// hands over, and it is the one a value check reads as absent, so every
// scenario below is run with both.
test('an option written into the placement names it, whatever the write holds', async (t) => {
	const artwork = { artworkSource: 'url', artworkUrl: 'https://cdn.example.com/design.png' };
	const printArea = { targetType: 'savedPrintArea', uuid: 'print-area-1', ...artwork };
	const surface = { targetType: 'surface', surfaceUuid: 'surface-1', ...artwork };
	const writes = [
		{ label: 'cleared', value: null },
		{ label: 'left empty by an expression', value: undefined },
	];
	const scenarios = [
		{
			name: 'Scale is still the retired control',
			area: (value) => ({ ...printArea, placement: { scale: value } }),
			message: /Scale was retired/i,
		},
		{
			name: 'Fit is still a second answer to the sizing question',
			area: (value) => ({ ...printArea, placement: { fit: value, width: 800, height: 800 } }),
			message: /either Fit or an explicit Width and Height pair/i,
		},
		{
			name: 'Width is still half a pair',
			area: (value) => ({ ...printArea, placement: { position: 'center', width: value } }),
			message: /Width and Height travel together/i,
		},
		{
			name: 'Fit on a surface is still Fit on a surface',
			area: (value) => ({ ...surface, surfacePlacement: { fit: value } }),
			message: /no bounds to fit against/i,
		},
		{
			name: 'Coverage is still a second answer to the sizing question',
			area: (value) => ({
				...surface,
				surfacePlacement: { coverage: value, width: 800, height: 800 },
			}),
			message: /either Coverage or an explicit Width and Height pair/i,
		},
	];

	for (const scenario of scenarios) {
		for (const write of writes) {
			await t.test(`${scenario.name} when ${write.label}`, async () => {
				const area = scenario.area(write.value);
				await assert.rejects(runOperation(renderTarget(area)), scenario.message);
			});
		}
	}
});

test('recent API resources, job kinds, and webhook events are exposed', () => {
	const properties = new SudoMock().description.properties;
	const events = [
		'render.succeeded',
		'render.failed',
		'upload.succeeded',
		'video.succeeded',
		'video.failed',
		'2d_mockup.ready',
		'2d_mockup.rejected',
		'2d_mockup.failed',
		'2d_render.succeeded',
		'2d_render.failed',
		'photo_mockup.ready',
		'photo_mockup.rejected',
		'photo_mockup.failed',
		'photo_mockup_render.succeeded',
		'photo_mockup_render.failed',
		'seam_fix.succeeded',
		'seam_fix.failed',
		'webhook.test',
	];

	assert.deepEqual(
		properties
			.find((property) => property.name === 'webhookEvents')
			.options.map((option) => option.value),
		events,
	);
	for (const name of ['webhookDeliveriesFilters', 'webhookEventsFilters']) {
		assert.deepEqual(
			properties
				.find((property) => property.name === name)
				.options.find((option) => option.name === 'eventType')
				.options.map((option) => option.value),
			events,
		);
	}

	const kind = properties
		.find((property) => property.name === 'listJobsFilters')
		.options.find((option) => option.name === 'kind');
	assert.deepEqual(
		kind.options.map((option) => option.value),
		[
			'2d_create',
			'2d_render',
			'photo_mockup_create',
			'photo_mockup_render',
			'render',
			'seam_fix',
			'upload',
			'video',
		],
	);
});

test('List Jobs passes a Photo Mockups kind through as the API filter', async () => {
	const { calls } = await runOperation({
		operation: 'listJobs',
		parameters: { listJobsFilters: { kind: 'photo_mockup_render', limit: 5 } },
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].options.method, 'GET');
	assert.equal(calls[0].options.url, 'https://api.sudomock.com/api/v1/jobs');
	assert.deepEqual(calls[0].options.qs, { kind: 'photo_mockup_render', limit: 5 });
});

// The endpoint's event_naming pin decides which spelling of the five Photo
// Mockups events (and which payload kind) it receives. The regular node's
// Create Endpoint pins explicitly, like the trigger does, so what a receiver
// gets never depends on the server default; Update Endpoint can re-pin an
// endpoint once its handler is ready for the other spelling.
test('Webhook: Create Endpoint offers Event Naming and pins the endpoint explicitly', async (t) => {
	const properties = new SudoMock().description.properties;
	const naming = properties.find((property) => property.name === 'webhookEventNaming');
	assert.ok(naming, 'webhookEventNaming parameter is missing');
	assert.equal(naming.type, 'options');
	assert.equal(naming.default, 'current');
	assert.deepEqual(naming.displayOptions, { show: { operation: ['webhookCreate'] } });
	assert.deepEqual(
		naming.options.map((option) => option.value),
		['current', 'legacy'],
	);

	await t.test('a workflow that never touched the option is pinned to current', async () => {
		const { calls } = await runOperation({
			operation: 'webhookCreate',
			parameters: {
				webhookEndpointUrl: 'https://example.com/hooks/sudomock',
				webhookEvents: ['photo_mockup.ready'],
			},
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0].options.method, 'POST');
		assert.equal(calls[0].options.url, 'https://api.sudomock.com/api/v1/webhook-endpoints');
		assert.deepEqual(calls[0].options.body, {
			url: 'https://example.com/hooks/sudomock',
			event_types: ['photo_mockup.ready'],
			event_naming: 'current',
		});
	});

	await t.test('legacy can be chosen for a receiver written against the old names', async () => {
		const { calls } = await runOperation({
			operation: 'webhookCreate',
			parameters: {
				webhookEndpointUrl: 'https://example.com/hooks/sudomock',
				webhookDescription: 'Old receiver',
				webhookEventNaming: 'legacy',
			},
		});
		assert.deepEqual(calls[0].options.body, {
			url: 'https://example.com/hooks/sudomock',
			description: 'Old receiver',
			event_naming: 'legacy',
		});
	});
});

test('Webhook: Update Endpoint can re-pin Event Naming and otherwise leaves the pin alone', async (t) => {
	const properties = new SudoMock().description.properties;
	const option = properties
		.find((property) => property.name === 'webhookUpdateFields')
		.options.find((field) => field.name === 'eventNaming');
	assert.ok(option, 'eventNaming is missing from Update Fields');
	assert.equal(option.type, 'options');
	assert.equal(option.default, 'current');
	assert.deepEqual(
		option.options.map((item) => item.value),
		['current', 'legacy'],
	);

	await t.test('a chosen naming travels as event_naming', async () => {
		const { calls } = await runOperation({
			operation: 'webhookUpdate',
			parameters: {
				webhookId: 'wh-1',
				webhookUpdateFields: { eventNaming: 'legacy', enabled: true },
			},
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0].options.method, 'PATCH');
		assert.equal(calls[0].options.url, 'https://api.sudomock.com/api/v1/webhook-endpoints/wh-1');
		assert.deepEqual(calls[0].options.body, { enabled: true, event_naming: 'legacy' });
	});

	await t.test('an update without the field does not touch the pin', async () => {
		const { calls } = await runOperation({
			operation: 'webhookUpdate',
			parameters: {
				webhookId: 'wh-1',
				webhookEvents: ['render.succeeded'],
				webhookUpdateFields: { description: 'Renamed' },
			},
		});
		assert.deepEqual(calls[0].options.body, {
			description: 'Renamed',
			event_types: ['render.succeeded'],
		});
		assert.ok(!('event_naming' in calls[0].options.body));
	});
});

test('text layers, fonts, artwork deletion, and background removal use the shipped API contract', async (t) => {
	const resourceCases = [
		{
			operation: 'render',
			parameters: {
				mockupUuid: 'mockup-1',
				'smartObjects.items': [],
				textLayers: JSON.stringify([{ uuid: 'layer-1', text: 'Custom name', fit: 'overflow' }]),
				exportOptions: {},
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/renders`,
				body: {
					mockup_uuid: 'mockup-1',
					smart_objects: [],
					text_layers: [{ uuid: 'layer-1', text: 'Custom name', fit: 'overflow' }],
				},
				json: true,
			},
		},
		{
			operation: 'listFonts',
			parameters: {
				fontFilters: {
					page: 2,
					perPage: 25,
					category: 'serif',
					search: 'Brand',
					scope: 'custom',
				},
			},
			expected: {
				method: 'GET',
				url: `${API_BASE}/fonts`,
				qs: {
					page: 2,
					per_page: 25,
					category: 'serif',
					search: 'Brand',
					scope: 'custom',
				},
				json: true,
			},
		},
		{
			operation: 'getFont',
			parameters: { fontUuid: 'font-1' },
			expected: { method: 'GET', url: `${API_BASE}/fonts/font-1`, json: true },
		},
		{
			operation: 'uploadFont',
			parameters: {
				fontUrl: 'https://cdn.example.com/Brand.ttf',
				fontLicenseConfirmed: true,
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/fonts`,
				body: {
					url: 'https://cdn.example.com/Brand.ttf',
					license_confirmed: true,
				},
				json: true,
			},
		},
		{
			operation: 'deleteFont',
			parameters: { fontUuid: 'font-1' },
			expected: {
				method: 'DELETE',
				url: `${API_BASE}/fonts/font-1`,
				json: true,
			},
		},
		{
			operation: 'removeBackground',
			parameters: {
				removeBackgroundImageUrl: 'https://cdn.example.com/product-photo.jpg',
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/remove-background`,
				body: { url: 'https://cdn.example.com/product-photo.jpg' },
				json: true,
			},
		},
		{
			operation: 'deleteArtworks',
			parameters: {
				artworkDeleteMode: 'urls',
				artworkDeleteUrls: '["https://cdn.example.com/artwork.png"]',
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/artworks/delete`,
				body: { urls: ['https://cdn.example.com/artwork.png'] },
				json: true,
			},
		},
	];

	for (const testCase of resourceCases) {
		await t.test(testCase.operation, async () => {
			const { calls } = await runOperation(testCase);
			assert.deepEqual(calls[0], {
				credential: 'sudoMockApi',
				options: testCase.expected,
			});
		});
	}
});

// The flag is a paid surcharge, so it must reach the API only when the user
// asked for it, and it must never be sent as an explicit false.
test('background removal flags travel on both render paths only when enabled', async (t) => {
	const psdArtwork = {
		url: 'https://cdn.example.com/design.png',
		fit: 'cover',
	};
	const psdParameters = (additionalOptions) => ({
		mockupUuid: 'mockup-1',
		'smartObjects.items': [
			{
				uuid: 'so-1',
				assetUrl: psdArtwork.url,
				fit: psdArtwork.fit,
				additionalOptions,
			},
		],
		textLayers: '[]',
		exportOptions: {},
	});

	await t.test('render forwards remove_background on the asset', async () => {
		const { calls } = await runOperation({
			operation: 'render',
			parameters: psdParameters({ removeBackground: true }),
		});

		assert.deepEqual(calls[0].options.body, {
			mockup_uuid: 'mockup-1',
			smart_objects: [{ uuid: 'so-1', asset: { ...psdArtwork, remove_background: true } }],
		});
	});

	await t.test('render omits remove_background when it is off', async () => {
		const { calls } = await runOperation({
			operation: 'render',
			parameters: psdParameters({ removeBackground: false }),
		});

		assert.deepEqual(calls[0].options.body.smart_objects, [{ uuid: 'so-1', asset: psdArtwork }]);
	});

	await t.test('render2DMockup forwards remove_background on the print area', async () => {
		const { calls } = await runOperation({
			operation: 'render2DMockup',
			parameters: {
				twoDMockupUuid: MOCKUP_ID,
				'twoDRenderPrintAreas.items': [
					{
						uuid: 'print-area-1',
						artworkSource: 'url',
						artworkUrl: psdArtwork.url,
						removeBackground: true,
					},
				],
				twoDExportOptions: {},
			},
		});

		assert.deepEqual(calls[0].options.body, {
			print_areas: [
				{
					uuid: 'print-area-1',
					artwork_url: psdArtwork.url,
					remove_background: true,
				},
			],
		});
	});
});

test("render asks for the PSD's own size only when that option is on", async (t) => {
	const psdParameters = (exportOptions) => ({
		mockupUuid: 'mockup-1',
		'smartObjects.items': [{ uuid: 'so-1', assetUrl: 'https://cdn.example.com/design.png', fit: 'cover' }],
		textLayers: '[]',
		exportOptions,
	});

	await t.test('the option sends image_size original in place of the width', async () => {
		const { calls } = await runOperation({
			operation: 'render',
			parameters: psdParameters({ imageFormat: 'png', imageSize: 4096, originalSize: true, dpi: 300 }),
		});

		assert.deepEqual(calls[0].options.body.export_options, {
			image_format: 'png',
			image_size: 'original',
			dpi: 300,
		});
	});

	await t.test('without the option the body is unchanged', async () => {
		for (const option of [{}, { originalSize: false }]) {
			const { calls } = await runOperation({
				operation: 'render',
				parameters: psdParameters({ imageFormat: 'png', imageSize: 4096, dpi: 300, ...option }),
			});

			assert.deepEqual(calls[0].options.body, {
				mockup_uuid: 'mockup-1',
				smart_objects: [
					{ uuid: 'so-1', asset: { url: 'https://cdn.example.com/design.png', fit: 'cover' } },
				],
				export_options: { image_format: 'png', image_size: 4096, dpi: 300 },
			});
		}
	});
});

// 0 in Position Top or Position Left puts the artwork against that edge, so it
// is sent like any other number. A field left empty holds null and keeps the
// default placement, so it is not sent.
test('render sends a Position Top or Left of 0 and leaves an empty one out', async (t) => {
	const renderAsset = async (additionalOptions) => {
		const { calls } = await runOperation({
			operation: 'render',
			parameters: {
				mockupUuid: 'mockup-1',
				'smartObjects.items': [
					{
						uuid: 'so-1',
						assetUrl: 'https://cdn.example.com/design.png',
						fit: 'cover',
						additionalOptions,
					},
				],
				textLayers: '[]',
				exportOptions: {},
			},
		});
		return calls[0].options.body.smart_objects[0].asset;
	};

	await t.test('0 is sent', async () => {
		const asset = await renderAsset({ positionTop: 0, positionLeft: 0 });
		assert.deepEqual(asset.position, { top: 0, left: 0 });
	});

	await t.test('an empty field is not sent', async () => {
		const oneEmpty = await renderAsset({ positionTop: null, positionLeft: 120 });
		assert.deepEqual(oneEmpty.position, { left: 120 });

		const bothEmpty = await renderAsset({ positionTop: null, positionLeft: null });
		assert.equal('position' in bothEmpty, false);
	});
});

test('the trigger is packaged, verifies signatures, and cleans up an already deleted webhook', async () => {
	const packageJson = require('../package.json');
	const { SudoMockTrigger } = require('../dist/nodes/SudoMock/SudoMockTrigger.node.js');
	const { verifyWebhookSignature } = require('../dist/nodes/SudoMock/webhooks.js');
	const payload = '{"type":"2d_render.succeeded"}';
	const timestamp = 1_700_000_000;
	const signature = require('node:crypto')
		.createHmac('sha256', 'secret')
		.update(`${timestamp}.${payload}`)
		.digest('hex');

	assert.ok(packageJson.n8n.nodes.includes('dist/nodes/SudoMock/SudoMockTrigger.node.js'));
	assert.equal(
		verifyWebhookSignature(payload, signature, timestamp, 'secret', 300, timestamp),
		true,
	);
	assert.equal(
		verifyWebhookSignature(`${payload} `, signature, timestamp, 'secret', 300, timestamp),
		false,
	);
	assert.equal(
		verifyWebhookSignature(payload, signature, timestamp, 'secret', 300, timestamp + 301),
		false,
	);

	const staticData = { webhookId: 'already-deleted', webhookSecret: 'secret' };
	const deleted = await new SudoMockTrigger().webhookMethods.default.delete.call({
		getWorkflowStaticData: () => staticData,
		helpers: {
			httpRequestWithAuthentication: async () => Promise.reject({ statusCode: 404 }),
		},
	});
	assert.equal(deleted, true);
	assert.deepEqual(staticData, {});
});

test('the trigger offers the photo-mockup event names and pins its endpoint to them', async () => {
	const { SudoMockTrigger } = require('../dist/nodes/SudoMock/SudoMockTrigger.node.js');
	const trigger = new SudoMockTrigger();
	const currentEvents = [
		'photo_mockup.ready',
		'photo_mockup.rejected',
		'photo_mockup.failed',
		'photo_mockup_render.succeeded',
		'photo_mockup_render.failed',
	];
	const offered = trigger.description.properties
		.find((property) => property.name === 'events')
		.options.map((option) => option.value);
	for (const event of currentEvents) {
		assert.ok(offered.includes(event), `trigger does not offer ${event}`);
	}

	// The endpoint the trigger registers is pinned to the current naming
	// explicitly, so what the workflow receives never depends on the server
	// default. Endpoints created before this version keep their legacy pin.
	const requests = [];
	const staticData = {};
	const created = await trigger.webhookMethods.default.create.call({
		getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/sudomock',
		getNodeParameter: (name, fallback) =>
			name === 'events' ? ['photo_mockup_render.succeeded', 'render.succeeded'] : fallback,
		getWorkflowStaticData: () => staticData,
		helpers: {
			httpRequestWithAuthentication: async (credential, options) => {
				requests.push({ credential, options });
				return { id: 'wh-1', secret: 'whsec' };
			},
		},
	});

	assert.equal(created, true);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].credential, 'sudoMockApi');
	assert.equal(requests[0].options.method, 'POST');
	assert.equal(requests[0].options.url, 'https://api.sudomock.com/api/v1/webhook-endpoints');
	assert.deepEqual(requests[0].options.body, {
		url: 'https://n8n.example.com/webhook/sudomock',
		description: 'Workflow trigger',
		event_types: ['photo_mockup_render.succeeded', 'render.succeeded'],
		event_naming: 'current',
	});
	assert.deepEqual(staticData, { webhookId: 'wh-1', webhookSecret: 'whsec' });
});

test('the published package carries the build and nothing else', () => {
	const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
	assert.deepEqual(manifest.files, ['dist'], 'package.json "files" must publish dist only');
	const npmignore = fs.readFileSync(path.join(__dirname, '..', '.npmignore'), 'utf8');
	assert.ok(/^test\/$/m.test(npmignore), '.npmignore must exclude the suite as well');
});

test('the built node carries only the allowed API URL shapes', () => {
	const source = fs.readFileSync(NODE_DIST_PATH, 'utf8');

	// Each URL is read whole, inside its own string delimiter, so a template
	// literal that carries a `${...}` expression is not cut in half.
	const urls = [
		...new Set(
			["'", '"', '`'].flatMap((quote) => [
				...source.matchAll(
					new RegExp(`${quote}(https://api\\.sudomock\\.com/api/v1[^${quote}]*)${quote}`, 'g'),
				),
			].map((match) => match[1])),
		),
	];
	assert.ok(urls.length > 0, 'expected the node to build API URLs');
	for (const url of urls) {
		assert.ok(ALLOWED_API_URL_SHAPES.has(url), `unexpected API URL in the built node: ${url}`);
	}
	// Both families and the webhook family must actually be reached, so a node
	// that stopped building them cannot pass by building nothing.
	for (const base of [PHOTO_MOCKUP_BASE, PSD_MOCKUP_BASE, WEBHOOK_BASE]) {
		assert.ok(
			urls.some((url) => url.startsWith(base)),
			`expected the node to build ${base} URLs`,
		);
	}
});

test('the POD demo is runnable and follows the n8n template gates', () => {
	const workflow = JSON.parse(
		fs.readFileSync(path.join(__dirname, '..', 'demos', 'pod-product-creator-workflow.json')),
	);
	const byName = new Map(workflow.nodes.map((node) => [node.name, node]));

	assert.equal(byName.size, workflow.nodes.length, 'node names must be unique');
	assert.equal(new Set(workflow.nodes.map((node) => node.id)).size, workflow.nodes.length);
	assert.equal(workflow.meta, undefined, 'template exports must not retain an instance id');
	assert.equal(workflow.versionId, undefined, 'template exports must not retain a workflow id');
	assert.ok(!workflow.nodes.some((node) => node.credentials), 'credentials must not ship');

	const guide = byName.get('Workflow guide').parameters.content;
	assert.match(guide, /Self-hosted n8n only/);
	assert.match(guide, /Anyone with the link/);
	assert.match(guide, /Workflow Settings/);

	assert.deepEqual(
		workflow.connections['Workflow Settings'].main[0].map(({ node }) => node).sort(),
		['List SudoMock templates', 'List design files'],
	);
	assert.equal(byName.get('List SudoMock templates').parameters.returnAll, true);
	const driveSearch = byName.get('List design files').parameters;
	assert.equal(driveSearch.resource, 'fileFolder');
	assert.equal(driveSearch.operation, 'search');
	assert.equal(driveSearch.filter.whatToSearch, 'files');
	assert.equal(driveSearch.filter.folderId.value, '={{ $json.designFolderId }}');
	assert.equal(byName.get('Create design and template pairs').parameters.combineBy, 'combineAll');
	assert.equal(byName.get('Render product mockup').continueOnFail, true);
	assert.equal(byName.get('Convert results to CSV').parameters.operation, 'csv');

	const designCode = byName.get('Prepare public design URLs').parameters.jsCode;
	assert.match(designCode, /drive\.google\.com\/uc\?export=download&id=/);
	assert.ok(!designCode.includes('webViewLink'));
	assert.match(byName.get('Email batch summary').parameters.subject, /Prepare CSV rows/);

	for (const node of workflow.nodes.filter((candidate) => candidate.type === 'n8n-nodes-base.code')) {
		assert.doesNotThrow(() => new Function(node.parameters.jsCode), `${node.name} has invalid JS`);
	}
	for (const outputs of Object.values(workflow.connections)) {
		for (const output of outputs.main) {
			for (const edge of output) assert.ok(byName.has(edge.node), `missing target ${edge.node}`);
		}
	}
});

// Seam check is free and answers at once; seam fix is a 60-credit job. Both
// take the public API's image source (url or base64) and crop_aspect, and a
// crop aspect left unset is not sent.
test('Check Seams and Fix Seams send the public seam API body', async (t) => {
	const cases = [
		{
			operation: 'checkSeams',
			parameters: { seamSourceUrl: 'https://cdn.example.com/tile.png' },
			expected: {
				method: 'POST',
				url: `${API_BASE}/check-seams`,
				body: { url: 'https://cdn.example.com/tile.png' },
				json: true,
			},
		},
		{
			operation: 'checkSeams',
			parameters: {
				seamSourceMode: 'base64',
				seamSourceBase64: 'aW1hZ2U=',
				seamOptions: { cropAspect: 1.5 },
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/check-seams`,
				body: { base64: 'aW1hZ2U=', crop_aspect: 1.5 },
				json: true,
			},
		},
		{
			operation: 'fixSeams',
			parameters: {
				seamSourceUrl: 'https://cdn.example.com/tile.png',
				seamOptions: { cropAspect: 0.75 },
				seamFixIdempotencyKey: ' tile-42 ',
			},
			expected: {
				method: 'POST',
				url: `${API_BASE}/fix-seams`,
				body: { url: 'https://cdn.example.com/tile.png', crop_aspect: 0.75 },
				json: true,
				headers: { 'Idempotency-Key': 'tile-42' },
			},
		},
	];
	for (const testCase of cases) {
		await t.test(`${testCase.operation} ${JSON.stringify(testCase.parameters)}`, async () => {
			const { calls, output, response } = await runOperation(testCase);
			assert.equal(calls.length, 1);
			assert.deepEqual(calls[0], { credential: 'sudoMockApi', options: testCase.expected });
			assert.deepEqual(output[0][0].json, response);
		});
	}
});

test('Fix Seams with Wait for Result polls the job and returns the fixed tile', async () => {
	const jobId = '7a7a7a7a-7a7a-7a7a-7a7a-7a7a7a7a7a7a';
	const finished = {
		job_id: jobId,
		kind: 'seam_fix',
		status: 'succeeded',
		result_url: 'https://cdn.sudomock.com/seam-fixed/v1/u/u1/abc-result.png',
		alternative_url: null,
		result_status: 'seamless',
		changes: 'edges',
		stage: 'finishing',
		credits_charged: 60,
	};
	const calls = [];
	const parameters = {
		operation: 'fixSeams',
		seamSourceUrl: 'https://cdn.example.com/tile.png',
		seamFixWaitForResult: true,
		seamFixPollTimeout: 60,
	};
	const context = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _index, fallback) =>
			Object.prototype.hasOwnProperty.call(parameters, name) ? parameters[name] : fallback,
		helpers: {
			httpRequestWithAuthentication: async (credential, options) => {
				calls.push(options);
				return options.method === 'POST'
					? { job_id: jobId, kind: 'seam_fix', status: 'queued', status_url: `/api/v1/jobs/${jobId}` }
					: finished;
			},
		},
		continueOnFail: () => false,
		getNode: () => ({}),
	};

	const output = await new SudoMock().execute.call(context);

	assert.deepEqual(
		calls.map((options) => `${options.method} ${options.url}`),
		[`POST ${API_BASE}/fix-seams`, `GET ${API_BASE}/jobs/${jobId}`],
	);
	assert.deepEqual(output[0][0].json, { ...finished, resultUrl: finished.result_url });
});

// Without a user key every fix still carries one, so "Retry On Fail" (which runs
// execute() again in the same execution) returns the same job instead of
// charging again. Another execution, or another tile at the same item index, as
// in a loop, must not reuse it: the API answers 409 to a key reused for a
// different request.
test('Fix Seams sends an Idempotency-Key that a retry of the same execution keeps', async () => {
	async function fixKey(executionId, url, getExecutionId = () => executionId) {
		const keys = [];
		const context = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name, _index, fallback) =>
				({ operation: 'fixSeams', seamSourceUrl: url })[name] ?? fallback,
			getExecutionId,
			helpers: {
				httpRequestWithAuthentication: async (_credential, options) => {
					keys.push(options.headers['Idempotency-Key']);
					return { job_id: 'j', kind: 'seam_fix', status: 'queued' };
				},
			},
			continueOnFail: () => false,
			getNode: () => ({ id: 'node-1' }),
		};
		await new SudoMock().execute.call(context);
		return keys[0];
	}
	const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	const first = await fixKey('101', 'https://cdn.example.com/tile.png');
	assert.match(first, uuid);
	assert.equal(await fixKey('101', 'https://cdn.example.com/tile.png'), first);
	assert.notEqual(await fixKey('102', 'https://cdn.example.com/tile.png'), first);
	assert.notEqual(await fixKey('101', 'https://cdn.example.com/other.png'), first);
	assert.match(await fixKey(undefined, 'https://cdn.example.com/tile.png', undefined), uuid);
});
