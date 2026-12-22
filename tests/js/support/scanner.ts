import { vi } from 'vite-plus/test';
import { readBarcodes } from 'zxing-wasm/reader';

type Codes = Awaited<ReturnType<typeof readBarcodes>>;

/** What the decoder finds on each attempt, then nothing. Needs `zxing-wasm/reader` mocked. */
export function decoderFinds(...attempts: string[][]) {
    const decode = vi.mocked(readBarcodes).mockReset().mockResolvedValue([]);

    for (const texts of attempts) {
        decode.mockResolvedValueOnce(texts.map((text) => ({ text })) as Codes);
    }
}

export function fakeTrack(capabilities = {}) {
    return Object.assign(new EventTarget(), {
        stop: vi.fn(),
        getCapabilities: () => capabilities,
        applyConstraints: vi.fn().mockResolvedValue(undefined),
    });
}

export function streamOf(track: ReturnType<typeof fakeTrack>) {
    return { getTracks: () => [track], getVideoTracks: () => [track] };
}

export function stubScanner() {
    const getUserMedia = vi.fn();
    const rotate = vi.fn();

    Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia },
        configurable: true,
    });
    vi.stubGlobal('fetch', () =>
        Promise.resolve(new Response(new ArrayBuffer(8))),
    );
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        canvas: {},
        fillRect: vi.fn(),
        translate: vi.fn(),
        rotate,
        drawImage: vi.fn(),
        getImageData: vi.fn(),
    } as unknown as RenderingContext);

    return { getUserMedia, rotate };
}

export function removeCamera() {
    Reflect.deleteProperty(navigator, 'mediaDevices');
}
