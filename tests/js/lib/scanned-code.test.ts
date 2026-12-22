import { describe, expect, it } from 'vite-plus/test';
import { pickCode } from '@/lib/scanned-code';

const vin = (value: string) => ({ field: 'vin', value });
const lotId = (value: string) => ({ field: 'lot_id', value });

describe('pickCode', () => {
    it.each([
        ['a VIN', '5XXG44J81PG216625', vin('5XXG44J81PG216625')],
        ['a lowercase VIN', '5xxg44j81pg216625', vin('5XXG44J81PG216625')],
        ['a VIN after an I', 'I2C3CDXBG5MH504750', vin('2C3CDXBG5MH504750')],
        ['a VIN after an I', 'I3FAHP39514R122778', vin('3FAHP39514R122778')],
        [
            'a VIN without a valid check digit',
            'WVWZZZ1JZXW000001',
            vin('WVWZZZ1JZXW000001'),
        ],
        [
            'a VIN whose check digit is X',
            'https://lot.test/1M8GDM9AXKP042788',
            vin('1M8GDM9AXKP042788'),
        ],
        [
            'a link holding a VIN',
            'https://lot.test/cars?vin=5xxg44j81pg216625&src=qr',
            vin('5XXG44J81PG216625'),
        ],
        [
            'a delimited code holding a VIN',
            'A12,I2C3CDXBG5MH504750,2021',
            vin('2C3CDXBG5MH504750'),
        ],
        [
            'a link whose VIN has a wrong check digit',
            'https://lot.test/cars?vin=5XXG44J82PG216625',
            null,
        ],
        [
            'a long token that happens to contain a VIN',
            'https://lot.test/t/AB5XXG44J81PG216625CD',
            null,
        ],
        ['a stock number', ' a-1042 ', lotId('a-1042')],
        ['a 30-character code', 'A'.repeat(30), lotId('A'.repeat(30))],
        ['a 31-character code', 'A'.repeat(31), null],
        ['a link', 'http://fueleconomy.gov/qr?id=2023KMX017', null],
        ['a link without a scheme', 'bit.ly/abc123', null],
        ['a www link', 'WWW.LOT.TEST', null],
        ['a phone link', 'tel:5551234567', null],
        ['a link with a port', 'dealer.com:80/x', null],
        ['a link with only a query', 'dealer.com?id=4', null],
        ['a bare domain', 'kia.com', null],
        ['a bare subdomain', 'WWW2.Dealer.NET', null],
        ['a stock number with a letter after a dot', 'A12.B', lotId('A12.B')],
        [
            'a stock number with letters after a dot',
            '1042.AB',
            lotId('1042.AB'),
        ],
        [
            'a stock number that only starts like a domain',
            'A12.COM4',
            lotId('A12.COM4'),
        ],
        ['a map location', 'geo:37.7,-122.4', null],
        ['a text message link', 'smsto:5551234', null],
        ['a Wi-Fi login', 'WIFI:S:lot;T:WPA;P:abc;;', null],
        [
            'a link holding a VIN after an encoded delimiter',
            'https://lot.test/?u=vin%3D5XXG44J81PG216625%26a',
            vin('5XXG44J81PG216625'),
        ],
        ['a blank code', '  ', null],
    ])('reads %s', (_, text, expected) => {
        expect(pickCode([text])).toEqual(expected);
    });

    it('prefers a VIN over a lot ID and ignores links', () => {
        expect(
            pickCode(['http://lot.test', 'A1042', '5XXG44J81PG216625']),
        ).toEqual(vin('5XXG44J81PG216625'));
        expect(pickCode(['http://lot.test', 'A1042'])).toEqual(lotId('A1042'));
        expect(pickCode([])).toBeNull();
    });
});
