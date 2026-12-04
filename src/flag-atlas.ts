/**
 * Single 2048x2048 WebGL2 texture atlas for all country flags (64x32 slots = up to 2048 flags).
 * Eliminates per-unit Canvas2D flag sprite caches and PixiJS texture pools.
 */

export const FLAG_ATLAS_SIZE = 2048;
export const FLAG_SLOT_W = 64;
export const FLAG_SLOT_H = 32;
export const FLAG_COLS = FLAG_ATLAS_SIZE / FLAG_SLOT_W; // 32
export const FLAG_ROWS = FLAG_ATLAS_SIZE / FLAG_SLOT_H; // 64
export const MAX_FLAG_SLOTS = FLAG_COLS * FLAG_ROWS; // 2048
export const MAX_COUNTRIES = 2048;

export class FlagAtlas {
	readonly texture: WebGLTexture;
	readonly rectTexture: WebGLTexture;
	private gl: WebGL2RenderingContext;
	private rects = new Float32Array(MAX_COUNTRIES * 4);
	private uploaded = new Map<number, string>();
	private rectsDirty = true;
	private scratch: HTMLCanvasElement;
	private scratchCtx: CanvasRenderingContext2D | null;

	constructor(gl: WebGL2RenderingContext) {
		this.gl = gl;
		const tex = gl.createTexture();
		if (!tex) throw new Error("Failed to create flag atlas texture");
		this.texture = tex;
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA8,
			FLAG_ATLAS_SIZE,
			FLAG_ATLAS_SIZE,
			0,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			null,
		);

		const rectTex = gl.createTexture();
		if (!rectTex) throw new Error("Failed to create flag rect lookup texture");
		this.rectTexture = rectTex;
		gl.bindTexture(gl.TEXTURE_2D, rectTex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.RGBA32F,
			MAX_COUNTRIES,
			1,
			0,
			gl.RGBA,
			gl.FLOAT,
			this.rects,
		);

		this.scratch = document.createElement("canvas");
		this.scratch.width = FLAG_SLOT_W;
		this.scratch.height = FLAG_SLOT_H;
		this.scratchCtx = this.scratch.getContext("2d");
	}

	/** Upload a loaded flag image/canvas into `countryId`'s atlas slot if changed. */
	upload(
		countryId: number,
		source: HTMLImageElement | HTMLCanvasElement | null | undefined,
		stamp = "",
	): boolean {
		if (!source || countryId <= 0 || countryId >= MAX_COUNTRIES) return false;
		if ("complete" in source && !source.complete) return false;
		const w = "naturalWidth" in source ? source.naturalWidth : source.width;
		const h = "naturalHeight" in source ? source.naturalHeight : source.height;
		if (!(w > 0 && h > 0)) return false;

		const key =
			stamp ||
			("currentSrc" in source
				? `${source.currentSrc || source.src}:${w}x${h}`
				: `${w}x${h}:${(source as { renderVersion?: unknown }).renderVersion ?? ""}`);
		if (this.uploaded.get(countryId) === key) return false;

		const slot = countryId % MAX_FLAG_SLOTS;
		const col = slot % FLAG_COLS;
		const row = Math.floor(slot / FLAG_COLS);
		const x = col * FLAG_SLOT_W;
		const y = row * FLAG_SLOT_H;

		const ctx = this.scratchCtx;
		if (!ctx) return false;
		ctx.clearRect(0, 0, FLAG_SLOT_W, FLAG_SLOT_H);
		// Draw with 1px inner pad to prevent bleeding across adjacent atlas slots
		ctx.drawImage(source, 1, 1, FLAG_SLOT_W - 2, FLAG_SLOT_H - 2);

		const gl = this.gl;
		gl.bindTexture(gl.TEXTURE_2D, this.texture);
		gl.texSubImage2D(
			gl.TEXTURE_2D,
			0,
			x,
			y,
			FLAG_SLOT_W,
			FLAG_SLOT_H,
			gl.RGBA,
			gl.UNSIGNED_BYTE,
			this.scratch,
		);

		// Store normalized UV rect (inset by 1.5px to sample strictly inside the flag)
		const inv = 1 / FLAG_ATLAS_SIZE;
		const off = countryId * 4;
		this.rects[off] = (x + 1.5) * inv;
		this.rects[off + 1] = (y + 1.5) * inv;
		this.rects[off + 2] = (FLAG_SLOT_W - 3) * inv;
		this.rects[off + 3] = (FLAG_SLOT_H - 3) * inv;
		this.uploaded.set(countryId, key);
		this.rectsDirty = true;
		return true;
	}

	invalidate(countryId?: number) {
		if (countryId == null) {
			this.uploaded.clear();
		} else {
			this.uploaded.delete(countryId);
		}
	}

	flushRects() {
		if (!this.rectsDirty) return;
		this.rectsDirty = false;
		const gl = this.gl;
		gl.bindTexture(gl.TEXTURE_2D, this.rectTexture);
		gl.texSubImage2D(
			gl.TEXTURE_2D,
			0,
			0,
			0,
			MAX_COUNTRIES,
			1,
			gl.RGBA,
			gl.FLOAT,
			this.rects,
		);
	}

	destroy() {
		this.gl.deleteTexture(this.texture);
		this.gl.deleteTexture(this.rectTexture);
		this.uploaded.clear();
		this.scratch.width = 0;
		this.scratch.height = 0;
	}
}
