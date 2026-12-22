<?php

namespace App\Actions\Vehicles;

use App\Models\Dealership;
use App\Models\Vehicle;
use Illuminate\Database\UniqueConstraintViolationException;

class FindOrCreateVehicle
{
    /**
     * Create the action.
     *
     * @param  FindVehicle  $findVehicle  Applies the vehicle identity rule.
     */
    public function __construct(private FindVehicle $findVehicle) {}

    /**
     * Find the vehicle by VIN across the account, else by lot ID at the dealership, else create it,
     * then update it with whatever details the vendor entered.
     *
     * @param  Dealership  $dealership  Where the vehicle is being written up.
     * @param  array{vin?: string|null, lot_id?: string|null, year?: string|int|null, make?: string|null, model?: string|null, color?: string|null}  $attributes  Validated vehicle details.
     */
    public function __invoke(Dealership $dealership, array $attributes): Vehicle
    {
        try {
            return $this->save($dealership, $attributes, lock: false);
        } catch (UniqueConstraintViolationException) {
            // Another request saved this VIN since the lookup; under REPEATABLE READ only a locking read sees its row.
            return $this->save($dealership, $attributes, lock: true);
        }
    }

    /**
     * @param  array{vin?: string|null, lot_id?: string|null, year?: string|int|null, make?: string|null, model?: string|null, color?: string|null}  $attributes
     */
    private function save(Dealership $dealership, array $attributes, bool $lock): Vehicle
    {
        $vehicle = ($this->findVehicle)($dealership, $attributes['vin'] ?? null, $attributes['lot_id'] ?? null, $lock)
            ?? new Vehicle(['dealership_id' => $dealership->id]);

        // Blank fields keep what we already know about a matched vehicle instead of wiping it.
        $vehicle->fill(array_filter($attributes, fn ($value) => $value !== null))->save();

        return $vehicle;
    }
}
