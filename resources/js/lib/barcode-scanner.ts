import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { pickCode } from '@/lib/scanned-code';
import type { ScannedCode } from '@/lib/scanned-code';

type Area = { x: number; y: number; width: number; height: number };
type Decode = (image: ImageData) => Promise<string[]>;

// One decode only tolerates a few degrees of tilt, so each read works through these.
const ANGLES = [0, 8, -8, 16, -16];

const ATTEMPT_GAP_MS = 80;
const STALL_TIMEOUT_MS = 20_000;

export class DecoderLoadError extends Error {}

let wasm: ArrayBuffer | undefined;

// Shared while in flight: a purge by one load would leave another decoding with the library's default CDN wasm.
let loading: Promise<Decode> | undefined;

/**
 * Loads the barcode decoder on first use. Throws DecoderLoadError when it fails or stalls; calling again retries, except
 * that a stalled library import stays pending until the browser gives up on it.
 */
export function loadDecoder(): Promise<Decode> {
    loading ??= loadInTime().finally(() => {
        loading = undefined;
    });

    return loading;
}

async function loadInTime(): Promise<Decode> {
    const controller = new AbortController();
    const giveUp = () => controller.abort();
    let timer = setTimeout(giveUp, STALL_TIMEOUT_MS);
    const restartTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(giveUp, STALL_TIMEOUT_MS);
    };

    try {
        return await importDecoder(controller.signal, restartTimer);
    } catch (error) {
        throw new DecoderLoadError(undefined, { cause: error });
    } finally {
        clearTimeout(timer);
    }
}

// Fetched here, not by the library, so a stalled request can be aborted: browsers queue a retry of the same URL behind it.
async function fetchWasm(
    signal: AbortSignal,
    onProgress: () => void,
): Promise<ArrayBuffer> {
    const response = await fetch(wasmUrl, { signal });

    if (!response.ok) {
        throw new Error(`The decoder answered ${response.status}`);
    }

    const body = response.body?.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
            transform(chunk, controller) {
                onProgress();
                controller.enqueue(chunk);
            },
        }),
    );

    return new Response(body).arrayBuffer();
}

async function importDecoder(
    signal: AbortSignal,
    onProgress: () => void,
): Promise<Decode> {
    const stalled = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Timed out')));
    });
    const { prepareZXingModule, purgeZXingModule, readBarcodes } =
        await Promise.race([import('zxing-wasm/reader'), stalled]);
    onProgress();

    wasm ??= await fetchWasm(signal, onProgress);

    try {
        await Promise.race([
            prepareZXingModule({
                // The library fetches its wasm from a CDN unless told where it is.
                overrides: { wasmBinary: wasm, locateFile },
                fireImmediately: true,
            }),
            stalled,
        ]);
    } catch (error) {
        // The library keeps a failed or stalled load, so without this a retry gets the same one.
        purgeZXingModule();
        wasm = undefined;

        throw error;
    }

    return async (image) => {
        const codes = await readBarcodes(image, {
            formats: ['Code39', 'Code128', 'DataMatrix', 'QRCode'],
        });

        return codes.map(({ text }) => text);
    };
}

// Declared once: the library reuses its loaded module only for the same overrides.
function locateFile(): string {
    return wasmUrl;
}

/** Opens the rear camera in `video` and keeps it on until `signal` aborts. */
export async function openCamera(
    video: HTMLVideoElement,
    signal: AbortSignal,
): Promise<MediaStreamTrack> {
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
            facingMode: 'environment',
            width: { ideal: 2560 },
            height: { ideal: 1440 },
        },
    });
    const stop = () => stream.getTracks().forEach((track) => track.stop());

    if (signal.aborted) {
        stop();
    }

    signal.throwIfAborted();
    signal.addEventListener('abort', stop);

    video.srcObject = stream;
    await video.play();
    signal.throwIfAborted();

    return stream.getVideoTracks()[0];
}

/** The part of the video's own pixels that shows under `guide`, for a video displayed with object-fit: cover. */
export function guideArea(video: HTMLVideoElement, guide: Element): Area {
    const view = video.getBoundingClientRect();
    const box = guide.getBoundingClientRect();
    const scale = Math.max(
        view.width / video.videoWidth,
        view.height / video.videoHeight,
    );
    const hiddenX = (video.videoWidth * scale - view.width) / 2;
    const hiddenY = (video.videoHeight * scale - view.height) / 2;

    return {
        x: (box.x - view.x + hiddenX) / scale,
        y: (box.y - view.y + hiddenY) / scale,
        width: box.width / scale,
        height: box.height / scale,
    };
}

function drawTilted(
    context: CanvasRenderingContext2D,
    source: CanvasImageSource,
    area: Area,
    angle: number,
    maxSize: number,
): ImageData {
    const scale = Math.min(1, maxSize / Math.max(area.width, area.height));
    const width = area.width * scale;
    const height = area.height * scale;
    const radians = (angle * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.abs(Math.sin(radians));
    const { canvas } = context;

    canvas.width = Math.round(width * cos + height * sin);
    canvas.height = Math.round(width * sin + height * cos);
    context.fillStyle = 'gray';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(radians);
    context.drawImage(
        source,
        area.x,
        area.y,
        area.width,
        area.height,
        -width / 2,
        -height / 2,
        width,
        height,
    );

    return context.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Looks for a code once at each angle. A VIN returns at once; a lot ID waits for the remaining angles, in case the same
 * picture also holds a VIN. `area` is read per attempt, so a live video gives a fresh frame each time.
 */
export async function readCode(
    decode: Decode,
    source: CanvasImageSource,
    area: () => Area,
    maxSize: number,
    signal: AbortSignal,
): Promise<ScannedCode | null> {
    const context = document
        .createElement('canvas')
        .getContext('2d', { willReadFrequently: true })!;
    let lotId: ScannedCode | null = null;

    for (const angle of ANGLES) {
        const code = pickCode(
            await decode(drawTilted(context, source, area(), angle, maxSize)),
        );

        signal.throwIfAborted();

        if (code?.field === 'vin') {
            return code;
        }

        lotId ??= code;

        await new Promise((resolve) => setTimeout(resolve, ATTEMPT_GAP_MS));
        signal.throwIfAborted();
    }

    return lotId;
}
