import {
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	NodeConnectionTypes,
	NodeApiError,
	NodeOperationError,
	IDataObject,
	IDisplayOptions,
	IHttpRequestOptions,
	JsonObject,
	sleep,
} from 'n8n-workflow';

import { createHash, randomUUID } from 'node:crypto';

import { WEBHOOK_EVENT_NAMING_OPTIONS, WEBHOOK_EVENT_OPTIONS } from './webhooks';
import { resourceProperties } from './resources';

const TERMINAL_JOB_STATUSES = ['succeeded', 'failed', 'cancelled'];

interface TwoDPrintAreaPoints {
	point1X: number;
	point1Y: number;
	point2X: number;
	point2Y: number;
	point3X: number;
	point3Y: number;
	point4X: number;
	point4Y: number;
	printAreaId?: string;
}

interface TwoDRenderTarget {
	// 'fullSurface' is the value workflows saved before 2026-08-19 carry. It is
	// accepted on read and never written again; dropping it would send those
	// workflows down the print-area branch and render the wrong target in
	// silence, which is worse than any name.
	targetType?: 'savedPrintArea' | 'surface' | 'fullSurface';
	uuid?: string;
	surfaceUuid?: string;
	artworkSource: string;
	artworkUrl?: string;
	base64?: string;
	removeBackground?: boolean;
	color?: string;
	adjustments?: IDataObject;
	placement?: IDataObject;
	surfacePlacement?: IDataObject;
}

function format2DPrintAreas(printAreas: TwoDPrintAreaPoints[], keepIds = false) {
	return printAreas.map((area) => ({
		points: [
			[area.point1X, area.point1Y],
			[area.point2X, area.point2Y],
			[area.point3X, area.point3Y],
			[area.point4X, area.point4Y],
		],
		// Only Set Print Areas keeps an id: a mockup being created has no area to keep.
		...(keepIds && area.printAreaId ? { print_area_id: area.printAreaId } : {}),
	}));
}

interface AssetPlacementOptions {
	sizeWidth?: number;
	sizeHeight?: number;
	positionTop?: number | null;
	positionLeft?: number | null;
	tile?: boolean;
	tileSpacing?: number;
}

// The size, position and tile fields of a smart object asset. PSD Mockup: Render
// and Render Video both offer them, so the two show the same names and descriptions.
const ASSET_PLACEMENT_FIELDS: Record<keyof AssetPlacementOptions, INodeProperties> = {
	sizeHeight: {
		displayName: 'Custom Height',
		name: 'sizeHeight',
		type: 'number',
		typeOptions: {
			minValue: 1,
		},
		default: 0,
		description: 'Custom asset height override in pixels. 0 = use smart object bounds.',
	},
	sizeWidth: {
		displayName: 'Custom Width',
		name: 'sizeWidth',
		type: 'number',
		typeOptions: {
			minValue: 1,
		},
		default: 0,
		description: 'Custom asset width override in pixels. 0 = use smart object bounds.',
	},
	positionLeft: {
		displayName: 'Position Left',
		name: 'positionLeft',
		type: 'number',
		default: null,
		description:
			'Custom position left offset in pixels. Leave empty for the default placement; 0 is the left edge.',
	},
	positionTop: {
		displayName: 'Position Top',
		name: 'positionTop',
		type: 'number',
		default: null,
		description:
			'Custom position top offset in pixels. Leave empty for the default placement; 0 is the top edge.',
	},
	tile: {
		displayName: 'Tile',
		name: 'tile',
		type: 'boolean',
		default: false,
		description:
			'Whether to repeat the artwork as a pattern across the whole smart object. Custom Width and Custom Height are one tile, Fit Mode places the artwork inside each tile, and Position Top and Position Left set where the grid starts. Requires Custom Width or Custom Height.',
	},
	tileSpacing: {
		displayName: 'Tile Spacing',
		name: 'tileSpacing',
		type: 'number',
		typeOptions: {
			minValue: 0,
			maxValue: 100,
		},
		default: 0,
		description:
			'Gap between tiles as a percentage of the tile size, 0 to 100. The horizontal gap is that percent of the tile width, the vertical gap that percent of the tile height. Used only when Tile is on.',
	},
};

// Puts the size, position and tile fields on a smart object asset. A field left
// empty is not sent.
function addAssetPlacement(asset: Record<string, unknown>, opts: AssetPlacementOptions) {
	// Custom size override
	const size: Record<string, number> = {};
	if (opts.sizeWidth !== undefined && opts.sizeWidth > 0) {
		size.width = opts.sizeWidth;
	}
	if (opts.sizeHeight !== undefined && opts.sizeHeight > 0) {
		size.height = opts.sizeHeight;
	}
	if (Object.keys(size).length > 0) {
		asset.size = size;
	}

	// Custom position override (top/left, DynamicMockups compatible).
	// An empty field holds null and is not sent, so the default
	// placement stays. 0 is sent: it puts the artwork against that edge.
	const position: Record<string, number> = {};
	if (opts.positionTop !== undefined && opts.positionTop !== null) {
		position.top = opts.positionTop;
	}
	if (opts.positionLeft !== undefined && opts.positionLeft !== null) {
		position.left = opts.positionLeft;
	}
	if (Object.keys(position).length > 0) {
		asset.position = position;
	}

	// Repeat the artwork as a pattern; asset.size is one tile
	if (opts.tile) {
		asset.tile = true;
	}

	// Gap between tiles, as a percent of the tile size
	if (opts.tileSpacing !== undefined && opts.tileSpacing !== 0) {
		asset.tile_spacing = opts.tileSpacing;
	}
}

// Optional fields that node version 3 keeps in a collection. Versions 1 and 2
// show the same fields at the top level, where workflows saved with those
// versions hold their values. One definition serves both places.
const OPTIONAL_FIELDS = {
	twoDName: {
		displayName: 'Name',
		name: 'twoDName',
		type: 'string',
		default: '',
		placeholder: 'T-Shirt Front',
		description: 'Optional human-readable name for the new photo mockup',
	},
	twoDCreateIsAsync: {
		displayName: 'Run Asynchronously',
		name: 'twoDCreateIsAsync',
		type: 'boolean',
		default: false,
		description: 'Whether to queue creation and return a job_id (kind: photo_mockup_create) immediately',
	},
	twoDListLimit: {
		displayName: 'Limit',
		name: 'twoDListLimit',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 100 },
		default: 50,
		description: 'Number of photo mockups to return from 1 to 100',
	},
	twoDListOffset: {
		displayName: 'Offset',
		name: 'twoDListOffset',
		type: 'number',
		typeOptions: { minValue: 0 },
		default: 0,
		description: 'Number of photo mockups to skip',
	},
	twoDListCustomizableOnly: {
		displayName: 'Customizable Only',
		name: 'twoDListCustomizableOnly',
		type: 'boolean',
		default: false,
		description: 'Whether to return only mockups ready for shopper customization',
	},
	twoDRenderIsAsync: {
		displayName: 'Run Asynchronously',
		name: 'twoDRenderIsAsync',
		type: 'boolean',
		default: false,
		description:
			'Whether to queue the render and return a job_id (kind: photo_mockup_render) immediately',
	},
	psdName: {
		displayName: 'Template Name',
		name: 'psdName',
		type: 'string',
		default: '',
		placeholder: 'T-Shirt Mockup Front',
		description: 'Human-readable name for the template. Auto-generated from filename if empty.',
	},
	uploadIsAsync: {
		displayName: 'Run Asynchronously',
		name: 'uploadIsAsync',
		type: 'boolean',
		default: false,
		description:
			'Whether to queue the upload in the background. Returns a job_id (kind: upload) immediately instead of the inline result. Track it with the Get Job operation; result_url carries the new mockup_uuid on success.',
	},
	isAsync: {
		displayName: 'Run Asynchronously',
		name: 'isAsync',
		type: 'boolean',
		default: false,
		description:
			'Whether to process the render in the background. Returns a job_id (kind: render) immediately instead of the inline result. Track it with the Get Job operation.',
	},
	videoWebhookUrl: {
		displayName: 'Webhook URL',
		name: 'videoWebhookUrl',
		type: 'string',
		default: '',
		placeholder: 'https://your-app.com/webhooks/sudomock',
		description:
			'Optional one-off HTTPS URL to notify when this video job finishes. Independent of any saved webhook endpoints.',
	},
	videoWaitForCompletion: {
		displayName: 'Wait for Completion',
		name: 'videoWaitForCompletion',
		type: 'boolean',
		default: false,
		description:
			'Whether to poll the job until it finishes and return the result, instead of returning the queued job immediately',
	},
	videoPollTimeout: {
		displayName: 'Poll Timeout (Seconds)',
		name: 'videoPollTimeout',
		type: 'number',
		typeOptions: {
			minValue: 5,
		},
		default: 300,
		description: 'Maximum time to wait for the video job to finish',
	},
	jobWaitForCompletion: {
		displayName: 'Wait for Completion',
		name: 'jobWaitForCompletion',
		type: 'boolean',
		default: false,
		description:
			'Whether to poll the job until it reaches a terminal status (succeeded, failed, or cancelled) instead of returning the current state once',
	},
	jobPollTimeout: {
		displayName: 'Poll Timeout (Seconds)',
		name: 'jobPollTimeout',
		type: 'number',
		typeOptions: {
			minValue: 5,
		},
		default: 300,
		description: 'Maximum time to wait for the job to finish',
	},
	seamFixIdempotencyKey: {
		displayName: 'Idempotency Key',
		name: 'seamFixIdempotencyKey',
		type: 'string',
		default: '',
		placeholder: 'tile-42',
		description:
			'Optional key for this fix, up to 255 characters. A retry with the same key returns the same job and is not charged again. Leave it empty and each execution gets its own key, kept when the node retries.',
	},
	seamFixWaitForResult: {
		displayName: 'Wait for Result',
		name: 'seamFixWaitForResult',
		type: 'boolean',
		default: false,
		description:
			'Whether to poll the fix until it finishes and return the fixed tile, instead of returning the queued job immediately',
	},
	seamFixPollTimeout: {
		displayName: 'Poll Timeout (Seconds)',
		name: 'seamFixPollTimeout',
		type: 'number',
		typeOptions: { minValue: 5 },
		default: 300,
		description: 'Maximum time to wait for the fix to finish',
	},
	webhookDescription: {
		displayName: 'Description',
		name: 'webhookDescription',
		type: 'string',
		default: '',
		description: 'Optional human-readable label for this endpoint',
	},
	webhookEvents: {
		displayName: 'Events',
		name: 'webhookEvents',
		type: 'multiOptions',
		options: WEBHOOK_EVENT_OPTIONS,
		default: [],
		description:
			'Events this endpoint receives. Leave empty to subscribe to all events, including ones added in the future.',
	},
} satisfies Record<string, INodeProperties>;

type OptionalField = keyof typeof OPTIONAL_FIELDS;

/**
 * A field as node versions 1 and 2 show it: at the top level, under the
 * conditions it always had. Version 3 shows it inside a collection instead.
 */
function legacyTopLevel(field: INodeProperties, show: IDisplayOptions['show']): INodeProperties {
	return { ...field, displayOptions: { show: { ...show, '@version': [1, 2] } } };
}

/** Node version 3 keeps optional fields in collections. */
function hasOptionCollections(this: IExecuteFunctions): boolean {
	return (this.getNode().typeVersion ?? 1) >= 3;
}

/**
 * Reads an optional field. Versions 1 and 2 read it from the top level exactly
 * as before. Version 3 reads it from its collection, and a field not added to
 * the collection reads as its default, the value an untouched top-level field
 * had, so both send the same request.
 */
function getOptionalField(
	this: IExecuteFunctions,
	collection: string,
	name: OptionalField,
	itemIndex: number,
	legacyFallback?: unknown,
): unknown {
	if (hasOptionCollections.call(this)) {
		return this.getNodeParameter(`${collection}.${name}`, itemIndex, OPTIONAL_FIELDS[name].default);
	}
	return this.getNodeParameter(name, itemIndex, legacyFallback);
}

interface TextLayerRow {
	uuid: string;
	text?: string;
	segments?: { items?: Array<{ index: number; text: string }> };
	textOptions?: {
		color?: string;
		fit?: string;
		font?: string;
		fontSize?: number;
		strokeColors?: { items?: Array<{ color?: string }> };
		verticalAlign?: string;
	};
}

/**
 * Builds text_layers entries from the typed rows of node version 3. Keys follow
 * the order of the API schema, and a field left empty is not sent, so a row
 * sends what the same entry written as JSON sends.
 */
function buildTextLayers(rows: TextLayerRow[]): IDataObject[] {
	return rows.map((row) => {
		const layer: IDataObject = { uuid: row.uuid };
		if (row.text) {
			layer.text = row.text;
		}
		const segments = row.segments?.items ?? [];
		if (segments.length > 0) {
			layer.segments = segments.map(({ index, text }) => ({ index, text }));
		}
		const options = row.textOptions ?? {};
		if (options.font) {
			layer.font = options.font;
		}
		if (options.fontSize) {
			layer.font_size = options.fontSize;
		}
		if (options.color) {
			layer.color = options.color;
		}
		// One color recolors the front outline and is sent as one hex value. More
		// are a front to back stack, where an empty color keeps that outline.
		const strokeColors = (options.strokeColors?.items ?? []).map((item) => item.color || null);
		if (strokeColors.length === 1 && strokeColors[0]) {
			layer.stroke_color = strokeColors[0];
		} else if (strokeColors.length > 1) {
			layer.stroke_color = strokeColors;
		}
		if (options.fit) {
			layer.fit = options.fit;
		}
		if (options.verticalAlign) {
			layer.vertical_align = options.verticalAlign;
		}
		return layer;
	});
}

function parseJsonArray(this: IExecuteFunctions, value: unknown, name: string): unknown[] {
	const parsed = typeof value === 'string' ? JSON.parse(value) : value;
	if (!Array.isArray(parsed)) {
		throw new NodeOperationError(this.getNode(), `${name} must be a JSON array`);
	}
	return parsed;
}

