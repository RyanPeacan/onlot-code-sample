import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
    Camera,
    Flashlight,
    FlashlightOff,
    RotateCw,
    ScanBarcode,
    X,
} from 'lucide-react';
import type { ChangeEvent, ReactNode } from 'react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, focusWithinRing } from '@/components/button';
import {
    Dialog,
    DialogClose,
    DialogOverlay,
    DialogPortal,
    DialogTrigger,
} from '@/components/ui/dialog';
import {
    DecoderLoadError,
    guideArea,
    loadDecoder,
    openCamera,
    readCode,
} from '@/lib/barcode-scanner';
import type { ScannedCode } from '@/lib/scanned-code';
import { cn } from '@/lib/utils';

type CameraProblem = 'blocked' | 'missing' | 'interrupted' | 'not-loaded';
type CameraState = 'starting' | 'loading' | 'scanning' | CameraProblem;
type PhotoState = 'reading' | 'no-code' | 'unreadable' | 'not-loaded';

const MAX_FRAME_PX = 1600;
const MAX_PHOTO_PX = 3000;

const cameraMessages: Record<CameraState, string> = {
    starting: 'Starting the camera…',
    loading: 'Loading the scanner…',
    scanning: 'Fill the box with the code and hold still.',
    blocked:
        'The camera is blocked. Allow it in your browser settings, take a photo of the code, or type it in.',
    missing:
        "The camera can't open here. Take a photo of the code, or type it in.",
    interrupted:
        'The camera stopped. Try again, take a photo of the code, or type it in.',
    'not-loaded':
        "The scanner didn't load. Check your signal and try again, or type it in.",
};

const photoMessages: Record<PhotoState, string> = {
    reading: 'Reading the photo…',
    'no-code':
        'No VIN or lot ID code found in that photo. Get closer so the code fills the photo, or type it in.',
    unreadable: "That photo didn't open. Take another, or type it in.",
    'not-loaded':
        "The scanner didn't load. Check your signal and choose the photo again, or type it in.",
};

function cameraProblem(error: unknown): CameraProblem {
    if (error instanceof DecoderLoadError) {
        return 'not-loaded';
    }

    // Browsers leave mediaDevices out on a page served over plain HTTP.
    if (!('mediaDevices' in navigator)) {
        return 'missing';
    }

    const name = error instanceof DOMException ? error.name : '';

    if (name === 'NotAllowedError' || name === 'SecurityError') {
        return 'blocked';
    }

    return name === 'NotFoundError' ? 'missing' : 'interrupted';
}

function hasLight(track: MediaStreamTrack): boolean {
    // Not every browser has getCapabilities, and TypeScript's list lacks torch.
    const capabilities = track.getCapabilities?.() as
        | { torch?: boolean }
        | undefined;

    return capabilities?.torch === true;
}

