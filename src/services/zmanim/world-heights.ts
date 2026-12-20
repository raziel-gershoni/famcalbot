// The Copernicus DEM GLO-90 height at one point anywhere (spec docs/superpowers/specs/2026-12-20-heights-abroad-design.md
// §5 step 3): the pixel that holds the point, read from the public bucket `copernicus-dem-90m` (no account; one 1 x 1
// degree Cloud Optimized GeoTIFF per tile, Copernicus_DSM_COG_30_<N|S><lat>_00_<E|W><lon>_00_DEM) with range requests.
// The last step of a place abroad's height (abroad-height.ts), asked only when a place is saved or filled, never on a hot
// path. Every request goes through the one retry loop (fetchAndReadWithRetry), its body read in the attempt; nothing is
// kept between lookups (no tile cache: saves are rare, and the heap is capped). A tile the bucket does not have (404: the
// tile is all sea) is no height. Server only; Israel's heights are the stored map's (heights.ts).

import type { BaseClient } from 'geotiff';
import { APP_ORIGIN, BRAND_NAME } from '../../config/brand';
import { HttpStatusError, fetchAndReadWithRetry } from '../../utils/fetch-retry';
import type { Coordinates } from './elevation-grid';

const BUCKET = 'https://copernicus-dem-90m.s3.amazonaws.com';
/** The User-Agent of the height lookups (the bucket's and Wikidata's), naming the app as MET's does. */
export const HEIGHTS_USER_AGENT = `${BRAND_NAME}/1.0 (+${APP_ORIGIN})`;
/** A point on a pixel's edge is in the pixel that edge opens, whatever the floating point makes of the division (height-map.ts). */
const EDGE_EPSILON = 1e-9;
/** GLO-90's own no-data value, and anything below the Dead Sea's shore: no height. */
const NO_DATA_BELOW = -1000;

const pad = (value: number, width: number) => String(Math.abs(value)).padStart(width, '0');

/** The GLO-90 tile that holds `point`: whole degrees down, N/S and E/W. */
export function glo90TileName(point: Coordinates): string {
  const latitude = Math.floor(point.latitude);
  const longitude = Math.floor(point.longitude);
  return `Copernicus_DSM_COG_30_${latitude < 0 ? 'S' : 'N'}${pad(latitude, 2)}_00_${longitude < 0 ? 'W' : 'E'}${pad(longitude, 3)}_00_DEM`;
}

/** A tile's grid: its top-left corner, its pixel size (y negative: rows go south) and its size in pixels. */
export interface TileGrid {
  originX: number;
  originY: number;
  resolutionX: number;
  resolutionY: number;
  width: number;
  height: number;
}

/** The pixel of `grid` that holds `point`, clamped into the tile. */
export function pixelOf(grid: TileGrid, point: Coordinates): { x: number; y: number } {
  const clamp = (value: number, size: number) => Math.min(size - 1, Math.max(0, value));
  return {
    x: clamp(Math.floor((point.longitude - grid.originX) / grid.resolutionX + EDGE_EPSILON), grid.width),
    y: clamp(Math.floor((point.latitude - grid.originY) / grid.resolutionY + EDGE_EPSILON), grid.height),
  };
}

type GeoTiff = typeof import('geotiff');
/**
 * geotiff, loaded on the first map read and not with this module: the pause, the zman clock and the summaries import
 * this file (through place.ts), so a library that cannot load is one failed map step there, not a module that fails.
 */
let geotiff: Promise<GeoTiff> | null = null;
const loadGeotiff = (): Promise<GeoTiff> =>
  (geotiff ??= import('geotiff').catch(error => {
    geotiff = null;
    throw error;
  }));

/** A client for geotiff whose requests (a byte range each) go through the retry loop, with our User-Agent. */
function retryingClient(lib: GeoTiff, url: string): BaseClient {
  /** A response geotiff reads: the status, the headers and the body, read whole in the retried attempt. */
  class ReadResponse extends lib.BaseResponse {
    constructor(
      private readonly statusCode: number,
      private readonly headers: Headers,
      private readonly body: ArrayBuffer,
    ) {
      super();
    }
    get ok(): boolean {
      return this.statusCode >= 200 && this.statusCode < 300;
    }
    get status(): number {
      return this.statusCode;
    }
    getHeader(name: string): string | undefined {
      return this.headers.get(name) ?? undefined;
    }
    async getData(): Promise<ArrayBuffer> {
      return this.body;
    }
  }
  class RetryingClient extends lib.BaseClient {
    async request(options: RequestInit = {}): Promise<ReadResponse> {
      const headers = new Headers(options.headers);
      headers.set('User-Agent', HEIGHTS_USER_AGENT);
      const { status, responseHeaders, body } = await fetchAndReadWithRetry(
        this.url,
        { ...options, headers },
        async response => ({ status: response.status, responseHeaders: response.headers, body: await response.arrayBuffer() }),
        { label: '[heights-abroad]' },
      );
      return new ReadResponse(status, responseHeaders, body);
    }
  }
  return new RetryingClient(url);
}

/**
 * The GLO-90 height of the pixel that holds `point`, in whole metres; null where the bucket has no tile (404: all sea)
 * or the pixel has no data. Throws what the bucket or the file throws otherwise (the caller logs it, never with the
 * point: an error from here names no URL).
 */
export async function heightAtPoint(point: Coordinates): Promise<number | null> {
  const name = glo90TileName(point);
  try {
    const lib = await loadGeotiff();
    const tiff = await lib.fromCustomClient(retryingClient(lib, `${BUCKET}/${name}/${name}.tif`));
    const image = await tiff.getImage();
    const [originX, originY] = image.getOrigin();
    const [resolutionX, resolutionY] = image.getResolution();
    const { x, y } = pixelOf({ originX, originY, resolutionX, resolutionY, width: image.getWidth(), height: image.getHeight() }, point);
    const [band] = (await image.readRasters({ window: [x, y, x + 1, y + 1] })) as unknown as [ArrayLike<number>];
    const metres = band[0];
    return Number.isFinite(metres) && metres > NO_DATA_BELOW ? Math.round(metres) : null;
  } catch (error) {
    if (error instanceof HttpStatusError && error.status === 404) return null;
    // A refusal keeps its status; anything else is named by its kind only (a library's message could hold the URL).
    if (error instanceof HttpStatusError) throw error;
    throw new Error(`the height map could not be read (${error instanceof Error ? error.name : typeof error})`);
  }
}
