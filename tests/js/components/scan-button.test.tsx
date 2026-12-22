import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vite-plus/test';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { ScanButton } from '@/components/scan-button';
import {
    decoderFinds,
    fakeTrack,
    removeCamera,
    streamOf,
    stubScanner,
} from '../support/scanner';

vi.mock('zxing-wasm/reader', () => ({
    prepareZXingModule: vi.fn(),
    purgeZXingModule: vi.fn(),
    readBarcodes: vi.fn(),
}));

const VIN = '5XXG44J81PG216625';

let camera: ReturnType<typeof stubScanner>;
let track: ReturnType<typeof fakeTrack>;

beforeEach(() => {
    camera = stubScanner();
    track = fakeTrack();
    camera.getUserMedia.mockResolvedValue(streamOf(track));
    vi.mocked(prepareZXingModule).mockReset();
    decoderFinds();
    vi.stubGlobal(
        'createImageBitmap',
        vi
            .fn()
            .mockResolvedValue({ width: 4000, height: 3000, close: vi.fn() }),
    );
});

afterEach(() => {
    removeCamera();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function openScanner() {
    const onScan = vi.fn();
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const view = render(
        <form onSubmit={(event) => onSubmit(event.nativeEvent)}>
            <ScanButton typeInId="vin" onScan={onScan}>
                Scan
            </ScanButton>
        </form>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Scan' }));

    return { onScan, onSubmit, ...view };
}

const scanning = () =>
    screen.findByText('Fill the box with the code and hold still.');

function choosePhoto() {
    return userEvent.upload(
        screen.getByLabelText('Take a photo instead'),
        new File(['photo'], 'vin.jpg', { type: 'image/jpeg' }),
    );
}

function setHidden(hidden: boolean) {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
    fireEvent(document, new Event('visibilitychange'));
}

describe('live camera', () => {
    it('reports the code, closes, stops the camera and returns focus', async () => {
        decoderFinds([], [VIN]);
        const { onScan, onSubmit } = await openScanner();

        await waitFor(() =>
            expect(onScan).toHaveBeenCalledExactlyOnceWith({
                field: 'vin',
                value: VIN,
            }),
        );

        expect(track.stop).toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText(`VIN ${VIN} scanned.`)).toBeTruthy();
        await waitFor(() =>
            expect(document.activeElement).toBe(
                screen.getByRole('button', { name: 'Scan' }),
            ),
        );
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it('asks for the rear camera at a high resolution', async () => {
        await openScanner();

        expect(camera.getUserMedia).toHaveBeenCalledWith({
            audio: false,
            video: {
                facingMode: 'environment',
                width: { ideal: 2560 },
                height: { ideal: 1440 },
            },
        });
    });

    it('tries small tilts both ways', async () => {
        decoderFinds([], [], [], [], [VIN]);
        const { onScan } = await openScanner();

        await waitFor(() => expect(onScan).toHaveBeenCalled());

        expect(
            camera.rotate.mock.calls.map(([radians]) =>
                Math.round((radians * 180) / Math.PI),
            ),
        ).toEqual([0, 8, -8, 16, -16]);
    });

    it('takes a VIN found at a later tilt over a lot ID found first', async () => {
        decoderFinds(['A1042'], [], [VIN]);
        const { onScan } = await openScanner();

        await waitFor(() =>
            expect(onScan).toHaveBeenCalledExactlyOnceWith({
                field: 'vin',
                value: VIN,
            }),
        );
    });

    it('keeps the form from submitting', async () => {
        const { onSubmit } = await openScanner();
        await scanning();

        const dialog = screen.getByRole('dialog');

        expect(dialog.closest('form')).toBeNull();
        await userEvent.click(
            screen.getByRole('button', { name: 'Type it in' }),
        );
        expect(onSubmit).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('stopping the camera', () => {
    it('stops when the view closes', async () => {
        await openScanner();
        await scanning();

        await userEvent.keyboard('{Escape}');

        expect(track.stop).toHaveBeenCalled();
    });

    it('stops when the page changes', async () => {
        const { unmount } = await openScanner();
        await scanning();

        unmount();

        expect(track.stop).toHaveBeenCalled();
    });

    it('stops a camera that opens after the view has closed', async () => {
        const opening = Promise.withResolvers();
        camera.getUserMedia.mockReturnValue(opening.promise);
        await openScanner();
        await userEvent.keyboard('{Escape}');

        opening.resolve(streamOf(track));

        await waitFor(() => expect(track.stop).toHaveBeenCalled());
    });

    it('stops in the background and starts again on return', async () => {
        await openScanner();
        await scanning();

        setHidden(true);
        expect(track.stop).toHaveBeenCalled();

        setHidden(false);
        expect(camera.getUserMedia).toHaveBeenCalledTimes(2);
        await scanning();
    });
});

describe('problems', () => {
    it('tells loading the scanner apart from starting the camera', async () => {
        const opening = Promise.withResolvers();
        const loading = Promise.withResolvers<never>();
        camera.getUserMedia.mockReturnValue(opening.promise);
        vi.mocked(prepareZXingModule).mockReturnValueOnce(loading.promise);
        await openScanner();
        expect(screen.getByText('Starting the camera…')).toBeTruthy();

        opening.resolve(streamOf(track));
        expect(await screen.findByText('Loading the scanner…')).toBeTruthy();

        loading.resolve(undefined as never);
        await scanning();
    });

    it('offers no light for a camera stopped while it was starting', async () => {
        const playing = Promise.withResolvers<void>();
        track = fakeTrack({ torch: true });
        camera.getUserMedia.mockResolvedValue(streamOf(track));
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValueOnce(
            playing.promise,
        );
        vi.mocked(prepareZXingModule).mockRejectedValueOnce(new Error());
        await openScanner();
        await screen.findByText(/The scanner didn't load/);

        await act(async () => playing.resolve());

        expect(screen.queryByRole('button', { name: /light/ })).toBeNull();
        expect(screen.getByText(/The scanner didn't load/)).toBeTruthy();
    });

    it('says when the camera is refused and keeps the other ways in', async () => {
        camera.getUserMedia.mockRejectedValue(
            new DOMException('', 'NotAllowedError'),
        );
        await openScanner();

        expect(await screen.findByText(/The camera is blocked/)).toBeTruthy();
        expect(screen.getByLabelText('Take a photo instead')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Type it in' })).toBeTruthy();
    });

    it('offers the photo where the browser has no camera access', async () => {
        removeCamera();
        await openScanner();

        expect(
            await screen.findByText(/The camera can't open here/),
        ).toBeTruthy();
        expect(screen.getByLabelText('Take a photo instead')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('starts again after the phone ends the camera', async () => {
        await openScanner();
        await scanning();

        act(() => {
            track.dispatchEvent(new Event('ended'));
        });
        expect(await screen.findByText(/The camera stopped/)).toBeTruthy();

        await userEvent.click(
            screen.getByRole('button', { name: 'Try again' }),
        );
        await scanning();
        expect(camera.getUserMedia).toHaveBeenCalledTimes(2);
    });

    it('stops the camera and retries when the scanner fails to load', async () => {
        vi.mocked(prepareZXingModule).mockRejectedValueOnce(new Error());
        await openScanner();

        expect(await screen.findByText(/The scanner didn't load/)).toBeTruthy();
        expect(track.stop).toHaveBeenCalled();

        await userEvent.click(
            screen.getByRole('button', { name: 'Try again' }),
        );
        await scanning();
    });
});

describe('photo', () => {
    beforeEach(removeCamera);

    it('reads a code from a photo', async () => {
        decoderFinds(['A1042']);
        const { onScan } = await openScanner();

        await choosePhoto();

        await waitFor(() =>
            expect(onScan).toHaveBeenCalledExactlyOnceWith({
                field: 'lot_id',
                value: 'A1042',
            }),
        );
    });

    it('says when a photo holds no code', async () => {
        const { onScan } = await openScanner();

        await choosePhoto();

        expect(
            await screen.findByText(/No VIN or lot ID code found/),
        ).toBeTruthy();
        expect(onScan).not.toHaveBeenCalled();
    });

    it('drops the last photo result on a fresh start', async () => {
        await openScanner();
        await choosePhoto();
        await screen.findByText(/No VIN or lot ID code found/);

        setHidden(true);
        setHidden(false);

        expect(screen.queryByText(/No VIN or lot ID code found/)).toBeNull();
    });

    it('says when a photo cannot be opened', async () => {
        vi.mocked(createImageBitmap).mockRejectedValue(new Error());
        await openScanner();

        await choosePhoto();

        expect(await screen.findByText(/That photo didn't open/)).toBeTruthy();
    });

    it('drops the photo when the view closes first', async () => {
        const decoding = Promise.withResolvers();
        vi.mocked(readBarcodes).mockReturnValue(decoding.promise as never);
        const { onScan } = await openScanner();
        await choosePhoto();
        await waitFor(() => expect(readBarcodes).toHaveBeenCalled());

        await userEvent.keyboard('{Escape}');
        decoding.resolve([{ text: VIN }]);
        await new Promise((resolve) => setTimeout(resolve));

        expect(onScan).not.toHaveBeenCalled();
    });
});

describe('light', () => {
    it('toggles the light when the camera has one', async () => {
        track = fakeTrack({ torch: true });
        camera.getUserMedia.mockResolvedValue(streamOf(track));
        await openScanner();

        await userEvent.click(
            await screen.findByRole('button', { name: 'Turn on light' }),
        );
        expect(track.applyConstraints).toHaveBeenLastCalledWith({
            advanced: [{ torch: true }],
        });

        await userEvent.click(
            await screen.findByRole('button', { name: 'Turn off light' }),
        );
        expect(track.applyConstraints).toHaveBeenLastCalledWith({
            advanced: [{ torch: false }],
        });
    });

    it('offers no light otherwise', async () => {
        await openScanner();
        await scanning();

        expect(screen.queryByRole('button', { name: /light/ })).toBeNull();
    });
});
