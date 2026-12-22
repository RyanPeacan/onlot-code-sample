<?php

namespace App\Services;

use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Client for NHTSA's free vPIC VIN decoder.
 *
 * @see https://vpic.nhtsa.dot.gov/api/
 */
class VinDecoder
{
    private const UNKNOWN = ['year' => null, 'make' => null, 'model' => null];

    /**
     * Decode a VIN, failing soft to nulls so a slow or broken NHTSA never blocks writing up a vehicle.
     *
     * @param  string  $vin  Validated uppercase VIN.
     * @return array{year: int|null, make: string|null, model: string|null}
     */
    public function decode(string $vin): array
    {
        $cacheKey = "vin-decode:{$vin}";

        /** @var array{year: int|null, make: string|null, model: string|null}|null $cached */
        $cached = Cache::get($cacheKey);

        if ($cached !== null) {
            return $cached;
        }

        $decoded = $this->fetch($vin);

        if ($decoded === null) {
            return self::UNKNOWN;
        }

        // VINs never change, but failures are not cached since NHTSA may be back up, or know a new model, next time.
        Cache::put($cacheKey, $decoded, now()->addDays(30));

        return $decoded;
    }

    /**
     * Ask NHTSA for the VIN's details.
     *
     * @param  string  $vin  Validated uppercase VIN.
     * @return array{year: int|null, make: string|null, model: string|null}|null Null when NHTSA could not be reached or could not decode the VIN.
     */
    private function fetch(string $vin): ?array
    {
        try {
            $result = Http::timeout(5)
                ->get("https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{$vin}", ['format' => 'json'])
                ->throw()
                ->json('Results.0', []);
        } catch (ConnectionException|RequestException $exception) {
            Log::warning('VIN decode failed.', ['vin' => $vin, 'error' => $exception->getMessage()]);

            return null;
        }

        if (($result['ErrorCode'] ?? null) !== '0') {
            return null;
        }

        return [
            'year' => filled($result['ModelYear'] ?? null) ? (int) $result['ModelYear'] : null,
            'make' => filled($result['Make'] ?? null) ? $result['Make'] : null,
            'model' => filled($result['Model'] ?? null) ? $result['Model'] : null,
        ];
    }
}