/**
 * Idempotency-Key for a paid seam fix when the user gives none. "Retry On Fail"
 * runs execute() again within the same execution, so a random key would charge
 * every retry. The key is derived from the execution, node, item and request
 * body instead: a retry sends the same key, while another execution or another
 * tile (a loop runs the node again with new items) gets its own.
 */
function seamFixIdempotencyKey(
	this: IExecuteFunctions,
	itemIndex: number,
	body: IDataObject,
): string {
	const executionId = this.getExecutionId?.();
	if (!executionId) return randomUUID();
	const hex = createHash('sha256')
		.update(JSON.stringify([executionId, this.getNode().id, itemIndex, body]))
		.digest('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Poll GET /api/v1/jobs/{job_id} until the job reaches a terminal status
 * (succeeded, failed, cancelled) or the timeout elapses. Uses a capped backoff.
 */
async function pollJob(
	this: IExecuteFunctions,
	jobId: string,
	timeoutSeconds: number,
): Promise<IDataObject> {
	const deadline = Date.now() + timeoutSeconds * 1000;
	let delayMs = 1500;

	while (true) {
		const job = (await this.helpers.httpRequestWithAuthentication.call(this, 'sudoMockApi', {
			method: 'GET',
			url: `https://api.sudomock.com/api/v1/jobs/${jobId}`,
			json: true,
		})) as IDataObject;

		if (typeof job.status === 'string' && TERMINAL_JOB_STATUSES.includes(job.status)) {
			return job;
		}

		if (Date.now() + delayMs >= deadline) {
			throw new NodeOperationError(
				this.getNode(),
				`Timed out after ${timeoutSeconds}s waiting for job ${jobId} (last status: ${job.status ?? 'unknown'})`,
			);
		}

		await sleep(delayMs);
		delayMs = Math.min(delayMs * 1.5, 8000);
	}
}

export class SudoMock implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SudoMock',
		name: 'sudoMock',
		icon: { light: 'file:sudomock.svg', dark: 'file:sudomock.dark.svg' },
		group: ['transform'],
		version: [1, 2, 3],
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Generate PSD mockups, photo mockups and product videos for Print-on-Demand automation. Upload PSDs, turn product photos into mockups, render with your designs, render videos, run renders asynchronously, track jobs, and manage webhooks.',
		defaults: {
			name: 'SudoMock',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'sudoMockApi',
				required: true,
			},
		],
		usableAsTool: true,
		properties: [
			// ============================================
			// RESOURCE AND OPERATION SELECTORS
			// ============================================
			...resourceProperties({
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Artwork: Delete Stored Files',
						value: 'deleteArtworks',
						description: 'Delete stored order artwork by URL or mockup UUID',
						action: 'Delete stored artwork',
					},
					{
						name: 'Check Seams',
						value: 'checkSeams',
						description:
							'Check whether copies of a pattern tile meet without a visible line when it repeats, and where a line appears. Seam check: free.',
						action: 'Check a pattern tile for seams',
					},
					{
						name: 'Fix Seams',
						value: 'fixSeams',
						description:
							'Make a pattern tile repeat without a visible line, keeping its size. Seam fix: 60 credits, refunded if the fix fails; seam check: free.',
						action: 'Fix the seams of a pattern tile',
					},
					{
						name: 'Font: Delete Custom Font',
						value: 'deleteFont',
						description: 'Delete one of your uploaded fonts',
						action: 'Delete a custom font',
					},
					{
						name: 'Font: Get Font',
						value: 'getFont',
						description: 'Get one available font by UUID',
						action: 'Get a font',
					},
					{
						name: 'Font: List Fonts',
						value: 'listFonts',
						description: 'List system fonts and your uploaded fonts',
						action: 'List fonts',
					},
					{
						name: 'Font: Upload From URL',
						value: 'uploadFont',
						description: 'Upload a custom TTF or OTF font from a public URL',
						action: 'Upload a custom font',
					},
					{
						name: 'Get Account Info',
						value: 'getAccountInfo',
						description: 'Get account details, subscription, and usage statistics',
						action: 'Get account information',
					},
					{
						name: 'Get Job',
						value: 'getJob',
						description:
							'Poll an async job by its job_id (GET /jobs/{job_id}) to get its status and result',
						action: 'Get a job',
					},
					{
						name: 'List Jobs',
						value: 'listJobs',
						description: 'List your async render, upload, and video jobs',
						action: 'List jobs',
					},
					{
						name: 'Photo Mockup: Create',
						value: 'create2DMockup',
						description: 'Create a photo mockup now or queue it for background processing',
						action: 'Create a photo mockup',
					},
					{
						name: 'Photo Mockup: Delete',
						value: 'delete2DMockup',
						description: 'Delete a photo mockup',
						action: 'Delete a photo mockup',
					},
					{
						name: 'Photo Mockup: Get',
						value: 'get2DMockup',
						description: 'Get the status and addressable render targets of a photo mockup',
						action: 'Get a photo mockup',
					},
					{
						name: 'Photo Mockup: List',
						value: 'list2DMockups',
						description: 'List your photo mockups',
						action: 'List photo mockups',
					},
					{
						name: 'Photo Mockup: Render',
						value: 'render2DMockup',
						description: 'Render artwork on a photo mockup for 5 credits',
						action: 'Render a photo mockup',
					},
					{
						name: 'Photo Mockup: Set Print Areas',
						value: 'set2DPrintAreas',
						description: 'Replace or clear the saved print area quads for a photo mockup',
						action: 'Set photo mockup print areas',
					},
					{
						name: 'PSD Mockup: Delete',
						value: 'deleteMockup',
						description: 'Delete a specific PSD mockup template',
						action: 'Delete a PSD mockup',
					},
					{
						name: 'PSD Mockup: Get',
						value: 'getMockup',
						description: 'Get details of a specific PSD mockup template',
						action: 'Get PSD mockup details',
					},
					{
						name: 'PSD Mockup: Get Layers',
						value: 'getMockupLayers',
						description:
							'List every layer of a PSD mockup with the UUIDs Hidden Layers takes, including the layers inside its smart objects',
						action: 'Get PSD mockup layers',
					},
					{
						name: 'PSD Mockup: List',
						value: 'listMockups',
						description: 'List all your uploaded PSD mockup templates',
						action: 'List PSD mockups',
					},
					{
						name: 'PSD Mockup: Render',
						value: 'render',
						description: 'Render a PSD mockup with your design',
						action: 'Render a PSD mockup',
					},
					{
						name: 'PSD Mockup: Update',
						value: 'updateMockup',
						description: 'Update PSD mockup template name',
						action: 'Update PSD mockup name',
					},
					{
						name: 'PSD Mockup: Upload',
						value: 'uploadPsd',
						description: 'Upload a PSD template from URL',
						action: 'Upload a PSD template',
					},
					{
						name: 'Remove Background',
						value: 'removeBackground',
						description:
							'Remove the background from an image and get a transparent-PNG cutout at a public URL that stays available for 7 days. Costs 5 credits; auto-refunded on failure.',
						action: 'Remove an image background',
					},
					{
						name: 'Render Video',
						value: 'renderVideo',
						description: 'Turn a mockup into a short product video (always async)',
						action: 'Render a video',
					},
					{
						name: 'Webhook: Create Endpoint',
						value: 'webhookCreate',
						description: 'Create a webhook endpoint',
						action: 'Create a webhook endpoint',
					},
					{
						name: 'Webhook: Delete Endpoint',
						value: 'webhookDelete',
						description: 'Delete a webhook endpoint',
						action: 'Delete a webhook endpoint',
					},
					{
						name: 'Webhook: Events Feed',
						value: 'webhookEventsFeed',
						description: 'Recent deliveries across all of your webhook endpoints',
						action: 'Get the webhook events feed',
					},
					{
						name: 'Webhook: Get Endpoint',
						value: 'webhookGet',
						description: 'Get a single webhook endpoint',
						action: 'Get a webhook endpoint',
					},
					{
						name: 'Webhook: List Deliveries',
						value: 'webhookListDeliveries',
						description: 'List delivery attempts for a webhook endpoint',
						action: 'List webhook deliveries',
					},
					{
						name: 'Webhook: List Endpoints',
						value: 'webhookList',
						description: 'List your webhook endpoints',
						action: 'List webhook endpoints',
					},
					{
						name: 'Webhook: Replay Delivery',
						value: 'webhookReplayDelivery',
						description: 'Replay a single webhook delivery',
						action: 'Replay a webhook delivery',
					},
					{
						name: 'Webhook: Replay Failed Deliveries',
						value: 'webhookReplayFailed',
						description: 'Replay all failed or dead deliveries for an endpoint',
						action: 'Replay failed webhook deliveries',
					},
					{
						name: 'Webhook: Rotate Secret',
						value: 'webhookRotateSecret',
						description: 'Rotate the signing secret of a webhook endpoint',
						action: 'Rotate a webhook secret',
					},
					{
						name: 'Webhook: Send Test',
						value: 'webhookTest',
						description: 'Send a test event to a webhook endpoint',
						action: 'Send a webhook test',
					},
					{
						name: 'Webhook: Update Endpoint',
						value: 'webhookUpdate',
						description: 'Update a webhook endpoint',
						action: 'Update a webhook endpoint',
					},
				],
				default: 'render',
			}),

			// ============================================
			// PHOTO MOCKUP PARAMETERS
			// ============================================
			{
				displayName: 'Source Type',
				name: 'twoDSourceMode',
				type: 'options',
				required: true,
				displayOptions: {
					show: {
						operation: ['create2DMockup'],
					},
				},
				options: [
					{
						name: 'Image URL',
						value: 'url',
						description: 'Public image URL for the new photo mockup',
					},
					{
						name: 'Base64 Image',
						value: 'base64',
						description: 'Base64 image data for the new photo mockup',
					},
				],
				default: 'url',
				description: 'Image source for the new photo mockup',
			},
			{
				displayName: 'Source URL',
				name: 'twoDSourceUrl',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['create2DMockup'],
						twoDSourceMode: ['url'],
					},
				},
				default: '',
				placeholder: 'https://cdn.example.com/product.png',
				description: 'Public image URL for the new photo mockup',
			},
			{
				displayName: 'Source Base64',
				name: 'twoDSourceBase64',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['create2DMockup'],
						twoDSourceMode: ['base64'],
					},
				},
				default: '',
				description: 'Base64 image data for the new photo mockup',
			},
			legacyTopLevel(OPTIONAL_FIELDS.twoDName, { operation: ['create2DMockup'] }),
			legacyTopLevel(OPTIONAL_FIELDS.twoDCreateIsAsync, { operation: ['create2DMockup'] }),
			legacyTopLevel(OPTIONAL_FIELDS.twoDListLimit, { operation: ['list2DMockups'] }),
			legacyTopLevel(OPTIONAL_FIELDS.twoDListOffset, { operation: ['list2DMockups'] }),
			legacyTopLevel(OPTIONAL_FIELDS.twoDListCustomizableOnly, { operation: ['list2DMockups'] }),
			{
				displayName: 'Additional Options',
				name: 'twoDListOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['list2DMockups'] } },
				default: {},
				options: [
					OPTIONAL_FIELDS.twoDListCustomizableOnly,
					OPTIONAL_FIELDS.twoDListLimit,
					OPTIONAL_FIELDS.twoDListOffset,
				],
			},
			{
				displayName: 'Mockup UUID',
				name: 'twoDMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['get2DMockup', 'set2DPrintAreas', 'render2DMockup', 'delete2DMockup'],
					},
				},
				default: '',
				placeholder: 'c315f78f-d2c7-4541-b240-a9372842de94',
				description: 'UUID of the photo mockup to get, set print areas for, render, or delete',
			},
			{
				displayName: 'Print Areas',
				name: 'twoDSetPrintAreas',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				displayOptions: {
					show: {
						operation: ['create2DMockup', 'set2DPrintAreas'],
					},
				},
				default: {},
				placeholder: 'Add Print Area',
				description:
					'Optional during creation. Set Print Areas may send an empty list; the API decides whether the mockup can remain renderable without saved areas. On Set Print Areas, an area with a Print Area ID keeps that ID.',
				options: [
					{
						name: 'items',
						displayName: 'Print Area',
						values: [
							{
								displayName: 'Point 1 X',
								name: 'point1X',
								type: 'number',
								required: true,
								default: 0,
								description: 'X coordinate of point 1',
							},
							{
								displayName: 'Point 1 Y',
								name: 'point1Y',
								type: 'number',
								required: true,
								default: 0,
								description: 'Y coordinate of point 1',
							},
							{
								displayName: 'Point 2 X',
								name: 'point2X',
								type: 'number',
								required: true,
								default: 0,
								description: 'X coordinate of point 2',
							},
							{
								displayName: 'Point 2 Y',
								name: 'point2Y',
								type: 'number',
								required: true,
								default: 0,
								description: 'Y coordinate of point 2',
							},
							{
								displayName: 'Point 3 X',
								name: 'point3X',
								type: 'number',
								required: true,
								default: 0,
								description: 'X coordinate of point 3',
							},
							{
								displayName: 'Point 3 Y',
								name: 'point3Y',
								type: 'number',
								required: true,
								default: 0,
								description: 'Y coordinate of point 3',
							},
							{
								displayName: 'Point 4 X',
								name: 'point4X',
								type: 'number',
								required: true,
								default: 0,
								description: 'X coordinate of point 4',
							},
							{
								displayName: 'Point 4 Y',
								name: 'point4Y',
								type: 'number',
								required: true,
								default: 0,
								description: 'Y coordinate of point 4',
							},
							{
								displayName: 'Print Area ID',
								name: 'printAreaId',
								type: 'string',
								displayOptions: {
									show: {
										'/operation': ['set2DPrintAreas'],
									},
								},
								default: '',
								placeholder: '19be48d4-c810-4420-86e3-7ec2a4d85571',
								description:
									'ID of an existing print area of this mockup to keep its ID. Leave it out for a new area.',
							},
						],
					},
				],
			},
			{
				displayName: 'Additional Options',
				name: 'twoDCreateOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['create2DMockup'] } },
				default: {},
				options: [OPTIONAL_FIELDS.twoDName, OPTIONAL_FIELDS.twoDCreateIsAsync],
			},
			{
				displayName: 'Render Targets',
				name: 'twoDRenderPrintAreas',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				required: true,
				displayOptions: {
					show: {
						operation: ['render2DMockup'],
					},
				},
				default: {},
				placeholder: 'Add Render Target',
				description:
					'Artwork and options for each target. Each target names exactly one address: a saved print area UUID, or a surface UUID.',
				options: [
					{
						name: 'items',
						displayName: 'Render Target',
						values: [
							{
								displayName: 'Adjustments',
								name: 'adjustments',
								type: 'collection',
								placeholder: 'Add Adjustment',
								default: {},
								description: 'Artwork appearance settings for this print area',
								options: [
									{
										displayName: 'Blend Mode',
										name: 'blend_mode',
										type: 'options',
										options: [
											{ name: 'Multiply', value: 'multiply' },
											{ name: 'Normal', value: 'normal' },
										],
										default: 'multiply',
										description: 'Artwork blend mode for the product surface',
									},
									{
										displayName: 'Blur',
										name: 'blur',
										type: 'number',
										typeOptions: { minValue: 0, maxValue: 100 },
										default: 0,
										description: 'Softens the artwork, 0 for sharp to 100 for the strongest blur',
									},
									{
										displayName: 'Brightness',
										name: 'brightness',
										type: 'number',
										typeOptions: { minValue: -150, maxValue: 150 },
										default: 0,
										description: 'Brightness adjustment from -150 to 150',
									},
									{
										displayName: 'Contrast',
										name: 'contrast',
										type: 'number',
										typeOptions: { minValue: -100, maxValue: 100 },
										default: 0,
										description: 'Contrast adjustment from -100 to 100',
									},
									{
										displayName: 'Opacity',
										name: 'opacity',
										type: 'number',
										typeOptions: { minValue: 0, maxValue: 100 },
										default: 100,
										description: 'Artwork opacity from 0 to 100',
									},
									{
										displayName: 'Saturation',
										name: 'saturation',
										type: 'number',
										typeOptions: { minValue: -100, maxValue: 100 },
										default: 0,
										description: 'Saturation adjustment from -100 to 100',
									},
									{
										displayName: 'Vibrance',
										name: 'vibrance',
										type: 'number',
										typeOptions: { minValue: -100, maxValue: 100 },
										default: 0,
										description: 'Vibrance adjustment from -100 to 100',
									},
								],
							},
							{
								displayName: 'Artwork Type',
								name: 'artworkSource',
								type: 'options',
								options: [
									{
										name: 'Artwork URL',
										value: 'url',
										description: 'Public artwork URL for this print area',
									},
									{
										name: 'Base64 Artwork',
										value: 'base64',
										description: 'Base64 artwork data for this print area',
									},
								],
								default: 'url',
								description: 'Artwork source for this print area',
							},
							{
								displayName: 'Artwork URL',
								name: 'artworkUrl',
								type: 'string',
								required: true,
								displayOptions: {
									show: {
										artworkSource: ['url'],
									},
								},
								default: '',
								placeholder: 'https://cdn.example.com/design.png',
								description: 'Public artwork URL for this print area',
							},
							{
								displayName: 'Base64 Artwork',
								name: 'base64',
								type: 'string',
								required: true,
								displayOptions: {
									show: {
										artworkSource: ['base64'],
									},
								},
								default: '',
								description: 'Base64 artwork data for this print area',
							},
							{
								displayName: 'Color',
								name: 'color',
								type: 'color',
								default: '',
								placeholder: '#FF0000',
								description: 'Optional hex color fill or overlay',
							},
							{
								displayName: 'Placement',
								name: 'placement',
								type: 'collection',
								placeholder: 'Add Placement Option',
								displayOptions: {
									show: {
										targetType: ['savedPrintArea'],
									},
								},
								default: {},
								description:
									'Where the artwork sits inside the saved print area, and how it is sized. Options you do not add are not sent.',
								options: [
									{
										displayName: 'Fit',
										name: 'fit',
										type: 'options',
										options: [
											{ name: 'Fit', value: 'fit' },
											{ name: 'Crop', value: 'crop' },
											{ name: 'Fill', value: 'fill' },
										],
										default: 'fit',
										description:
											'How the artwork is sized to the whole print area. Leaving it out is the same as Fit. To place the artwork in a box of your own instead, add Width and Height and leave Fit out: sending both is rejected.',
									},
									{
										displayName: 'Height',
										name: 'height',
										type: 'number',
										typeOptions: { minValue: 1, maxValue: 30000 },
										default: 1000,
										description:
											'Artwork height in print-area pixels. Add Width alongside it. Adding only one of the two is rejected rather than silently completed, so the aspect ratio is never guessed for you. A box at the design\'s own proportions, placed without rotation, keeps them on the product: the width is the width you send, and the height follows the product\'s shape.',
									},
									{
										displayName: 'Offset X',
										name: 'offset_x',
										type: 'number',
										default: 0,
										description: 'Horizontal artwork offset in pixels',
									},
									{
										displayName: 'Offset Y',
										name: 'offset_y',
										type: 'number',
										default: 0,
										description: 'Vertical artwork offset in pixels',
									},
									{
										displayName: 'Position',
										name: 'position',
										type: 'options',
										options: [
											{ name: 'Bottom Center', value: 'bottom_center' },
											{ name: 'Bottom Left', value: 'bottom_left' },
											{ name: 'Bottom Right', value: 'bottom_right' },
											{ name: 'Center', value: 'center' },
											{ name: 'Center Left', value: 'center_left' },
											{ name: 'Center Right', value: 'center_right' },
											{ name: 'Top Center', value: 'top_center' },
											{ name: 'Top Left', value: 'top_left' },
											{ name: 'Top Right', value: 'top_right' },
										],
										default: 'center',
										description: 'Predefined artwork position in the print area',
									},
									{
										displayName: 'Rotation',
										name: 'rotation',
										type: 'number',
										default: 0,
										description: 'Artwork rotation in degrees',
									},
									{
										displayName: 'Tile',
										name: 'tile',
										type: 'boolean',
										default: false,
										description:
											'Whether to repeat the artwork as a pattern across the whole print area. Fit, or Width and Height, sizes one tile, and Position with Offset X and Offset Y sets where the grid starts. Requires Fit, or Width and Height.',
									},
									{
										displayName: 'Tile Spacing',
										name: 'tile_spacing',
										type: 'number',
										typeOptions: { minValue: 0, maxValue: 100 },
										default: 0,
										description:
											'Gap between tiles as a percentage of the tile size, 0 to 100. The horizontal gap is that percent of the tile width, the vertical gap that percent of the tile height. Used only when Tile is on.',
									},
									{
										displayName: 'Width',
										name: 'width',
										type: 'number',
										typeOptions: { minValue: 1, maxValue: 30000 },
										default: 1000,
										description:
											'Artwork width in print-area pixels. Add Height alongside it. The pair sizes the artwork to a box you choose, so it takes the place of Fit rather than joining it. Width and Height are independent, so any aspect ratio is allowed. A box at the design\'s own proportions, placed without rotation, keeps them on the product: the width is the width you send, and the height follows the product\'s shape.',
									},
								],
							},
							{
								displayName: 'Remove Background',
								name: 'removeBackground',
								type: 'boolean',
								default: false,
								description:
									'Whether to remove the artwork background before placing it. Adds 5 credits per artwork.',
							},
							{
								displayName: 'Saved Print Area UUID',
								name: 'uuid',
								type: 'string',
								required: true,
								displayOptions: {
									show: {
										targetType: ['savedPrintArea'],
									},
								},
								default: '',
								description: 'The print_area_id returned in data.quads by Photo Mockup: Get',
							},
							{
								displayName: 'Surface Placement',
								name: 'surfacePlacement',
								type: 'collection',
								placeholder: 'Add Placement Option',
								displayOptions: {
									show: {
										targetType: ['surface', 'fullSurface'],
									},
								},
								default: {},
								description:
									'Where the artwork sits on the surface, and how much of the surface it takes up. Options you do not add are not sent.',
								options: [
									{
										displayName: 'Coverage',
										name: 'coverage',
										type: 'number',
										typeOptions: { minValue: 10, maxValue: 100 },
										default: 100,
										description:
											'Percentage of the surface the artwork takes up, from 10 to 100. Leaving it out covers the whole surface. Use this or an explicit Width and Height pair, not both.',
									},
									{
										displayName: 'Height',
										name: 'height',
										type: 'number',
										typeOptions: { minValue: 1, maxValue: 30000 },
										default: 0,
										description:
											'Artwork height in pixels. Send together with Width. A drawn size cannot be expressed as a percentage when its proportions differ from the surface, which is why the pair is offered here at all.',
									},
									{
										displayName: 'Offset X',
										name: 'offset_x',
										type: 'number',
										default: 0,
										description: 'Horizontal artwork offset in pixels',
									},
									{
										displayName: 'Offset Y',
										name: 'offset_y',
										type: 'number',
										default: 0,
										description: 'Vertical artwork offset in pixels',
									},
									{
										displayName: 'Position',
										name: 'position',
										type: 'options',
										options: [
											{ name: 'Bottom Center', value: 'bottom_center' },
											{ name: 'Bottom Left', value: 'bottom_left' },
											{ name: 'Bottom Right', value: 'bottom_right' },
											{ name: 'Center', value: 'center' },
											{ name: 'Center Left', value: 'center_left' },
											{ name: 'Center Right', value: 'center_right' },
											{ name: 'Top Center', value: 'top_center' },
											{ name: 'Top Left', value: 'top_left' },
											{ name: 'Top Right', value: 'top_right' },
										],
										default: 'center',
										description: 'Predefined artwork position on the surface',
									},
									{
										displayName: 'Rotation',
										name: 'rotation',
										type: 'number',
										default: 0,
										description: 'Artwork rotation in degrees',
									},
									{
										displayName: 'Tile',
										name: 'tile',
										type: 'boolean',
										default: false,
										description:
											'Whether to repeat the artwork as a pattern across the whole surface. Coverage, or Width and Height, sizes one tile, and Position with Offset X and Offset Y sets where the grid starts. Requires Coverage, or Width and Height.',
									},
									{
										displayName: 'Tile Spacing',
										name: 'tile_spacing',
										type: 'number',
										typeOptions: { minValue: 0, maxValue: 100 },
										default: 0,
										description:
											'Gap between tiles as a percentage of the tile size, 0 to 100. The horizontal gap is that percent of the tile width, the vertical gap that percent of the tile height. Used only when Tile is on.',
									},
									{
										displayName: 'Width',
										name: 'width',
										type: 'number',
										typeOptions: { minValue: 1, maxValue: 30000 },
										default: 0,
										description:
											'Artwork width in pixels. Send together with Height, and without Coverage.',
									},
								],
							},
							{
								displayName: 'Surface UUID',
								name: 'surfaceUuid',
								type: 'string',
								required: true,
								displayOptions: {
									show: {
										targetType: ['surface', 'fullSurface'],
									},
								},
								default: '',
								description: 'The surface_uuid returned in data.surfaces by Photo Mockup: Get',
							},
							{
								displayName: 'Target Type',
								name: 'targetType',
								type: 'options',
								options: [
									{
										name: 'Saved Print Area',
										value: 'savedPrintArea',
										description: 'Target a saved print area returned in data.quads',
									},
									{
										name: 'Surface',
										value: 'surface',
										description: "Target a printable product, or a room's main wall, returned in data.surfaces",
									},
								],
								default: 'savedPrintArea',
								description:
									'Whether this artwork targets a saved print area or the surface it sits on. A product can carry both, and they are separate targets.',
							},
						],
					},
				],
			},
			{
				displayName: 'Export Options',
				name: 'twoDExportOptions',
				type: 'collection',
				placeholder: 'Add Export Option',
				displayOptions: {
					show: {
						operation: ['render2DMockup'],
					},
				},
				default: {},
				description: 'Output image settings for the rendered photo mockup',
				options: [
					{
						displayName: 'Image Format',
						name: 'image_format',
						type: 'options',
						options: [
							{ name: 'PNG', value: 'png' },
							{ name: 'JPG', value: 'jpg' },
						],
						default: 'png',
						description: 'File format of the rendered image',
					},
					{
						displayName: 'Image Size',
						name: 'image_size',
						type: 'options',
						options: [
							{ name: '1024', value: 1024 },
							{ name: '2048', value: 2048 },
							{ name: '4096', value: 4096 },
						],
						default: 2048,
						description: 'Width of the rendered image in pixels',
					},
					{
						displayName: 'Quality',
						name: 'quality',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 100 },
						default: 90,
						description: 'JPG compression quality from 1 to 100',
					},
					{
						displayName: 'DPI',
						name: 'dpi',
						type: 'number',
						typeOptions: { minValue: 72, maxValue: 2400 },
						default: 300,
						description: 'Print resolution tag from 72 to 2400 DPI',
					},
				],
			},
			legacyTopLevel(OPTIONAL_FIELDS.twoDRenderIsAsync, { operation: ['render2DMockup'] }),
			{
				displayName: 'Additional Options',
				name: 'twoDRenderOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['render2DMockup'] } },
				default: {},
				options: [OPTIONAL_FIELDS.twoDRenderIsAsync],
			},

			// ============================================
			// UPLOAD PSD PARAMETERS
			// ============================================
			{
				displayName: 'PSD File URL',
				name: 'psdFileUrl',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['uploadPsd'],
					},
				},
				default: '',
				placeholder: 'https://your-storage.com/mockup-template.psd',
				description:
					"Public URL to your PSD file (up to Adobe's official PSD file size limit). Use S3, GCS, or any public URL.",
			},
			legacyTopLevel(OPTIONAL_FIELDS.psdName, { operation: ['uploadPsd'] }),
			legacyTopLevel(OPTIONAL_FIELDS.uploadIsAsync, { operation: ['uploadPsd'] }),
			{
				displayName: 'Additional Options',
				name: 'uploadOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['uploadPsd'] } },
				default: {},
				options: [OPTIONAL_FIELDS.uploadIsAsync, OPTIONAL_FIELDS.psdName],
			},

			// ============================================
			// RENDER PARAMETERS
			// ============================================
			{
				displayName: 'Mockup UUID',
				name: 'mockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['render'],
					},
				},
				default: '',
				placeholder: 'c315f78f-d2c7-4541-b240-a9372842de94',
				description: 'UUID of the uploaded mockup template (from Upload PSD response)',
			},
			{
				displayName: 'Smart Objects',
				name: 'smartObjects',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				displayOptions: {
					show: {
						operation: ['render'],
					},
				},
				default: {},
				placeholder: 'Add Smart Object',
				description: 'Configure which smart objects to fill with your designs',
				options: [
					{
						name: 'items',
						displayName: 'Smart Object',
						values: [
							{
								displayName: 'Smart Object UUID',
								name: 'uuid',
								type: 'string',
								default: '',
								required: true,
								description: 'UUID of the smart object (from Upload PSD response)',
							},
							{
								displayName: 'Design URL',
								name: 'assetUrl',
								type: 'string',
								default: '',
								required: true,
								placeholder: 'https://cdn.example.com/design.png',
								description: 'URL to your design image (PNG, JPG, WebP)',
							},
							{
								displayName: 'Fit Mode',
								name: 'fit',
								type: 'options',
								options: [
									{
										name: 'Fill',
										value: 'fill',
										description: 'Scales the design to the bounds without keeping its proportions (default)',
									},
									{
										name: 'Fit',
										value: 'fit',
										description: 'Fit inside, may leave space',
									},
									{
										name: 'Crop',
										value: 'crop',
										description: 'Covers the area and crops the overflow, proportions kept',
									},
								],
								default: 'fill',
								description: 'How to fit the design in the smart object bounds',
							},
							{
								displayName: 'Additional Options',
								name: 'additionalOptions',
								type: 'collection',
								placeholder: 'Add Option',
								default: {},
								options: [
									{
										displayName: 'Base64 Image',
										name: 'base64',
										type: 'string',
										default: '',
										description:
											'Raw base64-encoded image bytes (no data: prefix). Alternative to Design URL; eliminates server-side download latency. If set, takes priority over the URL.',
									},
									{
										displayName: 'Blur',
										name: 'blur',
										type: 'number',
										typeOptions: {
											minValue: 0,
											maxValue: 100,
										},
										default: 0,
										description: 'Softens the artwork, 0 for sharp to 100 for the strongest blur',
									},
									{
										displayName: 'Brightness',
										name: 'brightness',
										type: 'number',
										typeOptions: {
											minValue: -150,
											maxValue: 150,
										},
										default: 0,
										description: 'Brightness adjustment (-150 to 150)',
									},
									{
										displayName: 'Color Blend Mode',
										name: 'colorBlendMode',
										type: 'options',
										options: [
											{ name: 'Color Burn', value: 'color-burn' },
											{ name: 'Color Dodge', value: 'color-dodge' },
											{ name: 'Darken', value: 'darken' },
											{ name: 'Hard Light', value: 'hard-light' },
											{ name: 'Lighten', value: 'lighten' },
											{ name: 'Multiply', value: 'multiply' },
											{ name: 'Normal', value: 'normal' },
											{ name: 'Overlay', value: 'overlay' },
											{ name: 'Screen', value: 'screen' },
											{ name: 'Soft Light', value: 'soft-light' },
										],
										default: 'normal',
										description: 'Blend mode for color overlay',
									},
									{
										displayName: 'Color Overlay (Hex)',
										name: 'colorHex',
										type: 'color',
										default: '',
										placeholder: '#FF5733',
										description: 'Apply color overlay to the design',
									},
									{
										displayName: 'Content Type',
										name: 'contentType',
										type: 'options',
										options: [
											{ name: 'PNG', value: 'image/png' },
											{ name: 'JPEG', value: 'image/jpeg' },
											{ name: 'WebP', value: 'image/webp' },
											{ name: 'GIF', value: 'image/gif' },
										],
										default: 'image/png',
										description: 'MIME type of the Base64 Image. Defaults to image/png if omitted.',
									},
									{
										displayName: 'Contrast',
										name: 'contrast',
										type: 'number',
										typeOptions: {
											minValue: -100,
											maxValue: 100,
										},
										default: 0,
										description: 'Contrast adjustment (-100 to 100)',
									},
									ASSET_PLACEMENT_FIELDS.sizeHeight,
									ASSET_PLACEMENT_FIELDS.sizeWidth,
									{
										displayName: 'Opacity',
										name: 'opacity',
										type: 'number',
										typeOptions: {
											minValue: 0,
											maxValue: 100,
										},
										default: 100,
										description: 'Layer opacity (0-100)',
									},
									ASSET_PLACEMENT_FIELDS.positionLeft,
									ASSET_PLACEMENT_FIELDS.positionTop,
									{
										displayName: 'Remove Background',
										name: 'removeBackground',
										type: 'boolean',
										default: false,
										description:
											'Whether to remove the artwork background before placing it. Adds 5 credits per artwork.',
									},
									{
										displayName: 'Rotation',
										name: 'rotate',
										type: 'number',
										typeOptions: {
											minValue: -360,
											maxValue: 360,
										},
										default: 0,
										description: 'Rotation angle in degrees',
									},
									{
										displayName: 'Saturation',
										name: 'saturation',
										type: 'number',
										typeOptions: {
											minValue: -100,
											maxValue: 100,
										},
										default: 0,
										description:
											'Saturation adjustment (-100 to 100). 0=no change, -100=grayscale.',
									},
									ASSET_PLACEMENT_FIELDS.tile,
									ASSET_PLACEMENT_FIELDS.tileSpacing,
									{
										displayName: 'Vibrance',
										name: 'vibrance',
										type: 'number',
										typeOptions: {
											minValue: -100,
											maxValue: 100,
										},
										default: 0,
										description:
											'Vibrance adjustment (-100 to 100). Similar to saturation but preserves skin tones.',
									},
								],
							},
						],
					},
				],
			},
			legacyTopLevel(
				{
					displayName: 'Text Layers',
					name: 'textLayers',
					type: 'json',
					default: '[]',
					description:
						'Optional text layer override array. Each item needs uuid plus text or segments, and can include font, font_size, color, stroke_color, and fit (overflow, shrink, or clip).',
				},
				{ operation: ['render'] },
			),
			legacyTopLevel(
				{
					displayName: 'Hidden Layers',
					name: 'hiddenLayers',
					type: 'json',
					default: '[]',
					description:
						'Optional JSON array of up to 50 layer UUIDs to leave out of this render, as PSD Mockup: Get Layers lists them, including the layers inside a smart object. Hiding a group hides every layer inside it, and a layer hidden inside a smart object is hidden in every copy of it. Works without smart objects or text layers.',
				},
				{ operation: ['render'] },
			),
			{
				displayName: 'Export Options',
				name: 'exportOptions',
				type: 'collection',
				placeholder: 'Add Export Option',
				displayOptions: {
					show: {
						operation: ['render'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'DPI',
						name: 'dpi',
						type: 'number',
						typeOptions: {
							minValue: 72,
							maxValue: 2400,
						},
						default: 300,
						description:
							'Print resolution 72-2400. Embeds a resolution tag in output metadata (JPEG/PNG/WebP). Does not change pixel count, image_size controls that (for a true print file: image_size = print inches x dpi). jpg/png recommended for max compatibility. Leave unset for web mockups.',
					},
					{
						displayName: 'Export Label',
						name: 'exportLabel',
						type: 'string',
						default: '',
						description: 'Optional label for the output file naming',
					},
					{
						displayName: 'Image Format',
						name: 'imageFormat',
						type: 'options',
						options: [
							{
								name: 'WebP (Recommended)',
								value: 'webp',
								description: '~30% smaller than PNG with similar quality',
							},
							{
								name: 'PNG',
								value: 'png',
								description: 'Lossless, supports transparency',
							},
							{
								name: 'JPEG',
								value: 'jpg',
								description: 'Smaller file size, no transparency',
							},
						],
						default: 'webp',
					},
					{
						displayName: 'Image Size (Width)',
						name: 'imageSize',
						type: 'number',
						typeOptions: {
							minValue: 100,
							maxValue: 10000,
						},
						default: 2048,
						description:
							'Output width in pixels (100-10000). Height scales proportionally. Powers of 2 (1024, 2048, 4096) recommended.',
					},
					{
						displayName: "PSD's Own Size and Resolution",
						name: 'originalSize',
						type: 'boolean',
						default: false,
						description:
							"Whether to render at the PSD's own size and resolution: its own width, and the resolution it was saved with unless DPI is set. Image Size (Width) is not used when this is on.",
					},
					{
						displayName: 'Quality',
						name: 'quality',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 100,
						},
						default: 90,
						description: 'Quality for JPG/WebP output (1-100). Ignored for PNG (always lossless).',
					},
				],
			},
			legacyTopLevel(OPTIONAL_FIELDS.isAsync, { operation: ['render'] }),
			{
				displayName: 'Additional Options',
				name: 'renderOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['render'] } },
				default: {},
				options: [
					{
						displayName: 'Hidden Layers',
						name: 'hiddenLayers',
						type: 'fixedCollection',
						typeOptions: {
							multipleValues: true,
						},
						placeholder: 'Add Hidden Layer',
						default: {},
						description:
							'Up to 50 layers to leave out of this render, as PSD Mockup: Get Layers lists them, including the layers inside a smart object. Hiding a group hides every layer inside it, and a layer hidden inside a smart object is hidden in every copy of it. Works without smart objects or text layers.',
						options: [
							{
								name: 'items',
								displayName: 'Hidden Layer',
								values: [
									{
										displayName: 'Layer UUID',
										name: 'uuid',
										type: 'string',
										required: true,
										default: '',
										placeholder: '423e4567-e89b-12d3-a456-426614174003',
										description: 'UUID of the layer to leave out (from PSD Mockup: Get Layers)',
									},
								],
							},
						],
					},
					OPTIONAL_FIELDS.isAsync,
					{
						displayName: 'Text Layers',
						name: 'textLayers',
						type: 'fixedCollection',
						typeOptions: {
							multipleValues: true,
						},
						placeholder: 'Add Text Layer',
						default: {},
						description:
							'Up to 50 text layer overrides. Each one needs a layer UUID plus Text or Segments. Layers left out keep their own text.',
						options: [
							{
								name: 'items',
								displayName: 'Text Layer',
								values: [
									{
										displayName: 'Layer UUID',
										name: 'uuid',
										type: 'string',
										required: true,
										default: '',
										placeholder: '4d7f1a2e-6c83-4b19-9e5a-2f0c8d3b6471',
										description: 'UUID of the text layer (from Upload PSD response)',
									},
									{
										displayName: 'Text',
										name: 'text',
										type: 'string',
										default: '',
										description:
											'Replacement text, 1 to 500 characters, for a layer with one style. Leave it empty and add Segments for a layer that mixes styles.',
									},
									{
										displayName: 'Segments',
										name: 'segments',
										type: 'fixedCollection',
										typeOptions: {
											multipleValues: true,
										},
										placeholder: 'Add Segment',
										default: {},
										description:
											'Styled runs to replace in a layer that mixes styles, sent instead of Text. Each run keeps its own font, size and color.',
										options: [
											{
												name: 'items',
												displayName: 'Segment',
												values: [
													{
														displayName: 'Index',
														name: 'index',
														type: 'number',
														required: true,
														typeOptions: {
															minValue: 0,
															maxValue: 31,
														},
														default: 0,
														description: 'Position of the run, from 0, as the upload response lists it',
													},
													{
														displayName: 'Text',
														name: 'text',
														type: 'string',
														required: true,
														default: '',
														description: 'Replacement text for this run, 1 to 200 characters',
													},
												],
											},
										],
									},
									{
										displayName: 'Text Options',
										name: 'textOptions',
										type: 'collection',
										placeholder: 'Add Option',
										default: {},
										options: [
											{
												displayName: 'Color',
												name: 'color',
												type: 'color',
												default: '',
												placeholder: '#1A1A1A',
												description: 'Text color as a hex value. Leave it out to keep the color of the layer.',
											},
											{
												displayName: 'Fit',
												name: 'fit',
												type: 'options',
												options: [
													{
														name: 'Clip',
														value: 'clip',
														description: 'Keeps the size and cuts the text where it no longer fits',
													},
													{
														name: 'Overflow',
														value: 'overflow',
														description: 'Keeps the size; point text may extend past its area (default)',
													},
													{
														name: 'Shrink',
														value: 'shrink',
														description: 'Scales the text down until it fits its area',
													},
												],
												default: 'overflow',
												description: 'What happens when the new text does not fit the area of the layer',
											},
											{
												displayName: 'Font',
												name: 'font',
												type: 'string',
												default: '',
												placeholder: 'OpenSans-Bold',
												description:
													'A font UUID from Font: List Fonts, or a PostScript name. Leave it out to keep the font of the layer.',
											},
											{
												displayName: 'Font Size',
												name: 'fontSize',
												type: 'number',
												typeOptions: {
													minValue: 0,
													maxValue: 2000,
												},
												default: 0,
												description:
													"Type size in pixels at the mockup's own resolution. With Fit set to Shrink, it is the largest size the text takes. 0 keeps the size of the layer.",
											},
											{
												displayName: 'Stroke Colors',
												name: 'strokeColors',
												type: 'fixedCollection',
												typeOptions: {
													multipleValues: true,
												},
												placeholder: 'Add Stroke Color',
												default: {},
												description:
													'Colors of the outlines the layer owns, front to back. One color recolors the front outline.',
												options: [
													{
														name: 'items',
														displayName: 'Stroke Color',
														values: [
															{
																displayName: 'Color',
																name: 'color',
																type: 'color',
																default: '',
																placeholder: '#FFFFFF',
																description:
																	'Hex color of this outline. Leave it empty to keep the outline as designed.',
															},
														],
													},
												],
											},
											{
												displayName: 'Vertical Align',
												name: 'verticalAlign',
												type: 'options',
												options: [
													{
														name: 'Bottom',
														value: 'bottom',
														description: 'Aligns the text to the bottom edge',
													},
													{
														name: 'Center',
														value: 'center',
														description: 'Centers the text in its area',
													},
													{
														name: 'Top',
														value: 'top',
														description: 'Keeps the position the designer set (default)',
													},
												],
												default: 'top',
												description:
													'Where text that Shrink made smaller sits in its area. Used only when the text was scaled down.',
											},
										],
									},
								],
							},
						],
					},
				],
			},

			// ============================================
			// RENDER VIDEO PARAMETERS
			// ============================================
			{
				displayName: 'Input Mode',
				name: 'videoInputMode',
				type: 'options',
				required: true,
				displayOptions: {
					show: {
						operation: ['renderVideo'],
					},
				},
				options: [
					{
						name: 'Render Mockup',
						value: 'render',
						description: 'Render a mockup with your designs, then animate it',
					},
					{
						name: 'Animate Image URL',
						value: 'image',
						description: 'Animate an existing public image URL directly',
					},
				],
				default: 'render',
				description: 'Whether to render a mockup first or animate an existing image URL',
			},
			{
				displayName: 'Mockup UUID',
				name: 'videoMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['renderVideo'],
						videoInputMode: ['render'],
					},
				},
				default: '',
				placeholder: 'c315f78f-d2c7-4541-b240-a9372842de94',
				description: 'UUID of the uploaded mockup template to animate',
			},
			{
				displayName: 'Image URL',
				name: 'videoImageUrl',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['renderVideo'],
						videoInputMode: ['image'],
					},
				},
				default: '',
				placeholder: 'https://cdn.example.com/product.png',
				description:
					'Public HTTPS image URL to animate directly (.png, .jpg, .jpeg, .webp, .gif, .avif)',
			},
			{
				displayName: 'Smart Objects',
				name: 'videoSmartObjects',
				type: 'fixedCollection',
				typeOptions: {
					multipleValues: true,
				},
				displayOptions: {
					show: {
						operation: ['renderVideo'],
						videoInputMode: ['render'],
					},
				},
				default: {},
				placeholder: 'Add Smart Object',
				description: 'Smart objects to fill with your designs, same format as Render Mockup',
				options: [
					{
						name: 'items',
						displayName: 'Smart Object',
						values: [
							{
								displayName: 'Smart Object UUID',
								name: 'uuid',
								type: 'string',
								default: '',
								required: true,
								description: 'UUID of the smart object (from Upload PSD response)',
							},
							{
								displayName: 'Design URL',
								name: 'assetUrl',
								type: 'string',
								default: '',
								required: true,
								placeholder: 'https://cdn.example.com/design.png',
								description: 'URL to your design image (PNG, JPG, WebP)',
							},
							{
								displayName: 'Fit Mode',
								name: 'fit',
								type: 'options',
								options: [
									{
										name: 'Fill',
										value: 'fill',
										description: 'Scales the design to the bounds without keeping its proportions',
									},
									{
										name: 'Fit',
										value: 'fit',
										description: 'Fit inside, may leave space',
									},
									{
										name: 'Crop',
										value: 'crop',
										description: 'Covers the area and crops the overflow, proportions kept (recommended)',
									},
								],
								default: 'crop',
								description: 'How to fit the design in the smart object bounds',
							},
							{
								displayName: 'Additional Options',
								name: 'additionalOptions',
								type: 'collection',
								placeholder: 'Add Option',
								default: {},
								options: Object.values(ASSET_PLACEMENT_FIELDS),
							},
						],
					},
				],
			},
			legacyTopLevel(OPTIONAL_FIELDS.videoWebhookUrl, { operation: ['renderVideo'] }),
			{
				displayName: 'Video Options',
				name: 'videoOptions',
				type: 'collection',
				placeholder: 'Add Video Option',
				displayOptions: {
					show: {
						operation: ['renderVideo'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Duration (Seconds)',
						name: 'durationSeconds',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 15,
						},
						default: 4,
						description:
							"Length of the clip in seconds. Must be one of the chosen model's allowed durations (the default model veo-3.1-fast allows 4 or 6). Longer clips cost more credits.",
					},
					{
						displayName: 'Audio',
						name: 'audio',
						type: 'boolean',
						default: false,
						description:
							'Whether to include a generated audio track. Enabling audio can cost extra credits depending on the model.',
					},
					{
						displayName: 'Motion',
						name: 'motion',
						type: 'options',
						options: [
							{
								name: 'Ambient',
								value: 'ambient',
								description: 'Subtle ambient motion (default)',
							},
							{
								name: 'Showcase',
								value: 'showcase',
								description: 'More pronounced product-showcase motion',
							},
						],
						default: 'ambient',
						description: 'Animation style for the generated clip',
					},
					{
						displayName: 'Advanced Model',
						name: 'advancedModel',
						type: 'string',
						default: '',
						placeholder: 'kling-v3-pro',
						description:
							'Optional override to pin a specific model from the roster (veo-3.1-fast, kling-v3-pro, kling-2.6-pro, seedance-2.0, wan-2.5). Leave empty to let SudoMock auto-pick by plan tier. An unknown ID returns a 400 error.',
					},
					{
						...OPTIONAL_FIELDS.videoPollTimeout,
						displayOptions: { show: { '@version': [3], videoWaitForCompletion: [true] } },
					},
					{
						...OPTIONAL_FIELDS.videoWaitForCompletion,
						displayOptions: { show: { '@version': [3] } },
					},
					{
						...OPTIONAL_FIELDS.videoWebhookUrl,
						displayOptions: { show: { '@version': [3] } },
					},
				],
			},
			legacyTopLevel(OPTIONAL_FIELDS.videoWaitForCompletion, { operation: ['renderVideo'] }),
			legacyTopLevel(OPTIONAL_FIELDS.videoPollTimeout, { operation: ['renderVideo'], videoWaitForCompletion: [true] }),

			// ============================================
			// GET JOB PARAMETERS
			// ============================================
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['getJob'],
					},
				},
				default: '',
				placeholder: '9d4e2b51-0c7a-4f8e-bb1c-2a6f9e3d8c10',
				description:
					'The job_id returned by an async render, upload, video, photo mockup, or seam fix request',
			},
			legacyTopLevel(OPTIONAL_FIELDS.jobWaitForCompletion, { operation: ['getJob'] }),
			legacyTopLevel(OPTIONAL_FIELDS.jobPollTimeout, { operation: ['getJob'], jobWaitForCompletion: [true] }),
			{
				displayName: 'Additional Options',
				name: 'jobOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { '@version': [3], operation: ['getJob'] } },
				default: {},
				options: [
					{
						...OPTIONAL_FIELDS.jobPollTimeout,
						displayOptions: { show: { jobWaitForCompletion: [true] } },
					},
					OPTIONAL_FIELDS.jobWaitForCompletion,
				],
			},

			// ============================================
			// LIST JOBS PARAMETERS
			// ============================================
			{
				displayName: 'Filters',
				name: 'listJobsFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: {
					show: {
						operation: ['listJobs'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Kind',
						name: 'kind',
						type: 'options',
						options: [
							{ name: '2D Create', value: '2d_create' },
							{ name: '2D Render', value: '2d_render' },
							{ name: 'Photo Mockup Create', value: 'photo_mockup_create' },
							{ name: 'Photo Mockup Render', value: 'photo_mockup_render' },
							{ name: 'Render', value: 'render' },
							{ name: 'Seam Fix', value: 'seam_fix' },
							{ name: 'Upload', value: 'upload' },
							{ name: 'Video', value: 'video' },
						],
						default: 'render',
						description:
							'Only return jobs of this kind. A Photo Mockup kind and its 2D spelling name the same jobs: filtering by either returns both.',
					},
					{
						displayName: 'Mockup UUID',
						name: 'mockupUuid',
						type: 'string',
						default: '',
						description: 'Only return jobs derived from this source mockup',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 50,
						},
						default: 50,
						description: 'Max number of results to return',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description:
							'Opaque keyset cursor from a previous response (next_cursor) for pagination',
					},
				],
			},

			// ============================================
			// FONT PARAMETERS
			// ============================================
			{
				displayName: 'Font UUID',
				name: 'fontUuid',
				type: 'string',
				required: true,
				displayOptions: { show: { operation: ['getFont', 'deleteFont'] } },
				default: '',
				description: 'Font UUID from Font: List Fonts',
			},
			{
				displayName: 'Font URL',
				name: 'fontUrl',
				type: 'string',
				required: true,
				displayOptions: { show: { operation: ['uploadFont'] } },
				default: '',
				placeholder: 'https://example.com/fonts/Brand-Bold.ttf',
				description: 'Public URL of a TTF or OTF font file',
			},
			{
				displayName: 'License Confirmed',
				name: 'fontLicenseConfirmed',
				type: 'boolean',
				required: true,
				displayOptions: { show: { operation: ['uploadFont'] } },
				default: false,
				description: 'Whether you confirm you have the right to use and embed this font',
			},
			{
				displayName: 'Filters',
				name: 'fontFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: { show: { operation: ['listFonts'] } },
				default: {},
				options: [
					{
						displayName: 'Category',
						name: 'category',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Page',
						name: 'page',
						type: 'number',
						typeOptions: { minValue: 1 },
						default: 1,
					},
					{
						displayName: 'Results Per Page',
						name: 'perPage',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 100 },
						default: 50,
					},
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'options',
						options: [
							{ name: 'All', value: 'all' },
							{ name: 'System', value: 'system' },
							{ name: 'Custom', value: 'custom' },
						],
						default: 'all',
					},
					{
						displayName: 'Search',
						name: 'search',
						type: 'string',
						default: '',
						description: 'Filter by font family name',
					},
				],
			},

			// ============================================
			// BACKGROUND REMOVAL PARAMETERS
			// ============================================
			{
				displayName: 'Image URL',
				name: 'removeBackgroundImageUrl',
				type: 'string',
				required: true,
				displayOptions: { show: { operation: ['removeBackground'] } },
				default: '',
				placeholder: 'https://cdn.example.com/product-photo.jpg',
				description: 'Public URL of the image to isolate onto a transparent background',
			},

			// ============================================
			// SEAM CHECK AND SEAM FIX PARAMETERS
			// ============================================
			{
				displayName: 'Source Type',
				name: 'seamSourceMode',
				type: 'options',
				required: true,
				displayOptions: { show: { operation: ['checkSeams', 'fixSeams'] } },
				options: [
					{
						name: 'Image URL',
						value: 'url',
						description: 'Public URL of the tile image',
					},
					{
						name: 'Base64 Image',
						value: 'base64',
						description: 'Base64 data of the tile image',
					},
				],
				default: 'url',
				description: 'Image source for the pattern tile',
			},
			{
				displayName: 'Tile URL',
				name: 'seamSourceUrl',
				type: 'string',
				required: true,
				displayOptions: {
					show: { operation: ['checkSeams', 'fixSeams'], seamSourceMode: ['url'] },
				},
				default: '',
				placeholder: 'https://cdn.example.com/pattern-tile.png',
				description: 'Public URL of the pattern tile image',
			},
			{
				displayName: 'Tile Base64',
				name: 'seamSourceBase64',
				type: 'string',
				required: true,
				displayOptions: {
					show: { operation: ['checkSeams', 'fixSeams'], seamSourceMode: ['base64'] },
				},
				default: '',
				description: 'Raw base64 bytes of the pattern tile image, without a data: prefix',
			},
			{
				displayName: 'Options',
				name: 'seamOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: { show: { operation: ['checkSeams', 'fixSeams'] } },
				default: {},
				options: [
					{
						displayName: 'Crop Aspect',
						name: 'cropAspect',
						type: 'number',
						typeOptions: { minValue: 0.01, numberPrecision: 4 },
						default: 1,
						description:
							'Width divided by height of the tile when the render places the artwork with fit "crop". The image is cut exactly as that render cuts it. Leave it out to use the whole image.',
					},
					{
						...OPTIONAL_FIELDS.seamFixIdempotencyKey,
						displayOptions: { show: { '@version': [3], '/operation': ['fixSeams'] } },
					},
					{
						...OPTIONAL_FIELDS.seamFixPollTimeout,
						displayOptions: {
							show: { '@version': [3], '/operation': ['fixSeams'], seamFixWaitForResult: [true] },
						},
					},
					{
						...OPTIONAL_FIELDS.seamFixWaitForResult,
						displayOptions: { show: { '@version': [3], '/operation': ['fixSeams'] } },
					},
				],
			},
			legacyTopLevel(OPTIONAL_FIELDS.seamFixIdempotencyKey, { operation: ['fixSeams'] }),
			legacyTopLevel(OPTIONAL_FIELDS.seamFixWaitForResult, { operation: ['fixSeams'] }),
			legacyTopLevel(OPTIONAL_FIELDS.seamFixPollTimeout, { operation: ['fixSeams'], seamFixWaitForResult: [true] }),

			// ============================================
			// ARTWORK PARAMETERS
			// ============================================
			{
				displayName: 'Delete By',
				name: 'artworkDeleteMode',
				type: 'options',
				required: true,
				displayOptions: { show: { operation: ['deleteArtworks'] } },
				options: [
					{ name: 'URLs', value: 'urls' },
					{ name: 'Mockup UUID', value: 'mockup' },
				],
				default: 'urls',
			},
			{
				displayName: 'URLs',
				name: 'artworkDeleteUrls',
				type: 'json',
				required: true,
				displayOptions: {
					show: { operation: ['deleteArtworks'], artworkDeleteMode: ['urls'] },
				},
				default: '[]',
				description: 'JSON array of stored artwork or preview URLs to delete',
			},
			{
				displayName: 'Mockup UUID',
				name: 'artworkDeleteMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['deleteArtworks'],
						artworkDeleteMode: ['mockup'],
					},
				},
				default: '',
				description: 'Delete all stored artwork belonging to this mockup',
			},

			// ============================================
			// WEBHOOK ENDPOINT PARAMETERS
			// ============================================
			{
				displayName: 'Endpoint URL',
				name: 'webhookEndpointUrl',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['webhookCreate'],
					},
				},
				default: '',
				placeholder: 'https://your-app.com/webhooks/sudomock',
				description: 'HTTPS URL that SudoMock will POST signed events to',
			},
			legacyTopLevel(OPTIONAL_FIELDS.webhookDescription, { operation: ['webhookCreate'] }),
			legacyTopLevel(OPTIONAL_FIELDS.webhookEvents, { operation: ['webhookCreate', 'webhookUpdate'] }),
			{
				displayName: 'Event Naming',
				name: 'webhookEventNaming',
				type: 'options',
				required: true,
				displayOptions: {
					show: {
						operation: ['webhookCreate'],
					},
				},
				options: WEBHOOK_EVENT_NAMING_OPTIONS,
				default: 'current',
				description:
					'Which spelling of the Photo Mockups events this endpoint receives. Either spelling can be selected under Events; the endpoint delivers the one chosen here.',
			},
			{
				displayName: 'Additional Fields',
				name: 'webhookCreateFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: { show: { '@version': [3], operation: ['webhookCreate'] } },
				default: {},
				options: [OPTIONAL_FIELDS.webhookDescription, OPTIONAL_FIELDS.webhookEvents],
			},
			{
				displayName: 'Webhook Endpoint ID',
				name: 'webhookId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: [
							'webhookGet',
							'webhookUpdate',
							'webhookDelete',
							'webhookRotateSecret',
							'webhookTest',
							'webhookListDeliveries',
							'webhookReplayDelivery',
							'webhookReplayFailed',
						],
					},
				},
				default: '',
				description: 'ID of the webhook endpoint (from Webhook: List Endpoints)',
			},
			{
				displayName: 'Update Fields',
				name: 'webhookUpdateFields',
				type: 'collection',
				placeholder: 'Add Field',
				displayOptions: {
					show: {
						operation: ['webhookUpdate'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						default: '',
						description: 'New human-readable label for the endpoint',
					},
					{
						displayName: 'Enabled',
						name: 'enabled',
						type: 'boolean',
						default: true,
						description: 'Whether the endpoint is active and receives deliveries',
					},
					{
						displayName: 'Endpoint URL',
						name: 'url',
						type: 'string',
						default: '',
						placeholder: 'https://your-app.com/webhooks/sudomock',
						description: 'New HTTPS URL for the endpoint',
					},
					{
						displayName: 'Event Naming',
						name: 'eventNaming',
						type: 'options',
						options: WEBHOOK_EVENT_NAMING_OPTIONS,
						default: 'current',
						description:
							'Re-pin the endpoint to the Photo Mockups names or the older 2D names once its receiver is ready for them. Left out, the pin stays as it is.',
					},
					{
						...OPTIONAL_FIELDS.webhookEvents,
						displayOptions: { show: { '@version': [3] } },
					},
				],
			},
			{
				displayName: 'Delivery ID',
				name: 'webhookDeliveryId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['webhookReplayDelivery'],
					},
				},
				default: '',
				description: 'ID of the delivery to replay (from Webhook: List Deliveries)',
			},
			{
				displayName: 'Filters',
				name: 'webhookDeliveriesFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: {
					show: {
						operation: ['webhookListDeliveries'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'Pending', value: 'pending' },
							{ name: 'Delivered', value: 'delivered' },
							{ name: 'Failed', value: 'failed' },
							{ name: 'Dead', value: 'dead' },
						],
						default: 'delivered',
						description: 'Only return deliveries with this status',
					},
					{
						displayName: 'Event Type',
						name: 'eventType',
						type: 'options',
						options: WEBHOOK_EVENT_OPTIONS,
						default: 'render.succeeded',
						description: 'Only return deliveries for this event type',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 200,
						},
						default: 50,
						description: 'Max number of results to return',
					},
				],
			},
			{
				displayName: 'Filters',
				name: 'webhookEventsFilters',
				type: 'collection',
				placeholder: 'Add Filter',
				displayOptions: {
					show: {
						operation: ['webhookEventsFeed'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Status',
						name: 'status',
						type: 'options',
						options: [
							{ name: 'Pending', value: 'pending' },
							{ name: 'Delivered', value: 'delivered' },
							{ name: 'Failed', value: 'failed' },
							{ name: 'Dead', value: 'dead' },
						],
						default: 'delivered',
						description: 'Only return deliveries with this status',
					},
					{
						displayName: 'Event Type',
						name: 'eventType',
						type: 'options',
						options: WEBHOOK_EVENT_OPTIONS,
						default: 'render.succeeded',
						description: 'Only return deliveries for this event type',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: {
							minValue: 1,
							maxValue: 200,
						},
						default: 50,
						description: 'Max number of results to return',
					},
				],
			},

			// ============================================
			// LIST MOCKUPS PARAMETERS
			// ============================================
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				displayOptions: {
					show: {
						operation: ['listMockups'],
					},
				},
				default: false,
				description: 'Whether to return all results or only up to a given limit',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				displayOptions: {
					show: {
						operation: ['listMockups'],
						returnAll: [false],
					},
				},
				typeOptions: {
					minValue: 1,
					maxValue: 100,
				},
				default: 50,
				description: 'Max number of results to return',
			},
			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add Option',
				displayOptions: {
					show: {
						operation: ['listMockups'],
					},
				},
				default: {},
				options: [
					{
						displayName: 'Created After',
						name: 'created_after',
						type: 'dateTime',
						default: '',
						description: 'Filter mockups created after this date',
					},
					{
						displayName: 'Created Before',
						name: 'created_before',
						type: 'dateTime',
						default: '',
						description: 'Filter mockups created before this date',
					},
					{
						displayName: 'Filter by Name',
						name: 'name',
						type: 'string',
						default: '',
						description: 'Filter mockups by name (case-insensitive, partial match)',
					},
					{
						displayName: 'Sort By',
						name: 'sort',
						type: 'options',
						options: [
							{ name: 'Created At', value: 'created_at' },
							{ name: 'Updated At', value: 'updated_at' },
							{ name: 'Name', value: 'name' },
						],
						default: 'created_at',
						description: 'Field to sort results by',
					},
					{
						displayName: 'Sort Order',
						name: 'order',
						type: 'options',
						options: [
							{ name: 'Ascending', value: 'asc' },
							{ name: 'Descending', value: 'desc' },
						],
						default: 'desc',
						description: 'Sort order for results',
					},
				],
			},

			// ============================================
			// GET MOCKUP PARAMETERS
			// ============================================
			{
				displayName: 'Mockup UUID',
				name: 'getMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['getMockup', 'getMockupLayers'],
					},
				},
				default: '',
				placeholder: 'c315f78f-d2c7-4541-b240-a9372842de94',
				description: 'UUID of the mockup template to retrieve',
			},

			// ============================================
			// UPDATE MOCKUP PARAMETERS
			// ============================================
			{
				displayName: 'Mockup UUID',
				name: 'updateMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['updateMockup'],
					},
				},
				default: '',
				placeholder: 'c315f78f-d2c7-4541-b240-a9372842de94',
				description: 'UUID of the mockup template to update',
			},
			{
				displayName: 'New Name',
				name: 'newName',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['updateMockup'],
					},
				},
				default: '',
				placeholder: 'Updated Mockup Name',
				description: 'New name for the mockup template',
			},

			// ============================================
			// DELETE MOCKUP PARAMETERS
			// ============================================
			{
				displayName: 'Mockup UUID',
				name: 'deleteMockupUuid',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						operation: ['deleteMockup'],
					},
				},
				default: '',
				description: 'UUID of the mockup template to delete',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const operation = this.getNodeParameter('operation', 0) as string;

		for (let i = 0; i < items.length; i++) {
			try {
				// ========================================
				// UPLOAD PSD
				// ========================================
				if (operation === 'uploadPsd') {
					const psdFileUrl = this.getNodeParameter('psdFileUrl', i) as string;
					const psdName = getOptionalField.call(this, 'uploadOptions', 'psdName', i) as string;
					const uploadIsAsync = getOptionalField.call(
						this,
						'uploadOptions',
						'uploadIsAsync',
						i,
						false,
					) as boolean;

					const body: Record<string, string | boolean> = {
						psd_file_url: psdFileUrl,
					};

					if (psdName) {
						body.psd_name = psdName;
					}
					if (uploadIsAsync) {
						body.is_async = true;
					}

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/psd/upload',
							body,
							json: true,
						},
					);

					// Response: { success: true, data: { uuid, name, thumbnail, smart_objects, ... } }
					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: CREATE
				// ========================================
				else if (operation === 'create2DMockup') {
					const sourceMode = this.getNodeParameter('twoDSourceMode', i) as string;
					const name = getOptionalField.call(this, 'twoDCreateOptions', 'twoDName', i, '') as string;
					const isAsync = getOptionalField.call(
						this,
						'twoDCreateOptions',
						'twoDCreateIsAsync',
						i,
						false,
					) as boolean;
					const printAreas = this.getNodeParameter(
						'twoDSetPrintAreas.items',
						i,
						[],
					) as TwoDPrintAreaPoints[];
					const body: Record<string, unknown> = {};

					if (sourceMode === 'base64') {
						body.source_base64 = this.getNodeParameter('twoDSourceBase64', i) as string;
					} else {
						body.source_url = this.getNodeParameter('twoDSourceUrl', i) as string;
					}
					if (name) {
						body.name = name;
					}
					if (isAsync) {
						body.is_async = true;
					}
					if (printAreas.length > 0) {
						body.print_areas = format2DPrintAreas(printAreas);
					}

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/photo-mockups',
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: GET
				// ========================================
				else if (operation === 'get2DMockup') {
					const mockupUuid = this.getNodeParameter('twoDMockupUuid', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/photo-mockups/${mockupUuid}`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: LIST
				// ========================================
				else if (operation === 'list2DMockups') {
					const limit = getOptionalField.call(this, 'twoDListOptions', 'twoDListLimit', i, 20) as number;
					const offset = getOptionalField.call(this, 'twoDListOptions', 'twoDListOffset', i, 0) as number;
					const customizableOnly = getOptionalField.call(
						this,
						'twoDListOptions',
						'twoDListCustomizableOnly',
						i,
						false,
					) as boolean;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/photo-mockups',
							qs: {
								limit,
								offset,
								customizable_only: customizableOnly,
							},
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: SET PRINT AREAS
				// ========================================
				else if (operation === 'set2DPrintAreas') {
					const mockupUuid = this.getNodeParameter('twoDMockupUuid', i) as string;
					const printAreas = this.getNodeParameter(
						'twoDSetPrintAreas.items',
						i,
						[],
					) as TwoDPrintAreaPoints[];
					const body = { print_areas: format2DPrintAreas(printAreas, true) };
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'PUT',
							url: `https://api.sudomock.com/api/v1/photo-mockups/${mockupUuid}/print-areas`,
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: RENDER
				// ========================================
				else if (operation === 'render2DMockup') {
					const mockupUuid = this.getNodeParameter('twoDMockupUuid', i) as string;
					const printAreasData = this.getNodeParameter(
						'twoDRenderPrintAreas.items',
						i,
						[],
					) as TwoDRenderTarget[];
					const printAreas = printAreasData.map((area) => {
						// 'fullSurface' is what workflows saved before the rename carry.
						const targetType =
							area.targetType === 'fullSurface' ? 'surface' : area.targetType ?? 'savedPrintArea';
						const targetValue = targetType === 'surface' ? area.surfaceUuid : area.uuid;
						if (!targetValue) {
							throw new NodeOperationError(
								this.getNode(),
								targetType === 'surface'
									? 'Surface UUID is required for a surface render target'
									: 'Saved Print Area UUID is required for a saved print-area render target',
							);
						}
						const printArea: Record<string, unknown> =
							targetType === 'surface' ? { surface_uuid: targetValue } : { uuid: targetValue };
						if (area.artworkSource === 'base64') {
							printArea.base64 = area.base64;
						} else {
							printArea.artwork_url = area.artworkUrl;
						}
						if (area.removeBackground) {
							printArea.remove_background = true;
						}
						if (area.color) {
							printArea.color = area.color;
						}
						if (area.adjustments && Object.keys(area.adjustments).length > 0) {
							const { brightness, contrast, opacity, saturation, vibrance, blur, blend_mode } =
								area.adjustments;
							printArea.adjustments = Object.fromEntries(
								Object.entries({
									brightness,
									contrast,
									opacity,
									saturation,
									vibrance,
									blur,
									blend_mode,
								}).filter(([, value]) => value !== undefined),
							);
						}
						const placement = (
							targetType === 'surface' ? area.surfacePlacement : area.placement
						) as IDataObject | undefined;
						if (placement && Object.keys(placement).length > 0) {
							// Which options the caller WROTE, not which of them hold a value. An
							// explicitly written null is the caller naming the option, and the API
							// answers it by name; a value check waves that through and teaches the
							// author nothing.
							const named = (key: string) => Object.prototype.hasOwnProperty.call(placement, key);
							const hasWidth = named('width');
							const hasHeight = named('height');
							if (hasWidth !== hasHeight) {
								throw new NodeOperationError(
									this.getNode(),
									'Width and Height travel together. Add the missing one, or drop both.',
								);
							}
							// `scale` was a placement control until 0.8.0, where one multiplier
							// was found unable to express two free axes. It was retired with no
							// alias and no mapping, so workflows saved before that still carry
							// it on disk with no control left to remove it through. Naming it
							// here keeps the retirement visible, which was the point, without
							// putting a field the API refuses on the wire.
							if (named('scale')) {
								throw new NodeOperationError(
									this.getNode(),
									'Scale was retired: one multiplier cannot size two independent axes. Size the artwork with a Width and Height pair instead, and remove Scale.',
								);
							}
							if (targetType === 'savedPrintArea') {
								if (named('fit') && (hasWidth || hasHeight)) {
									throw new NodeOperationError(
										this.getNode(),
										'A print area takes either Fit or an explicit Width and Height pair, not both. Remove one of them.',
									);
								}
								// A percentage on a print area is no longer a thing the API will
								// answer. Workflows saved before 2026-08-19 still carry
								// `coverage: 70` on disk and cannot edit it away through a
								// control that no longer exists, so it is dropped here rather
								// than forwarded into a 422 whose cause the author cannot see.
								delete placement.coverage;
							} else {
								// A surface is the whole product, so there are no bounds to fit
								// against and Fit belongs to a print area alone. The surface
								// collection never offers it, so arriving here means the target
								// was built by an expression rather than the panel. Refusing it
								// by name beats forwarding a 422 the author has no field to
								// trace back to.
								if (named('fit')) {
									throw new NodeOperationError(
										this.getNode(),
										'A surface covers the whole product, so it has no bounds to fit against. Fit belongs to a print area. Use Coverage, or a Width and Height pair.',
									);
								}
								if (named('coverage') && (hasWidth || hasHeight)) {
									throw new NodeOperationError(
										this.getNode(),
										'A surface takes either Coverage or an explicit Width and Height pair, not both. Remove one of them.',
									);
								}
							}
							// Tile is sent only when it is on.
							if (placement.tile !== true) {
								delete placement.tile;
							}
							if (Object.keys(placement).length > 0) {
								printArea.placement = placement;
							}
						}
						return printArea;
					});
					const exportOptions = this.getNodeParameter('twoDExportOptions', i, {}) as IDataObject;
					const isAsync = getOptionalField.call(
						this,
						'twoDRenderOptions',
						'twoDRenderIsAsync',
						i,
						false,
					) as boolean;
					const body: Record<string, unknown> = {
						print_areas: printAreas,
					};
					if (Object.keys(exportOptions).length > 0) {
						body.export_options = exportOptions;
					}
					if (isAsync) {
						body.is_async = true;
					}

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: `https://api.sudomock.com/api/v1/photo-mockups/${mockupUuid}/render`,
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// PHOTO MOCKUP: DELETE
				// ========================================
				else if (operation === 'delete2DMockup') {
					const mockupUuid = this.getNodeParameter('twoDMockupUuid', i) as string;
					await this.helpers.httpRequestWithAuthentication.call(this, 'sudoMockApi', {
						method: 'DELETE',
						url: `https://api.sudomock.com/api/v1/photo-mockups/${mockupUuid}`,
					});
					returnData.push({
						json: {
							success: true,
							message: 'Photo mockup deleted successfully',
							mockupUuid,
							statusCode: 204,
						} as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// FONTS
				// ========================================
				else if (operation === 'listFonts') {
					const filters = this.getNodeParameter('fontFilters', i, {}) as {
						page?: number;
						perPage?: number;
						category?: string;
						search?: string;
						scope?: string;
					};
					const qs: IDataObject = {};
					if (filters.page !== undefined) qs.page = filters.page;
					if (filters.perPage !== undefined) qs.per_page = filters.perPage;
					if (filters.category) qs.category = filters.category;
					if (filters.search) qs.search = filters.search;
					if (filters.scope) qs.scope = filters.scope;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/fonts',
							qs,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				} else if (operation === 'getFont') {
					const fontUuid = this.getNodeParameter('fontUuid', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/fonts/${fontUuid}`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				} else if (operation === 'uploadFont') {
					const licenseConfirmed = this.getNodeParameter(
						'fontLicenseConfirmed',
						i,
						false,
					) as boolean;
					if (!licenseConfirmed) {
						throw new NodeOperationError(
							this.getNode(),
							'Confirm you have the right to use and embed this font',
						);
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/fonts',
							body: {
								url: this.getNodeParameter('fontUrl', i) as string,
								license_confirmed: true,
							},
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				} else if (operation === 'deleteFont') {
					const fontUuid = this.getNodeParameter('fontUuid', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'DELETE',
							url: `https://api.sudomock.com/api/v1/fonts/${fontUuid}`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// BACKGROUND REMOVAL
				// ========================================
				else if (operation === 'removeBackground') {
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/remove-background',
							body: {
								url: this.getNodeParameter('removeBackgroundImageUrl', i) as string,
							},
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// SEAM CHECK AND SEAM FIX
				// ========================================
				else if (operation === 'checkSeams' || operation === 'fixSeams') {
					const sourceMode = this.getNodeParameter('seamSourceMode', i, 'url') as string;
					const body: IDataObject =
						sourceMode === 'base64'
							? { base64: this.getNodeParameter('seamSourceBase64', i) as string }
							: { url: this.getNodeParameter('seamSourceUrl', i) as string };
					const seamOptions = this.getNodeParameter('seamOptions', i, {}) as {
						cropAspect?: number;
					};
					if (seamOptions.cropAspect !== undefined && seamOptions.cropAspect !== null) {
						body.crop_aspect = seamOptions.cropAspect;
					}

					const request: IHttpRequestOptions = {
						method: 'POST',
						url: `https://api.sudomock.com/api/v1/${operation === 'checkSeams' ? 'check-seams' : 'fix-seams'}`,
						body,
						json: true,
					};
					if (operation === 'fixSeams') {
						const key = (
							getOptionalField.call(this, 'seamOptions', 'seamFixIdempotencyKey', i, '') as string
						).trim();
						request.headers = {
							'Idempotency-Key': key || seamFixIdempotencyKey.call(this, i, body),
						};
					}

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						request,
					)) as IDataObject;

					const waitForResult =
						operation === 'fixSeams' &&
						(getOptionalField.call(this, 'seamOptions', 'seamFixWaitForResult', i, false) as boolean);
					if (waitForResult && response?.job_id) {
						const timeout = getOptionalField.call(
							this,
							'seamOptions',
							'seamFixPollTimeout',
							i,
							300,
						) as number;
						const job = await pollJob.call(this, response.job_id as string, timeout);
						const out: IDataObject = { ...job };
						if (job.result_url) {
							out.resultUrl = job.result_url;
						}
						returnData.push({ json: out, pairedItem: { item: i } });
					} else {
						returnData.push({ json: response, pairedItem: { item: i } });
					}
				}

				// ========================================
				// ARTWORKS
				// ========================================
				else if (operation === 'deleteArtworks') {
					const mode = this.getNodeParameter('artworkDeleteMode', i) as string;
					const body: Record<string, unknown> = {};
					if (mode === 'mockup') {
						body.mockup_uuid = this.getNodeParameter('artworkDeleteMockupUuid', i) as string;
					} else {
						const urls = parseJsonArray.call(
							this,
							this.getNodeParameter('artworkDeleteUrls', i, []),
							'URLs',
						);
						if (urls.length === 0 || !urls.every((url) => typeof url === 'string')) {
							throw new NodeOperationError(this.getNode(), 'URLs must contain at least one URL');
						}
						body.urls = urls;
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/artworks/delete',
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// RENDER MOCKUP
				// ========================================
				else if (operation === 'render') {
					const mockupUuid = this.getNodeParameter('mockupUuid', i) as string;
					const smartObjectsData = this.getNodeParameter('smartObjects.items', i, []) as Array<{
						uuid: string;
						assetUrl: string;
						fit: string;
						additionalOptions?: AssetPlacementOptions & {
							rotate?: number;
							base64?: string;
							contentType?: string;
							removeBackground?: boolean;
							colorHex?: string;
							colorBlendMode?: string;
							brightness?: number;
							contrast?: number;
							opacity?: number;
							saturation?: number;
							vibrance?: number;
							blur?: number;
						};
					}>;
					// Version 3 takes typed rows; versions 1 and 2 take the JSON fields.
					const textLayers = hasOptionCollections.call(this)
						? buildTextLayers(
								this.getNodeParameter('renderOptions.textLayers.items', i, []) as TextLayerRow[],
							)
						: (parseJsonArray.call(
								this,
								this.getNodeParameter('textLayers', i, []),
								'Text Layers',
							) as Array<Record<string, unknown>>);
					const hiddenLayers = hasOptionCollections.call(this)
						? (
								this.getNodeParameter('renderOptions.hiddenLayers.items', i, []) as Array<{
									uuid: string;
								}>
							).map((row) => row.uuid)
						: parseJsonArray.call(this, this.getNodeParameter('hiddenLayers', i, []), 'Hidden Layers');
					const exportOptions = this.getNodeParameter('exportOptions', i, {}) as {
						imageFormat?: string;
						imageSize?: number;
						originalSize?: boolean;
						quality?: number;
						dpi?: number;
						exportLabel?: string;
					};

					// Convert smart objects array to API format
					const smartObjects = smartObjectsData.map((so) => {
						const smartObject: Record<string, unknown> = {
							uuid: so.uuid,
							asset: {
								url: so.assetUrl,
								fit: so.fit,
							},
						};

						// Add additional options if present
						if (so.additionalOptions) {
							const opts = so.additionalOptions;
							const asset = smartObject.asset as Record<string, unknown>;

							// Rotation
							if (opts.rotate !== undefined && opts.rotate !== 0) {
								asset.rotate = opts.rotate;
							}

							// Base64 image source (alternative to URL, takes priority server-side)
							if (opts.base64) {
								asset.base64 = opts.base64;
								if (opts.contentType) {
									asset.content_type = opts.contentType;
								}
							}

							// Background removal surcharge, billed per unique artwork source
							if (opts.removeBackground) {
								asset.remove_background = true;
							}

							addAssetPlacement(asset, opts);

							// Color overlay
							if (opts.colorHex) {
								smartObject.color = {
									hex: opts.colorHex,
									blending_mode: opts.colorBlendMode || 'normal',
								};
							}

							// Adjustment layers
							const adjustments: Record<string, number> = {};
							if (opts.brightness !== undefined && opts.brightness !== 0) {
								adjustments.brightness = opts.brightness;
							}
							if (opts.contrast !== undefined && opts.contrast !== 0) {
								adjustments.contrast = opts.contrast;
							}
							if (opts.opacity !== undefined && opts.opacity !== 100) {
								adjustments.opacity = opts.opacity;
							}
							if (opts.saturation !== undefined && opts.saturation !== 0) {
								adjustments.saturation = opts.saturation;
							}
							if (opts.vibrance !== undefined && opts.vibrance !== 0) {
								adjustments.vibrance = opts.vibrance;
							}
							if (opts.blur !== undefined && opts.blur !== 0) {
								adjustments.blur = opts.blur;
							}
							if (Object.keys(adjustments).length > 0) {
								smartObject.adjustment_layers = adjustments;
							}
						}

						return smartObject;
					});

					// Request body
					const isAsync = getOptionalField.call(this, 'renderOptions', 'isAsync', i, false) as boolean;
					const body: Record<string, unknown> = {
						mockup_uuid: mockupUuid,
						smart_objects: smartObjects,
					};
					if (textLayers.length > 0) {
						body.text_layers = textLayers;
					}
					if (hiddenLayers.length > 0) {
						body.hidden_layers = hiddenLayers;
					}
					if (smartObjects.length === 0 && textLayers.length === 0 && hiddenLayers.length === 0) {
						throw new NodeOperationError(
							this.getNode(),
							'Add at least one smart object, text layer override, or hidden layer',
						);
					}
					if (isAsync) {
						body.is_async = true;
					}

					// Export options
					if (Object.keys(exportOptions).length > 0) {
						const expOpts: Record<string, unknown> = {};
						if (exportOptions.imageFormat) {
							expOpts.image_format = exportOptions.imageFormat;
						}
						if (exportOptions.originalSize) {
							expOpts.image_size = 'original';
						} else if (exportOptions.imageSize) {
							expOpts.image_size = exportOptions.imageSize;
						}
						if (exportOptions.quality) {
							expOpts.quality = exportOptions.quality;
						}
						if (exportOptions.dpi) {
							expOpts.dpi = exportOptions.dpi;
						}
						if (Object.keys(expOpts).length > 0) {
							body.export_options = expOpts;
						}
						if (exportOptions.exportLabel) {
							body.export_label = exportOptions.exportLabel;
						}
					}

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/renders',
							body,
							json: true,
						},
					);

					// Response: { success: true, data: { print_files: [{ export_path, smart_object_uuid }] } }
					// Make export paths more easily accessible
					const outputJson: IDataObject = { ...response } as IDataObject;

					if (response.data?.print_files?.length > 0) {
						// Extract first rendered image URL to top level
						outputJson.renderedImageUrl = response.data.print_files[0].export_path;

						// Also add all URLs as an array
						outputJson.allRenderedUrls = response.data.print_files.map(
							(pf: { export_path: string }) => pf.export_path,
						);
					}

					returnData.push({
						json: outputJson,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// RENDER VIDEO (always async)
				// ========================================
				else if (operation === 'renderVideo') {
					const inputMode = this.getNodeParameter('videoInputMode', i, 'render') as string;
					const videoOptions = this.getNodeParameter('videoOptions', i, {}) as {
						durationSeconds?: number;
						audio?: boolean;
						motion?: string;
						advancedModel?: string;
					};
					const videoWebhookUrl = getOptionalField.call(
						this,
						'videoOptions',
						'videoWebhookUrl',
						i,
						'',
					) as string;

					const body: Record<string, unknown> = {};
					if (inputMode === 'image') {
						body.image_url = this.getNodeParameter('videoImageUrl', i) as string;
					} else {
						const mockupUuid = this.getNodeParameter('videoMockupUuid', i) as string;
						const smartObjectsData = this.getNodeParameter(
							'videoSmartObjects.items',
							i,
							[],
						) as Array<{
							uuid: string;
							assetUrl: string;
							fit: string;
							additionalOptions?: AssetPlacementOptions;
						}>;
						body.mockup_uuid = mockupUuid;
						body.smart_objects = smartObjectsData.map((so) => {
							const asset: Record<string, unknown> = { url: so.assetUrl, fit: so.fit };
							if (so.additionalOptions) {
								addAssetPlacement(asset, so.additionalOptions);
							}
							return { uuid: so.uuid, asset };
						});
					}

					const video: Record<string, unknown> = {};
					if (videoOptions.durationSeconds !== undefined) {
						video.duration_seconds = videoOptions.durationSeconds;
					}
					if (videoOptions.audio !== undefined) {
						video.audio = videoOptions.audio;
					}
					if (videoOptions.motion) {
						video.motion = videoOptions.motion;
					}
					if (videoOptions.advancedModel) {
						video.advanced_model = videoOptions.advancedModel;
					}
					if (Object.keys(video).length > 0) {
						body.video = video;
					}
					if (videoWebhookUrl) {
						body.webhook = { url: videoWebhookUrl };
					}

					const accepted = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/renders/video',
							body,
							json: true,
						},
					);

					const waitForCompletion = getOptionalField.call(
						this,
						'videoOptions',
						'videoWaitForCompletion',
						i,
						false,
					) as boolean;

					if (waitForCompletion && accepted?.job_id) {
						const timeout = getOptionalField.call(
							this,
							'videoOptions',
							'videoPollTimeout',
							i,
							300,
						) as number;
						const job = await pollJob.call(this, accepted.job_id as string, timeout);
						const out: IDataObject = { ...(job as IDataObject) };
						if (job?.result_url) {
							out.resultUrl = job.result_url;
						}
						returnData.push({ json: out, pairedItem: { item: i } });
					} else {
						returnData.push({
							json: accepted as IDataObject,
							pairedItem: { item: i },
						});
					}
				}

				// ========================================
				// GET JOB
				// ========================================
				else if (operation === 'getJob') {
					const jobId = this.getNodeParameter('jobId', i) as string;
					const waitForCompletion = getOptionalField.call(
						this,
						'jobOptions',
						'jobWaitForCompletion',
						i,
						false,
					) as boolean;

					let job: IDataObject;
					if (waitForCompletion) {
						const timeout = getOptionalField.call(this, 'jobOptions', 'jobPollTimeout', i, 300) as number;
						job = (await pollJob.call(this, jobId, timeout)) as IDataObject;
					} else {
						job = (await this.helpers.httpRequestWithAuthentication.call(this, 'sudoMockApi', {
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/jobs/${jobId}`,
							json: true,
						})) as IDataObject;
					}

					// Surface the result for convenience: result_url (render/video) or mockup_uuid (upload).
					const out: IDataObject = { ...job };
					if (job.kind === 'upload' && job.mockup_uuid) {
						out.resultMockupUuid = job.mockup_uuid;
					} else if (job.result_url) {
						out.resultUrl = job.result_url;
					}

					returnData.push({ json: out, pairedItem: { item: i } });
				}

				// ========================================
				// LIST JOBS
				// ========================================
				else if (operation === 'listJobs') {
					const filters = this.getNodeParameter('listJobsFilters', i, {}) as {
						kind?: string;
						mockupUuid?: string;
						limit?: number;
						cursor?: string;
					};
					const qs: IDataObject = {};
					if (filters.kind) {
						qs.kind = filters.kind;
					}
					if (filters.mockupUuid) {
						qs.mockup_uuid = filters.mockupUuid;
					}
					if (filters.limit !== undefined) {
						qs.limit = filters.limit;
					}
					if (filters.cursor) {
						qs.cursor = filters.cursor;
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/jobs',
							qs,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: LIST ENDPOINTS
				// ========================================
				else if (operation === 'webhookList') {
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/webhook-endpoints',
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: EVENTS FEED
				// ========================================
				else if (operation === 'webhookEventsFeed') {
					const filters = this.getNodeParameter('webhookEventsFilters', i, {}) as {
						status?: string;
						eventType?: string;
						limit?: number;
					};
					const qs: IDataObject = {};
					if (filters.status) {
						qs.status = filters.status;
					}
					if (filters.eventType) {
						qs.event_type = filters.eventType;
					}
					if (filters.limit !== undefined) {
						qs.limit = filters.limit;
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/webhook-endpoints/events',
							qs,
							json: true,
						},
					);
					returnData.push({
						json: { deliveries: response } as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: GET ENDPOINT
				// ========================================
				else if (operation === 'webhookGet') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: CREATE ENDPOINT
				// ========================================
				else if (operation === 'webhookCreate') {
					const url = this.getNodeParameter('webhookEndpointUrl', i) as string;
					const events = getOptionalField.call(
						this,
						'webhookCreateFields',
						'webhookEvents',
						i,
						[],
					) as string[];
					const description = getOptionalField.call(
						this,
						'webhookCreateFields',
						'webhookDescription',
						i,
						'',
					) as string;
					const eventNaming = this.getNodeParameter('webhookEventNaming', i, 'current') as string;
					const body: Record<string, unknown> = { url };
					if (description) {
						body.description = description;
					}
					if (events.length > 0) {
						body.event_types = events;
					}
					// Pinned explicitly, like the trigger's endpoint, so what a receiver
					// gets never depends on the server default. A workflow saved before
					// the option existed pins to 'current', which is what the API gave it.
					body.event_naming = eventNaming;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: 'https://api.sudomock.com/api/v1/webhook-endpoints',
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: UPDATE ENDPOINT
				// ========================================
				else if (operation === 'webhookUpdate') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const events = getOptionalField.call(
						this,
						'webhookUpdateFields',
						'webhookEvents',
						i,
						[],
					) as string[];
					const updateFields = this.getNodeParameter('webhookUpdateFields', i, {}) as {
						url?: string;
						description?: string;
						enabled?: boolean;
						eventNaming?: string;
					};
					const body: Record<string, unknown> = {};
					if (updateFields.url) {
						body.url = updateFields.url;
					}
					if (updateFields.description !== undefined) {
						body.description = updateFields.description;
					}
					if (updateFields.enabled !== undefined) {
						body.enabled = updateFields.enabled;
					}
					if (events.length > 0) {
						body.event_types = events;
					}
					// Only an explicit choice re-pins; an update that leaves the field out
					// keeps whatever spelling the endpoint already delivers.
					if (updateFields.eventNaming) {
						body.event_naming = updateFields.eventNaming;
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'PATCH',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}`,
							body,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: DELETE ENDPOINT
				// ========================================
				else if (operation === 'webhookDelete') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					await this.helpers.httpRequestWithAuthentication.call(this, 'sudoMockApi', {
						method: 'DELETE',
						url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}`,
					});
					returnData.push({
						json: {
							success: true,
							message: 'Webhook endpoint deleted successfully',
							webhookId,
							statusCode: 204,
						} as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: ROTATE SECRET
				// ========================================
				else if (operation === 'webhookRotateSecret') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}/rotate-secret`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: SEND TEST
				// ========================================
				else if (operation === 'webhookTest') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}/test`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: LIST DELIVERIES
				// ========================================
				else if (operation === 'webhookListDeliveries') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const filters = this.getNodeParameter('webhookDeliveriesFilters', i, {}) as {
						status?: string;
						eventType?: string;
						limit?: number;
					};
					const qs: IDataObject = {};
					if (filters.status) {
						qs.status = filters.status;
					}
					if (filters.eventType) {
						qs.event_type = filters.eventType;
					}
					if (filters.limit !== undefined) {
						qs.limit = filters.limit;
					}
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}/deliveries`,
							qs,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: REPLAY DELIVERY
				// ========================================
				else if (operation === 'webhookReplayDelivery') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const deliveryId = this.getNodeParameter('webhookDeliveryId', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}/deliveries/${deliveryId}/replay`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// WEBHOOK: REPLAY FAILED DELIVERIES
				// ========================================
				else if (operation === 'webhookReplayFailed') {
					const webhookId = this.getNodeParameter('webhookId', i) as string;
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'POST',
							url: `https://api.sudomock.com/api/v1/webhook-endpoints/${webhookId}/deliveries/replay-failed`,
							json: true,
						},
					);
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// GET ACCOUNT INFO
				// ========================================
				else if (operation === 'getAccountInfo') {
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: 'https://api.sudomock.com/api/v1/me',
							json: true,
						},
					);

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// LIST MOCKUPS
				// ========================================
				else if (operation === 'listMockups') {
					const returnAll = this.getNodeParameter('returnAll', i) as boolean;
					const additionalOptions = this.getNodeParameter('additionalOptions', i, {}) as {
						name?: string;
						created_after?: string;
						created_before?: string;
						sort?: string;
						order?: string;
					};

					let allMockups: IDataObject[] = [];
					let offset = 0;
					const limit = returnAll ? 100 : (this.getNodeParameter('limit', i) as number);

					do {
						// Build query parameters
						const queryParams: Record<string, string> = {
							limit: limit.toString(),
							offset: offset.toString(),
						};

						if (additionalOptions.name) {
							queryParams.name = additionalOptions.name;
						}
						if (additionalOptions.created_after) {
							queryParams.created_after = additionalOptions.created_after;
						}
						if (additionalOptions.created_before) {
							queryParams.created_before = additionalOptions.created_before;
						}
						if (additionalOptions.sort) {
							queryParams.sort = additionalOptions.sort;
						}
						if (additionalOptions.order) {
							queryParams.order = additionalOptions.order;
						}

						const response = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'sudoMockApi',
							{
								method: 'GET',
								url: 'https://api.sudomock.com/api/v1/psd-mockups',
								qs: queryParams,
								json: true,
							},
						);

						const mockups = response.data?.mockups || [];
						allMockups = allMockups.concat(mockups);

						if (!returnAll || mockups.length < limit) {
							break;
						}

						offset += limit;
					} while (returnAll);

					// Return all mockups as separate items
					allMockups.forEach((mockup) => {
						returnData.push({
							json: mockup as IDataObject,
							pairedItem: { item: i },
						});
					});
				}

				// ========================================
				// GET MOCKUP
				// ========================================
				else if (operation === 'getMockup') {
					const mockupUuid = this.getNodeParameter('getMockupUuid', i) as string;

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/psd-mockups/${mockupUuid}`,
							json: true,
						},
					);

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// GET MOCKUP LAYERS
				// ========================================
				else if (operation === 'getMockupLayers') {
					const mockupUuid = this.getNodeParameter('getMockupUuid', i) as string;

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'GET',
							url: `https://api.sudomock.com/api/v1/psd-mockups/${mockupUuid}/layers`,
							json: true,
						},
					);

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// UPDATE MOCKUP
				// ========================================
				else if (operation === 'updateMockup') {
					const mockupUuid = this.getNodeParameter('updateMockupUuid', i) as string;
					const newName = this.getNodeParameter('newName', i) as string;

					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'sudoMockApi',
						{
							method: 'PATCH',
							url: `https://api.sudomock.com/api/v1/psd-mockups/${mockupUuid}`,
							body: {
								name: newName,
							},
							json: true,
						},
					);

					returnData.push({
						json: response,
						pairedItem: { item: i },
					});
				}

				// ========================================
				// DELETE MOCKUP
				// ========================================
				else if (operation === 'deleteMockup') {
					const mockupUuid = this.getNodeParameter('deleteMockupUuid', i) as string;

					await this.helpers.httpRequestWithAuthentication.call(this, 'sudoMockApi', {
						method: 'DELETE',
						url: `https://api.sudomock.com/api/v1/psd-mockups/${mockupUuid}`,
						// No json: true - DELETE returns 204 No Content (no body)
					});

					// Create manual success response for 204 No Content
					returnData.push({
						json: {
							success: true,
							message: 'Mockup deleted successfully',
							mockupUuid: mockupUuid,
							statusCode: 204,
						} as IDataObject,
						pairedItem: { item: i },
					});
				}
			} catch (caught) {
				const error = caught as Error & {
					statusCode?: number;
					response?: {
						headers?: Record<string, string>;
						body?: {
							error?: { type?: string; resource?: string; current?: number; limit?: number };
						};
					};
				};
				// Enhanced rate limit error handling
				if (error.statusCode === 429) {
					const headers = error.response?.headers || {};
					const retryAfter = headers['retry-after'] || headers['Retry-After'] || '60';
					const rateLimitReset = headers['ratelimit-reset'] || headers['RateLimit-Reset'];
					const errorBody = error.response?.body?.error || {};
					const errorType = errorBody.type;

					// Construct user-friendly error message
					let errorMessage = '';
					if (errorType === 'concurrent_limit_exceeded') {
						const resource = errorBody.resource?.replace('concurrent-', '') || 'request';
						errorMessage = `Concurrent ${resource} limit reached (${errorBody.current}/${errorBody.limit}). Please wait ${retryAfter} seconds and try again.`;
					} else {
						errorMessage = `Rate limit exceeded (${errorBody.limit} requests/minute). Please retry after ${retryAfter} seconds.`;
					}

					if (this.continueOnFail()) {
						returnData.push({
							json: {
								error: errorMessage,
								operation,
								statusCode: 429,
								retryAfter: parseInt(retryAfter),
								rateLimitReset: rateLimitReset ? parseInt(rateLimitReset) : undefined,
								errorType: errorType || 'rate_limit_exceeded',
								errorDetails: errorBody,
							} as IDataObject,
							pairedItem: { item: i },
						});
						continue;
					}
					throw new NodeApiError(this.getNode(), caught as JsonObject, {
						message: errorMessage,
						httpCode: '429',
						itemIndex: i,
					});
				}

				// Handle other errors
				if (this.continueOnFail()) {
					const errorMessage = error instanceof Error ? error.message : 'Unknown error';
					returnData.push({
						json: {
							error: errorMessage,
							operation,
							statusCode: error.statusCode,
						} as IDataObject,
						pairedItem: { item: i },
					});
					continue;
				}
				// NodeApiError for HTTP errors, NodeOperationError for non-HTTP logic errors
				if (error.statusCode) {
					throw new NodeApiError(this.getNode(), (error.response?.body ?? error) as JsonObject, {
						httpCode: String(error.statusCode),
						itemIndex: i,
					});
				}
				throw new NodeOperationError(
					this.getNode(),
					error instanceof Error ? error : new Error('Unknown error'),
					{
						itemIndex: i,
					},
				);
			}
		}

		return [returnData];
	}
}