function Scanner({
    onScan,
    onTypeIn,
}: {
    onScan: (code: ScannedCode) => void;
    onTypeIn: () => void;
}) {
    const [camera, setCamera] = useState<CameraState>('starting');
    const [run, setRun] = useState(0);
    const [light, setLight] = useState<MediaStreamTrack | null>(null);
    const [lightOn, setLightOn] = useState(false);
    const [photo, setPhoto] = useState<File | null>(null);
    const [photoState, setPhotoState] = useState<PhotoState | null>(null);
    const video = useRef<HTMLVideoElement>(null);
    const guide = useRef<HTMLDivElement>(null);
    const finish = useEffectEvent(onScan);

    function restart() {
        setCamera('starting');
        setLight(null);
        setLightOn(false);
        setPhotoState((current) => (current === 'reading' ? current : null));
        setRun((current) => current + 1);
    }

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const view = video.current!;
        const box = guide.current!;

        function fail(error: unknown) {
            if (signal.aborted) {
                return;
            }

            controller.abort();
            setCamera(cameraProblem(error));
            setLight(null);
        }

        async function startCamera() {
            const track = await openCamera(view, signal);
            setCamera('loading');

            track.addEventListener('ended', fail);
            // iOS mutes the track while another app has the camera and can leave the video paused after.
            track.addEventListener('unmute', () => {
                view.play().catch(() => {});
            });

            if (hasLight(track)) {
                setLight(track);
            }
        }

        async function scan() {
            const [decode] = await Promise.all([loadDecoder(), startCamera()]);
            signal.throwIfAborted();
            setCamera('scanning');

            let code: ScannedCode | null = null;

            while (!code) {
                code = await readCode(
                    decode,
                    view,
                    () => guideArea(view, box),
                    MAX_FRAME_PX,
                    signal,
                );
            }

            controller.abort();
            finish(code);
        }

        function onVisibilityChange() {
            if (document.hidden) {
                controller.abort();
            } else {
                restart();
            }
        }

        scan().catch(fail);
        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => {
            controller.abort();
            document.removeEventListener(
                'visibilitychange',
                onVisibilityChange,
            );
        };
    }, [run]);

    useEffect(() => {
        if (!photo) {
            return;
        }

        const controller = new AbortController();
        const { signal } = controller;

        async function read(file: File) {
            const decode = await loadDecoder();
            const image = await createImageBitmap(file);

            try {
                return await readCode(
                    decode,
                    image,
                    () => ({
                        x: 0,
                        y: 0,
                        width: image.width,
                        height: image.height,
                    }),
                    MAX_PHOTO_PX,
                    signal,
                );
            } finally {
                image.close();
            }
        }

        read(photo)
            .then((code) => {
                if (code) {
                    finish(code);
                } else {
                    setPhotoState('no-code');
                }
            })
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    setPhotoState(
                        error instanceof DecoderLoadError
                            ? 'not-loaded'
                            : 'unreadable',
                    );
                }
            });

        return () => controller.abort();
    }, [photo]);

    function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        // Clear the input so choosing the same photo again still fires a change.
        event.target.value = '';

        if (file) {
            setPhoto(file);
            setPhotoState('reading');
        }
    }

    function toggleLight(track: MediaStreamTrack) {
        track
            .applyConstraints({
                advanced: [{ torch: !lightOn } as MediaTrackConstraintSet],
            })
            .then(() => setLightOn(!lightOn))
            .catch(() => setLight(null));
    }

    const working = ['starting', 'loading', 'scanning'].includes(camera);

    return (
        <>
            <div
                className={cn(
                    'relative aspect-[4/3] max-h-[50dvh] w-full overflow-hidden rounded-md bg-background',
                    !working && 'hidden',
                )}
            >
                <video
                    ref={video}
                    muted
                    playsInline
                    aria-hidden="true"
                    className="size-full object-cover"
                />
                {/* Fixed white and black, not theme tokens: the box sits on live video in both themes. */}
                <div
                    ref={guide}
                    className={cn(
                        'absolute inset-x-[4%] inset-y-[22%] rounded-md border-2 border-white shadow-[0_0_0_100vmax_rgb(0_0_0/0.45)]',
                        camera !== 'scanning' && 'invisible',
                    )}
                />
            </div>

            <div role="status" className="space-y-2 text-sm">
                <p>{cameraMessages[camera]}</p>
                {photoState && (
                    <p className="font-medium">{photoMessages[photoState]}</p>
                )}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {!working && camera !== 'missing' && (
                    <Button type="button" onClick={restart}>
                        <RotateCw />
                        Try again
                    </Button>
                )}
                {light && (
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={() => toggleLight(light)}
                    >
                        {lightOn ? <FlashlightOff /> : <Flashlight />}
                        {lightOn ? 'Turn off light' : 'Turn on light'}
                    </Button>
                )}
                <Button asChild variant="secondary">
                    <label className={cn('cursor-pointer', focusWithinRing)}>
                        <Camera />
                        Take a photo instead
                        <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="sr-only"
                            onChange={choosePhoto}
                        />
                    </label>
                </Button>
                <DialogClose asChild>
                    <Button type="button" variant="ghost" onClick={onTypeIn}>
                        Type it in
                    </Button>
                </DialogClose>
            </div>
        </>
    );
}

export function ScanButton({
    onScan,
    typeInId,
    className,
    children,
}: {
    onScan: (code: ScannedCode) => void;
    /** The field "Type it in" moves focus to. */
    typeInId: string;
    className?: string;
    children: ReactNode;
}) {
    const [open, setOpen] = useState(false);
    const [announcement, setAnnouncement] = useState('');
    const typingIn = useRef(false);

    function onOpenChange(isOpen: boolean) {
        setOpen(isOpen);
        setAnnouncement('');
    }

    function onCloseAutoFocus(event: Event) {
        if (typingIn.current) {
            typingIn.current = false;
            event.preventDefault();
            document.getElementById(typeInId)?.focus();
        }
    }

    function finish(code: ScannedCode) {
        setOpen(false);
        setAnnouncement(
            `${code.field === 'vin' ? 'VIN' : 'Lot ID'} ${code.value} scanned.`,
        );
        onScan(code);
    }

    return (
        <>
            <Dialog open={open} onOpenChange={onOpenChange}>
                <DialogTrigger asChild>
                    <Button variant="secondary" className={className}>
                        <ScanBarcode />
                        {children}
                    </Button>
                </DialogTrigger>
                <DialogPortal>
                    <DialogOverlay />
                    {/* Not DialogContent: its closing animation would keep the camera on after the view closes. */}
                    <DialogPrimitive.Content
                        onCloseAutoFocus={onCloseAutoFocus}
                        className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-lg border bg-card p-6 shadow-sheet"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <DialogPrimitive.Title className="heading-2">
                                Scan a VIN or lot ID
                            </DialogPrimitive.Title>
                            <DialogPrimitive.Close asChild>
                                <Button variant="ghost" size="icon">
                                    <X />
                                    <span className="sr-only">Close</span>
                                </Button>
                            </DialogPrimitive.Close>
                        </div>
                        <DialogPrimitive.Description className="text-sm text-muted-foreground">
                            Point the camera at the barcode or QR code on the
                            window sticker, door jamb or stock tag.
                        </DialogPrimitive.Description>
                        <Scanner
                            onScan={finish}
                            onTypeIn={() => {
                                typingIn.current = true;
                            }}
                        />
                    </DialogPrimitive.Content>
                </DialogPortal>
            </Dialog>
            <p aria-live="polite" className="sr-only">
                {announcement}
            </p>
        </>
    );
}
