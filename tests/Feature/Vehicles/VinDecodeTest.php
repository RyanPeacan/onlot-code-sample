<?php

use App\Models\User;
use Illuminate\Support\Facades\Http;

const DECODE_VIN = '1HGCM82633A004352';

/**
 * Build a vPIC DecodeVinValues payload with the given first result fields.
 *
 * @param  array<string, string>  $result  Fields to put in Results[0].
 * @return array<string, mixed>
 */
function vpicPayload(array $result): array
{
    return [
        'Count' => 1,
        'Message' => 'Results returned successfully',
        'Results' => [[
            'ErrorCode' => '0',
            'ModelYear' => '',
            'Make' => '',
            'Model' => '',
            ...$result,
        ]],
    ];
}

test('a VIN is decoded into year, make and model', function () {
    Http::fake(['vpic.nhtsa.dot.gov/*' => Http::response(vpicPayload([
        'ModelYear' => '2003',
        'Make' => 'HONDA',
        'Model' => 'Accord',
    ]))]);

    $this->actingAs(User::factory()->create())
        ->getJson(route('vin-decode', strtolower(DECODE_VIN)))
        ->assertOk()
        ->assertExactJson(['year' => 2003, 'make' => 'HONDA', 'model' => 'Accord']);

    Http::assertSent(fn ($request) => $request->url() === 'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/'.DECODE_VIN.'?format=json');
});

test('an NHTSA error code decodes to nothing', function () {
    Http::fake(['vpic.nhtsa.dot.gov/*' => Http::response(vpicPayload([
        'ErrorCode' => '8',
        'Make' => 'HONDA',
    ]))]);

    $this->actingAs(User::factory()->create())
        ->getJson(route('vin-decode', DECODE_VIN))
        ->assertOk()
        ->assertExactJson(['year' => null, 'make' => null, 'model' => null]);
});

test('NHTSA failures decode to nothing instead of erroring', function (Closure $response) {
    Http::fake(['vpic.nhtsa.dot.gov/*' => $response]);

    $this->actingAs(User::factory()->create())
        ->getJson(route('vin-decode', DECODE_VIN))
        ->assertOk()
        ->assertExactJson(['year' => null, 'make' => null, 'model' => null]);
})->with([
    'server error' => [fn () => fn () => Http::response('Oops', 500)],
    'timeout' => [fn () => Http::failedConnection('cURL error 28: Operation timed out')],
]);

test('successful decodes are cached', function () {
    Http::fake(['vpic.nhtsa.dot.gov/*' => Http::response(vpicPayload([
        'ModelYear' => '2003',
        'Make' => 'HONDA',
        'Model' => 'Accord',
    ]))]);
    $this->actingAs(User::factory()->create());

    $this->getJson(route('vin-decode', DECODE_VIN))->assertJsonPath('make', 'HONDA');
    $this->getJson(route('vin-decode', DECODE_VIN))->assertJsonPath('make', 'HONDA');

    Http::assertSentCount(1);
});

test('failed decodes are not cached', function () {
    Http::fake(['vpic.nhtsa.dot.gov/*' => Http::sequence()
        ->push('Oops', 500)
        ->push(vpicPayload(['ErrorCode' => '8']))
        ->push(vpicPayload(['Make' => 'HONDA']))]);
    $this->actingAs(User::factory()->create());

    $this->getJson(route('vin-decode', DECODE_VIN))->assertJsonPath('make', null);
    $this->getJson(route('vin-decode', DECODE_VIN))->assertJsonPath('make', null);
    $this->getJson(route('vin-decode', DECODE_VIN))->assertJsonPath('make', 'HONDA');

    Http::assertSentCount(3);
});

test('an invalid VIN is rejected without calling NHTSA', function () {
    Http::fake();

    $this->actingAs(User::factory()->create())
        ->getJson(route('vin-decode', 'IOQ12345678901234'))
        ->assertUnprocessable()
        ->assertJsonValidationErrors('vin');

    Http::assertNothingSent();
});

test('guests cannot decode VINs', function () {
    $this->getJson(route('vin-decode', DECODE_VIN))->assertUnauthorized();
});

test('VIN decodes are rate limited', function () {
    Http::fake(['vpic.nhtsa.dot.gov/*' => Http::response('Oops', 500)]);
    $this->actingAs(User::factory()->create());

    foreach (range(1, 30) as $attempt) {
        $this->getJson(route('vin-decode', DECODE_VIN))->assertOk();
    }

    $this->getJson(route('vin-decode', DECODE_VIN))->assertTooManyRequests();
});
