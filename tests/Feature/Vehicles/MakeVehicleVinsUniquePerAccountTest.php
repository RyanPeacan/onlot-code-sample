<?php

use App\Models\Account;
use App\Models\Vehicle;
use App\Models\WorkList;
use App\Models\WorkListItem;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

const SHARED_VIN = '1HGCM82633A004352';

/**
 * Write the vehicle up on a new list of its account.
 */
function itemOn(Vehicle $vehicle): WorkListItem
{
    return WorkListItem::factory()
        ->for(WorkList::factory()->for($vehicle->account)->state(['dealership_id' => $vehicle->dealership_id]))
        ->create(['vehicle_id' => $vehicle->id]);
}

test('a VIN can be on only one vehicle per account', function () {
    $account = Account::factory()->create();
    Vehicle::factory()->for($account)->create(['vin' => SHARED_VIN]);

    expect(fn () => Vehicle::factory()->for($account)->create(['vin' => SHARED_VIN]))
        ->toThrow(UniqueConstraintViolationException::class);
});

test('vehicles without a VIN, and the same VIN in another account, are allowed', function () {
    $account = Account::factory()->create();
    Vehicle::factory()->count(2)->for($account)->create(['vin' => null]);
    Vehicle::factory()->for($account)->create(['vin' => SHARED_VIN]);
    Vehicle::factory()->create(['vin' => SHARED_VIN]);

    expect(Vehicle::count())->toBe(4);
});

test('the migration merges an account\'s vehicles sharing a VIN into the oldest, filling its blank details newest first', function () {
    $migration = require database_path('migrations/2026_11_07_120000_make_vehicle_vins_unique_per_account.php');
    $migration->down();
    $account = Account::factory()->create();
    $oldest = Vehicle::factory()->for($account)->create(['vin' => SHARED_VIN, 'lot_id' => null, 'year' => 2019, 'make' => null, 'model' => null, 'color' => null, 'created_at' => now()->subDays(3)]);
    $middle = Vehicle::factory()->for($account)->create(['vin' => strtolower(SHARED_VIN), 'lot_id' => 'A1', 'year' => 2020, 'make' => 'Honda', 'model' => null, 'color' => 'Red', 'created_at' => now()->subDays(2)]);
    $newest = Vehicle::factory()->for($account)->create(['vin' => SHARED_VIN, 'lot_id' => 'B2', 'year' => null, 'make' => null, 'model' => 'Accord', 'color' => null, 'created_at' => now()->subDay()]);
    $items = [itemOn($oldest), itemOn($middle), itemOn($newest), tap(itemOn($newest))->delete()];
    $unrelated = Vehicle::factory()->for($account)->create();
    $withoutVin = Vehicle::factory()->count(2)->for($account)->create(['vin' => null]);
    $otherAccounts = Vehicle::factory()->create(['vin' => SHARED_VIN]);
    $otherAccountsRow = (array) DB::table('vehicles')->find($otherAccounts->id);
    $copyRows = [(array) DB::table('vehicles')->find($middle->id), (array) DB::table('vehicles')->find($newest->id)];
    Log::spy();

    $migration->up();

    expect(Vehicle::where('account_id', $account->id)->pluck('id')->all())->toEqualCanonicalizing([$oldest->id, $unrelated->id, ...$withoutVin->pluck('id')])
        ->and(WorkListItem::withTrashed()->whereKey(collect($items)->pluck('id'))->pluck('vehicle_id')->unique()->all())->toBe([$oldest->id])
        ->and($oldest->refresh()->only('vin', 'lot_id', 'year', 'make', 'model', 'color'))->toBe([
            'vin' => SHARED_VIN,
            'lot_id' => 'B2',
            'year' => 2019,
            'make' => 'Honda',
            'model' => 'Accord',
            'color' => 'Red',
        ])
        ->and((array) DB::table('vehicles')->find($otherAccounts->id))->toBe($otherAccountsRow);
    Log::shouldHaveReceived('info')->once()->withArgs(fn (string $message, array $context) => $message === 'Merged duplicate vehicles.'
        && $context['keeper'] === $oldest->id
        && collect($context['copies'])->sortBy('created_at')->values()->all() === $copyRows);
});
