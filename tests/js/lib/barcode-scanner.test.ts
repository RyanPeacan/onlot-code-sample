import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vite-plus/test';
import { guideArea } from '@/lib/barcode-scanner';

const library = vi.hoisted(() => ({
    prepareZXingModule: vi.fn(),
    purgeZXingModule: vi.fn(),
    readBarcodes: vi.fn(),
}));
const fetchWasm = vi.fn();

vi.mock('zxing-wasm/reader', () => library);

beforeEach(() => {
    vi.resetAllMocks();
    fetchWasm.mockImplementation(() =>
        Promise.resolve(new Response(new ArrayBuffer(8))),
    );
    vi.stubGlobal('fetch', fetchWasm);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function at(x: number, y: number, width: number, height: number) {
    const element = document.createElement('video');
    element.getBoundingClientRect = () => new DOMRect(x, y, width, height);

    return element;
}

describe('guideArea', () => {
    it.each([
        ['landscape', 1600, 900, { x: 500, y: 225, width: 600, height: 450 }],
        [
            'portrait',
            900,
            1200,
            { x: 225, y: 431.25, width: 450, height: 337.5 },
        ],
    ])(
        'maps the guide onto a %s video cropped to fill the view',
        (_, videoWidth, videoHeight, expected) => {
            const video = at(10, 20, 400, 300);
            Object.defineProperties(video, {
                videoWidth: { value: videoWidth },
                videoHeight: { value: videoHeight },
            });

            const area = guideArea(video, at(110, 95, 200, 150));

            for (const [key, value] of Object.entries(expected)) {
                expect(area[key as keyof typeof area]).toBeCloseTo(value);
            }
        },
    );
});

describe('loadDecoder', () => {
    let scanner: typeof import('@/lib/barcode-scanner');

    beforeEach(async () => {
        vi.resetModules();
        scanner = await import('@/lib/barcode-scanner');
    });

    async function expectToGiveUp() {
        vi.useFakeTimers();
        const load = expect(scanner.loadDecoder()).rejects.toBeInstanceOf(
            scanner.DecoderLoadError,
        );
        await vi.advanceTimersByTimeAsync(20_000);
        await load;
    }

    it('loads the wasm from our own build', async () => {
        await scanner.loadDecoder();

        const ours = expect.stringMatching(/^\/.*zxing_reader.*\.wasm/);
        const { overrides } = library.prepareZXingModule.mock.calls[0][0];

        expect(fetchWasm).toHaveBeenCalledExactlyOnceWith(
            ours,
            expect.anything(),
        );
        expect(overrides.wasmBinary.byteLength).toBe(8);
        expect(overrides.locateFile('zxing_reader.wasm', '')).toEqual(ours);
    });

    it('downloads the wasm once', async () => {
        await Promise.all([scanner.loadDecoder(), scanner.loadDecoder()]);
        await scanner.loadDecoder();

        expect(fetchWasm).toHaveBeenCalledOnce();
    });

    it('forgets a failed load so the next call can succeed', async () => {
        library.prepareZXingModule.mockRejectedValueOnce(new Error());

        await expect(scanner.loadDecoder()).rejects.toBeInstanceOf(
            scanner.DecoderLoadError,
        );
        expect(library.purgeZXingModule).toHaveBeenCalledOnce();
        await expect(scanner.loadDecoder()).resolves.toBeTypeOf('function');
    });

    it('fails on an error response and downloads again on a retry', async () => {
        fetchWasm.mockResolvedValueOnce(new Response(null, { status: 503 }));

        await expect(scanner.loadDecoder()).rejects.toBeInstanceOf(
            scanner.DecoderLoadError,
        );
        await expect(scanner.loadDecoder()).resolves.toBeTypeOf('function');
        expect(fetchWasm).toHaveBeenCalledTimes(2);
    });

    it('aborts a stalled download so a retry sends a new one', async () => {
        fetchWasm.mockImplementationOnce(
            (_, { signal }: { signal: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () =>
                        reject(new Error('Aborted')),
                    );
                }),
        );

        await expectToGiveUp();

        await expect(scanner.loadDecoder()).resolves.toBeTypeOf('function');
        expect(fetchWasm).toHaveBeenCalledTimes(2);
    });

    function downloadInChunks(gapsMs: number[]) {
        fetchWasm.mockImplementationOnce(
            (_, { signal }: { signal: AbortSignal }) => {
                const body = new ReadableStream({
                    async start(controller) {
                        signal.addEventListener('abort', () =>
                            controller.error(new Error('Aborted')),
                        );

                        for (const gap of gapsMs) {
                            await new Promise((resolve) =>
                                setTimeout(resolve, gap),
                            );

                            if (signal.aborted) {
                                return;
                            }

                            controller.enqueue(new Uint8Array(4));
                        }

                        controller.close();
                    },
                });

                return Promise.resolve(new Response(body));
            },
        );
    }

    it('lets a slow download finish while data keeps arriving', async () => {
        vi.useFakeTimers();
        downloadInChunks([15_000, 15_000, 15_000]);

        const load = scanner.loadDecoder();
        load.catch(() => {});
        await vi.advanceTimersByTimeAsync(45_000);

        await expect(load).resolves.toBeTypeOf('function');
        const { overrides } = library.prepareZXingModule.mock.calls[0][0];
        expect(overrides.wasmBinary.byteLength).toBe(12);
    });

    it('gives the download its full time after a slow library import', async () => {
        const importing = Promise.withResolvers<typeof library>();
        vi.doMock('zxing-wasm/reader', () => importing.promise);
        vi.useFakeTimers();
        downloadInChunks([15_000]);

        const load = scanner.loadDecoder();
        load.catch(() => {});
        await vi.advanceTimersByTimeAsync(15_000);
        importing.resolve(library);
        await vi.waitFor(() => expect(fetchWasm).toHaveBeenCalled());
        await vi.advanceTimersByTimeAsync(15_000);

        await expect(load).resolves.toBeTypeOf('function');
    });

    it('gives up on a download that stalls part way', async () => {
        vi.useFakeTimers();
        downloadInChunks([15_000, 60_000]);

        const load = expect(scanner.loadDecoder()).rejects.toBeInstanceOf(
            scanner.DecoderLoadError,
        );
        await vi.advanceTimersByTimeAsync(35_000);
        await load;

        await expect(scanner.loadDecoder()).resolves.toBeTypeOf('function');
        expect(fetchWasm).toHaveBeenCalledTimes(2);
    });

    it('gives up on a load that stalls and forgets it so a retry starts afresh', async () => {
        library.prepareZXingModule.mockReturnValueOnce(new Promise(() => {}));

        await expectToGiveUp();

        expect(library.purgeZXingModule).toHaveBeenCalledOnce();
        await expect(scanner.loadDecoder()).resolves.toBeTypeOf('function');
    });
});
