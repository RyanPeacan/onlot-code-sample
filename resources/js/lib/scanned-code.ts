import { VIN_PATTERN } from '@/lib/vehicles';

export type ScannedCode = { field: 'vin' | 'lot_id'; value: string };

const LOT_ID_MAX_LENGTH = 30;

// A domain on its own only counts with one of these endings: a stock number can look like 1042.AB.
const LINK_PATTERN =
    /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:geo|mailto|sms|smsto|tel|wifi):|www\.|[\w.-]+\.(?:[a-z]{2,}[/:?#]|(?:biz|com|edu|gov|info|net|org)$))/i;

// Only whole runs of letters and digits: a long random token holds dozens of 17-character slices, and one in 11 passes the check digit.
const VIN_WITHIN_PATTERN =
    /(?<=^|[^A-Z0-9]|%[0-9A-F]{2})I?([A-HJ-NPR-Z0-9]{17})(?![A-Z0-9])/g;

// A character's index modulo 10 is its value in the VIN check digit sum.
const VIN_CHARACTERS = '0123456789.ABCDEFGH..JKLMN.P.R..STUVWXYZ';

const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

function hasValidCheckDigit(vin: string): boolean {
    const sum = VIN_WEIGHTS.reduce(
        (total, weight, index) =>
            total + weight * (VIN_CHARACTERS.indexOf(vin[index]) % 10),
        0,
    );

    return vin[8] === '0123456789X'[sum % 11];
}

function findVin(text: string): string | undefined {
    const code = text.toUpperCase();
    // Ford and Chrysler labels put an "I" in front of the VIN.
    const vin = code.length === 18 ? code.replace(/^I/, '') : code;

    if (VIN_PATTERN.test(vin)) {
        return vin;
    }

    return [...code.matchAll(VIN_WITHIN_PATTERN)]
        .map(([, candidate]) => candidate)
        .find(hasValidCheckDigit);
}

function parseCode(text: string): ScannedCode | null {
    const code = text.trim();
    const vin = findVin(code);

    if (vin) {
        return { field: 'vin', value: vin };
    }

    if (!code || code.length > LOT_ID_MAX_LENGTH || LINK_PATTERN.test(code)) {
        return null;
    }

    return { field: 'lot_id', value: code };
}

/** Picks what the codes in one picture fill in: a VIN when any of them holds one, else the first lot ID. */
export function pickCode(texts: string[]): ScannedCode | null {
    const codes = texts.map(parseCode).filter((code) => code !== null);

    return codes.find(({ field }) => field === 'vin') ?? codes[0] ?? null;
}
